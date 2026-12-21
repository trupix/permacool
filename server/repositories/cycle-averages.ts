import { Prisma } from '@prisma/client';
import { unstable_cache } from 'next/cache';
import { db } from '@/lib/db';
import { cycleSensorSimulation } from '@/lib/equipment/telemetry';
import { shouldUseDatabase } from './shared';

const operatingMs = 8 * 60 * 60 * 1000;
const freshnessMs = 120_000;
type StateRun = { start: Date; end: Date; enabled: boolean; samples: number };

// Collapse a bounded, indexed page before returning it to the web server.
// Keep off runs and singletons: the edge of a page may break or extend a run.
function readStateRuns(deviceId: string, key: string, floor: Date, cursor: Date | undefined, take: number) {
  return db.$queryRaw<StateRun[]>(Prisma.sql`
    WITH bounds AS MATERIALIZED (
      SELECT min(t) AS oldest, max(t) AS newest FROM (
        SELECT "capturedAt" AS t FROM "TelemetrySample"
        WHERE "deviceId" = ${deviceId} AND key = ${key} AND "capturedAt" >= ${floor}
          ${cursor ? Prisma.sql`AND "capturedAt" < ${cursor}` : Prisma.empty}
        ORDER BY "capturedAt" DESC LIMIT ${take}
      ) stamps
    ), page AS MATERIALIZED (
      -- Find the page edges from the timestamp index alone. Asking for the
      -- newest timestamp plus the remaining range lets Postgres batch heap
      -- reads (BitmapOr) rather than fetching cold rows one disk trip at a time.
      SELECT "capturedAt" AS t, (value > 0 AND value <> 'NaN'::float8) AS enabled
      FROM "TelemetrySample"
      WHERE "deviceId" = ${deviceId} AND key = ${key} AND (
        "capturedAt" = (SELECT newest FROM bounds)
        OR ("capturedAt" >= (SELECT oldest FROM bounds) AND "capturedAt" < (SELECT newest FROM bounds))
      )
    ), edges AS (
      SELECT t, enabled, lag(t) OVER w AS newer, lag(enabled) OVER w AS was_enabled
      FROM (SELECT t, enabled FROM page ORDER BY t DESC LIMIT ${take}) capped
      WINDOW w AS (ORDER BY t DESC)
    ), runs AS (
      SELECT t, enabled, count(*) FILTER (WHERE enabled IS DISTINCT FROM was_enabled
        OR (enabled AND newer - t > ${freshnessMs} * interval '1 millisecond'))
        OVER (ORDER BY t DESC ROWS UNBOUNDED PRECEDING) AS run
      FROM edges
    )
    SELECT min(t) AS start, max(t) AS "end", enabled, count(*)::int AS samples
    FROM runs GROUP BY run, enabled ORDER BY run
  `);
}

// Only adjacent, fresh enabled samples establish observed operating time.
// Missing communication is never silently counted as system-on time.
const readCycleAverages = unstable_cache(async (siteId: string, _window: number) => {
  if (!shouldUseDatabase()) return [];
  const systemKeys = ['ch1_system_on','ch2_system_on','ch3_system_on','ch4_system_on'];
  const latest = await db.telemetryPoint.findMany({
    where: { device: { siteId }, OR: [
      { key: { in: systemKeys } }, { key: { startsWith: 'simulated_' } }, { key: { startsWith: 'valid_' } }
    ] },
    select: { deviceId: true, key: true, latestValue: true, latestTimestamp: true }
  });
  const points = latest.filter((point) => systemKeys.includes(point.key));
  const flags = latest.filter((point) => !systemKeys.includes(point.key))
    .map((point) => ({ ...point, latestTimestamp: point.latestTimestamp.toISOString() }));
  const floor = new Date(Date.now() - 30 * 86400000);
  const windows: Array<{ deviceId: string; channel: string; start: Date; end: Date }> = [];
  await Promise.all(points.map(async point => {
    let used = 0, read = 0;
    let cursor: Date | undefined;
    let newerOn: Date | undefined;
    const own: typeof windows = [];
    while (used < operatingMs && read < 50000) {
      // Most active units finish on the first read. For long off periods,
      // use a slightly larger bounded page without widening the history.
      const take = Math.min(read === 0 ? 2500 : 5000, 50000 - read);
      const runs = await readStateRuns(point.deviceId, point.key, floor, cursor, take);
      if (!runs.length) break;
      const count = runs.reduce((n, run) => n + run.samples, 0);
      read += count;
      for (const run of runs) {
        if (!run.enabled) {
          newerOn = undefined;
          continue;
        }
        // Only bridge two enabled page edges if their samples are fresh.
        const end = newerOn && newerOn.getTime() - run.end.getTime() <= freshnessMs ? newerOn : run.end;
        newerOn = run.start;
        const amount = Math.min(end.getTime() - run.start.getTime(), operatingMs - used);
        if (amount <= 0) continue;
        const start = new Date(end.getTime() - amount);
        const previous = own[own.length - 1];
        if (previous?.start.getTime() === end.getTime()) previous.start = start;
        else own.push({ deviceId: point.deviceId, channel: point.key.split('_')[0].toUpperCase(), start, end });
        used += amount;
        if (used >= operatingMs) break;
      }
      cursor = runs[runs.length - 1].start;
      if (count < take) break;
    }
    windows.push(...own.reverse());
  }));
  const earliest = new Date(windows.length ? Math.min(...windows.map(w => w.start.getTime())) : Date.now());
  const events = windows.length ? await db.equipmentEvent.findMany({ where: { siteId, occurredAt: { gte: earliest } },
    orderBy: { occurredAt: 'asc' }, select: { deviceId: true, channel: true, eventType: true, occurredAt: true } }) : [];
  const devices = await db.device.findMany({ where: { siteId }, select: { id: true, name: true } });
  return Promise.all(points.map(async point => {
    const deviceId = point.deviceId, channel = point.key.split('_')[0].toUpperCase();
    const id = `${deviceId}|${channel}`;
    const own = windows.filter(w => `${w.deviceId}|${w.channel}` === id);
    // Aggregate only pressure samples inside the same observed system-on windows.
    // Empty history stays unavailable, never a fabricated zero PSI reading.
    const pressure = own.length ? await db.telemetrySample.groupBy({
      by: ['key'],
      where: { deviceId, key: { in: [`${channel.toLowerCase()}_low_pressure`, `${channel.toLowerCase()}_high_pressure`] },
        unit: { equals: 'psi', mode: 'insensitive' },
        OR: own.map(w => ({ capturedAt: { gte: w.start, lte: w.end } })) },
      _min: { value: true }, _max: { value: true }
    }) : [];
    const pressureLow = pressure.find(p => p.key.endsWith('_low_pressure'))?._min.value ?? null;
    const pressureHigh = pressure.find(p => p.key.endsWith('_high_pressure'))?._max.value ?? null;
    const temperature = own.length ? await db.telemetrySample.aggregate({
      where: { deviceId,
        key: { in: [`${channel.toLowerCase()}_temperature_c`, `${channel.toLowerCase()}_temperature`, `${channel.toLowerCase()}_temperature_f`] },
        unit: { in: ['F', '°F'], mode: 'insensitive' },
        OR: own.map(w => ({ capturedAt: { gte: w.start, lte: w.end } })) },
      _min: { value: true }, _max: { value: true }
    }) : null;
    const temperatureLow = temperature?._min.value ?? null;
    const temperatureHigh = temperature?._max.value ?? null;
    const off: number[] = [], between: number[] = [];
    for (const window of own) {
      let reached: number | null = null, resumed = false;
      for (const e of events) {
        const t = e.occurredAt.getTime();
        if (e.deviceId !== deviceId || (e.channel !== channel && e.channel !== 'SYSTEM') || t < window.start.getTime() || t > window.end.getTime()) continue;
        if (['system_on','system_off','high_pressure_stop','high_pressure_cleared','compressor_stopped'].includes(e.eventType)) { reached = null; resumed = false; }
        if (e.channel !== channel) continue;
        if (e.eventType === 'reached_temperature') {
          if (reached !== null && resumed && t > reached) between.push((t-reached)/1000);
          reached = t; resumed = false;
        }
        if (e.eventType === 'compressor_started' && reached !== null && !resumed && t > reached) {
          off.push((t-reached)/1000); resumed = true;
        }
      }
    }
    const mean = (values: number[]) => values.length ? values.reduce((a,b) => a+b,0)/values.length : null;
    return { id, channel, deviceName: devices.find(d => d.id === deviceId)?.name ?? deviceId,
      simulated: cycleSensorSimulation(flags, deviceId, channel),
      pressureLow: pressureLow !== null && Number.isFinite(pressureLow) ? pressureLow : null,
      pressureHigh: pressureHigh !== null && Number.isFinite(pressureHigh) ? pressureHigh : null,
      temperatureLow: temperatureLow !== null && Number.isFinite(temperatureLow) ? temperatureLow : null,
      temperatureHigh: temperatureHigh !== null && Number.isFinite(temperatureHigh) ? temperatureHigh : null,
      hours: own.reduce((n,w) => n+(w.end.getTime()-w.start.getTime())/3600000,0),
      asOf: own.length ? own[own.length-1].end.toISOString() : null, off: mean(off), between: mean(between), offCount: off.length, betweenCount: between.length,
      offLow: off.length ? Math.min(...off) : null, offHigh: off.length ? Math.max(...off) : null,
      betweenLow: between.length ? Math.min(...between) : null, betweenHigh: between.length ? Math.max(...between) : null };
  }));
}, ['system-on-cycle-averages-v8-runs'], { revalidate: 1800 });

const pending = new Map<string, ReturnType<typeof readCycleAverages>>();
export function getSiteCycleAverages(siteId: string) {
  // Match the visible timer's fixed half-hour boundaries even after an idle day.
  const window = Math.floor(Date.now() / 1_800_000);
  const key = window + ':' + siteId;
  const existing = pending.get(key);
  if (existing) return existing;
  const result = readCycleAverages(siteId, window).finally(() => pending.delete(key));
  pending.set(key, result);
  return result;
}

export type CycleAverageRows = Awaited<ReturnType<typeof getSiteCycleAverages>>;
