// Match Prisma's UTC representation of PostgreSQL timestamp(3), even on a local workstation.
process.env.TZ = 'UTC';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const {PGlite} = require('@electric-sql/pglite');
const {Prisma} = require('@prisma/client');
const pg = new PGlite();
const pageSizes = [];
let pages = [];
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
  // Execute the repository's actual parameterized history query, not a mock of its runs.
  $queryRaw: async query => {
    const {rows} = await pg.query(query.text,query.values);
    pageSizes.push(rows.reduce((n,r)=>n+r.samples,0));
    pages.push(rows);
    return rows;
  },
  telemetrySample: {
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
new Function('require','exports',source)(n=>n==='@prisma/client'?{Prisma}:n==='next/cache'?{unstable_cache:f=>f}:n==='@/lib/db'?{db}:
  n==='@/lib/equipment/telemetry'?require('../lib/equipment/telemetry.ts'):{shouldUseDatabase:()=>true},exportsObject);
(async()=>{
  await pg.exec(`CREATE TABLE "TelemetrySample" (
    "deviceId" text DEFAULT 'd', key text DEFAULT 'ch1_system_on', "capturedAt" timestamp(3), value float8
  ); CREATE INDEX history ON "TelemetrySample" ("deviceId",key,"capturedAt" DESC);`);
  const insert = async data => pg.query(`INSERT INTO "TelemetrySample" ("capturedAt",value)
    SELECT "capturedAt",value FROM json_to_recordset($1::json) AS s("capturedAt" timestamp, value float8)`,[JSON.stringify(data)]);
  await insert(samples);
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
  await pg.query('DELETE FROM "TelemetrySample" WHERE "capturedAt" BETWEEN $1 AND $2',[at(-99),at(-95)]);
  const [gap] = await exportsObject.getSiteCycleAverages('test');
  assert.equal(gap.offCount,1);
  assert.equal(gap.betweenCount,1);
  // A single uninterrupted run spans page boundaries. Older data beyond
  // the ceiling must not affect this half-hour summary.
  pageSizes.length=0;
  pages=[];
  await pg.exec('TRUNCATE "TelemetrySample"');
  await pg.query(`INSERT INTO "TelemetrySample" ("capturedAt",value)
    SELECT $1::timestamp - i*interval '15 seconds', (i BETWEEN 2498 AND 7502 OR i>=50000)::int
    FROM generate_series(0,50001) i`,[at(0)]);
  const [first,second] = await Promise.all([exportsObject.getSiteCycleAverages('test'),exportsObject.getSiteCycleAverages('test')]);
  assert.deepEqual(first,second);
  assert.equal(first[0].hours,8);
  assert.deepEqual(pageSizes,[2500,5000]);
  assert.deepEqual(pages.map(p=>p.length),[2,1]);
  assert.equal(+pages[1][0].end,end-2500*15000);
  assert.equal(first[0].asOf,new Date(end-2498*15000).toISOString());

  pageSizes.length=0;
  await pg.query(`UPDATE "TelemetrySample" SET value = (i < 2 OR (i>=2500 AND (i-2500)%5000 < 2) OR i>=50000)::int
    FROM (SELECT $1::timestamp - i*interval '15 seconds' AS t, i FROM generate_series(0,50001) i) series
    WHERE "capturedAt"=t`,[at(0)]);
  const [longIdle]=await exportsObject.getSiteCycleAverages('test');
  assert.equal(pageSizes.reduce((n,size)=>n+size,0),50000);
  assert.equal(pageSizes.length,11);
  assert.equal(longIdle.hours,11*15/3600);

  // Three-second sampling: the oldest interval must stop at exactly eight
  // operating hours even when the final page contains additional on time.
  await pg.exec('TRUNCATE "TelemetrySample"');
  await pg.query(`INSERT INTO "TelemetrySample" ("capturedAt",value)
    SELECT $1::timestamp - i*interval '3 seconds', 1 FROM generate_series(0,12000) i`,[at(0)]);
  pageSizes.length=0;
  pages=[];
  const [dense]=await exportsObject.getSiteCycleAverages('test');
  assert.deepEqual(pageSizes,[2500,5000,4501]);
  assert.deepEqual(pages.map(p=>p.length),[1,1,1]);
  assert.equal(dense.hours,8);
  assert.equal(dense.asOf,at(0).toISOString());

  // Two singletons at a page edge can make one valid interval, but an
  // extra millisecond of downtime must break the interval completely.
  await pg.exec('TRUNCATE "TelemetrySample"');
  await pg.query(`INSERT INTO "TelemetrySample" ("capturedAt",value)
    SELECT $1::timestamp - i*interval '3 seconds', (i=2499)::int FROM generate_series(0,2499) i`,[at(0)]);
  const edge = new Date(end-2499*3000);
  await insert([{capturedAt:new Date(+edge-120000),value:1}]);
  const [exact]=await exportsObject.getSiteCycleAverages('test');
  assert.equal(exact.hours,120/3600);
  assert.equal(exact.asOf,edge.toISOString());
  await pg.query(`UPDATE "TelemetrySample" SET "capturedAt"="capturedAt"-interval '1 millisecond'
    WHERE "capturedAt" < $1`,[edge]);
  const [stale]=await exportsObject.getSiteCycleAverages('test');
  assert.equal(stale.hours,0);
  assert.equal(stale.asOf,null);
  assert.equal(stale.offCount,0);
  assert.equal(stale.temperatureLow,null);
  assert.equal(stale.pressureHigh,null);
  console.log('Verified: 3-second readings, singleton edges, exactly 120 seconds versus a longer gap.');
  console.log('Verified: concurrent loads share a read; page-spanning intervals and 50,000 sample cutoff.');
  console.log('Verified: eight enabled hours across shutdown; completed cycles; fault barrier; communication gap.');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>pg.close());
