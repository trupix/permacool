const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const source = ts.transpileModule(fs.readFileSync('server/repositories/cycle-averages.ts','utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const end = Date.now();
const at = minutes => new Date(end + minutes*60000);
const samples = Array.from({length: 601}, (_,i) => ({ capturedAt: at(-i), value: i >= 240 && i < 300 ? 0 : 1 }));
const events = [
  [-100,'reached_temperature'],[-98,'compressor_started'],[-80,'reached_temperature'],[-76,'compressor_started'],
  [-60,'reached_temperature'],[-59,'high_pressure_stop'],[-58,'compressor_started']
].map(([m,eventType]) => ({deviceId:'d',channel:'CH1',eventType,occurredAt:at(m)}));
const db = {
  telemetryPoint: {findMany: async()=>[{deviceId:'d',key:'ch1_system_on'}]},
  telemetrySample: {
    findMany: async()=>samples,
    groupBy: async query=>{
      assert.equal(query.where.unit.equals, 'psi');
      assert.ok(query.where.OR.length > 0);
      return [{key:'ch1_low_pressure',_min:{value:12},_max:{value:20}}, {key:'ch1_high_pressure',_min:{value:180},_max:{value:230}}];
    },
    aggregate: async query=>{
      assert.deepEqual(query.where.unit.in, ['F','°F']);
      assert.ok(query.where.OR.length > 0);
      return {_min:{value:-42},_max:{value:-25}};
    }
  },
  equipmentEvent: {findMany: async()=>events},
  device: {findMany: async()=>[{id:'d',name:'Test'}]}
};
const exportsObject = {};
new Function('require','exports',source)(n=>n==='next/cache'?{unstable_cache:f=>f}:n==='@/lib/db'?{db}:
  n==='@/lib/equipment/telemetry'?require('../lib/equipment/telemetry.ts'):{shouldUseDatabase:()=>true},exportsObject);
(async()=>{
  const [row] = await exportsObject.getSiteCycleAverages('test');
  assert.equal(row.hours,8);
  assert.equal(row.pressureLow,12);
  assert.equal(row.pressureHigh,230);
  assert.equal(row.temperatureLow,-42);
  assert.equal(row.temperatureHigh,-25);
  assert.equal(row.off,180);
  assert.equal(row.offCount,2);
  assert.equal(row.offLow,120);
  assert.equal(row.offHigh,240);
  assert.equal(row.betweenLow,1200);
  assert.equal(row.betweenHigh,1200);
  assert.equal(row.between,1200);
  assert.equal(row.betweenCount,2);
  // Freshness gaps cannot become operating time or bridge an event pair.
  db.telemetrySample.findMany = async()=>samples.filter(s=>s.capturedAt<at(-99)||s.capturedAt>at(-95));
  const [gap] = await exportsObject.getSiteCycleAverages('test');
  assert.equal(gap.offCount,1);
  assert.equal(gap.betweenCount,1);
  // A single uninterrupted run spans page boundaries. Older data beyond
  // the ceiling must not affect this half-hour summary.
  const pageSizes = [];
  let total = 0;
  db.telemetrySample.findMany = async ({where,take}) => {
    if(total) assert.equal(+where.capturedAt.lt,end-(total-1)*15000);
    pageSizes.push(take);
    return Array.from({length:take},()=> {
      const i=total++;
      return {capturedAt:new Date(end-i*15000),value:i>=2498 && i<=7502 || i>=50000 ? 1 : 0};
    });
  };
  const [first,second] = await Promise.all([exportsObject.getSiteCycleAverages('test'),exportsObject.getSiteCycleAverages('test')]);
  assert.deepEqual(first,second);
  assert.equal(first[0].hours,8);
  assert.deepEqual(pageSizes,[2500,5000]);
  assert.equal(first[0].asOf,new Date(end-2498*15000).toISOString());
  total=0;
  const history=db.telemetrySample.findMany;
  db.telemetrySample.findMany=async input=>(await history(input)).map((s,i)=>({...s,value:i<2?1:0}));
  const [longIdle]=await exportsObject.getSiteCycleAverages('test');
  assert.equal(total,50000);
  assert.equal(pageSizes.length-2,11);
  assert.equal(longIdle.hours,11*15/3600);
  console.log('Verified: concurrent loads share a read; page-spanning intervals and 50,000 sample cutoff.');
  console.log('Verified: eight enabled hours across shutdown; completed cycles; fault barrier; communication gap.');
})().catch(e=>{console.error(e);process.exitCode=1});
