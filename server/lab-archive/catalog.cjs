'use strict';
const {createHash} = require('node:crypto');
const {archiveFormat} = require('../golddrop-archive/format.cjs');
const {checkStore,profileFor,locations} = require('./profiles.cjs');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function members(data) {
  const rows=[];
  for (const [kind,lines] of [['p',data.points],['r',data.records]]) {
    for (const line of lines) rows.push({kind,id:JSON.parse(line).id,sha:hash(line)});
  }
  return rows;
}

const {unpack,validateMembership}=require('./pack.cjs');

// Commit the compact manifest from the locked, byte-identical re-read. The
// device lease serializes writers; the file and manifest commit as one row.
async function recordPart(q,profile,part,copy) {
  const {header,sha256,pathname,packed}=part;
  const [saved]=await q(`
    INSERT INTO public.lab_archive_parts
      (device_id,site_id,folder_id,pathname,file_id,window_start,sha256,
       compressed_sha256,compressed_bytes,points,records,pack_version,pack_keys,pack_recipe,pack_digest)
    VALUES ($1,$2,$3,$4,$5,$6::timestamptz,$7,$8,$9,$10,$11,1,
      ARRAY(SELECT jsonb_array_elements_text($12::jsonb)),$13,$14)
    RETURNING part_id::text AS id`,
    profile.deviceId,profile.siteId,profile.folderId,pathname,copy.fileId,
    header.start,sha256,copy.compressedSha256,copy.size,header.points,header.records,
    JSON.stringify(packed.keys),packed.recipe,packed.digest);
  if (!saved) throw Error('Incomplete archive manifest');
}

// Pin recovery to the actual Drive file and verify its full content hash,
// device, range, counts and typed identities for either manifest format.
async function readPart(db,store,deviceId,pathname) {
  const {part,manifest}=await db.transaction(true,async q=>{
    const [part]=await q(`
      SELECT a.* FROM public.lab_archive_parts a
      JOIN public.lab_archive_devices d USING (device_id,site_id,folder_id)
      WHERE a.device_id=$1 AND a.pathname=$2`,deviceId,pathname);
    if (!part) throw Error('Unknown lab archive part');
    const manifest=part.pack_version==null ? await q(`
      SELECT kind,source_id,encode(row_sha256,'hex') AS sha FROM public.lab_archive_members
      WHERE device_id=$1 AND part_id=$2::bigint`,deviceId,String(part.part_id)) : null;
    return {part,manifest};
  });
  const profile=profileFor(part);
  checkStore(profile,store);
  const codec=archiveFormat(profile);
  if (codec.objectPath(new Date(part.window_start).getTime(),part.sha256)!==pathname)
    throw Error('Archive path mismatch');
  const bytes=await store.read(pathname,part.file_id);
  if (bytes.length!==part.compressed_bytes || hash(bytes)!==part.compressed_sha256)
    throw Error('Archive bytes mismatch');
  const data=codec.decode(bytes,pathname);
  if (part.pack_version!=null) {
    validateMembership(data,unpack(part));
    return data;
  }
  const expected=new Map(manifest.map(m=>[m.kind+':'+m.source_id,m.sha]));
  if (data.header.points!==part.points || data.header.records!==part.records ||
      manifest.length!==part.points+part.records ||
      members(data).some(m=>expected.get(m.kind+':'+m.id)!==m.sha))
    throw Error('Archive members mismatch');
  return data;
}
// Private operations summary. Do not expose folder IDs, credentials or readings.
// Last verified is evidence of specific parts, never a continuous-coverage claim.
async function report(db) {
  const rows=await db.transaction(true,q=>q(`
    SELECT d.site_id,d.device_id,d.enabled,d.attempted_at,d.last_verified_at,
      CASE WHEN d.lease_until<=now() THEN 'interrupted' ELSE d.last_status END AS status,
      count(p.part_id)::int AS parts,coalesce(sum(p.points),0)::text AS points,
      coalesce(sum(p.records),0)::text AS records,
      coalesce(sum(p.compressed_bytes),0)::text AS compressed_bytes,
      max(p.window_start) AS newest_verified_window
    FROM public.lab_archive_devices d LEFT JOIN public.lab_archive_parts p
      USING (device_id,site_id,folder_id)
    GROUP BY d.device_id ORDER BY d.site_id,d.device_id`));
  return Object.entries(locations).map(([siteId,lab])=>{
    const devices=rows.filter(r=>r.site_id===siteId);
    return {siteId,lab,enrolled:devices.length,devices};
  });
}
module.exports={recordPart,readPart,report};
