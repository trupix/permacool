'use client';

import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { suctionIsCurrent, suctionMinutes, type SuctionProfile } from '@/lib/equipment/suction';
import { SuctionChart } from './suction-chart';
import { useSuctionHistory } from './use-suction-history';
import styles from './suction.module.css';

type Props = { profile: SuctionProfile };
const labels = ['15 min', '1 hr', '8 hr', '24 hr'];
function number(value?: number | null, signed = false) {
  if (value == null) return '—';
  const rounded = Number(value.toFixed(2));
  return (signed && rounded > 0 ? '+' : '') + rounded.toFixed(2);
}

export function SuctionHistoryPanel({ profile }: Props) {
  const [minutes, setMinutes] = useState(15);
  const [end, setEnd] = useState<number | null>(null);
  const [at, setAt] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  const { history, failed, retry } = useSuctionHistory(profile, minutes, end);
  const id = 'suction-' + profile.channel.toLowerCase();
  useEffect(() => {
    if (window.location.hash === '#' + id) document.getElementById(id)?.scrollIntoView();
  }, [id]);
  useEffect(() => {
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(id);
  }, []);
  const duration = minutes * 60_000;
  const through = end ?? history?.through ?? 0;
  const from = through - duration;
  const rows = history?.readings ?? [];
  const current = rows.at(-1);
  const fresh = suctionIsCurrent(current, now, profile, failed);
  const picked = at === null ? -1 : rows.findIndex(r => r.at === at);
  const reviewing = end !== null || picked >= 0;
  const selected = picked >= 0 ? rows[picked] : end !== null || fresh ? current : undefined;
  const status = reviewing ? 'History' : failed ? 'Live unavailable' : !current ?
    history ? 'Waiting for readings' : 'Checking' : !fresh ? 'Stale' :
    current.delta !== null ? 'Live' : 'Pair incomplete';
  const clock = useMemo(() => new Intl.DateTimeFormat('en-US', {
    timeZone: profile.timeZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    second: '2-digit', timeZoneName: 'short'
  }), [profile.timeZone]);
  const track = { rows, from, through, cadence: profile.cadenceMs, selected };
  function page(value: number | null) { setAt(null); setEnd(value); }
  const tick = useMemo(() => new Intl.DateTimeFormat('en-US', {
    timeZone: profile.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }), [profile.timeZone]);
  const legend = [
    ['plate', 'Plate · KE2', number(selected?.plate), 'psig'],
    ['roof', 'Condenser · Opto 22', selected?.simulated ? 'Simulated' : number(selected?.roof), 'psig'],
    ['delta', 'Plate − condenser', number(selected?.delta, true), 'psi']
  ];
  return <section id={id} className={styles.panel} aria-labelledby={id + '-channel ' + id + '-title'}>
    <header className={styles.header}>
      <div><p id={id + '-channel'} className={styles.kicker}>LOW PRESSURE · {profile.channel}</p>
        <h2 id={id + '-title'}>Suction pressure</h2></div>
      <div className={styles.ranges} role="group" aria-label="History window">
        {suctionMinutes.map((m, i) => <button key={m} type="button" aria-pressed={minutes === m}
          onClick={() => { setAt(null); setMinutes(m); }}>{labels[i]}</button>)}
      </div>
    </header>
    <div className={styles.nav}>
      <button type="button" aria-label="Earlier window" disabled={!through} onClick={() => page(from)}><ChevronLeft size={17} /></button>
      <span>{through ? clock.format(from) + ' – ' + clock.format(through) : 'Loading history…'}</span>
      <button type="button" aria-label="Later window" disabled={end === null}
        onClick={() => page(through + duration >= Date.now() - 60_000 ? null : through + duration)}><ChevronRight size={17} /></button>
      {reviewing ? <button type="button" onClick={() => page(null)}>Back to live</button> : null}
    </div>
    <div className={styles.cards}>
      {legend.map(([field, label, value, unit]) => <div className={styles[field]} key={field}>
        <span><i />{label}</span>
        <strong>{value}</strong>{value !== 'Simulated' ? <small>{unit}</small> : null}
      </div>)}
    </div>
    <div className={styles.stamp}>
      <b className={status === 'Live' ? styles.good : undefined}>{status}</b>
      {selected ? clock.format(selected.at) : current ? 'Last recorded ' + clock.format(current.at) : ''}
    </div>
    {failed ? <p role="alert">Saved history unavailable. <button type="button" onClick={retry}>Retry</button></p> : null}
    {history || rows.length || failed ?
      <div className={styles.graphs} onPointerMove={e => {
        if (!rows.length || e.pointerType === 'touch') return;
        const rect = e.currentTarget.getBoundingClientRect();
        const t = from + duration * (e.clientX - rect.left - 54) / (rect.width - 54);
        const nearest = rows.reduce((a, b) => Math.abs(a.at - t) < Math.abs(b.at - t) ? a : b);
        setAt(Math.abs(nearest.at - t) <= Math.max(profile.cadenceMs, duration * .01) ? nearest.at : null);
      }} onPointerLeave={() => setAt(null)}>
        <SuctionChart {...track} />
        <SuctionChart {...track} delta />
      </div> : <p>Loading saved readings…</p>}
    {through ? <div className={styles.axis}>{[0, 1, 2, 3, 4].map(i => <span key={i}>{tick.format(from + duration * i / 4)}</span>)}</div> : null}
    {rows.length > 1 ? <div className={styles.slider}><input className={styles.scrub} type="range" aria-label="Inspect a saved pressure reading"
      min={0} max={rows.length - 1} value={picked < 0 ? rows.length - 1 : picked}
      aria-valuetext={selected ? clock.format(selected.at) + ': ' + legend.map(([, label, value, unit]) => label + ' ' + value + ' ' + unit).join(', ') : 'No current reading'}
      onChange={e => setAt(rows[Number(e.currentTarget.value)].at)} /></div> : null}
    <footer className={styles.caption}>
      <span>Plate and rooftop condenser · {profile.cadenceMs / 1000} s scans · gaps mean no valid sample</span>
      <span>{rows.filter(r => r.delta !== null).length.toLocaleString('en-US')} matched</span>
    </footer>
  </section>;
}
