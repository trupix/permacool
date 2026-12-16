import { db } from '../lib/db';
import type { Prisma } from '@prisma/client';
import { resolveWeatherLocation, nwsCycleConditions, temperatureF } from '../server/site-weather-service';
import { deriveCycleWeather } from '../lib/cycle-weather';
async function main() {
  for (const site of await db.site.findMany({ include: { provisioningDetails: true } })) {
    try {
      const events = await db.equipmentEvent.findMany({ where: { siteId: site.id, occurredAt: { gte: new Date(Date.now() - 7 * 86400000) } }, select: { id: true, occurredAt: true } });
      if (!events.length) continue;
      const location = await resolveWeatherLocation({ ...site, ...site.provisioningDetails, deviceIds: [], lastActiveAt: null });
      const observations: Array<Omit<Prisma.EventAmbientWeatherCreateManyInput, 'eventId'> & {observedAt: Date}> = [];
      for (const station of location.stations.slice(0, 2)) {
        const response = await fetch(`https://api.weather.gov/stations/${encodeURIComponent(station.stationId)}/observations?limit=500`, { headers: { 'User-Agent': 'PermaCoolOps/1.0 (operations@perma.cool)' }, signal: AbortSignal.timeout(15000) });
        if (!response.ok) continue;
        const data = await response.json();
        for (const feature of data.features ?? []) {
          const p = feature.properties, temp = temperatureF(p?.temperature);
          const at = Date.parse(p?.timestamp);
          if (temp === null || temp < -140 || temp > 150 || !Number.isFinite(at) || at > Date.now()) continue;
          observations.push({ observedAt: new Date(at), temperatureF: temp, station: station.stationId,
            source: 'nws_observation', ...deriveCycleWeather({ temperatureF: temp, ...nwsCycleConditions(p, station) }) });
        }
      }
      observations.sort((a, b) => b.observedAt.getTime() - a.observedAt.getTime());
      let count = 0;
      const inserts: Prisma.EventAmbientWeatherCreateManyInput[] = [];
      for (const event of events) {
        const obs = observations.find(o => o.observedAt <= event.occurredAt && event.occurredAt.getTime() - o.observedAt.getTime() <= 90 * 60000);
        if (!obs) continue;
        inserts.push({ eventId: event.id, ...obs });
      }
      for (let i = 0; i < inserts.length; i += 250) count += (await db.eventAmbientWeather.createMany({
        data: inserts.slice(i, i + 250), skipDuplicates: true
      })).count;
      console.log(site.id, 'historical event weather saved:', count);
    } catch { console.log(site.id, 'historical weather unavailable'); }
  }
}
main().finally(() => db.$disconnect());
