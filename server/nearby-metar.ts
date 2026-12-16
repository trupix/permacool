// Only request stations already selected by NWS for the facility; never widen the search
// to a distant station just to get a more recent timestamp.
export type WeatherStation = {
  stationId: string;
  stationName: string | null;
  observationUrl: string;
  distanceKm: number | null;
  elevationM?: number | null;
};

export type CycleConditions = {
  humidityPercent: number | null;
  dewpointF: number | null;
  elevationM: number | null;
  altimeterHpa: number | null;
};

export function reportValue(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : null;
}

export function distanceKm(lat: number, lon: number, coords: unknown): number | null {
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const [x,y] = coords;
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x+y) || Math.abs(x)>180 || Math.abs(y)>90) return null;
  const rad = Math.PI / 180;
  const a = Math.sin((y-lat)*rad/2)**2 + Math.cos(lat*rad)*Math.cos(y*rad)*Math.sin((x-lon)*rad/2)**2;
  return 12742 * Math.asin(Math.min(1,Math.sqrt(a)));
}

export async function nearbyMetars(stations: WeatherStation[], userAgent: string, request = fetch, now = Date.now()) {
  const eligible = stations.filter(s => /^[A-Z][A-Z0-9]{3}$/.test(s.stationId) && s.distanceKm !== null && s.distanceKm <= 30);
  if (!eligible.length) return [];
  const endpoint = new URL('https://aviationweather.gov/api/data/metar');
  endpoint.searchParams.set('ids', [...new Set(eligible.map(s => s.stationId))].sort().join(','));
  endpoint.searchParams.set('format', 'json');
  endpoint.searchParams.set('hours', '2');
  const res = await request(endpoint.toString(), { headers: { Accept: 'application/json', 'User-Agent': userAgent }, signal: AbortSignal.timeout(4000), next: { revalidate: 180 } });
  if (!res.ok || res.status === 204) return [];
  const rows: unknown = await res.json();
  if (!Array.isArray(rows)) return [];
  return rows.flatMap(row => {
    if (!row || typeof row !== 'object' || !['METAR','SPECI'].includes(row.metarType)) return [];
    const station = eligible.find(s => s.stationId === row.icaoId);
    const observedAtMs = typeof row.obsTime === 'number' ? row.obsTime * 1000 : NaN;
    if (!station || !Number.isFinite(observedAtMs) || observedAtMs > now || now-observedAtMs > 2*3600000 ||
        typeof row.temp !== 'number' || !Number.isFinite(row.temp) || row.temp < -90 || row.temp > 60) return [];
    // The AWC JSON feed reports dewpoint in °C and the altimeter setting in hPa.
    // Keep missing humidity absent so it can be derived from this report's dewpoint.
    const observedTemperatureF = row.temp * 9/5 + 32;
    const cycleConditions: CycleConditions = {
      humidityPercent: null,
      dewpointF: typeof row.dewp === 'number' ? reportValue(row.dewp * 9/5 + 32, -160, observedTemperatureF + 0.2) : null,
      elevationM: reportValue(row.elev, -500, 9000) ?? reportValue(station.elevationM, -500, 9000),
      altimeterHpa: reportValue(row.altim, 800, 1100)
    };
    return [{ station, observedAtMs, observedTemperatureF, cycleConditions,
      source: 'noaa_metar' as const, sourceUrl: 'https://aviationweather.gov/data/metar/?ids=' + station.stationId }];
  });
}

export function rankObservedTemperatures<T extends { observedTemperatureF: number | null; observedAtMs: number; station: WeatherStation }>(items: T[], now: number) {
  return items.filter(x => Number.isFinite(x.observedAtMs) && x.observedAtMs <= now).sort((a,b) =>
    Number(b.observedTemperatureF !== null) - Number(a.observedTemperatureF !== null) ||
    b.observedAtMs - a.observedAtMs || (a.station.distanceKm ?? Infinity) - (b.station.distanceKm ?? Infinity));
}
