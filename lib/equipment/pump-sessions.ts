// Times are absolute UTC milliseconds. Sessions are assigned by their closing
// Off edge and share that edge with the next session, never by a calendar day.
export type PumpSession = {
  start: number;
  on: number;
  end: number;
  targets: number[];
};
export type SessionIndex = {
  sessions: PumpSession[];
  from: number;
  through: number;
  older: boolean;
  repeated: number;
};
export type Reading = [time: number, value: number | null];
export type SessionTrace = {
  from: number;
  through: number;
  temperature: Reading[];
  pressure: Reading[];
  targets: number[];
};

export const HISTORY_SPAN = 30 * 86400000;
export const TRACE_SPAN = 3 * 3600000;
export const TRACE_GAP = 45000;

type EventRow = { time: Date; kind: string; target: number | null; unit: string | null };
const OFF = 'liquid_pump_off';
const ON = 'liquid_pump_on';

export function targetLabel(targets: number[]) {
  return targets.length > 1 ? 'Changed' : targets.length ? `${targets[0]}°F` : 'Unknown';
}

// Input is ordered by (occurredAt, id), with the two preceding pump edges
// included for sessions straddling the start of the history page.
export function buildIndex(events: EventRow[], through: number, older: boolean): SessionIndex {
  const from = through - HISTORY_SPAN;
  const sessions: PumpSession[] = [];
  let start: number | undefined;
  let on: number | undefined;
  let lastEdge = '';
  let repeated = 0;
  const targets = new Set<number>();
  for (const { time, kind, target, unit } of events) {
    const t = time.getTime();
    if (t > through) break;
    if (kind === OFF || kind === ON) {
      if (kind === lastEdge && t > from) repeated++;
      lastEdge = kind;
    }
    if (kind === ON) {
      // A second On could mean a lost Off. Do not invent a continuous run.
      if (on !== undefined || start === undefined || t <= start) {
        start = undefined;
        on = undefined;
        continue;
      }
      on = t;
    }
    // The reading at the closing edge is the last reading strictly before it.
    const fahrenheit = target !== null && Number.isFinite(target) && /^(°?F|DEGF)$/i.test(unit?.trim() ?? '');
    if (fahrenheit) targets.add(target);
    if (kind !== OFF) continue;
    if (start !== undefined && on !== undefined && t > on && t > from) {
      sessions.push({ start, on, end: t, targets: [...targets] });
    }
    start = t;
    on = undefined;
    targets.clear();
    if (fahrenheit) targets.add(target);
  }
  return { sessions: sessions.reverse(), from, through, older, repeated };
}

export function nearest(points: Reading[], t: number) {
  let lo = 0, hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (points[mid][0] < t) lo = mid + 1;
    else hi = mid;
  }
  const a = points[lo - 1], b = points[lo];
  const point = !a || (b && b[0] - t < t - a[0]) ? b : a;
  return point && point[1] !== null && Math.abs(point[0] - t) <= 10000 ? point : null;
}
