'use strict';
const gold=require('../telemetry-queue/golddrop-profile.cjs');
const {checkProof}=require('./pilot.cjs');
const {WINDOW}=require('../golddrop-archive/format.cjs');

// Server only. A matching, independently restored pilot is not an archive job.
// Reconstruct only the exact source IDs in the most recent pilot. Never call
// Drive on a page view or serialize the manifest, IDs or credentials to a client.
async function goldDropStatus(db,env=process.env) {
  return db.transaction(true,async q=>{
    const args=[gold.deviceId,gold.siteId];
    const [current]=await q(`SELECT
      EXISTS(SELECT 1 FROM public.lab_archive_devices a
        WHERE a.device_id=d.id AND a.site_id=d."siteId" AND a.enabled) AS enrolled,
      (SELECT count(*)::int FROM public.lab_archive_parts p
        WHERE p.device_id=d.id AND p.site_id=d."siteId" AND p.pack_version=1) AS parts
      FROM public."Device" d WHERE d.id=$1 AND d."siteId"=$2`,...args);
    if (!current) throw Error('Archive registration unavailable');
    const configured=Boolean(env.LAB_DRIVE_CLIENT_ID && env.LAB_DRIVE_CLIENT_SECRET && env.LAB_DRIVE_REFRESH_TOKEN);
    const copyGate=env.VERCEL_ENV==='production' && env.LAB_ARCHIVE_MODE==='copy-only' &&
      !env.GOLDDROP_ARCHIVE_MODE && !env.GOLDDROP_ARCHIVE_PRUNE && Boolean(env.CRON_SECRET);
    const [row]=await q(`SELECT device_id,site_id,window_start,verified_at,points,records,
      compressed_bytes,sha256,pack_version,pack_keys,pack_recipe,pack_digest
      FROM public.lab_archive_pilot_proofs WHERE device_id=$1 AND site_id=$2
      ORDER BY verified_at DESC,sha256 LIMIT 1`,...args);
    let pilot=null;
    if (row) {
      await checkProof(q,row);
      const start=new Date(row.window_start);
      pilot={start:start.toISOString(),end:new Date(start.valueOf()+WINDOW).toISOString(),
        verifiedAt:new Date(row.verified_at).toISOString(),points:row.points,records:row.records,
        keys:row.pack_keys.length,bytes:row.compressed_bytes};
    }
    return {enrolled:current.enrolled,parts:current.parts,configured,copyGate,pilot};
  });
}
module.exports={goldDropStatus};
