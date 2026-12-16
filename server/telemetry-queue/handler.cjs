'use strict';
const {createHash,timingSafeEqual}=require('node:crypto');
const {PostgresReceiver}=require('./postgres-receiver.cjs');
const {websiteProjection}=require('./website-projection.cjs');
const profile=require('./golddrop-profile.cjs');
const digest=v=>createHash('sha256').update(v).digest();
const reply=(status,error)=>Response.json({error},{status,headers:{'Cache-Control':'no-store'}});
// GoldDrop only. Never infer authorization/site from a request body.
async function ingest(request,{enabled,token,database,attachWeather}){
 if(!enabled||new URL(request.url).origin!=='https://perma.cool')return reply(404,'not_enabled');
 if(typeof token!=='string'||token.length<32)return reply(503,'not_configured');
 if(!timingSafeEqual(digest(request.headers.get('authorization')||''),digest('Bearer '+token)))return reply(401,'unauthorized');
 if(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')return reply(415,'json_required');
 let raw='',size=0;
 try {
  const reader=request.body?.getReader();if(!reader)return reply(400,'invalid_batch');
  const chunks=[];while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>2*1024*1024){await reader.cancel();return reply(413,'too_large');}chunks.push(Buffer.from(value));}
  raw=Buffer.concat(chunks).toString('utf8');
 }catch{return reply(400,'invalid_body');}
 let batch;try{batch=JSON.parse(raw);}catch{return reply(400,'invalid_json');}
 const bound=row=>row?.scope===profile.scope && (row.deviceId===undefined||row.deviceId===profile.deviceId) && (row.siteId===undefined||row.siteId===profile.siteId);
 if(!bound(batch))return reply(403,'scope_mismatch');
 if(!Array.isArray(batch.records)||!batch.records.length||batch.records.length>100)return reply(400,'invalid_batch');
 if(!batch.records.every(bound))return reply(403,'scope_mismatch');
 try{
  const receiver=new PostgresReceiver(await database(),profile.scope,websiteProjection(profile));
  // Migration is a release step; never DDL on a request or pretend a failed write succeeded.
  const ack=await receiver.receive(batch);
  // A saved batch must still be acknowledged if weather is delayed. The
  // existing quarter-hour reconciliation fills missing weather later.
  if(attachWeather){
    const ids=batch.records.filter(r=>r.type!=='sample').map(r=>
      'queue_'+createHash('sha256').update(JSON.stringify([profile.scope,r.id])).digest('hex'));
    if(ids.length)try{await attachWeather(profile.siteId,ids);}
    catch{console.warn('GoldDrop queue event weather deferred');}
  }
  return Response.json(ack,{headers:{'Cache-Control':'no-store'}});
 }catch(e){
  return reply(/conflict/i.test(e.message)?409:/invalid|unsupported|mapping/i.test(e.message)?400:'Unknown device for site'===e.message?403:503,'batch_not_committed');
 }
}
module.exports={ingest};
