'use strict';
// In-memory test helper, not a migration. Recreate exactly the previous table
// and two member indexes in a second schema, using the SAME recovered archive.
const {createHash}=require('node:crypto');
const sha=value=>createHash('sha256').update(value).digest('hex');
const columns='device_id,site_id,folder_id,pathname,file_id,window_start,sha256,compressed_sha256,compressed_bytes,points,records,verified_at';

async function writeLegacy(q,schema,deviceId,partId,data) {
  const members=[];
  for (const [kind,lines] of [['p',data.points],['r',data.records]]) {
    for (const line of lines) members.push({kind,id:JSON.parse(line).id,sha:sha(line)});
  }
  const [saved]=await q(`WITH added AS (
    INSERT INTO ${schema}.lab_archive_members(device_id,part_id,kind,source_id,row_sha256)
    SELECT $1,$2::bigint,m.kind,m.id,decode(m.sha,'hex')
    FROM jsonb_to_recordset($3::jsonb) AS m(kind text,id text,sha text) RETURNING 1
  ) SELECT count(*)::int AS n FROM added`,
    deviceId,partId,JSON.stringify(members));
  if (saved.n!==members.length) throw Error('Incomplete reference manifest');
}

async function compareStorage(pg,q,migration) {
  await pg.exec('CREATE SCHEMA reference');
  await pg.exec(migration('20261219194000_lab_archive_tracking').replaceAll('public.','reference.'));
  await q('INSERT INTO reference.lab_archive_devices SELECT * FROM public.lab_archive_devices');
  async function size(schema) {
    const [r]=await q(`SELECT
      pg_total_relation_size('${schema}.lab_archive_devices')::int AS devices,
      pg_total_relation_size('${schema}.lab_archive_parts')::int AS parts,
      pg_total_relation_size('${schema}.lab_archive_members')::int AS members,
      pg_total_relation_size('${schema}.lab_archive_parts_part_id_seq')::int AS sequence,
      (pg_indexes_size('${schema}.lab_archive_devices')+pg_indexes_size('${schema}.lab_archive_parts')+
        pg_indexes_size('${schema}.lab_archive_members'))::int AS indexes`);
    return {...r,total:r.devices+r.parts+r.members+r.sequence};
  }
  const initial={old:await size('reference'),packed:await size('public')};
  return {
    async add(data,pathname) {
      const [row]=await q(`INSERT INTO reference.lab_archive_parts(${columns})
        SELECT ${columns} FROM public.lab_archive_parts WHERE pathname=$1
        RETURNING device_id,part_id::text AS id`,pathname);
      await writeLegacy(q,'reference',row.device_id,row.id,data);
    },
    async measure(t,label) {
      const old=await size('reference'),packed=await size('public');
      const [counts]=await q(`SELECT
        (SELECT count(*)::int FROM reference.lab_archive_members) AS old,
        (SELECT count(*)::int FROM public.lab_archive_members) AS legacy,
        (SELECT sum(points+records)::int FROM public.lab_archive_parts WHERE pack_version=1) AS packed,
        (SELECT sum(cardinality(pack_keys))::int FROM public.lab_archive_parts) AS anchors`);
      if (!counts.old || counts.old!==counts.packed || counts.legacy!==0) throw Error('Invalid comparison');
      const delta={old:old.total-initial.old.total,packed:packed.total-initial.packed.total};
      const saving=100*(1-packed.total/old.total);
      t.diagnostic(label+' (PostgreSQL bytes) '+JSON.stringify({
        counts,old,packed,delta,totalSaved:old.total-packed.total,pct:+saving.toFixed(2)
      }));
      return {old,packed,counts,delta,saving};
    }
  };
}

module.exports={compareStorage,writeLegacy};
