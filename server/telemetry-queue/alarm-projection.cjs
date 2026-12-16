'use strict';
const {createHash}=require('node:crypto');
const key=(...v)=>'queue_'+createHash('sha256').update(JSON.stringify(v)).digest('hex');
const definitions={high_pressure_stop:'High pressure stop',pump_off_timeout:'Pump-off timer shutdown',sensor_invalid:'Required sensor reading invalid',required_io_lost:'Required I/O communication lost'};
const schema=`CREATE TABLE IF NOT EXISTS queue_alarm_cursor(scope text,alarm_key text,epoch bigint NOT NULL,sequence bigint NOT NULL,record_id text NOT NULL,PRIMARY KEY(scope,alarm_key));`;
async function projectAlarm(tx,r,profile){
 let message,type;
 if(r.type==='gap'){
  if(r.name!=='history_interrupted'||!['source_restart','buffer_overflow','recording_failure'].includes(r.reason)||
   (r.missingCount!==undefined&&(!Number.isSafeInteger(r.missingCount)||r.missingCount<1)))throw Error('Invalid history gap');
  message='History interrupted — '+r.reason.replaceAll('_',' ')+(r.missingCount===undefined?'; number of missing records unknown':`; ${r.missingCount} records missing`);
  type='history_interrupted';
 }else{
  if(typeof r.alarmKey!=='string'||!Object.hasOwn(definitions,r.alarmKey)||!['raised','cleared'].includes(r.state)||!Number.isSafeInteger(r.epoch)||r.epoch<1||!Number.isSafeInteger(r.sequence)||r.sequence<1||
   !Number.isFinite(Date.parse(r.startedAt)))throw Error('Invalid alarm lifecycle');
  const reversed=Date.parse(r.startedAt)>Date.parse(r.observedAt);
  if(reversed&&r.state!=='cleared')throw Error('Invalid alarm lifecycle');
  // Epoch must be a durable increasing source generation, NOT a wall-clock value.
  await tx.query('INSERT INTO queue_alarm_cursor VALUES($1,$2,0,0,\'\') ON CONFLICT DO NOTHING',[r.scope,r.alarmKey]);
  const old=(await tx.query('SELECT * FROM queue_alarm_cursor WHERE scope=$1 AND alarm_key=$2 FOR UPDATE',[r.scope,r.alarmKey])).rows[0];
  const newer=r.epoch>Number(old.epoch)||(r.epoch===Number(old.epoch)&&r.sequence>Number(old.sequence));
  if(r.epoch===Number(old.epoch)&&r.sequence===Number(old.sequence))throw Error('Alarm order conflict');
  message=definitions[r.alarmKey]+(r.state==='raised'?' — raised':' — cleared');type='alarm_'+r.state;
  if(reversed)message+=' (clock uncertain, duration unavailable)';
  if(newer){
   await tx.query(`INSERT INTO "Alert"(id,"siteId","deviceId",severity,status,message,"startedAt","endedAt","updatedAt")
    VALUES($1,$2,$3,'critical',$4::"AlertStatus",$5,$6,$7,now()) ON CONFLICT(id) DO UPDATE SET status=EXCLUDED.status,
    message=EXCLUDED.message,"startedAt"=EXCLUDED."startedAt","endedAt"=EXCLUDED."endedAt","updatedAt"=now()`,
    [key(r.scope,r.alarmKey),profile.siteId,profile.deviceId,r.state==='raised'?'open':'resolved',message,r.startedAt,r.state==='cleared'&&!reversed?r.observedAt:null]);
   await tx.query('UPDATE queue_alarm_cursor SET epoch=$3,sequence=$4,record_id=$5 WHERE scope=$1 AND alarm_key=$2',[r.scope,r.alarmKey,r.epoch,r.sequence,r.id]);
  }
 }
 const id=key(r.scope,r.id);
 await tx.query(`INSERT INTO "EquipmentEvent"(id,"dedupeKey","siteId","deviceId",channel,"eventType",message,"occurredAt") VALUES($1,$1,$2,$3,'CH1',$4,$5,$6)`,[id,profile.siteId,profile.deviceId,type,message,r.observedAt]);
}
module.exports={projectAlarm,schema,definitions};
