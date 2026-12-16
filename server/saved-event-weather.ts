import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { deriveCycleWeather } from '@/lib/cycle-weather';
import { resolveWeatherLocation, fetchBestObservation } from './site-weather-service';

export async function attachSavedEventWeather(siteId: string, eventIds?: string[]) {
  if (eventIds?.length === 0) return 0;
  const [result] = await db.$queryRaw<Array<{ attached: number; completeCycleEvents: number }>>`
    WITH saved AS (
    INSERT INTO "EventAmbientWeather" ("eventId", "temperatureF", "observedAt", "station",
      "humidityPercent", "dewpointF", "wetBulbF", source, "humidityDerived", "dewpointDerived",
      "wetBulbPressureHpa", "pressureSource")
    SELECT e.id, w."temperatureF", w."observedAt", w.station,
      w."humidityPercent", w."dewpointF", w."wetBulbF", w.source, w."humidityDerived", w."dewpointDerived",
      w."wetBulbPressureHpa", w."pressureSource"
    FROM "EquipmentEvent" e
    CROSS JOIN LATERAL (
      SELECT s.* FROM "SiteWeatherSnapshot" s
      WHERE s."siteId" = e."siteId" AND s."observedAt" <= e."occurredAt"
        AND s."observedAt" >= e."occurredAt" - INTERVAL '90 minutes'
      ORDER BY s."observedAt" DESC, (s."wetBulbF" IS NOT NULL) DESC, s."fetchedAt" ASC LIMIT 1
    ) w
    WHERE e."siteId" = ${siteId}
      ${eventIds ? Prisma.sql`AND e.id IN (${Prisma.join(eventIds)})` : Prisma.empty}
      AND e."occurredAt" >= (
        SELECT MIN(s."observedAt") FROM "SiteWeatherSnapshot" s WHERE s."siteId" = ${siteId}
      )
      AND NOT EXISTS (SELECT 1 FROM "EventAmbientWeather" a WHERE a."eventId" = e.id)
    ON CONFLICT ("eventId") DO NOTHING
    RETURNING "eventId", "humidityPercent", "dewpointF", "wetBulbF"
    )
    SELECT COUNT(*)::int AS attached,
      (COUNT(*) FILTER (WHERE e."eventType" IN ('compressor_started', 'reached_temperature')
        AND s."humidityPercent" IS NOT NULL AND s."dewpointF" IS NOT NULL
        AND s."wetBulbF" IS NOT NULL))::int AS "completeCycleEvents"
    FROM saved s JOIN "EquipmentEvent" e ON s."eventId" = e.id
  `;
  if (result.attached) console.info('weather.attached', result);
  return result.attached;
}

export async function collectSiteWeather() {
  const sites = await db.site.findMany({ include: { provisioningDetails: true } });
  const slot = new Date(Math.floor(Date.now() / 300000) * 300000);
  return Promise.all(sites.map(async site => {
    try {
      const existing = await db.$queryRaw<Array<{ station: string }>>`SELECT station FROM "SiteWeatherSnapshot" WHERE "siteId" = ${site.id} AND "slotAt" = ${slot}`;
      if (!existing.length) {
        const location = await resolveWeatherLocation({ ...site, ...site.provisioningDetails, deviceIds: [], lastActiveAt: null });
        const observation = await fetchBestObservation(location.stations, { Accept: 'application/geo+json', 'User-Agent': 'PermaCoolOps/1.0 (operations@perma.cool)' }, true);
        const temperatureF = observation.observedTemperatureF;
        if (!observation.usable || temperatureF === null || temperatureF < -140 || temperatureF > 150 ||
            observation.observedAtMs > Date.now()) return { siteId: site.id, status: 'weather_unavailable' };
        const conditions = deriveCycleWeather({ temperatureF, ...observation.cycleConditions });
        const saved = await db.siteWeatherSnapshot.createMany({ data: [{
          siteId: site.id, slotAt: slot, observedAt: new Date(observation.observedAtMs),
          temperatureF, station: observation.station.stationId, source: observation.source, ...conditions
        }], skipDuplicates: true });
        if (saved.count) console.info('weather.snapshot', { source: observation.source,
          complete: conditions.humidityPercent !== null && conditions.dewpointF !== null && conditions.wetBulbF !== null });
      }
      // New events attach on ingestion. Keep the history catch-up scan at its old cadence.
      const attached = slot.getUTCMinutes() % 15 === 0 ? await attachSavedEventWeather(site.id) : 0;
      return { siteId: site.id, status: 'saved', attached };
    } catch { return { siteId: site.id, status: 'weather_unavailable' }; }
  }));
}
