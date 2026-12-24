// KE2-SUCTION-01. Register only explicitly commissioned circuits, never by sensor discovery.
export type SuctionProfile = {
  siteId: string; deviceId: string; channel: string; timeZone: string; cadenceMs: number;
  ke2Address?: string;
};
export const suctionProfiles: readonly SuctionProfile[] = [
  { siteId: 'site-salinas', deviceId: 'epic-mvp-01', channel: 'CH1', ke2Address: '002', timeZone: 'America/Los_Angeles', cadenceMs: 15_000 },
  { siteId: 'site-salinas', deviceId: 'epic-mvp-01', channel: 'CH2', ke2Address: '001', timeZone: 'America/Los_Angeles', cadenceMs: 15_000 }
];
export const suctionMinutes = [15, 60, 480, 1440] as const;
export function suctionKeys(channel: string) {
  const prefix = channel.toLowerCase();
  const plate = prefix + '_ke2_suction_psig';
  const roof = prefix + '_opto_suction_psig';
  return { plate, roof, plateValid: 'valid_' + plate, roofValid: 'valid_' + roof, simulated: 'simulated_' + roof };
}

export type Ke2Trends = {
  suctionTemp: number | null; saturationTemp: number | null; superheat: number | null;
  valve: number | null; manual: boolean; mode: string | null;
};
export type SuctionReading = {
  at: number; plate: number | null; roof: number | null; delta: number | null; simulated: boolean;
  ke2?: Ke2Trends;
};
export type SuctionHistory = { from: number; through: number; readings: SuctionReading[] };
export type SuctionSample = { at: number; key: string; value: unknown; unit: string; batch: string };
type Frame = Map<string, SuctionSample>;

export function pressurePair(at: number, plate: number | null, roof: number | null, simulated: boolean): SuctionReading {
  const diff = plate !== null && roof !== null ? plate - roof : null;
  return { at, plate, roof, delta: Number.isFinite(diff) ? diff : null, simulated };
}

// Every capture is independent. Invalid samples are kept as breaks in the plot.
// If different packets claim the same instant, do not splice them into one reading.
export function suctionReadings(profile: SuctionProfile, samples: SuctionSample[]): SuctionReading[] {
  const keys = suctionKeys(profile.channel);
  const allowed = new Set(Object.values(keys));
  const frames = new Map<number, Frame | null>();
  for (const s of samples) {
    if (!allowed.has(s.key) || !Number.isSafeInteger(s.at) || s.at <= 0) continue;
    const frame = frames.get(s.at);
    if (frame === null) continue;
    if (!frame) frames.set(s.at, new Map([[s.key, s]]));
    else if (frame.has(s.key) || frame.values().next().value?.batch !== s.batch) frames.set(s.at, null);
    else frame.set(s.key, s);
  }
  return Array.from(frames, ([at, frame]) => {
    function get(key: string, unit: string) {
      const s = frame?.get(key);
      return s?.unit === unit && typeof s.value === 'number' && Number.isFinite(s.value) ? s.value : null;
    }
    const sim = get(keys.simulated, 'bool');
    const plate = get(keys.plateValid, 'bool') === 1 ? get(keys.plate, 'psig') : null;
    const roof = sim === 0 && get(keys.roofValid, 'bool') === 1 ? get(keys.roof, 'psig') : null;
    return pressurePair(at, plate, roof, sim === 1);
  }).sort((a, b) => a.at - b.at);
}

export function suctionIsCurrent(row: SuctionReading | undefined, now: number, profile: SuctionProfile, failed: boolean) {
  return !!row && !failed && row.at <= now + 5000 && now - row.at < profile.cadenceMs * 3;
}

export function mergeSuction(old: SuctionReading[], incoming: SuctionReading[], from: number, through: number) {
  const map = new Map<number, SuctionReading>();
  for (const rows of [old, incoming]) for (const row of rows) {
    if (row.at >= from && row.at <= through) map.set(row.at, row);
  }
  return [...map.values()].sort((a, b) => a.at - b.at);
}
