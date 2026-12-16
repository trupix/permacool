import { db } from '@/lib/db';
import profile from '@/server/telemetry-queue/golddrop-profile.cjs';

type Point = { deviceId: string; key: string; latestTimestamp: string | Date; latestValue: unknown; unit: string };
type QualityRow = {
  signal: string;
  observed_at: Date | string;
  body: {
    quality?: string;
    value?: unknown;
    source?: string;
    unit?: string;
    _capture?: { session: string; sequence: number };
  };
};
export const ACTIVE_STALE_MS = 60_000;
// 60s capture + 125s delivery + 30s tolerance, only for a verified Off state.
export const RESTING_STALE_MS = 215_000;
type Mapping = { key: string; source: string; unit: string };
const mappings = new Map<string, Mapping>(profile.mappings.map((m: Mapping) => [m.key, m] as const));

// Only bind metadata to the exact numeric reading. The two queries may
// straddle a batch commit, and older legacy points may have a different time.
function matches(point: Point, row: QualityRow): boolean {
  const expected = mappings.get(point.key);
  return !!expected && expected.source === row.body.source && expected.unit === row.body.unit &&
    point.unit === row.body.unit && typeof point.latestValue === 'number' &&
    Number.isFinite(point.latestValue) && point.latestValue === row.body.value &&
    new Date(row.observed_at).getTime() === new Date(point.latestTimestamp).getTime();
}

export async function attachTelemetryQuality<T extends Point>(siteId: string, points: T[]) {
  const relevant = (p: Point) => p.deviceId === profile.deviceId && mappings.has(p.key);
  if (siteId !== profile.siteId || process.env.TELEMETRY_QUEUE_QUALITY_ENABLED !== 'true' ||
      !points.some(relevant)) return points;
  let rows: QualityRow[] = [];
  try {
    rows = await db.$queryRaw<QualityRow[]>`SELECT signal, observed_at, body FROM queue_latest WHERE scope = ${profile.scope}`;
  } catch {
    console.error('Quality metadata unavailable. Configured GoldDrop readings marked unknown.');
  }
  const byKey = new Map(rows.map(r => [r.signal, r]));
  const now = Date.now();
  const system = byKey.get('ch1_system_on');
  const systemAt = system ? new Date(system.observed_at).getTime() : NaN;
  const systemPoint = points.find(p => relevant(p) && p.key === 'ch1_system_on');
  // The fast read omits System On. The server can still check its queue row.
  const modeValid = system?.body.quality === 'good' && system.body.source === 'CH1_SystemOn' &&
    system.body.unit === 'bool' && Number.isFinite(systemAt) && systemAt <= now + 5000 &&
    (!systemPoint || matches(systemPoint, system));
  const resting = modeValid && system?.body.value === 0 && now - systemAt < RESTING_STALE_MS;
  const freshnessMode = resting ? 'off' :
    modeValid && system?.body.value === 1 && now - systemAt < ACTIVE_STALE_MS ? 'on' : 'unknown';
  const staleAfterMs = resting ? RESTING_STALE_MS : ACTIVE_STALE_MS;
  return points.map(p => {
    if (!relevant(p)) return p;
    const row = byKey.get(p.key);
    const at = row ? new Date(row.observed_at).getTime() : NaN;
    let quality = row?.body.quality || 'unknown';
    if (!row || !Number.isFinite(at)) quality = 'unknown';
    else if (at > now + 5000) quality = 'clock';
    else if (quality === 'good' && now - at >= staleAfterMs) quality = 'stale';
    else if (quality === 'good' && !matches(p, row)) quality = 'unknown';
    return {
      ...p, quality, qualityObservedAt: Number.isFinite(at) ? new Date(at).toISOString() : null,
      qualitySequence: row?.body._capture?.sequence, qualitySession: row?.body._capture?.session,
      freshnessMode, staleAfterMs
    };
  });
}
