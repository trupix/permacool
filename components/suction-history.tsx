'use client';

import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { suctionIsCurrent, suctionMinutes, type SuctionProfile } from '@/lib/equipment/suction';
import { nearestReading, type Track } from '@/lib/equipment/ke2-chart';
import { SuctionChart, describeReading } from './suction-chart';
import { useSuctionHistory } from './use-suction-history';
import styles from './suction.module.css';

type Props = { profile: SuctionProfile };
const labels = ['15 min', '1 hr', '8 hr', '24 hr'];
const pressures: Track[] = ['pressure', 'difference'];
const allTracks: Track[] = [...pressures, 'temperature', 'heat', 'opening'];

export function SuctionHistoryPanel({ profile }: Props) {
  const [minutes, setMinutes] = useState(15);
  const [end, setEnd] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [pinned, setPinned] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  const { history, failed, retry } = useSuctionHistory(profile, minutes, end);
  const id = 'suction-' + profile.channel.toLowerCase();
  useEffect(() => {
    if (window.location.hash !== '#' + id) return;
    const panel = document.getElementById(id);
    if (!panel?.parentElement) return;
    // Earlier live cards can resize as their data arrives. Follow the deep
    // link during initial layout only, and give up as soon as the user moves.
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'hashchange'];
    const observer = new ResizeObserver(() => {
      if (window.location.hash === '#' + id) panel.scrollIntoView({ behavior: 'instant' });
    });
    const deadline = window.setTimeout(stop, 2500);
    function stop() {
      observer.disconnect();
      window.clearTimeout(deadline);
      for (const event of events) window.removeEventListener(event, stop);
    }
    for (const event of events) window.addEventListener(event, stop, { passive: true });
    observer.observe(panel.parentElement);
    return stop;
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
  const at = pinned ?? hover;
  const picked = at === null ? -1 : rows.findIndex(r => r.at === at);
  const gap = at !== null && picked < 0;
  const cursor = at !== null && at >= from && at <= through ? at : undefined;
  const channelTracks = profile.ke2Address ? allTracks : pressures;
  const selected = at !== null ? rows[picked] : end !== null || fresh ? current : undefined;
  const status = gap ? cursor === undefined ? 'Outside window' : 'No sample' :
    end !== null || picked >= 0 ? 'History' : failed ? 'Live unavailable' : !current ?
    history ? 'Waiting for readings' : 'Checking' : !fresh ? 'Stale' :
    current.delta !== null ? 'Live' : 'Pair incomplete';
  const clock = useMemo(() => new Intl.DateTimeFormat('en-US', {
    timeZone: profile.timeZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    second: '2-digit', timeZoneName: 'short'
  }), [profile.timeZone]);
  function inspect(time: number | null, pin: boolean) {
    if (pin) { setHover(null); setPinned(time); }
    else if (pinned === null) setHover(time);
  }
  function page(value: number | null) { inspect(null, true); setEnd(value); }
  const tick = useMemo(() => new Intl.DateTimeFormat('en-US', {
    timeZone: profile.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }), [profile.timeZone]);

  return <section id={id} className={styles.panel} aria-labelledby={id + '-channel ' + id + '-title'}>
    <header className={styles.header}>
      <div><p id={id + '-channel'} className={styles.kicker}>{profile.channel}{profile.ke2Address && ' · KE2 ' + profile.ke2Address}</p>
        <h2 id={id + '-title'}>{profile.ke2Address ? 'KE2 trends' : 'Suction pressure'}</h2></div>
      <div className={styles.ranges} role="group" aria-label="History window">
        {suctionMinutes.map((m, i) => <button key={m} type="button" aria-pressed={minutes === m}
          onClick={() => { inspect(null, true); setMinutes(m); }}>{labels[i]}</button>)}
      </div>
    </header>
    <div className={styles.nav}>
      <button type="button" aria-label="Earlier window" disabled={!through} onClick={() => page(from)}><ChevronLeft size={17} /></button>
      <span>{through ? clock.format(from) + ' – ' + clock.format(through) : 'Loading history…'}</span>
      <button type="button" aria-label="Later window" disabled={end === null}
        onClick={() => page(through + duration >= Date.now() - 60_000 ? null : through + duration)}><ChevronRight size={17} /></button>
      {end !== null || pinned !== null ? <button type="button" onClick={() => page(null)}>Back to live</button> : null}
    </div>
    <div className={styles.stamp}>
      <b className={status === 'Live' ? styles.good : undefined}>{status}</b>
      {at !== null ? clock.format(at) : selected ? clock.format(selected.at) : current ? 'Last recorded ' + clock.format(current.at) : ''}
      {selected?.ke2?.mode && <span>KE2 · {selected.ke2.mode}</span>}
    </div>
    {failed ? <p role="alert">Saved history unavailable. <button type="button" onClick={retry}>Retry</button></p> : null}
    {/* Reserve CH1's graph space even on first load so it cannot displace a direct CH2 link. */}
    <div aria-busy={!history && !failed}>
      {channelTracks.map(track => <SuctionChart key={track} track={track}
        rows={rows} from={from} through={through} cadence={profile.cadenceMs} loading={!history && !failed}
        selected={selected} cursor={cursor ?? selected?.at} inspect={inspect} />)}
    </div>
    <div className={styles.axis}>{through ? [0, 1, 2, 3, 4].map(i => <span key={i}
      style={{ left: i * 25 + '%' }}>{tick.format(from + duration * i / 4)}</span>) : null}</div>
    <div className={styles.slider}>{rows.length > 1 ? <input className={styles.scrub} type="range" aria-label={'Inspect a saved ' + profile.channel + ' reading'}
      min={from} max={through} step={1} value={at ?? current?.at ?? through}
      aria-valuetext={selected ? clock.format(selected.at) + ': ' + describeReading(selected, channelTracks) :
        gap ? status + ' · ' + clock.format(at) : 'No current reading'}
      onKeyDown={e => {
        const direction = ['ArrowLeft', 'ArrowDown'].includes(e.key) ? -1 : ['ArrowRight', 'ArrowUp'].includes(e.key) ? 1 : 0;
        if (!direction) return;
        e.preventDefault();
        const afterGap = rows.findIndex(row => row.at > (at ?? through));
        const next = gap ? (afterGap < 0 ? rows.length : afterGap) + (direction < 0 ? -1 : 0)
          : (picked < 0 ? rows.length - 1 : picked) + direction;
        inspect(rows[Math.max(0, Math.min(next, rows.length - 1))].at, true);
      }}
      onChange={e => {
        const time = Number(e.currentTarget.value);
        inspect(nearestReading(rows, time, profile.cadenceMs * .75) ?? time, true);
      }} /> : null}</div>
    <footer className={styles.caption}>
      <span>Select a point to compare all readings · {profile.cadenceMs / 1000} s scans · gaps mean no valid sample</span>
      <span>{rows.filter(r => r.delta !== null).length.toLocaleString('en-US')} matched pressures</span>
    </footer>
  </section>;
}
