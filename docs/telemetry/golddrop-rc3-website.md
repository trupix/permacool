# GoldDrop · RC3 website handoff

**18 Dec 2026 Pacific — implemented and verified locally; not deployed.**
This is the website-side follow-up to the RC3 readiness checklist. It does not activate the queue, replace any sender, change PAC, or update the native project.

## What changes on the gated route

- Only the GoldDrop queue endpoint is involved. The legacy ingest route and other sites' senders stay unchanged. Queue credentials and both feature gates remain required. No new tables or production migration were run.
- Validate scope, 49 fields and source identity (session:sequence). Keep each sample's UTC observation time and raw per-read detail. Compare adjacent snapshots by collector sequence within the same session. A delayed predecessor can complete both adjacent transitions. Do not invent a start from the first point, cross a clock reversal, or compare the current dashboard state against history. At enrollment use only recent earlier commands. The receiver requires a separately reviewed handoff for a new collector session.
- Reuse the CH1 event evaluator for system, compressor, setpoint cycling, high pressure and the channel-10 liquid-pump command. Samples establish observed commands, not physical flow, exact transition instants, or a PAC shutdown cause. Short pulses between samples can be missed. Explicit PAC alarm records remain separate evidence; no new source is assumed wired.
- Write events, readings, current state and alerts in the same transaction. Match pressure and pump event keys at the same timestamp, including explicit reports. Roll back on failure. Confirm original IDs in submitted order only after commit. Attach saved ambient weather to new events after commit using the latest eligible prior site observation (maximum 90 minutes). The existing reconciliation pass can repair delayed links.
- Session = Off → On → Off. Record setpoint changes and prefer the event's own setpoint, retaining prior-reading fallback for legacy events. Show direct CH1 °F and quality-verified KE2 suction psig on their observation timestamps. A session with two observed targets is labeled Changed. Gaps cannot prove uninterrupted pump operation.
- CH1 high-pressure stop uses the existing critical alert identity. A verified nonzero KE2 alarm mask is a separate warning with the same descriptions used on Live. Missing data is not a clear. Only fresh current sample states affect open/cleared status; older samples fill history. A saved alarm can confirm recovery after an unknown reading. Site and device online status and last observed compressor run are maintained.

## Verification record

Node 22.22.0, isolated in-memory PostgreSQL (PGlite, website Prisma schema + existing queue migration). The actual route ran with synthetic credentials, synthetic PAC responses and a local SQL adapter. No calls to the production receiver or weather providers.

- 16 regression tests passed for receiver authorization, timestamp ordering, equipment events, pump edges, sessions, shutdown reporting, KE2 freshness and cycle weather. TypeScript and local Next.js production build passed.
- Seven database scenarios passed: five-sample upload and prior weather, cross-batch session chart, receipt replay and failed batch rollback, unknown-to-clear alarm recovery, late predecessor and stale fault, failed weather attachment with reconciliation, and duplicate pump reports.
- Independent RC3 check passed: actual decoder and collector, five SQLite records, one Off → On → Off session, −35°F target, −32°F CH1, 5.8 psig suction. First KE2 baseline withheld; four valid pressures. Exact website receipt cleared all five records.
- Reproduce: use Node 22.22.0 with existing project dependencies, then run `node scripts/test-golddrop-queue-integration.cjs <PGlite-project-folder> <RC3-node-red-source-folder>`. PGlite is only a local test dependency. Leave out the second path to run the database scenarios without the private controller package.

## Remaining rollout gates

1. Review and release the website change separately. Verify production schema, historical retention/capacity and correct dedicated credential and gates without sharing secrets. Keep the new sender disabled until the single-writer handoff is approved.
2. Check outstanding EPIC persistence and sustained load items in the controller checklist. Do not restart equipment for this check. Preserve private backups and current health checks.
3. With approval, move the overlapping GoldDrop feeds to one sender. Verify live receipts, natural pump transitions, temperatures, session chart, weather, alerts and resting mode. Do not operate equipment to generate test data. If reverting, disable the new sender before resuming prior writers and retain unacknowledged SQLite rows for reconciliation.
