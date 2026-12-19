// @ts-nocheck
{
const assert = require('node:assert/strict');
const path = require('node:path');
const { resolveControllerConnectionPath } = require(
  path.join(__dirname, '..', 'lib', 'equipment', 'controller-connection-path.ts')
);

const DEVICE = 'epic-cannon-falls-01';
const NOW = '2026-08-28T19:00:30.000Z';
const point = (key, value, latestTimestamp = '2026-08-28T19:00:20.000Z', deviceId = DEVICE) => ({
  deviceId, key, latestValue: value, latestTimestamp
});

const healthy = resolveControllerConnectionPath({
  vpnStatus: { source: 'openvpn-session', state: 'connected', observedAt: NOW },
  points: [
    point('controller_heartbeat', 88),
    point('node_red_pac_read_ok', 1),
    point('pac_strategy_running', 1),
    point('pac_io_communication_ok', 1),
    point('io_channel_fault_count', 0)
  ],
  deviceIds: [DEVICE],
  referenceTimestamp: NOW,
  feedStatus: 'ready'
});
assert.equal(healthy.state, 'healthy');
assert.equal(healthy.stages.find((stage) => stage.id === 'io').status, 'Communicating');
assert.match(healthy.stages.find((stage) => stage.id === 'vpn').detail, /OpenVPN confirms/i);

const splitBrain = resolveControllerConnectionPath({
  points: [
    point('node_red_pac_read_ok', 1),
    point('pac_strategy_running', 1),
    point('pac_io_communication_ok', 0),
    point('io_channel_fault_count', 4)
  ],
  deviceIds: [DEVICE],
  referenceTimestamp: NOW,
  feedStatus: 'ready'
});
assert.equal(splitBrain.state, 'fault');
assert.equal(splitBrain.stages.find((stage) => stage.id === 'strategy').status, 'Running');
assert.equal(splitBrain.stages.find((stage) => stage.id === 'io').state, 'fault');
assert.equal(splitBrain.stages.find((stage) => stage.id === 'website').state, 'healthy');

const separateIoReadyFault = resolveControllerConnectionPath({
  points: [
    point('node_red_pac_read_ok', 1),
    point('pac_strategy_running', 1),
    point('controller_io_communication_enabled', 1),
    point('controller_io_ready', 0),
    point('io_channel_fault_count', 0)
  ],
  deviceIds: [DEVICE],
  referenceTimestamp: NOW,
  feedStatus: 'ready'
});
assert.equal(separateIoReadyFault.stages.find((stage) => stage.id === 'io').state, 'fault');

const stale = resolveControllerConnectionPath({
  points: [
    point('node_red_pac_read_ok', 1, '2026-08-28T18:50:00.000Z'),
    point('pac_strategy_running', 1, '2026-08-28T18:50:00.000Z'),
    point('pac_io_communication_ok', 1, '2026-08-28T18:50:00.000Z'),
    point('io_channel_fault_count', 0, '2026-08-28T18:50:00.000Z')
  ],
  deviceIds: [DEVICE],
  referenceTimestamp: NOW,
  feedStatus: 'ready'
});
assert.equal(stale.state, 'stale');

const scoped = resolveControllerConnectionPath({
  points: [
    point('node_red_pac_read_ok', 1),
    point('pac_strategy_running', 1),
    point('pac_io_communication_ok', 1),
    point('io_channel_fault_count', 0),
    point('pac_io_communication_ok', 0, '2026-08-28T19:00:25.000Z', 'other-org-device')
  ],
  deviceIds: [DEVICE],
  referenceTimestamp: NOW,
  feedStatus: 'ready'
});
assert.equal(scoped.stages.find((stage) => stage.id === 'io').state, 'healthy');
assert.equal(scoped.stages.find((stage) => stage.id === 'vpn').state, 'unmonitored');

const pending = resolveControllerConnectionPath({
  points: [], deviceIds: [DEVICE], referenceTimestamp: NOW, feedStatus: 'ready'
});
assert.equal(pending.state, 'incomplete');
assert.ok(pending.stages.slice(0, 5).every((stage) => stage.state === 'unmonitored'));

const ioOnly = (points) => resolveControllerConnectionPath({points,deviceIds:[DEVICE],referenceTimestamp:NOW,feedStatus:'ready'}).stages.find(s=>s.id==='io');
assert.equal(ioOnly([point('pac_io_communication_ok',1)]).state,'healthy');
assert.match(ioOnly([point('pac_io_communication_ok',1)]).detail,/not verified/);
assert.doesNotMatch(ioOnly([point('pac_io_communication_ok',1)]).detail,/no channel faults|zero reported/);
assert.equal(ioOnly([point('pac_io_communication_ok',-1)]).state,'checking');
assert.notEqual(ioOnly([point('io_channel_fault_count',0)]).state,'healthy');
assert.equal(ioOnly([point('pac_io_communication_ok',1,'2026-08-28T19:00:00.000Z')]).state,'healthy');
assert.equal(ioOnly([point('pac_io_communication_ok',1,'2026-08-28T18:59:00.000Z')]).state,'stale');
// Royle Oil: two uploads of the same field check must not look like two board scans.
const checkedAt = '2026-08-28T18:35:00.000Z';
const later = '2026-08-28T19:00:45.000Z';
const royleIo = (points, now = NOW) => resolveControllerConnectionPath({
  points, deviceIds:[DEVICE, 'other-controller'], referenceTimestamp:now, feedStatus:'ready', showIoTimes:true
}).stages.find(s=>s.id==='io');
const reported = (at, value = 1) => point('pac_io_communication_ok', value, at);
const check = (value, report, device = DEVICE) => point('pac_io_last_checked_unix_s', value, report, device);
const seconds = Date.parse(checkedAt)/1000;
for (const at of [NOW, later]) {
  assert.deepEqual(royleIo([reported(at),check(seconds,at)],at).ioTimes, {checkedAt,reportedAt:at});
}
assert.equal(royleIo([reported(later),check(Date.parse(NOW)/1000,later)],later).ioTimes.checkedAt,NOW);
assert.deepEqual(royleIo([reported(later,-1),check(seconds,NOW)],later).ioTimes,{checkedAt,reportedAt:later});
assert.deepEqual(royleIo([point('controller_heartbeat',1,later)],later).ioTimes,{checkedAt:null,reportedAt:null});
assert.equal(royleIo([reported(NOW),check(seconds,NOW,'other-controller')]).ioTimes.checkedAt,null);
for (const invalid of [0, null, false, seconds*1000, Date.parse(later)/1000]) {
  assert.equal(royleIo([reported(NOW),check(invalid,NOW)]).ioTimes.checkedAt,null);
}
assert.equal(ioOnly([reported(NOW),check(seconds,NOW)]).ioTimes,undefined);
const mixedDelivery = resolveControllerConnectionPath({points:[point('controller_heartbeat',1,'2026-08-28T18:00:00.000Z'),point('pac_strategy_running',1)],deviceIds:[DEVICE],referenceTimestamp:NOW,feedStatus:'ready'});
assert.equal(mixedDelivery.stages.find(s=>s.id==='delivery').state,'healthy');
assert.doesNotMatch(mixedDelivery.stages.find(s=>s.id==='delivery').detail,/heartbeat is current/);
assert.equal(mixedDelivery.stages.find(s=>s.id==='pacRead').state,'unmonitored');
const goldId='epic-golddrop-golddrop-epic-01-4oic';
const directIo=resolveControllerConnectionPath({points:[point('controller_io_communication_ok',1,NOW,goldId)],deviceIds:[goldId],referenceTimestamp:NOW,feedStatus:'ready'});
assert.match(directIo.stages.find(s=>s.id==='io').detail,/OptoMMP/);
assert.equal(directIo.stages.find(s=>s.id==='vpn').state,'unmonitored');
const vpnView = (vpnStatus) => resolveControllerConnectionPath({
  points: [], deviceIds: [goldId], referenceTimestamp: NOW, feedStatus: 'ready',
  vpnChecking: !vpnStatus, vpnStatus
}).stages.find(s => s.id === 'vpn');
assert.equal(vpnView(undefined).status, 'Checking VPN…');
assert.equal(vpnView(undefined).observedAt, null);
assert.equal(vpnView({source:'openvpn-session', state:'unknown', observedAt:null}).status, 'VPN session unverified');
assert.equal(vpnView({source:'openvpn-session', state:'disconnected', observedAt:NOW}).state, 'fault');
const independentVpn=resolveControllerConnectionPath({points:[],deviceIds:[goldId],referenceTimestamp:'2026-08-28T18:59:00.000Z',vpnReferenceTimestamp:NOW,feedStatus:'ready',vpnStatus:{source:'openvpn-session',state:'connected',observedAt:NOW}});
assert.equal(independentVpn.stages.find(s=>s.id==='vpn').state,'healthy');
const expiredVpn=resolveControllerConnectionPath({points:[],deviceIds:[goldId],referenceTimestamp:NOW,vpnReferenceTimestamp:NOW,feedStatus:'ready',vpnStatus:{source:'openvpn-session',state:'connected',observedAt:'2026-08-28T18:50:00.000Z'}});
assert.equal(expiredVpn.stages.find(s=>s.id==='vpn').state,'unmonitored');
// Baldwin Park: two registrations remain separate; page-load time is not evidence of a controller check.
const old = '2026-08-27T10:00:00Z';
const baldwin = (points, feedSource = 'database', fetchedAt = NOW, vpnStatus) => Object.fromEntries(
  resolveControllerConnectionPath({ points, deviceIds: ['record-a', 'record-b'], referenceTimestamp: fetchedAt,
    feedStatus: 'ready', vpnStatus, singleControllerCheck: { now: NOW, feedSource } }).stages.map(s => [s.id, s]));
const historical = [point('pac_strategy_running', 1, old, 'record-a'), point('ch1_temperature_f', -35, old, 'record-a')];
const last = baldwin([...historical, point('pac_io_communication_ok', 1, NOW, 'another-site')]);
assert.deepEqual(Object.values(last).map(s => s.status), ['Not monitored', 'Stale', 'Not monitored', 'Not monitored', 'Stale', 'Connected']);
assert.equal(last.delivery.observedAt, old);
const noReadings = baldwin([]);
assert.ok(Object.values(noReadings).slice(0,5).every(s => s.status === 'Not monitored'));
assert.equal(baldwin([point('io_channel_fault_count', 0, NOW, 'record-a')]).io.status, 'Not monitored');
const recovered = baldwin([...historical, point('node_red_pac_read_ok', 1, NOW, 'record-b')]);
assert.equal(recovered.pacRead.status, 'Reading');
assert.equal(recovered.delivery.status, 'Current');
assert.equal(recovered.strategy.status, 'Not monitored');
const conflict = baldwin([point('pac_strategy_running', 1, NOW, 'record-a'), point('node_red_pac_read_ok', 1, NOW, 'record-b')]);
assert.ok([conflict.strategy, conflict.io, conflict.pacRead, conflict.delivery].every(s => s.status === 'Not monitored' && /not combined/.test(s.detail)));
const cached = baldwin(historical, 'saved-database', old);
assert.equal(cached.website.status, 'Not monitored');
assert.equal(cached.strategy.status, 'Stale');
assert.equal(baldwin(historical, 'database', old).website.status, 'Stale');
assert.equal(baldwin([point('pac_strategy_running', 1, NOW, 'record-b')], 'mock-fallback').strategy.status, 'Not monitored');
assert.equal(baldwin([], 'database', NOW, {source:'openvpn-session', state:'connected', observedAt:NOW}).vpn.status, 'Connected');
assert.equal(baldwin([], 'database', NOW, {source:'openvpn-session', state:'connected', observedAt:old}).vpn.status, 'Not monitored');
console.log('Controller connection-path tests passed for healthy, split-brain, stale, missing, and site-scoped states.');
}
