// Run with node --experimental-strip-types --test scripts/test-cycle-weather.ts
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const { deriveCycleWeather } = createRequire(import.meta.url)('../lib/cycle-weather.ts') as typeof import('../lib/cycle-weather');

function near(actual: number | null, expected: number) {
  assert.ok(actual !== null && Math.abs(actual - expected) < 0.001, `Expected ${expected}, got ${actual}`);
}

test('NWS wet-bulb and dewpoint reference values over water, including below freezing', () => {
  // Dry bulb °F, RH %, wet bulb °F, dewpoint °F at 1013.25 hPa.
  for (const [temperatureF, humidityPercent, wetBulb, dewpoint] of [
    [86, 50, 71.82315, 65.22450],
    [77, 60, 67.19470, 62.06964],
    [32, 50, 26.86606, 15.45565],
    [14, 80, 12.82918, 8.97116],
  ]) {
    const result = deriveCycleWeather({ temperatureF, humidityPercent, dewpointF: null });
    near(result.wetBulbF, wetBulb);
    near(result.dewpointF, dewpoint);
    assert.equal(result.humidityDerived, false);
    assert.equal(result.dewpointDerived, true);
    assert.equal(result.wetBulbPressureHpa, 1013.25);
    assert.equal(result.pressureSource, 'standard');
  }
});

test('derive humidity for a METAR with only dry bulb and dewpoint', () => {
  const result = deriveCycleWeather({ temperatureF: 86, dewpointF: 68, humidityPercent: null });
  near(result.humidityPercent, 55.04430);
  near(result.wetBulbF, 73.46738);
  assert.equal(result.dewpointF, 68);
  assert.equal(result.dewpointDerived, false);
  assert.equal(result.humidityDerived, true);
});

test('preserve both observations and use reported relative humidity for wet bulb', () => {
  const result = deriveCycleWeather({ temperatureF: 86, humidityPercent: 50, dewpointF: 65 });
  assert.equal(result.humidityPercent, 50);
  assert.equal(result.dewpointF, 65);
  assert.equal(result.dewpointDerived, false);
  assert.equal(result.humidityDerived, false);
  near(result.wetBulbF, 71.82315);
});

test('station elevation and altimeter correct pressure, with explicit fallbacks', () => {
  const air = { temperatureF: 86, humidityPercent: 50 };
  const high = deriveCycleWeather({ ...air, elevationM: 1500, altimeterHpa: 1022 });
  assert.equal(high.pressureSource, 'altimeter');
  near(high.wetBulbPressureHpa, 852.77361);
  near(high.wetBulbF, 71.11644);
  for (const altimeterHpa of [null, NaN, -1, 101325]) {
    const estimated = deriveCycleWeather({ ...air, elevationM: 1500, altimeterHpa });
    assert.equal(estimated.pressureSource, 'elevation');
    near(estimated.wetBulbPressureHpa, 845.47247);
  }
  for (const elevationM of [null, NaN, -9999, Infinity]) {
    const fallback = deriveCycleWeather({ ...air, elevationM, altimeterHpa: 1022 });
    assert.equal(fallback.pressureSource, 'standard');
    assert.equal(fallback.wetBulbPressureHpa, 1013.25);
  }
  near(deriveCycleWeather({ ...air, elevationM: 0, altimeterHpa: 1022 }).wetBulbPressureHpa, 1022);
  near(deriveCycleWeather({ ...air, elevationM: -100 }).wetBulbPressureHpa, 1025.32778);
});

test('dry and saturated air, including independently rounded dewpoint', () => {
  const dry = deriveCycleWeather({ temperatureF: 95, humidityPercent: 0 });
  assert.equal(dry.dewpointF, null);
  assert.equal(dry.dewpointDerived, false);
  near(dry.wetBulbF, 55.36259);
  const saturated = deriveCycleWeather({ temperatureF: -7.1, humidityPercent: 100 });
  assert.equal(saturated.wetBulbF, -7.1);
  assert.equal(saturated.dewpointF, -7.1);
  for (const dewpointF of [0, 0.18]) {
    const rounded = deriveCycleWeather({ temperatureF: 0, dewpointF });
    assert.equal(rounded.humidityPercent, 100);
    assert.equal(rounded.dewpointF, 0);
    assert.equal(rounded.wetBulbF, 0);
  }
});

test('ignore invalid measurements without manufacturing zeroes', () => {
  const empty = {
    humidityPercent: null, dewpointF: null, wetBulbF: null,
    humidityDerived: false, dewpointDerived: false,
    wetBulbPressureHpa: null, pressureSource: null,
  };
  for (const temperatureF of [NaN, Infinity, -999, 999]) {
    assert.deepEqual(deriveCycleWeather({ temperatureF, humidityPercent: 50 }), empty);
  }
  for (const humidityPercent of [undefined, null, NaN, -1, 101, Infinity]) {
    assert.deepEqual(deriveCycleWeather({ temperatureF: 86, humidityPercent }), empty);
    near(deriveCycleWeather({ temperatureF: 86, humidityPercent, dewpointF: 68 }).humidityPercent, 55.0443);
  }
  for (const dewpointF of [undefined, null, NaN, -999, 88, Infinity]) {
    assert.deepEqual(deriveCycleWeather({ temperatureF: 86, dewpointF }), empty);
    near(deriveCycleWeather({ temperatureF: 86, dewpointF, humidityPercent: 50 }).dewpointF, 65.2245);
  }
});

test('wet bulb stays between dewpoint and dry bulb and rises with RH', () => {
  for (const temperatureF of [-40, 0, 32, 68, 100, 120]) {
    for (const elevationM of [-100, 0, 2000, 4000]) {
      let previous = -Infinity;
      for (let humidityPercent = 0; humidityPercent <= 100; humidityPercent++) {
        const { wetBulbF, dewpointF } = deriveCycleWeather({ temperatureF, elevationM, humidityPercent });
        assert.ok(wetBulbF !== null && wetBulbF > previous && wetBulbF <= temperatureF);
        if (dewpointF !== null) {
          assert.ok(dewpointF <= wetBulbF);
          near(deriveCycleWeather({ temperatureF, dewpointF }).humidityPercent, humidityPercent);
        }
        previous = wetBulbF;
      }
    }
  }
});
