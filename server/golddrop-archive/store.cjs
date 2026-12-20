'use strict';
const {createHash}=require('node:crypto');
const {MAX_BYTES,archiveFormat}=require('./format.cjs');

const API='https://www.googleapis.com/drive/v3';
const UPLOAD='https://www.googleapis.com/upload/drive/v3/files';
const SCOPE='https://www.googleapis.com/auth/drive.file';
const FOLDER='application/vnd.google-apps.folder';
const ROOT_NAME='05 - Telemetry Archive';
const GZIP='application/gzip';
const OWNER='david@perma.cool';
const FIELDS='id,name,parents,mimeType,shared,ownedByMe,trashed,driveId,appProperties,capabilities(canAddChildren),size,sha256Checksum';

function check(ok) {
  if(!ok) throw Error('GoldDrop Drive verification failed');
}
function validId(id) {
  check(typeof id==='string' && /^[\w-]{1,200}$/.test(id));
  return id;
}
function location(key,prefix) {
  check(key.startsWith(prefix));
  const m=/^(\d{4})\/(\d{2})\/(\d{2})\/(\d{4}-[a-f0-9]{64}\.ndjson\.gz)$/.exec(key.slice(prefix.length));
  check(m);
  return {month:m[1]+'-'+m[2],name:m.slice(1,4).join('-')+'_'+m[4]};
}
function verify(file,id,type,name,parent) {
  check(file?.id===validId(id) && file.name===name && file.mimeType===type &&
    file.trashed===false && file.shared===false && file.ownedByMe===true && !file.driveId);
  if(parent) check(file.parents?.length===1 && file.parents[0]===parent);
  if(type===FOLDER) check(file.capabilities?.canAddChildren===true);
}

async function connect(env,request) {
  check(env.GOLDDROP_DRIVE_CLIENT_ID &&
    env.GOLDDROP_DRIVE_CLIENT_SECRET && env.GOLDDROP_DRIVE_REFRESH_TOKEN);

  // No redirects, signed URLs, authentication payloads or provider errors in logs.
  async function send(url,options) {
    const response=await request(url,{...options,cache:'no-store',redirect:'error',
      signal:AbortSignal.timeout(15_000)});
    if(response.status!==200 && response.status!==201)
      throw Error('Drive request failed ('+response.status+')');
    return response;
  }
  const auth=await (await send('https://oauth2.googleapis.com/token',{
    method:'POST',body:new URLSearchParams({
      client_id:env.GOLDDROP_DRIVE_CLIENT_ID, client_secret:env.GOLDDROP_DRIVE_CLIENT_SECRET,
      refresh_token:env.GOLDDROP_DRIVE_REFRESH_TOKEN,grant_type:'refresh_token'
    })
  })).json();
  check(auth.access_token && auth.token_type==='Bearer' && auth.scope===SCOPE);
  const drive=(url,options={})=>send(url,{...options,headers:{
    ...options.headers,Authorization:'Bearer '+auth.access_token
  }});
  const json=async(path,options)=>(await drive(API+path,options)).json();
  const metadata=fileId=>json('/files/'+validId(fileId)+'?fields='+FIELDS);
  const account=await json('/about?fields=user(emailAddress)');
  check(account.user?.emailAddress===OWNER);
  async function freshId() {
    const result=await json('/files/generateIds?count=1&space=drive&type=files');
    return validId(result.ids?.[0]);
  }
  return {drive,json,metadata,freshId};
}

// Explicit one-time operator action only. No access to the controller library
// needed: the owner can move this folder into GoldDrop without changing its ID.
async function prepareFolder(env,request=fetch) {
  check(!env.GOLDDROP_DRIVE_FOLDER_ID && !env.GOLDDROP_ARCHIVE_STORE_ID && !env.GOLDDROP_ARCHIVE_MODE);
  const {json,metadata,freshId}=await connect(env,request);
  const params=new URLSearchParams({spaces:'drive',pageSize:'2',
    q:"appProperties has { key='permacool' and value='golddrop-v1' }",
    fields:'nextPageToken,incompleteSearch,files(id)'});
  const result=await json('/files?'+params);
  check(!result.nextPageToken && !result.incompleteSearch &&
    Array.isArray(result.files) && result.files.length<=1);
  let id;
  if(result.files.length) {
    id=validId(result.files[0].id);
  } else {
    id=await freshId();
    const created=await json('/files?fields=id',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({id,name:ROOT_NAME,mimeType:FOLDER,appProperties:{permacool:'golddrop-v1'}})
    });
    check(created.id===id);
  }
  verify(await metadata(id),id,FOLDER,ROOT_NAME);
  return id;
}

async function openDrive(env=process.env,request=fetch,profile=null) {
  const root=validId(env.GOLDDROP_DRIVE_FOLDER_ID);
  const id='gdrive:'+root;
  check(id===env.GOLDDROP_ARCHIVE_STORE_ID);
  const {drive,json,metadata,freshId}=await connect(env,request);
  const rootFile=await metadata(root);
  verify(rootFile,root,FOLDER,ROOT_NAME);
  const prefix=profile ? archiveFormat(profile).prefix : 'golddrop/v1/';
  if (profile) {
    check(profile.folderId===root && rootFile.appProperties?.permacool===profile.folderTag);
  }

  // Only generated names and restricted IDs enter Drive's query language.
  // A partial or ambiguous result must not trigger another write.
  async function findOne(parent,name,type) {
    const params=new URLSearchParams({spaces:'drive',pageSize:'2',
      q:"'"+validId(parent)+"' in parents and trashed = false and name = '"+name+"'",
      fields:'nextPageToken,incompleteSearch,files('+FIELDS+')'});
    const result=await json('/files?'+params);
    check(!result.nextPageToken && !result.incompleteSearch &&
      Array.isArray(result.files) && result.files.length<=1);
    const [item]=result.files;
    if(!item)return null;
    verify(item,item.id,type,name,parent);
    return item.id;
  }
  async function monthFolder(month,create) {
    const found=await findOne(root,month,FOLDER);
    if(found || !create)return found;
    const folderId=await freshId();
    const result=await json('/files?fields=id',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({id:folderId,name:month,parents:[root],mimeType:FOLDER})
    });
    check(result.id===folderId && await findOne(root,month,FOLDER)===folderId);
    return folderId;
  }

  return {
    id,
    async find(key) {
      const {month,name}=location(key,prefix);
      const parent=await monthFolder(month,false);
      return parent ? findOne(parent,name,GZIP) : null;
    },
    async create(key,bytes) {
      const {month,name}=location(key,prefix);
      check(Buffer.isBuffer(bytes) && bytes.length>0 && bytes.length<=MAX_BYTES);
      const parent=await monthFolder(month,true);
      const existing=await findOne(parent,name,GZIP);
      if(existing)return existing; // still requires full readback, never update
      const fileId=await freshId();
      const session=await drive(UPLOAD+'?uploadType=resumable&fields=id',{
        method:'POST',headers:{'Content-Type':'application/json; charset=UTF-8',
          'X-Upload-Content-Type':GZIP,'X-Upload-Content-Length':String(bytes.length)},
        body:JSON.stringify({id:fileId,name,parents:[parent],mimeType:GZIP})
      });
      const url=new URL(session.headers.get('location'));
      check(url.origin+url.pathname===UPLOAD && !url.username && !url.password &&
        url.searchParams.get('upload_id'));
      const result=await drive(url.href,{method:'PUT',headers:{'Content-Type':GZIP},body:bytes});
      check((await result.json()).id===fileId && await findOne(parent,name,GZIP)===fileId);
      return fileId;
    },
    async read(key,fileId) {
      const {month,name}=location(key,prefix);
      const file=await metadata(fileId);
      const parent=validId(file.parents?.[0]);
      verify(file,fileId,GZIP,name,parent);
      verify(await metadata(parent),parent,FOLDER,month,root);
      const size=Number(file.size);
      check(Number.isSafeInteger(size) && size>0 && size<=MAX_BYTES);
      const result=await drive(API+'/files/'+fileId+'?alt=media',
        {headers:{'Accept-Encoding':'identity','Cache-Control':'no-cache'}});
      const chunks=[];
      let length=0;
      for await(const chunk of result.body) {
        length+=chunk.byteLength;
        check(length<=size);
        chunks.push(chunk);
      }
      const bytes=Buffer.concat(chunks);
      check(length===size && createHash('sha256').update(bytes).digest('hex')===file.sha256Checksum);
      return bytes;
    }
  };
}
// No implicit grants, destination creation or fallback to another lab's configuration.
function openLabDrive(profile,env=process.env,request=fetch) {
  check(typeof profile.folderTag==='string' && profile.folderTag.length>0);
  return openDrive({
    GOLDDROP_DRIVE_CLIENT_ID:env.LAB_DRIVE_CLIENT_ID,
    GOLDDROP_DRIVE_CLIENT_SECRET:env.LAB_DRIVE_CLIENT_SECRET,
    GOLDDROP_DRIVE_REFRESH_TOKEN:env.LAB_DRIVE_REFRESH_TOKEN,
    GOLDDROP_DRIVE_FOLDER_ID:profile.folderId,
    GOLDDROP_ARCHIVE_STORE_ID:'gdrive:'+profile.folderId
  },request,profile);
}
module.exports={openDrive,prepareFolder,openLabDrive};
