import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Activity, ArrowLeft, Zap } from 'lucide-react';
import { requireUser } from '@/lib/auth';
import { canAccessPlcOperations } from '@/lib/plc-operations-access';
import { isSupabaseAuthEnabled } from '@/lib/env';
import { FlowGuide } from './flow-guide';
import './flow.css';

export const metadata: Metadata = {title: 'Telemetry Flow'};

export default async function TelemetryFlowPage() {
  if (process.env.NODE_ENV === 'production' && !isSupabaseAuthEnabled()) notFound();
  const user = await requireUser();
  if (!canAccessPlcOperations(user)) notFound();

  const panels = [
    <div key="0">
    <div className="gd-pair"><h3>System on · simulated first upload</h3><span className="text-small text-muted">Dec 16, 2026 · UTC</span></div>
    <div className="gd-key text-small"><span><i className="gd-k1"></i> CH1 butane</span><span><i className="gd-k2"></i> KE2 refrigerant</span><span>Pump command: On · Ch 10</span></div>
    <table className="table table-sm gd-test">
      <thead><tr><th>Read time</th><th className="text-end">CH1<br/>°F</th><th className="text-end">Suction<br/>psig</th><th className="text-end gd-temp">Suction<br/>°F</th><th className="text-end gd-only-wide">Saturation<br/>°F</th><th className="text-end gd-only-wide">Superheat<br/>°F</th><th className="text-end">Valve<br/>%</th></tr></thead>
      <tbody>{['00.636','03.680','06.673','09.659','12.651'].map((time,i) =>
        <tr key={time}>
          <td className="gd-lab">09:20:{time}</td>
          <td className="text-end gd-stamp">−32.0</td>
          <td className="text-end">{i ? '5.8' : '—'}</td>
          <td className="text-end gd-temp">{i ? '−32.0' : '—'}</td>
          <td className="text-end gd-only-wide">{i ? '−37.4' : '—'}</td>
          <td className="text-end gd-only-wide">{i ? '5.4' : '—'}</td>
          <td className="text-end">{i ? '24.4' : '—'}</td>
        </tr>)}</tbody>
    </table>
    <div className="gd-meta"><span>— KE2 pending until its read counter advances</span><span className="gd-only-small">Valid samples: suction −32 °F · saturation −37.4 °F · superheat 5.4 °F</span></div>
    <div className="text-small text-muted">5 individual timestamps · 221 numeric values · 24 withheld fields</div>
  </div>,
    <div key="1">
    <div className="gd-pair"><h3>Inside one snapshot</h3><span className="gd-tag">9 chiller fields + 40 KE2 fields</span></div>
    <dl className="gd-facts">
      <div><dt>CH1 readings</dt><dd>Butane temperature &amp; setpoint in °F · high &amp; low pressure in psi</dd></div>
      <div><dt>Operating state</dt><dd>System On · chiller run command · high-pressure stop · compressor runtime · channel 10 pump command, not motor feedback</dd></div>
      <div><dt>KE2 measurements</dt><dd>Suction pressure &amp; temperature · saturation temperature · superheat · valve position</dd></div>
      <div><dt>35 KE2 support fields</dt><dd>Reading validity · status · read sequence · error count · time · alarm mask &amp; 12 alarm flags</dd></div>
      <div><dt>Read path</dt><dd>Existing PAC tables: diagnostics → live values → raw data → reverse check. No second Modbus poller.</dd></div>
      <div><dt>Consistency</dt><dd>2.5 s collection limit · one retry for a mismatched set if time permits · advancing sequence &amp; verified °F required</dd></div>
      <div><dt>Invalid reading</dt><dd>Quality flag + empty value, never a substitute zero. A pressure fault also withholds superheat and saturation.</dd></div>
      <div><dt>Sample time</dt><dd>UTC at end of each sequential read, not the upload time or a simultaneous hardware scan</dd></div>
      <div><dt>Mode selection</dt><dd>S2 plan: PAC notifies Node-RED when the system or pump command changes. Unknown or stale state → fast sampling. Compressor cycling ≠ system off.</dd></div>
    </dl>
  </div>,
    <div key="2">
    <h3>When can Node-RED clear a reading?</h3>
    <dl className="gd-facts">
      <div><dt>1 · Record locally</dt><dd>SQLite on the EPIC · unique record ID · session · sequence · UTC time · value, unit, source &amp; quality per field</dd></div>
      <div><dt>2 · Send outward</dt><dd>HTTPS POST · GoldDrop-only credential · no VPN required<br/><span className="gd-lab">perma.cool/api/ingest/queue</span></dd></div>
      <div><dt>3 · Check the batch</dt><dd>Device &amp; site match · batch fingerprint · field names, units, timestamps &amp; quality · 2 MiB receiver limit</dd></div>
      <div><dt>4 · Commit together</dt><dd>Full quality history + valid numeric readings + latest state. A late sample fills history without replacing a newer reading.</dd></div>
      <div><dt>5 · Confirm receipt</dt><dd>HTTP 200 + saved confirmation + matching device, batch ID and ordered record IDs → remove only those local records</dd></div>
      <div><dt>No valid receipt</dt><dd>Keep records · 22 s request timeout · retry no sooner than 15 s after failure · one request at a time</dd></div>
      <div><dt>Lost reply</dt><dd>Same ID &amp; content → acknowledged once more, stored once. Same ID with different content → reject the batch.</dd></div>
      <div><dt>Storage limit</dt><dd>200 MB queue database · 500 MB total budget · 1 GB free-space reserve. Full storage can interrupt recording.</dd></div>
      <div><dt>Bench estimate</dt><dd>600 active samples ≈ 5 MB · about 20 h without uploads, excluding extra events. EPIC durability not verified.</dd></div>
    </dl>
  </div>,
    <div key="3">
    <h3>Two routes into the timeline</h3>
    <div className="gd-section"><Activity size={16}/> Existing website processing</div>
    <dl className="gd-facts">
      <div><dt>Current feed</dt><dd>System On / Off · compressor start / stop · reached temperature · pump command changes · shutdown events</dd></div>
      <div><dt>Weather source</dt><dd>Website collection every 5 min · outdoor temperature, humidity, dew point &amp; wet bulb when available</dd></div>
      <div><dt>Event match</dt><dd>Newest saved observation for that site at or before the event, up to 90 min old. No future weather.</dd></div>
      <div><dt>Missing match</dt><dd>Event stays saved · weather catch-up every 15 min · no invented temperatures</dd></div>
    </dl>
    <div className="gd-section"><Zap size={16}/> New queue · source connections pending</div>
    <dl className="gd-facts">
      <div><dt>Priority records</dt><dd>Channel 10 command On / Off · alarm raised / cleared · logging gaps. GoldDrop S2 (offline test): PAC sends changes to the local collector even in System Off. Each change triggers a snapshot. A repeated message or upload keeps the same event.</dd></div>
      <div><dt>Alarm types</dt><dd>High-pressure stop · pump-off timeout · required sensor invalid · required I/O lost</dd></div>
      <div><dt>Delivery</dt><dd>Immediate attempt when available, subject to retry delay · save event first, then attach weather</dd></div>
      <div><dt>Cutover rule</dt><dd>One source per event type. The queue alone does not recreate compressor cycles or site status.</dd></div>
    </dl>
  </div>,
    <div key="4">
    <div className="gd-pair"><h3>Deployment record</h3><span className="text-small text-muted">Dec 21, 2026 UTC · dashboard #125</span></div>
    <dl className="gd-facts">
      <div><dt>Dec 21 · website only</dt><dd>All six connection checks passed on Live and Connectivity. CH1 and KE2 readings refreshed after 15 seconds. The new receiver stayed locked.</dd></div>
      <div><dt>Controller update pending</dt><dd>PAC S2, the RC6 collector and the replacement health sender are offline candidates. GoldDrop still uses the existing uploader.</dd></div>
      <div><dt>Dec 16 · #119 baseline</dt><dd>Original uploader → <span className="gd-lab">/api/ingest/telemetry</span> · 43 of 43 uploads saved · 466 history rows. Private queue tables deployed with the new receiver locked.</dd></div>
      <div><dt>Dec 16 · weather</dt><dd>20 of 20 recent GoldDrop events matched · 7 site snapshots across the fleet after release · no new GoldDrop event observed during that check</dd></div>
      <div><dt>Tested locally</dt><dd>Two five-sample uploads 15.03 s apart · reverse arrival &amp; duplicate replay passed · invalid quality rejected</dd></div>
      <div><dt>EPIC checks left</dt><dd>Confirm PAC mappings, read duration, SQLite availability, persistent storage, restart behavior &amp; flash writes</dd></div>
      <div><dt>Dec 21 · offline checks</dt><dd>49 readings · 45-second channel 10 cycle · out-of-order events and retries produce one On and one Off. These are commands, not proof of pump movement.</dd></div>
      <div><dt>Health while resting</dt><dd>Planned: heartbeat and PAC read result every 15 s · report strategy state only on a valid read · independent I/O check. Health expires after 45 s. Process readings expire at 60 s, or 215 s with verified System Off.</dd></div>
      <div><dt>Website handoff</dt><dd>Receiver stays locked. Empty or older batches leave current readings in place. Once caught up, match the value, source, unit and time. Unknown quality is not a live reading.</dd></div>
      <div><dt>Before handoff</dt><dd>Dedicated credential · capacity and archive verification · one sender per signal · approved rollback plan. Check receipts, backfill, health, cooling cycles and weather at handoff.</dd></div>
    </dl>
  </div>
  ];

  return <main className="page-stack" id="telemetry-guide">
    <header>
      <Link href="/dashboard"><ArrowLeft size={15}/> Dashboard</Link>
      <h1>Telemetry Flow</h1>
      <p className="page-copy">Follow a reading from the chiller to perma.cool. These examples use bench data and cannot operate equipment.</p>
    </header>
    <section className="gd-guide">
      <div className="gd-eyebrow">
        <svg className="gd-mark" viewBox="0 0 20 26" aria-hidden="true">
        <path d="M10 1C7 8 1 11 1 16a9 9 0 1 0 18 0C19 11 13 8 10 1Z" fill="var(--gold)" stroke="var(--ink)" strokeWidth="1.1"/>
        <path d="M10 6C9 12 4 12 4 17c0 5 7 7 9 3 2-3-3-4-3-8 5 5 5 0 0-6Z" fill="var(--paper)" stroke="var(--ink)" strokeWidth="1"/>
      </svg>
        GoldDrop · EPIC-01 · Telemetry plan
      </div>
      <div className="gd-pair">
        <h2>From the chiller to perma.cool</h2>
        <span className="gd-tag">Illustration · not live readings</span>
      </div>
      <div className="gd-intro text-small">
        <span className="gd-led">Existing feed verified · Dec 21 UTC</span>
        <span className="gd-led lock">New receiver locked · PLC unchanged</span>
      </div>
      <FlowGuide panels={panels}/>
    </section>
    <section className="panel">
      <p className="eyebrow">KE2 · Paired suction standard</p>
      <h2>One circuit, two pressure taps</h2>
      <div className="gd-notes">
        <article><h3>1 · Read</h3><p>Plate suction from KE2 and condenser suction from Opto 22. Use the same circuit and capture. Discharge pressure is separate.</p></article>
        <article><h3>2 · Save</h3><p>Node-RED reports each usable pressure in psig with its own validity. The website keeps the original readings and collection time.</p></article>
        <article><h3>3 · Compare</h3><p>Plate minus condenser in psi. A missing, simulated or invalid reading leaves a gap in the difference, not a zero or an alarm.</p></article>
      </div>
      <p className="page-copy">Royle Oil (Salinas) · CH1 (002) and CH2 (001). Each 15-second report pairs plate and rooftop pressures. The KE2 panels use the same report for superheat, suction and saturation temperatures, valve position, controller state and alarms. Missing readings stay blank. Controller On does not prove the compressor is running.</p>
      <p className="page-copy">Royle Oil current · The 15-second operating report carries CH1 and CH2 compressor amps (0–120 A) and one shared CH1 pump (0–30 A). A failed read marks that gauge unavailable. A measured 0 A stays visible.</p>
      <Link href="/sites/site-salinas#ke2-ch1">CH1 KE2 readings →</Link>
      {' · '}
      <Link href="/sites/site-salinas#suction-ch1">View CH1 KE2 trends →</Link>
      {' · '}
      <Link href="/sites/site-salinas#ke2-ch2">CH2 KE2 readings →</Link>
      {' · '}
      <Link href="/sites/site-salinas#suction-ch2">View CH2 KE2 trends →</Link>
      <p className="page-copy">KE2 trends · Select a time to compare both suction pressures, their difference, suction and saturation temperatures, superheat and valve position. Choose 15 minutes, 1, 8 or 24 hours. Gaps mark missing or invalid readings. History uses saved reports, with no extra controller polling.</p>
    </section>
    <section className="panel">
      <p className="eyebrow">GoldDrop · Historical data</p>
      <h2>Telemetry archive</h2>
      <p className="page-copy">See which readings were recovered from Google Drive and whether ongoing archiving is enabled.</p>
      <Link href="/dashboard/plc-operations?site=golddrop&section=archive">View archive verification →</Link>
    </section>
    <details className="gd-archive">
      <summary>Original monitoring plan &amp; site notes · October 2026</summary>
      <p>Earlier design goals, not a list of installed features. See Rollout above for GoldDrop’s December release.</p>
      <div className="gd-notes">
      <article><h3>Resting is operator Off</h3><p>GoldDrop plan · tested offline. System On, cycling or uncertain: read every 3 s, send every 15 s. Confirmed System Off: 60 s / 125 s. A pump command wakes a read without changing System On. The last four changes can restore event times, not missing sensor readings.</p></article>
      <article><h3>Pump gates the cooling average</h3><p>System and pump must both be commanded On. An interrupted block is excluded; stopped time is never joined to the next calculation. Commands do not prove physical flow.</p></article>
      <article><h3>History survives an outage</h3><p>Unacknowledged samples stay on the controller within the storage limit. If storage fills, new recording can stop. A separate diagnostic journal attempts to report the gap. Missing history is never invented.</p></article>
      <article><h3>Six connection checks</h3><p>VPN, PAC strategy, physical I/O presence, Node-RED, cloud delivery, and website status remain separate. Each needs its own evidence and last-checked time. Connected is green, checking or unknown is gray, and a confirmed failure is red. A planned, deliberately disconnected VPN is not an equipment fault.</p></article>
      <article><h3>Module quality: triggered checks</h3><p>The earlier plan called for checks at telemetry startup, a confirmed PLC reboot, and system Off-to-On. Verify the installed schedule per site. Combine simultaneous triggers. No continuous quality polling is planned; show the last check time and never present an old result as continuous verification. Unwired or uncommissioned channels are excluded from required-sensor faults, not replaced with fake readings.</p></article>
      <article><h3>Operating reasons and major alerts</h3><p>Planned PAC reporting supplies the actual reason for Cooling Stopped or Start Blocked to groov View and the website. Major alerts include a verified high-pressure trip, invalid required sensor, required I/O failure, unexpected strategy stop, sustained telemetry loss, and storage failure or data loss. Exact interlocks still require strategy verification; NaN alone must not be described as a proven shutdown.</p></article>
      <article><h3>Normal states are not faults</h3><p>Show commanded cooling in blue and normal waiting or cycling in green. Low Temp Cycling, Pump Start Delay, Pump Stop Countdown, and operator Off are operating states. CH1 pump, liquid pump, compressor, and solenoid commands stay distinct. A command is not physical feedback; contradictory displays must not be treated as verified equipment state.</p></article>
      <article><h3>Events and daily organization</h3><p>Record fault onset and recovery, relevant operating-state transitions, monitoring startup, confirmed controller reboot, and queue data loss. Deduplicate repeated faults. Group history by the site’s local calendar day while retaining original timestamps. Node-RED startup is not proof of PLC reboot. Telemetry DNS failures are excluded from the local event history; website delivery freshness is tracked separately.</p></article>
      <article><h3>Cooling-rate blocks</h3><p>Degrees Per Min covers 80→50, 50→30, 30→10, 10→0, 0→−10, −10→−20, −20→−30, and −30→−40 °F. Require valid, fresh temperature and eligible system/pump commands. Keep completed-block results and averages; do not join gaps or interrupted runs. Display the same results in groov View and website graphs.</p></article>
      <article><h3>On-demand VPN: future option</h3><p>Outbound authenticated HTTPS telemetry works without the VPN. A future authorized website request could be received through that outbound connection to enable remote service access. EPIC support, built-in retries, permissions, expiry, and audit logging must be verified first. No automatic reconnect or remote equipment control is enabled by this diagram.</p></article>
      <article><h3>Versioned controller library</h3><p>Track PAC strategy, Node-RED, groov configuration, and firmware versions per site. Keep before-and-after backups and installed-release records in the controller library, with copies in the approved Google Drive folder. Keep credentials protected. Website source is versioned separately in Git; a source archive is not a full controller recovery backup.</p></article>

      </div>
    <p ><strong>Northwoods — basic telemetry installed October 21, 2026:</strong> CH1-only PAC reads and uploads on a 15-second schedule, Fahrenheit without conversion. Low pressure is unwired and excluded; CH2 and uncommissioned current inputs are omitted. System/run states are commands, not physical feedback. PAC strategy status is read independently; physical I/O verification is not commissioned. No control writes or automatic restarts. The 3-second batching, durable offline queue, and Degrees Per Min shown below are future work for this site.</p>
    <p ><strong>Cannon Falls — retry repair installed October 23, 2026:</strong> Sequential read-only PAC telemetry waits 15 seconds after each completed or failed cycle. Terminal PAC status failures also enter the existing single-retry gate because the PAC node suppresses identical repeated Catch errors. A failed health read does not continue into sensor collection. No PLC, PAC strategy, network, or Node-RED service restart is used. This is not the proposed 3-second batch collector. Missing or invalid measurements remain missing; communication health does not prove physical output operation.</p>
    </details>
  </main>;
}
