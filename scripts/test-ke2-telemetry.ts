import assert from 'node:assert/strict';
// @ts-ignore Node's native TypeScript runner requires the explicit extension.
import { ke2HistoryColumns, readKe2Telemetry, KE2_DEVICE_ID, KE2_METRICS, type Ke2Point } from '../lib/equipment/ke2-telemetry.ts';
const now = Date.now();
const point = (key: string, value: number, timestamp = now): Ke2Point => ({ deviceId: KE2_DEVICE_ID, key: `ke2_${key}`, latestValue: value, latestTimestamp: new Date(timestamp).toISOString() });
const base = [point('observed_at_ms', now), ...['communication_connected', 'data_valid', 'fahrenheit_verified', 'status_valid', 'alarms_valid', 'controller_on'].map(k => point(k, 1)), point('external_system_off_channel3', 0), point('alarm_mask', 0), ...KE2_METRICS.flatMap((m, i) => [point(m.key, [-5.3, -4.9, -60, -65.3, 7.8][i]), point(`${m.key}_valid`, 1)])];
const changed = (...updates: Ke2Point[]) => [...base.filter(p => !updates.some(u => u.key === p.key)), ...updates];
assert.equal(readKe2Telemetry([], now).communication, 'Waiting for KE2 data');
const good = readKe2Telemetry(base, now);
assert.equal(good.controller, 'Controller ON');
assert.equal(good.communication, 'Communication connected');
assert.deepEqual(good.metrics.map(m => m.value), [-5.3, -4.9, -60, -65.3, 7.8]);
assert.equal(good.alarmsKnown, true);
assert.equal(good.alarms.length, 0);
const resting = base.map(p => ({...p, quality: 'good', freshnessMode: 'off'}));
assert.equal(readKe2Telemetry(resting, now+125000).resting, true);
assert.equal(readKe2Telemetry(resting, now+214999).connected, true);
assert.equal(readKe2Telemetry(resting, now+215000).resting, false);
assert.equal(readKe2Telemetry(resting, now+215000).connected, false);
assert.equal(readKe2Telemetry(resting, now+125000, true).resting, false);
assert.equal(readKe2Telemetry(base, now+125000).resting, false);
const off = readKe2Telemetry(changed(point('controller_on', 0), point('external_system_off_channel3', 1)), now);
assert.equal(off.controller, 'Controller Off'); assert.equal(off.connected, true); assert.equal(off.externalOff, true);
for (const p of [readKe2Telemetry(base, now + 45001), readKe2Telemetry(base, now, true), readKe2Telemetry(base, now - 5001)]) {
  assert.equal(p.metrics.every(m => m.value === null), true); assert.equal(p.controller, 'Controller — Unknown'); assert.equal(p.alarmsKnown, false);
}
const sensor = readKe2Telemetry(changed(point('superheat_valid', 0), point('alarm_mask', 1)), now);
assert.equal(sensor.metrics[0].value, null); assert.deepEqual(sensor.alarms, ['Pressure sensor fault']);
assert.equal(readKe2Telemetry(changed(point('superheat', 99, now - 15000)), now).metrics[0].value, null);
assert.equal(readKe2Telemetry(changed(point('superheat_valid', 1, now - 15000)), now).metrics[0].value, null);
assert.equal(readKe2Telemetry(changed(point('data_valid', 0)), now).metrics.every(m => m.value === null), true);
assert.equal(readKe2Telemetry(changed(point('alarm_mask', 4096)), now).alarms[0], 'Unrecognized alarm (0x1000)');
assert.equal(readKe2Telemetry(changed(point('alarm_mask', 4095)), now).alarms.length, 12);
assert.equal(readKe2Telemetry(changed(point('valve_manual', 1)), now).manualValve, true);
assert.equal(readKe2Telemetry(changed(point('superheat', NaN)), now).metrics[0].value, null);
assert.equal(readKe2Telemetry(base.map(p => ({ ...p, deviceId: 'other-device' })), now).connected, false);
assert.equal(readKe2Telemetry(changed(point('status_valid', 0)), now).controller, 'Controller — Unknown');
assert.equal(readKe2Telemetry(changed(point('controller_on', 2)), now).controller, 'Controller — Unknown');
console.log('KE2 tests passed: live/off, units, faults, stale/future/failed fetch, retained batches, alarms, manual valve, device scope.');

// Circuit data must never fall back to the other controller or GoldDrop's stored readings.
const liveDevice = 'epic-mvp-01';
const channel = (ch: string, deviceId = liveDevice) => ({ deviceId, channel: ch });
const chOne = channel('CH1'), chTwo = channel('CH2');
function frame(ch: string, pressure: number, status: number, valve: number, at = now): Ke2Point[] {
  const prefix = ch.toLowerCase() + '_ke2_';
  function field(key: string, v: number, unit = 'bool'): Ke2Point {
    return { key, deviceId: liveDevice, unit, latestTimestamp: new Date(at).toISOString(), latestValue: v };
  }
  const f = (key: string, v: number, unit?: string) => field(prefix + key, v, unit);
  return [
    f('observed_at_ms', at, 'ms'), f('read_sequence', 480, 'count'), f('communication_connected', 1),
    f('data_valid', 1), f('fahrenheit_verified', 1), f('system_status_code', status, 'code'), f('alarm_mask', 0, 'bitmask'),
    f('valve_manual', valve === 0 ? 0 : 1), f('valve_position', valve, '%'), f('valve_position_valid', 1),
    f('superheat', 0, 'delta_degF'), f('superheat_valid', 1), f('suction_temperature', -35.7, 'degF'),
    f('suction_temperature_valid', 1), f('saturation_temperature', -30.6, 'degF'),
    f('saturation_temperature_valid', 1), f('suction_psig', pressure, 'psig'), field('valid_' + prefix + 'suction_psig', 1)
  ];
}
const mix = [...base, ...frame('CH1', -1.2, 32, 0), ...frame('CH2', 12.6, 1, 42.3, now-7000)];
for (const id of ['CH1','CH2']) {
  const columns = ke2HistoryColumns(id);
  assert.equal(new Set(columns.map(c => c.key)).size, 18);
  for (const column of columns) {
    const tag = mix.find(p => p.key === column.key);
    assert.equal(tag?.unit, column.unit, column.key);
    assert.ok(column.key.includes(id.toLowerCase() + '_ke2_'));
  }
}

const roy = (key = '', update: Partial<Ke2Point> = {}) =>
  readKe2Telemetry(mix.map(p => p.key === 'ch1_ke2_' + key ? {...p,...update} : p), now, false, chOne);
const c2 = readKe2Telemetry(mix, now, false, chTwo);
assert.deepEqual(readKe2Telemetry(mix, now), good);
assert.equal(roy().controller, 'Controller Off');
assert.equal(roy().connected, true);
assert.deepEqual(roy().metrics.map(m => m.value), [0, -1.2, -35.7, -30.6, 0]);
assert.equal(c2.controller, 'Controller ON');
assert.equal(c2.mode, 'Cooling');
assert.equal(c2.manualValve, true);
assert.equal(c2.observedAt, now - 7000);
assert.deepEqual(c2.metrics.map(m => m.value), [0, 12.6, -35.7, -30.6, 42.3]);
assert.equal(roy('system_status_code',{latestValue: 3}).controller, 'Controller — Unknown');
assert.equal(roy('superheat',{unit:'degF'}).metrics[0].value, null);
assert.equal(roy('suction_temperature',{unit:'degC'}).metrics[2].value, null);
assert.equal(roy('suction_psig',{latestTimestamp:new Date(now-15000).toISOString()}).metrics[1].value, null);
assert.equal(readKe2Telemetry(mix.filter(p => p.key !== 'valid_ch1_ke2_suction_psig'), now, false, chOne).metrics[1].value, null);
assert.equal(roy('valve_manual',{quality:'bad'}).metrics[4].value, null);
assert.equal(roy('valve_position',{latestValue:101}).metrics[4].value, null);
assert.deepEqual(roy('alarm_mask',{latestValue:5}).metrics.map(m => m.value), [null,null,null,null,0]);
assert.deepEqual(roy('alarm_mask',{latestValue:5}).alarms, ['Pressure sensor fault','Suction sensor fault']);
assert.deepEqual(roy('alarm_mask',{latestValue:1}).metrics.map(m => m.value), [null,null,-35.7,null,0]);
assert.deepEqual(roy('alarm_mask',{latestValue:4}).metrics.map(m => m.value), [null,-1.2,null,-30.6,0]);
assert.equal(roy('alarm_mask',{latestValue:-1}).alarmsKnown,false);
assert.equal(roy('alarm_mask',{latestValue:-1}).metrics[0].value,null);
assert.equal(roy('alarm_mask',{latestValue:0x8000}).alarms[0], 'Unrecognized alarm (0x8000)');
assert.equal(readKe2Telemetry(mix, now + 37999, false, chTwo).connected, true);
assert.equal(readKe2Telemetry(mix, now + 38000, false, chTwo).connected, false);
assert.equal(readKe2Telemetry(mix, now + 38000, false, chOne).connected, true);
for (const result of [readKe2Telemetry(mix, now, true, chOne), readKe2Telemetry(mix, now - 5001, false, chOne),
  readKe2Telemetry(mix, now, false, channel('CH1','other')), readKe2Telemetry(mix, now, false, channel('CH3')),
  readKe2Telemetry(mix, now+45000, false, chOne), roy('read_sequence',{latestValue:0}),
  roy('fahrenheit_verified',{latestValue:0}), roy('data_valid',{latestValue:0}), roy('communication_connected',{latestValue:0})]) {
  assert(result.metrics.every(m => m.value === null));
  assert.equal(result.controller, 'Controller — Unknown');
  assert.equal(result.alarmsKnown, false);
}
console.log('Dual KE2: CH1/CH2 isolated, same capture, flags, fault masks, freshness, valve, unknown states and legacy GoldDrop passed.');
