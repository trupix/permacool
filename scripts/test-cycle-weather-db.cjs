// Requires a disposable PostgreSQL schema with the additive cycle weather migration applied.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs');
const ts = require('typescript');
const {PrismaClient} = require('@prisma/client');
const url = new URL(process.env.INGEST_TEST_DATABASE_URL || 'file:///missing');
assert(url.protocol === 'postgresql:' && url.hostname === '127.0.0.1' && url.username === 'trace_fixture',
  'Expected a loopback-only fixture owned by trace_fixture.');
const db = new PrismaClient({datasourceUrl:url.href});
const seed = randomUUID(), siteId = 'weather-'+seed, deviceId = 'chiller-'+seed;
const at = minutes => new Date(Date.UTC(2026,11,1,12,minutes));
const {deriveCycleWeather} = require('../lib/cycle-weather.ts');
const stubs = {
  '@/lib/db': {db}, '@/lib/cycle-weather': {deriveCycleWeather},
  '@/lib/auth': {getCurrentUser: async()=>({id:'session'})},
  '@/server/repositories/sites': {getSite: async(_,id)=> id===siteId ? {id} : null},
  './site-weather-service': {
    resolveWeatherLocation: async site=> {assert.equal(site.id,siteId); return {stations:[]}},
    fetchBestObservation: async()=>({usable:true,station:{stationId:'TEST'},source:'noaa_metar',
      observedTemperatureF:86,observedAtMs:at(-2).getTime(),cycleConditions:{dewpointF:65.2,elevationM:20}})
  }
};
function load(file) {
  const source = ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const result={};
  new Function('require','exports',source)(name=>stubs[name] ?? require(name),result);
  return result;
}
const storage = stubs['@/server/saved-event-weather'] = load('server/saved-event-weather.ts');
const reader = stubs['@/server/event-weather-readings'] = load('server/event-weather-readings.ts');
const event = (id,minutes,eventType,channel='CH1')=>({id:seed+id,siteId,deviceId,channel,eventType,
  occurredAt:at(minutes),dedupeKey:seed+id,message:'test'});
const start=event('start',0,'compressor_started'), finish=event('end',23,'reached_temperature');
const interrupted=event('interrupted',40,'reached_temperature');
const originalNow = Date.now;
async function run() {
  await db.organization.create({data:{id:seed,name:'weather fixture',sites:{create:{
    id:siteId,name:'test',timezone:'UTC',region:'test',devices:{create:{
      id:deviceId,name:'test',plcModel:'fixture',protocol:'none'}}}}}});
  Date.now = () => at(0).getTime();
  const results = await storage.collectSiteWeather();
  assert.equal(results.find(r=>r.siteId===siteId).status,'saved');
  await storage.collectSiteWeather();
  const first = await db.siteWeatherSnapshot.findMany({where:{siteId}});
  assert.equal(first.length,1);
  assert.equal(first[0].humidityDerived,true);
  assert.ok(Math.abs(first[0].wetBulbF-71.8)<0.1);
  Date.now = originalNow;
  await db.siteWeatherSnapshot.createMany({data:[
    {siteId,slotAt:at(-200),observedAt:at(-200),temperatureF:12,station:'LEGACY'},
    {siteId,slotAt:at(20),observedAt:at(20),temperatureF:77,station:'SECOND',source:'nws_observation',
      ...deriveCycleWeather({temperatureF:77,humidityPercent:60})},
    {siteId,slotAt:at(25),observedAt:at(24),temperatureF:33,station:'FUTURE'}
  ]});
  await db.equipmentEvent.createMany({data:[start,finish,event('other',15,'compressor_started','CH2'),
    event('legacy',-199,'system_on'),event('stale',115,'system_on'),event('boundary',114,'system_on'),
    event('second',30,'compressor_started'),event('fault',35,'high_pressure_stop','SYSTEM'),interrupted]});
  assert.equal(await storage.attachSavedEventWeather(siteId,[start.id]),1);
  assert.equal(await storage.attachSavedEventWeather(siteId),7);
  assert.equal(await storage.attachSavedEventWeather(siteId),0);
  const readings=await reader.savedReadings(siteId,[seed+'legacy',seed+'stale',seed+'boundary']);
  assert.equal(readings.get(seed+'legacy').wetBulbF,null);
  assert.equal(readings.get(seed+'boundary').ageSeconds,5400);
  assert.equal(readings.has(seed+'stale'),false);
  assert.equal((await reader.savedReadings('other',[start.id])).size,0);
  assert.equal((await reader.withCycleWeather(siteId,[interrupted]))[0].cycleStart,null);
  const page = {events:[finish],total:9,persistenceReady:true};
  stubs['@/server/repositories/equipment-events']={getSiteEquipmentEvents:async()=>page};
  const {GET}=load('app/api/sites/[siteid]/events/route.ts');
  const get=(suffix='',siteid=siteId)=>GET(new Request('http://localhost/events'+suffix),{params:{siteid}});
  assert.equal((await get('','other')).status,404);
  const data=await (await get()).json();
  const end=data.events[0];
  assert.equal(end.cycleStart.id,start.id);
  assert.equal(end.cycleStart.weather.temperatureF,86);
  assert.equal(end.cycleStart.weather.humidityDerived,true);
  assert.equal(end.weather.station,'SECOND');
  assert.equal(end.weather.ageSeconds,180);
  assert.equal(end.weather.dewpointDerived,true);
  const [head,line] = (await (await get('?download=csv')).text()).split('\r\n');
  const cells = line.split(',').map(v=>JSON.parse(v));
  assert.equal(head.split(',').length,cells.length);
  const row = Object.fromEntries(head.split(',').map((name,i)=>[JSON.parse(name),cells[i]]));
  assert.equal(row.cycle_start_id,start.id);
  assert.equal(row.outdoor_humidity_percent,'60');
  assert.equal(row.cycle_start_outdoor_dewpoint_f,'65.2');
  assert.equal(row.outdoor_wet_bulb_f_estimated,String(end.weather.wetBulbF));
  assert.equal(row.cycle_start_outdoor_wet_bulb_f_estimated,String(end.cycleStart.weather.wetBulbF));
  const {POST}=load('app/api/sites/[siteid]/event-weather/route.ts');
  const posted=await POST(new Request('http://localhost/event-weather',{method:'POST',
    body:JSON.stringify({ids:[finish.id]})}),{params:{siteid:siteId}});
  assert.deepEqual((await posted.json()).readings[finish.id],end.weather);
  console.log('Cycle weather collection, matching, boundaries, isolation, interruptions, JSON and CSV passed.');
}
run().catch(e=>{console.error(e); process.exitCode=1}).finally(async()=>{
  Date.now=originalNow;
  await db.organization.deleteMany({where:{id:seed}});
  await db.$disconnect();
});
