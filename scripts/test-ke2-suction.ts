import assert from 'node:assert/strict';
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
