// @ts-nocheck
{
const assert = require('node:assert/strict');
const path = require('node:path');

const { isFastTelemetryKey, mergeTelemetryPoints } = require(
  path.join(__dirname, '..', 'lib', 'telemetry-groups.ts')
);
const { resolveSensorPoint, cycleSensorSimulation } = require(path.join(__dirname, '..', 'lib', 'equipment', 'telemetry.ts'));

for (const key of [
  'ch1_high_pressure',
  'valid_ch2_low_pressure',
  'simulated_ch1_temperature_c',
  'simulated_ch2_high_pressure',
  'valid_ch1_pump_amps',
  'ch2_high_pressure_psi',
  'ch1_low_pressure',
  'ch2_lowside_pressure',
  'ch1_temperature_c',
  'ch2_temperature_f',
  'CH1compressoramps',
  'ch2_compressor_amps',
  'CH1_aiPumpAmps',
  'ch2_pump_amps',
  'ch3_high_pressure',
  'CH3_aiCompressorAmps',
  'ch4_temperature_f',
  'CH4_aiPumpAmps',
  'ch5_high_pressure',
  'CH5_aiCompressorAmps',
  'controller_heartbeat',
  'node_red_pac_read_ok',
  'pac_strategy_running',
  'pac_io_communication_ok',
  'controller_io_ready',
  'io_channel_fault_count'
]) {
  assert.equal(isFastTelemetryKey(key), true, `${key} should use the fast telemetry channel`);
}

for (const key of [
  'ch1_compressor_runtime_min',
  'simulated_ch1_compressor_runtime_min',
  'ch2_chiller_run',
  'ch1_system_on',
  'ch2_high_pressure_stop',
  'ch1_setpoint_c'
]) {
  assert.equal(isFastTelemetryKey(key), false, `${key} should remain on the standard telemetry channel`);
}

const current = [
  {
    deviceId: 'epic-01',
    key: 'ch1_compressor_amps',
    latestTimestamp: '2026-07-25T10:00:00.000Z',
    value: 41.2
  },
  {
    deviceId: 'epic-01',
    key: 'ch1_compressor_runtime_min',
    latestTimestamp: '2026-07-25T10:00:00.000Z',
    value: 120
  }
];

const merged = mergeTelemetryPoints(current, [
  {
    deviceId: 'epic-01',
    key: 'CH1compressoramps',
    latestTimestamp: '2026-07-25T10:00:02.000Z',
    value: 43.8
  }
]);

assert.equal(merged.length, 2);
assert.equal(merged.find((point) => isFastTelemetryKey(point.key))?.value, 43.8);
assert.equal(merged.find((point) => point.key === 'ch1_compressor_runtime_min')?.value, 120);

const olderMerge = mergeTelemetryPoints(merged, [
  {
    deviceId: 'epic-01',
    key: 'ch1_compressor_amps',
    latestTimestamp: '2026-07-25T09:59:58.000Z',
    value: 10
  }
]);

assert.equal(olderMerge.find((point) => isFastTelemetryKey(point.key))?.value, 43.8);

const sample = (key, latestValue, second, deviceId = 'epic-01') => ({
  deviceId, key, latestValue, latestTimestamp: new Date(second * 1000).toISOString()
});
for (const ch of ['ch1', 'ch2']) {
  for (const sensor of ['temperature_c', 'high_pressure', 'low_pressure', 'pump_amps', 'compressor_amps']) {
    const key = ch + '_' + sensor;
    const read = (points) => resolveSensorPoint(points, [key, key + '_psi']);
    const old = sample(key, 10, 1);
    const sim = sample('simulated_' + key, 1, 2);
    const invalid = sample('valid_' + key, 0, 2);
    assert.equal(read([old]).point, old);
    assert.equal(read([old, { ...sim, deviceId: 'epic-02' }]).point, old);
    assert.equal(read([old, sample('simulated_ch3_' + sensor, 1, 2)]).point, old);
    assert.equal(read([sim, invalid]).status, 'Simulated');
    const masked = mergeTelemetryPoints([old], [sim, invalid]);
    assert.equal(read(masked).status, 'Simulated');
    assert.equal(read(masked).point, undefined);
    assert.equal(read([old, invalid]).status, 'Unavailable');
    assert.equal(read(mergeTelemetryPoints(masked, [sample(invalid.key, 0, 3)])).status, 'Unavailable');
    const cleared = mergeTelemetryPoints(masked, [sample(sim.key, 0, 3), sample(invalid.key, 1, 3)]);
    assert.equal(read(cleared).status, 'Unavailable');
    const restored = mergeTelemetryPoints(cleared, [sample(key, 0, 3)]);
    assert.equal(read(restored).point.latestValue, 0);
    assert.equal(read(mergeTelemetryPoints(restored, masked)).point.latestValue, 0);
  }
}

const flags = [
  sample('simulated_ch2_low_pressure', 1, 2),
  sample('valid_ch2_low_pressure', 0, 2),
  sample('simulated_ch1_temperature_c', 1, 2),
  sample('simulated_ch2_high_pressure', 1, 2, 'epic-02')
];
assert.deepEqual(cycleSensorSimulation(flags, 'epic-01', 'CH2'),
  { lowPressure: true, highPressure: false, temperature: false });
assert.deepEqual(cycleSensorSimulation(flags, 'epic-01', 'CH1'),
  { lowPressure: false, highPressure: false, temperature: true });
assert.deepEqual(cycleSensorSimulation(flags, 'epic-02', 'CH2'),
  { lowPressure: false, highPressure: true, temperature: false });
assert.equal(cycleSensorSimulation([...flags, sample('valid_ch2_low_pressure', 0, 3)], 'epic-01', 'CH2').lowPressure, false);

console.log('Telemetry group and sensor quality tests passed.');
}
