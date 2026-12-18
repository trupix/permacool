'use client';

import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, History } from 'lucide-react';
import { HISTORY_SPAN, targetLabel, TRACE_SPAN, type PumpSession, type SessionIndex, type SessionTrace } from '@/lib/equipment/pump-sessions';
import { PumpChart } from './pump-chart';
import styles from './golddrop-sessions.module.css';

function useHistory<T>(query: string, refresh = false) {
  const [result, setResult] = useState<{ query: string; data?: T; error?: boolean }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!refresh) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') setRetry(n => n + 1);
    }, 300000);
    return () => window.clearInterval(timer);
  }, [refresh]);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/sites/site-golddrop/pump-sessions' + query, { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error('History unavailable');
        const data: T = await response.json();
        if (!controller.signal.aborted) setResult({ query, data });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult(previous => ({
          query, error: true, data: previous?.query === query ? previous.data : undefined
        }));
      });
    return () => controller.abort();
  }, [query, retry]);
  const current = result?.query === query ? result : undefined;
  return {
    data: current?.data,
    error: current?.error,
    reload: () => { setResult(undefined); setRetry(n => n + 1); }
  };
}

function duration(ms: number) {
  const seconds = Math.round(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m ${seconds % 60}s`;
}

function formatters(timeZone: string) {
  const fmt = (opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone, ...opts }).format;
  return {
    day: fmt({ month: 'short', day: 'numeric', year: 'numeric' }),
    date: fmt({ month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }),
    clock: fmt({ hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short' }),
    tick: fmt({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  };
}
type Times = ReturnType<typeof formatters>;

export function GoldDropSessions({ timezone, through }: { timezone: string; through?: string }) {
  const [open, setOpen] = useState(true);
  const [page, setPage] = useState(0);
  // Keep previous windows pinned as new events arrive or the rest of the page refreshes.
  const [anchor, setAnchor] = useState(through ? Date.parse(through) : 0);
  const cutoff = anchor ? anchor - page * HISTORY_SPAN : 0;
  const times = useMemo(() => formatters(timezone), [timezone]);
  const history = useHistory<SessionIndex>(cutoff ? '?through=' + cutoff : '', !cutoff && open);
  const data = history.data;
  return <section className={`panel ${styles.shell}`} aria-label="GoldDrop session history">
    <header className={styles.header}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={styles.title}>
        <History size={20} />
        <span>Session history <small>Liquid pump · Channel 10</small></span>
        <ChevronDown size={17} style={{ transform: open ? undefined : 'rotate(-90deg)' }} />
      </button>
      {open && data && <div className={styles.pager}>
        <button type="button" aria-label="Older 30 days" disabled={!data.older}
          onClick={() => { if (!anchor) setAnchor(data.through); setPage(page + 1); }}><ChevronLeft size={16}/></button>
        <span>{times.day(data.from)} – {times.day(data.through)}</span>
        <button type="button" aria-label="Newer 30 days" disabled={!page}
          onClick={() => { if (page === 1 && !through) setAnchor(0); setPage(page - 1); }}><ChevronRight size={16}/></button>
      </div>}
    </header>
      {open && data && history.error && <div className={styles.notice} role="status">Refresh failed. Showing the previous session list.</div>}
      {open && (!data ? <div className={styles.notice} role="status">{history.error ?
      <>Session history unavailable. <button type="button" onClick={history.reload}>Try again</button></> :
      'Finding completed pump sessions…'}</div> :
      <SessionBrowser key={page} index={data} times={times} />)}
  </section>;
}

function SessionBrowser({ index, times }: { index: SessionIndex; times: Times }) {
  const [filter, setFilter] = useState('All');
  const [chosen, setChosen] = useState<number>();
  const counts = new Map<string, number>([['All', index.sessions.length]]);
  for (const session of index.sessions) {
    const group = targetLabel(session.targets);
    counts.set(group, (counts.get(group) ?? 0) + 1);
  }
  const groupFilter = counts.has(filter) ? filter : 'All';
  const sessions = index.sessions.filter(s => groupFilter === 'All' || groupFilter === targetLabel(s.targets));
  const current = sessions.find(s => s.end === chosen) ?? sessions[0];
  if (!current) return <p className={styles.notice}>No complete pump sessions ended in this window.</p>;
  const pick = (s: PumpSession) => setChosen(s.end);
  return <>
    <div className={styles.groups} role="group" aria-label="Group sessions by temperature setpoint">
      <strong>CH1 setpoint</strong>
      {[...counts].map(([group, count]) => <button key={group} type="button" aria-pressed={groupFilter === group}
        onClick={() => { setFilter(group); setChosen(undefined); }}>{group} <span>{count}</span></button>)}
    </div>
    <div className={styles.body}>
      <div className={styles.menu}>
        <div key={groupFilter} className={styles.list} aria-label="Sessions by pump off time" role="group">
          {sessions.map(s => <button type="button" key={s.end} onClick={() => pick(s)} aria-pressed={current === s}>
            <span>{times.date(s.start)} <b>{targetLabel(s.targets)}</b></span>
            <small>Off {duration(s.on - s.start)} · On {duration(s.end - s.on)}</small>
          </button>)}
        </div>
        <select className={styles.select} aria-label="Choose a pump session" value={current.end} onChange={e=>setChosen(Number(e.target.value))}>
          {sessions.map(s => <option key={s.end} value={s.end}>{times.date(s.start)} · {targetLabel(s.targets)}</option>)}
        </select>
      </div>
      <SessionDetail key={current.end} session={current} times={times} pin={() => pick(current)} />
    </div>
    <footer className={styles.note}>Completed Off → On → Off commands, grouped by setpoints recorded at pump changes and intervening CH1 events. Times are local to GoldDrop. A command does not confirm flow.
      {index.repeated > 0 && ` ${index.repeated} repeated commands detected; ambiguous runs excluded.`}
    </footer>
  </>;
}

function SessionDetail({ session, times, pin }: { session: PumpSession; times: Times; pin: () => void }) {
  const { start, on, end, targets } = session;
  const parts = Math.ceil((end - start) / TRACE_SPAN);
  const [part, setPart] = useState(Math.floor((on - start) / TRACE_SPAN));
  const { data, error, reload } = useHistory<SessionTrace>(`?end=${end}&part=${part}`);
  const observed = [...new Set([...targets, ...(data?.targets ?? [])])];
  return <div className={styles.detail} onPointerDown={pin} onKeyDown={pin}>
    <div className={styles.summary}>
      <strong>{times.date(start)} – {times.day(start) === times.day(end) ? times.clock(end) : times.date(end)}</strong>
      <span>{observed.length > 1 ? 'Changed · ' + observed.map(t => t + '°F').join(' / ') : targetLabel(observed)}</span>
    </div>
    <div className={styles.phases}>
      <span>Pump Off <b>{duration(on - start)}</b></span>
      <span>Pump On <b>{duration(end - on)}</b></span>
      <span>On at <b>{times.clock(on)}</b></span>
    </div>
    {parts > 1 && <div className={styles.pager}>
      <button type="button" aria-label="Earlier readings" disabled={part === 0} onClick={()=>setPart(part - 1)}><ChevronLeft size={16}/></button>
      {times.date(start + part * TRACE_SPAN)} · Part {part + 1} of {parts}
      <button type="button" aria-label="Later readings" disabled={part + 1 >= parts} onClick={()=>setPart(part + 1)}><ChevronRight size={16}/></button>
    </div>}
    {data ? <PumpChart key={data.from} trace={data} on={on} times={times} /> :
      <div role="status" className={styles.loading}>{error ? <>Readings unavailable. <button type="button" onClick={reload}>Try again</button></> : 'Loading CH1 and KE2 readings…'}</div>}
  </div>;
}
