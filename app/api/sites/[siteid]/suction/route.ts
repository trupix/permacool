import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { deviceWhere, siteWhere } from '@/lib/access';
import { db } from '@/lib/db';
import { hasDatabaseUrl, isSiteTelemetryApiEnabled } from '@/lib/env';
import { suctionProfiles, suctionMinutes, suctionKeys, suctionReadings } from '@/lib/equipment/suction';
import { savedKe2Trends } from '@/server/ke2-trends';

export const dynamic = 'force-dynamic';

function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

// Only commissioned site/device/channel combinations. The existing pressure
// response remains available to clients that do not request KE2 detail.
export async function GET(request: Request, { params }: { params: Promise<{ siteid: string }> }) {
  if (!isSiteTelemetryApiEnabled() || !hasDatabaseUrl()) return reply({ error: 'History unavailable.' }, 503);
  const user = await getCurrentUser();
  if (!user) return reply({ error: 'Sign in required.' }, 401);
  const { siteid } = await params;
  const query = new URL(request.url).searchParams;
  const profile = suctionProfiles.find(p => p.siteId === siteid && p.channel === query.get('channel'));
  const missing = () => reply({ error: 'Not found.' }, 404);
  if (!profile) return missing();
  const details = query.get('ke2') === '1';
  if (details && !profile.ke2Address) return missing();
  const now = Date.now();
  const through = Number(query.get('through') ?? now);
  const minutes = Number(query.get('minutes'));
  const from = through - minutes * 60_000;
  const liveTail = minutes === 1 && !query.has('through');
  if ((!liveTail && !suctionMinutes.some(m => m === minutes)) || !Number.isSafeInteger(through) || through > now || from < 0)
    return reply({ error: 'Invalid history window.' }, 400);

  try {
    const device = await db.device.findFirst({
      where: { AND: [
        { id: profile.deviceId, siteId: profile.siteId, site: siteWhere(user) }, deviceWhere(user)
      ] }, select: { id: true }
    });
    if (!device) return missing();
    if (details) {
      const readings = await savedKe2Trends(profile, from, through);
      return readings ? reply({ from, through, readings }) : reply({ error: 'Choose a shorter window.' }, 422);
    }
    const rows = await db.telemetrySample.findMany({
      where: { deviceId: device.id, key: { in: Object.values(suctionKeys(profile.channel)) },
        capturedAt: { gte: new Date(from), lte: new Date(through) } },
      select: { id: true, capturedAt: true, key: true, unit: true, value: true },
      take: 32_001
    });
    if (rows.length > 32_000) return reply({ error: 'Choose a shorter window.' }, 422);
    const readings = suctionReadings(profile, rows.map(row => ({
      at: row.capturedAt.getTime(), key: row.key, unit: row.unit, value: row.value,
      // Existing r1 IDs carry a hash of the whole ingest batch before the final ordinal.
      batch: row.id.startsWith('r1:') ? row.id.slice(0, row.id.lastIndexOf(':')) : row.id
    })));
    return reply({ from, through, readings });
  } catch {
    return reply({ error: 'Suction history is temporarily unavailable.' }, 503);
  }
}
