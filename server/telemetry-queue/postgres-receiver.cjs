'use strict';
// Prepared reference adapter. Caller supplies an isolated database transaction API.
// No connection strings, production environment variables or network client here.
const {createHash}=require('node:crypto');
const {instant,order}=require('./time-order.cjs');
const hash=s=>createHash('sha256').update(s).digest('hex');
// JSONB reorders object keys. Identity compares content, never serialization order.
const canonical=value=>JSON.stringify(normalize(value));
function normalize(value){return Array.isArray(value)?value.map(normalize):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,normalize(value[k])])):value;}
const schema=`CREATE TABLE IF NOT EXISTS queue_history (
 scope text NOT NULL, id text NOT NULL, digest text NOT NULL,
 observed_at timestamptz NOT NULL, kind text NOT NULL,
 body jsonb NOT NULL, received_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(scope,id));
 CREATE TABLE IF NOT EXISTS queue_latest (
 scope text NOT NULL, signal text NOT NULL, observed_at timestamptz NOT NULL,
 record_id text NOT NULL, body jsonb NOT NULL, PRIMARY KEY(scope,signal));`;
class PostgresReceiver {
 constructor(db,scope,project=null){this.db=db;this.scope=scope;this.project=project;}
 async initialize(){await this.db.exec(schema);await this.db.exec(require('./alarm-projection.cjs').schema);}
 async receive(batch){
  if(!batch||batch.scope!==this.scope||!Array.isArray(batch.records)||batch.records.length>100||
    batch.batchId!==hash(JSON.stringify(batch.records)))throw Error('Invalid batch');
  const ids=new Set();
  for(const r of batch.records){
   if(!r||r.scope!==this.scope||typeof r.id!=='string'||!r.id||ids.has(r.id)||
     !Number.isFinite(Date.parse(r.observedAt))||!['sample','event','alarm','gap'].includes(r.type)||
     Buffer.byteLength(JSON.stringify(r))>65536)throw Error('Invalid record');
   ids.add(r.id);
  }
  await this.db.transaction(async tx=>{
   // Serialize competing receipts for this single local collector, including
   // the first snapshot, before selecting any per-signal cursors.
   await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))::text',[this.scope]);
   const accepted=[];
   for(const raw of batch.records){
    const body=JSON.stringify(raw),digest=hash(canonical(raw));
    const r={...raw,observedAt:instant(raw.observedAt)};
    if(r.type==='alarm')r.startedAt=instant(raw.startedAt);
    const inserted=await tx.query(`INSERT INTO queue_history(scope,id,digest,observed_at,kind,body)
     VALUES($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT(scope,id) DO NOTHING RETURNING id`,
     [this.scope,r.id,digest,r.observedAt,r.type,body]);
    if(!inserted.rows.length){
     const old=await tx.query('SELECT digest,body FROM queue_history WHERE scope=$1 AND id=$2',[this.scope,r.id]);
     // Supports earlier local records whose stored digest used insertion order.
     if(!old.rows[0]||hash(canonical(old.rows[0].body))!==digest)throw Error('ID content conflict');
     continue;
    }
    const ordering=new Map();
    if(r.type==='sample'&&Array.isArray(r.signals)){
     const previous=await tx.query('SELECT signal,observed_at,body FROM queue_latest WHERE scope=$1',[this.scope]);
     const byKey=new Map(previous.rows.map(row=>[row.signal,row]));
     for(const signal of r.signals)ordering.set(signal.key,order(r,signal,byKey.get(signal.key)));
    }
    if(this.project)await this.project(tx,r,ordering);
    accepted.push({record:r,ordering});
    if(ordering.size){
     const updates=[];
     for(const [signal,d] of ordering)if(d.latest||d.numeric)updates.push({signal,body:d.body,fresh:d.latest});
     await tx.query(`INSERT INTO queue_latest(scope,signal,observed_at,record_id,body)
       SELECT $1,signal,$2::timestamptz,$3,body FROM jsonb_to_recordset($4::jsonb) AS p(signal text,body jsonb,fresh boolean)
       WHERE fresh ON CONFLICT(scope,signal) DO UPDATE SET observed_at=EXCLUDED.observed_at,record_id=EXCLUDED.record_id,body=EXCLUDED.body`,
       [this.scope,r.observedAt,r.id,JSON.stringify(updates)]);
     if(updates.some(u=>!u.fresh))await tx.query(`UPDATE queue_latest q SET body=p.body FROM
       jsonb_to_recordset($2::jsonb) AS p(signal text,body jsonb,fresh boolean)
       WHERE NOT p.fresh AND q.scope=$1 AND q.signal=p.signal`,[this.scope,JSON.stringify(updates)]);
    }
   }
   // Derive events before COMMIT, only for records inserted in this transaction.
   // Replayed IDs remain in the original receipt but cannot repeat side effects.
   if(accepted.length)await this.project?.finish?.(tx,accepted);
  });
  return {scope:this.scope,batchId:batch.batchId,committed:true,ids:batch.records.map(r=>r.id)};
 }
}
module.exports={PostgresReceiver};
