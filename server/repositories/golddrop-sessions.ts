import type { Prisma } from '@prisma/client';
import { buildIndex, HISTORY_SPAN, TRACE_SPAN, type SessionTrace } from '../../lib/equipment/pump-sessions';
import { GOLD_DEVICE, GOLD_SITE, pumpEdge } from '../golddrop-pump-temperature';

type Reader = Pick<Prisma.TransactionClient, '$queryRaw'>;

// Only call after verifying both site and device access. No current-value
// fallback: pump events often have no setpoint, and a modern target would
// rewrite history. Use nearby readings at edges plus intervening CH1 events.
export async function sessionIndex(db: Reader, through: number) {
  const from = new Date(through - HISTORY_SPAN);
  const previous = await db.$queryRaw<{ time: Date }[]>`
    SELECT e."occurredAt" AS time FROM "EquipmentEvent" e
    WHERE e."deviceId" = ${GOLD_DEVICE} AND e."siteId" = ${GOLD_SITE}
      AND ${pumpEdge} AND e."occurredAt" <= ${from}
    ORDER BY e."occurredAt" DESC, e.id DESC LIMIT 3`;
  const rows = await db.$queryRaw<Parameters<typeof buildIndex>[0]>`
    SELECT e."occurredAt" AS time, e."eventType" AS kind,
           COALESCE(e.setpoint, s.value) AS target,
           CASE WHEN e.setpoint IS NOT NULL THEN e."setpointUnit" ELSE s.unit END AS unit
    FROM "EquipmentEvent" e
    LEFT JOIN LATERAL (
      SELECT value, unit FROM "TelemetrySample" t
      WHERE ${pumpEdge} AND e.setpoint IS NULL AND t."deviceId" = ${GOLD_DEVICE} AND t.key = 'ch1_setpoint_c'
        AND t."capturedAt" < e."occurredAt"
        AND t."capturedAt" >= e."occurredAt" - interval '90 seconds'
      ORDER BY t."capturedAt" DESC, t."receivedAt" DESC, t.id DESC LIMIT 1
    ) s ON true
    WHERE e."deviceId" = ${GOLD_DEVICE} AND e."siteId" = ${GOLD_SITE} AND e.channel = 'CH1'
      AND e."occurredAt" >= ${previous[1]?.time ?? previous[0]?.time ?? from}
      AND e."occurredAt" <= ${new Date(through)}
      AND (${pumpEdge} OR e.setpoint IS NOT NULL)
    ORDER BY e."occurredAt", e.id`;
  return buildIndex(rows, through, previous.length === 3);
}

export async function sessionTrace(db: Reader, end: number, part: number): Promise<SessionTrace | null> {
  // Resolve boundaries from saved commands, never accept a client-selected
  // device, arbitrary signal name, or unlimited telemetry range.
  const edges = await db.$queryRaw<{ time: Date; kind: string }[]>`
    SELECT e."occurredAt" AS time, e."eventType" AS kind FROM "EquipmentEvent" e
    WHERE e."deviceId" = ${GOLD_DEVICE} AND e."siteId" = ${GOLD_SITE}
      AND ${pumpEdge} AND e."occurredAt" <= ${new Date(end)}
    ORDER BY e."occurredAt" DESC, e.id DESC LIMIT 3`;
  const [stop, on, start] = edges;
  if (!start || stop.time.getTime() !== end || stop.kind !== 'liquid_pump_off' ||
      on.kind !== 'liquid_pump_on' || start.kind !== 'liquid_pump_off' ||
      start.time >= on.time || on.time >= stop.time) return null;
  const from = start.time.getTime() + part * TRACE_SPAN;
  if (from >= end) return null;
  const through = Math.min(end, from + TRACE_SPAN);

  // The two feeds have independent clocks. Validate KE2 flags at its exact
  // observation time, not at the nearest CH1 sample or the current reading.
  const rows = await db.$queryRaw<{
    at: Date; temp: number | null; psi: number | null; target: number | null;
    ch: boolean; ke: boolean;
  }[]>`
    SELECT "capturedAt" AS at,
      bool_or(key = 'ch1_temperature_c') AS ch, bool_or(key LIKE 'ke2%') AS ke,
      max(value) FILTER (WHERE key = 'ch1_temperature_c' AND upper(trim(unit)) IN ('F','°F','DEGF')) AS temp,
      max(value) FILTER (WHERE key = 'ch1_setpoint_c' AND upper(trim(unit)) IN ('F','°F','DEGF')) AS target,
      CASE WHEN min(value) FILTER (WHERE key = 'ke2_suction_pressure_valid') = 1
             AND min(value) FILTER (WHERE key = 'ke2_communication_connected') = 1
             AND min(value) FILTER (WHERE key = 'ke2_data_valid') = 1
             AND min(value) FILTER (WHERE key = 'ke2_fahrenheit_verified') = 1
             AND min(value) FILTER (WHERE key = 'ke2_observed_at_ms') = extract(epoch FROM "capturedAt") * 1000
           THEN max(value) FILTER (WHERE key = 'ke2_suction_pressure' AND lower(trim(unit)) = 'psig')
      END AS psi
    FROM "TelemetrySample"
    WHERE "deviceId" = ${GOLD_DEVICE} AND "capturedAt" >= ${new Date(from)}
      AND "capturedAt" < ${new Date(through)}
      AND key IN ('ch1_temperature_c','ch1_setpoint_c','ke2_suction_pressure','ke2_suction_pressure_valid',
        'ke2_communication_connected','ke2_data_valid','ke2_fahrenheit_verified','ke2_observed_at_ms')
    GROUP BY "capturedAt" ORDER BY "capturedAt"`;

  const trace: SessionTrace = { from, through, temperature: [], pressure: [], targets: [] };
  const targets = new Set<number>();
  for (const { at, ch, ke, temp, psi, target } of rows) {
    if (ch) trace.temperature.push([at.getTime(), Number.isFinite(temp) ? temp : null]);
    if (ke) trace.pressure.push([at.getTime(), Number.isFinite(psi) ? psi : null]);
    if (target !== null && Number.isFinite(target)) targets.add(target);
  }
  trace.targets = [...targets];
  return trace;
}
