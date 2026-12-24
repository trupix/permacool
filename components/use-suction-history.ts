'use client';

import { useEffect, useMemo, useState } from 'react';
import { mergeSuction, type SuctionHistory, type SuctionProfile } from '@/lib/equipment/suction';

// Latest-value rows lack a batch ID. Use only committed samples, including for
// the live tail. One minute of captures per refresh, shared by all tracks.
export function useSuctionHistory(profile: SuctionProfile, minutes: number, end: number | null) {
  const { siteId, channel, cadenceMs, ke2Address } = profile;
  const windowId = [siteId, channel, ke2Address, minutes, end].join(':');
  const [history, setHistory] = useState<SuctionHistory & { id: string }>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true, loading = false, last = 0, reconciled = 0;
    let request: AbortController | undefined;
    setFailed(false);
    async function load() {
      if (loading || document.hidden) return;
      loading = true;
      const abort = new AbortController();
      request = abort;
      const timeout = window.setTimeout(() => abort.abort(), 12000);
      const age = Date.now() - last;
      const recent = end === null && last > 0 && age >= 0 && age < 14 * 60_000;
      const tail = recent && age < 45_000 && Date.now() - reconciled < 5 * 60_000;
      const query = new URLSearchParams({ channel, minutes: String(tail ? 1 : recent ? 15 : minutes) });
      if (ke2Address) query.set('ke2', '1');
      if (end !== null) query.set('through', String(end));
      try {
        const res = await fetch('/api/sites/' + encodeURIComponent(siteId) + '/suction?' + query,
          { cache: 'no-store', signal: abort.signal });
        if (!res.ok) throw new Error('History unavailable');
        const body: SuctionHistory = await res.json();
        if (!Array.isArray(body.readings) || !Number.isSafeInteger(body.through)) throw new Error('Invalid history');
        if (!active) return;
        last = body.through;
        if (!tail) reconciled = last;
        const from = body.through - minutes * 60_000;
        setHistory(old => ({
          id: windowId, from, through: body.through,
          readings: recent && old?.id === windowId
            ? mergeSuction(old.readings.filter(r => r.at < body.from), body.readings, from, body.through) : body.readings
        }));
        setFailed(false);
      } catch {
        if (active) setFailed(true);
      } finally {
        window.clearTimeout(timeout);
        loading = false;
      }
    }
    void load();
    const interval = end === null ? window.setInterval(load, cadenceMs) : undefined;
    document.addEventListener('visibilitychange', load);
    return () => {
      active = false;
      request?.abort();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', load);
    };
  }, [siteId, channel, minutes, end, retry, windowId, cadenceMs, ke2Address]);
  return useMemo(() => ({
    history: history?.id === windowId ? history : undefined,
    failed, retry: () => setRetry(i => i + 1)
  }), [history, failed, windowId]);
}
