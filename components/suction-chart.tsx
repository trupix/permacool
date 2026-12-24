'use client';

import { useMemo } from 'react';
import type { SuctionReading } from '@/lib/equipment/suction';
import styles from './suction.module.css';

type Field = 'plate' | 'roof' | 'delta';
const pressures: Field[] = ['plate', 'roof'];
const difference: Field[] = ['delta'];

// Paths use real capture times; a missing point or missed interval breaks the line.
// Render singletons as dots so the first reading is visible before the second.
function plot(rows: SuctionReading[], fields: Field[], from: number, through: number, cadence: number) {
  let low = Infinity, high = -Infinity;
  for (const row of rows) for (const f of fields) {
    const value = row[f];
    if (value !== null) { low = Math.min(value, low); high = Math.max(value, high); }
  }
  if (low === Infinity) return null;
  const margin = Math.max((high - low) * .12, .25);
  low = Math.floor((low - margin) * 10) / 10;
  high = Math.ceil((high + margin) * 10) / 10;
  const x = (t: number) => 1000 * (t - from) / Math.max(1, through - from);
  const y = (v: number) => (high - v) / (high - low) * 100;
  const traces = fields.map(field => {
    const dots: { x: number; y: number }[] = [];
    let path = '';
    let previous = -Infinity;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i], value = row[field];
      if (value === null) { previous = -Infinity; continue; }
      const start = row.at - previous > cadence * 1.5;
      path += (start ? 'M' : 'L') + x(row.at).toFixed(2) + ' ' + y(value).toFixed(2);
      const next = rows[i + 1];
      if (start && (!next || next[field] === null || next.at - row.at > cadence * 1.5))
        dots.push({ x: x(row.at), y: y(value) });
      previous = row.at;
    }
    return { field, path, dots };
  });
  return { low, high, x, y, traces };
}

type Props = { rows: SuctionReading[]; from: number; through: number; cadence: number; selected?: SuctionReading; delta?: boolean };
export function SuctionChart({ rows, from, through, cadence, selected, delta = false }: Props) {
  const fields = delta ? difference : pressures;
  const chart = useMemo(() => plot(rows, fields, from, through, cadence), [rows, fields, from, through, cadence]);
  return <div className={styles.track}>
    <div className={styles.scale}>
      <span>{chart?.high.toFixed(1)}</span>
      <b>{delta ? 'Δ psi' : 'psig'}</b>
      <span>{chart?.low.toFixed(1)}</span>
    </div>
    <div className={styles.plot} role="img" aria-label={delta ? 'Signed difference in psi, plate minus condenser' : 'Plate and condenser suction in psig'}>
      {!chart ? <span className={styles.empty}>{delta ? 'No matched readings yet' : 'No pressure readings in this window'}</span> :
        <>
          <svg viewBox="0 0 1000 100" aria-hidden="true" preserveAspectRatio="none">
            {chart.low < 0 && chart.high > 0 ? <line x1="0" x2="1000" y1={chart.y(0)} y2={chart.y(0)}
              stroke="#77908a" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" /> : null}
            {chart.traces.map(({ field, path }) => path ?
              <path key={field} className={styles[field]} d={path} vectorEffect="non-scaling-stroke"
                fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round"
                strokeDasharray={field === 'roof' ? '6 3' : undefined} /> : null)}
          </svg>
          {chart.traces.map(({ field, dots }) => dots.map(dot => <i key={field + dot.x}
            className={styles[field]} style={{ left: dot.x / 10 + '%', top: dot.y + '%' }} />))}
          {selected ? <div className={styles.hair} style={{ left: chart.x(selected.at) / 10 + '%' }}>
            {fields.map(f => selected[f] !== null ?
              <i key={f} className={styles[f]} style={{ top: chart.y(selected[f]!) + '%' }} /> : null)}
          </div> : null}
        </>}
    </div>
  </div>;
}
