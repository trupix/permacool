'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {resolveControllerConnectionPath, GOLDDROP_HEALTH_DEVICE: deviceId} =
  require('../lib/equipment/controller-connection-path.ts');
const {connectionIconState} = require('../lib/equipment/connection-icon-state.ts');
const profile = require('../server/telemetry-queue/golddrop-profile.cjs');

const start = Date.parse('2026-12-21T00:00:00Z');
const stamp = s => new Date(start + s * 1000).toISOString();
const point = (key, latestValue, s, id = deviceId) =>
  ({deviceId:id,key,latestValue,latestTimestamp:stamp(s)});
const current = t => Math.floor(t/15)*15;
function view(t, opts = {}) {
  const h = current(t);
  const points = [
    point('controller_heartbeat', start + 1000*h, opts.beat ?? h),
    point('node_red_pac_read_ok',opts.read ?? 1,opts.readAt ?? h),
    point('pac_strategy_running',opts.running ?? 1,opts.strategyAt ?? h),
    point('controller_io_communication_ok',opts.io ?? 1,opts.ioAt ?? h),
    point('ch1_system_on',0,Math.floor(t/125)*125),
    point('ch1_temperature_c',-32,Math.floor(t/125)*125),
    ...(opts.extra ?? [])
  ].filter(p=>p.key!==opts.omit);
  const result = resolveControllerConnectionPath({
    deviceIds:[deviceId,'other'], points,
    referenceTimestamp:stamp(opts.fetched ?? t),feedStatus:opts.status ?? 'ready',
    goldDropCheck:{now:stamp(t),feedSource:opts.source ?? 'database'},
    vpnStatus:opts.noVpn ? undefined : {source:'openvpn-session',state:'connected',observedAt:stamp(t)}
  });
  const stage = name => result.stages.find(s=>s.id===name);
  return {result,stage,icon:name=>connectionIconState(stage(name),Date.parse(stamp(t)))};
}

test('GoldDrop • 15 s health does not require active-rate process uploads',()=>{
  assert.equal(deviceId,profile.deviceId);
  for(let t=0;t<=375;t++){
    const {result,icon}=view(t);
    assert.equal(result.state,'healthy',String(t));
    for(const s of result.stages) assert.equal(icon(s.id),'connected');
  }
  const old = view(46,{beat:0,readAt:0,extra:[
    point('controller_heartbeat',1,46,'other'),point('node_red_pac_read_ok',1,46,'other')]});
  assert.equal(view(45,{beat:0,readAt:0}).result.state,'healthy');
  assert.equal(old.stage('pacRead').state,'stale');
  assert.equal(old.stage('delivery').state,'stale');
  assert.equal(old.icon('delivery'),'checking');
  assert.equal(old.icon('io'),'connected');
  assert.equal(view(1,{omit:'controller_heartbeat'}).stage('delivery').state,'unmonitored');
  assert.equal(view(60,{fetched:0}).stage('website').state,'stale');
  assert.equal(view(60,{source:'saved-database'}).stage('website').state,'unmonitored');
  assert.equal(view(30,{source:'mock-fallback'}).icon('pacRead'),'checking');
});
test('GoldDrop • stopped, failed, unavailable, stale and disconnected are separate',()=>{
  const failed=view(125,{read:0});
  assert.equal(failed.icon('pacRead'),'disconnected');
  assert.equal(failed.icon('delivery'),'connected');
  assert.equal(failed.stage('strategy').status,'Running');
  for (const running of [0,1]) {
    const old=view(125,{read:0,running,strategyAt:105});
    assert.equal(old.stage('strategy').status,'Unverified');
    assert.equal(old.stage('strategy').observedAt,stamp(105));
    assert.equal(old.icon('strategy'),'checking');
    assert.equal(old.stage('pacRead').state,'fault');
    assert.equal(old.stage('io').state,'healthy');
  }
  assert.equal(view(125,{read:0,strategyAt:121}).stage('strategy').status,'Running');
  assert.equal(view(125,{running:0}).stage('strategy').status,'Stopped');
  assert.equal(view(125,{running:0}).icon('pacRead'),'connected');
  assert.equal(view(125,{read:2}).icon('pacRead'),'checking');
  assert.equal(view(125,{io:0}).icon('io'),'disconnected');
  assert.equal(view(125,{ioAt:60}).icon('io'),'checking');
  assert.equal(view(125,{readAt:131}).icon('pacRead'),'checking');
  assert.equal(view(125,{noVpn:true}).icon('vpn'),'checking');
  assert.equal(view(125,{status:'error'}).icon('website'),'disconnected');
});
