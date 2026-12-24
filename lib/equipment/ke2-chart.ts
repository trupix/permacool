import type { SuctionReading } from './suction';

export const tracks = {
  pressure: { label: 'Suction pressure', scale: 'psig', series: ['plate', 'roof'] },
  difference: { label: 'Plate minus condenser', scale: 'Δ psi', series: ['delta'] },
  temperature: { label: 'Suction and saturation temperatures', scale: '°F', series: ['suctionTemp', 'saturationTemp'] },
  heat: { label: 'Superheat', scale: 'Δ °F', series: ['superheat'] },
  opening: { label: 'Valve position', scale: '%', series: ['valve'] }
} as const;
export type Track = keyof typeof tracks;
export type Field = typeof tracks[Track]['series'][number];

export function sampleValue(row: SuctionReading | undefined, field: Field) {
  if (!row) return null;
  return field === 'plate' || field === 'roof' || field === 'delta'
    ? row[field] : row.ke2?.[field] ?? null;
}

// Use the actual observation time. Never bridge over a fault or missed poll.
export function plot(rows: SuctionReading[], track: Track, from: number, through: number, cadence: number) {
  const fields: readonly Field[] = tracks[track].series;
  let low = Infinity, high = -Infinity;
  for (const row of rows) for (const f of fields) {
    const value = sampleValue(row, f);
    if (value !== null) { low = Math.min(value, low); high = Math.max(value, high); }
  }
  if (low === Infinity) return null;
  if (track === 'opening') {
    low = 0; high = 100;
  } else {
    const margin = Math.max((high - low) * .12, .25);
    low = Math.floor((low - margin) * 10) / 10;
    high = Math.ceil((high + margin) * 10) / 10;
  }
  const x = (t: number) => 1000 * (t - from) / Math.max(1, through - from);
  const y = (v: number) => (high - v) / (high - low) * 100;

  const traces = fields.map(field => {
    const dots: { x: number; y: number }[] = [];
    let path = '';
    let previous = -Infinity;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i], value = sampleValue(row, field);
      if (value === null) { previous = -Infinity; continue; }
      const start = row.at - previous > cadence * 1.5;
      path += (start ? 'M' : 'L') + x(row.at).toFixed(2) + ' ' + y(value).toFixed(2);
      const next = rows[i + 1];
      if (start && (!next || sampleValue(next, field) === null || next.at - row.at > cadence * 1.5))
        dots.push({ x: x(row.at), y: y(value) });
      previous = row.at;
    }
    return { field, path, dots };
  });
  return { low, high, x, y, traces };
}

// A pointer can fall in an outage. Do not label the gap with a far-away sample.
export function nearestReading(rows: SuctionReading[], at: number, tolerance: number) {
  let left = 0, right = rows.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (rows[mid].at < at) left = mid + 1;
    else right = mid;
  }
  const earlier = rows[left - 1], later = rows[left];
  const match = !later || (earlier && at - earlier.at < later.at - at) ? earlier : later;
  return match && Math.abs(match.at - at) <= tolerance ? match.at : null;
}
