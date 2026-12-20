'use strict';
const {WINDOW,archiveFormat} = require('../golddrop-archive/format.cjs');
const {pack,unpack,verifyPack,validateMembership,projectionKeys,projected}=require('./pack.cjs');
const MAX_POINTS=12000,MAX_RECORDS=300;
const iso = ms => new Date(ms).toISOString();
const cutoff = "date_bin(interval '10 minutes', now() - interval '720 hours', timestamptz '2000-01-01 00:00:00+00')";

// The forward scan and rotating historical scan both use indexed range seeks.
// Progress is only a scheduling hint; only verified bytes prove coverage.
async function nextWindow(q,job,from,until) {
  const [row] = await q(`
    SELECT date_bin(interval '10 minutes',LEAST(
      (SELECT t."capturedAt" AT TIME ZONE 'UTC' FROM public."TelemetrySample" t
       WHERE t."deviceId"=$1 AND t."capturedAt" >= (greatest($2::timestamptz,$4::timestamptz) AT TIME ZONE 'UTC')
         AND t."capturedAt" < ($3::timestamptz AT TIME ZONE 'UTC')
       ORDER BY t."capturedAt" LIMIT 1),
      (SELECT h.observed_at FROM public.queue_history h WHERE h.scope=$1
       AND h.observed_at >= greatest($2::timestamptz,$4::timestamptz) AND h.observed_at < $3::timestamptz
       AND h.body <> 'null'::jsonb ORDER BY h.observed_at LIMIT 1)
    ),timestamptz '2000-01-01 00:00:00+00') AS first`,job.device_id,from,until,job.since);
  return row.first == null ? null : new Date(row.first).getTime();
}

const columns='device_id,window_start,pathname,sha256,points,records,pack_version,pack_keys,pack_recipe,pack_digest';

// Index matches are candidates only: two disjoint batches can share a prefix.
// A projected point is anchored by its source row, never just a timestamp.
async function checkOverlap(q,id,packed,data) {
  const candidates=await q(`SELECT ${columns} FROM public.lab_archive_parts
    WHERE device_id=$1 AND pack_version=1
      AND pack_keys && ARRAY(SELECT jsonb_array_elements_text($2::jsonb))`,
    id,JSON.stringify(packed.keys));
  for (const row of candidates) {
    const known=unpack(row);
    for (const type of ['points','records']) {
      if (data[type].some(line=>known[type].has(JSON.parse(line).id)))
        throw Error('Previously archived source changed or moved');
    }
  }
}

// The common audit case is a single unchanged part. Ask PostgreSQL for one
// digest rather than transferring the whole window and thousands of IDs again.
// The extra row detects late data. On any mismatch do the full identity audit.
async function sameWindow(q,args,sources,codec,start,row) {
  verifyPack(row);
  if (codec.objectPath(start,row.sha256)!==row.pathname) throw Error('Archive path mismatch');
  const header={...codec.encode(start,[],[]).header,points:row.points,records:row.records};
  const block=(type,max)=>{
    const {table,time,where}=sources[type];
    return `(SELECT coalesce(string_agg(line||chr(10),'' ORDER BY stamp,id),'') FROM (
      SELECT t.${time} AS stamp,t.id,row_to_json(t)::text AS line FROM public.${table} t
      WHERE ${where} ORDER BY t.${time},t.id LIMIT ${max+1}
    ) source_rows)`;
  };
  const [result]=await q(`
    SELECT encode(sha256(convert_to($6::text||chr(10)||
      ${block('points',MAX_POINTS)}||${block('records',MAX_RECORDS)},'UTF8')),'hex') AS digest`,
    ...args,JSON.stringify(header));
  return result.digest===row.sha256;
}

async function loadWindow(q,job,start,lock=false) {
  const {device_id:id,since,until} = job;
  const codec=archiveFormat(job.profile);
  const args=[id,iso(start),iso(start+WINDOW),since,until];
  const held=lock ? 'FOR SHARE OF t NOWAIT' : '';
  // Only these static descriptors are interpolated into SQL.
  const sources={
    points:{table:'"TelemetrySample"',time:'"capturedAt"',kind:'p',where:`
      t."deviceId"=$1 AND t."capturedAt" >= (greatest($2::timestamptz,$4::timestamptz) AT TIME ZONE 'UTC')
      AND t."capturedAt" < (least($3::timestamptz,$5::timestamptz,${cutoff}) AT TIME ZONE 'UTC')`},
    records:{table:'queue_history',time:'observed_at',kind:'r',where:`
      t.scope=$1 AND t.observed_at >= greatest($2::timestamptz,$4::timestamptz)
      AND t.observed_at < least($3::timestamptz,$5::timestamptz,${cutoff}) AND t.body <> 'null'::jsonb`}
  };
  const prior=await q(`SELECT ${columns} FROM public.lab_archive_parts
    WHERE device_id=$1 AND window_start=$2::timestamptz AND pack_version=1 ORDER BY part_id`,
    id,iso(start));
  if (!lock && prior.length===1 && await sameWindow(q,args,sources,codec,start,prior[0])) return null;
  const covered={points:new Set(),records:new Set()};
  for (const row of prior) {
    const known=unpack(row);
    const restored={points:[],records:[]};
    for (const type of ['points','records']) {
      const {table,time,where}=sources[type];
      if (!known[type].size) continue;
      for (const key of known[type]) {
        if (covered[type].has(key)) throw Error('Overlapping archive manifests');
        covered[type].add(key);
      }
      restored[type]=await q(`
        SELECT row_to_json(t)::text AS line FROM public.${table} t
        WHERE ${where} AND t.id IN (SELECT jsonb_array_elements_text($6::jsonb))
        ORDER BY t.${time},t.id ${held}`,...args,JSON.stringify([...known[type]]));
    }
    // Re-hash the original bytes, not rounded JS values. This also rejects
    // missing rows, moved timestamps, or modified values under an old ID.
    const rebuilt=codec.encode(start,restored.points,restored.records);
    if (rebuilt.sha256!==row.sha256 || rebuilt.pathname!==row.pathname)
      throw Error('Previously archived source changed');
  }

  async function rows(type,limit,allow=null) {
    const {kind,table,time,where}=sources[type];
    const pattern="t.id ~ '^queue_[0-9a-f]{64}$'";
    const extra=[JSON.stringify([...covered[type]])];
    // Prefer projected points over other points, then restore the exact
    // original ordering for byte-for-byte recovery.
    const priority=type==='points' ? `(${pattern}) DESC,` : '';
    const filter=allow ? `AND (NOT ${pattern} OR t.id IN (SELECT jsonb_array_elements_text($7::jsonb)))` : '';
    if (allow) extra.push(JSON.stringify(allow));
    const result = await q(`
      SELECT id,line,conflict FROM (
        SELECT t.id,t.${time} AS stamp,row_to_json(t)::text AS line,m.source_id AS conflict
        FROM public.${table} t LEFT JOIN LATERAL (
          SELECT source_id,row_sha256 FROM public.lab_archive_members
          WHERE device_id=$1 AND kind='${kind}' AND source_id=t.id LIMIT 1
        ) m ON true
        WHERE ${where}
          AND t.id NOT IN (SELECT jsonb_array_elements_text($6::jsonb)) ${filter}
          AND (m.source_id IS NULL OR m.row_sha256 <> sha256(convert_to(row_to_json(t)::text,'UTF8')))
        ORDER BY ${priority} t.${time},t.id LIMIT ${limit} ${held}
      ) eligible ORDER BY stamp,id`,...args,...extra);
    if (result.some(r=>r.conflict!==null)) throw Error('Previously archived source changed');
    return result;
  }
  const raw=await rows('records',MAX_RECORDS);
  const records=[];
  let projectedCount=0;
  for (const record of raw) {
    projectedCount+=projectionKeys(JSON.parse(record.line).body).length;
    if (projectedCount>MAX_POINTS) break;
    records.push(record);
  }
  if (raw.length && !records.length) throw Error('Oversized archive snapshot');
  const moreRaw=records.length<raw.length || raw.length===MAX_RECORDS;
  const allowed=moreRaw ? records.flatMap(record=>
    projectionKeys(JSON.parse(record.line).body).map(name=>projected(id,record.id,name))) : null;
  const points=await rows('points',MAX_POINTS,allowed);
  if (!points.length && !records.length) return null;
  const part=codec.encode(start,points,records);
  const data=codec.validate(part.plain,part.pathname);
  part.packed=pack(data,part.sha256);
  const {keys,recipe,digest}=part.packed;
  validateMembership(data,unpack({device_id:id,pack_version:1,pack_keys:keys,pack_recipe:recipe,
    pack_digest:digest,sha256:part.sha256,points:points.length,records:records.length}));
  await checkOverlap(q,id,part.packed,data);
  return {part,more:points.length===MAX_POINTS || moreRaw};
}

async function selectPart(q,job) {
  const [bounds] = await q(`SELECT least(${cutoff},$1::timestamptz)::text AS upper`,job.until);
  const {since,forward_from:forward,audit_from:audit} = job;
  const plan = {forward,audit,part:null};
  async function scan(historical) {
    if (historical && !forward) return;
    const key = historical ? 'audit' : 'forward';
    const stop = historical ? forward : bounds.upper;
    // Cap work per invocation, including previously covered and sparse windows.
    for (let i=0;i<(historical ? 4 : 1);i++) {
      const start = await nextWindow(q,job,plan[key] || since,stop);
      if (start===null) {
        if (historical) plan.audit=null;
        return;
      }
      const selected = await loadWindow(q,job,start);
      plan[key] = iso(start+(selected?.more ? 0 : WINDOW));
      if (selected) {
        plan.part=selected.part;
        plan.historical=historical;
        return;
      }
    }
  }
  // Alternate priorities so neither a long backfill nor repeated late arrivals
  // can permanently prevent the other lane from progressing.
  await scan(job.audit_first);
  if (!plan.part) await scan(!job.audit_first);
  return plan;
}

module.exports={selectPart,loadWindow};
