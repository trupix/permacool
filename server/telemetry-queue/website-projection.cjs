'use strict';
const {createHash}=require('node:crypto');
const {projectAlarm}=require('./alarm-projection.cjs');
const {projectSamples}=require('./sample-projection.cjs');
const id=(...parts)=>'queue_'+createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const {instant}=require('./time-order.cjs');
const readKey=/^source:golddrop-pump:read:([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}):([1-9]\d{0,15})$/;
// Both delivery orders name the same row. A later verified PAC timestamp may
// refine a provisional sample time, not change a command or rewrite raw history.
async function savePump(tx,profile,r,eventIds,sampleAt=null){
 const key=id(r.scope,r.id);
 const provisional=r.origin==='sample-change';
 if(provisional&&(!readKey.test(r.id)||r.id!=='source:'+r.sourceId))throw Error('Invalid pump source identity');
 const dedupe=[profile.siteId,profile.deviceId,'CH1',r.name,provisional?r.id:r.observedAt].join(':');
 const args=[key,profile.siteId,profile.deviceId,r.name,
   'Liquid pump turned '+(r.name==='liquid_pump_on'?'on':'off')+' (channel 10 command)',r.observedAt,dedupe];
 const conflict=sampleAt?`DO UPDATE SET "occurredAt"=EXCLUDED."occurredAt"
   WHERE "EquipmentEvent".id=EXCLUDED.id AND "EquipmentEvent"."siteId"=EXCLUDED."siteId"
    AND "EquipmentEvent"."deviceId"=EXCLUDED."deviceId" AND "EquipmentEvent"."eventType"=EXCLUDED."eventType"
    AND "EquipmentEvent"."occurredAt"=$8::timestamp`:'DO NOTHING';
 if(sampleAt)args.push(sampleAt);
 await tx.query(`INSERT INTO "EquipmentEvent"(id,"dedupeKey","siteId","deviceId",channel,"eventType",message,"occurredAt")
   VALUES($1,$7,$2,$3,'CH1',$4,$5,$6) ON CONFLICT ("dedupeKey") ${conflict}`,args);
 eventIds.add(key);
}
const pacZone=new Intl.DateTimeFormat('en-US',{timeZone:'America/Los_Angeles',hourCycle:'h23',
 year:'numeric',month:'numeric',day:'numeric',hour:'numeric',minute:'numeric',second:'numeric',fractionalSecondDigits:3});
function pacTuple(time){
 const p=Object.fromEntries(pacZone.formatToParts(time).map(({type,value})=>[type,Number(value)]));
 return [p.month,p.day,p.year,new Date(Date.UTC(p.year,p.month-1,p.day)).getUTCDay(),p.hour,p.minute,p.second,p.fractionalSecond].join('.')+'.';
}
async function refinePump(tx,profile,r,eventIds){
 const e=r.acquisition?.systemEvidence;
 if(r.acquisition?.pumpTimeline!=='golddrop-ch10-v1'||e?.reporter!=='S2'||
    e.pumpSource!=='CH2_doLiquidPump'||e.version!==2||e.semantics!=='command')return;
 for(const note of e.notices){
  for(const edge of note.edges||[]){
   if(!edge.matchedSample||!edge.confirmedAt)continue;
   const match=readKey.exec(edge.matchedSample);
   const at=Date.parse(instant(edge.confirmedAt)),start=Date.parse(instant(edge.bracketStart));
   const end=Date.parse(instant(edge.sampleAt));
   if(!match||match[1]!==r.session||Number(match[2])>=r.sequence||
      ![0,1].includes(edge.pump)||![0,1,2,3].includes(edge.before)||(edge.before>>1)===edge.pump||
      !Number.isSafeInteger(edge.sequence)||edge.sequence<1||edge.sequence>note.sequence||
      at<=start-500||at>end+1000||end<=start||end-start>=215000||
      end>Date.parse(instant(note.receivedAt))+1000||at>Date.parse(instant(note.receivedAt))+5000||
      pacTuple(at)!==edge.pacLocal||pacTuple(at-3600000)===edge.pacLocal||pacTuple(at+3600000)===edge.pacLocal)
     throw Error('Invalid pump timestamp evidence');
   await savePump(tx,profile,{scope:r.scope,id:edge.matchedSample,sourceId:edge.matchedSample.slice(7),
      origin:'sample-change',name:edge.pump?'liquid_pump_on':'liquid_pump_off',observedAt:edge.confirmedAt},
      eventIds,edge.sampleAt);
  }
 }
}
// Runs INSIDE receiver transaction. Uses existing website column names.
// No database credentials, connections, production route or control operations.
function websiteProjection(profile,eventIds=new Set()){
 const allowed=new Map(profile.mappings.map(m=>[m.key,m]));
 const project=async(tx,r,ordering)=>{
  if(r.scope!==profile.scope)throw Error('Scope mismatch');
  const device=await tx.query('SELECT id FROM "Device" WHERE id=$1 AND "siteId"=$2',[profile.deviceId,profile.siteId]);
  if(device.rows.length!==1)throw Error('Unknown device for site');
  if(r.type==='sample'){
   if(r.id!==r.session+':'+r.sequence)throw Error('Invalid sample identity');
   if(!Array.isArray(r.signals)||r.signals.length!==allowed.size||new Set(r.signals.map(s=>s.key)).size!==r.signals.length)throw Error('Invalid signals');
   const points=[];
   const signals=new Map(r.signals.map(s=>[s.key,s]));
   const good=k=>signals.get(k)?.quality==='good' && signals.get(k).value===1;
   const clock=signals.get('ke2_observed_at_ms');
   if(clock?.quality!=='good'||clock.value!==Date.parse(r.observedAt))throw Error('Invalid KE2 observation timestamp');
   await tx.query(`UPDATE "Device" SET "lastSeenAt"=GREATEST("lastSeenAt",$2::timestamp)
     WHERE id=$1 AND $2::timestamp<=CURRENT_TIMESTAMP AT TIME ZONE 'UTC' + interval '5 seconds'`,[profile.deviceId,r.observedAt]);
   for(const s of r.signals){
    const m=allowed.get(s.key);
    if(!m||s.unit!==m.unit||s.source!==m.source||s.semantics!==m.semantics||!['good','missing','invalid','stale','unknown','clock'].includes(s.quality))throw Error('Signal mapping mismatch');
    // Full invalid observation remains in immutable queue_history, not fabricated numeric sample.
    if(s.quality!=='good'){if(s.value!==null)throw Error('Invalid quality value');continue;}
    if(s.key.startsWith('ke2_') && s.semantics==='measurement' &&
       (!good('ke2_data_valid')||!good('ke2_fahrenheit_verified')||!good('ke2_communication_connected')||!good(s.key+'_valid')))
      throw Error('Invalid KE2 measurement quality');
    if(s.key==='ke2_valve_position'&&(s.value<0||s.value>100))throw Error('Invalid valve position');
    if(typeof s.value!=='number'||!Number.isFinite(s.value)||(s.unit==='bool'&&![0,1].includes(s.value)))throw Error('Invalid signal value');
    const d=ordering.get(s.key);
    points.push({sid:id(r.scope,r.id,s.key),pid:id(profile.deviceId,s.key),k:s.key,v:s.value,u:s.unit,update:d.numeric,prior:d.previousNumericAt});
   }
   // Two set operations rather than two network round trips per signal.
   const args=[JSON.stringify(points),profile.deviceId,r.observedAt];
   await tx.query(`INSERT INTO "TelemetrySample"(id,"deviceId",key,value,unit,"capturedAt")
     SELECT sid,$2,k,v,u,$3::timestamp FROM jsonb_to_recordset($1::jsonb) AS p(sid text,k text,v float8,u text)`,args);
   await tx.query(`INSERT INTO "TelemetryPoint"(id,"deviceId",key,label,unit,"latestValue","latestTimestamp","updatedAt")
     SELECT pid,$2,k,k,u,v,$3::timestamp,now() FROM jsonb_to_recordset($1::jsonb) AS p(pid text,k text,v float8,u text,"update" boolean)
     WHERE p."update" ON CONFLICT("deviceId",key) DO UPDATE SET
     unit=EXCLUDED.unit,"latestValue"=EXCLUDED."latestValue","latestTimestamp"=EXCLUDED."latestTimestamp","updatedAt"=now()
     WHERE EXCLUDED."latestTimestamp">"TelemetryPoint"."latestTimestamp" OR "TelemetryPoint"."latestTimestamp"=(
       SELECT prior::timestamptz AT TIME ZONE 'UTC' FROM jsonb_to_recordset($1::jsonb) AS q(k text,prior text) WHERE q.k=EXCLUDED.key)`,args);
   await refinePump(tx,profile,r,eventIds);
  }else if(r.type==='event'){
   if(!['liquid_pump_on','liquid_pump_off'].includes(r.name)||r.channel!==10||r.semantics!=='command')throw Error('Unsupported event mapping');
   await savePump(tx,profile,r,eventIds);
  }
  if(r.type==='alarm'||r.type==='gap')await projectAlarm(tx,r,profile);
  if(r.type!=='sample')eventIds.add(id(r.scope,r.id));
 };
 project.finish=(tx,accepted)=>projectSamples(tx,profile,accepted.filter(x=>x.record.type==='sample'),eventIds);
 return project;
}
module.exports={websiteProjection};
