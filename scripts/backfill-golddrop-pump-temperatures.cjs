// Run from an approved PermaCool DB maintenance session. Preview by default.
// node scripts/backfill-golddrop-pump-temperatures.cjs [--apply]
const {PrismaClient, Prisma} = require('@prisma/client');
const {GOLD_SITE, GOLD_DEVICE, pumpEdge, blankPumpReadings} = require('../server/golddrop-pump-temperature.ts');
const window = Prisma.sql`e."occurredAt" BETWEEN TIMESTAMP '2026-11-13 01:58:01.654'
  AND TIMESTAMP '2026-11-26 09:58:43.128'`;

async function run(db, apply = false) {
  return db.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '2s'`;
    await tx.$executeRaw`SET LOCAL statement_timeout = '45s'`;
    const totals = await tx.$queryRaw`SELECT e."eventType", count(*)::int AS n
      FROM "EquipmentEvent" e JOIN "Device" d ON d.id=e."deviceId" AND d."siteId"=e."siteId"
      WHERE e."siteId"=${GOLD_SITE} AND e."deviceId"=${GOLD_DEVICE} AND ${pumpEdge} AND ${window}
      GROUP BY e."eventType"`;
    const n = Object.fromEntries(totals.map(r=>[r.eventType,r.n]));
    if(n.liquid_pump_on!==100 || n.liquid_pump_off!==101) throw Error('Audited 100 on / 101 off cohort does not match; stopped before writing.');
    const plan = blankPumpReadings(window);
    const before = await tx.$queryRaw(plan);
    const matched = before.filter(r=>r.sampleId!==null);
    const examples = matched.sort((a,b)=>b.occurredAt-a.occurredAt).slice(0,4).map(r=>({
      type:r.eventType, eventAt:r.occurredAt, sampleAt:r.sampleAt, fahrenheit:r.value
    }));
    const result = {blankBefore:before.length, matched:matched.length, leaveBlank:before.length-matched.length, changed:0, examples};
    if (apply && matched.length) {
      const changed=await tx.$queryRaw(Prisma.sql`WITH p AS (${plan})
        UPDATE "EquipmentEvent" e SET "processTemperature"=p.value,"temperatureUnit"='°F'
        FROM p WHERE e.id=p.id AND e."processTemperature" IS NULL AND p."sampleId" IS NOT NULL
          AND p."sampleAt"<=e."occurredAt"
        RETURNING e.id,e."processTemperature" AS value,e."temperatureUnit" AS unit`);
      const expected=new Map(matched.map(r=>[r.id,r.value]));
      if(changed.length!==expected.size || changed.some(r=>r.unit!=='°F'||!expected.has(r.id)||expected.get(r.id)!==r.value))
        throw Error('Written temperatures differ from preview; rolling back.');
      const after=await tx.$queryRaw(plan);
      if(after.length!==result.leaveBlank || after.some(r=>r.sampleId!==null)) throw Error('Unexpected blanks after update; rolling back.');
      result.changed=changed.length;
    }
    return result;
  },{isolationLevel:'RepeatableRead',timeout:90000});
}
module.exports={run};
if (require.main===module) {
  const args=process.argv.slice(2);
  if(args.length>1 || args.some(a=>a!=='--apply')) throw Error('Expected no arguments (preview) or --apply.');
  const url=new URL(process.env.DIRECT_URL || process.env.DATABASE_URL || 'file:///missing');
  if(!['postgres:','postgresql:'].includes(url.protocol) || !(url.hostname==='db.fbekbovxgtluzgefwigh.supabase.co'
    || (url.hostname.endsWith('.pooler.supabase.com') && url.username.endsWith('.fbekbovxgtluzgefwigh'))))
    throw Error('Expected an approved PermaCool production DB connection.');
  const db=new PrismaClient({datasourceUrl:url.href});
  run(db,args[0]==='--apply').then(r=>console.log(JSON.stringify(r,null,2))).catch(e=>{
    console.error('Backfill not committed:',e.code || e.errorCode || e.name);process.exitCode=1;
  }).finally(()=>db.$disconnect());
}
