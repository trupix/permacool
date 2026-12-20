'use strict';
const {createHash} = require('node:crypto');
const {gzipSync, gunzipSync} = require('node:zlib');
const goldDrop = require('../telemetry-queue/golddrop-profile.cjs');
const {recordDigest} = require('../lab-archive/record-digest.cjs');

const WINDOW = 10 * 60_000;
const MAX_BYTES = 32 * 1024 * 1024;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function assert(ok) {
  if (!ok) throw Error('Invalid telemetry archive');
}

// Keep the original GoldDrop pilot byte-compatible. Fleet parts have their
// own namespace and always validate against the expected (not file-supplied) profile.
function archiveFormat({siteId,deviceId,scope}, legacy=false) {
  const FORMAT = legacy ? 'permacool.golddrop.v1' : 'permacool.lab.v1';
  const prefix = legacy ? 'golddrop/v1/' : 'labs/v1/'+siteId+'/'+deviceId+'/';
  function objectPath(start, digest) {
    const iso = new Date(start).toISOString();
    return prefix + iso.slice(0,10).replaceAll('-', '/') + '/' +
      iso.slice(11,16).replace(':','') + '-' + digest + '.ndjson.gz';
  }

  // The database supplies the complete row as text. Never reserialize through
  // JS numbers or Dates (microseconds, signed zero and JSONB decimals matter).
  function encode(start, points, records) {
    const header = {format: FORMAT, siteId, deviceId, scope, start: new Date(start).toISOString(),
      end: new Date(start + WINDOW).toISOString(), points: points.length, records: records.length};
    const plain = Buffer.from([JSON.stringify(header), ...points.map(p => p.line),
      ...records.map(r => r.line), ''].join('\n'));
    assert(plain.length <= MAX_BYTES);
    const sha256 = hash(plain);
    return {plain, sha256, pathname: objectPath(start, sha256), header};
  }

  // Shared by the writer's independent readback and the offline restore tool.
  // Each line after the header is exactly one original PostgreSQL row.
  function decode(compressed, pathname) {
    assert(compressed?.length && compressed.length <= MAX_BYTES);
    const plain = gunzipSync(compressed, {maxOutputLength: MAX_BYTES});
    return validate(plain,pathname);
  }

  function validate(plain,pathname) {
    const lines = plain.toString('utf8').split('\n');
    assert(lines.pop() === '');
    const header = JSON.parse(lines.shift());
    const {points, records} = header;
    const start = Date.parse(header.start);
    assert(header.format === FORMAT && header.siteId === siteId && header.deviceId === deviceId &&
      header.scope === scope && start % WINDOW === 0 && Date.parse(header.end) === start + WINDOW &&
      Number.isSafeInteger(points) && points >= 0 && Number.isSafeInteger(records) && records >= 0 &&
      lines.length > 0 && points + records === lines.length && pathname === objectPath(start,hash(plain)));
    const seen = new Set();
    for (const [i, line] of lines.entries()) {
      const row = JSON.parse(line);
      const point = i < points;
      const id = (point ? 'p:' : 'r:') + row.id;
      const time = Date.parse(point ? row.capturedAt + 'Z' : row.observed_at);
      assert(typeof row.id === 'string' && !seen.has(id) && time >= start && time < start + WINDOW);
      seen.add(id);
      if (point) {
        assert(row.deviceId === deviceId && typeof row.key === 'string' && typeof row.unit === 'string' &&
          row.value != null && row.receivedAt);
      } else {
        assert(row.scope === scope && row.body?.scope === scope && row.body.id === row.id &&
          row.body.type === row.kind && row.received_at && recordDigest(row.body) === row.digest);
      }
    }
    return {plain,header,points:lines.slice(0,points),records:lines.slice(points)};
  }

  async function ensureCopy(store, part) {
    const {pathname, plain} = part;
    let fileId = await store.find(pathname);
    if (fileId === null) {
      const compressed = gzipSync(plain, {level: 6});
      assert(compressed.length <= MAX_BYTES);
      fileId = await store.create(pathname,compressed);
    }
    assert(typeof fileId === 'string' && /^[A-Za-z0-9_-]+$/.test(fileId));
    const bytes = await store.read(pathname,fileId);
    const restored = decode(bytes,pathname);
    assert(plain.equals(restored.plain));
    return {size:bytes.length,fileId,compressedSha256:hash(bytes)};
  }

  return {encode,decode,validate,ensureCopy,objectPath,prefix};
}
module.exports = {...archiveFormat(goldDrop,true), archiveFormat,WINDOW,MAX_BYTES};
