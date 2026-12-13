import { CycleAveragesLive } from './cycle-averages-live';
export function CycleAverages({ siteId, timezone }: { siteId: string; timezone: string }) {
  // Use the authorized statistics endpoint on first load too. A long idle
  // period must not keep the entire Live or Events navigation pending.
  return <CycleAveragesLive key={siteId} siteId={siteId} timezone={timezone} />;
}
