// Called only from the guarded, loopback-only ingestion test harness.
const assert=require('node:assert/strict');
const {GOLD_SITE:siteId,GOLD_DEVICE:deviceId,blankPumpReadings}=require('../server/golddrop-pump-temperature.ts');
const {Prisma}=require('@prisma/client');
const {run}=require('./backfill-golddrop-pump-temperatures.cjs');
module.exports=async function({db,orgId,post,payload}){
  await db.site.create({data:{id:siteId,organizationId:orgId,name:'GoldDrop fixture',region:'test',timezone:'UTC',
    devices:{create:{id:deviceId,name:'Fixture',plcModel:'test',protocol:'none'}}}});
  const p=(key,value,unit)=>({key,value,unit}), pump=v=>p('golddrop_liquid_pump_on',v,'bool');
  const f=(v,u='F')=>p('ch1_temperature_c',v,u);
  const send=async(t,points)=>{const r=await post({...payload(t),siteId,deviceId,points});assert.equal(r.status,200);assert.equal((await r.json()).eventsPersisted,true)};
  const history=async()=> (await db.equipmentEvent.findMany({where:{siteId},orderBy:{occurredAt:'asc'}}))
    .map(e=>[e.eventType,e.processTemperature,e.temperatureUnit]);
  await send(600,[pump(0)]);
  await send(601,[pump(1),f(44,'C'),p('ch2_temperature_c',99,'F')]); // no eligible reading
  await send(603,[f(0)]); await send(609,[f(-22.75)]); // newer temp arrives first
  await send(606,[pump(0)]); await send(606,[pump(0)]);
  await send(610,[pump(1),f(-10.125,'°F')]); // exact capture wins
  assert.deepEqual(await history(),[['liquid_pump_on',null,null],['liquid_pump_off',0,'°F'],['liquid_pump_on',-10.125,'°F']]);
  // Fixed historical cohort. Ignore the earlier HTTP fixture readings when testing 'no source'.
  await db.telemetrySample.deleteMany({where:{deviceId}});
  const t=n=>new Date(Date.UTC(2026,10,14)+n*1000);
  const make=(n,type)=>({id:'gold-backfill-'+n,siteId,deviceId,channel:'CH1',eventType:type,message:'fixture',
    occurredAt:t(n),dedupeKey:'gold-backfill-'+n});
  const cohort=Array.from({length:201},(_,i)=>make(i,i%2?'liquid_pump_on':'liquid_pump_off'));
  cohort[2].processTemperature=81;cohort[2].temperatureUnit='°F';
  await db.equipmentEvent.createMany({data:cohort});
  await db.telemetrySample.createMany({data:[
    {...f(0),id:'first',capturedAt:t(1),receivedAt:t(1),deviceId},
    {...f(-17),id:'tie-earlier',capturedAt:t(3),receivedAt:t(4),deviceId},
    {...f(-17.75),id:'tie-winner',capturedAt:t(3),receivedAt:t(5),deviceId},
    {...f(80,'C'),id:'not-F',capturedAt:t(5),receivedAt:t(5),deviceId},
    {...f(64),id:'future',capturedAt:t(201),receivedAt:t(201),deviceId}]});
  const preview=await run(db);
  assert.deepEqual([preview.blankBefore,preview.matched,preview.leaveBlank,preview.changed],[200,199,1,0]);
  const forPage=await db.$queryRaw(blankPumpReadings(Prisma.sql`e.id IN ('gold-backfill-0','gold-backfill-1','gold-backfill-200')`));
  assert.deepEqual(Object.fromEntries(forPage.map(r=>[r.id,r.value])),{'gold-backfill-0':null,'gold-backfill-1':0,'gold-backfill-200':-17.75});
  const result=await run(db,true);assert.equal(result.changed,199);
  assert.equal((await run(db,true)).changed,0);
  assert.equal((await db.equipmentEvent.findUnique({where:{id:'gold-backfill-2'}})).processTemperature,81);
  console.log('PASS: GoldDrop pump on/off, delayed and same-packet raw F, no source, zero, retries, history preview/apply and idempotence.');
};
