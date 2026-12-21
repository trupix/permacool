'use strict';
// Offline only. Exercise the real release POST and quality module with an in-memory Prisma stand-in.
const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const {randomBytes,createHash}=require('node:crypto');
const ts=require('typescript'),test=require('node:test');
const profile=require('../server/telemetry-queue/golddrop-profile.cjs');
const {instant,order}=require('../server/telemetry-queue/time-order.cjs');
const {mergeTelemetryPoints}=require('../lib/telemetry-groups.ts');
const {scope,deviceId,siteId}=profile;
const token=randomBytes(32).toString('hex'), origin='https://perma.cool';
const enabled={NODE_ENV:'production',VERCEL_ENV:'production',GOLDDROP_QUEUE_INGEST_ENABLED:'true',TELEMETRY_QUEUE_QUALITY_ENABLED:'true',GOLDDROP_QUEUE_INGEST_TOKEN:token};
const now=Date.now(),at=age=>new Date(now-age);
class Clock extends Date{static now(){return now;}}
function load(file,db,env){
  const api={};
  const code=ts.transpileModule(fs.readFileSync(path.join(__dirname,'..',file),'utf8'),{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}
  }).outputText;
  vm.runInNewContext(code,{exports:api,process:{env},Date:Clock,console:{error(){}},require:n=>{
    if(n==='@/lib/db')return {db};
    if(n==='@/server/saved-event-weather')return {attachSavedEventWeather:db.weather};
    if(n==='@/server/telemetry-queue/golddrop-profile.cjs')return profile;
    if(n==='@/server/telemetry-queue/handler.cjs')return require('../server/telemetry-queue/handler.cjs');
    throw Error('Unexpected dependency '+n);
  }});
  return api;
}
const sample={
  scope,id:'session:1',session:'session',sequence:1,type:'sample',observedAt:'2026-11-01T01:30:00-07:00',
  signals:profile.mappings.map(m=>({...m,value:m.key==='ke2_observed_at_ms'?Date.parse('2026-11-01T08:30:00Z'):m.unit==='bool'?1:20,quality:'good'}))
};
const batch=records=>({scope,records,batchId:createHash('sha256').update(JSON.stringify(records)).digest('hex')});
function send(post,body=batch([sample]),{url=origin,auth=token,mime='application/json'}={}){
  return post(new Request(url+'/api/ingest/queue',{method:'POST',headers:{Authorization:'Bearer '+auth,'Content-Type':mime},
    body:typeof body==='string'?body:JSON.stringify(body)}));
}
test('Production gates, auth, envelope and record scope reject before database use',async()=>{
  let calls=0;
  const post=env=>load('app/api/ingest/queue/route.ts',{$transaction(){calls++;throw Error();}},env).POST;
  for(const env of [{},{...enabled,NODE_ENV:'test'},{...enabled,VERCEL_ENV:'preview'},{...enabled,GOLDDROP_QUEUE_INGEST_ENABLED:'false'},{...enabled,TELEMETRY_QUEUE_QUALITY_ENABLED:'false'}])
    assert.equal((await send(post(env))).status,404);
  for(const env of [{...enabled,GOLDDROP_QUEUE_INGEST_TOKEN:'x'},{...enabled,TELEMETRY_INGEST_TOKEN:token}])
    assert.equal((await send(post(env))).status,503);
  const active=post(enabled);
  for(const url of ['http://perma.cool','https://127.0.0.1','https://other.invalid'])
    assert.equal((await send(active,undefined,{url})).status,404);
  assert.equal((await send(active,undefined,{auth:'wrong'})).status,401);
  assert.equal((await send(active,undefined,{mime:'application/jsonp'})).status,415);
  assert.equal((await send(active,'{')).status,400);
  const ok=batch([sample]);
  for(const body of [{...ok,scope:'golddrop-local-test'},{...ok,siteId:'other'},batch([{...sample,scope:'golddrop-local-test'}]),batch([{...sample,deviceId:'other'}])])
    assert.equal((await send(active,body)).status,403);
  for(const body of [batch([]),batch(Array(101).fill(sample)),{...ok,batchId:'bad'},batch([sample,sample])])
    assert.equal((await send(active,body)).status,400);
  assert.equal(calls,0);
});
test('UTC transaction, combined point/sample batches, pump, alarm, gap and exact commit receipt',async()=>{
  const sqls=[];
  const savedEvents=new Map();
  const rows=async(sql,...args)=>{
    sqls.push([sql,...args]);
    if(sql.startsWith('INSERT INTO "EquipmentEvent"')){
      const drafts=args.length===1?JSON.parse(args[0]):[{id:args[0],dedupeKey:args[6]}];
      const inserted=[];
      for(const e of drafts)if(!savedEvents.has(e.dedupeKey)){
        savedEvents.set(e.dedupeKey,e.id);inserted.push({id:e.id});
      }
      return inserted;
    }
    if(sql.startsWith('INSERT INTO queue_history'))return [{id:args[1]}];
    if(sql.startsWith('SELECT id FROM "Device"')){assert.deepEqual(args,[deviceId,siteId]);return [{id:deviceId}];}
    if(sql.startsWith('SELECT * FROM queue_alarm_cursor'))return [{epoch:0,sequence:0}];
    return [];
  };
  let fail=false;
  const db={$transaction:async fn=>{await fn({$executeRawUnsafe:rows,$queryRawUnsafe:rows});if(fail)throw Error('commit failed');}};
  const weather=[];
  db.weather=async (site,ids)=>weather.push([site,ids]);
  const post=load('app/api/ingest/queue/route.ts',db,enabled).POST;
  const common={scope,observedAt:sample.observedAt};
  const body=batch([sample,{...common,id:'event:1',type:'event',name:'liquid_pump_on',channel:10,semantics:'command'},
    {...common,id:'alarm:1',type:'alarm',alarmKey:'high_pressure_stop',startedAt:sample.observedAt,epoch:1,sequence:1,state:'raised'},
    {...common,id:'gap:1',type:'gap',name:'history_interrupted',reason:'source_restart'}]);
  const res=await send(post,body);
  assert.equal(res.status,200);assert.equal(res.headers.get('cache-control'),'no-store');
  assert.deepEqual(await res.json(),{scope,batchId:body.batchId,committed:true,ids:body.records.map(r=>r.id)});
  assert.equal(sqls[0][0],"SET LOCAL TIME ZONE 'UTC'");
  const count=table=>sqls.filter(([s])=>s.includes('INSERT INTO "'+table+'"')).length;
  assert.equal(count('TelemetryPoint'),1);assert.equal(count('TelemetrySample'),1);
  // Explicit pump/trip/gap plus the sample-derived batch. Pressure is shared,
  // and the sample's KE2 alarm mask adds a separate history item.
  assert.equal(count('EquipmentEvent'),4);assert.equal(count('Alert'),1);
  assert.equal(savedEvents.size,4);
  assert.equal(weather.length,1);assert.equal(weather[0][0],siteId);
  assert.deepEqual([...weather[0][1]],[...savedEvents.values()]);
  const history=sqls.find(([s])=>s.startsWith('INSERT INTO queue_history'));
  assert.equal(history[4].toISOString(),'2026-11-01T08:30:00.000Z');
  assert.equal(JSON.parse(history[6]).observedAt,sample.observedAt);
  const invalid={...sample,signals:[...sample.signals.slice(0,8),{...sample.signals[8],source:'other'}]};
  assert.equal((await send(post,batch([invalid]))).status,400);
  assert.equal((await send(post,batch([{...body.records[2],alarmKey:'constructor'}]))).status,400);
  for(const suffix of ['-00:00','+14:01','-14:01','+15:00','-23:59']){
    const invalidTime='2026-11-01T01:30:00'+suffix;
    assert.equal((await send(post,batch([{...sample,observedAt:invalidTime}]))).status,400);
    assert.equal((await send(post,batch([{...body.records[2],startedAt:invalidTime}]))).status,400);
  }
  fail=true;
  const failed=await send(post);
  assert.equal(failed.status,503);assert.equal((await failed.json()).committed,undefined);
});
test('DST fold, invalid instants, sequence and session rules survive clock movement',()=>{
  assert.equal(Date.parse(instant('2026-11-01T01:30:00-08:00'))-Date.parse(instant(sample.observedAt)),3600000);
  for(const value of ['2026-11-01T01:30:00','2026-02-30T02:00:00Z','9999-12-31T23:59:59-14:00','BAD'])assert.throws(()=>instant(value));
  for(const suffix of ['Z','+00:00','-13:59','+13:59','-14:00','+14:00']){
    const valid='2026-11-01T01:30:00'+suffix;
    assert.equal(instant(valid),new Date(valid).toISOString());
  }
  const signal=sample.signals[0];
  const prior={observed_at:at(3000),body:order({...sample,observedAt:at(3000).toISOString()},signal,null).body};
  const newer=order({...sample,sequence:2,observedAt:at(6000).toISOString()},signal,prior);
  assert.equal(newer.body.quality,'clock');
  assert.equal(order({...sample,sequence:2,observedAt:at(-6000).toISOString()},signal,prior).body.quality,'clock');
  assert.throws(()=>order({...sample,session:'other'},signal,prior),/session conflict/);
  const old={key:signal.key,deviceId,latestTimestamp:at(3000).toISOString(),qualitySession:'a',qualitySequence:1,quality:'good'};
  const rollback={...old,latestTimestamp:at(6000).toISOString(),qualitySequence:2,quality:'clock'};
  assert.equal(mergeTelemetryPoints([old],[rollback])[0],rollback);
  assert.equal(mergeTelemetryPoints([rollback],[old])[0],rollback);
  const legacy={key:old.key,deviceId,latestTimestamp:old.latestTimestamp};
  const missing={...old,quality:'missing'};
  assert.equal(mergeTelemetryPoints([missing],[legacy])[0],missing);
  const newerPoint={...legacy,latestTimestamp:at(1000).toISOString()};
  assert.equal(mergeTelemetryPoints([missing],[newerPoint])[0],newerPoint);
  assert.equal(mergeTelemetryPoints([{...legacy,quality:'unknown'}],[legacy])[0],legacy);
});
test('On 60 s, verified Off 215 s, exact point match, invalid metadata and read failure',async()=>{
  let rows,fail=false;
  const db={$queryRaw:async(strings,bound)=>{assert.equal(bound,scope);if(fail)throw Error('unavailable');return rows;}};
  const api=load('server/telemetry-quality.ts',db,enabled);
  function make(mode,age){
    const point=(key,latestValue)=>({deviceId,key,latestValue,latestTimestamp:at(age),unit:profile.mappings.find(m=>m.key===key).unit});
    const pts=[point('ch1_temperature_c',-40),point('ch1_system_on',mode)];
    rows=pts.map(p=>({signal:p.key,observed_at:at(age),body:{...profile.mappings.find(m=>m.key===p.key),quality:'good',value:p.latestValue,_capture:{session:'a',sequence:4}}}));
    return pts;
  }
  const q=async p=>(await api.attachTelemetryQuality(siteId,p))[0].quality;
  for(const [mode,age,expected] of [[1,59999,'good'],[1,60000,'stale'],[0,214999,'good'],[0,215000,'stale'],[2,90000,'stale'],[0,-6000,'clock']])
    assert.equal(await q(make(mode,age)),expected);
  let p=make(0,125000);rows[1].body.source='wrong';assert.equal(await q(p),'stale');
  p=make(0,125000);rows[1].body.quality='invalid';assert.equal(await q(p),'stale');
  p=make(0,125000);rows[1].observed_at=at(-6000);assert.equal(await q(p),'stale');
  for(const quality of ['invalid','missing','clock','unknown','uncommissioned']){
    p=make(0,125000);rows[0].body.quality=quality;assert.equal(await q(p),quality);
  }
  for(const changed of [{latestValue:-30},{unit:'C'},{latestTimestamp:at(3100)}]){
    p=make(1,3000);Object.assign(p[0],changed);assert.equal(await q(p),'unknown');
  }
  p=make(1,3000);fail=true;assert.equal(await q(p),'unknown');
  assert.equal(await api.attachTelemetryQuality('other',p),p);
  assert.equal(await load('server/telemetry-quality.ts',db,{}).attachTelemetryQuality(siteId,p),p);
  p[0].deviceId='other';assert.equal(await q(p),undefined);
});
test('GoldDrop · safe legacy-to-queue handoff for all readings',async()=>{
  const points=profile.mappings.map(m=>({key:m.key,deviceId,unit:m.unit,
    latestValue:m.unit==='bool'?0:12,latestTimestamp:at(3000)}));
  const makeRows=ms=>points.map((p,i)=>({signal:p.key,observed_at:at(ms),
    body:{...profile.mappings[i],value:p.latestValue,quality:'good',_capture:{session:'s',sequence:4}}}));
  let rows=[],fail=false;
  const api=load('server/telemetry-quality.ts',{$queryRaw:async()=>{
    if(fail)throw Error('unavailable');
    return rows;
  }},enabled);
  const read=()=>api.attachTelemetryQuality(siteId,points);
  assert.equal(await read(),points,'empty cursors leave legacy data alone');
  rows=makeRows(4000);
  assert.equal(await read(),points,'complete older backlog is not current');
  rows[0].body.quality='clock';
  assert.equal((await read())[0].quality,'clock','a clock correction is not a backlog');
  rows=makeRows(4000);
  rows[0].body=null;
  assert((await read()).every(p=>p.quality==='unknown'),'malformed metadata cannot silently fall back');
  rows=makeRows(4000);
  rows[0].observed_at=null;
  assert.equal((await read())[0].quality,'unknown');
  rows=makeRows(4000);
  rows.pop();
  assert((await read()).every(r=>r.quality==='unknown'),'incomplete data cannot claim health');
  rows=makeRows(3000);
  assert.equal((await read()).filter(p=>p.quality==='good').length,49);
  const temp=rows.find(r=>r.signal==='ch1_temperature_c');
  temp.body.value=-77;
  assert.equal((await read()).find(p=>p.key===temp.signal).quality,'unknown');
  temp.body.quality='missing';temp.body.value=null;
  assert.equal((await read()).find(p=>p.key===temp.signal).quality,'missing');
  const sys=rows.find(r=>r.signal==='ch1_system_on');
  const withoutCommand=points.filter(p=>p.key!=='ch1_system_on');
  assert((await api.attachTelemetryQuality(siteId,withoutCommand)).every(p=>p.freshnessMode==='unknown'));
  const savedBody=sys.body;
  sys.body=null;
  assert((await read()).every(p=>p.freshnessMode==='unknown'));
  sys.body=savedBody;
  sys.body.quality='invalid';
  assert((await read()).every(p=>p.freshnessMode==='unknown'));
  fail=true;
  assert((await read()).every(p=>p.quality==='unknown'),'lookup failure cannot grant legacy display');
});
