'use strict';
const {randomUUID} = require('node:crypto');
const {archiveFormat} = require('../golddrop-archive/format.cjs');
const {profileFor,checkStore} = require('./profiles.cjs');
const {selectPart,loadWindow} = require('./source.cjs');
const {recordPart} = require('./catalog.cjs');

// A durable per-device lease serializes upload attempts without keeping a
// connection open while Drive is busy. A dead worker cannot commit after expiry.
async function claim(db,deviceId) {
  const [job]=await db.transaction(false,q=>q(`
    UPDATE public.lab_archive_devices SET lease_id=$2,
      lease_until=clock_timestamp()+interval '5 minutes',attempted_at=clock_timestamp(),
      last_status='checking'
    WHERE device_id=$1 AND enabled AND (lease_until IS NULL OR lease_until<clock_timestamp())
    RETURNING *,owned_from::text AS since,owned_until::text AS until
  `,deviceId,randomUUID()));
  return job;
}

async function checkOwner(q,job,lock) {
  const [current]=await q(`
    SELECT 1 AS ok FROM public.lab_archive_devices a
    JOIN public."Device" d ON d.id=a.device_id AND d."siteId"=a.site_id
    WHERE a.device_id=$1 AND a.site_id=$2 AND a.folder_id=$3 AND a.enabled
      AND a.owned_from=$4::timestamptz AND a.owned_until IS NOT DISTINCT FROM $5::timestamptz
      AND a.lease_id=$6 AND a.lease_until>clock_timestamp()
    ${lock ? 'FOR SHARE OF a,d NOWAIT' : ''}`,
    job.device_id,job.site_id,job.folder_id,job.since,job.until,job.lease_id);
  if (!current) throw Error('Archive assignment or lease changed');
}

async function trackDevice(db,deviceId,openStore) {
  const job=await claim(db,deviceId);
  if (!job) return {status:'skipped'};
  try {
    job.profile=profileFor(job);
    const plan=await db.transaction(true,async q=>{
      await checkOwner(q,job,false);
      return selectPart(q,job);
    });
    const {part}=plan;
    let copy;
    if (part) {
      const store=await openStore(job.profile);
      checkStore(job.profile,store);
      copy=await archiveFormat(job.profile).ensureCopy(store,part);
    }
    const status=part ? 'verified' : 'no_new_part';
    await db.transaction(false,async q=>{
      await checkOwner(q,job,true);
      if (part) {
        const current=await loadWindow(q,job,Date.parse(part.header.start),true);
        if (!current?.part.plain.equals(part.plain)) throw Error('Source changed during upload');
        await recordPart(q,job.profile,current.part,copy);
      }
      const [saved]=await q(`
        UPDATE public.lab_archive_devices SET
          forward_from=$3::timestamptz,audit_from=$4::timestamptz,audit_first=$5,
          last_status=$6,lease_until=NULL,lease_id=NULL,
          last_verified_at=CASE WHEN $6='verified' THEN clock_timestamp() ELSE last_verified_at END
        WHERE device_id=$1 AND lease_id=$2 AND lease_until>clock_timestamp()
        RETURNING 1 AS ok`,deviceId,job.lease_id,plan.forward,plan.audit,!plan.historical,status);
      if (!saved) throw Error('Archive lease expired');
    });
    return part ? {status,pathname:part.pathname,points:part.header.points,
      records:part.header.records,window:part.header.start,historical:plan.historical} : {status};
  } catch (error) {
    // Only sanitized state is persisted. A database outage leaves the lease to expire.
    await db.transaction(false,q=>q(`
      UPDATE public.lab_archive_devices SET lease_until=NULL,lease_id=NULL,last_status='failed'
      WHERE device_id=$1 AND lease_id=$2 AND lease_until>clock_timestamp()
      RETURNING 1 AS ok`,deviceId,job.lease_id)).catch(()=>{});
    throw error;
  }
}

async function runFleet(db,openStore,deadline=Date.now()+90000) {
  const devices=await db.transaction(true,q=>q(`
    SELECT device_id FROM public.lab_archive_devices WHERE enabled
      AND (lease_until IS NULL OR lease_until<clock_timestamp())
    ORDER BY attempted_at NULLS FIRST,device_id LIMIT 12`));
  const summary={verified:0,no_new_part:0,failed:0,skipped:0,deferred:devices.length};
  for (const row of devices) {
    if (Date.now()>=deadline) break;
    try {
      const result=await trackDevice(db,row.device_id,openStore);
      summary[result.status]++;
    } catch {
      summary.failed++;
    }
    summary.deferred--;
  }
  return summary;
}
module.exports={trackDevice,runFleet};
