import { useMemo, useState, type PointerEvent } from 'react';
import { nearest, TRACE_GAP, type Reading, type SessionTrace } from '@/lib/equipment/pump-sessions';
import css from './golddrop-sessions.module.css';

type ChartProps = {
  trace: SessionTrace;
  on: number;
  times: { clock: (t: number) => string; tick: (t: number) => string };
};

function plot(rows: Reading[], from: number, span: number) {
  const values = rows.flatMap(([, v]) => v === null ? [] : [v]);
  if (!values.length) return null;
  const min = Math.floor(Math.min(...values));
  const max = Math.max(min + 1, Math.ceil(Math.max(...values)));
  const y = (value: number) => 96 - 92 * (value - min) / (max - min);
  let path = '';
  let last: number | null = null;
  for (const [time, value] of rows) {
    if (value === null) {
      last = null;
      continue;
    }
    const gap = last === null || time - last > TRACE_GAP;
    path += `${gap ? 'M' : 'L'}${((time-from) / span * 1000).toFixed(2)} ${y(value).toFixed(2)}`;
    if (gap) path += 'l0 0';
    last = time;
  }
  return { min, max, path, y };
}

function Series({ rows, label, unit, from, span, time, clock, color }: {
  rows: Reading[]; label: string; unit: string; from: number; span: number;
  time: number; clock: (t: number) => string; color: string;
}) {
  const shape = useMemo(() => plot(rows, from, span), [rows, from, span]);
  const point = nearest(rows, time);
  return <div className={css.series} style={{ color }}>
    <div className={css.legend}>
      <strong>{label} <span>({unit})</span></strong>
      <div>{point && <small>{clock(point[0])}</small>} <b>{point?.[1]?.toFixed(1) ?? '—'}</b></div>
    </div>
    <div className={css.plot}>
      {shape ? <>
        <span className={css.max}>{shape.max}</span><span className={css.min}>{shape.min}</span>
        <svg role="img" aria-label={`${label}, scale ${shape.min} to ${shape.max} ${unit}`}
          width="100%" height="100%" viewBox="0 0 1000 100" preserveAspectRatio="none">
          <path d={shape.path} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
        </svg>
        {point && point[1] !== null && <i className={css.dot}
          style={{ left: (point[0] - from) / span * 100 + '%', top: shape.y(point[1]) + '%' }} />}
      </> : <span className={css.empty}>No valid readings for this interval</span>}
    </div>
  </div>;
}

export function PumpChart({ trace, on, times }: ChartProps) {
  const { from, through, temperature, pressure } = trace;
  const span = through - from;
  const [time, setTime] = useState(on >= from && on < through ? on : from);
  const phase = Math.max(0, Math.min(100, (on - from) / span * 100));
  const position = (time - from) / span * 100;
  const reading = (rows: Reading[]) => nearest(rows, time)?.[1]?.toFixed(1) ?? 'unavailable';
  const valueText = `${times.clock(time)}, pump ${time < on ? 'off' : 'on'}, CH1 ${reading(temperature)} °F, KE2 ${reading(pressure)} psig`;
  function inspect(e: PointerEvent<HTMLDivElement>) {
    if (e.pointerType !== 'mouse' && !e.buttons) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setTime(Math.round(from + (span - 1) * fraction));
  }
  return <div className={css.chart}>
    <div className={css.frame} onPointerMove={inspect} onPointerDown={inspect}>
      <div className={css.rail} aria-hidden="true">
        <span style={{ width: phase + '%' }}>{phase > 22 ? 'OFF' : ''}</span>
        <span style={{ width: 100 - phase + '%' }}>{phase < 78 ? 'ON' : ''}</span>
      </div>
      {phase > 0 && phase < 100 && <div className={css.boundary} style={{ left: phase + '%' }} />}
      <Series rows={temperature} from={from} span={span} label="CH1 temp" unit="°F" time={time} clock={times.clock} color="#087895" />
      <Series rows={pressure} from={from} span={span} label="KE2 suction" unit="psig" time={time} clock={times.clock} color="#ab5717" />
      <div className={css.cursor} style={{ left: position + '%' }} />
      <div className={css.ticks}>{[0, .25, .5, .75, 1].map(f => <span key={f} style={{ left: f * 100 + '%' }}>{times.tick(from + span * f)}</span>)}</div>
    </div>
    <div className={css.scrubber}>
      <input type="range" min={from} max={through - 1} step="1" value={time}
        onChange={e=>setTime(e.target.valueAsNumber)}
        onKeyDown={e=>{
          if (['ArrowLeft','ArrowDown','ArrowRight','ArrowUp'].includes(e.key)) {
            e.preventDefault();
            const step = e.shiftKey ? 60000 : 1000;
            setTime(t=>Math.max(from, Math.min(through-1,t + (['ArrowLeft','ArrowDown'].includes(e.key) ? -step : step))));
          }
        }}
        aria-label="Inspect CH1 and KE2 by time" aria-valuetext={valueText} />
      <output>{times.clock(time)} · Pump {time < on ? 'Off' : 'On'}</output>
    </div>
    <small className={css.hint}>Nearest readings within 10 seconds. Gaps show missing or invalid data.</small>
  </div>;
}
