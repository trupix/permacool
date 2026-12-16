import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { distanceKm, nearbyMetars, rankObservedTemperatures } from '../server/nearby-metar.ts';

// Resolve the same aliases used by Next when loading the service in plain Node.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'next/server') return next('next/server.js', context);
    if (specifier.startsWith('@/')) return next(new URL('../' + specifier.slice(2) + '.ts', import.meta.url).href, context);
    if (specifier === './nearby-metar') return next('./nearby-metar.ts', context);
    return next(specifier, context);
  }
});
const { fetchBestObservation, nwsCycleConditions, resolveWeatherLocation } =
  await import('../server/site-weather-service.ts').finally(() => hooks.deregister());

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

test('the freshest METAR keeps its own conditions even when NWS has more data', async t => {
  t.mock.method(Date, 'now', () => now);
  const local = [
    {...stations[0], observationUrl:'nws/KHHR', elevationM:20},
    {...stations[1], observationUrl:'nws/KLAX', elevationM:35}
  ];
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.startsWith('https://aviationweather.gov/')) return Response.json([
      {...measured, dewp:10, altim:1015.4, elev:22},
      {...measured, obsTime:measured.obsTime - 60, dewp:9, altim:1025}
    ]);
    return Response.json({properties:{
      timestamp:new Date(now - (url === 'nws/KLAX' ? 20 : 35)*60000).toISOString(),
      temperature:{unitCode:'wmoUnit:degC',value:18},
      relativeHumidity:{unitCode:'wmoUnit:percent',value:81},
      dewpoint:{unitCode:'wmoUnit:degC',value:14}
    }});
  });
  const result = await fetchBestObservation(local, {});
  assert.equal(result.source, 'noaa_metar');
  assert.equal(result.station.stationId, 'KHHR');
  assert.equal(result.observedAtMs, measured.obsTime * 1000);
  assert.deepEqual(result.cycleConditions, {humidityPercent:null, dewpointF:50, elevationM:22, altimeterHpa:1015.4});
  assert.equal(result.conditions.station.stationId, 'KLAX');
  assert.equal(result.observed.relativeHumidity.value, 81);
});

test('missing METAR readings stay null and only matching station metadata can supply elevation', async () => {
  const reports = await nearbyMetars([{...stations[0],elevationM:0}, {...stations[1],elevationM:42}], 'test',
    async () => Response.json([
      {...measured, dewp:null, elev:-9999, altim:29.92, slp:1013},
      {...measured, icaoId:'KLAX', dewp:-999, altim:'1012'},
      {...measured, icaoId:'KLAX', dewp:0, altim:1012, elev:-5}
    ]), now);
  assert.deepEqual(reports.map(r => r.cycleConditions), [
    {humidityPercent:null, dewpointF:null, elevationM:0, altimeterHpa:null},
    {humidityPercent:null, dewpointF:null, elevationM:42, altimeterHpa:null},
    {humidityPercent:null, dewpointF:32, elevationM:-5, altimeterHpa:1012}
  ]);
});

test('NWS uses the selected report and station elevation, without importing a METAR pressure', async t => {
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async url => {
    if (url instanceof URL) return Response.json({result:{addressMatches:[{coordinates:{x:-118.2,y:34.02}}]}});
    if (url.includes('/points/')) return Response.json({properties:{
      forecastHourly:'hourly',forecastGridData:'grid',observationStations:'stations'
    }});
    if (url === 'stations') return Response.json({features:[{
      geometry:{coordinates:[-118.33,33.92]},
      properties:{stationIdentifier:'KHHR',elevation:{unitCode:'wmoUnit:m',value:20}}
    }]});
    if (url.startsWith('https://aviationweather.gov/')) return Response.json([{...measured,dewp:12,altim:1005,elev:22}]);
    return Response.json({properties:{
      station:'https://api.weather.gov/stations/KHHR', timestamp:new Date(now - 5*60000).toISOString(),
      temperature:{unitCode:'wmoUnit:degF',value:65},
      relativeHumidity:{unitCode:'wmoUnit:percent',value:70},
      dewpoint:{unitCode:'wmoUnit:degC',value:13},
      barometricPressure:{unitCode:'wmoUnit:Pa',value:101200},
      seaLevelPressure:{unitCode:'wmoUnit:Pa',value:101300}
    }});
  });
  const location = await resolveWeatherLocation({id:'site-salinas'});
  const result = await fetchBestObservation(location.stations, {});
  assert.equal(result.source, 'nws_observation');
  assert.equal(result.observedTemperatureF, 65);
  assert.equal(result.usable, true);
  assert.deepEqual(result.cycleConditions, {humidityPercent:70, dewpointF:55.4, elevationM:20, altimeterHpa:null});
});

test('NWS rejects invalid readings, preserves zero, and never borrows another station’s elevation', () => {
  const station = {...stations[0],elevationM:75};
  assert.deepEqual(nwsCycleConditions({
    stationId:'KLAX', relativeHumidity:{unitCode:'wmoUnit:percent',value:105},
    dewpoint:{unitCode:'wmoUnit:degF',value:-999}
  }, station), {humidityPercent:null,dewpointF:null,elevationM:null,altimeterHpa:null});
  assert.deepEqual(nwsCycleConditions({
    relativeHumidity:{unitCode:'wmoUnit:percent',value:0}, elevation:{unitCode:'wmoUnit:ft',value:100}
  }, station), {humidityPercent:0,dewpointF:null,elevationM:30.48,altimeterHpa:null});
});

test('cycle storage prefers a recent complete report and falls back to dry bulb when moisture is stale', async t => {
  t.mock.method(Date, 'now', () => now);
  let minutes = 19;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.startsWith('https://aviationweather.gov/')) return Response.json([measured]);
    return Response.json({properties:{
      timestamp:new Date(now - minutes*60000).toISOString(),
      temperature:{unitCode:'wmoUnit:degF',value:66},
      relativeHumidity:{unitCode:'wmoUnit:percent',value:50}
    }});
  });
  const local = [{...stations[0], observationUrl:'nws/KHHR'}];
  assert.equal((await fetchBestObservation(local, {})).source, 'noaa_metar');
  assert.equal((await fetchBestObservation(local, {}, true)).observedTemperatureF,66);
  minutes = 91;
  const dry = await fetchBestObservation(local, {}, true);
  assert.equal(dry.source, 'noaa_metar');
  assert.equal(dry.cycleConditions.humidityPercent,null);
});
