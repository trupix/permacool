import Link from 'next/link';
import { CheckCircle2, CircleAlert, LucideClock3 } from 'lucide-react';
import { MetricCard } from '@/components/metric-card';
import { SectionCard } from '@/components/section-card';
import { db } from '@/lib/db';
import { database } from '@/server/golddrop-archive/worker.cjs';
import { goldDropStatus } from '@/server/lab-archive/status.cjs';
import styles from './plc-operations.module.css';

const number = new Intl.NumberFormat('en-US');
const date = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles',
  month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });

export async function GoldDropArchive() {
  const status = await goldDropStatus(database(db)).catch(() => null);
  if (!status) return <SectionCard title="GoldDrop archive unavailable" eyebrow="Verification incomplete">
    <p className={styles.failure} role="alert"><CircleAlert size={16} /> The archive index could not be verified against the source readings. No coverage is assumed.</p>
  </SectionCard>;

  const { pilot, parts, configured, enrolled, copyGate } = status;
  const eligible = configured && enrolled && copyGate;
  return <>
    <SectionCard title="GoldDrop telemetry archive" eyebrow="EPIC-01 · Recovery test"
      action={<Link className={styles.resource} href="/dashboard/telemetry-flow">Telemetry Flow →</Link>}>
      {pilot ? <>
        <div className={styles.sync}>
          <strong className={styles.archiveTitle}><CheckCircle2 size={18} aria-hidden="true" /> Recovered readings match the source</strong>
          <p>{date.formatRange(new Date(pilot.start), new Date(pilot.end))} · Historical test window</p>
          <small>Drive recovery verified {date.format(new Date(pilot.verifiedAt))}. This page checks the saved index against the original database readings, not the current Drive file.</small>
        </div>
        <div className={styles.archiveGrid}>
          <MetricCard label="Readings restored" value={number.format(pilot.points)} detail={pilot.records ? number.format(pilot.records) + ' additional records' : 'From the existing telemetry feed'} />
          <MetricCard label="Index keys" value={number.format(pilot.keys)} detail="Readings remain individually identifiable" />
          <MetricCard label="Drive file" value={number.format(pilot.bytes) + ' B'} detail="Compressed recovery copy" />
        </div>
      </> : <p>No verified recovery test is on record for this device.</p>}
    </SectionCard>
    <SectionCard title="Ongoing coverage" eyebrow="Separate from the recovery test">
      <p className={styles.archiveTitle}><LucideClock3 size={17} aria-hidden="true" />
        {eligible ? 'Configured for copy-only runs' : 'Automatic copies are off'}</p>
      <dl className={styles.archiveList}>
        <div><dt>Website access to Drive</dt><dd>{configured ? 'Credentials configured' : 'Authorization required'}</dd></div>
        <div><dt>GoldDrop enrollment</dt><dd>{enrolled ? 'Enabled' : 'Not enabled'}</dd></div>
        <div><dt>Verified archive files</dt><dd>{number.format(parts)} · excludes recovery tests</dd></div>
      </dl>
      <p className="page-copy">The recovery test does not mark any history as archived. Opening this page never copies or removes readings.</p>
    </SectionCard>
  </>;
}
