'use strict';
if (process.env.VERCEL_ENV === 'production') {
  const {PrismaClient}=require('@prisma/client');
  const db=new PrismaClient();
  const sql=require('node:fs').readFileSync(require('node:path').join(__dirname,
    '../prisma/migrations/20261216093000_golddrop_queue/migration.sql'),'utf8');
  db.$transaction(async tx=>{
    await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '3s'");
    for (const stmt of sql.split(/^-- next statement\s*$/m)) await tx.$executeRawUnsafe(stmt.trim());
    await tx.$queryRawUnsafe('SELECT scope, id, digest, observed_at, kind, body FROM queue_history LIMIT 0');
    await tx.$queryRawUnsafe('SELECT scope, signal, observed_at, record_id, body FROM queue_latest LIMIT 0');
    await tx.$queryRawUnsafe('SELECT scope, alarm_key, epoch, sequence, record_id FROM queue_alarm_cursor LIMIT 0');
  },{timeout:30000}).then(async()=>{
    console.log('Private GoldDrop receiver tables ready');
    const [summary]=await db.$queryRawUnsafe(`
      WITH recent AS (SELECT id FROM "EquipmentEvent" WHERE "siteId"='site-golddrop'
        ORDER BY "occurredAt" DESC LIMIT 20)
      SELECT count(*)::int AS events, count(a."eventId")::int AS attached,
        (SELECT max("slotAt") FROM "SiteWeatherSnapshot" WHERE "siteId"='site-golddrop') AS latest
      FROM recent r LEFT JOIN "EventAmbientWeather" a ON a."eventId"=r.id`);
    console.log('GoldDrop event/weather baseline',JSON.stringify(summary));
  }).catch(()=>{console.error('GoldDrop receiver storage or baseline check failed');process.exitCode=1;})
    .finally(()=>db.$disconnect());
}
