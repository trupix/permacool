export const KE2_DEVICE_ID = 'epic-golddrop-golddrop-epic-01-4oic';
export type Ke2Point = { deviceId: string; key: string; unit?: string; latestValue: unknown; latestTimestamp: string; quality?: string; freshnessMode?: string };
export const KE2_METRICS = [
  { key: 'superheat', label: 'Superheat', unit: '°F difference' },
  { key: 'suction_pressure', label: 'Low Pressure', unit: 'psig' },
  { key: 'suction_temperature', label: 'Suction temperature', unit: '°F' },
  { key: 'saturation_temperature', label: 'Saturation temperature', unit: '°F' },
  { key: 'valve_position', label: 'Valve position', unit: '%' }
] as const;
const ALARMS = ['Pressure sensor fault', 'Inlet sensor fault', 'Suction sensor fault', 'Air sensor fault',
  'High superheat', 'Low superheat', 'High temperature', 'Low temperature', 'Pump down',
  'Compressor short cycle', 'Low-pressure cutout', 'Power failure'];

export function describeKe2Alarms(alarmMask: number | null) {
  const alarms = alarmMask === null ? [] : ALARMS.filter((_, bit) => (alarmMask & (1 << bit)) !== 0);
  if (alarmMask !== null && (alarmMask & 0xf000)) alarms.push(`Unrecognized alarm (0x${(alarmMask & 0xf000).toString(16).toUpperCase()})`);
  return alarms;
}

// The dual reader uses one pressure and validity pair for both the chart and the
// panel. Keep GoldDrop's original, unprefixed channel and wiring semantics.
const circuitUnits: Record<string, string> = {
  observed_at_ms: 'ms', alarm_mask: 'bitmask', system_status_code: 'code', read_sequence: 'count',
  superheat: 'delta_degF', suction_pressure: 'psig', suction_temperature: 'degF',
  saturation_temperature: 'degF', valve_position: '%'
};
const statusCodes = new Map([[0, 'Starting'], [1, 'Cooling'], [2, 'Off cycle'], [4, 'Defrost'],
  [32, 'System off'], [8192, 'Low-pressure cutout'], [16384, 'Test']]);
const sensorFaults = { superheat: 5, suction_pressure: 1, suction_temperature: 4, saturation_temperature: 1, valve_position: 0 };

function channelKey(prefix: string, key: string) {
  return key === 'suction_pressure' ? prefix + 'suction_psig' :
    key === 'suction_pressure_valid' ? 'valid_' + prefix + 'suction_psig' : prefix + key;
}

// Same device packet, units and validity checks for both Live and saved samples.
export function ke2HistoryColumns(channel: string) {
  const prefix = channel.toLowerCase() + '_ke2_';
  return [
    'observed_at_ms', 'communication_connected', 'data_valid', 'fahrenheit_verified', 'read_sequence',
    'system_status_code', 'alarm_mask', 'valve_manual', ...KE2_METRICS.flatMap(({key}) => [key, key + '_valid'])
  ].map(key => ({ key: channelKey(prefix, key), unit: circuitUnits[key] ?? 'bool' }));
}

export function readKe2Telemetry(points: Ke2Point[], now: number, fetchFailed = false,
  circuit?: { deviceId: string; channel: string }) {
  const device = circuit?.deviceId ?? KE2_DEVICE_ID;
  const prefix = circuit ? circuit.channel.toLowerCase() + '_ke2_' : 'ke2_';
  const byKey = new Map(points.filter(p => p.deviceId === device &&
    (p.key.startsWith(prefix) || p.key === 'valid_' + prefix + 'suction_psig')).map(p => [p.key, p]));
  const find = (key: string) => {
    if (!circuit) return byKey.get(prefix + key);
    const point = byKey.get(channelKey(prefix, key));
    return point?.unit === (circuitUnits[key] ?? 'bool') ? point : undefined;
  };
  const observation = find('observed_at_ms');
  const observedAt = typeof observation?.latestValue === 'number' ? observation.latestValue : NaN;
  const age = now - observedAt;
  const usable = (p: Ke2Point) => p.quality === undefined || p.quality === "good";
  const resting = !circuit && observation?.quality === "good" && observation.freshnessMode === "off";
  const fresh = !!observation && usable(observation) && !fetchFailed && Number.isFinite(observedAt) && age >= -5000 && (resting ? age < 215000 : circuit ? age < 45000 : age <= 45000) &&
    Date.parse(observation!.latestTimestamp) === observedAt;
  // Every value/quality flag must belong to the same observation batch. Omitted
  // measurements remain in the database and must never become current again.
  const value = (key: string) => {
    const p = find(key);
    return fresh && p && usable(p) && Date.parse(p.latestTimestamp) === observedAt &&
      typeof p.latestValue === 'number' && Number.isFinite(p.latestValue) ? p.latestValue : null;
  };
  const seq = value('read_sequence');
  const connected = value('communication_connected') === 1 && (!circuit || (seq !== null && Number.isInteger(seq) && seq > 0));
  const valid = connected && value('data_valid') === 1 && value('fahrenheit_verified') === 1;
  const status = circuit && valid ? value('system_status_code') : null;
  const mode = status === null ? undefined : statusCodes.get(status);
  const controller = circuit ? (mode ? Number(status !== 32) : null) :
    valid && value('status_valid') === 1 ? value('controller_on') : null;
  const mask = valid && (circuit || value('alarms_valid') === 1) ? value('alarm_mask') : null;
  const alarmMask = mask !== null && Number.isInteger(mask) && mask >= 0 && mask <= 65535 ? mask : null;
  const alarms = describeKe2Alarms(alarmMask);
  const communication = !observation ? 'Waiting for KE2 data' : fetchFailed ? 'Communication unavailable' :
    !fresh ? 'Communication stale' : connected ? 'Communication connected' : 'Communication not verified';
  return {
    communication, connected: fresh && connected, fresh, resting: fresh && resting,
    observedAt: Number.isFinite(observedAt) ? observedAt : null,
    controller: controller === 1 ? 'Controller ON' : controller === 0 ? 'Controller Off' : 'Controller — Unknown',
    mode, externalOff: circuit ? status === 32 :
      valid && value('status_valid') === 1 && value('external_system_off_channel3') === 1,
    alarms, alarmsKnown: alarmMask !== null, manualValve: valid && value('valve_manual') === 1,
    metrics: KE2_METRICS.map(metric => {
      const flag = value(`${metric.key}_valid`);
      const maskBits = sensorFaults[metric.key];
      const fault = !!circuit && alarmMask !== null && (alarmMask & maskBits) !== 0;
      const missingMask = !!circuit && maskBits !== 0 && alarmMask === null;
      const reading = valid && flag === 1 && !fault && !missingMask ? value(metric.key) : null;
      const valveInvalid = circuit && metric.key === 'valve_position' && reading !== null &&
        (reading < 0 || reading > 100 || ![0, 1].includes(value('valve_manual') ?? -1));
      return { ...metric, value: valveInvalid ? null : reading,
        unavailable: !fresh ? 'Awaiting current data' : valid && (fault || flag === 0) ? 'Sensor / reading fault' : 'Reading unavailable' };
    })
  };
}
