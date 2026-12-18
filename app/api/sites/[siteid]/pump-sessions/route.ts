import { unstable_cache } from 'next/cache';
import { NextResponse } from 'next/server';
import { deviceWhere } from '@/lib/access';
import { getCurrentUser } from '@/lib/auth';
import { db } from '@/lib/db';
import { GOLD_DEVICE, GOLD_SITE } from '@/server/golddrop-pump-temperature';
import { sessionIndex, sessionTrace } from '@/server/repositories/golddrop-sessions';
import { shouldUseDatabase } from '@/server/repositories/shared';

export const dynamic = 'force-dynamic';

function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

const latest = unstable_cache(
  (_minute: number) => sessionIndex(db, Date.now()), ['golddrop-pump-index-v1'], { revalidate: 60 }
);
const trace = unstable_cache(
  (end: number, part: number) => sessionTrace(db, end, part), ['golddrop-pump-traces-v1'], { revalidate: 300 }
);

export async function GET(request: Request, { params }: { params: Promise<{ siteid: string }> }) {
  const user = await getCurrentUser();
  if (!user) return reply({ error: 'Sign in required.' }, 401);
  const { siteid } = await params;
  const missing = () => reply({ error: 'Not found.' }, 404);
  if (siteid !== GOLD_SITE || !shouldUseDatabase()) return missing();
  const device = await db.device.findFirst({
    where: { AND: [{ siteId: GOLD_SITE, id: GOLD_DEVICE }, deviceWhere(user)] },
    select: { id: true }
  });
  if (!device) return missing();

  const query = new URL(request.url).searchParams;
  const end = Number(query.get('end'));
  const through = Number(query.get('through') ?? Date.now());
  const part = Number(query.get('part') ?? 0);
  const invalid = () => reply({ error: 'Invalid history window.' }, 400);
  if (!Number.isSafeInteger(through) || through <= 0 || through > Date.now()) return invalid();
  try {
    if (query.has('end')) {
      if (!Number.isSafeInteger(end) || end <= 0 || end > through ||
          !Number.isSafeInteger(part) || part < 0 || part > 100000) return invalid();
      const data = await trace(end, part);
      return data ? reply(data) : missing();
    }
    // Only share the latest window. Never cache an arbitrary user cutoff.
    return reply(query.has('through') ? await sessionIndex(db, through) : await latest(Math.floor(through / 60000)));
  } catch {
    return reply({ error: 'Pump history is temporarily unavailable.' }, 503);
  }
}
