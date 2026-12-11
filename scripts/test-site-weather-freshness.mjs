import assert from 'node:assert/strict';
import test from 'node:test';
import { distanceKm, nearbyMetars, rankObservedTemperatures } from '../server/nearby-metar.ts';

const now = Date.parse('2026-12-11T07:10:00Z');
const stations = [
  {stationId:'KHHR', distanceKm:16}, {stationId:'KLAX', distanceKm:23},
  {stationId:'KXYZ', distanceKm:60}, {stationId:'KZZZ', distanceKm:null},
  {stationId:'WTHC1', distanceKm:14}
].map(s => ({...s, stationName:s.stationId, observationUrl:''}));
const measured = {icaoId:'KHHR', metarType:'METAR', obsTime:(now-17*60000)/1000,
  reportTime:new Date(now).toISOString(), receiptTime:new Date(now).toISOString(), temp:14.4};

test('request only eligible nearby stations; use actual measurement time, not delivery time', async () => {
  let requests = 0;
  const reports = await nearbyMetars(stations, 'test', async url => {
    requests++;
    assert.equal(new URL(url).searchParams.get('ids'), 'KHHR,KLAX');
    return Response.json([measured, {...measured, temp:null}, {...measured, temp:-999},
      {...measured, obsTime:now/1000+1}, {...measured, obsTime:null}, {...measured, metarType:'TAF'},
      {...measured, icaoId:'KXYZ'}, {...measured, obsTime:now/1000-3*3600}]);
  }, now);
  assert.equal(requests,1); assert.equal(reports.length,1);
  assert.equal(reports[0].observedTemperatureF,57.92);
  assert.equal(reports[0].observedAtMs,now-17*60000);
  assert.ok(distanceKm(34.02,-118.2,[-118.3329,33.9235]) < 17);
  assert.equal(distanceKm(34,-118,null),null);
});

test('use freshest measured temperature regardless of feed; ignore invalid dates and prefer nearer station on ties', () => {
  const item = (minutes, index, temp=60) => ({ station:stations[index], observedAtMs:now-minutes*60000, observedTemperatureF:temp });
  const nws = item(73,4), metar = item(17,0), latestNws = item(5,4), tie = item(17,1);
  assert.deepEqual(rankObservedTemperatures([item(-2,0),nws,item(NaN,1),tie,metar,item(1,0,null)],now)[0],metar);
  assert.deepEqual(rankObservedTemperatures([metar,latestNws],now)[0],latestNws);
  assert.equal(rankObservedTemperatures([nws],now)[0].observedAtMs,nws.observedAtMs);
});

test('empty station list makes no remote request; NOAA no-content or unavailable adds no reports', async () => {
  assert.deepEqual(await nearbyMetars([], 'test', () => assert.fail('unexpected request'), now), []);
  for (const status of [204, 429, 503]) assert.deepEqual(await nearbyMetars(stations,'test', async () => new Response(null,{status}),now),[]);
});
