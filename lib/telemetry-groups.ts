export type TelemetryPointIdentity = {
  deviceId: string;
  key: string;
  latestTimestamp: string;
  quality?: string;
  qualitySequence?: number;
  qualitySession?: string;
};

const FAST_TELEMETRY_KEY_PATTERN =
  /^(?:ch[1-5](?:ai)?(?:temperature[fc]?|highpressure(?:psi)?|highsidepressure|lowpressure(?:psi)?|lowsidepressure|compressoramps|pumpamps|amps)|controllerheartbeat|epicheartbeat|heartbeat|noderedpacreadok|pacapireadok|pacstrategyrunning|controllerstrategyrunning|strategyrunning|paciocommunicationok|controlleriocommunicationok|controlleriocommunicationenabled|controllerioready|pacioready|iounitready|iochannelfaultcount|paciochannelfaultcount)$/;

function normalizeTelemetryKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function isFastTelemetryKey(key: string): boolean {
  const normalized = normalizeTelemetryKey(key);
  return FAST_TELEMETRY_KEY_PATTERN.test(normalized.replace(/^(?:simulated|valid)(?=ch[1-5])/, ''));
}

export function mergeTelemetryPoints<T extends TelemetryPointIdentity>(
  current: T[],
  incoming: T[]
): T[] {
  const merged = new Map(
    current.map((point) => [
      `${point.deviceId}:${normalizeTelemetryKey(point.key)}`,
      point
    ])
  );

  for (const point of incoming) {
    const identity = `${point.deviceId}:${normalizeTelemetryKey(point.key)}`;
    const existing = merged.get(identity);
    // A source clock correction can move the numeric timestamp backward.
    // Keep newer observations and fail closed if a quality lookup was lost.
    if (point.quality !== undefined) {
      if (existing?.qualitySession && point.qualitySession === existing.qualitySession &&
          point.qualitySequence !== undefined && existing.qualitySequence !== undefined &&
          point.qualitySequence < existing.qualitySequence) continue;
      merged.set(identity, point);
      continue;
    }
    const existingTimestamp = existing ? Date.parse(existing.latestTimestamp) : Number.NaN;
    const incomingTimestamp = Date.parse(point.latestTimestamp);

    // A slower legacy refresh may arrive after the same numeric point gained
    // a committed quality verdict (including a null measurement). Do not let
    // that older response remove the verdict and resurrect the old number.
    if (existing?.qualitySession && existing.qualitySequence !== undefined &&
        Number.isFinite(existingTimestamp) && incomingTimestamp === existingTimestamp) continue;

    if (
      !existing ||
      !Number.isFinite(existingTimestamp) ||
      (Number.isFinite(incomingTimestamp) && incomingTimestamp >= existingTimestamp)
    ) {
      merged.set(identity, point);
    }
  }

  return [...merged.values()];
}
