'use strict';
// Match the original receipt's canonical JSON without importing the write path.
const {createHash}=require('node:crypto');
const hash=s=>createHash('sha256').update(s).digest('hex');
// JSONB reorders object keys. Identity compares content, never serialization order.
const canonical=value=>JSON.stringify(normalize(value));
function normalize(value){return Array.isArray(value)?value.map(normalize):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,normalize(value[k])])):value;}
module.exports={recordDigest:record=>hash(canonical(record))};
