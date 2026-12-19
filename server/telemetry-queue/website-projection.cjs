'use strict';
const {createHash}=require('node:crypto');
const {projectAlarm}=require('./alarm-projection.cjs');
const {projectSamples}=require('./sample-projection.cjs');
const id=(...parts)=>'queue_'+createHash('sha256').update(JSON.stringify(parts)).digest('hex');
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
  }else if(r.type==='event'){
   if(!['liquid_pump_on','liquid_pump_off'].includes(r.name)||r.channel!==10||r.semantics!=='command')throw Error('Unsupported event mapping');
   const key=id(r.scope,r.id);
   await tx.query(`INSERT INTO "EquipmentEvent"(id,"dedupeKey","siteId","deviceId",channel,"eventType",message,"occurredAt")
    VALUES($1,$7,$2,$3,'CH1',$4,$5,$6) ON CONFLICT ("dedupeKey") DO NOTHING`,[key,profile.siteId,profile.deviceId,r.name,
    'Liquid pump turned '+(r.name==='liquid_pump_on'?'on':'off')+' (channel 10 command)',r.observedAt,
    [profile.siteId,profile.deviceId,'CH1',r.name,r.observedAt].join(':')]);
  }
  if(r.type==='alarm'||r.type==='gap')await projectAlarm(tx,r,profile);
  if(r.type!=='sample')eventIds.add(id(r.scope,r.id));
 };
 project.finish=(tx,accepted)=>projectSamples(tx,profile,accepted.filter(x=>x.record.type==='sample'),eventIds);
 return project;
}
module.exports={websiteProjection};
