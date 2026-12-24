import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { ke2HistoryColumns, readKe2Telemetry, type Ke2Point } from '@/lib/equipment/ke2-telemetry';
import { pressurePair, suctionKeys, type SuctionProfile, type SuctionReading } from '@/lib/equipment/suction';

type Capture = { at: Date; count: number; coherent: boolean; detailed: boolean; values: (number | null)[] };

// Up to 5,761 captures per circuit/day; return one vector per capture instead of
// transferring ~121,000 key/unit/id records. The query is parameterized and
// restricted to an authorized, commissioned profile by the caller.
export async function savedKe2Trends(profile: SuctionProfile, from: number, through: number) {
  const keys = suctionKeys(profile.channel);
  const columns = ke2HistoryColumns(profile.channel);
  const fields = [...columns, {key: keys.roof, unit: 'psig'},
    {key: keys.roofValid, unit: 'bool'}, {key: keys.simulated, unit: 'bool'}];
  const limit = Math.ceil((through - from) / profile.cadenceMs * 1.1) + 10;
  const maxRows = limit * fields.length;
  const cells = fields.map(({key,unit}) => Prisma.sql`max(value) FILTER (WHERE key = ${key} AND unit = ${unit})`);
  const captures = await db.$queryRaw<Capture[]>`
    SELECT "capturedAt" AS at, count(*)::int AS count,
      min(batch) = max(batch) AND count(*) = count(DISTINCT key) AS coherent,
      bool_or(key NOT IN (${Prisma.join(Object.values(keys))})) AS detailed,
      json_build_array(${Prisma.join(cells)}) AS values
    FROM (
      SELECT "capturedAt", key, unit, value,
        CASE WHEN id LIKE 'r1:%' AND length(split_part(id, ':', 2)) = 43
          THEN left(id, 46) ELSE id END AS batch
      FROM "TelemetrySample"
      WHERE "deviceId" = ${profile.deviceId} AND key IN (${Prisma.join(fields.map(f => f.key))})
        AND "capturedAt" BETWEEN ${new Date(from).toISOString()}::timestamp AND ${new Date(through).toISOString()}::timestamp
      LIMIT ${maxRows + 1}
    ) s
    GROUP BY "capturedAt" ORDER BY "capturedAt"
    LIMIT ${limit + 1}`;
  if (captures.length > limit || captures.reduce((sum, c) => sum + c.count, 0) > maxRows) return null;

  const index = new Map(fields.map(({key}, i) => [key, i]));
  return captures.map((capture): SuctionReading => {
    const at = capture.at.getTime();
    // Two batches at the same instant, or a repeated key, are ambiguous. The
    // MAX above only projects unique values; it never chooses among duplicates.
    if (!capture.coherent) return pressurePair(at, null, null, false);
    function value(key: string) {
      const v = capture.values[index.get(key)!];
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    }
    const sim = value(keys.simulated);
    const roof = sim === 0 && value(keys.roofValid) === 1 ? value(keys.roof) : null;
    if (!capture.detailed) {
      // Before the details rollout the pressure pair had its own validity flags.
      const plate = value(keys.plateValid) === 1 ? value(keys.plate) : null;
      return pressurePair(at, plate, roof, sim === 1);
    }
    const timestamp = capture.at.toISOString();
    const points: Ke2Point[] = columns.map((col, i) => ({
      ...col, deviceId: profile.deviceId, latestValue: capture.values[i], latestTimestamp: timestamp
    }));
    // Judge this packet at its original timestamp, not the time of viewing.
    // Only the existing three-interval live indicator looks at the current clock.
    const frame = readKe2Telemetry(points, at, false, profile);
    const get = (key: string) => frame.metrics.find(m => m.key === key)?.value ?? null;
    return {
      ...pressurePair(at, get('suction_pressure'), roof, sim === 1),
      ke2: {
        suctionTemp: get('suction_temperature'), saturationTemp: get('saturation_temperature'),
        superheat: get('superheat'), valve: get('valve_position'),
        manual: frame.manualValve, mode: frame.mode ?? null
      }
    };
  });
}
