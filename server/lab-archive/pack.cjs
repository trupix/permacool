'use strict';
const {createHash}=require('node:crypto');
const {gzipSync,gunzipSync}=require('node:zlib');
const {MAX_BYTES}=require('../golddrop-archive/format.cjs');
const sha=value=>createHash('sha256').update(value).digest();

// The website's numeric projection uses this exact identity. Nothing here
// changes ingestion. An unrecognized projection must not be guessed from time.
const projected=(scope,id,key)=>'queue_'+sha(JSON.stringify([scope,id,key])).toString('hex');
const isProjection=id=>/^queue_[0-9a-f]{64}$/.test(id);
const ensure=ok=>{if (!ok) throw Error('Archive members mismatch');};

// Anchor keys are disjoint by type. For ordinal IDs store the shared prefix
// just once and pack the exact suffixes (including leading zeroes) separately.
function pointKey(id) {
  // Legacy CUIDs in one delivery commonly share the leading characters.
  // The remaining 18 characters are preserved, never treated as a hash.
  if (/^c[a-z0-9]{24}$/.test(id)) return 's'+id.slice(0,7);
  const index=id.lastIndexOf(':')+1;
  if (index>1 && /^[a-z0-9]{1,5}$/.test(id.slice(index))) return 's'+id.slice(0,index);
  return 'p'+id;
}

// Group a bounded range of sequence numbers under one index key, never the
// entire session. Preserve the full original IDs in the compressed recipe.
function recordKey(id) {
  return /:[0-9]+$/.test(id) ? 'b'+id.replace(/[0-9]{1,2}$/,'') : 'r'+id;
}

function projectionKeys(body) {
  return body?.type==='sample' && Array.isArray(body.signals)
    ? body.signals.filter(s=>s.quality==='good' && typeof s.key==='string').map(s=>s.key)
    : [];
}

function fingerprint(fileSha,keys,recipe) {
  return sha(JSON.stringify([1,fileSha,keys,sha(recipe).toString('hex')]));
}

function pack(data,fileSha) {
  const keys=[],suffixes=new Map(),projections=new Map(),signals=[],rawIds=[],seenRaw=new Set();
  for (const line of data.records) {
    const row=JSON.parse(line);
    const anchor=recordKey(row.id);
    if (!seenRaw.has(anchor)) {
      seenRaw.add(anchor);
      keys.push(anchor);
    }
    rawIds.push(row.id);
    const used=[];
    signals.push(used);
    for (const name of projectionKeys(row.body)) {
      const id=projected(data.header.scope,row.id,name);
      ensure(!projections.has(id));
      projections.set(id,{name,used});
    }
  }
  for (const line of data.points) {
    const {id,key}=JSON.parse(line);
    if (isProjection(id)) {
      const source=projections.get(id);
      if (!source || source.name!==key) throw Error('Unmatched archive projection');
      source.used.push(key);
      continue;
    }
    const anchor=pointKey(id);
    if (anchor[0]==='s') {
      if (!suffixes.has(anchor)) {
        keys.push(anchor);
        suffixes.set(anchor,[]);
      }
      suffixes.get(anchor).push(id.slice(anchor.length-1));
    } else {
      keys.push(anchor);
    }
  }
  // Projection IDs sort differently in every snapshot. A sorted vocabulary
  // makes identical quality masks share one dictionary entry.
  const dictionary=[],seen=new Map();
  const masks=signals.map(names=>{
    const canonical=JSON.stringify(names.sort());
    if (!seen.has(canonical)) {
      seen.set(canonical,dictionary.length);
      dictionary.push(names);
    }
    return seen.get(canonical);
  });
  const serialized=Buffer.from(JSON.stringify([dictionary,masks,[...suffixes.values()],rawIds]));
  ensure(serialized.length<=MAX_BYTES);
  const recipe=gzipSync(serialized);
  return {keys,recipe,digest:fingerprint(fileSha,keys,recipe)};
}

function verifyPack(row) {
  const keys=row.pack_keys,recipe=Buffer.from(row.pack_recipe);
  ensure(row.pack_version===1 && Array.isArray(keys) &&
    fingerprint(row.sha256,keys,recipe).equals(row.pack_digest));
}

function unpack(row) {
  verifyPack(row);
  const [dictionary,masks,suffixes,rawIds]=JSON.parse(
    gunzipSync(row.pack_recipe,{maxOutputLength:MAX_BYTES}).toString('utf8'));
  const keys=new Set(row.pack_keys);
  const points=new Set(),records=new Set();
  for (const id of rawIds) {
    ensure(keys.has(recordKey(id)));
    for (const key of dictionary[masks[records.size]]) points.add(projected(row.device_id,id,key));
    records.add(id);
  }
  let bucket=0;
  for (const anchor of keys) {
    const id=anchor.slice(1);
    if (anchor[0]==='r' || anchor[0]==='b') continue;
    if (anchor[0]==='s') {
      for (const suffix of suffixes[bucket++]) points.add(id+suffix);
    } else {
      ensure(anchor[0]==='p');
      points.add(id);
    }
  }
  ensure(records.size===row.records && points.size===row.points &&
    bucket===suffixes.length && records.size===masks.length);
  return {points,records};
}

function validateMembership(data,ids) {
  for (const type of ['points','records']) {
    ensure(ids[type].size===data[type].length);
    for (const line of data[type]) ensure(ids[type].has(JSON.parse(line).id));
  }
}
module.exports={pack,unpack,verifyPack,validateMembership,projected,projectionKeys};
