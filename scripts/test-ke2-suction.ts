import assert from 'node:assert/strict';
// @ts-ignore Native Node test uses the explicit TS suffix.
import { plot, sampleValue, nearestReading } from '../lib/equipment/ke2-chart.ts';
// @ts-ignore Native Node test uses the explicit TS suffix.
import { suctionKeys, suctionProfiles, suctionReadings, suctionIsCurrent, mergeSuction } from '../lib/equipment/suction.ts';
const p = suctionProfiles.find(p => p.siteId === 'site-salinas' && p.channel === 'CH2')!;
const k = suctionKeys(p.channel);
const t = 1_800_000_000_000;
const pair = (a: number, b: number, at = t, keys = k) =>
  [[keys.plate, a], [keys.roof, b], [keys.plateValid, 1], [keys.roofValid, 1], [keys.simulated, 0]].map(([key,value],i) =>
    ({key: String(key), value: Number(value), at, batch: 'one', unit: i < 2 ? 'psig' : 'bool'}));
const rows = pair(13.2, 9.6745);
const parse = (data: typeof rows) => suctionReadings(p, data);
const good = parse(rows)[0];
assert.equal(good.delta!.toFixed(2), '3.53');
assert.equal(parse(pair(0, 0))[0].delta, 0);
assert.equal(parse(pair(-4.7, -2.2))[0].delta, -2.5);
assert.equal(parse(pair(4, 7))[0].delta, -3);
for (const removed of Object.values(k)) assert.equal(parse(rows.filter(r=>r.key!==removed))[0].delta, null);
for (const value of [NaN, Infinity, -Infinity]) assert.equal(parse(pair(value,0))[0].delta, null);
for (const patch of [{unit:'psi'}, {batch:'different'}, {at:t+1}, {key:'ch2_high_pressure'}]) {
  const changed = rows.map((r,i)=>i===1 ? {...r,...patch}:r);
  assert.ok(parse(changed).every(r => r.delta===null));
}
const simulated = parse(rows.map(s => s.key===k.simulated ? {...s,value:1}:s))[0];
assert.deepEqual([simulated.roof, simulated.plate, simulated.delta, simulated.simulated], [null, 13.2, null, true]);
assert.equal(parse([...rows, rows[0]])[0].delta, null);
assert.deepEqual(parse([...rows, ...pair(1,2,t-15000)]).map(r=>r.at), [t-15000,t]);
assert.ok(suctionIsCurrent(good,t+44999,p,false));
for (const now of [t+45000,t-5001]) assert.equal(suctionIsCurrent(good,now,p,false),false);
assert.equal(suctionIsCurrent(good,t,p,true),false);
assert.deepEqual(mergeSuction([good],[good],t-1,t),[good]);
assert.deepEqual(mergeSuction([good],[simulated],t-1,t),[simulated]);
const circuits = suctionProfiles.filter(x => x.siteId === 'site-salinas' && x.deviceId === 'epic-mvp-01');
assert.deepEqual(circuits.map(x => x.channel), ['CH1', 'CH2']);
const first = circuits[0], ch1 = suctionKeys(first.channel);
const one = pair(-1.5, 0.125, t, ch1);
const both = [...one, ...rows];
assert.deepEqual(suctionReadings(first, both), [{at:t,plate:-1.5,roof:0.125,delta:-1.625,simulated:false}]);
assert.deepEqual(parse(both), [good]);
assert.deepEqual(suctionReadings(first, rows), []);
assert.deepEqual(parse(one), []);
const missing = both.filter(r => r.key !== ch1.roof && r.key !== k.plate);
assert.equal(suctionReadings(first, missing)[0].delta, null);
assert.equal(parse(missing)[0].delta, null);
assert.deepEqual(parse([...both, one[0]]), [good]);
console.log('PASS: independent Royle Oil CH1 + CH2, signed delta, quality, stale and missing points, batch integrity, chronology and replay');

const detail = { suctionTemp: -35, saturationTemp: -42.5, superheat: 7.5, valve: 0, manual: false, mode: 'Cooling' };
const graph = [0, 1, 2, 3, 5].map(i => ({
  ...good, at: t + i * p.cadenceMs,
  ke2: i === 2 ? { ...detail, suctionTemp: null, superheat: null } : detail
}));
const last = graph[4].at;
const temp = plot(graph, 'temperature', t, last, p.cadenceMs)!;
assert.equal(temp.traces[0].path.match(/M/g)?.length, 3);
assert.equal(temp.traces[0].dots.length, 2);
assert.equal(temp.traces[1].path.match(/M/g)?.length, 2);
assert.equal(temp.traces[1].dots.length, 1);
assert.equal(temp.x(graph[3].at), 600);
assert.equal(nearestReading(graph, t + 6000, 8000), t);
assert.equal(nearestReading(graph, t + 60000, 8000), null);
assert.equal(nearestReading([], t, p.cadenceMs), null);
assert.equal(nearestReading(graph, last, 0), last);
assert.equal(sampleValue(good, 'superheat'), null);
assert.equal(sampleValue(graph[2], 'superheat'), null);
assert.equal(sampleValue(graph[2], 'valve'), 0);
assert.equal(plot([good], 'opening', t, last, p.cadenceMs), null);
const valve = plot(graph, 'opening', t, last, p.cadenceMs)!;
assert.deepEqual([valve.low, valve.high, valve.y(0), valve.y(100)], [0,100,100,0]);
assert.equal(plot(graph, 'heat', t, last, p.cadenceMs)!.traces[0].dots.length, 2);
console.log('PASS: aligned KE2 traces, fault and time gaps, isolated dots, legacy readings, 0–100% valve, history cursor.');
