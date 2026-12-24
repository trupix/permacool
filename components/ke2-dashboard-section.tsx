'use client';

import { useEffect, useState } from 'react';
import { Activity, CircleAlert, Gauge, Power } from 'lucide-react';
import { readKe2Telemetry, type Ke2Point } from '@/lib/equipment/ke2-telemetry';
import type { SuctionProfile } from '@/lib/equipment/suction';
import styles from './ke2-dashboard-section.module.css';

export function Ke2DashboardSection({ points, fetchFailed, circuit }: {
  points: Ke2Point[]; fetchFailed: boolean; circuit?: SuctionProfile;
}) {
  const id = circuit ? 'ke2-' + circuit.channel.toLowerCase() : 'ke2';
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (circuit && window.location.hash === '#' + id) document.getElementById(id)?.scrollIntoView();
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [circuit, id]);
  const state = readKe2Telemetry(points, now, fetchFailed, circuit);
  return (
    <section className={styles.section} id={id} aria-labelledby={id + '-title'}>
      <header className={styles.header}>
        <div className={styles.identity}><span className={styles.icon}><Gauge size={26} /></span><div>
          <p className={styles.eyebrow}>{circuit ? 'REFRIGERATION CONTROL · KE2 ' + circuit.ke2Address : 'REFRIGERATION CONTROL'}</p>
          <h2 id={id + '-title'}>{circuit ? circuit.channel + ' · ' : ''}KE2 Temp + Valve</h2>
          <p className={styles.subtitle}>
            {state.resting ? 'Resting · readings every 60 s · uploads every 125 s' : 'Dashboard refresh every 15 seconds'}
          </p>
        </div></div>
        <div className={styles.statuses}>
          <span className={`${styles.badge} ${state.connected ? styles.connected : ''}`}><Activity size={15} />{state.communication}</span>
          <span className={`${styles.badge} ${state.externalOff ? styles.off : ''}`}><Power size={15} />{state.controller}</span>
          <span className={styles.badge}>Fahrenheit</span>
        </div>
      </header>
      {state.externalOff && <p className={styles.external}>{circuit
        ? 'KE2 reports System Off. Communication remains connected.'
        : 'External system off from channel 3. Communication remains connected.'}</p>}
      <div className={styles.metrics}>
        {state.metrics.map(metric => <article className={styles.metric} key={metric.key}>
          <h3>{metric.label}</h3><div className={styles.value}>{metric.value === null ? '—' : metric.value.toFixed(1)}</div>
          <span className={styles.unit}>{metric.unit}</span>
          <small>{metric.value === null ? metric.unavailable :
            metric.key === 'valve_position' && state.manualValve ? 'Manual valve position' :
            circuit && metric.key === 'suction_pressure' ? 'Plate · KE2' : 'KE2 reading'}</small>
        </article>)}
      </div>
      <footer className={styles.footer}>
        <div className={styles.alarms}><CircleAlert size={17} /><div><strong>Alarms</strong>
          {!state.alarmsKnown ? <span>Unknown — awaiting verified readings</span> : state.alarms.length ?
            <ul>{state.alarms.map(alarm => <li key={alarm}>{alarm}</li>)}</ul> : <span>No active alarms</span>}
        </div></div>
        {state.mode && <span className={styles.updated}>KE2 mode · {state.mode}</span>}
        <span className={styles.updated}>{state.observedAt === null ? 'Waiting for the first update' : now === 0 ? 'Checking latest update' :
          `Last observed ${new Date(state.observedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit',
            ...(circuit && { timeZone: circuit.timeZone, timeZoneName: 'short' }) })}`}</span>
      </footer>
    </section>
  );
}
