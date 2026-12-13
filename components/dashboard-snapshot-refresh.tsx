'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

export function DashboardSnapshotRefresh({ capturedAt, nextRefreshAt }: { capturedAt: number; nextRefreshAt: number }) {
  const router = useRouter();
  const [local, setLocal] = useState(false);
  useEffect(() => { setLocal(true); }, []);
  useEffect(() => {
    const timer = setTimeout(() => router.refresh(), Math.max(1000, nextRefreshAt - Date.now() + 500));
    return () => clearTimeout(timer);
  }, [nextRefreshAt, router]);
  const captured = new Date(capturedAt);
  return <p className="page-copy">Saved telemetry summary · updates every 10 minutes · last updated <time dateTime={captured.toISOString()}>{local
    ? captured.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short' })
    : captured.toISOString().slice(11, 19) + ' UTC'}</time></p>;
}
