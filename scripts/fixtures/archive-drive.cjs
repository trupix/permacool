'use strict';
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {openDrive,prepareFolder}=require('../../server/golddrop-archive/store.cjs');
// All requests intercepted in memory, including OAuth refresh and independent download.
function fakeDrive() {
  const env={GOLDDROP_DRIVE_FOLDER_ID:'root_id',GOLDDROP_ARCHIVE_STORE_ID:'gdrive:root_id',
    GOLDDROP_DRIVE_CLIENT_ID:'offline',GOLDDROP_DRIVE_CLIENT_SECRET:'fake',GOLDDROP_DRIVE_REFRESH_TOKEN:'fixture'};
  const flags={};
  const files=new Map(),metadata=new Map(),sessions=new Map();
  let issued=0;
  const folder='application/vnd.google-apps.folder';
  const make=body=>({ownedByMe:true,shared:false,trashed:false,capabilities:{canAddChildren:true},...body});
  metadata.set('root_id',make({id:'root_id',name:'05 - Telemetry Archive',mimeType:folder}));
  const pathFor=f=>'golddrop/v1/'+f.name.slice(0,10).replaceAll('-','/')+'/'+f.name.slice(11);
  const request=async(input,options)=>{
    const url=new URL(input);
    assert.equal(options.cache,'no-store');
    assert.equal(options.redirect,'error');
    if(url.href==='https://oauth2.googleapis.com/token'){
      assert.equal(options.body.get('grant_type'),'refresh_token');
      assert.equal(options.body.get('refresh_token'),'fixture');
      return Response.json({token_type:'Bearer',access_token:'fixture',
        scope:flags.scope||'https://www.googleapis.com/auth/drive.file'});
    }
    assert.equal(url.origin,'https://www.googleapis.com');
    assert.equal(options.headers.Authorization,'Bearer fixture');
    const method=options.method||'GET';
    const params=url.searchParams;
    const p=url.pathname;
    if(p==='/drive/v3/about')return Response.json({user:{emailAddress:flags.owner||'david@perma.cool'}});
    if(p==='/drive/v3/files/generateIds')return Response.json({ids:['generated_'+ ++issued]});
    if(p==='/drive/v3/files' && method==='GET'){
      if(params.get('q')==="appProperties has { key='permacool' and value='golddrop-v1' }"){
        const matches=[...metadata.values()].filter(f=>f.appProperties?.permacool==='golddrop-v1');
        return Response.json({files:matches});
      }
      const [,parent,name]=/^'([\w-]+)' in parents and trashed = false and name = '([^']+)'$/.exec(params.get('q'));
      const matches=[...metadata.values()].filter(f=>f.parents?.[0]===parent && f.name===name && !f.trashed);
      return Response.json({files:flags.duplicate?matches.concat(matches):matches,incompleteSearch:!!flags.partial});
    }
    if(p==='/drive/v3/files' && method==='POST'){
      const f=make(JSON.parse(options.body));
      assert.equal(f.mimeType,folder);
      assert(!metadata.has(f.id));
      metadata.set(f.id,f);
      return Response.json({id:f.id});
    }
    if(p==='/upload/drive/v3/files' && method==='POST'){
      assert.equal(params.get('uploadType'),'resumable');
      const f=make(JSON.parse(options.body));
      assert.equal(f.mimeType,'application/gzip');
      assert(!metadata.has(f.id));
      sessions.set(f.id,f);
      return new Response(null,{headers:{location:flags.location||url.href+'&upload_id='+f.id}});
    }
    if(p==='/upload/drive/v3/files' && method==='PUT'){
      if(flags.full)return new Response(null,{status:403});
      const f=sessions.get(params.get('upload_id'));
      const data=Buffer.from(options.body);
      assert(!metadata.has(f.id));
      metadata.set(f.id,{...f,size:String(data.length),sha256Checksum:createHash('sha256').update(data).digest('hex')});
      files.set(pathFor(f),data);
      return Response.json({id:f.id});
    }
    assert.equal(method,'GET');
    const f=metadata.get(p.split('/').pop());
    if(!f)return new Response(null,{status:404});
    if(params.get('alt')==='media'){
      const data=files.get(pathFor(f));
      return data?new Response(data):new Response(null,{status:404});
    }
    return Response.json(f);
  };
  return {env,files,metadata,flags,request,open:()=>openDrive(env,request),prepare:()=>prepareFolder(env,request)};
}
module.exports={fakeDrive};
