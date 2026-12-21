'use strict';
const {createHash}=require('node:crypto');
const {evaluateEquipmentTransitions,pressureObservations}=require('../equipment-events.ts');
const {describeKe2Alarms}=require('../../lib/equipment/ke2-telemetry.ts');
const {instant}=require('./time-order.cjs');

const good = r => (r?.signals || []).filter(s=>s.quality==='good' && Number.isFinite(s.value));
const values = points => new Map(points.map(p=>[p.key,p.value]));
const stateKeys=['ch1_system_on','ch1_chiller_run','ch1_high_pressure_stop','golddrop_liquid_pump_on'];
const deadline = points => points.get('ch1_system_on')===0 ? 215000 : 60000;
function alarmMask(points) {
  const mask=points.get('ke2_alarm_mask');
  if (!['data_valid','communication_connected','fahrenheit_verified','alarms_valid'].every(
    k=>points.get('ke2_'+k)===1) || !Number.isInteger(mask) || mask<0 || mask>65535) return null;
  return mask;
}

// Compare adjacent observations, never the current dashboard value. The previous
// frame supplies only command edges; don't fill missing temperatures from it.
function transitions(profile,previous,current,change={}) {
  const incoming=good(current);
  const before=good(previous);
  const now=values(incoming), prior=values(before);
  const capturedAt=new Date(current.observedAt);
  const input={...profile,siteName:'GoldDrop',capturedAt,incoming,
    previous:before.filter(s=>stateKeys.includes(s.key))};
  const result=evaluateEquipmentTransitions(input);
  // RC6 saves the pump command as an explicit event, before acknowledging its
  // source sequence. Keep every reading, but never turn its later capture time
  // into a second timeline row. Unmarked/older producers keep sample inference.
  const pumpOwned=current.acquisition?.pumpTimeline==='golddrop-ch10-v1';
  const events=result.events.filter(e=>
    !(pumpOwned && (e.eventType==='liquid_pump_on'||e.eventType==='liquid_pump_off')) &&
    !(e.eventType==='reached_temperature' && (now.get('ch1_system_on')!==1 ||
      now.get('ch1_high_pressure_stop')!==0)) &&
    !(e.eventType==='high_pressure_stop' && previous && !prior.has('ch1_high_pressure_stop')));
  function add(eventType,message) {
    events.push({siteId:profile.siteId,deviceId:profile.deviceId,channel:'CH1',eventType,message,
      dedupeKey:[profile.siteId,profile.deviceId,'CH1',eventType,current.observedAt].join(':'),
      occurredAt:capturedAt,processTemperature:now.get('ch1_temperature_c'),temperatureUnit:'°F',
      setpoint:now.get('ch1_setpoint_c'),setpointUnit:'°F',runtimeMinutes:now.get('ch1_compressor_runtime_min'),
      highPressure:now.get('ch1_high_pressure'),lowPressure:now.get('ch1_low_pressure')});
  }
  const target=now.get('ch1_setpoint_c');
  if(target!=null && prior.has('ch1_setpoint_c') && target!==prior.get('ch1_setpoint_c'))
    add('setpoint_changed','CH1 setpoint changed to '+target+'°F');
  // If the preceding sample had no valid alarm reading, the saved lifecycle
  // can still prove an opening/clear. Never interpret the gap itself as Off.
  if(change.pressure && !prior.has('ch1_high_pressure_stop') &&
      !events.some(e=>e.eventType==='high_pressure_stop')){
    if(now.get('ch1_high_pressure_stop')===1)add('high_pressure_stop','GoldDrop compressor - CH1 - HIGH PRESSURE STOP');
    else add('high_pressure_cleared','CH1 high-pressure stop cleared');
  }
  const mask=alarmMask(now), old=alarmMask(prior);
  if(mask!==null && mask!==old && (old!==null || change.ke2 || (!previous && mask!==0)))
    add(mask?'alarm_raised':'alarm_cleared', mask?'KE2 — '+describeKe2Alarms(mask).join(', '):'KE2 alarms cleared');
  return events;
}

async function saveEvents(tx,events,eventIds) {
  if(!events.length)return;
  const rows=events.map(e=>({...e,id:'queue_'+createHash('sha256').update(e.dedupeKey).digest('hex')}));
  const saved=await tx.query(`INSERT INTO "EquipmentEvent"(id,"dedupeKey","siteId","deviceId",channel,"eventType",
      message,"occurredAt","highPressure","lowPressure","processTemperature","temperatureUnit",
      "compressorAmps","runtimeMinutes",setpoint,"setpointUnit")
    SELECT id,"dedupeKey","siteId","deviceId",channel,"eventType",message,"occurredAt","highPressure","lowPressure",
      "processTemperature","temperatureUnit","compressorAmps","runtimeMinutes",setpoint,"setpointUnit"
    FROM jsonb_to_recordset($1::jsonb) AS e(id text,"dedupeKey" text,"siteId" text,"deviceId" text,channel text,
      "eventType" text,message text,"occurredAt" timestamp,"highPressure" float8,"lowPressure" float8,
      "processTemperature" float8,"temperatureUnit" text,"compressorAmps" float8,"runtimeMinutes" float8,
      setpoint float8,"setpointUnit" text)
    ON CONFLICT ("dedupeKey") DO NOTHING RETURNING id`,[JSON.stringify(rows)]);
  for(const e of saved.rows)eventIds.add(e.id);
}

// Acknowledged alarms stay acknowledged while the same fault remains active.
// No missing signal, stale replay, or unverified KE2 packet can clear an alert.
async function syncAlert(tx,profile,id,at,active,message,severity) {
  if(!active){
    const result=await tx.query(`UPDATE "Alert" SET status='resolved',"endedAt"=$2::timestamp,"updatedAt"=now()
      WHERE id=$1 AND status<>'resolved' AND $2::timestamp>GREATEST("startedAt","endedAt") RETURNING id`,[id,at]);
    return result.rows.length>0;
  }
  const result=await tx.query(`INSERT INTO "Alert" AS a (id,"siteId","deviceId",severity,status,message,"startedAt","updatedAt")
    VALUES($1,$2,$3,$4::"AlertSeverity",'open',$5,$6::timestamp,now())
    ON CONFLICT (id) DO UPDATE SET message=EXCLUDED.message,"updatedAt"=now(),"endedAt"=NULL,
      status=CASE WHEN a.status='resolved' OR a.message<>EXCLUDED.message THEN 'open'::"AlertStatus" ELSE a.status END,
      "startedAt"=CASE WHEN a.status='resolved' THEN EXCLUDED."startedAt" ELSE a."startedAt" END
    WHERE (a.status='resolved' OR a.message<>EXCLUDED.message)
      AND EXCLUDED."startedAt">GREATEST(a."startedAt",a."endedAt") RETURNING id`,
    [id,profile.siteId,profile.deviceId,severity,message,at]);
  return result.rows.length>0;
}

async function liveStatus(tx,profile,samples) {
  const changes=new Map();
  let lastPressure,lastMask,online=false;
  for(const {record:r,ordering} of samples){
    const now=values(good(r));
    const age=Date.now()-Date.parse(r.observedAt);
    if(age < -5000 || age>=deadline(now) || !ordering.get('ch1_system_on').latest ||
      ordering.get('ke2_observed_at_ms').body.quality!=='good')continue;
    online=true;
    const trip=now.get('ch1_high_pressure_stop'),mask=alarmMask(now);
    const change={};
    if(trip!==undefined && trip!==lastPressure) {
      const [hp]=pressureObservations({...profile,siteName:'GoldDrop',incoming:good(r)});
      change.pressure=await syncAlert(tx,profile,hp.alertId,r.observedAt,trip===1,hp.message,'critical');
      lastPressure=trip;
    }
    if(mask!==null && mask!==lastMask){
      change.ke2=await syncAlert(tx,profile,'ke2:'+profile.deviceId,r.observedAt,mask!==0,
        'GoldDrop KE2 — '+describeKe2Alarms(mask).join(', '),'warning');
      lastMask=mask;
    }
    if(change.pressure||change.ke2)changes.set(r.sequence,change);
  }
  if(online)await tx.query(`WITH online AS (
    UPDATE "Site" SET "gatewayStatus"='online',"updatedAt"=now() WHERE id=$1 AND "gatewayStatus"<>'online')
    UPDATE "Device" SET status='online',"updatedAt"=now() WHERE id=$2 AND status<>'online'`,
    [profile.siteId,profile.deviceId]);
  return changes;
}

// Session:sequence is the RC3 primary key. Fetch only missing neighbours, with
// one indexed lookup batch. A late frame can complete both sides of a gap;
// never infer an edge between non-adjacent samples or across a clock reversal.
async function projectSamples(tx,profile,samples,eventIds) {
  if(!samples.length)return;
  samples.sort((a,b)=>a.record.sequence-b.record.sequence);
  const frames=new Map(), ends=new Set(), wanted=new Set();
  const session=samples[0].record.session;
  let lastRun;
  for(const {record:r,ordering} of samples){
    if(r.session!==session)throw Error('Capture session conflict');
    frames.set(r.sequence,r);
    ends.add(r.sequence);ends.add(r.sequence+1);
    const run=ordering.get('ch1_chiller_run');
    if(run.latest && run.body.quality==='good' && run.body.value===1)lastRun=r.observedAt;
  }
  for(const n of ends)for(const i of [n-1,n])if(i>0&&!frames.has(i))wanted.add(session+':'+i);
  const neighbors=await tx.query(`SELECT body FROM queue_history WHERE scope=$1 AND kind='sample'
    AND id IN (SELECT jsonb_array_elements_text($2::jsonb))`,[profile.scope,JSON.stringify([...wanted])]);
  for(const {body} of neighbors.rows)if(body.session===session)
    frames.set(body.sequence,{...body,observedAt:instant(body.observedAt)});
  if(frames.has(1)&&ends.has(1)){
    // Handoff: only recent command history strictly before the first observation.
    const earlier=await tx.query(`SELECT k.key, t.value FROM jsonb_array_elements_text($1::jsonb) k(key)
      CROSS JOIN LATERAL (SELECT value FROM "TelemetrySample" WHERE "deviceId"=$2 AND key=k.key
        AND "capturedAt"<$3::timestamp AND "capturedAt">=$3::timestamp-interval '60 seconds'
        ORDER BY "capturedAt" DESC,"receivedAt" DESC,id DESC LIMIT 1) t`,
      [JSON.stringify(stateKeys),profile.deviceId,frames.get(1).observedAt]);
    if(earlier.rows.length)frames.set(0,{signals:earlier.rows.map(p=>({...p,quality:'good'}))});
  }
  const changes=await liveStatus(tx,profile,samples);
  const events=[];
  for(const n of ends){
    const current=frames.get(n),previous=frames.get(n-1);
    if(!current || (!previous && n!==1))continue;
    if(Date.parse(current.observedAt)>Date.now()+5000)continue;
    if(n>1){
      const delta=Date.parse(current.observedAt)-Date.parse(previous.observedAt);
      if(delta<=0||delta>=deadline(values(good(previous))))continue;
    }
    events.push(...transitions(profile,previous,current,changes.get(n)));
  }
  await saveEvents(tx,events,eventIds);
  if(lastRun)await tx.query(`INSERT INTO "DeviceDisplaySnapshot" ("deviceId","lastObservedRunAt") VALUES($1,$2::timestamp)
    ON CONFLICT ("deviceId") DO UPDATE SET "lastObservedRunAt"=GREATEST("DeviceDisplaySnapshot"."lastObservedRunAt",EXCLUDED."lastObservedRunAt")`,
    [profile.deviceId,lastRun]);
}

module.exports={projectSamples,syncAlert};
