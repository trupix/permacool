export type TelemetryPointIdentity = {
  deviceId: string;
  key: string;
  latestTimestamp: string;
};

export function normalizeTelemetryKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function resolveTelemetryPoint<T extends TelemetryPointIdentity>(
  points: T[],
  aliases: string[]
): { point?: T; ambiguous: boolean } {
  const normalizedAliases = new Set(aliases.map(normalizeTelemetryKey));
  const matches = points.filter((point) => normalizedAliases.has(normalizeTelemetryKey(point.key)));

  if (!matches.length) return { point: undefined, ambiguous: false };

  const matchedDeviceIds = new Set(matches.map((point) => point.deviceId));
  if (matchedDeviceIds.size > 1) return { point: undefined, ambiguous: true };

  const newestPoint = [...matches].sort(
    (left, right) => Date.parse(right.latestTimestamp) - Date.parse(left.latestTimestamp)
  )[0];

  return { point: newestPoint, ambiguous: false };
}

export type SensorStatus = 'Simulated' | 'Unavailable';

function qualityBit(value: unknown): boolean | undefined {
  if (value === 1 || value === true || value === '1') return true;
  if (value === 0 || value === false || value === '0') return false;
  return undefined;
}

// Saved points advance independently. A withheld reading can leave an old
// number behind, so the quality pair must qualify the same sensor and scan.
export function resolveSensorPoint<T extends TelemetryPointIdentity & { latestValue: unknown }>(
  points: T[],
  aliases: string[]
): { point?: T; ambiguous: boolean; status?: SensorStatus } {
  const reading = resolveTelemetryPoint(points, aliases);
  if (reading.ambiguous) return reading;
  const { point } = reading;
  const scoped = point ? points.filter((item) => item.deviceId === point.deviceId) : points;
  const simulation = resolveTelemetryPoint(scoped, aliases.map((key) => 'simulated_' + key));
  const validity = resolveTelemetryPoint(scoped, aliases.map((key) => 'valid_' + key));
  if (simulation.ambiguous || validity.ambiguous) return { ambiguous: true };
  const sim = simulation.point;
  const valid = validity.point;
  if (!sim && !valid) return reading; // Legacy sensor without quality flags.
  if (sim && valid && sim.deviceId !== valid.deviceId) return { ambiguous: true };
  if (sim && qualityBit(sim.latestValue) === true &&
      (!valid || Date.parse(sim.latestTimestamp) >= Date.parse(valid.latestTimestamp))) {
    return { ambiguous: false, status: 'Simulated' };
  }
  if (!point || !sim || !valid || qualityBit(sim.latestValue) !== false ||
      qualityBit(valid.latestValue) !== true ||
      normalizeTelemetryKey(sim.key) !== 'simulated' + normalizeTelemetryKey(point.key) ||
      normalizeTelemetryKey(valid.key) !== 'valid' + normalizeTelemetryKey(point.key) ||
      Date.parse(sim.latestTimestamp) !== Date.parse(point.latestTimestamp) ||
      Date.parse(valid.latestTimestamp) !== Date.parse(point.latestTimestamp)) {
    return { ambiguous: false, status: 'Unavailable' };
  }
  return reading;
}

// The 8-hour boxes are snapshots, not live meters. Mask only the simulated
// sensor's extremes, leaving the stored samples and cycle calculations alone.
export function cycleSensorSimulation(
  flags: Array<TelemetryPointIdentity & { latestValue: unknown }>,
  deviceId: string,
  channel: string
) {
  const own = flags.filter((point) => point.deviceId === deviceId);
  const simulated = (...names: string[]) =>
    resolveSensorPoint(own, names.map((name) => channel + '_' + name)).status === 'Simulated';
  return {
    lowPressure: simulated('low_pressure', 'low_pressure_psi', 'lowside_pressure', 'ai_low_pressure'),
    highPressure: simulated('high_pressure', 'high_pressure_psi', 'highside_pressure', 'ai_high_pressure'),
    temperature: simulated('temperature', 'temperature_c', 'temperature_f', 'ai_temperature')
  };
}
