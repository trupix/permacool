import { getSiteCycleAverages } from '@/server/repositories/cycle-averages';
import { CycleAveragesLive } from './cycle-averages-live';

// Start only after requireUser + getSite succeed, alongside the other page reads.
// Catch here, before the page awaits its own work, so a failed read cannot
// reject the navigation. The authenticated client endpoint can still recover.
export async function startCycleSnapshot(siteId: string) {
  const startedAt = Date.now();
  try {
    const rows = await getSiteCycleAverages(siteId);
    return { rows, startedAt, checkedAt: Date.now() };
  } catch {
    return null;
  }
}

// Only the statistics section suspends; Live and Events can stream first.
export async function CycleAverages({ siteId, timezone, snapshot }: {
  siteId: string;
  timezone: string;
  snapshot: ReturnType<typeof startCycleSnapshot>;
}) {
  return <CycleAveragesLive key={siteId} siteId={siteId} timezone={timezone} initial={await snapshot} />;
}
