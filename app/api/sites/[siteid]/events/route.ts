import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { getSiteEquipmentEvents } from '@/server/repositories/equipment-events';
import { getSite } from '@/server/repositories/sites';
import { withCycleWeather, type WeatherReading } from '@/server/event-weather-readings';

export const dynamic = 'force-dynamic';

function csvCell(value: string | number | boolean | null | undefined) {
  if (typeof value === 'number') return `"${value}"`;
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

const weatherColumns = [
  'temperature_f', 'humidity_percent', 'dewpoint_f', 'wet_bulb_f_estimated',
  'station', 'observed_at', 'age_seconds', 'source', 'humidity_derived',
  'dewpoint_derived', 'wet_bulb_pressure_hpa', 'pressure_source'
];
function weatherValues(w?: WeatherReading | null) {
  return [w?.temperatureF, w?.humidityPercent, w?.dewpointF, w?.wetBulbF,
    w?.station, w?.observedAt, w?.ageSeconds, w?.source, w?.humidityDerived,
    w?.dewpointDerived, w?.wetBulbPressureHpa, w?.pressureSource];
}

function eventsToCsv(events: Awaited<ReturnType<typeof withCycleWeather>>) {
  const headers = [
    'occurred_at',
    'channel',
    'event_type',
    'message',
    'device',
    'high_pressure_psi',
    'low_pressure_psi',
    'process_temperature',
    'temperature_unit',
    'compressor_amps',
    'runtime_minutes',
    'setpoint',
    'setpoint_unit',
    'off_cycle_seconds',
    'since_previous_off_cycle_seconds',
    'event_id', 'device_id', 'cycle_start_id', 'cycle_started_at',
    ...weatherColumns.map(key => 'outdoor_' + key),
    ...weatherColumns.map(key => 'cycle_start_outdoor_' + key)
  ];
  const rows = events.map((event) => [
    event.occurredAt,
    event.channel,
    event.eventType,
    event.message,
    event.deviceName ?? event.deviceId,
    event.highPressure,
    event.lowPressure,
    event.processTemperature,
    event.temperatureUnit,
    event.compressorAmps,
    event.runtimeMinutes,
    event.setpoint,
    event.setpointUnit,
    event.offCycleSeconds,
    event.sincePreviousOffCycleSeconds,
    event.id, event.deviceId, event.cycleStart?.id, event.cycleStart?.occurredAt,
    ...weatherValues(event.weather),
    ...weatherValues(event.cycleStart?.weather)
  ]);
  return [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
}

export async function GET(request: Request, { params }: { params: Promise<{ siteid: string }> }) {
  const { siteid: siteId } = await params;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });

  const site = await getSite(user, siteId);
  if (!site) return NextResponse.json({ error: 'Site not found.' }, { status: 404 });

  const url = new URL(request.url);
  const download = url.searchParams.get('download') === 'csv';
  const requestedLimit = Number(url.searchParams.get('limit') ?? (download ? 10_000 : 250));
  const limit = Number.isFinite(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 10_000) : 250;
  const page = await getSiteEquipmentEvents(site.id, { limit, fresh: download });
  // Weather is optional. Always allow operators to download their operating history.
  const conditions = page.persistenceReady && page.events.length
    ? await withCycleWeather(site.id, page.events).catch(() => null) : null;
  const events = conditions ?? page.events.map(event => ({ ...event, weather: null, cycleStart: null }));
  const weatherUnavailable = page.persistenceReady && page.events.length > 0 && conditions === null;

  if (download) {
    const filename = `${site.id}-equipment-events.csv`;
    return new Response(eventsToCsv(events), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'private, no-store',
        'X-Weather-Status': weatherUnavailable ? 'unavailable' : 'ok',
        'X-Event-Persistence': page.persistenceReady ? 'ready' : 'pending'
      }
    });
  }

  return NextResponse.json({ ...page, events, weatherUnavailable }, { headers: { 'Cache-Control': 'private, no-store' } });
}
