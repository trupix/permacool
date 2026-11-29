import { Prisma } from '@prisma/client';

export const GOLD_SITE = 'site-golddrop';
export const GOLD_DEVICE = 'epic-golddrop-golddrop-epic-01-4oic';
export const pumpEdge = Prisma.sql`e.channel = 'CH1' AND e."eventType" IN ('liquid_pump_on','liquid_pump_off')`;

// Both the historical reader and the outbox use alias e for the original event.
// The legacy _c tag carries raw Fahrenheit on this device. Never use a setpoint,
// a KE2 temperature, another channel, or the current/latest-value cache.
export const pumpSample = Prisma.sql`
  SELECT t.id, t."capturedAt", t.value FROM "TelemetrySample" t
  WHERE ${pumpEdge} AND t."deviceId" = ${GOLD_DEVICE} AND t.key = 'ch1_temperature_c'
    AND t."capturedAt" <= e."occurredAt" AND upper(btrim(t.unit)) IN ('F','°F','DEGF')
    AND t.value > '-Infinity'::float8 AND t.value < 'Infinity'::float8
  ORDER BY t."capturedAt" DESC, t."receivedAt" DESC, t.id DESC LIMIT 1`;

export function blankPumpReadings(selection: Prisma.Sql) {
  return Prisma.sql`
    SELECT e.id, e."eventType", e."occurredAt", s.id AS "sampleId", s."capturedAt" AS "sampleAt", s.value
    FROM "EquipmentEvent" e LEFT JOIN LATERAL (${pumpSample}) s ON true
    WHERE e."siteId"=${GOLD_SITE} AND e."deviceId"=${GOLD_DEVICE}
      AND ${pumpEdge} AND e."processTemperature" IS NULL AND ${selection}`;
}
