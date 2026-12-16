import { Prisma, type EventAmbientWeather } from '@prisma/client';
import { db } from '@/lib/db';
import type { EquipmentEvent } from '@/types/domain';

export type WeatherReading = Omit<EventAmbientWeather, 'eventId' | 'savedAt' | 'observedAt'> & {
  observedAt: string;
  ageSeconds: number;
};

type WeatherRow = EventAmbientWeather & { occurredAt: Date };
function reading(row: WeatherRow): WeatherReading {
  return {
    temperatureF: row.temperatureF, humidityPercent: row.humidityPercent ?? null,
    dewpointF: row.dewpointF ?? null, wetBulbF: row.wetBulbF ?? null,
    source: row.source ?? null, station: row.station, observedAt: row.observedAt.toISOString(),
    ageSeconds: (row.occurredAt.getTime() - row.observedAt.getTime()) / 1000,
    humidityDerived: row.humidityDerived ?? null, dewpointDerived: row.dewpointDerived ?? null,
    wetBulbPressureHpa: row.wetBulbPressureHpa ?? null, pressureSource: row.pressureSource ?? null
  };
}

export async function savedReadings(siteId: string, ids: string[]) {
  if (!ids.length) return new Map<string, WeatherReading>();
  const rows = await db.$queryRaw<WeatherRow[]>`
    SELECT a.*, e."occurredAt" FROM "EventAmbientWeather" a JOIN "EquipmentEvent" e ON e.id = a."eventId"
    WHERE e."siteId" = ${siteId} AND e.id IN (${Prisma.join(ids)})`;
  return new Map(rows.map(row => [row.eventId, reading(row)]));
}

// Match a completion to the preceding uninterrupted start, even across pages
// or on the first run, where there is no previous off cycle. No writes on GET.
export async function withCycleWeather(siteId: string, events: EquipmentEvent[]) {
  const ends = events.filter(e => e.eventType === 'reached_temperature').map(e => e.id);
  const starts = ends.length ? await db.$queryRaw<{ id: string; startId: string; startedAt: Date }[]>`
    SELECT e.id, prior.id AS "startId", prior."occurredAt" AS "startedAt"
    FROM "EquipmentEvent" e
    CROSS JOIN LATERAL (
      SELECT b.id, b."occurredAt", b."eventType", b.channel
      FROM "EquipmentEvent" b
      WHERE b."siteId" = e."siteId" AND b."deviceId" = e."deviceId"
        AND b.channel IN (e.channel, 'SYSTEM')
        AND b."eventType" IN ('compressor_started', 'compressor_stopped', 'reached_temperature',
          'system_off', 'system_on', 'high_pressure_stop', 'high_pressure_cleared',
          'pump_off_timeout', 'compressor_runtime_limit')
        AND b."occurredAt" < e."occurredAt"
      ORDER BY b."occurredAt" DESC, (b."eventType" = 'compressor_started') DESC, b.id DESC LIMIT 1
    ) prior
    WHERE e."siteId" = ${siteId} AND e.id IN (${Prisma.join(ends)})
      AND e."eventType" = 'reached_temperature' AND prior."eventType" = 'compressor_started'
      AND prior.channel = e.channel
  ` : [];
  const byEnd = new Map(starts.map(s => [s.id, s]));
  const ids = new Set([...events.map(e => e.id), ...starts.map(s => s.startId)]);
  const weather = await savedReadings(siteId, [...ids]);
  return events.map(event => {
    const start = byEnd.get(event.id);
    return {
      ...event, weather: weather.get(event.id) ?? null,
      cycleStart: start ? { id: start.startId, occurredAt: start.startedAt.toISOString(),
        weather: weather.get(start.startId) ?? null } : null
    };
  });
}
