'use strict';
const gold=require('../telemetry-queue/golddrop-profile.cjs');
const {selectPart}=require('./source.cjs');
const {archiveFormat,WINDOW}=require('../golddrop-archive/format.cjs');
const {unpack,validateMembership}=require('./pack.cjs');

// No caller-selected site, period or folder. Strictly read-only. This never
// acquires a lease, advances a cursor, or counts a pilot as production coverage.
async function oldestPilot(q) {
  const [row]=await q(`SELECT ("createdAt" AT TIME ZONE 'UTC')::text AS since
    FROM public."Device" WHERE id=$1 AND "siteId"=$2`,gold.deviceId,gold.siteId);
  if (!row?.since) throw Error('GoldDrop registration unavailable');
  const plan=await selectPart(q,{profile:gold,device_id:gold.deviceId,since:row.since,until:null,
    audit_first:false,forward_from:null,audit_from:null});
  return plan.part;
}

async function checkProof(q,row) {
  const ids=unpack(row);
  const start=new Date(row.window_start).getTime();
  const args=[gold.deviceId,new Date(start).toISOString(),new Date(start+WINDOW).toISOString()];
  if (row.device_id!==gold.deviceId || row.site_id!==gold.siteId) throw Error('Pilot scope mismatch');
  const points=ids.points.size ? await q(`SELECT row_to_json(t)::text AS line
    FROM public."TelemetrySample" t WHERE t."deviceId"=$1 AND t."capturedAt">=($2::timestamptz AT TIME ZONE 'UTC')
    AND t."capturedAt"<($3::timestamptz AT TIME ZONE 'UTC')
    AND t.id IN (SELECT jsonb_array_elements_text($4::jsonb)) ORDER BY t."capturedAt",t.id`,
    ...args,JSON.stringify([...ids.points])) : [];
  const records=ids.records.size ? await q(`SELECT row_to_json(t)::text AS line
    FROM public.queue_history t WHERE t.scope=$1 AND t.observed_at>=$2::timestamptz AND t.observed_at<$3::timestamptz
    AND t.id IN (SELECT jsonb_array_elements_text($4::jsonb)) ORDER BY t.observed_at,t.id`,
    ...args,JSON.stringify([...ids.records])) : [];
  const codec=archiveFormat(gold),rebuilt=codec.encode(start,points,records);
  if (rebuilt.sha256!==row.sha256) throw Error('Pilot source changed');
  validateMembership(codec.validate(rebuilt.plain,rebuilt.pathname),ids);
  return true;
}
module.exports={oldestPilot,checkProof};
