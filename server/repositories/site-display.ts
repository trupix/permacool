import { db } from '@/lib/db';
import { deviceWhere, siteWhere, type AccessScope } from '@/lib/access';
import { deriveSiteOperatingActivity, latestOperatingTimestamp } from '@/lib/site-operating-activity';
import { latestSiteActivity, telemetryReceiptStatus } from '@/lib/site-activity';

export async function getSavedSiteDisplay(scope: AccessScope) {
  const rows = await db.site.findMany({ where: siteWhere(scope), orderBy: { name: 'asc' },
    select: { id: true, name: true, region: true, timezone: true,
      devices: { where: deviceWhere(scope), select: { id: true, lastSeenAt: true, displaySnapshot: true } } } });
  const snapshots = rows.flatMap(s => s.devices.flatMap(d => d.displaySnapshot?.capturedAt ? [d.displaySnapshot] : []));
  const capturedAt = snapshots.length ? Math.min(...snapshots.map(s => s.capturedAt!.getTime())) : null;
  return { capturedAt, sites: rows.map(site => {
    const saved = site.devices.flatMap(d => d.displaySnapshot ? [d.displaySnapshot] : []);
    // A ten-minute snapshot describes activity at capture. Do not present an
    // expired snapshot or an offline device's last positive signal as running.
    const now = Date.now();
    const running = site.devices.flatMap(d => {
      const s = d.displaySnapshot;
      if (!s?.capturedAt || telemetryReceiptStatus(d.lastSeenAt, now) !== 'online') return [];
      const at = s.capturedAt.getTime();
      if (at > now || now - at > 20 * 60_000) return [];
      return telemetryReceiptStatus(s.runningSignalAt, at) === 'online' ? [s] : [];
    });
    const latestRun = latestOperatingTimestamp(running.map(s => s.runningSignalAt));
    const checkedAt = running.find(s => s.runningSignalAt?.toISOString() === latestRun)?.capturedAt;
    const lastActiveAt = latestSiteActivity(site.devices.map(d => d.lastSeenAt));
    return { ...site, deviceIds: site.devices.map(d => d.id), lastActiveAt,
      gatewayStatus: site.devices.some(d => telemetryReceiptStatus(d.lastSeenAt, now) === 'online') ? 'online' as const : 'offline' as const,
      operatingActivity: deriveSiteOperatingActivity({
        now: checkedAt ?? new Date(now),
        freshRunningSignalAt: latestRun,
        lastRanAt: latestOperatingTimestamp(saved.flatMap(s => [s.lastRanAt, s.runningSignalAt])) }) };
  }) };
}
