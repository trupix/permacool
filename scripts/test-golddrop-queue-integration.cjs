'use strict';
// Parse timestamp-without-time-zone fixtures as UTC, as Prisma does.
process.env.TZ='UTC';
// No network or real database. Derive the schema from the checkout, never from an instance.
// Optional argv[2]: path to a separate local install of @electric-sql/pglite.
const {PGlite}=require(require.resolve('@electric-sql/pglite',{paths:[process.argv[2]||__dirname]}));
const {Prisma}=require('@prisma/client');
const {createHash,randomBytes}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict'),test=require('node:test');
const profile=require('../server/telemetry-queue/golddrop-profile.cjs');
const {siteId,deviceId,scope}=profile;
const token=randomBytes(32).toString('hex');
const root=path.resolve(__dirname,'..');
const env={NODE_ENV:'production',GOLDDROP_QUEUE_INGEST_ENABLED:'true',TELEMETRY_QUEUE_QUALITY_ENABLED:'true',GOLDDROP_QUEUE_INGEST_TOKEN:token};
let pg,db,post,weather,sessions,lastError,failWeather=false;
function load(name,imports={}){
  const js=ts.transpileModule(fs.readFileSync(path.join(root,name),'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
  }).outputText;
  const exports={};
  vm.runInNewContext(js,{exports,process:{env},Date,console,require:key=>{
    if(key==='@prisma/client')return {Prisma};
    if(key==='@/lib/db')return {db};
    if(Object.hasOwn(imports,key))return imports[key];
    throw Error('Missing isolated import: '+key);
  }});
  return exports;
}
const query=async(sql,values=[])=>(await pg.query(sql,values)).rows;
async function setup(){
  const empty=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'gd-queue-schema-'));
  const schema=execFileSync(process.execPath,[require.resolve('prisma/build/index.js'),'migrate','diff','--from-empty',
    '--to-schema-datamodel',path.join(root,'prisma/schema.prisma'),'--script'],{cwd:empty,encoding:'utf8',env:{
      ...process.env,DATABASE_URL:'postgresql://invalid.invalid/unused',DIRECT_URL:'postgresql://invalid.invalid/unused',
      CHECKPOINT_DISABLE:'1',PRISMA_HIDE_UPDATE_MESSAGE:'1'
    }});
  pg=new PGlite('memory://');
  await pg.exec(schema);
  await pg.exec(fs.readFileSync(path.join(root,'prisma/migrations/20261216093000_golddrop_queue/migration.sql'),'utf8'));
  await pg.exec(`INSERT INTO "Organization"(id,name,"updatedAt") VALUES ('o','fixture',now());
    INSERT INTO "Site"(id,"organizationId",name,region,timezone,"gatewayStatus","updatedAt") VALUES
      ('${siteId}','o','GoldDrop','test','America/Los_Angeles','offline',now());
    INSERT INTO "Device"(id,"siteId",name,"plcModel",protocol,status,"updatedAt") VALUES
      ('${deviceId}','${siteId}','test','PR1','test','offline',now())`);
  db={
    $queryRaw(strings,...args){const q=Prisma.sql(strings,...args);return query(q.text,q.values);},
    $transaction:fn=>pg.transaction(async tx=>{
      const rows=async(sql,...args)=>{try{return (await tx.query(sql,args)).rows;}
        catch(e){lastError=e;throw e;}};
      return fn({$queryRawUnsafe:rows,$executeRawUnsafe:rows});
    })
  };
  weather=load('server/saved-event-weather.ts',{'@/lib/cycle-weather':{},'./site-weather-service':{}});
  sessions=load('server/repositories/golddrop-sessions.ts',{
    '../../lib/equipment/pump-sessions':require('../lib/equipment/pump-sessions.ts'),
    '../golddrop-pump-temperature':load('server/golddrop-pump-temperature.ts')
  });
  post=load('app/api/ingest/queue/route.ts',{
    '@/server/telemetry-queue/handler.cjs':require('../server/telemetry-queue/handler.cjs'),
    '@/server/saved-event-weather':{attachSavedEventWeather:(...args)=>{
      if(failWeather)throw Error('Weather unavailable');
      return weather.attachSavedEventWeather(...args);
    }}
  }).POST;
}
let start;
const at=n=>new Date(start+n*3000).toISOString();
function sample(sequence,overrides={},observedAt=at(sequence)){
  const values={ch1_system_on:1,ch1_chiller_run:1,ch1_setpoint_c:-30,ch1_temperature_c:-24,
    ch1_low_pressure:8,ch1_high_pressure:150,ch1_compressor_runtime_min:1000,
    golddrop_liquid_pump_on:1,ke2_observed_at_ms:Date.parse(observedAt),ke2_data_valid:1,
    ke2_communication_connected:1,ke2_fahrenheit_verified:1,ke2_alarms_valid:1,ke2_suction_pressure:5.8,
    ke2_valve_position:24.4,ke2_read_sequence:sequence,...overrides};
  return {id:'s:'+sequence,session:'s',sequence,scope,observedAt,type:'sample',
    signals:profile.mappings.map(m=>{
      const value=Object.hasOwn(values,m.key)?values[m.key]:m.key.endsWith('_valid')?1:0;
      return {...m,value,quality:value===null?'missing':'good'};
    })};
}
async function send(records,expected=200){
  lastError=null;
  const batchId=createHash('sha256').update(JSON.stringify(records)).digest('hex');
  const result=await post(new Request('https://perma.cool/api/ingest/queue',{method:'POST',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({scope,records,batchId})}));
  const answer=await result.json();
  if(result.status!==expected&&lastError)throw lastError;
  assert.equal(result.status,expected,JSON.stringify(answer));
  if(expected===200)assert.deepEqual(answer,{scope,batchId,committed:true,ids:records.map(r=>r.id)});
  return answer;
}
const list=async()=>query('SELECT * FROM "EquipmentEvent" ORDER BY "occurredAt", "eventType"');
const alerts=async()=>query('SELECT * FROM "Alert" ORDER BY id');
const count=async name=>(await query('SELECT count(*)::int AS n FROM "' + name + '"'))[0].n;
test('GoldDrop website | isolated PostgreSQL',async t=>{
  t.after(()=>pg?.close());
  await setup();
  start=Date.now()-50000;
  await query(`INSERT INTO "SiteWeatherSnapshot" ("siteId","slotAt","observedAt","temperatureF","humidityPercent","wetBulbF","dewpointF",station)
    VALUES ($1,$2,$2,67,47,60,45,'past'),($1,$3,$3,82,35,62,49,'future')`,[siteId,at(-10),at(100)]);
  const off={golddrop_liquid_pump_on:0};
  const stopped={...off,ch1_chiller_run:0};
  const a=[sample(1),sample(2,off),sample(3),sample(4,{ch1_chiller_run:0,ch1_temperature_c:-31}),sample(5)];
  const b=[sample(6,off),sample(7,{...stopped,ch1_high_pressure_stop:1,ke2_alarm_mask:4})];
  await t.test('five-sample window, cycle, adjacent pump edges and weather',async()=>{
    await send(a);
    assert.deepEqual((await list()).map(e=>e.eventType),['liquid_pump_off','liquid_pump_on','reached_temperature','compressor_started']);
    assert.equal(await count('TelemetrySample'),5*49);
    assert.equal(await count('EventAmbientWeather'),4);
    assert((await query('SELECT * FROM "EventAmbientWeather"')).every(w=>w.temperatureF===67&&w.wetBulbF===60&&w.station==='past'));
    assert.equal((await query('SELECT status FROM "Device"'))[0].status,'online');
    assert.equal((await query('SELECT "gatewayStatus" FROM "Site"'))[0].gatewayStatus,'online');
    assert.equal((await query('SELECT "lastObservedRunAt" FROM "DeviceDisplaySnapshot"'))[0].lastObservedRunAt.toISOString(),at(5));
  });
  await t.test('next window closes a session; charts read CH1, KE2 and historical °F',async()=>{
    await send(b);
    const index=await sessions.sessionIndex(db,Date.now());
    assert.equal(index.sessions.length,1);
    assert.equal(index.sessions[0].start,Date.parse(at(2)));
    assert.equal(index.sessions[0].on,Date.parse(at(3)));
    assert.deepEqual([...index.sessions[0].targets],[-30]);
    const trace=await sessions.sessionTrace(db,Date.parse(at(6)),0);
    assert.equal(trace.temperature.length,4);assert.equal(trace.temperature[2][1],-31);
    assert.equal(trace.pressure[2][1],5.8);assert.equal(trace.targets[0],-30);
    assert.deepEqual((await alerts()).map(a=>a.status),['open','open']);
  });
  await t.test('receipt retry, conflict, malformed batch and transaction rollback',async()=>{
    const events=await count('EquipmentEvent');
    await send(a);await send(b);
    assert.equal(await count('queue_history'),7);
    assert.equal(await count('EquipmentEvent'),events);
    assert.equal(await count('EventAmbientWeather'),events);
    await send([sample(2)],409);
    await send([sample(8),sample(9,{ch1_system_on:2})],400);
    assert.equal(await count('queue_history'),7);
    assert.equal(await count('EquipmentEvent'),events);
    assert.equal(await count('TelemetrySample'),7*49);
    assert.deepEqual((await alerts()).map(a=>a.status),['open','open']);
  });
  await t.test('missing pressure/KE2 hold alerts; confirmed good reading resolves',async()=>{
    await send([sample(8,{...stopped,ch1_high_pressure_stop:null,ke2_alarms_valid:0})]);
    assert.deepEqual((await alerts()).map(a=>a.status),['open','open']);
    await send([sample(9,stopped)]);
    assert.deepEqual((await list()).filter(e=>e.occurredAt.toISOString()===at(9)).map(e=>e.eventType),
      ['alarm_cleared','high_pressure_cleared']);
    assert.deepEqual((await alerts()).map(a=>a.status),['resolved','resolved']);
    await send(b);
    assert.deepEqual((await alerts()).map(a=>a.status),['resolved','resolved']);
  });
  await t.test('late predecessor fills history, no false live alarm or duplicate edge',async()=>{
    await send([sample(11)]);
    await send([sample(10,{...stopped,ch1_high_pressure_stop:1,ke2_alarm_mask:4})]);
    assert.deepEqual((await alerts()).map(a=>a.status),['resolved','resolved']);
    const history=await list();
    assert.equal(history.filter(e=>e.eventType==='high_pressure_stop').length,2);
    assert.equal(history.filter(e=>e.eventType==='liquid_pump_on').length,2);
    assert.equal((await query(`SELECT "latestValue" FROM "TelemetryPoint" WHERE key='ch1_high_pressure_stop'`))[0].latestValue,0);
    const source={type:'alarm',id:'trip',scope,alarmKey:'high_pressure_stop',epoch:1,sequence:1,
      state:'raised',startedAt:at(10),observedAt:at(10)};
    await send([source]);
    assert.equal((await list()).length,history.length);
    assert.deepEqual((await alerts()).map(a=>a.status),['resolved','resolved']);
  });
  await t.test('weather outage does not reject events; reconcile from past readings only',async()=>{
    failWeather=true;
    await send([sample(12,{ch1_setpoint_c:-35})]);
    failWeather=false;
    assert.equal(await count('EventAmbientWeather'),await count('EquipmentEvent')-1);
    assert.equal(await weather.attachSavedEventWeather(siteId),1);
    assert.equal(await weather.attachSavedEventWeather(siteId),0);
    await send([sample(13,{...off,ch1_setpoint_c:-35})]);
    const index=await sessions.sessionIndex(db,Date.now());
    assert.deepEqual([...index.sessions[0].targets],[-30,-35]);
    assert.equal(index.sessions.length,2);
  });
  await t.test('same explicit pump command and coincident sample generate one event',async()=>{
    const source={scope,id:'pump',type:'event',channel:10,semantics:'command',name:'liquid_pump_on',observedAt:at(14)};
    await send([source,sample(14)]);
    assert.equal((await list()).filter(e=>e.eventType==='liquid_pump_on'&&e.occurredAt.toISOString()===at(14)).length,1);
    assert.equal(await count('EventAmbientWeather'),await count('EquipmentEvent'));
  });
});

test('GoldDrop | committed handoff, 45s pump replay and quality withdrawal',async t=>{
  await setup();
  t.after(()=>pg.close());
  start=Date.now()-225000;
  const off={ch1_system_on:0,ch1_chiller_run:0,golddrop_liquid_pump_on:0};
  const marked=(sequence,seconds,values={})=>({
    ...sample(sequence,{...off,...values},at(seconds/3)),acquisition:{pumpTimeline:'golddrop-ch10-v1'}
  });
  const {attachTelemetryQuality}=load('server/telemetry-quality.ts',{
    '@/server/telemetry-queue/golddrop-profile.cjs':{default:profile}
  });
  const read=async()=>attachTelemetryQuality(siteId,await query('SELECT * FROM "TelemetryPoint" WHERE "deviceId"=$1',[deviceId]));
  await query(`INSERT INTO "TelemetryPoint"(id,"deviceId",key,label,unit,"latestValue","latestTimestamp","updatedAt")
    SELECT 'legacy-'||key,$1,key,key,unit,value,$2,now()
    FROM jsonb_to_recordset($3) AS measured(key text,unit text,value float8)`,
    [deviceId,at(10),JSON.stringify(marked(1,30).signals)]);
  const legacy=async()=>{
    const points=await read();
    assert.equal(points.length,49);
    assert.ok(points.every(p=>p.quality===undefined && p.latestTimestamp.getTime()===Date.parse(at(10))));
  };
  await legacy();
  await send([marked(1,3),marked(2,100,{ch1_system_on:2})],400);
  assert.equal(await count('queue_latest'),0);
  await legacy();
  await send([marked(1,3)]);
  await legacy();
  await send([marked(2,100)]);
  const resting=await read();
  assert.equal(resting.length,49);
  assert.ok(resting.every(p=>p.quality==='good' && p.freshnessMode==='off' && p.staleAfterMs===215000));
  const edge=(name,seconds)=>({id:'command:'+name,scope,type:'event',channel:10,semantics:'command',
    name:'liquid_pump_'+name,observedAt:at(seconds/3)});
  const on=edge('on',120),stop=edge('off',165);
  const batch=[marked(3,121,{golddrop_liquid_pump_on:1}),marked(4,166)];
  const pumps=async()=>(await list()).filter(e=>e.eventType.startsWith('liquid_pump_'));
  await send(batch);
  assert.equal((await pumps()).length,0);
  await send([stop]);await send([on]);
  await send(batch);await send([on,stop]);
  const history=await pumps();
  assert.deepEqual(history.map(e=>e.eventType),['liquid_pump_on','liquid_pump_off']);
  assert.equal(history[1].occurredAt-history[0].occurredAt,45000);
  await send([marked(5,200,{ch1_temperature_c:null})]);
  const last=await read(),temp=last.find(p=>p.key==='ch1_temperature_c');
  assert.equal(temp.quality,'missing');
  assert.equal(last.filter(p=>p.quality==='good').length,48);
  assert.equal((await pumps()).length,2);
  await send([marked(6,210,{ch1_temperature_c:-28})]);
  assert.ok((await read()).every(p=>p.quality==='good'));
});

// Supply the local release's node-red source folder as the optional third argument.
// Run a second isolated database: the receiver pins the first collector session.
if(process.argv[3])test('Packaged collector: actual read decoder → SQLite → route → sessions → exact receipt',async t=>{
  const dir=path.resolve(process.argv[3]);
  const {Collector}=require(path.join(dir,'collector.cjs'));
  const {Store}=require(path.join(dir,'queue.cjs'));
  const {Reads}=require(path.join(dir,'binding.cjs'));
  const producer=require(path.join(dir,'golddrop-profile.cjs'));
  assert.deepEqual(producer,profile);
  await setup();
  const store=new Store(':memory:',scope,1000,{freeBytes:()=>2e9});
  t.after(async()=>{store.close();await pg.close();});
  const collector=new Collector(store,producer.mappings);
  let elapsed=0;
  const base=Date.now()-16000,replies=[];
  const reads=new Reads({request:r=>replies.push(r),now:()=>elapsed,wall:()=>base+elapsed,
    sample:(stamp,signals,details)=>collector.sample(stamp,signals,details)});
  for(let seq=1;seq<=5;seq++){
    elapsed=(seq-1)*3000;
    const pac={CH1_Temperature:-32,CH1_TemperatureSetpointC_pstv:-35,CH1_HighPressure:137,
      CH1_LowPressure:8,CH1_ChillerRun:1,CH1_SystemOn:1,CH1_HighPressureStop:0,
      CH1_CompressorTotalRunTimeMin:'5083',CH2_doLiquidPump:[1,0,1,1,0][seq-1]};
    const tables={d:[0,seq,0,1,0,0],r:[0,0,54,58,-320,-374,0,244,0,0],
      l:['SH: 5.4','P: 5.8','T: -32','Sat: -37.4','V: 24.4','LIVE - FAH verified - read '+seq]};
    assert(reads.begin('snapshot'));
    while(replies.length){
      const m=replies.shift();elapsed+=30;
      assert(reads.reply({...m,payload:m.step?tables[m.step[0]]:pac[m.source]}));
    }
  }
  const batch=store.batch(true,20);
  assert.equal(batch.records.length,5);
  const ack=await send(batch.records);
  assert.equal(ack.batchId,batch.batchId);
  assert.equal(await count('queue_history'),5);
  assert.equal(await count('EquipmentEvent'),3);
  assert.equal(await count('Alert'),0);
  const index=await sessions.sessionIndex(db,Date.now());
  assert.equal(index.sessions.length,1);
  assert.deepEqual([...index.sessions[0].targets],[-35]);
  const trace=await sessions.sessionTrace(db,index.sessions[0].end,0);
  assert.equal(trace.temperature[1][1],-32);assert.equal(trace.pressure[1][1],5.8);
  assert.equal((await query(`SELECT count(*)::int AS n FROM "TelemetrySample" WHERE key='ke2_suction_pressure'`))[0].n,4);
  assert.equal((await query(`SELECT body FROM queue_history WHERE id=$1`,[batch.records[0].id]))[0].body.signals[0].readAt,
    batch.records[0].signals[0].readAt);
  store.acknowledge(batch,ack);
  assert.equal(store.count(),0);
});
