'use strict';
const assert=require('node:assert/strict');
const gold=require('../../server/telemetry-queue/golddrop-profile.cjs');
const {websiteProjection}=require('../../server/telemetry-queue/website-projection.cjs');
const {recordDigest}=require('../../server/lab-archive/record-digest.cjs');

// Exercise the website's real identity/quality projection against a capture-only
// transaction double. No endpoint, auth, device update or live database.
async function buildWindow(start,{count=200,sequence=1,step=3000,missing=false,resting=false,
  session='ad847bce-f989-49ff-bc5d-a78eeac29307'}={}) {
  const project=websiteProjection(gold);
  const points=[],raw=[];
  const ordering=new Map(gold.mappings.map(m=>[m.key,{numeric:true,previousNumericAt:null}]));
  const iso=ms=>new Date(ms).toISOString();
  for (let i=0;i<count;i++) {
    const upload=resting ? 125_000 : 15_000;
    const received_at=iso(start+(Math.floor(i*step/upload)+1)*upload);
    const observedAt=iso(start+i*step);
    const body={scope:gold.scope,id:session+':'+(sequence+i),sequence:sequence+i,session,type:'sample',
      observedAt,signals:gold.mappings.map((m,n)=>{
        let value=m.unit==='bool'?1:m.key==='ke2_observed_at_ms'?Date.parse(observedAt):n+0.5;
        if (resting && m.semantics==='command') value=0;
        const invalid=missing && m.key==='ke2_suction_pressure' && i%2===0;
        if (missing && m.key==='ke2_suction_pressure_valid' && i%2===0) value=0;
        return {...m,readAt:observedAt,value:invalid?null:value,quality:invalid?'missing':'good'};
      })};
    raw.push({scope:gold.scope,id:body.id,digest:recordDigest(body),observed_at:observedAt,
      kind:'sample',body,received_at});
    await project({query:async(sql,args)=>{
      if(sql.startsWith('SELECT id FROM "Device"')) return {rows:[{id:gold.deviceId}]};
      if(sql.startsWith('INSERT INTO "TelemetrySample"')) {
        assert.equal(args[1],gold.deviceId);
        assert.equal(args[2],observedAt);
        for(const point of JSON.parse(args[0])) {
          points.push({id:point.sid,deviceId:args[1],key:point.k,value:point.v,unit:point.u,
            capturedAt:args[2],receivedAt:received_at});
        }
        return;
      }
      assert.match(sql,/^(UPDATE "Device"|INSERT INTO "TelemetryPoint")/);
    }},body,ordering);
  }
  return {points,raw};
}
async function seedWindow(q,start,options) {
  const {points,raw}=await buildWindow(start,options);
  await q('INSERT INTO queue_history SELECT * FROM json_populate_recordset(NULL::queue_history,$1::json)',
    JSON.stringify(raw));
  await q('INSERT INTO "TelemetrySample" SELECT * FROM json_populate_recordset(NULL::"TelemetrySample",$1::json)',
    JSON.stringify(points));
  return {points:points.length,records:raw.length};
}
module.exports={seedWindow,buildWindow};
