import { Prisma } from '@prisma/client';
import { unstable_cache } from 'next/cache';
import { db } from '@/lib/db';
import { getEquipmentEventsForSite } from '@/lib/mock-data';
import type { EquipmentEvent } from '@/types/domain';
import { shouldUseDatabase } from './shared';
import { blankPumpReadings, GOLD_DEVICE, GOLD_SITE } from '../golddrop-pump-temperature';

export type EquipmentEventPage = {
  events: EquipmentEvent[];
  total: number;
  persistenceReady: boolean;
};

function isMissingEquipmentEventTable(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2021';
}

export async function getSiteEquipmentEvents(
  siteId: string,
  options: { limit?: number; offset?: number; fresh?: boolean } = {}
): Promise<EquipmentEventPage> {
  const limit = Math.min(Math.max(options.limit ?? 100, 1), 10_000);
  const offset = Math.max(options.offset ?? 0, 0);
  // Callers must authorize site access before requesting this site-scoped snapshot.
  // Exports bypass the display cache so they keep their existing fresh-read behavior.
  return options.fresh
    ? loadSiteEquipmentEvents(siteId, limit, offset)
    : getSavedSiteEquipmentEvents(siteId, limit, offset, Math.floor(Date.now() / 30_000));
}

// Time-based revalidation alone can serve the previous snapshot on the first
// visit after a long idle period. Include the refresh window in the cache key.
const getSavedSiteEquipmentEvents = unstable_cache(
  (siteId: string, limit: number, offset: number, _window: number) =>
    loadSiteEquipmentEvents(siteId, limit, offset),
  ['site-equipment-event-details-v2'],
  { revalidate: 30 }
);

// Only the entry page is shared. Do not cache arbitrary user-provided cutoffs.
const getLatestHistoryPage = unstable_cache(
  async (siteId: string, limit: number, _window: number) => {
    const through = new Date().toISOString();
    return { ...await loadSiteEquipmentEvents(siteId, limit, 0, through), through };
  },
  ['event-history-entry-v3'],
  { revalidate: 30 }
);

export async function getHistoryPage(siteId: string, limit: number, offset: number, through?: string) {
  if (!through && offset === 0) return getLatestHistoryPage(siteId, limit, Math.floor(Date.now() / 30_000));
  const cutoff = through ?? new Date().toISOString();
  return { ...await loadSiteEquipmentEvents(siteId, limit, offset, cutoff), through: cutoff };
}

async function loadSiteEquipmentEvents(siteId: string, limit: number, offset: number, through?: string): Promise<EquipmentEventPage> {

  if (!shouldUseDatabase()) {
    const allEvents = getEquipmentEventsForSite(siteId);
    return {
      events: allEvents.slice(offset, offset + limit),
      total: allEvents.length,
      persistenceReady: false
    };
  }

  try {
    // The schema is provisioned separately. Reading a page must not create tables
    // or indexes; a missing table is handled by P2021 below.
    // Freeze membership by insertion time, not PLC time: a delayed upload may
    // describe an old event. Break same-time ties deterministically across pages.
    const where = { siteId, ...(through ? { createdAt: { lte: new Date(through) } } : {}) };
    const rows = await db.equipmentEvent.findMany({
      where,
      include: { device: { select: { name: true } } },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      skip: offset,
      take: limit
    });
    const total = await db.equipmentEvent.count({ where });
    // Legacy rows (or a late-arriving sensor packet) may lack a snapshot.
    // Resolve only blanks on this page, in one batched read. Never write on GET.
    const blankIds = siteId === GOLD_SITE ? rows.filter(e => e.deviceId === GOLD_DEVICE
      && e.channel === 'CH1' && ['liquid_pump_on','liquid_pump_off'].includes(e.eventType)
      && e.processTemperature === null).map(e => e.id) : [];
    const priorTemperatures = new Map(blankIds.length ? (await db.$queryRaw<{id:string;value:number|null}[]>(
      blankPumpReadings(Prisma.sql`e.id IN (${Prisma.join(blankIds)})`)
    )).map(r => [r.id, r.value] as const) : []);

    // Use persisted history, not the visible page, so pagination cannot change timing.
    // Temperature cycling is distinct from operator shutdowns and fault stops.
    const timings = rows.length ? await db.$queryRaw<Array<{
      id: string; offCycleSeconds: number | null; sincePreviousOffCycleSeconds: number | null; cycleHighTemperatureF: number | null; onCycleSeconds: number | null;
    }>>(Prisma.sql`
      SELECT e.id,
        CASE WHEN e."eventType" = 'reached_temperature' THEN EXTRACT(EPOCH FROM (e."occurredAt" - run."occurredAt"))::double precision END AS "onCycleSeconds",
        (
          SELECT MAX(t.value) FROM "TelemetrySample" t
          WHERE t."deviceId" = e."deviceId"
            AND t.key IN (lower(e.channel) || '_temperature', lower(e.channel) || '_temperature_c', lower(e.channel) || '_temperature_f')
            AND upper(t.unit) IN ('F', '°F')
            AND t.value > '-Infinity'::float8 AND t.value < 'Infinity'::float8
            AND t."capturedAt" >= run."occurredAt" AND t."capturedAt" <= CASE WHEN e."eventType" = 'reached_temperature' THEN e."occurredAt" ELSE p."occurredAt" END
        ) AS "cycleHighTemperatureF",
        CASE WHEN e."eventType" = 'compressor_started'
          AND NOT EXISTS (
            SELECT 1 FROM "EquipmentEvent" x
            WHERE x."siteId" = e."siteId" AND x."deviceId" = e."deviceId"
              AND x.channel = e.channel AND x."eventType" = 'compressor_started'
              AND x."occurredAt" > p."occurredAt" AND x."occurredAt" < e."occurredAt"
          ) THEN EXTRACT(EPOCH FROM (e."occurredAt" - p."occurredAt"))::double precision
          END AS "offCycleSeconds",
        CASE WHEN e."eventType" = 'reached_temperature'
          AND EXISTS (
            SELECT 1 FROM "EquipmentEvent" x
            WHERE x."siteId" = e."siteId" AND x."deviceId" = e."deviceId"
              AND x.channel = e.channel AND x."eventType" = 'compressor_started'
              AND x."occurredAt" > p."occurredAt" AND x."occurredAt" < e."occurredAt"
          ) THEN EXTRACT(EPOCH FROM (e."occurredAt" - p."occurredAt"))::double precision
          END AS "sincePreviousOffCycleSeconds"
      FROM "EquipmentEvent" e
      CROSS JOIN LATERAL (
        SELECT p."occurredAt" FROM "EquipmentEvent" p
        WHERE p."siteId" = e."siteId" AND p."deviceId" = e."deviceId"
          AND p.channel = e.channel AND p."eventType" = 'reached_temperature'
          AND p."occurredAt" < e."occurredAt"
        ORDER BY p."occurredAt" DESC LIMIT 1
      ) p
      LEFT JOIN LATERAL (
        SELECT start."occurredAt" FROM "EquipmentEvent" start
        WHERE start."siteId" = e."siteId" AND start."deviceId" = e."deviceId"
          AND start.channel = e.channel AND start."eventType" = 'compressor_started'
          AND start."occurredAt" < CASE WHEN e."eventType" = 'reached_temperature' THEN e."occurredAt" ELSE p."occurredAt" END
          AND NOT EXISTS (
            SELECT 1 FROM "EquipmentEvent" interruption
            WHERE interruption."deviceId" = e."deviceId"
              AND (interruption.channel = e.channel OR interruption.channel = 'SYSTEM')
              AND interruption."eventType" IN ('system_off', 'high_pressure_stop', 'compressor_stopped', 'reached_temperature')
              AND interruption."occurredAt" > start."occurredAt" AND interruption."occurredAt" < CASE WHEN e."eventType" = 'reached_temperature' THEN e."occurredAt" ELSE p."occurredAt" END
          )
        ORDER BY start."occurredAt" DESC LIMIT 1
      ) run ON TRUE
      WHERE e.id IN (${Prisma.join(rows.map((row) => row.id))})
        AND e."eventType" IN ('compressor_started', 'reached_temperature')
        AND NOT EXISTS (
          SELECT 1 FROM "EquipmentEvent" b
          WHERE b."siteId" = e."siteId" AND b."deviceId" = e."deviceId"
            AND (b.channel = e.channel OR b.channel = 'SYSTEM')
            AND b."eventType" IN ('system_on', 'system_off', 'high_pressure_stop',
              'high_pressure_cleared', 'compressor_stopped')
            AND b."occurredAt" >= p."occurredAt" AND b."occurredAt" <= e."occurredAt"
        )
    `) : [];
    const timingById = new Map(timings.map((timing) => [timing.id, timing]));

    return {
      events: rows.map((row) => ({
        offCycleSeconds: timingById.get(row.id)?.offCycleSeconds ?? null,
        cycleHighTemperatureF: timingById.get(row.id)?.cycleHighTemperatureF ?? null,
        onCycleSeconds: timingById.get(row.id)?.onCycleSeconds ?? null,
        sincePreviousOffCycleSeconds: timingById.get(row.id)?.sincePreviousOffCycleSeconds ?? null,
        id: row.id,
        siteId: row.siteId,
        deviceId: row.deviceId,
        deviceName: row.device.name,
        channel: row.channel,
        eventType: row.eventType,
        message: row.message,
        occurredAt: row.occurredAt.toISOString(),
        highPressure: row.highPressure,
        lowPressure: row.lowPressure,
        processTemperature: row.processTemperature ?? priorTemperatures.get(row.id) ?? null,
        temperatureUnit: priorTemperatures.get(row.id) != null ? '°F' : row.temperatureUnit,
        compressorAmps: row.compressorAmps,
        runtimeMinutes: row.runtimeMinutes,
        setpoint: row.setpoint,
        setpointUnit: row.setpointUnit
      })),
      total,
      persistenceReady: true
    };
  } catch (error) {
    if (isMissingEquipmentEventTable(error)) {
      return { events: [], total: 0, persistenceReady: false };
    }
    throw error;
  }
}
