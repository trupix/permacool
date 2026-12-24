'use client';

import { useMemo, type PointerEvent } from 'react';
import { nearestReading, plot, sampleValue, tracks, type Field, type Track } from '@/lib/equipment/ke2-chart';
import type { SuctionReading } from '@/lib/equipment/suction';
import styles from './suction.module.css';

const labels: Record<Field, [string, string]> = {
  plate: ['Plate · KE2', 'psig'], roof: ['Condenser · Opto 22', 'psig'],
  delta: ['Plate − condenser', 'psi'], suctionTemp: ['Suction temp', '°F'],
  saturationTemp: ['Saturation temp', '°F'], superheat: ['Superheat', 'Δ°F'], valve: ['Valve position', '%']
};

function formatReading(row: SuctionReading | undefined, field: Field) {
  if (field === 'roof' && row?.simulated) return 'Simulated';
  const value = sampleValue(row, field);
  if (value === null) return '—';
  const digits = field === 'plate' || field === 'roof' || field === 'delta' ? 2 : 1;
  const rounded = Number(value.toFixed(digits));
  return (field === 'delta' && rounded > 0 ? '+' : '') + rounded.toFixed(digits);
}

export function describeReading(row: SuctionReading, selectedTracks: Track[]) {
  return selectedTracks.flatMap(track => tracks[track].series.map(field =>
    labels[field][0] + ' ' + formatReading(row, field) + ' ' + labels[field][1])).join(', ');
}

type Props = {
  rows: SuctionReading[]; from: number; through: number; cadence: number; selected?: SuctionReading;
  track: Track; cursor?: number; loading: boolean; inspect: (at: number | null, pin: boolean) => void;
};

export function SuctionChart({ rows, from, through, cadence, selected, cursor, loading, track, inspect }: Props) {
  const { series, scale, label } = tracks[track];
  const chart = useMemo(() => plot(rows, track, from, through, cadence), [rows, track, from, through, cadence]);
  function point(e: PointerEvent<HTMLDivElement>, pin: boolean) {
    if (loading || !through) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const msPerPixel = (through - from) / rect.width;
    const at = Math.round(from + (e.clientX - rect.left) * msPerPixel);
    inspect(nearestReading(rows, at, Math.max(cadence * .75, msPerPixel / 2)) ?? at, pin);
  }
  const decimals = track === 'opening' ? 0 : 1;
  return <div className={styles.track}>
    <div className={styles.legend}>
      {series.map(field => {
        const [name, unit] = labels[field];
        const display = formatReading(selected, field);
        return <div key={field} className={styles[field]}>
          <span><i />{name}</span>
          <strong>{display}</strong>{display !== 'Simulated' && <small>{unit}</small>}
          {field === 'valve' && selected?.ke2?.manual && selected.ke2.valve !== null && <small>Manual</small>}
        </div>;
      })}
    </div>
    <div className={styles.scale}>
      <span>{chart?.high.toFixed(decimals)}</span><b>{scale}</b><span>{chart?.low.toFixed(decimals)}</span>
    </div>
    <div className={styles.plot} role="img" aria-label={label + ' (' + scale + ')'}
      onPointerMove={e => { if (e.pointerType !== 'touch') point(e, false); }}
      onPointerUp={e => { if (e.button === 0) point(e, true); }}
      onPointerLeave={() => inspect(null, false)}>
      {!chart ? <span className={styles.empty}>{loading ? 'Loading…' :
        track === 'difference' ? 'No matched readings' : 'No valid readings in this window'}</span> :
        <>
          <svg viewBox="0 0 1000 100" aria-hidden="true" preserveAspectRatio="none">
            {chart.low < 0 && chart.high > 0 && <line x1="0" x2="1000" y1={chart.y(0)} y2={chart.y(0)}
              stroke="#77908a" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />}
            {chart.traces.map(({ field, path }) => path ?
              <path key={field} className={styles[field]} d={path} vectorEffect="non-scaling-stroke"
                fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round"
                strokeDasharray={field === 'roof' || field === 'saturationTemp' ? '6 3' : undefined} /> : null)}
          </svg>
          {chart.traces.map(({ field, dots }) => dots.map(dot => <i key={field + dot.x}
            className={styles[field]} style={{ left: dot.x / 10 + '%', top: dot.y + '%' }} />))}
          {cursor !== undefined && <div className={styles.hair} style={{ left: chart.x(cursor) / 10 + '%' }}>
            {series.map(f => {
              const value = sampleValue(selected, f);
              return value !== null ? <i key={f} className={styles[f]} style={{ top: chart.y(value) + '%' }} /> : null;
            })}
          </div>}
        </>}
    </div>
  </div>;
}
