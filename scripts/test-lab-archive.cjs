'use strict';
// No live connection. Optional argument: the original private GoldDrop readback.
process.env.TZ='UTC';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {createHash}=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite');
const {gunzipSync}=require('node:zlib');
const {goldDropStatus}=require('../server/lab-archive/status.cjs');
const gold=require('../server/telemetry-queue/golddrop-profile.cjs');
const {recordDigest}=require('../server/lab-archive/record-digest.cjs');
const {database}=require('../server/golddrop-archive/worker.cjs');
const {decode,WINDOW,MAX_BYTES,objectPath,archiveFormat}=require('../server/golddrop-archive/format.cjs');
const {readPart,report,recordPart}=require('../server/lab-archive/catalog.cjs');
const {pack}=require('../server/lab-archive/pack.cjs');
const {loadWindow}=require('../server/lab-archive/source.cjs');
const {install}=require('./lab-archive-schema.cjs');
const {locations}=require('../server/lab-archive/profiles.cjs');
const {trackDevice,runFleet}=require('../server/lab-archive/tracker.cjs');
const {openLabDrive}=require('../server/golddrop-archive/store.cjs');
const {fakeDrive}=require('./fixtures/archive-drive.cjs');
const {compareStorage,writeLegacy}=require('./fixtures/archive-storage.cjs');
const {seedWindow,buildWindow}=require('./fixtures/archive-windows.cjs');
const root=path.resolve(__dirname,'..');
const sha=b=>createHash('sha256').update(b).digest('hex');
const date=ms=>new Date(ms).toISOString();
const base=Date.parse('2026-10-16T22:30:00Z');
const migration=name=>fs.readFileSync(path.join(root,'prisma/migrations',name,'migration.sql'),'utf8');
const schema=`
  CREATE TABLE "Device"(id text PRIMARY KEY,"siteId" text NOT NULL);
  CREATE TABLE "TelemetrySample"(id text PRIMARY KEY,"deviceId" text NOT NULL,key text NOT NULL,
    value double precision NOT NULL,unit text NOT NULL,"capturedAt" timestamp(3) NOT NULL,
    "receivedAt" timestamp(3) NOT NULL DEFAULT now());
  CREATE INDEX sample_device_time ON "TelemetrySample" ("deviceId","capturedAt" DESC);
`;
async function setup(t,{legacy=false}={}) {
  const pg=new PGlite('memory://');
  const metrics={digestChecks:0,sourceRows:0};
  t.after(()=>pg.close());
  await pg.exec(schema);
  await pg.exec(migration('20261216093000_golddrop_queue'));
  await pg.exec(migration('20261219194000_lab_archive_tracking'));
  if (!legacy) await pg.exec(migration('20261219204500_lab_archive_packs'));
  const db=database({$transaction:(fn,opts)=>pg.transaction(async tx=>{
    assert.equal(opts.isolationLevel,'RepeatableRead');
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const q=async(sql,...args)=>{
      assert.doesNotMatch(sql,/\b(DELETE|TRUNCATE|DROP|UPDATE\s+(?!public\.lab_archive_devices))\b/i);
      const start=Date.now();
      const rows=(await tx.query(sql,args)).rows;
      if (sql.includes(' AS digest')) metrics.digestChecks++;
      if (sql.includes(' AS line')) metrics.sourceRows+=rows.filter(r=>r.line!=null).length;
      if (process.env.ARCHIVE_TIMING && Date.now()-start>75)
        t.diagnostic(sql.trim().split('\n')[0]+' · '+(Date.now()-start)+' ms');
      return rows;
    };
    return fn({$executeRawUnsafe:q,$queryRawUnsafe:q});
  })});
  const q=async(sql,...args)=>(await pg.query(sql,args)).rows;
  async function enroll(device=gold.deviceId,site=gold.siteId,enabled=true,folder='folder_'+device) {
    await q('INSERT INTO "Device" VALUES ($1,$2)',device,site);
    await q(`INSERT INTO lab_archive_devices(device_id,site_id,folder_id,owned_from,enabled)
      VALUES ($1,$2,$3,'2020-01-01',$4)`,device,site,folder,enabled);
  }
  const insert=(id,ms,device=gold.deviceId)=>q(`INSERT INTO "TelemetrySample"
    (id,"deviceId",key,value,unit,"capturedAt") VALUES ($1,$2,'temp',-34.25,'F',$3::timestamp)`,id,device,date(ms));
  const run=(store,device=gold.deviceId)=>trackDevice(db,device,async()=>store);
  return {db,q,enroll,insert,run,pg,metrics};
}

test('production schema recipe: protected, additive, idempotent and no enrollment',async t=>{
  const pg=new PGlite('memory://');
  t.after(()=>pg.close());
  await pg.exec('CREATE ROLE anon; CREATE ROLE authenticated;');
  for (const created of [true,false]) {
    const result=await pg.transaction(tx=>install(sql=>tx.query(sql),
      async(sql,...args)=>(await tx.query(sql,args)).rows));
    assert.deepEqual(result,{created,privateTables:4,index:true});
  }
  assert.equal((await pg.query('SELECT * FROM lab_archive_devices')).rows.length,0);
});

test('private GoldDrop pilot verifies exact readings without enrollment, coverage or identifiers in the response',async t=>{
  const {pg,q,db,insert}=await setup(t);
  await pg.exec(migration('20261220002600_lab_archive_pilot_proofs'));
  const env={VERCEL_ENV:'production',LAB_ARCHIVE_MODE:'copy-only',CRON_SECRET:'private',
    LAB_DRIVE_CLIENT_ID:'test',LAB_DRIVE_CLIENT_SECRET:'test',LAB_DRIVE_REFRESH_TOKEN:'test'};
  await assert.rejects(goldDropStatus(db,env),/registration unavailable/);
  await q('INSERT INTO "Device" VALUES ($1,$2)',gold.deviceId,gold.siteId);
  const empty={enrolled:false,parts:0,configured:false,copyGate:false,pilot:null};
  assert.deepEqual(await goldDropStatus(db,{}),empty);
  await insert('fixture:01',base);
  await insert('fixture:02',base+3000);
  const codec=archiveFormat(gold);
  const part=codec.encode(base,await q('SELECT row_to_json(t)::text AS line FROM "TelemetrySample" t ORDER BY "capturedAt",id'),[]);
  const packed=pack(codec.validate(part.plain,part.pathname),part.sha256);
  const save=()=>q(`INSERT INTO lab_archive_pilot_proofs(device_id,site_id,window_start,sha256,
    compressed_sha256,compressed_bytes,points,records,file_id,folder_id,pack_version,pack_keys,pack_recipe,pack_digest,verified_at)
    VALUES ($1,$2,$3,$4,$5,500,2,0,'privateFile','privateFolder',1,$6,$7,$8,$3)
    ON CONFLICT DO NOTHING RETURNING verified_at`,gold.deviceId,gold.siteId,date(base),part.sha256,
    sha('test'),packed.keys,packed.recipe,packed.digest);
  assert.equal((await save()).length,1);
  assert.equal((await save()).length,0);
  const pilot={points:2,records:0,keys:1,bytes:500,start:date(base),end:date(base+WINDOW),verifiedAt:date(base)};
  assert.deepEqual(await goldDropStatus(db,{}),{...empty,pilot});
  assert.deepEqual(await goldDropStatus(db,env),{...empty,configured:true,copyGate:true,pilot});
  assert.equal((await goldDropStatus(db,{...env,VERCEL_ENV:'preview'})).copyGate,false);
  await insert('fixture:03',base+6000);
  assert.deepEqual(await goldDropStatus(db,{}),{...empty,pilot});
  await q('UPDATE "TelemetrySample" SET value=99 WHERE id=$1','fixture:01');
  await assert.rejects(goldDropStatus(db,{}),/source changed/);
  await q("UPDATE lab_archive_pilot_proofs SET pack_digest=sha256('invalid'::bytea)");
  await assert.rejects(goldDropStatus(db,{}),/members mismatch/);
  assert.equal((await q('SELECT * FROM lab_archive_devices')).length,0);
  assert.equal((await q('SELECT * FROM lab_archive_parts')).length,0);
});

function memoryStore(device=gold.deviceId) {
  const objects=new Map();
  return {
    id:'gdrive:folder_'+device,objects,
    find:async key=>objects.get(key)?.id??null,
    create:async(key,bytes)=>{
      assert(!objects.has(key));
      const id='file_'+device+'_'+objects.size;
      objects.set(key,{id,bytes:Buffer.from(bytes)});
      return id;
    },
    read:async(key,id)=>{
      const item=objects.get(key);
      assert.equal(item.id,id);
      return Buffer.from(item.bytes);
    }
  };
}

const fixture=process.argv.slice(2).find(arg=>!arg.startsWith('--'));
function mockWebsiteDrive() {
  const fake=fakeDrive();
  const folder=fake.metadata.get('root_id');
  folder.appProperties={permacool:'golddrop-v1'};
  const env={LAB_DRIVE_CLIENT_ID:'synthetic',LAB_DRIVE_CLIENT_SECRET:'offline',LAB_DRIVE_REFRESH_TOKEN:'fixture'};
  const open=profile=>openLabDrive(profile,env,fake.request);
  return {...fake,folder,open};
}
test('GoldDrop first: previous Drive readback through shared tracker and isolated typed restore',
  {skip:!fixture},async t=>{
    const bytes=fs.readFileSync(fixture);
    assert.equal(sha(bytes),process.env.ARCHIVE_TEST_SHA256,'Pin the private readback checksum in ARCHIVE_TEST_SHA256');
    const plain=gunzipSync(bytes,{maxOutputLength:MAX_BYTES});
    const data=decode(bytes,objectPath(base,sha(plain)));
    const {db,q,enroll,pg,metrics}=await setup(t);
    await enroll(gold.deviceId,gold.siteId,true,'root_id');
    const paired=await compareStorage(pg,q,migration);
    const sql='INSERT INTO "TelemetrySample" SELECT * FROM json_populate_recordset(NULL::"TelemetrySample",$1::json)';
    const read='SELECT row_to_json(t)::text AS line FROM "TelemetrySample" t ORDER BY id';
    await q(sql,'['+data.points.join(',')+']');
    const before=await q(read);
    assert.equal(before.length,144);
    const remote=mockWebsiteDrive();
    let store;
    const run=()=>trackDevice(db,gold.deviceId,async profile=>(store=await remote.open(profile)));
    const first=await run();
    assert.equal(first.points,144);
    assert.equal(first.records,0);
    const prior={...metrics};
    assert.equal((await run()).status,'no_new_part');
    assert.equal(metrics.digestChecks,prior.digestChecks+1);
    assert.equal(metrics.sourceRows,prior.sourceRows);
    assert.equal(remote.files.size,1);
    const recovered=await readPart(db,store,gold.deviceId,first.pathname);
    await paired.add(recovered,first.pathname);
    await paired.measure(t,'GoldDrop original 144');
    const target=new PGlite('memory://');
    t.after(()=>target.close());
    await target.exec(schema);
    await target.query(sql,['['+recovered.points.join(',')+']']);
    const restored=await target.query(read);
    assert.ok(restored.rows.every((r,i)=>r.line===before[i].line) && restored.rows.length===before.length);
    assert.ok(sha(JSON.stringify(await q(read)))===sha(JSON.stringify(before)));
    t.diagnostic('144 original readings, one verified part, zero duplicated or altered rows');
  });

test('GoldDrop: advance, roll back incomplete coverage, replay, late arrivals and change detection',async t=>{
  const {db,q,enroll,insert,run}=await setup(t);
  const store=memoryStore();
  await enroll();
  const counts=async()=> (await q(`SELECT
    (SELECT count(*)::int FROM "TelemetrySample") AS readings,
    (SELECT coalesce(sum(points+records),0)::int FROM lab_archive_parts) AS members,
    (SELECT count(*)::int FROM lab_archive_parts) AS parts`))[0];
  const boundary=Math.floor((Date.now()-720*3600_000)/WINDOW)*WINDOW;
  await insert('first',base);
  await insert('second',base+WINDOW);
  await insert('excluded',boundary);
  await insert('recent',Date.now());
  const a=await run(store);
  assert.equal(a.window,date(base));
  await assert.rejects(run({...store,create:async(k,b)=>{
    await store.create(k,b);
    throw Error('Lost reply');
  }}),/Lost reply/);
  assert.deepEqual(await counts(),{readings:4,members:1,parts:1});
  const b=await run(store);
  assert.equal(b.window,date(base+WINDOW));
  assert.equal(store.objects.size,2);
  await insert('late',base);
  const late=await run(store);
  assert.equal(late.points,1);
  assert.equal(late.historical,true);
  assert.notEqual(late.pathname,a.pathname);
  assert.equal(JSON.parse((await readPart(db,store,gold.deviceId,late.pathname)).points[0]).id,'late');
  assert.equal((await run(store)).status,'no_new_part');
  assert.deepEqual(await counts(),{readings:5,members:3,parts:3});
  await insert('pending',base+2*WINDOW);
  await assert.rejects(run({...store,read:async()=>Buffer.from('corrupt')}));
  await assert.rejects(run({...store,read:async(k,id)=>{
    await q(`UPDATE "TelemetrySample" SET value=1 WHERE id='pending'`);
    return store.read(k,id);
  }}),/Source changed/);
  assert.deepEqual(await counts(),{readings:6,members:3,parts:3});
  assert.equal((await run(store)).points,1);
  await q(`UPDATE "TelemetrySample" SET value=2 WHERE id='late'`);
  await assert.rejects(run(store),/Previously archived source changed/);
  assert.deepEqual(await counts(),{readings:6,members:4,parts:4});
});

test('additive upgrade: restore old and new parts together and detect an old ID change',async t=>{
  const {db,q,enroll,insert,run,pg}=await setup(t,{legacy:true});
  await enroll();
  const store=memoryStore();
  await insert('original:00',base);
  const codec=archiveFormat(gold);
  const source=await q('SELECT row_to_json(t)::text AS line FROM "TelemetrySample" t');
  const first=codec.encode(base,source,[]);
  const copy=await codec.ensureCopy(store,first);
  const [old]=await q(`INSERT INTO lab_archive_parts
    (device_id,site_id,folder_id,pathname,file_id,window_start,sha256,compressed_sha256,compressed_bytes,points,records)
    SELECT device_id,site_id,folder_id,$1,$2,$3,$4,$5,$6,1,0 FROM lab_archive_devices
    RETURNING part_id::text AS id`,first.pathname,copy.fileId,date(base),first.sha256,copy.compressedSha256,copy.size);
  await writeLegacy(q,'public',gold.deviceId,old.id,codec.validate(first.plain,first.pathname));
  await pg.exec(migration('20261219204500_lab_archive_packs'));
  await insert('original:0',base);
  const added=await run(store);
  assert.equal(added.points,1);
  assert.equal((await run(store)).status,'no_new_part');
  const restore=async name=>(await readPart(db,store,gold.deviceId,name)).points.map(r=>JSON.parse(r).id);
  assert.deepEqual(await restore(first.pathname),['original:00']);
  assert.deepEqual(await restore(added.pathname),['original:0']);
  assert.equal((await q('SELECT count(*)::int AS n FROM lab_archive_members'))[0].n,1);
  assert.equal((await report(db))[0].devices[0].points,'2');
  await q(`UPDATE "TelemetrySample" SET value=0 WHERE id='original:00'`);
  await assert.rejects(run(store),/Previously archived source changed/);
  assert.equal(store.objects.size,2);
});

test('all seven lab profiles: scoped copies, failure isolation, leases, owner and destination checks',async t=>{
  const {db,q,enroll,insert,run}=await setup(t);
  const stores=new Map();
  const ids=Object.keys(locations).map((site,i)=>i===0 ? gold.deviceId : 'fixture-'+site);
  assert.equal(ids.length,7);
  for (const [i,site] of Object.keys(locations).entries()) {
    await enroll(ids[i],site,i!==6);
    await insert('reading-'+i,base,ids[i]);
    stores.set(ids[i],memoryStore(ids[i]));
  }
  const open=async profile=>stores.get(profile.deviceId);
  assert.equal((await runFleet(db,open,0)).deferred,6);
  const summary=await runFleet(db,async p=>{
    if (p.deviceId===ids[1]) throw Error('One store unavailable');
    return open(p);
  });
  assert.equal(summary.verified,5);
  assert.equal(summary.failed,1);
  assert.equal(stores.get(ids[6]).objects.size,0);
  const status=await report(db);
  assert.equal(status[1].devices[0].status,'failed');
  assert.equal(status[6].devices[0].enabled,false);
  assert.equal(status[0].devices[0].points,'1');
  assert.equal(status[0].devices[0].parts,1);
  await q('UPDATE lab_archive_devices SET enabled=true WHERE device_id=$1',ids[6]);
  await assert.rejects(run(stores.get(ids[0]),ids[1]),/Wrong archive destination/);
  assert.equal((await runFleet(db,open)).verified,2);
  const parts=await q('SELECT device_id,pathname FROM lab_archive_parts');
  assert.equal(parts.length,7);
  for (const {device_id:id,pathname} of parts) {
    const data=await readPart(db,stores.get(id),id,pathname);
    assert.equal(data.points.length,1);
    assert.equal(JSON.parse(data.points[0]).deviceId,id);
    const other=ids[(ids.indexOf(id)+1)%ids.length];
    await assert.rejects(readPart(db,stores.get(other),other,pathname),/Unknown lab archive part/);
  }
  assert.equal((await runFleet(db,open)).verified,0);
  await insert('in-flight',base+WINDOW);
  const store=stores.get(ids[0]);
  await assert.rejects(run({...store,create:async(k,bytes)=>{
    assert.equal((await run(store)).status,'skipped');
    await q(`UPDATE "Device" SET "siteId"='wrong' WHERE id=$1`,ids[0]);
    return store.create(k,bytes);
  }}),/assignment/);
  await assert.rejects(run(store),/assignment/);
  assert.equal((await q('SELECT pathname FROM lab_archive_parts')).length,7);
  assert.equal((await q('SELECT id FROM "TelemetrySample"')).length,8);
});

test('GoldDrop: Drive folder marker and scope required; failed SQL commit leaves no phantom coverage',async t=>{
  const {db,q,enroll,insert,pg}=await setup(t);
  assert.ok((await report(db)).every(site=>site.enrolled===0));
  await enroll(gold.deviceId,gold.siteId,true,'root_id');
  const remote=mockWebsiteDrive();
  const run=()=>trackDevice(db,gold.deviceId,remote.open);
  assert.equal((await run()).status,'no_new_part');
  await insert('point',base);
  remote.folder.appProperties.permacool='wrong';
  await assert.rejects(run(),/Drive verification/);
  remote.folder.appProperties.permacool='golddrop-v1';
  remote.flags.scope='broader';
  await assert.rejects(run(),/Drive verification/);
  assert.equal(remote.files.size,0);
  remote.flags.scope='';
  await pg.exec(`CREATE FUNCTION interrupt_test() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.last_status='verified' AND NEW.enabled THEN RAISE EXCEPTION 'simulated commit failure'; END IF;
    RETURN NEW; END $$;
    CREATE TRIGGER interrupt BEFORE UPDATE ON lab_archive_devices
    FOR EACH ROW EXECUTE FUNCTION interrupt_test();`);
  await assert.rejects(run(),/simulated commit failure/);
  assert.equal(remote.files.size,1);
  assert.equal((await q('SELECT * FROM lab_archive_members')).length,0);
  assert.equal((await q('SELECT * FROM lab_archive_parts')).length,0);
  await pg.exec('ALTER TABLE lab_archive_devices DISABLE TRIGGER interrupt');
  assert.equal((await run()).points,1);
  assert.equal(remote.files.size,1);
  assert.equal((await q('SELECT id FROM "TelemetrySample"')).length,1);
});

test('GoldDrop full 3-second window, raw KE2 snapshots, oversized window continuation, preserved source',async t=>{
  const {db,q,enroll,run,pg}=await setup(t);
  const store=memoryStore();
  await enroll();
  const paired=await compareStorage(pg,q,migration);
  const snapshots=Array.from({length:200},(_,i)=>{
    const observedAt=date(base+i*3000);
    const body={scope:gold.scope,id:'bench:'+i,sequence:i,session:'bench',type:'sample',observedAt,
      signals:gold.mappings.map((m,n)=>({...m,readAt:observedAt,value:i+n/10,quality:'good'}))};
    return {scope:gold.scope,id:body.id,digest:recordDigest(body),observed_at:observedAt,
      kind:'sample',body,received_at:date(base+(Math.floor(i/5)+1)*15000)};
  });
  await q('INSERT INTO queue_history SELECT * FROM json_populate_recordset(NULL::queue_history,$1::json)',
    JSON.stringify(snapshots));
  await q(`INSERT INTO "TelemetrySample"
    SELECT h.id||':'||s.ord,h.scope,s.data->>'key',(s.data->>'value')::double precision,s.data->>'unit',
      h.observed_at AT TIME ZONE 'UTC',h.received_at AT TIME ZONE 'UTC'
    FROM queue_history h CROSS JOIN LATERAL jsonb_array_elements(h.body->'signals')
    WITH ORDINALITY AS s(data,ord)`);
  const snapshot=async()=>q(`SELECT
    (SELECT md5(string_agg(row_to_json(t)::text,'' ORDER BY id)) FROM "TelemetrySample" t) AS points,
    (SELECT md5(string_agg(row_to_json(h)::text,'' ORDER BY id)) FROM queue_history h) AS records`);
  const before=await snapshot();
  const result=await run(store);
  assert.equal(result.points,9800);
  assert.equal(result.records,200);
  const data=await readPart(db,store,gold.deviceId,result.pathname);
  assert.deepEqual(data.records.map(line=>JSON.parse(line).body),snapshots.map(s=>s.body));
  assert.equal(data.points.length,9800);
  await paired.add(data,result.pathname);
  const original=await paired.measure(t,'GoldDrop previous synthetic benchmark');
  assert.ok(original.saving>0);
  assert.equal((await run(store)).status,'no_new_part');
  assert.deepEqual(await snapshot(),before);
  assert.equal((await q('SELECT count(*)::int AS n FROM lab_archive_members'))[0].n,0);
  await q(`INSERT INTO "TelemetrySample"
    SELECT 'dense:'||i,$1,'temp',-30,'F',$2::timestamp,$2::timestamp FROM generate_series(1,12001) i`,
    gold.deviceId,date(base+WINDOW));
  assert.equal((await run(store)).points,12000);
  assert.equal((await run(store)).points,1);
  assert.equal((await run(store)).status,'no_new_part');
  assert.equal(store.objects.size,3);
  const [counts]=await q(`SELECT
    (SELECT count(*)::int FROM "TelemetrySample") AS points,
    (SELECT count(*)::int FROM queue_history WHERE body <> 'null'::jsonb) AS raw,
    (SELECT sum(points+records)::int FROM lab_archive_parts) AS members`);
  assert.deepEqual(counts,{points:21801,raw:200,members:22001});
});

test('GoldDrop projected IDs: repeated full-rate windows, complete recovery and paired storage',async t=>{
  const {db,q,enroll,run,pg}=await setup(t);
  await enroll();
  const store=memoryStore();
  const paired=await compareStorage(pg,q,migration);
  const windows=Number(process.env.ARCHIVE_TEST_WINDOWS||6);
  assert.ok(Number.isInteger(windows) && windows>=2 && windows<=144);
  for (let i=0;i<windows;i++) {
    const start=base+i*WINDOW;
    const expected=await seedWindow(q,start,{sequence:1+i*200});
    const result=await run(store);
    assert.equal(result.window,date(start));
    assert.equal(result.points,9800);
    assert.equal(result.records,200);
    const data=await readPart(db,store,gold.deviceId,result.pathname);
    assert.deepEqual({points:data.points.length,records:data.records.length},expected);
    await paired.add(data,result.pathname);
    if (i===0 || i===windows-1) {
      const stats=await paired.measure(t,'GoldDrop projected · '+(i+1)+' windows');
      assert.ok(stats.saving>80);
      assert.equal(stats.counts.anchors,(i+1)*3);
    }
  }
  assert.equal((await run(store)).status,'no_new_part');
  assert.equal(store.objects.size,windows);
  const [total]=await q(`SELECT (SELECT count(*)::int FROM "TelemetrySample") AS points,
    (SELECT count(*)::int FROM queue_history) AS records`);
  assert.deepEqual(total,{points:9800*windows,records:200*windows});
});

test('GoldDrop: partial quality, shared prefixes, genuine late points, and cross-window ID movement',async t=>{
  const {db,q,enroll,insert,run}=await setup(t);
  await enroll();
  const store=memoryStore();
  const input=await seedWindow(q,base,{count:3,missing:true});
  assert.equal(input.points,145);
  const first=await run(store);
  assert.equal(first.points,145);
  const data=await readPart(db,store,gold.deviceId,first.pathname);
  assert.equal(data.records.length,3);
  assert.equal(data.points.filter(p=>JSON.parse(p).key==='ke2_suction_pressure').length,1);
  await seedWindow(q,base+9000,{count:1,sequence:4});
  await insert('manual:0001',base+100);
  const extra=await run(store);
  assert.deepEqual([extra.points,extra.records],[50,1]);
  await insert('manual:1',base+WINDOW);
  assert.equal((await run(store)).points,1);
  assert.equal((await run(store)).status,'no_new_part');
  await q(`UPDATE "TelemetrySample" SET "capturedAt"=$1::timestamp WHERE id='manual:1'`,date(base+2*WINDOW));
  await assert.rejects(run(store),/Previously archived source changed or moved/);
  assert.equal(store.objects.size,3);
});

test('record-only windows and typed identities remain isolated across labs',async t=>{
  const {db,q,enroll,run,insert}=await setup(t);
  const shared='session:0007';
  for (const [scope,site] of [[gold.deviceId,gold.siteId],['fixture-northwoods','site-northwoods']]) {
    await enroll(scope,site);
    const store=memoryStore(scope);
    const body={scope,id:shared,type:'event',observedAt:date(base),name:'liquid_pump_off'};
    await q(`INSERT INTO queue_history(scope,id,digest,kind,observed_at,body)
      VALUES ($1,$2,$3,'event',$4::timestamptz,$5::jsonb)`,
      scope,shared,recordDigest(body),body.observedAt,JSON.stringify(body));
    const part=await run(store,scope);
    assert.deepEqual([part.points,part.records],[0,1]);
    assert.equal((await run(store,scope)).status,'no_new_part');
    const restored=await readPart(db,store,scope,part.pathname);
    assert.deepEqual(JSON.parse(restored.records[0]).body,body);
    if (scope===gold.deviceId) {
      await insert(shared,base);
      const late=await run(store);
      assert.deepEqual([late.points,late.records],[1,0]);
      assert.equal((await run(store)).status,'no_new_part');
    }
  }
});

test('selective overlap lookup among 8,192 unrelated archive keys',async t=>{
  const {db,pg,q,enroll,insert,run}=await setup(t);
  const store=memoryStore();
  await enroll();
  await insert('same:1',base);
  assert.equal((await run(store)).points,1);
  // Plan-only filler in memory; not evidence of copied data. No forced plan.
  await pg.exec(`INSERT INTO lab_archive_parts
    (device_id,site_id,folder_id,pathname,file_id,window_start,sha256,compressed_sha256,
     compressed_bytes,points,records,pack_version,pack_keys,pack_recipe,pack_digest)
    SELECT device_id,site_id,folder_id,'fixture/'||n,'fixture_'||n,
      window_start-n*interval '10 minutes',sha256,compressed_sha256,compressed_bytes,
      points,records,1,ARRAY['sother-'||n||':'],pack_recipe,pack_digest
    FROM lab_archive_parts CROSS JOIN generate_series(1,8192) n;
    ANALYZE lab_archive_parts;`);
  const [job]=await q(`SELECT device_id,owned_from::text AS since,owned_until::text AS until
    FROM lab_archive_devices`);
  job.profile=gold;
  await insert('same:2',base+WINDOW);
  let plan;
  const selected=await db.transaction(true,tx=>loadWindow(async(sql,...args)=>{
    if (sql.includes('pack_keys &&')) {
      const [explain]=await tx('EXPLAIN (ANALYZE, FORMAT JSON) '+sql,...args);
      plan=explain['QUERY PLAN'][0].Plan;
    }
    return tx(sql,...args);
  },job,base+WINDOW));
  assert.equal(selected.part.header.points,1);
  assert.equal(plan['Actual Rows'],1);
  const index=JSON.stringify(plan).includes('"lab_archive_pack_keys"');
  t.diagnostic('Lookup returned 1 candidate of 8,193; compact index chosen: '+index);
  assert.equal(store.objects.size,1);
});

test('GoldDrop: unmatched projection fails before upload instead of silently claiming coverage',async t=>{
  const {q,enroll,insert,run}=await setup(t);
  await enroll();
  const store=memoryStore();
  await insert('queue_'+sha('orphan'),base);
  await assert.rejects(run(store),/Unmatched archive projection/);
  assert.equal(store.objects.size,0);
  assert.deepEqual(await q('SELECT * FROM lab_archive_parts'),[]);
  assert.equal((await q('SELECT id FROM "TelemetrySample"')).length,1);
});

test('GoldDrop: oversized projected window splits only between snapshots',async t=>{
  const {db,q,enroll,run,insert}=await setup(t);
  await enroll();
  const store=memoryStore();
  await seedWindow(q,base,{count:245,step:2000});
  for(let n=0;n<50;n++) await insert('older:'+n,base);
  const a=await run(store),b=await run(store);
  assert.deepEqual([a.records,a.points,b.records,b.points],[244,12000,1,55]);
  for(const part of [a,b]) {
    const data=await readPart(db,store,gold.deviceId,part.pathname);
    assert.equal(data.points.filter(p=>JSON.parse(p).id.startsWith('queue_')).length,part.records*49);
  }
  assert.equal((await run(store)).status,'no_new_part');
  assert.equal(store.objects.size,2);
});

// Optional capacity benchmark. Build a full day of unique projected identities
// and files without also materializing 1.44 million source rows in WASM. Source
// queries and retry handling are exercised in the end-to-end tests above.
for (const resting of [false,true]) {
  if (!process.argv.includes(resting?'--idle-day':'--day')) continue;
  const mode=resting?'resting':'full rate';
  test('GoldDrop one-day paired archive catalog benchmark: '+mode,async t=>{
    await benchmarkDay(t,resting,mode);
  });
}

async function benchmarkDay(t,resting,mode) {
  const {db,q,enroll,pg}=await setup(t);
  await enroll();
  const profile={...gold,folderId:'folder_'+gold.deviceId};
  const store=memoryStore();
  const codec=archiveFormat(profile);
  const paired=await compareStorage(pg,q,migration);
  let points=0,records=0;
  const count=resting?10:200;
  for (let i=0;i<144;i++) {
    const start=base+i*WINDOW;
    const window=await buildWindow(start,{sequence:1+i*count,count,step:resting?60000:3000,resting});
    const part=codec.encode(start,window.points.map(p=>({line:JSON.stringify({...p,
      capturedAt:p.capturedAt.slice(0,-1),receivedAt:p.receivedAt.slice(0,-1)})})),
      window.raw.map(r=>({line:JSON.stringify(r)})));
    part.packed=pack(codec.validate(part.plain,part.pathname),part.sha256);
    const copy=await codec.ensureCopy(store,part);
    await db.transaction(false,tx=>recordPart(tx,profile,part,copy));
    const recovered=await readPart(db,store,gold.deviceId,part.pathname);
    assert.ok(recovered.plain.equals(part.plain));
    points+=recovered.points.length;
    records+=recovered.records.length;
    await paired.add(recovered,part.pathname);
    if ((i+1)%36===0) {
      const stats=await paired.measure(t,mode+' catalog after '+(i+1)/6+' hours');
      assert.equal(stats.counts.old,points+records);
      assert.ok(stats.saving>95);
    }
  }
  assert.deepEqual({points,records,files:store.objects.size},{points:count*144*49,records:count*144,files:144});
}

test('ownership interval, expired writer and corrupt catalog recovery',async t=>{
  const {db,q,enroll,insert,run}=await setup(t);
  await enroll();
  const store=memoryStore();
  await q(`UPDATE lab_archive_devices SET owned_from=$1::timestamptz,owned_until=$2::timestamptz`,
    date(base+1000),date(base+9000));
  await insert('before-owner',base);
  await insert('owned',base+1000);
  await insert('after-owner',base+9000);
  await assert.rejects(run({...store,read:async(k,id)=>{
    await q("UPDATE lab_archive_devices SET lease_until=now()-interval '1 minute'");
    return store.read(k,id);
  }}),/lease changed/);
  assert.equal((await report(db))[0].devices[0].status,'interrupted');
  const verified=await run(store);
  assert.equal(verified.points,1);
  assert.equal(store.objects.size,1);
  const restored=await readPart(db,store,gold.deviceId,verified.pathname);
  assert.equal(JSON.parse(restored.points[0]).id,'owned');
  await q("UPDATE lab_archive_parts SET pack_digest=sha256('changed'::bytea)");
  await assert.rejects(readPart(db,store,gold.deviceId,verified.pathname),/members mismatch/);
  await assert.rejects(run(store),/members mismatch/);
  assert.equal((await q('SELECT id FROM "TelemetrySample"')).length,3);
});

test('copy-only route: no schedule, off by default, authenticated, no caller overrides or prune mode',async()=>{
  const ts=require('typescript'),vm=require('node:vm');
  const source=fs.readFileSync(path.join(root,'app/api/cron/lab-archive/route.ts'),'utf8');
  const env={CRON_SECRET:'offline'},exports={};
  let calls=0;
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022
  }}).outputText,{Response,URL,exports,process:{env},console:{error(){},info(){}},require:name=>{
    if(name==='node:crypto')return require(name);
    if(name==='@/lib/db')return {db:{}};
    if(name.endsWith('/worker.cjs'))return {database:()=>({})};
    if(name.endsWith('/store.cjs'))return {openLabDrive:()=>{}};
    if(name.endsWith('/tracker.cjs'))return {runFleet:async()=>({failed:0,calls:++calls})};
    throw Error('Unexpected dependency');
  }});
  const http=async(token='offline',params='')=>(await exports.GET(new Request(
    'https://example.invalid/api/cron/lab-archive'+params,{headers:{authorization:'Bearer '+token}}))).status;
  env.VERCEL_ENV='production';
  assert.equal(await http(),404);
  env.LAB_ARCHIVE_MODE='retain';
  assert.equal(await http(),404);
  env.LAB_ARCHIVE_MODE='copy-only';
  env.VERCEL_ENV='preview';
  assert.equal(await http(),404);
  env.VERCEL_ENV='production';
  assert.equal(await http('wrong'),401);
  assert.equal(await http('offline','?device=other'),409);
  env.GOLDDROP_ARCHIVE_PRUNE='verified-30-days';
  assert.equal(await http(),409);
  env.GOLDDROP_ARCHIVE_PRUNE='';
  assert.equal(calls,0);
  assert.equal(await http(),200);
  assert.equal(calls,1);
  assert(!JSON.parse(fs.readFileSync(path.join(root,'vercel.json'),'utf8')).crons.some(c=>c.path==='/api/cron/lab-archive'));
});
