type CycleWeatherInput = {
  temperatureF: number;
  humidityPercent?: number | null;
  dewpointF?: number | null;
  elevationM?: number | null;
  altimeterHpa?: number | null;
};

type CycleWeather = {
  humidityPercent: number | null;
  dewpointF: number | null;
  wetBulbF: number | null;
  humidityDerived: boolean;
  dewpointDerived: boolean;
  wetBulbPressureHpa: number | null;
  pressureSource: 'altimeter' | 'elevation' | 'standard' | null;
};

const standardHpa = 1013.25;
const toC = (f: number) => (f - 32) / 1.8;
const toF = (c: number) => c * 1.8 + 32;
const saturationHpa = (c: number) => 6.112 * Math.exp((17.67 * c) / (243.5 + c));

function inRange(value: number | null | undefined, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

// NWS station pressure from an aviation altimeter setting and station elevation.
// https://preview.weather.gov/media/epz/wxcalc/stationPressure.pdf
// Without a usable setting, assume a standard atmosphere at the station's elevation.
function stationPressure({ elevationM, altimeterHpa }: CycleWeatherInput) {
  if (!inRange(elevationM, -500, 9000)) {
    return { pressure: standardHpa, source: 'standard' } as const;
  }
  const setting = inRange(altimeterHpa, 800, 1100) ? altimeterHpa : null;
  return {
    pressure: (setting ?? standardHpa) * ((288 - 0.0065 * elevationM) / 288) ** 5.2561,
    source: setting === null ? 'elevation' : 'altimeter',
  } as const;
}

// Invert the NWS psychrometer equation (°C, hPa) by bisection. The wet bulb
// refers to liquid water, including below freezing. An ice bulb differs.
// https://preview.weather.gov/media/epz/wxcalc/rhTdFromWetBulb.pdf
function wetBulbC(dryC: number, vaporHpa: number, pressure: number) {
  let low = dryC - 80;
  let high = dryC;
  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2;
    const vapor = saturationHpa(mid) - 0.00066 * pressure * (1 + 0.00115 * mid) * (dryC - mid);
    if (vapor < vaporHpa) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

/** Preserve reported readings. Use reported RH for wet bulb when both readings are present. */
export function deriveCycleWeather(input: CycleWeatherInput): CycleWeather {
  const { temperatureF, humidityPercent, dewpointF } = input;
  const result: CycleWeather = {
    humidityPercent: null, dewpointF: null, wetBulbF: null,
    humidityDerived: false, dewpointDerived: false,
    wetBulbPressureHpa: null, pressureSource: null,
  };
  // Broad outdoor bounds exclude invalid sensor sentinels and impossible temperatures.
  if (!inRange(temperatureF, -140, 150)) return result;
  const dryC = toC(temperatureF);
  const saturation = saturationHpa(dryC);
  // Independent rounding to tenths of a degree C can put dewpoint just above dry bulb.
  if (inRange(dewpointF, -160, temperatureF + 0.2)) result.dewpointF = Math.min(dewpointF, temperatureF);
  if (inRange(humidityPercent, 0, 100)) {
    result.humidityPercent = humidityPercent;
  } else if (result.dewpointF !== null) {
    result.humidityPercent = 100 * (saturationHpa(toC(result.dewpointF)) / saturation);
    result.humidityDerived = true;
  } else {
    return result;
  }

  const vapor = saturation * (result.humidityPercent / 100);
  const saturated = result.humidityPercent === 100;
  // Perfectly dry air has no finite dewpoint, but still has a wet-bulb estimate.
  if (result.dewpointF === null && vapor > 0) {
    const logRatio = Math.log(vapor / 6.112);
    result.dewpointF = saturated ? temperatureF : toF((243.5 * logRatio) / (17.67 - logRatio));
    result.dewpointDerived = true;
  }
  const { pressure, source } = stationPressure(input);
  result.wetBulbF = saturated ? temperatureF : toF(wetBulbC(dryC, vapor, pressure));
  result.wetBulbPressureHpa = pressure;
  result.pressureSource = source;
  return result;
}
