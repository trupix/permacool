import { db } from '@/lib/db';
import { Prisma } from '@prisma/client';
import { GOLD_SITE, GOLD_DEVICE, pumpEdge, pumpSample } from './golddrop-pump-temperature';

// Bounded FIFO per device. Concurrent deliveries lock in the same order. Remove
// a packet only when *every* event key is accounted for, including older rows
// with a different ID. An insert error rolls back the whole delivery.
export function deliverPendingEvents(siteId: string, deviceId: string, batchKey: string) {
  // History (including the pump's own packet) is committed before delivery.
  const gold = siteId === GOLD_SITE && deviceId === GOLD_DEVICE;
  const temperatureColumns = gold ? Prisma.sql`
    CASE WHEN ${pumpEdge} THEN s.value ELSE e."processTemperature" END,
    CASE WHEN ${pumpEdge} THEN CASE WHEN s.value IS NOT NULL THEN '°F' END ELSE e."temperatureUnit" END`
    : Prisma.sql`e."processTemperature", e."temperatureUnit"`;
  return db.$transaction([
    db.$queryRaw<Array<{inserted:number}>>`
      WITH picked AS (
        SELECT "batchKey", drafts FROM "TimelinePendingBatch"
        WHERE "siteId" = ${siteId} AND "deviceId" = ${deviceId}
        ORDER BY "queuedAt","batchKey" LIMIT 32 FOR UPDATE
      ), candidates AS (
        SELECT p."batchKey", e.* FROM picked p CROSS JOIN LATERAL jsonb_to_recordset(p.drafts) AS e(
          id text,"dedupeKey" text,channel text,"eventType" text,message text,"occurredAt" timestamp,
          "highPressure" float8,"lowPressure" float8,"processTemperature" float8,"temperatureUnit" text,
          "compressorAmps" float8,"runtimeMinutes" float8,setpoint float8,"setpointUnit" text)
      ), added AS (
        INSERT INTO "EquipmentEvent" (id,"dedupeKey","siteId","deviceId",channel,"eventType",message,"occurredAt",
          "highPressure","lowPressure","processTemperature","temperatureUnit","compressorAmps","runtimeMinutes",setpoint,"setpointUnit")
        SELECT e.id,e."dedupeKey",${siteId},${deviceId},e.channel,e."eventType",e.message,e."occurredAt",
          e."highPressure",e."lowPressure",${temperatureColumns},e."compressorAmps",e."runtimeMinutes",e.setpoint,e."setpointUnit"
        FROM candidates e ${gold ? Prisma.sql`LEFT JOIN LATERAL (${pumpSample}) s ON true` : Prisma.empty}
        ORDER BY e."dedupeKey" ON CONFLICT ("dedupeKey") DO NOTHING RETURNING "dedupeKey"
      ), confirmed AS (
        SELECT "dedupeKey" FROM added UNION ALL
        SELECT e."dedupeKey" FROM candidates c JOIN "EquipmentEvent" e USING ("dedupeKey")
          WHERE e."siteId" = ${siteId} AND e."deviceId" = ${deviceId}
      ), retired AS (
        DELETE FROM "TimelinePendingBatch" q USING picked p WHERE q."batchKey" = p."batchKey"
          AND NOT EXISTS (SELECT FROM candidates c WHERE c."batchKey" = p."batchKey"
            AND NOT EXISTS (SELECT FROM confirmed f WHERE f."dedupeKey" = c."dedupeKey"))
      )
      SELECT (SELECT count(*)::int FROM added) AS inserted`,
    // Fresh post-delivery snapshot, also when a concurrent retry drained this batch.
    db.timelinePendingBatch.count({where:{batchKey,siteId,deviceId}})
  ]);
}
