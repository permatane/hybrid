'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const h=require('../cloudflare-gateway/handlers/_shared.cjs');
const start=require('../cloudflare-gateway/handlers/auth-start.cjs').handler;
const callback=require('../cloudflare-gateway/handlers/auth-callback.cjs').handler;
const cloudTest=require('../cloudflare-gateway/handlers/cloud-test.cjs').handler;
const cloudData=require('../cloudflare-gateway/handlers/cloud-data.cjs').handler;
const cloudDownload=require('../cloudflare-gateway/handlers/cloud-download.cjs').handler;
const cloudUploadInit=require('../cloudflare-gateway/handlers/cloud-upload-init.cjs').handler;
const cloudUploadChunk=require('../cloudflare-gateway/handlers/cloud-upload-chunk.cjs').handler;
const cloudUploadComplete=require('../cloudflare-gateway/handlers/cloud-upload-complete.cjs').handler;
const cloudThumbnail=require('../cloudflare-gateway/handlers/cloud-thumbnail.cjs').handler;
const gatewayConfig=require('../cloudflare-gateway/handlers/gateway-config.cjs').handler;
const root=path.join(__dirname,'..');
const oldEnv={...process.env};
function setEnv() {process.env.RIVIS_SESSION_SECRET=crypto.randomBytes(32).toString('base64');process.env.GOOGLE_CLIENT_ID='test.apps.googleusercontent.com';process.env.GOOGLE_CLIENT_SECRET='client_secret_test';process.env.RIVIS_DRIVE_FOLDER_ID='folder12345';process.env.RIVIS_SPREADSHEET_ID='sheet12345';delete process.env.RIVIS_BASE_URL;}
function getCookie(resp,name) {return resp.multiValueHeaders['Set-Cookie'].find(x=>x.startsWith(name+'='));}
function parseValue(value) {return decodeURIComponent(value.split(';')[0].split('=').slice(1).join('='));}
const expectedHeaders = {
  IDEAS:['Idea ID','Card Code','Title','Production Type','Data Type','Category','Subcategory','Visual Style','Asset Type','Color Palette','Target Buyer','Design Need','Commercial Value Score','Status','Created At','Updated At','Parent Idea ID','Drive Folder ID','Cover Asset ID','Active Prompt ID','Notes'],
  PROMPTS:['Prompt ID','Idea ID','Prompt Type','Version','Simple Prompt','Visual Prompt','Final Prompt','Reference Asset ID','Active Version','Created At','Updated At','Notes'],
  ASSETS:['Asset ID','Idea ID','Scene ID','Asset Type','Drive File ID','File Name','MIME Type','Format','Width px','Height px','Megapixels','File Size Bytes','Version','Is Active','Created At','Source Asset ID'],
  GROUPS:['Group ID','Idea ID','Group Type','Group Title','Series Bible','Continuity Lock','Visual Style','Color Palette','Character Description','Location','Scene Count','Created At','Updated At'],
  'GROUP ITEMS':['Item ID','Group ID','Idea ID','Sequence','Scene ID','Scene Title','Scene Action','Prompt ID','Active Asset ID','Generation Status','Created At','Updated At'],
  'GENERATION LOG':['Run ID','Idea ID','Scene ID','Prompt ID','Prompt Version','AI Provider','Model','Resolution','Aspect Ratio','Generation Date','Status','Output Asset ID','Error Message']
};
function sheetHeaderResponse(url) {
  const range = decodeURIComponent(String(url).split('/values/')[1] || '');
  const tab = range.match(/^'?(.+?)'?!A1:/)?.[1]?.replace(/^'|'$/g,'');
  return {ok:true,status:200,json:async()=>({values:[expectedHeaders[tab]||[]]})};
}

function freshCloudData(){delete require.cache[require.resolve('../cloudflare-gateway/handlers/cloud-data.cjs')];return require('../cloudflare-gateway/handlers/cloud-data.cjs').handler;}
function driveJsonMock(options={}){
 const files=new Map();let seq=0;
 const response=(body,status=200,etag='"rev-1"')=>({ok:status>=200&&status<300,status,headers:{get:key=>key.toLowerCase()==='etag'?etag:null},text:async()=>typeof body==='string'?body:JSON.stringify(body),json:async()=>typeof body==='string'?JSON.parse(body):body});
 const fetch=async(url,opts={})=>{
  const uri=String(url),method=opts.method||'GET';
  if(uri.includes('sheets.googleapis.com')){
   if(!options.legacy)throw Error('Unexpected Sheets access after JSON mode: '+uri);
   const ranges=new URL(uri).searchParams.getAll('ranges');
   return response({valueRanges:ranges.map(range=>{
    const tab=Object.keys(expectedHeaders).find(name=>range.includes("'"+name+"'!"));
    const values=tab==='IDEAS'?[expectedHeaders.IDEAS,options.legacyIdea]:[expectedHeaders[tab]||[]];
    return{range,values};
   })});
  }
  if(uri.includes('/drive/v3/files?q=')){
   const q=new URL(uri).searchParams.get('q')||'';
   const name=q.match(/name = '([^']+)'/)?.[1]||'',parent=q.match(/'([^']+)' in parents/)?.[1]||'folder12345';
   return response({files:[...files.values()].filter(x=>(!name||x.name===name)&&x.parents.includes(parent)&&!x.trashed).map(x=>({id:x.id,name:x.name,mimeType:x.mimeType,parents:x.parents,description:x.description||'',trashed:x.trashed===true,version:1,createdTime:x.createdTime||'2026-12-21T00:00:00.000Z'}))});
  }
  if(uri.includes('/upload/drive/v3/files?uploadType=multipart')){
   const boundary=(opts.headers['Content-Type']||'').split('boundary=')[1],parts=String(opts.body).split('--'+boundary);
   const metaPart=parts[1]||'',contentPart=parts[2]||'';
   const meta=JSON.parse(metaPart.slice(metaPart.indexOf('\r\n\r\n')+4).trim());
   const payloadStart=contentPart.indexOf('\r\n\r\n')+4,payloadEnd=contentPart.lastIndexOf('\r\n');
   const doc=JSON.parse(contentPart.slice(payloadStart,payloadEnd));
   const id=(meta.name==='RIVIS_CLOUD_CATALOG.json'?'catalog_':'idea_')+String(++seq).padStart(8,'0');
   const file={id,name:meta.name,mimeType:meta.mimeType,parents:meta.parents,description:meta.description||'',doc,etag:'"rev-1"'};
   files.set(id,file);return response({id,name:file.name,mimeType:file.mimeType,parents:file.parents});
  }
  const updateMatch=uri.match(/\/upload\/drive\/v3\/files\/([^?]+)/);
  if(updateMatch&&uri.includes('uploadType=media')&&method==='PATCH'){
   const file=files.get(decodeURIComponent(updateMatch[1]));if(!file)return response({error:{message:'not found'}},404);
   if(opts.headers['If-Match']!==file.etag)return response({error:{message:'precondition failed'}},412);
   if(options.rejectUpdate?.(file))return response({error:{message:'simulated update failure'}},503);
   file.doc=JSON.parse(opts.body);file.etag='"rev-'+(Number(file.etag.match(/(\d+)/)?.[1]||1)+1)+'"';
   return response({id:file.id,name:file.name,mimeType:file.mimeType,modifiedTime:new Date().toISOString(),version:2},200,file.etag);
  }
  if(method==='POST'&&uri.includes('/drive/v3/files?fields=')){
   const meta=JSON.parse(String(opts.body||'{}'));
   const id='folder_'+String(++seq).padStart(8,'0');
   const file={id,name:meta.name,mimeType:meta.mimeType,parents:meta.parents||[],description:meta.description||'',createdTime:new Date(Date.now()+seq*1000).toISOString(),etag:'"rev-1"'};
   files.set(id,file);return response({id,name:file.name,mimeType:file.mimeType,parents:file.parents,createdTime:file.createdTime});
  }
  const metaMatch=uri.match(/\/drive\/v3\/files\/([^?]+)/);
  if(metaMatch){
   const id=decodeURIComponent(metaMatch[1]),file=files.get(id);
   if(!file)return response({error:{message:'not found'}},404);
   if(method==='DELETE'){files.delete(id);return response({},204);}
   if(method==='PATCH'){
    const params=new URL(uri).searchParams,add=params.get('addParents'),remove=params.get('removeParents');
    if(add||remove){
     if(options.rejectMove?.(file))return response({error:{message:'simulated move failure'}},500);
     file.parents=[...new Set([...(file.parents||[]).filter(p=>p!==remove),...(add?[add]:[])])];
     return response({id:file.id,name:file.name,mimeType:file.mimeType,parents:file.parents,createdTime:file.createdTime||'2026-12-21T00:00:00.000Z'},200,file.etag);
    }
    if(opts.body){
     const patch=JSON.parse(String(opts.body));
     if(patch.trashed===true){file.trashed=true;return response({id:file.id,trashed:true},200,file.etag);}
    }
   }
   if(uri.includes('alt=media'))return response(JSON.stringify(file.doc),200,options.missingEtag?.(file)?'':file.etag);
   return response({id:file.id,name:file.name,mimeType:file.mimeType,parents:file.parents,description:file.description||'',trashed:file.trashed===true,version:options.metaVersion?.(file)??1},200,file.etag);
  }
  throw Error('Unexpected Drive mock URL '+uri+' '+method);
 };
 return {fetch,files,response};
}
test('System JSON is written into _system, root stays clean',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000}),orig=global.fetch,mock=driveJsonMock();global.fetch=mock.fetch;
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const saved=await handler({httpMethod:'POST',headers,body:JSON.stringify({action:'save',idea:{ideaId:'idea_syswrite1',conceptName:'Sys Write'}})});
  assert.equal(saved.statusCode,200,saved.body);
  const system=[...mock.files.values()].find(x=>x.name==='_system'&&x.mimeType==='application/vnd.google-apps.folder');
  assert.ok(system,'_system folder created');assert.deepEqual(system.parents,['folder12345']);
  for(const name of ['RIVIS_CLOUD_CATALOG.json','RIVIS_IDEA_idea_syswrite1.json']){
   const file=[...mock.files.values()].find(x=>x.name===name);
   assert.ok(file,name+' exists');assert.deepEqual(file.parents,[system.id],name+' in _system');
  }
  const rootNames=[...mock.files.values()].filter(x=>x.parents.includes('folder12345')).map(x=>x.name);
  assert.deepEqual(rootNames,['_system'],'root holds only _system (plus date folders in production)');
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Root system JSON migrates into canonical _system on list, IDs preserved, duplicates consolidated',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000}),orig=global.fetch,mock=driveJsonMock();global.fetch=mock.fetch;
 try{
  const catalogDoc={schema:'rivis-drive-json',schemaVersion:5,revision:1,migration:{status:'complete',offset:0,total:1},ideas:[{ideaId:'idea_sys123',fileId:'idea_file_sys1',conceptName:'Sys',status:'Saved',updatedAt:'2026-12-21T00:00:00.000Z',assetRefs:[]}]};
  const ideaDoc={schemaVersion:2,idea:{ideaId:'idea_sys123',conceptName:'Sys',simplePrompt:'p'},prompts:[],assets:[],groups:[],groupItems:[],generationLogs:[]};
  mock.files.set('folder_sys_old1',{id:'folder_sys_old1',name:'_system',mimeType:'application/vnd.google-apps.folder',parents:['folder12345'],createdTime:'2026-12-20T00:00:00.000Z'});
  mock.files.set('folder_sys_new1',{id:'folder_sys_new1',name:'_system',mimeType:'application/vnd.google-apps.folder',parents:['folder12345'],createdTime:'2026-12-21T00:00:00.000Z'});
  mock.files.set('idea_file_sys2',{id:'idea_file_sys2',name:'RIVIS_IDEA_idea_other99.json',mimeType:'application/json',parents:['folder_sys_new1'],doc:{schemaVersion:2,idea:{ideaId:'idea_other99'}},etag:'"rev-1"'});
  mock.files.set('catalog_file_sys',{id:'catalog_file_sys',name:'RIVIS_CLOUD_CATALOG.json',mimeType:'application/json',parents:['folder12345'],doc:catalogDoc,etag:'"rev-1"'});
  mock.files.set('idea_file_sys1',{id:'idea_file_sys1',name:'RIVIS_IDEA_idea_sys123.json',mimeType:'application/json',parents:['folder12345'],doc:ideaDoc,etag:'"rev-1"'});
  mock.files.set('variant_file_sys',{id:'variant_file_sys',name:'catalog_rivis_2026-12-21.json',mimeType:'application/json',parents:['folder12345'],doc:{},etag:'"rev-1"'});
  mock.files.set('keep_file_root1',{id:'keep_file_root1',name:'keep.png',mimeType:'image/png',parents:['folder12345']});
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const listed=await handler({httpMethod:'GET',headers,queryStringParameters:{action:'list'}});
  assert.equal(listed.statusCode,200,listed.body);
  assert.equal(JSON.parse(listed.body).ideas.length,1);
  for(const id of ['catalog_file_sys','idea_file_sys1','variant_file_sys','idea_file_sys2'])
   assert.deepEqual(mock.files.get(id).parents,['folder_sys_old1'],id+' moved into canonical _system, ID preserved');
  assert.equal(mock.files.get('folder_sys_new1').trashed,true,'duplicate _system trashed once empty');
  assert.deepEqual(mock.files.get('keep_file_root1').parents,['folder12345'],'unknown root file untouched');
  const loaded=await handler({httpMethod:'GET',headers,queryStringParameters:{action:'load',ideaId:'idea_sys123'}});
  assert.equal(loaded.statusCode,200,loaded.body);
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Catalog read falls back to root copy when system migration move fails',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000}),orig=global.fetch,mock=driveJsonMock({rejectMove:()=>true});global.fetch=mock.fetch;
 try{
  mock.files.set('catalog_file_fb1',{id:'catalog_file_fb1',name:'RIVIS_CLOUD_CATALOG.json',mimeType:'application/json',parents:['folder12345'],doc:{schemaVersion:5,revision:1,migration:{status:'complete'},ideas:[{ideaId:'idea_fb12345',fileId:'idea_file_fb12',conceptName:'Fallback',status:'Saved',updatedAt:'2026-12-21T00:00:00.000Z',assetRefs:[]}]},etag:'"rev-1"'});
  mock.files.set('idea_file_fb12',{id:'idea_file_fb12',name:'RIVIS_IDEA_idea_fb12345.json',mimeType:'application/json',parents:['folder12345'],doc:{schemaVersion:2,idea:{ideaId:'idea_fb12345',conceptName:'Fallback'}},etag:'"rev-1"'});
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const listed=await handler({httpMethod:'GET',headers,queryStringParameters:{action:'list'}});
  assert.equal(listed.statusCode,200,listed.body);
  assert.equal(JSON.parse(listed.body).ideas.length,1,'root fallback keeps gallery readable');
  assert.deepEqual(mock.files.get('catalog_file_fb1').parents,['folder12345'],'failed move leaves file in place, no data loss');
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('VectorichQC source is not published in RIVIS GitHub source root',()=>{
  const html=fs.readFileSync(path.join(root,'public/index.html'),'utf8');
  assert.match(html,/https:\/\/vectorichqc-prv\.pages\.dev\//);
  assert.doesNotMatch(html,/<script\b|Vectorich QC Studio v4\.02|Content-Security-Policy/);
  assert.ok(Buffer.byteLength(html)<2048,'Only the Cloudflare redirect should be public');
});
test('VectorichQC launch: any active RIVIS user passes, no separate email allowlist',async()=>{
  const build=fs.readFileSync(path.join(root,'cloudflare-gateway/build.mjs'),'utf8');
  assert.doesNotMatch(build,/VQC_ALLOWED_EMAIL/,'qc-launch must not depend on a separate allowlist');
  const start=build.indexOf('function handler_qc_launch');
  const src=build.slice(start,build.indexOf('\n`);',start));
  let authResult;
  const makeShared=()=>({
    onlyGet:event=>event.httpMethod==='GET',
    json:(statusCode,object)=>({statusCode,body:JSON.stringify(object)}),
    redirect:location=>({statusCode:302,headers:{Location:location}}),
    baseUrl:()=>'https://rivis-cloud.pages.dev',
    activeSession:async()=>authResult
  });
  const handlerQcLaunch=new Function('makeShared','crypto','Buffer',src+';return handler_qc_launch;')(makeShared,crypto,Buffer);
  const key=crypto.randomBytes(32);
  // Regression: email absent from the old VQC_ALLOWED_EMAIL list still passes.
  const env={VQC_LAUNCH_SECRET:key.toString('base64url'),VQC_ALLOWED_EMAIL:'someone-else@example.com'};
  authResult={session:{access_token:'token_test',user:{email:'rivis-user@example.com',status:'active'}}};
  const ok=await handlerQcLaunch(env)({httpMethod:'GET',headers:{}});
  assert.equal(ok.statusCode,302);
  const target=new URL(ok.headers.Location);
  assert.equal(target.origin+target.pathname,'https://vectorichqc-prv.pages.dev/open');
  const [exp,nonce,sig]=target.searchParams.get('t').split('.');
  assert.ok(Number(exp)>Math.floor(Date.now()/1000)&&Number(exp)<=Math.floor(Date.now()/1000)+30,'30 second launch window');
  assert.equal(sig,crypto.createHmac('sha256',key).update('vqc:launch:v1\n'+exp+'\n'+nonce).digest('base64url'),'signed launch token');
  // No session, disabled account, and a session without an active user all
  // fall back to the RIVIS login flow instead of receiving a signed link.
  for(const denied of [{error:'not_connected'},{error:'account_disabled'},{session:{access_token:'token_test',user:{email:'x@example.com',status:'disabled'}}},{session:{access_token:'token_test'}}]){
    authResult=denied;
    const res=await handlerQcLaunch(env)({httpMethod:'GET',headers:{}});
    assert.equal(res.statusCode,302);
    assert.equal(res.headers.Location,'https://rivis-cloud.pages.dev/rivis-cloud/?qc=connect');
  }
  // Missing or malformed signing secret stays a hard 503.
  authResult={session:{access_token:'token_test',user:{email:'rivis-user@example.com',status:'active'}}};
  for(const badEnv of [{},{VQC_LAUNCH_SECRET:'too-short'}]){
    const res=await handlerQcLaunch(badEnv)({httpMethod:'GET',headers:{}});
    assert.equal(res.statusCode,503);
  }
});
test('AES-GCM session: auth and tamper detection',()=>{
  setEnv();const obj={access_token:'secret_token',refresh_token:'refresh_test',expires_at:1234};
  const cipher=h.seal(obj);assert.deepEqual(h.unseal(cipher),obj);
  const bytes=Buffer.from(cipher,'base64url');bytes[bytes.length-1]^=0x1;
  assert.equal(h.unseal(bytes.toString('base64url')),null);
  process.env= {...oldEnv};
});
test('OAuth start uses stable redirect URI, offline flow, and state cookie',async()=>{
  setEnv();const response=await start({httpMethod:'GET'});
  assert.equal(response.statusCode,302);
  const login=new URL(response.headers.Location);
  assert.equal(login.origin,'https://accounts.google.com');
  assert.equal(login.searchParams.get('redirect_uri'),'https://rivis-cloud.pages.dev/rivis-cloud/callback');
  assert.equal(login.searchParams.get('access_type'),'offline');
  assert.equal(login.searchParams.get('scope'),h.DRIVE_SCOPE);
  const cookie=getCookie(response,h.COOKIE_STATE);
  assert.match(cookie,/HttpOnly/);assert.match(cookie,/SameSite=Lax/);
  assert.equal(login.searchParams.get('state'),parseValue(cookie));
});
test('OAuth callback rejects invalid state without token exchange',async()=>{
  setEnv();const res=await callback({httpMethod:'GET',headers:{cookie:h.COOKIE_STATE+'=bad'},queryStringParameters:{state:'wrong',code:'some_code'}});
  assert.equal(res.statusCode,302);assert.match(res.headers.Location,/auth=failed/);
});
test('OAuth callback exchanges code then puts access + refresh token in encrypted cookie',async()=>{
  setEnv();const originalFetch=global.fetch;
  global.fetch=async(url,opts)=>{
    assert.equal(url,'https://oauth2.googleapis.com/token');
    const params=new URLSearchParams(opts.body);assert.equal(params.get('grant_type'),'authorization_code');
    return {ok:true,json:async()=>({access_token:'token_test',refresh_token:'refresh_test',expires_in:3600})};
  };
  try {
    const state='x'.repeat(40);
    const res=await callback({httpMethod:'GET',headers:{cookie:h.COOKIE_STATE+'='+state},queryStringParameters:{state,code:'test_code'}});
    assert.equal(res.statusCode,302);
    const session=getCookie(res,h.COOKIE_SESSION);assert.ok(session);
    assert.ok(!session.includes('token_test'));
    const decrypted=h.unseal(parseValue(session));
    assert.equal(decrypted.access_token,'token_test');assert.equal(decrypted.refresh_token,'refresh_test');
  } finally{global.fetch=originalFetch;}
});
test('Cloud test rejects file ID containing URL before any fetch',async()=>{
  const result=await cloudTest({httpMethod:'GET',queryStringParameters:{folderId:'https://evil.example',sheetId:'defghijk'}});
  assert.equal(result.statusCode,400);
});
test('Cloud test verifies the configured Drive folder only for JSON storage',async()=>{
 setEnv();const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000}),orig=global.fetch;let calls=0;
 global.fetch=async(url,opts)=>{calls++;assert.equal(opts.headers.Authorization,'Bearer token_test');return{ok:true,status:200,json:async()=>({id:'folder12345',name:'RIVIS CLOUD GALLERY',mimeType:'application/vnd.google-apps.folder',capabilities:{canAddChildren:true}})};};
 try{const res=await cloudTest({httpMethod:'GET',headers:{cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session)}});const body=JSON.parse(res.body);assert.equal(res.statusCode,200);assert.equal(body.ok,true);assert.equal(body.storageMode,'drive-json');assert.equal(body.folder.name,'RIVIS CLOUD GALLERY');assert.equal(body.legacyMigrationAvailable,true);assert.equal(calls,1);}
 finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Cloud test rejects a Drive folder without write permission',async()=>{
 setEnv();const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000}),orig=global.fetch;
 global.fetch=async()=>({ok:true,status:200,json:async()=>({id:'folder12345',name:'RIVIS',mimeType:'application/vnd.google-apps.folder',capabilities:{canAddChildren:false}})});
 try{const res=await cloudTest({httpMethod:'GET',headers:{cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session)}});assert.equal(res.statusCode,403);}
 finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Gateway config never exposes OAuth secret and reports automatic storage readiness',async()=>{
  setEnv();const res=await gatewayConfig({httpMethod:'GET'});
  assert.equal(res.statusCode,200);assert.ok(!res.body.includes('client_secret_test'));assert.equal(JSON.parse(res.body).storageConfigured,true);assert.equal(JSON.parse(res.body).gatewayVersion,require('../cloudflare-gateway/package.json').version);assert.equal(res.headers['Access-Control-Allow-Origin'],'*');assert.equal(JSON.parse(res.body).multiUserEnabled,false);
});



test('Cloud data saves an idea and catalog as separate Drive JSON files, then lists and loads it',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000}),orig=global.fetch,mock=driveJsonMock();global.fetch=mock.fetch;
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const saved=await handler({httpMethod:'POST',headers,body:JSON.stringify({action:'save',idea:{ideaId:'idea_12345678',conceptName:'Test Concept',simplePrompt:'clean vector',finalGenerationPrompt:'flat vector illustration'},prompts:[{promptId:'prompt_1',simplePrompt:'clean vector',finalPrompt:'flat vector illustration'}]})});
  assert.equal(saved.statusCode,200,saved.body);const saveBody=JSON.parse(saved.body);assert.equal(saveBody.storageMode,'drive-json');assert.equal(saveBody.result.idea,'created');assert.equal(saveBody.result.prompts,1);assert.ok(saveBody.timing&&saveBody.timing.driveCalls>0&&saveBody.timing.totalMs>=0,'save response carries timing instrumentation');
  const names=[...mock.files.values()].map(x=>x.name);assert.ok(names.includes('RIVIS_CLOUD_CATALOG.json'));assert.ok(names.includes('RIVIS_IDEA_idea_12345678.json'));
  const listed=await handler({httpMethod:'GET',headers,queryStringParameters:{action:'list'}});const listBody=JSON.parse(listed.body);assert.equal(listed.statusCode,200);assert.equal(listBody.ideas.length,1);assert.equal(listBody.ideas[0].conceptName,'Test Concept');
  const loaded=await handler({httpMethod:'GET',headers,queryStringParameters:{action:'load',ideaId:'idea_12345678'}});const loadBody=JSON.parse(loaded.body);assert.equal(loaded.statusCode,200);assert.equal(loadBody.idea.simplePrompt,'clean vector');assert.equal(loadBody.prompts[0].finalPrompt,'flat vector illustration');
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Soft delete hides the card, restore undoes it, and GC permanently cleans up',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000}),orig=global.fetch,mock=driveJsonMock();global.fetch=mock.fetch;
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const post=async body=>{const r=await handler({httpMethod:'POST',headers,body:JSON.stringify(body)});assert.equal(r.statusCode,200,r.body);return JSON.parse(r.body);};
  mock.files.set('drive_soft_123',{id:'drive_soft_123',name:'soft.png',mimeType:'image/png',parents:['folder12345'],description:'RIVIS Cloud Asset · Idea idea_soft123 · generated'});
  await post({action:'save',idea:{ideaId:'idea_soft123',conceptName:'Soft Fixture'},assets:[{assetId:'asset_soft',ideaId:'idea_soft123',driveFileId:'drive_soft_123',assetType:'generated'}]});
  const soft=await post({action:'delete',ideaId:'idea_soft123'});
  assert.equal(soft.softDeleted,true);assert.equal(soft.permanent,false);
  assert.notEqual(mock.files.get('drive_soft_123')?.trashed,true,'image untouched during undo window');
  let listed=JSON.parse((await handler({httpMethod:'GET',headers,queryStringParameters:{action:'list'}})).body);
  assert.deepEqual(listed.ideas,[],'tombstone hidden from gallery');
  const restored=await post({action:'restore',ideaIds:['idea_soft123']});
  assert.deepEqual(restored.restoredIds,['idea_soft123']);
  listed=JSON.parse((await handler({httpMethod:'GET',headers,queryStringParameters:{action:'list'}})).body);
  assert.equal(listed.ideas.length,1,'undo restores the card');
  await post({action:'delete',ideaId:'idea_soft123'});
  const gc=await post({action:'gc',force:true});
  assert.deepEqual(gc.gcDeletedIds,['idea_soft123']);
  assert.equal(mock.files.get('drive_soft_123')?.trashed,true,'GC moves image to Trash');
  assert.equal([...mock.files.values()].some(x=>x.name==='RIVIS_IDEA_idea_soft123.json'),false,'GC removes card JSON');
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Cloud data migrates legacy Sheets records into per-idea JSON documents in resumable batches',async()=>{
 setEnv();const legacyIdea=Array(expectedHeaders.IDEAS.length).fill('');
 legacyIdea[0]='idea_legacy123';legacyIdea[1]='RV-LEGACY';legacyIdea[2]='Legacy Cloud Idea';legacyIdea[13]='Saved';legacyIdea[14]='2026-11-19T00:00:00.000Z';legacyIdea[15]='2026-11-19T00:00:00.000Z';legacyIdea[20]=JSON.stringify({ideaId:'idea_legacy123',conceptName:'Legacy Cloud Idea',simplePrompt:'legacy prompt'});
 const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000}),orig=global.fetch,mock=driveJsonMock({legacy:true,legacyIdea});global.fetch=mock.fetch;
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const first=await handler({httpMethod:'GET',headers,queryStringParameters:{action:'list'}});assert.equal(JSON.parse(first.body).migrationRequired,true);
  const migration=await handler({httpMethod:'POST',headers,body:JSON.stringify({action:'migrate',limit:8})});const state=JSON.parse(migration.body).migration;assert.equal(migration.statusCode,200);assert.equal(state.done,true);assert.equal(state.migrated,1);
  const listed=await handler({httpMethod:'GET',headers,queryStringParameters:{action:'list'}});const data=JSON.parse(listed.body);assert.equal(data.ideas.length,1);assert.equal(data.ideas[0].ideaId,'idea_legacy123');
  const loaded=await handler({httpMethod:'GET',headers,queryStringParameters:{action:'load',ideaId:'idea_legacy123'}});assert.equal(loaded.statusCode,200);assert.equal(JSON.parse(loaded.body).idea.simplePrompt,'legacy prompt');
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Cloud data delete trashes the image but permanently removes its JSON and catalog entry',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000}),orig=global.fetch,mock=driveJsonMock();global.fetch=mock.fetch;
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  mock.files.set('drive_asset_123',{id:'drive_asset_123',name:'asset_keep_original.png',mimeType:'image/png',parents:['folder12345'],description:'RIVIS Cloud Asset · Idea idea_delete123 · generated'});
  await handler({httpMethod:'POST',headers,body:JSON.stringify({action:'save',idea:{ideaId:'idea_delete123',conceptName:'Delete Fixture'},assets:[{assetId:'asset_keep',ideaId:'idea_delete123',driveFileId:'drive_asset_123',assetType:'generated'}]})});
  const deleted=await handler({httpMethod:'POST',headers,body:JSON.stringify({action:'delete',permanent:true,ideaId:'idea_delete123'})});assert.equal(deleted.statusCode,200,deleted.body);
  assert.equal(JSON.parse(deleted.body).permanent,true);
   assert.equal(JSON.parse(deleted.body).assetDisposition,'trash');
   assert.equal(JSON.parse(deleted.body).trashedDriveFiles,1);
   assert.equal(JSON.parse(deleted.body).deletedDriveFiles,1);
  const listed=await handler({httpMethod:'GET',headers,queryStringParameters:{action:'list'}});assert.deepEqual(JSON.parse(listed.body).ideas,[]);
  assert.equal(mock.files.get('drive_asset_123')?.trashed,true,'Image remains recoverable in Drive Trash');
  assert.equal([...mock.files.values()].some(x=>x.name==='RIVIS_IDEA_idea_delete123.json'),false);
  assert.equal([...mock.files.values()].some(x=>x.name==='RIVIS_CLOUD_CATALOG.json'),true);
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Cloud data stores series prompts, groups, and scene items inside one JSON document',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000}),orig=global.fetch,mock=driveJsonMock();global.fetch=mock.fetch;
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const res=await handler({httpMethod:'POST',headers,body:JSON.stringify({action:'save',idea:{ideaId:'series_12345678',conceptName:'Test Series',productionType:'series',seriesLength:2,seriesScenes:[{sceneId:'scene_1',sceneTitle:'Arrival'},{sceneId:'scene_2',sceneTitle:'Departure'}]},prompts:[{promptId:'p1',simplePrompt:'scene 1'},{promptId:'p2',simplePrompt:'scene 2'}],assets:[{assetId:'a1',sceneId:'scene_1',assetType:'generated',isActive:'true',driveFileId:'drive_scene_1',width:2048,height:2048},{assetId:'a2',sceneId:'scene_2',assetType:'generated',isActive:'true',driveFileId:'drive_scene_2',width:2048,height:2048}],groups:[{groupId:'g1',groupTitle:'Series'}],groupItems:[{itemId:'i1',groupId:'g1',sceneTitle:'Arrival'}]})});
  assert.equal(res.statusCode,200,res.body);const doc=[...mock.files.values()].find(x=>x.name==='RIVIS_IDEA_series_12345678.json').doc;
  assert.equal(doc.prompts.length,2);assert.equal(doc.groups.length,1);assert.equal(doc.groupItems.length,1);
  assert.equal(doc.assets.length,2,'Original Drive JSON retains both full assets');
  const listed=JSON.parse((await handler({httpMethod:'GET',headers,queryStringParameters:{action:'list'}})).body);
  assert.equal(listed.ideas.length,1);
  assert.equal(listed.ideas[0].productionType,'series');
  assert.equal(listed.ideas[0].seriesLength,2);
  assert.deepEqual(listed.ideas[0].seriesScenes.map(x=>x.sceneId),['scene_1','scene_2']);
  assert.deepEqual(listed.ideas[0].cloudAssets.filter(x=>x.sceneId).map(x=>x.driveFileId),['drive_scene_1','drive_scene_2']);
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Cloud download streams large assets as authenticated byte ranges',async()=>{
  setEnv();
  const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000});
  const originalFetch=global.fetch;let mediaCalls=0;
  global.fetch=async(url,opts={})=>{
    assert.equal(opts.headers.Authorization,'Bearer token_test');
    if(String(url).includes('fields=id,mimeType,size,name'))return {ok:true,status:200,json:async()=>({id:'file12345',mimeType:'image/png',size:'1500000',name:'large.png',parents:['folder12345']})};
    mediaCalls++;assert.match(String(url),/alt=media/);assert.equal(opts.headers.Range,'bytes=0-1048575');
    const bytes=Buffer.from([137,80,78,71,1,2,3]);
    return {ok:true,status:206,headers:{get:name=>name==='content-range'?'bytes 0-6/1500000':name==='content-type'?'image/png':null},arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)};
  };
  try{
    const res=await cloudDownload({httpMethod:'GET',headers:{cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'},queryStringParameters:{fileId:'file12345',start:'0',chunkSize:'1048576'}});
    assert.equal(res.statusCode,200,res.body);const body=JSON.parse(res.body);assert.equal(body.mimeType,'image/png');assert.equal(body.totalBytes,1500000);assert.equal(body.done,false);assert.ok(body.base64);assert.equal(mediaCalls,1);
  }finally{global.fetch=originalFetch;process.env={...oldEnv};}
});

test('Cloud upload init creates a Google Drive resumable session without transferring image bytes through the Gateway',async()=>{
  setEnv();
  const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000});
  const originalFetch=global.fetch;let captured;
  global.fetch=async(url,opts={})=>{captured={url:String(url),opts};return {ok:true,status:200,headers:{get:name=>name.toLowerCase()==='location'?'https://www.googleapis.com/upload/drive/v3/files?upload_id=resume123':null}};};
  try{
    const res=await cloudUploadInit({httpMethod:'POST',headers:{cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'},body:JSON.stringify({ideaId:'idea_12345678',assetId:'asset_12345678',assetType:'generated',fileName:'large.png',mimeType:'image/png',size:12500000,width:4096,height:4096})});
    assert.equal(res.statusCode,200,res.body);const body=JSON.parse(res.body);assert.equal(body.size,12500000);assert.match(body.uploadUrl,/upload_id=resume123/);assert.equal(captured.opts.headers['X-Upload-Content-Length'],'12500000');assert.equal(captured.opts.headers.Authorization,'Bearer token_test');
  }finally{global.fetch=originalFetch;process.env={...oldEnv};}
});


test('Cloud upload init accepts SVG reference assets but rejects SVG generated assets',async()=>{
  setEnv();
  const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000});
  const originalFetch=global.fetch;let uploadStarts=0;
  global.fetch=async(url,opts={})=>{
    if(String(url).includes('/drive/v3/files?q='))return{ok:true,status:200,json:async()=>({files:[]})};
    if(String(url).includes('/drive/v3/files?fields=id,name'))return{ok:true,status:200,json:async()=>({id:'datefolder1',name:'2026-12-21',parents:['folder12345']})};
    uploadStarts++;
    assert.equal(opts.headers['X-Upload-Content-Type'],'image/svg+xml');
    return{ok:true,status:200,headers:{get:name=>name.toLowerCase()==='location'?'https://www.googleapis.com/upload/drive/v3/files?upload_id=svg_resume123':null}};
  };
  try{
    const headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
    const accepted=await cloudUploadInit({httpMethod:'POST',headers,body:JSON.stringify({ideaId:'idea_12345678',assetId:'asset_svg123456',assetType:'reference',fileName:'reference.svg',mimeType:'image/svg+xml',size:2048})});
    assert.equal(accepted.statusCode,200,accepted.body);assert.equal(JSON.parse(accepted.body).mimeType,'image/svg+xml');
    const rejected=await cloudUploadInit({httpMethod:'POST',headers,body:JSON.stringify({ideaId:'idea_12345678',assetId:'asset_svg123457',assetType:'generated',fileName:'generated.svg',mimeType:'image/svg+xml',size:2048})});
    assert.equal(rejected.statusCode,415);assert.match(JSON.parse(rejected.body).error,/reference assets only/i);assert.equal(uploadStarts,1);
  }finally{global.fetch=originalFetch;process.env={...oldEnv};}
});


test('Cloud upload completion verifies Drive asset and returns metadata without Google Sheets',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000}),orig=global.fetch;let calls=0;
 global.fetch=async(url,opts={})=>{calls++;assert.equal(opts.headers.Authorization,'Bearer token_test');assert.ok(String(url).includes('/drive/v3/files/file12345?fields='));return{ok:true,status:200,json:async()=>({id:'file12345',name:'asset_cover.png',mimeType:'image/png',size:'12500000',parents:['folder12345'],webViewLink:'https://drive.google.com/file/d/file12345/view'})};};
 try{
  const res=await cloudUploadComplete({httpMethod:'POST',headers:{cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'},body:JSON.stringify({ideaId:'idea_12345678',assetId:'asset_12345678',driveFileId:'file12345',assetType:'generated',mimeType:'image/png',size:12500000,width:4096,height:4096})});
  const body=JSON.parse(res.body);assert.equal(res.statusCode,200,res.body);assert.equal(body.storageMode,'drive-json');assert.equal(body.asset.fileSizeBytes,12500000);assert.equal(body.asset.driveFileId,'file12345');assert.equal(calls,1);
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Cloud upload completion accepts SVG reference metadata without spreadsheet configuration',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000}),orig=global.fetch;
 global.fetch=async()=>({ok:true,status:200,json:async()=>({id:'file_svg123',name:'reference.svg',mimeType:'image/svg+xml',size:'2048',parents:['folder12345']})});
 try{
  const res=await cloudUploadComplete({httpMethod:'POST',headers:{cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'},body:JSON.stringify({ideaId:'idea_12345678',assetId:'asset_svg123456',driveFileId:'file_svg123',assetType:'reference',mimeType:'image/svg+xml',size:2048,fileName:'reference.svg'})});
  const asset=JSON.parse(res.body).asset;assert.equal(res.statusCode,200);assert.equal(asset.mimeType,'image/svg+xml');assert.equal(asset.format,'svg');assert.equal(asset.assetType,'reference');
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Cloud upload chunk proxies binary data to the Google Drive resumable session and accepts final metadata',async()=>{
  setEnv();
  const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000});
  const originalFetch=global.fetch;let captured;
  const bytes=Buffer.from([1,2,3,4]);
  global.fetch=async(url,opts={})=>{
    captured={url:String(url),opts};
    return{ok:true,status:201,headers:{get:()=>null},text:async()=>JSON.stringify({id:'file12345',name:'asset.png',mimeType:'image/png',size:'4',webViewLink:'https://drive.google.com/file/d/file12345/view'})};
  };
  try{
    const res=await cloudUploadChunk({
      httpMethod:'PUT',
      isBase64Encoded:true,
      headers:{
        cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),
        origin:'https://rivis-cloud.pages.dev',
        'x-rivis-upload-url':'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=resume123',
        'x-rivis-mime-type':'image/png',
        'content-range':'bytes 0-3/4'
      },
      body:bytes.toString('base64')
    });
    assert.equal(res.statusCode,200,res.body);
    const body=JSON.parse(res.body);assert.equal(body.ok,true);assert.equal(body.done,true);assert.equal(body.file.id,'file12345');
    assert.equal(captured.opts.headers.Authorization,'Bearer token_test');
    assert.equal(captured.opts.headers['Content-Range'],'bytes 0-3/4');
    assert.deepEqual(captured.opts.body,bytes);
  }finally{global.fetch=originalFetch;process.env={...oldEnv};}
});


test('Cloud upload chunk proxies SVG reference bytes with image/svg+xml content type',async()=>{
  setEnv();
  const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000});
  const originalFetch=global.fetch;let captured;
  const bytes=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  global.fetch=async(url,opts={})=>{captured={url:String(url),opts};return{ok:true,status:201,headers:{get:()=>null},text:async()=>JSON.stringify({id:'file_svg123',name:'reference.svg',mimeType:'image/svg+xml',size:String(bytes.length)})};};
  try{
    const res=await cloudUploadChunk({httpMethod:'PUT',isBase64Encoded:true,headers:{cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev','x-rivis-upload-url':'https://www.googleapis.com/upload/drive/v3/files?upload_id=svg_resume123','x-rivis-mime-type':'image/svg+xml','content-range':`bytes 0-${bytes.length-1}/${bytes.length}`},body:bytes.toString('base64')});
    assert.equal(res.statusCode,200,res.body);assert.equal(JSON.parse(res.body).file.mimeType,'image/svg+xml');assert.equal(captured.opts.headers['Content-Type'],'image/svg+xml');assert.deepEqual(captured.opts.body,bytes);
  }finally{global.fetch=originalFetch;process.env={...oldEnv};}
});

test('Cloud upload chunk treats Google Drive 308 Resume Incomplete as a successful partial chunk',async()=>{
  setEnv();
  const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000});
  const originalFetch=global.fetch;
  global.fetch=async()=>({ok:false,status:308,headers:{get:name=>name.toLowerCase()==='range'?'bytes=0-262143':null},text:async()=>''});
  try{
    const bytes=Buffer.alloc(256*1024,7);
    const res=await cloudUploadChunk({
      httpMethod:'PUT',isBase64Encoded:true,
      headers:{cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev',
        'x-rivis-upload-url':'https://www.googleapis.com/upload/drive/v3/files?upload_id=resume123',
        'x-rivis-mime-type':'image/png','content-range':'bytes 0-262143/524288'},
      body:bytes.toString('base64')
    });
    const body=JSON.parse(res.body);assert.equal(res.statusCode,200);assert.equal(body.ok,true);assert.equal(body.done,false);assert.equal(body.nextStart,262144);
  }finally{global.fetch=originalFetch;process.env={...oldEnv};}
});

test('Cloud upload chunk rejects non-Google upload URLs before making an outbound request',async()=>{
  setEnv();
  const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000});
  const originalFetch=global.fetch;let called=false;global.fetch=async()=>{called=true;throw new Error('should not fetch');};
  try{
    const res=await cloudUploadChunk({httpMethod:'PUT',isBase64Encoded:true,headers:{
      cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev',
      'x-rivis-upload-url':'https://evil.example/upload?upload_id=abc','x-rivis-mime-type':'image/png','content-range':'bytes 0-2/3'
    },body:Buffer.from([1,2,3]).toString('base64')});
    assert.equal(res.statusCode,400);assert.equal(called,false);
  }finally{global.fetch=originalFetch;process.env={...oldEnv};}
});

test('Cloud thumbnail endpoint returns a compact private Drive preview',async()=>{
  setEnv();
  const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000});
  const originalFetch=global.fetch;
  global.fetch=async(url,opts={})=>{
    assert.equal(opts.headers.Authorization,'Bearer token_test');
    if(String(url).includes('fields=id,mimeType,thumbnailLink'))return {ok:true,status:200,json:async()=>({id:'file12345',mimeType:'image/png',thumbnailLink:'https://lh3.googleusercontent.com/thumb',parents:['folder12345']})};
    const bytes=Buffer.from([255,216,255,217]);
    return {ok:true,status:200,headers:{get:()=> 'image/jpeg'},arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)};
  };
  try{
    const res=await cloudThumbnail({httpMethod:'GET',headers:{cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'},queryStringParameters:{fileId:'file12345'}});
    assert.equal(res.statusCode,200,res.body);const body=JSON.parse(res.body);assert.equal(body.mimeType,'image/jpeg');assert.ok(body.base64);
  }finally{global.fetch=originalFetch;process.env={...oldEnv};}
});


test('Cloud thumbnail falls back to a bounded original SVG preview when Drive has no thumbnail',async()=>{
  setEnv();
  const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000});
  const originalFetch=global.fetch;let mediaCalled=false;
  const svg=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>');
  global.fetch=async(url,opts={})=>{
    assert.equal(opts.headers.Authorization,'Bearer token_test');
    if(String(url).includes('fields=id,mimeType,thumbnailLink'))return{ok:true,status:200,json:async()=>({id:'file_svg123',mimeType:'image/svg+xml',size:String(svg.length),parents:['folder12345']})};
    mediaCalled=true;return{ok:true,status:200,arrayBuffer:async()=>svg.buffer.slice(svg.byteOffset,svg.byteOffset+svg.byteLength)};
  };
  try{
    const res=await cloudThumbnail({httpMethod:'GET',headers:{cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'},queryStringParameters:{fileId:'file_svg123'}});
    assert.equal(res.statusCode,200,res.body);const body=JSON.parse(res.body);assert.equal(body.mimeType,'image/svg+xml');assert.equal(Buffer.from(body.base64,'base64').toString(),svg.toString());assert.equal(mediaCalled,true);
  }finally{global.fetch=originalFetch;process.env={...oldEnv};}
});

test('Gateway page exposes resumable upload, chunked download, thumbnails, and no manual Picker steps',()=>{
  const js=fs.readFileSync(path.join(root,'public/rivis-cloud/gateway.js'),'utf8');
  const html=fs.readFileSync(path.join(root,'public/rivis-cloud/index.html'),'utf8');
  assert.match(js,/d\.command === 'upload'/);
  assert.match(js,/cloud-upload-init/);
  assert.match(js,/cloud-upload-complete/);
  assert.match(js,/cloud-upload-chunk/);
  assert.doesNotMatch(js,/fetch\(init\.uploadUrl/);
  assert.match(js,/d\.command === 'download'/);
  assert.match(js,/cloud-download\?fileId=/);
  assert.match(js,/d\.command === 'thumbnail'/);
  assert.match(js,/cloud-thumbnail\?fileId=/);
  assert.doesNotMatch(html,/id="pickFolder"|id="pickSheet"|id="testBtn"|id="sendBtn"/);
  assert.match(html,/Drive JSON Database/);
  assert.doesNotMatch(html,/id="sheetState"|Google Sheets/);
});

test('Resumable status query returns authoritative accepted byte offset (Google 308)',async()=>{
 setEnv();
 const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000});
 const orig=global.fetch;let captured;
 global.fetch=async(url,opts)=>{captured={url:String(url),opts};return{ok:false,status:308,headers:{get:n=>n.toLowerCase()==='range'?'bytes=0-1048575':null},text:async()=>''};};
 try{
  const res=await cloudUploadChunk({httpMethod:'PUT',headers:{cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev','x-rivis-upload-url':'https://www.googleapis.com/upload/drive/v3/files?upload_id=resume123','x-rivis-mime-type':'image/png','x-rivis-query-status':'1','x-rivis-total-bytes':'4194304'}});
  assert.equal(res.statusCode,200,res.body);
  const body=JSON.parse(res.body);assert.equal(body.nextStart,1048576);assert.equal(body.resumed,true);assert.equal(body.done,false);
  assert.equal(captured.opts.headers['Content-Range'],'bytes */4194304');assert.equal(captured.opts.body.length,0);
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Drive status query signals completed file and does not restart upload',async()=>{
 setEnv();const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000});
 const orig=global.fetch;
 global.fetch=async()=>({ok:true,status:200,headers:{get:()=>null},text:async()=>JSON.stringify({id:'file12345',name:'cover.png',mimeType:'image/png',size:'2000'})});
 try{
  const res=await cloudUploadChunk({httpMethod:'PUT',headers:{cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev','x-rivis-upload-url':'https://www.googleapis.com/upload/drive/v3/files?upload_id=resume123','x-rivis-mime-type':'image/png','x-rivis-query-status':'1','x-rivis-total-bytes':'2000'}});
  const body=JSON.parse(res.body);assert.equal(body.done,true);assert.equal(body.file.id,'file12345');assert.equal(body.nextStart,2000);
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Drive upload chunk error reports timeout rather than hanging until RIVIS 180-second watchdog',async()=>{
 setEnv();const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000});
 const orig=global.fetch;
 global.fetch=async()=>{const e=new Error('network canceled');e.name='AbortError';throw e;};
 try{
  const res=await cloudUploadChunk({httpMethod:'PUT',isBase64Encoded:true,headers:{cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev','x-rivis-upload-url':'https://www.googleapis.com/upload/drive/v3/files?upload_id=resume123','x-rivis-mime-type':'image/png','content-range':'bytes 0-3/4'},body:Buffer.from('abcd').toString('base64')});
  assert.equal(res.statusCode,504,res.body);assert.match(JSON.parse(res.body).error,/timed out/i);
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Re-running a failed indexed upload finds existing Google Drive file and prevents duplicate upload',async()=>{
 setEnv();const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000});
 const orig=global.fetch;let calls=0;
 global.fetch=async(url,options)=>{
  calls++;assert.match(String(url),/drive\/v3\/files\?q=/);
  assert.equal(options.method,undefined);
  const q=decodeURIComponent(String(url));
  if(q.includes("name = '2026-12-21'"))
   return{ok:true,status:200,json:async()=>({files:[{id:'datefolder1',name:'2026-12-21',mimeType:'application/vnd.google-apps.folder',parents:['folder12345']}]})};
  if(q.includes("name = 'Card'"))
   return{ok:true,status:200,json:async()=>({files:[{id:'cardfolder1',name:'Card',mimeType:'application/vnd.google-apps.folder',parents:['datefolder1']}]})};
  return{ok:true,status:200,json:async()=>({files:[{id:'file12345',name:'5678_my.png',mimeType:'image/png',size:'4096',parents:['cardfolder1'],description:'RIVIS Cloud Asset · Idea idea_12345678 · generated'}]})};
 };
 try{
  const res=await cloudUploadInit({httpMethod:'POST',headers:{cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'},body:JSON.stringify({ideaId:'idea_12345678',assetId:'as_stable123',assetType:'generated',fileName:'my.png',mimeType:'image/png',size:4096,dateFolder:'2026-12-21'})});
  assert.equal(res.statusCode,200,res.body);const body=JSON.parse(res.body);
  assert.equal(body.existingFileId,'file12345');assert.equal(body.recovered,true);assert.equal(body.fileName,'5678_my.png');assert.deepEqual(body.folderPath,['Card']);assert.equal(calls,3);
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Gateway image upload has progress telemetry, bounded chunk requests, and resume support',()=>{
 const js=fs.readFileSync(path.join(root,'public/rivis-cloud/gateway.js'),'utf8');
 assert.match(js,/const chunkSize=2\*1024\*1024/);
 assert.match(js,/RIVIS_CLOUD_PROGRESS/);
 assert.match(js,/queryUploadStatus/);
 assert.match(js,/index-retry/);
 assert.match(js,/for\(let attempt=1;attempt<=2;attempt\+\+\)/);
 assert.doesNotThrow(()=>new (require('node:vm').Script)(js));
});

test('Browser Gateway upload end-to-end recovers interrupted chunk, advances progress and indexes Drive file',async()=>{
 const vm=require('node:vm');const source=fs.readFileSync(path.join(root,'public/rivis-cloud/gateway.js'),'utf8');
 const channel='a'.repeat(48),messages=[],listeners={},storage=new Map(),calls={chunks:[],status:0,index:0};
 let accepted=0,failOnce=true;
 const origin='https://rivis-cloud.pages.dev';
 const opener={postMessage(message){messages.push(message);}};
 const fakeElement=()=>({dataset:{},style:{},hidden:false,disabled:false,textContent:'',value:'',lastElementChild:{textContent:''},addEventListener(name,fn){this[name]=fn;}});
 const elements=new Map();
 const document={getElementById:id=>{if(!elements.has(id))elements.set(id,fakeElement());return elements.get(id);}};
 const json=(data,status=200)=>({ok:status<400,status,text:async()=>JSON.stringify(data)});
 const testBlob=new Blob([Buffer.alloc(4*1024*1024+111,7)],{type:'image/jpeg'});
 const fetchMock=async(url,options={})=>{
  const path=String(url).split('/api/')[1]||'';
  if(path==='gateway-config')return json({gatewayVersion:'1.3.8',storageConfigured:true,storageMode:'drive-json'});
  if(path==='session')return json({connected:true,user:{email:'test@gmail.com'}});
  if(path==='cloud-test')return json({ok:true,storageMode:'drive-json',legacyMigrationAvailable:false,folder:{name:'RIVIS'}});
  if(path==='cloud-upload-init')return json({...JSON.parse(options.body),ok:true,uploadUrl:'https://www.googleapis.com/upload/drive/v3/files?upload_id=resume_test'});
  if(path==='cloud-upload-complete'){
   calls.index++;assert.equal(JSON.parse(options.body).driveFileId,'file12345');
   return json({ok:true,asset:{driveFileId:'file12345',assetId:'as_example'}});
  }
  if(path==='cloud-upload-chunk'){
   if(options.headers['X-RIVIS-Query-Status']==='1'){
    calls.status++;return json({ok:true,done:false,nextStart:accepted});
   }
   const range=options.headers['Content-Range'];calls.chunks.push(range);
   const match=range.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
   assert.ok(match);const start=Number(match[1]),end=Number(match[2]),total=Number(match[3]);
   assert.equal(start,accepted);assert.ok(end-start+1<=2*1024*1024);
   assert.equal(options.body.size,end-start+1);
   accepted=end+1;
   if(failOnce){failOnce=false;throw new Error('simulated disconnect after Google Drive accepted bytes');}
   if(accepted===total)return json({ok:true,done:true,nextStart:total,file:{id:'file12345',name:'cover.jpg',mimeType:'image/jpeg',size:total}});
   return json({ok:true,done:false,nextStart:accepted});
  }
  throw Error('Unexpected endpoint '+url);
 };
 const win={opener,confirm:()=>true,addEventListener:(name,fn)=>{listeners[name]=fn;}};
 const sandbox={AbortSignal,isOfflineDemo:()=>false,window:win,location:new URL(origin+'/rivis-cloud/?channel='+channel),document,
  history:{replaceState(){}},sessionStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)},
  URL,Blob,AbortController,setTimeout,clearTimeout,setInterval:()=>({unref(){}}),clearInterval:()=>{},console,fetch:fetchMock};
 vm.runInNewContext(source,sandbox,{timeout:3000});
 for(let i=0;i<20;i++)await new Promise(resolve=>setImmediate(resolve));
 assert.ok(listeners.message);
 assert.equal(elements.get('gatewayVersion').textContent,'v1.3.8','Gateway label must reflect the API version');
 const port={postMessage:data=>opener.postMessage(data),close(){}};
 listeners.message({source:opener,origin:'null',data:{type:'RIVIS_CLOUD_ACK',channel,protocol:2},ports:[port]});
 assert.equal(port.onmessage,undefined,'Unapproved pairing must not accept commands');
 elements.get('pairCanvasBtn').click();
 port.onmessage({data:{type:'RIVIS_CLOUD_COMMAND',channel,requestId:'request1',command:'upload',payload:{
  ideaId:'idea12345',assetId:'as_example',fileName:'cover.jpg',mimeType:'image/jpeg',size:testBlob.size,blob:testBlob,assetType:'generated'}}});
 for(let i=0;i<40&&!messages.some(x=>x.type==='RIVIS_CLOUD_RESULT');i++)await new Promise(resolve=>setTimeout(resolve,80));
 const outcome=messages.find(x=>x.type==='RIVIS_CLOUD_RESULT');
 assert.ok(outcome,'The Gateway did not respond to the browser upload command');
 assert.equal(outcome.ok,true,JSON.stringify(outcome));
 assert.equal(outcome.result.asset.driveFileId,'file12345');
 assert.equal(calls.status,1);assert.equal(calls.index,1);
 assert.equal(calls.chunks.length,3);
 const progress=messages.filter(x=>x.type==='RIVIS_CLOUD_PROGRESS');
 assert.ok(progress.some(x=>x.stage==='retry'));
 assert.ok(progress.some(x=>x.stage==='resume'));
 assert.ok(progress.some(x=>x.stage==='done'&&x.percent===100));
});


test('Mobile upload: Gateway requests 2 MiB remote Blob chunks rather than receiving entire image via postMessage',async()=>{
 const vm=require('node:vm');const source=fs.readFileSync(path.join(root,'public/rivis-cloud/gateway.js'),'utf8');
 const channel='b'.repeat(48), messages=[], listeners={}, storage=new Map(), fetched=[];
 const origin='https://rivis-cloud.pages.dev';
 const testBlob=new Blob([Buffer.alloc(3*1024*1024+11,3)],{type:'image/jpeg'});
 const json=(data,status=200)=>({ok:status<400,status,text:async()=>JSON.stringify(data)});
 const elem=()=>({dataset:{},hidden:false,disabled:false,textContent:'',lastElementChild:{textContent:''},addEventListener(name,fn){this[name]=fn;}});
 const elements=new Map(),doc={getElementById:id=>{if(!elements.has(id))elements.set(id,elem());return elements.get(id);}};
 let bytesTransferred=0;
 const opener={postMessage(message){
   messages.push(message);
   if(message.type!=='RIVIS_CLOUD_BLOB_REQUEST')return;
   assert.ok(message.end-message.start<=2*1024*1024,'window bridge chunk too large');
   setImmediate(async()=>{
    const buffer=await testBlob.slice(message.start,message.end).arrayBuffer();
    bytesTransferred+=buffer.byteLength;
    port.onmessage({data:{type:'RIVIS_CLOUD_BLOB_RESPONSE',channel,requestId:message.requestId,chunkId:message.chunkId,start:message.start,end:message.end,buffer}});
   });
 }};
 let accepted=0,requests=0;
 const fetchMock=async(url,options={})=>{
   const api=String(url).split('/api/')[1]||'';
   if(api==='gateway-config')return json({gatewayVersion:'1.3.8',storageConfigured:true,storageMode:'drive-json'});
   if(api==='session')return json({connected:true,user:{email:'test@gmail.com'}});
   if(api==='cloud-test')return json({ok:true,storageMode:'drive-json',legacyMigrationAvailable:false,folder:{name:'RIVIS'}});
   if(api==='cloud-upload-init')return json({...JSON.parse(options.body),uploadUrl:'https://www.googleapis.com/upload/drive/v3/files?upload_id=stream123'});
   if(api==='cloud-upload-complete')return json({ok:true,asset:{driveFileId:'file_test_stream123',assetId:'as_test_stream123'}});
   if(api==='cloud-upload-chunk'){
    const m=options.headers['Content-Range'].match(/^bytes (\d+)-(\d+)\/(\d+)$/);
    assert.ok(m,'valid Content-Range');
    const start=+m[1],end=+m[2],total=+m[3];
    assert.equal(start,accepted);assert.equal(options.body.size,end-start+1);
    fetched.push(options.body.size);requests++;accepted=end+1;
    if(accepted===total)return json({ok:true,done:true,nextStart:accepted,file:{id:'file_test_stream123',name:'test.jpg',mimeType:'image/jpeg',size:total}});
    return json({ok:true,done:false,nextStart:accepted});
   }
   throw Error('Unexpected '+api);
 };
 const win={opener,confirm:()=>true,addEventListener:(name,fn)=>{listeners[name]=fn;}};
 const sandbox={AbortSignal,isOfflineDemo:()=>false,window:win,location:new URL(origin+'/rivis-cloud/?channel='+channel),document:doc,history:{replaceState(){}},sessionStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)},URL,Blob,ArrayBuffer,AbortController,setTimeout,clearTimeout,setInterval:()=>({unref(){}}),clearInterval:()=>{},console,fetch:fetchMock};
 vm.runInNewContext(source,sandbox,{timeout:3000});
 for(let i=0;i<20;i++)await new Promise(resolve=>setImmediate(resolve));
 const port={postMessage:data=>opener.postMessage(data),close(){}};
 listeners.message({source:opener,origin:'null',data:{type:'RIVIS_CLOUD_ACK',channel,protocol:2},ports:[port]});
 assert.equal(port.onmessage,undefined,'Unapproved pairing must not accept commands');
 elements.get('pairCanvasBtn').click();
 const uploadPayload={ideaId:'idea_test123',assetId:'as_test_stream123',fileName:'test.jpg',mimeType:'image/jpeg',size:testBlob.size,assetType:'generated',streamedBlob:true};
 assert.equal('blob' in uploadPayload,false,'Full Blob must not be transferred in command header');
 port.onmessage({data:{type:'RIVIS_CLOUD_COMMAND',channel,requestId:'requestStream123',command:'upload',payload:uploadPayload}});
 for(let i=0;i<80&&!messages.some(m=>m.type==='RIVIS_CLOUD_RESULT');i++)await new Promise(resolve=>setTimeout(resolve,70));
 const result=messages.find(m=>m.type==='RIVIS_CLOUD_RESULT');
 assert.ok(result,'Gateway did not complete streamed upload');
 assert.equal(result.ok,true,JSON.stringify(result));
 assert.equal(result.result.asset.driveFileId,'file_test_stream123');
 assert.equal(requests,2);assert.equal(bytesTransferred,testBlob.size);
 assert.ok(messages.some(m=>m.type==='RIVIS_CLOUD_PROGRESS'&&m.stage==='init'));
 assert.ok(messages.some(m=>m.type==='RIVIS_CLOUD_PROGRESS'&&m.stage==='done'));
 assert.ok(messages.filter(m=>m.type==='RIVIS_CLOUD_BLOB_REQUEST').every(m=>m.end-m.start<=2*1024*1024));
});


test('RIVIS source bridge accepts numeric chunk IDs and rejects invalid IDs and byte ranges', async () => {
 const vm=require('node:vm');
 const source=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const start=source.indexOf(" if(d.type==='RIVIS_CLOUD_BLOB_REQUEST'){");
 const end=source.indexOf(" if(d.type==='RIVIS_CLOUD_PROGRESS'){",start);
 assert.ok(start>=0&&end>start,'Cloud Blob bridge handler missing');
 const maxChunk=2*1024*1024;
 const messages=[],blob=new Blob([Buffer.alloc(maxChunk+8,31)],{type:'image/jpeg'});
 const pending=new Map([['req_ok',{blob,renew(){}}]]);
 const popup={closed:false,postMessage(message){messages.push(message);}};
 const handle=vm.runInNewContext('(function(d){'+source.slice(start,end)+'})',{
  cloudPending:pending,gatewayPopup:popup,gatewayPort:popup,gatewayChannel:'test-channel',
  GATEWAY_ORIGIN:'https://rivis-cloud.pages.dev'
 },{timeout:3000});
 const ask=async(chunkId,start,end)=>{
  const before=messages.length;
  handle({type:'RIVIS_CLOUD_BLOB_REQUEST',requestId:'req_ok',chunkId,start,end});
  for(let n=0;n<12&&messages.length===before;n++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(messages.length,before+1,'Bridge did not reply to requested chunk');
  return messages.at(-1);
 };
 const first=await ask('1',0,maxChunk);
 assert.equal(first.error,null,'Numeric chunkId must be accepted');
 assert.equal(first.buffer.byteLength,maxChunk);
 const last=await ask('2',maxChunk,blob.size);
 assert.equal(last.error,null,'Last partial chunk must be accepted');
 assert.equal(last.buffer.byteLength,8);
 assert.match((await ask('abc',0,64)).error,/tidak valid/i,'Non-numeric ID must fail');
 assert.match((await ask('3',0,maxChunk+1)).error,/tidak valid/i,'Oversize chunk must fail');
 assert.match((await ask('4',0,blob.size+1)).error,/tidak valid/i,'Out-of-bounds chunk must fail');
});



test('Cloud Gallery removes its JSON but moves original Drive image to Trash',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000}),orig=global.fetch,mock=driveJsonMock();global.fetch=mock.fetch;
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  mock.files.set('driveFile123',{id:'driveFile123',name:'as_demo_photo.png',mimeType:'image/png',parents:['folder12345'],description:'RIVIS Cloud Asset · Idea idea_delete_test · generated'});
  await handler({httpMethod:'POST',headers,body:JSON.stringify({action:'save',idea:{ideaId:'idea_delete_test',conceptName:'Delete Fixture'},assets:[{assetId:'as_demo',ideaId:'idea_delete_test',driveFileId:'driveFile123',assetType:'generated'}]})});
  const deleting=await handler({httpMethod:'POST',headers,body:JSON.stringify({action:'delete',permanent:true,ideaId:'idea_delete_test'})});
  assert.equal(deleting.statusCode,200,deleting.body);assert.equal(JSON.parse(deleting.body).permanent,true);
  const listed=await handler({httpMethod:'GET',headers,queryStringParameters:{action:'list'}});
  assert.deepEqual(JSON.parse(listed.body).ideas,[]);
  assert.equal(mock.files.get('driveFile123')?.trashed,true);
  assert.equal([...mock.files.values()].some(x=>x.name==='RIVIS_IDEA_idea_delete_test.json'),false);
 }finally{global.fetch=orig;process.env={...oldEnv};}
});


test('RIVIS Cloud Gallery UI and Save All progress support one-row mobile actions and safe remove',()=>{
 const source=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const gatewaySource=fs.readFileSync(path.join(root,'public/rivis-cloud/gateway.js'),'utf8');
 assert.match(source,/rivis-library-action-row/);
 assert.match(source,/grid-template-columns:minmax\(0,1\.28fr\)/);
 assert.match(source,/#saveAllToCloudBtn\.inner-progress/);
 assert.match(source,/cloudBulkProgress\.onProgress\(d\)/);
 assert.match(source,/window\.RIVIS_DELETE_CLOUD_IDEA=deleteCloudGalleryIdea/);
 assert.match(source,/dataset\.confirmDelete/);
 assert.match(gatewaySource,/d\.command === 'archive' \|\| d\.command === 'delete'/);
});

test('Library storage estimate avoids JSON stringifying full 4K Series image payloads',()=>{
 const source=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const backupStart=source.indexOf('function compactLibraryBackup(');
 const backupEnd=source.indexOf('\nasync function initializePersistentLibrary',backupStart);
 const estimateStart=source.indexOf('function estimateSavedLibraryBytes(');
 const estimateEnd=source.indexOf('\nfunction refreshStorageStatus()',estimateStart);
 assert.ok(backupStart>0&&backupEnd>backupStart&&estimateStart>0&&estimateEnd>estimateStart);
 const funcs=source.slice(backupStart,backupEnd)+'\n'+source.slice(estimateStart,estimateEnd);
 const {compactLibraryBackup,estimateSavedLibraryBytes}=vm.runInNewContext(
  funcs+'\n({compactLibraryBackup,estimateSavedLibraryBytes})',{Blob});
 const image='data:image/png;base64,'+'A'.repeat(400000);
 const idea={ideaId:'series_test',seriesAnchorImageUrl:image,generatedImageUrl:image,
  seriesScenes:[{sceneId:'scene_1',generatedImageUrl:image,generatedImagePreviewUrl:image}]};
 const backup=compactLibraryBackup([idea]);
 assert.ok(!JSON.stringify(backup).includes('data:image/'),'metadata fallback must exclude image bytes');
 assert.equal(idea.seriesScenes[0].generatedImageUrl,image,'original image payload must remain untouched');
 const bytes=estimateSavedLibraryBytes([idea]);
 assert.ok(bytes>=1_200_000&&bytes<1_300_000,'estimate must account for all four image payloads');
});

test('Cloud Gallery compact Series summary preserves earlier full scene metadata',()=>{
 const source=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const start=source.indexOf('function mergeCloudSeriesGalleryItem('),end=source.indexOf('\nfunction cloudSeriesPreviewAssets(',start);
 assert.ok(start>0&&end>start);
 const merge=vm.runInNewContext(source.slice(start,end)+'\nmergeCloudSeriesGalleryItem',{});
 const prior={productionType:'series',seriesLength:2,seriesScenes:[
  {sceneId:'scene_1',sceneTitle:'Arrival',metadata:{stockTitle:'Arrival Scene'}},
  {sceneId:'scene_2',sceneTitle:'Departure',metadata:{stockTitle:'Departure Scene'}}],cloudAssets:[]};
 const incoming={productionType:'series',seriesLength:2,seriesScenes:[
  {sceneId:'scene_1',sceneTitle:'Arrival Updated'},{sceneId:'scene_2',sceneTitle:'Departure'}],
  cloudAssets:[{sceneId:'scene_1',assetType:'generated',driveFileId:'drive_1'},{sceneId:'scene_2',assetType:'generated',driveFileId:'drive_2'}]};
 const merged=merge(incoming,prior);
 assert.equal(merged.seriesScenes.length,2);
 assert.equal(merged.seriesScenes[0].metadata.stockTitle,'Arrival Scene');
 assert.equal(merged.seriesScenes[0].sceneTitle,'Arrival Updated');
 assert.equal(merged.seriesScenes[1].metadata.stockTitle,'Departure Scene');
 assert.equal(merged.cloudAssets.length,2);
});

test('Mobile Cloud Gallery deletion uses a compact status label and readable button',()=>{
 const source=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 assert.match(source,/rv-cloud-gallery-actions\{grid-template-columns:minmax\(0,1fr\) minmax\(0,1fr\) minmax\(68px,\.55fr\)/);
 assert.match(source,/button\.textContent='Hapus…'/);
 assert.match(source,/Sedang menghapus item Cloud Gallery/);
 assert.doesNotMatch(source,/button\.textContent='Menghapus\.\.\.'/);
});

function createCloudDeleteHarness(){
 const source=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const start=source.indexOf('let cloudGalleryDeleteBusy=false;');
 const end=source.indexOf('\nasync function saveCardToCloud(',start);
 assert.ok(start>0&&end>start,'Cloud Gallery deletion source found');
 let resolveCommand,rejectCommand;
 const command=new Promise((resolve,reject)=>{resolveCommand=resolve;rejectCommand=reject;});
 const ui={renderCount:0,refreshCount:0,toasts:[],cacheCleared:0};
 const context={
  gatewayVerified:true,
  cloudGalleryItems:[{ideaId:'idea_one',conceptName:'Original'},{ideaId:'idea_two',conceptName:'Other'}],
  cloudGalleryTotal:2,cloudGalleryPage:1,cloudGalleryNavigationId:0,
  cloudGalleryMutationRevision:0,cloudGalleryPrefetchTimer:null,
  cloudGallerySelectedIds:new Set(['idea_one']),cloudGalleryAllIds:new Set(['idea_one','idea_two']),cloudGallerySelectionRevision:0,cloudGcToken:0,scheduleCloudGc(){return 0;},
  cloudGalleryPageRequests:new Map(),cloudGalleryPageCache:new Map(),
  CLOUD_GALLERY_CACHE_KEY:'test-cloud-cache',CLOUD_GALLERY_PAGE_SIZE:20,
  clearTimeout:()=>{},setTimeout:()=>0,
  localStorage:{removeItem:()=>{ui.cacheCleared++;}},
  showToast:(...args)=>ui.toasts.push(args),
  cloudSyncStatus:()=>{},
  updateCloudGallerySelectionUI:()=>{},
  renderCloudGallery:()=>{ui.renderCount++;},
  refreshCloudGallery:async()=>{ui.refreshCount++;},
  sendCloudCommand:(action,data)=>{
   assert.equal(action,'delete');
   assert.equal(data.ideaId,'idea_one');
   return command;
  }
 };
 const {deleteCloudGalleryIdea}=vm.runInNewContext(
  source.slice(start,end)+'\n({deleteCloudGalleryIdea})',context);
 const button={dataset:{confirmDelete:'idea_one'},isConnected:true,disabled:false,textContent:'Yakin?',
  setAttribute:()=>{},removeAttribute:()=>{}};
 return {context,ui,button,deleteCloudGalleryIdea,resolveCommand,rejectCommand};
}

test('Cloud Gallery deletion removes card immediately without waiting for a second Drive list',async()=>{
 const h=createCloudDeleteHarness();
 const pending=h.deleteCloudGalleryIdea('idea_one',h.button);
 assert.deepEqual(h.context.cloudGalleryItems.map(x=>x.ideaId),['idea_two']);
 assert.equal(h.context.cloudGalleryTotal,1);
 assert.equal(h.ui.refreshCount,0);
 assert.equal(h.context.cloudGallerySelectedIds.has('idea_one'),false);
 h.resolveCommand({ok:true,permanent:true,assetDisposition:'trash',trashedDriveFiles:2,deletedDriveFiles:1});
 assert.equal(await pending,true);
 assert.equal(h.ui.refreshCount,0,'No full Drive list after successful delete');
 assert.equal(h.ui.cacheCleared,1);
});

test('Cloud Gallery deletion restores card immediately when Drive rejects delete',async()=>{
 const h=createCloudDeleteHarness();
 const pending=h.deleteCloudGalleryIdea('idea_one',h.button);
 assert.equal(h.context.cloudGalleryItems.length,1);
 h.rejectCommand(new Error('Drive temporarily unavailable'));
 assert.equal(await pending,false);
 assert.deepEqual(h.context.cloudGalleryItems.map(x=>x.ideaId),['idea_one','idea_two']);
 assert.equal(h.context.cloudGalleryTotal,2);
 assert.equal(h.context.cloudGallerySelectedIds.has('idea_one'),true);
 assert.equal(h.ui.refreshCount,0);
 assert.ok(h.ui.toasts.some(row=>row[1]==='error'));
});

test('Gallery removal: Series images and SVG reference moved concurrently to Drive Trash',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'test-token',refresh_token:'refresh-token',expires_at:Date.now()+3600000}),orig=global.fetch,mock=driveJsonMock();
 const ideaId='series_delete123',ids=['scene_file_111','scene_file_222','scene_file_333','reference_svg_1'];
 const assets=ids.map((driveFileId,i)=>({assetId:'asset_scene_'+i,ideaId,assetType:i===3?'reference':'generated',sceneId:i===3?'':'scene_'+i,driveFileId}));
 for(let i=0;i<assets.length;i++)mock.files.set(ids[i],{id:ids[i],name:assets[i].assetId+'_file'+i,mimeType:i===3?'image/svg+xml':'image/png',parents:['folder12345'],description:'RIVIS Cloud Asset · Idea '+ideaId+' · '+assets[i].assetType});
 let active=0,maxActive=0;
 global.fetch=async(url,options={})=>{
  if(options.method==='PATCH'&&ids.some(id=>String(url).includes('/'+id+'?'))){
   active++;maxActive=Math.max(maxActive,active);
   await new Promise(resolve=>setTimeout(resolve,10));
   try{return await mock.fetch(url,options);}finally{active--;}
  }
  return mock.fetch(url,options);
 };
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const saved=await handler({httpMethod:'POST',headers,body:JSON.stringify({action:'save',idea:{ideaId,productionType:'series',seriesScenes:[{sceneId:'scene_0'},{sceneId:'scene_1'},{sceneId:'scene_2'}]},assets})});
  assert.equal(saved.statusCode,200,saved.body);
  const result=await handler({httpMethod:'POST',headers,body:JSON.stringify({action:'delete',permanent:true,ideaId})});
  assert.equal(result.statusCode,200,result.body);
  const data=JSON.parse(result.body);
  assert.equal(data.trashedDriveFiles,4,'Four image/reference files are moved to Trash');
   assert.equal(data.deletedDriveFiles,1,'Only the card JSON is permanently deleted');
  assert.equal(data.skippedUnverifiedAssets,0);
  for(const id of ids)assert.equal(mock.files.get(id)?.trashed,true,id+' must be in Trash');
  assert.ok(maxActive>=2,'Drive images should be removed in parallel');
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Permanent delete protects an asset shared by another Gallery card',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'test-token',refresh_token:'refresh-token',expires_at:Date.now()+3600000}),orig=global.fetch,mock=driveJsonMock();global.fetch=mock.fetch;
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const id='shared_file_123',assetId='shared_asset_123';
  mock.files.set(id,{id,name:assetId+'_photo.png',mimeType:'image/png',parents:['folder12345'],description:'RIVIS Cloud Asset · Idea idea_share_a · generated'});
  for(const ideaId of ['idea_share_a','idea_share_b']){
   const res=await handler({httpMethod:'POST',headers,body:JSON.stringify({action:'save',idea:{ideaId},assets:[{assetId,assetType:'generated',driveFileId:id,ideaId}]})});
   assert.equal(res.statusCode,200,res.body);
  }
  const del=await handler({httpMethod:'POST',headers,body:JSON.stringify({action:'delete',permanent:true,ideaId:'idea_share_a'})});
  assert.equal(del.statusCode,200,del.body);
  assert.equal(JSON.parse(del.body).skippedSharedAssets,1);
  assert.equal(mock.files.has(id),true,'Referenced file must remain for the other card');
  const listed=JSON.parse((await handler({httpMethod:'GET',headers,queryStringParameters:{action:'list'}})).body);
  assert.deepEqual(listed.ideas.map(x=>x.ideaId),['idea_share_b']);
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Permanent delete never removes a Drive asset outside the configured folder',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'test-token',refresh_token:'refresh-token',expires_at:Date.now()+3600000}),orig=global.fetch,mock=driveJsonMock();global.fetch=mock.fetch;
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const ideaId='idea_external_1',id='external_file_123';
  mock.files.set(id,{id,name:'personal_photo.png',mimeType:'image/png',parents:['private_folder'],description:'Personal photo'});
  const saved=await handler({httpMethod:'POST',headers,body:JSON.stringify({action:'save',idea:{ideaId},assets:[{assetId:'external_asset',assetType:'generated',driveFileId:id,ideaId}]})});
  assert.equal(saved.statusCode,200,saved.body);
  const deleted=await handler({httpMethod:'POST',headers,body:JSON.stringify({action:'delete',permanent:true,ideaId})});
  assert.equal(deleted.statusCode,200,deleted.body);
  assert.equal(JSON.parse(deleted.body).skippedUnverifiedAssets,1);
  assert.equal(mock.files.has(id),true,'Unrelated files must not be deleted');
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Permanent delete retains its JSON and catalog entry after Drive delete failure, then succeeds on retry',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'test-token',refresh_token:'refresh-token',expires_at:Date.now()+3600000}),orig=global.fetch,mock=driveJsonMock();
 const ideaId='idea_retry_123',id='failed_file_123';
 mock.files.set(id,{id,name:'retry_asset_photo.png',mimeType:'image/png',parents:['folder12345'],description:'RIVIS Cloud Asset · Idea '+ideaId+' · generated'});
 let failure=true;
 global.fetch=async(url,opts={})=>{
  if(failure&&opts.method==='PATCH'&&String(url).includes('/'+id+'?'))
   return mock.response({error:{message:'Temporary unavailable'}},503);
  return mock.fetch(url,opts);
 };
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const saved=await handler({httpMethod:'POST',headers,body:JSON.stringify({action:'save',idea:{ideaId},assets:[{assetId:'retry_asset',assetType:'generated',driveFileId:id,ideaId}]})});
  assert.equal(saved.statusCode,200,saved.body);
  const first=await handler({httpMethod:'POST',headers,body:JSON.stringify({action:'delete',permanent:true,ideaId})});
  assert.equal(first.statusCode,502,first.body);
  assert.equal(mock.files.has(id),true);
  assert.ok([...mock.files.values()].some(x=>x.name==='RIVIS_IDEA_'+ideaId+'.json'));
  failure=false;
  const second=await handler({httpMethod:'POST',headers,body:JSON.stringify({action:'delete',permanent:true,ideaId})});
  assert.equal(second.statusCode,200,second.body);
  assert.equal(JSON.parse(second.body).permanent,true);
  assert.equal(mock.files.get(id)?.trashed,true);
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Google Drive Trash cleanup is safe to retry when an image is already trashed',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'test-token',refresh_token:'refresh-token',expires_at:Date.now()+3600000});
 const orig=global.fetch,mock=driveJsonMock();global.fetch=mock.fetch;
 const ideaId='idea_trash_retry_1',fileId='image_already_trashed_123';
 mock.files.set(fileId,{id:fileId,name:'asset_trash_photo.png',mimeType:'image/png',parents:['folder12345'],
  description:'RIVIS Cloud Asset · Idea '+ideaId+' · generated',trashed:true});
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const saved=await handler({httpMethod:'POST',headers,body:JSON.stringify({action:'save',idea:{ideaId},assets:[{assetId:'asset_trash',ideaId,assetType:'generated',driveFileId:fileId}]})});
  assert.equal(saved.statusCode,200,saved.body);
  const response=await handler({httpMethod:'POST',headers,body:JSON.stringify({action:'delete',permanent:true,ideaId})});
  assert.equal(response.statusCode,200,response.body);
  const result=JSON.parse(response.body);
  assert.equal(result.assetDisposition,'trash');
  assert.equal(result.trashedDriveFiles,0);
  assert.equal(result.alreadyTrashedFiles,1);
  assert.equal(result.deletedDriveFiles,1);
  assert.equal(mock.files.get(fileId)?.trashed,true,'Existing Trash item remains recoverable');
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Cloud archive remains reversible and preserves Google Drive files',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'test-token',refresh_token:'refresh-token',expires_at:Date.now()+3600000}),orig=global.fetch,mock=driveJsonMock();global.fetch=mock.fetch;
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const ideaId='idea_archive_1';
  const saved=await handler({httpMethod:'POST',headers,body:JSON.stringify({action:'save',idea:{ideaId}})});
  assert.equal(saved.statusCode,200,saved.body);
  const archive=await handler({httpMethod:'POST',headers,body:JSON.stringify({action:'archive',ideaId})});
  assert.equal(archive.statusCode,200,archive.body);
  assert.equal(JSON.parse(archive.body).status,'Archived');
  assert.ok([...mock.files.values()].some(x=>x.name==='RIVIS_IDEA_'+ideaId+'.json'));
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Permanent Gallery deletion avoids redundant gateway state check and requires a second confirmation',()=>{
 const gateway=fs.readFileSync(path.join(root,'public/rivis-cloud/gateway.js'),'utf8');
 const support=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 assert.match(gateway,/if\(d\.command==='archive'\)\{\s*await ensureCloudMigration\(d\.requestId\)/);
 assert.match(gateway,/if\(result\?\.pending!==true\)break/);
 assert.match(gateway,/delete-.*result\.phase/);
 assert.match(gateway,/d\.command==='delete'\?'Menghapus file Google Drive/);
 assert.match(support,/result\?\.softDeleted===true/);
 assert.match(support,/File kartu masuk Trash setelah masa Urungkan\. Metadata gabungan\/manifest di Files tetap disimpan/);
 assert.match(support,/trash-pending|softDeleted/);
 assert.match(support,/skippedSharedAssets/);
});

test('RIVIS Adobe Stock CSV raster uses .jpeg instead of .jpg, preserves PNG and SVG',()=>{
 const source=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const start=source.indexOf('function getMetadataAssetFilename('),end=source.indexOf('\nfunction buildAdobeStockCsvRow(',start);
 assert.ok(start>0&&end>start,'Metadata filename builder is present');
 const sandbox={AbortSignal,isOfflineDemo:()=>false,getCardBaseFilename:()=> 'a123_example',isRasterIdea:idea=>idea.raster,
  rasterSnapshot:idea=>({format:idea.format||'jpg'})};
 const filename=vm.runInNewContext(source.slice(start,end)+'\ngetMetadataAssetFilename',sandbox);
 assert.equal(filename({raster:true,format:'jpg'}),'a123_example-edt.jpeg');
 assert.equal(filename({raster:true,format:'jpeg'},'preview.jpg'),'a123_example-edt.jpeg');
 assert.equal(filename({raster:true,format:'png'}),'a123_example-edt.png');
 assert.equal(filename({raster:true,format:'jpg'},'preview.png'),'a123_example-edt.png');
 assert.equal(filename({raster:false,format:'jpg'}),'a123_example-edt.svg');
 // CSV changes must not rewrite the actual exported JPG filename.
 assert.match(source,/const format=mode==='vector'\|\|mode==='png-transparent'\?'png':\(p\.format==='png'\?'png':'jpg'\)/);
});

test('METADATA Generator CSV maps .jpg to .jpeg without renaming source image',()=>{
 const html=fs.readFileSync(path.join(root,'hybrid/rivis.meta-gen.html'),'utf8');
 const helperStart=html.indexOf('function csvRasterFilename('),helperEnd=html.indexOf('\nfunction platformKeywords(',helperStart);
 const rowStart=html.indexOf('function csvRow('),rowEnd=html.indexOf('\nfunction exportCsv(',rowStart);
 assert.ok(helperStart>0&&helperEnd>helperStart&&rowStart>0&&rowEnd>rowStart,'CSV mapping source found');
 const sandbox={AbortSignal,isOfflineDemo:()=>false,platform:'adobe',platformKeywords:e=>e.metadata.tags,targetFilename:e=>e.filename};
 const run=vm.runInNewContext(html.slice(helperStart,helperEnd)+'\n'+html.slice(rowStart,rowEnd)+'\n({csvRasterFilename,csvRow})',sandbox);
 const sample={filename:'product_photo.jpg',metadata:{title:'Product photo',tags:['product','photo']},category:'8'};
 assert.equal(run.csvRow(sample)[0],'product_photo.jpeg');
 assert.equal(run.csvRasterFilename('photo.JPG'),'photo.jpeg');
 assert.equal(run.csvRasterFilename('photo.jpeg'),'photo.jpeg');
 assert.equal(run.csvRasterFilename('photo.png'),'photo.png');
 assert.equal(run.csvRasterFilename('vector.svg'),'vector.svg');
 assert.equal(sample.filename,'product_photo.jpg','Input image filename must not change');
 assert.equal(run.csvRow(sample,new Map([[sample,'album.jpg']]))[0],'album.jpeg');
});

test('Discover Auto Generate checkbox is beside Idea Count, persists OFF by default and hides in mini mode',()=>{
 const source=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const markup=source.indexOf('id=\\\"ideaCountSelect\\\"');
 const checkbox=source.indexOf('id=\\\"discoverAutoGenerateCheckbox\\\"');
 const discover=source.indexOf('id=\\\"discoverIdeasBtn\\\"');
 assert.ok(markup>0&&checkbox>markup&&discover>checkbox,'checkbox must sit between count and Discover button');
 assert.match(source,/id=\\\"discoverAutoGenerateCheckbox\\\" type=\\\"checkbox\\\"/);
 assert.match(source,/safeStorageGet\(DISCOVER_AUTO_GENERATE_KEY,'false'\)==='true'/);
 assert.match(source,/#ideaDiscoverActionBar\.is-compact #discoverAutoGenerateControl/);
});

test('Discover Auto Generate schedules Image All first, Meta All after image final, never cancels a running batch',async()=>{
 const source=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const start=source.indexOf("const DISCOVER_AUTO_GENERATE_KEY='rvis_discover_auto_generate_v1';");
 const end=source.indexOf('\nfunction setDiscoverBarCollapsed(',start);
 assert.ok(start>0&&end>start,'Auto Generate implementation must exist');
 const timers=[],runs=[],saved=new Map(),checkbox={checked:false},batchState={images:null,meta:null};
 const sandbox={AbortSignal,isOfflineDemo:()=>false,
  byId:id=>id==='discoverAutoGenerateCheckbox'?checkbox:{id},
  safeStorageSet:(key,value)=>saved.set(key,value),
  setTimeout:fn=>{timers.push(fn);return 1;},
  batchState,
  handleGenerateAllImages:async()=>runs.push('image'),
  handleGenerateAllMetadata:async()=>runs.push('meta'),
  showToast:()=>{},
  console
 };
 const api=vm.runInNewContext(source.slice(start,end)+'\n({setDiscoverAutoGenerate,scheduleDiscoverAutoGeneration,resumePendingDiscoverAutoBatch})',sandbox);
 api.setDiscoverAutoGenerate(true);
 assert.equal(saved.get('rvis_discover_auto_generate_v1'),'true');
 api.scheduleDiscoverAutoGeneration();api.scheduleDiscoverAutoGeneration();
 assert.equal(timers.length,1,'Duplicate scheduling must be prevented');
 timers.shift()();
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(runs,['image'],'Meta All must wait for image final + Visual Preflight');
 api.resumePendingDiscoverAutoBatch('images');
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(runs,['image','meta'],'Meta All starts after Image All finishes');
 batchState.images={abort:()=>{throw Error('Existing Image All must not be cancelled');}};
 api.scheduleDiscoverAutoGeneration();
 timers.shift()();
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(runs,['image','meta'],'Running Image All must not be cancelled and Meta All must wait');
 batchState.images=null;
 api.resumePendingDiscoverAutoBatch('images');
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(runs,['image','meta','image'],'Queued Image All must resume when prior batch finishes');
 api.resumePendingDiscoverAutoBatch('images');
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(runs,['image','meta','image','meta'],'Queued Meta All follows the resumed Image All');
 api.setDiscoverAutoGenerate(false);
 api.scheduleDiscoverAutoGeneration();timers.shift()();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(runs.length,4,'Turning the checkbox off must stop a pending launch');
});

test('Discover save uses only the main Auto Generate checkbox for Series and single ideas',async()=>{
 const source=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const start=source.indexOf('async function saveGeneratedIdeasToLibrary(');
 const end=source.indexOf('\nfunction isRasterMedium(',start);
 assert.ok(start>0&&end>start);
 const calls=[],checkbox={checked:true};
 const sandbox={AbortSignal,isOfflineDemo:()=>false,
  state:{savedIdeas:[],discoveredIdeas:[],refImageUrl:null,referenceFingerprint:null,refMode:'STYLE REFERENCE',productionType:'series'},
  byId:id=>id==='discoverAutoGenerateCheckbox'?checkbox:{id},
  ensureConceptBlueprint:()=>{},persistSavedIdeas:()=>true,updateBadges:()=>{},
  switchTab:()=>calls.push('library'),updateFloatingShortcut:()=>{},
  scheduleDiscoverAutoGeneration:()=>calls.push('image-and-meta'),
  setTimeout:()=>{throw Error('Legacy Series auto-generator must not be scheduled')},
  batchState:{images:null}
 };
 const save=vm.runInNewContext(source.slice(start,end)+'\nsaveGeneratedIdeasToLibrary',sandbox);
 assert.equal(await save([{ideaId:'auto_idea_001'}]),1);
 assert.deepEqual(calls,['library','image-and-meta']);
 checkbox.checked=false;
 assert.equal(await save([{ideaId:'auto_idea_002'}]),1);
 assert.deepEqual(calls,['library','image-and-meta','library'],
  'Unchecked Auto Generate must not start image-only automation in Series');
 sandbox.state.productionType='single';checkbox.checked=true;
 assert.equal(await save([{ideaId:'auto_idea_003'}]),1);
 assert.deepEqual(calls,['library','image-and-meta','library','library','image-and-meta']);
});

test('Auto Generate resumes deferred image and metadata batches after completion',()=>{
 const ai=fs.readFileSync(path.join(root,'hybrid/rivis.ai.js'),'utf8');
 assert.match(ai,/batchState\.images=null;[\s\S]*?resumePendingDiscoverAutoBatch\('images'\)/);
 assert.match(ai,/batchState\.meta=null;[\s\S]*?resumePendingDiscoverAutoBatch\('meta'\)/);
 // Old Series checkbox must not launch Image All separately.
 const support=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 assert.match(support,/if\(autoDiscover\)scheduleDiscoverAutoGeneration\(\)/);
 assert.doesNotMatch(support,/seriesAutoGenerateCheckbox|seriesAutoGenerate/);
});

test('Series panel keeps continuity settings but no longer renders duplicate Auto Generate',()=>{
 const support=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const ai=fs.readFileSync(path.join(root,'hybrid/rivis.ai.js'),'utf8');
 assert.match(support,/seriesContinuityLockCheckbox/);
 assert.match(support,/seriesAnchorReferenceCheckbox/);
 assert.match(support,/id=\\\"discoverAutoGenerateCheckbox\\\"/);
 assert.doesNotMatch(support,/Auto-generate all scenes after Save All|seriesAutoGenerateCheckbox|seriesAutoGenerate/);
 assert.doesNotMatch(ai,/seriesAutoGenerateCheckbox|seriesAutoGenerate/);
 assert.match(support,/SERIES CONTINUITY/);
});

test('Discover Auto Generate follows purple-indigo-blue theme of adjacent Discover button',()=>{
 const source=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const control=source.match(/#ideaDiscoverActionBar #discoverAutoGenerateControl\{([^}]+)\}/)?.[1]||'';
 const checkbox=source.match(/#ideaDiscoverActionBar #discoverAutoGenerateCheckbox\{([^}]+)\}/)?.[1]||'';
 const active=source.match(/#ideaDiscoverActionBar #discoverAutoGenerateControl:has\(input:checked\)\{([^}]+)\}/)?.[1]||'';
 assert.match(control,/linear-gradient\(135deg,rgba\(76,29,149/);
 assert.match(control,/color:#ddd6fe/);
 assert.match(checkbox,/accent-color:#818cf8/);
 assert.match(active,/linear-gradient\(135deg,rgba\(124,58,237/);
 assert.match(active,/rgba\(37,99,235/);
 assert.doesNotMatch(control+checkbox+active,/#22c55e|rgba\(6,95,70/);
});

test('Discover checkbox is labeled Auto Process in UI, accessibility and notifications',()=>{
 const source=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 assert.match(source,/Auto<br\/>Process/);
 assert.match(source,/Auto Process Image All dan Meta All/);
 assert.match(source,/Auto Process: Image All dulu; Meta All sesudah image final/);
 assert.match(source,/Auto Process aktif: batch yang masih berjalan/);
 assert.doesNotMatch(source,/Auto<br\/>Generate|aria-label=\\\"Auto Generate Image All dan Meta All/);
 assert.match(source,/DISCOVER_AUTO_GENERATE_KEY/,'Existing storage key is preserved for user preferences');
});

test('Cutout Ready rejects checkerboard gradients and subject touching image border',()=>{
 const source=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const start=source.indexOf('function rivisCutoutInspectPixels('),end=source.indexOf('\nasync function rivisCutoutInspectUrl(',start);
 assert.ok(start>0&&end>start,'Pixel-inspection implementation must exist');
 const inspect=vm.runInNewContext(source.slice(start,end)+'\nrivisCutoutInspectPixels',{Uint8Array,Uint32Array,Math,Array,parseInt});
 const w=100,h=100,bg=[236,239,243];
 const make=(callback)=>{
  const data=new Uint8ClampedArray(w*h*4);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
   const k=(y*w+x)*4,rgb=callback(x,y);
   data[k]=rgb[0];data[k+1]=rgb[1];data[k+2]=rgb[2];data[k+3]=255;
  }
  return data;
 };
 const sample=make((x,y)=>x>=28&&x<=72&&y>=28&&y<=72?[220,40,55]:bg);
 const qc=inspect(sample,w,h,'#ECEFF3');
 assert.equal(qc.ok,true,qc.reason);
 assert.equal(qc.mask[0],1,'Outer background remains removable');
 assert.equal(qc.mask[50*w+50],0,'Original illustration must not be masked');
 assert.ok(qc.backgroundShare>.7&&qc.backgroundShare<.9);
 const checkerboard=make((x,y)=>(Math.floor(x/8)+Math.floor(y/8))%2===0?bg:[150,155,160]);
 const checker=inspect(checkerboard,w,h,'#ECEFF3');
 assert.equal(checker.ok,false,'Printed checkerboard is not real transparency');
 const gradient=make((x,y)=>[Math.min(255,bg[0]+Math.floor(y*.1)),Math.min(255,bg[1]+Math.floor(y*.1)),Math.max(0,bg[2]-Math.floor(y*.6))]);
 assert.equal(inspect(gradient,w,h,'#ECEFF3').ok,false,'Background gradient must be rejected');
 assert.equal(inspect(sample,w,h,'#22AA66').ok,false,'Unexpected BG color must be rejected');
 const cropped=make((x,y)=>x<15?[215,20,45]:bg);
 assert.equal(inspect(cropped,w,h,'#ECEFF3').ok,false,'Subject cropped at border must fail QC');
});

test('PNG Transparent mode replaces Cutout Ready controls and preserves original raster output',()=>{
 const support=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const ai=fs.readFileSync(path.join(root,'hybrid/rivis.ai.js'),'utf8');
 assert.match(support,/png-transparent/);
 assert.match(support,/rasterTransparentModeNotice/);
 assert.match(support,/cutoutReady:transparent/);
 assert.match(ai,/cutoutReady:transparent/);
 assert.match(ai,/cutoutBgColor:'#ECEFF3'/);
 assert.match(ai,/rivisCutoutPrompt\(idea\)/);
 assert.match(ai,/if\(isTransparentPngIdea\(current\)&&rasterSnapshot\(current\)\.autoCutout\)/);
 assert.match(ai,/rivisCutoutPngBlob\(candidateUrl/);
 assert.match(support,/renderCutoutProcessingStatus/);
 assert.match(support,/renderCutoutQc/);
 assert.equal(support.includes('rasterCutoutReadyCheckbox'),false);
 assert.equal(support.includes('rasterCutoutBgColor'),false);
 assert.equal(support.includes('handleDownloadCutoutPng'),false);
 assert.equal(support.includes('>PNG Alpha</button>'),false);
 assert.match(support,/onclick=\\\"downloadSeriesScene/);
 assert.match(support,/const format=mode==='vector'\|\|mode==='png-transparent'\?'png':\(p\.format==='png'\?'png':'jpg'\)/);
 assert.match(support,/mode==='png-transparent'&&p\.autoCutout&&idea\.cutoutProcessed!==true/);
});

test('PNG Transparent directive requires solid flat background with no shadows or fake transparency',()=>{
 const ai=fs.readFileSync(path.join(root,'hybrid/rivis.ai.js'),'utf8');
 const start=ai.indexOf('function rivisCutoutPrompt('),end=ai.indexOf('\nfunction buildRasterPhotoPrompt(',start);
 assert.ok(start>0&&end>start);
 const directive=vm.runInNewContext(ai.slice(start,end)+'\nrivisCutoutPrompt',{
  rasterSnapshot:idea=>idea.rasterSettings
 });
 const text=directive({rasterSettings:{cutoutReady:true,cutoutBgColor:'#E6E8EE'}});
 assert.match(text,/#E6E8EE/);
 assert.match(text,/NO checkerboard pattern/);
 assert.match(text,/shadows of any kind/);
 assert.match(text,/8–12% outer margin/);
 assert.match(text,/NOT an alpha checkerboard or simulated transparency/);
});

test('PNG Alpha Processing appears before Cutout QC for Library and Series scenes',()=>{
 const support=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const ai=fs.readFileSync(path.join(root,'hybrid/rivis.ai.js'),'utf8');
 assert.match(support,/function renderCutoutProcessingStatus\(idea\)/);
 assert.match(support,/function renderCutoutQc\(idea\)/);
 assert.match(support,/\$\{renderCutoutProcessingStatus\(idea\)\}\$\{renderCutoutQc\(idea\)\}/);
 assert.match(support,/\$\{renderCutoutProcessingStatus\(sceneAsset\)\}\$\{renderCutoutQc\(sceneAsset\)\}/);
 assert.match(ai,/scene\.cutoutReadiness=generated\.cutoutReadiness\|\|null/);
 assert.match(ai,/scene\.cutoutProcessed=generated\.cutoutProcessed===true/);
});

test('Gemini Canvas 401 HTML response reports access issue without forcing API key modal',async()=>{
 const source=fs.readFileSync(path.join(root,'hybrid/rivis.ai.js'),'utf8');
 const start=source.indexOf('function rivisGeminiAuthError('),end=source.indexOf('\n/* RIVIS 3.1.56:',start);
 assert.ok(start>0&&end>start,'Gemini auth error parser exists');
 const classes=new Set(['hidden']),modal={classList:{remove:x=>classes.delete(x)}};
 const noticeClasses=new Set(['hidden']),notice={textContent:'',classList:{remove:(...items)=>items.forEach(x=>noticeClasses.delete(x)),add:(...items)=>items.forEach(x=>noticeClasses.add(x))}};
 const requestedUrls=[];
 const context={AbortSignal,state:{apiKey:''},byId:id=>id==='apiKeyModal'?modal:id==='rvisGeminiAuthNotice'?notice:null,
  fetch:async url=>{requestedUrls.push(String(url));return{status:401,statusText:'Unauthorized',ok:false,json:async()=>{throw Error('<html> Unauthorized');}};}};
 const api=vm.runInNewContext(source.slice(start,end)+'\nrivisGeminiApiOnce',context);
 await assert.rejects(()=>api('gemini-3-flash-preview',{contents:[]}),error=>{
  assert.equal(error.httpStatus,401);
  assert.equal(error.isAuthError,true);
  assert.match(error.message,/Gemini Canvas/);
  assert.match(error.message,/muat ulang/);
  assert.doesNotMatch(error.message,/bukan JSON|<html>/);
  return true;
 });
 assert.equal(classes.has('hidden'),true,'Canvas Auto should not force the Gemini Key modal');
 assert.equal(noticeClasses.has('hidden'),false,'Specific auth diagnostic should be visible');
 assert.match(notice.textContent,/HTTP 401/);
 assert.equal(requestedUrls.length,2,'Canvas may try both supported host-auth URL shapes');
 assert.equal(requestedUrls[0].endsWith('?key='),true,'Canvas Auto starts with explicit blank-key integration');
 assert.equal(requestedUrls[1].includes('?key='),false,'Legacy bare URL is only a fallback');
});

test('Gemini invalid custom key 401 is redacted and no HTML is displayed',async()=>{
 const source=fs.readFileSync(path.join(root,'hybrid/rivis.ai.js'),'utf8');
 const start=source.indexOf('function rivisGeminiAuthError('),end=source.indexOf('\n/* RIVIS 3.1.56:',start);
 const key='AIzaEXAMPLE_PRIVATE_API_KEY_NEVER_SHOW_ME_12345';
 const dialog={classList:{remove:()=>{}}},notice={textContent:'',classList:{remove:()=>{},add:()=>{}}};
 const context={AbortSignal,state:{apiKey:key},byId:id=>id==='apiKeyModal'?dialog:id==='rvisGeminiAuthNotice'?notice:null,
  fetch:async()=>({status:401,ok:false,json:async()=>({error:{message:'API invalid '+key+'?key='+key}})})};
 const api=vm.runInNewContext(source.slice(start,end)+'\nrivisGeminiApiOnce',context);
 await assert.rejects(()=>api('gemini-3-flash-preview',{contents:[]}),error=>{
  assert.equal(error.httpStatus,401);
  assert.match(error.message,/Gemini Key/);
  assert.doesNotMatch(error.message,/AIzaEXAMPLE_PRIVATE_API_KEY_NEVER_SHOW_ME/);
  assert.doesNotMatch(error.message,/\?key=AIza/);
  return true;
 });
 assert.doesNotMatch(notice.textContent,/AIzaEXAMPLE_PRIVATE_API_KEY_NEVER_SHOW_ME/);
});

test('Gemini request keeps retry signal on HTTP 429 even for non-JSON responses',async()=>{
 const source=fs.readFileSync(path.join(root,'hybrid/rivis.ai.js'),'utf8');
 const start=source.indexOf('function rivisGeminiAuthError('),end=source.indexOf('\n/* RIVIS 3.1.56:',start);
 const run=vm.runInNewContext(source.slice(start,end)+'\nrivisGeminiApiOnce',{AbortSignal,
  state:{apiKey:''},byId:()=>null,
  fetch:async()=>({status:429,ok:false,json:async()=>{throw Error('rate limited HTML');}})
 });
 await assert.rejects(()=>run('gemini-3-flash-preview',{}),e=>e.httpStatus===429&&/non-JSON/.test(e.message));
});

test('Gemini Key panel provides a connection test while keeping user credentials private',()=>{
 const support=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const ai=fs.readFileSync(path.join(root,'hybrid/rivis.ai.js'),'utf8');
 assert.match(support,/id=\\\"rvisGeminiAuthNotice\\\"/);
 assert.match(support,/handleTestGeminiConnection\(this\)/);
 assert.match(support,/Uji Koneksi Gemini/);
 assert.match(ai,/async function handleTestGeminiConnection\(btn\)/);
 assert.match(ai,/function saveApiKey\(val\)\{state\.apiKey=val/);
 assert.match(ai,/function rivisShowGeminiAuthRecovery\(error\)/);
 assert.match(ai,/rivisShowGeminiAuthRecovery\(error\)/);
});

test('Gemini Canvas automatic authentication uses blank-key first, then legacy bare-URL fallback',async()=>{
 const ai=fs.readFileSync(path.join(root,'hybrid/rivis.ai.js'),'utf8');
 const start=ai.indexOf('function rivisGeminiAuthError('),end=ai.indexOf('\n/* RIVIS 3.1.56:',start);
 const requests=[];
 const context={AbortSignal,state:{apiKey:''},byId:()=>null,fetch:async url=>{
  requests.push(String(url));
  if(requests.length===1)return{status:401,ok:false,json:async()=>{throw Error('Canvas login HTML');}};
  return{status:200,ok:true,json:async()=>({candidates:[{content:{parts:[{text:'OK'}]}}]})};
 }};
 const run=vm.runInNewContext(ai.slice(start,end)+'\nrivisGeminiApiOnce',context);
 const reply=await run('gemini-3-flash-preview',{contents:[{parts:[{text:'test'}]}]});
 assert.equal(reply.candidates.length,1);
 assert.equal(requests.length,2);
 assert.ok(requests[0].endsWith('?key='),'Primary request uses Canvas blank-key host integration');
 assert.ok(!requests[1].includes('?key='),'Fallback retries legacy bare URL');
});

test('Gemini Canvas automatic blank-key authentication succeeds without prompting for a key',async()=>{
 const ai=fs.readFileSync(path.join(root,'hybrid/rivis.ai.js'),'utf8');
 const start=ai.indexOf('function rivisGeminiAuthError('),end=ai.indexOf('\n/* RIVIS 3.1.56:',start);
 const requests=[];let prompted=false;
 const run=vm.runInNewContext(ai.slice(start,end)+'\nrivisGeminiApiOnce',{
  AbortSignal,state:{apiKey:''},byId:()=>({classList:{remove:()=>{prompted=true;},add:()=>{}}}),
  fetch:async url=>{requests.push(String(url));return{status:200,ok:true,json:async()=>({candidates:[{content:{parts:[{text:'OK'}]}}]})};}
 });
 const result=await run('gemini-3-flash-preview',{contents:[]});
 assert.equal(result.candidates.length,1);
 assert.equal(requests.length,1);
 assert.ok(requests[0].endsWith('?key='));
 assert.equal(prompted,false);
});

test('Gemini Canvas automatic mode retries a denied model request without inserting user keys',async()=>{
 const ai=fs.readFileSync(path.join(root,'hybrid/rivis.ai.js'),'utf8');
 const start=ai.indexOf('function rivisGeminiAuthError('),end=ai.indexOf('\n/* RIVIS 3.1.56:',start);
 const requests=[];
 const run=vm.runInNewContext(ai.slice(start,end)+'\nrivisGeminiApiOnce',{
  AbortSignal,state:{apiKey:''},byId:()=>null,fetch:async url=>{
   requests.push(String(url));
   if(requests.length===1)return{status:403,ok:false,json:async()=>({error:{message:'Unregistered caller'}})};
   return{status:200,ok:true,json:async()=>({candidates:[{content:{parts:[{text:'OK'}]}}]})};
  }
 });
 const reply=await run('gemini-3-flash-preview',{contents:[]});
 assert.equal(reply.candidates.length,1);
 assert.equal(requests.length,2);
 assert.ok(requests[0].endsWith('?key='));
 assert.ok(!requests[1].includes('?key='));
});

test('Image Generator model preview sits below the RIVIS subtitle and reports real request status',()=>{
 const ai=fs.readFileSync(path.join(root,'hybrid/rivis.ai.js'),'utf8');
 const support=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 assert.ok(ai.includes("const RIVIS_IMAGE_MODEL_ID='gemini-3.1-flash-image'"));
 assert.ok(ai.includes('return callGeminiApi(RIVIS_IMAGE_MODEL_ID,'));
 assert.ok(ai.includes('window.RIVIS_IMAGE_MODEL_STATUS=info'));
 assert.ok(ai.includes('response?.modelVersion'));
 assert.ok(ai.includes("error?.name==='AbortError'?'canceled':'error'"));
 assert.ok(support.includes("includes('Stock Asset Creator & Idea Intelligence')"));
 assert.ok(support.includes("subtitle.insertAdjacentElement('afterend',pane)"));
 assert.ok(support.includes('rivisImageModelPreview'));
 assert.ok(support.includes('rivis:image-model-status'));
 assert.ok(support.includes('Belum diuji'));
 assert.ok(support.includes("byId('rivisImageModelLibrary')?.remove()"),'Old misplaced label is cleaned up');
 assert.ok(!support.includes("small.id='rivisImageModelLibrary'"),'No model label is created inside Library controls');
 assert.ok(!support.includes('installGeminiFetchInterceptor'));
});

test('PNG Transparent mode automatically prompts, processes and exports alpha PNG without a Library cutout button',()=>{
 const ai=fs.readFileSync(path.join(root,'hybrid/rivis.ai.js'),'utf8');
 const support=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 assert.ok(support.includes("png-transparent"));
 assert.ok(support.includes("rasterTransparentModeNotice"));
 assert.ok(support.includes("cutoutReady:transparent"));
 assert.ok(support.includes("format:transparent?'png'"));
 assert.ok(support.includes("mode==='png-transparent'&&p.autoCutout&&idea.cutoutProcessed!==true"));
 assert.ok(support.includes("mode==='vector'||mode==='png-transparent'?'png'"));
 assert.ok(support.includes("renderCutoutProcessingStatus(idea)"));
 assert.ok(support.includes("renderCutoutQc(idea)"));
 assert.ok(!support.includes('id=\\\"rasterCutoutReadyCheckbox\\\"'));
 assert.ok(!support.includes('>PNG Transparan</button>'));
 assert.ok(!support.includes('>PNG Alpha</button>'));
 assert.ok(ai.includes("cutoutReady:transparent"));
 assert.ok(ai.includes("if(isTransparentPngIdea(current)&&rasterSnapshot(current).autoCutout)"));
 assert.ok(ai.includes("rivisCutoutPngBlob(candidateUrl"));
 assert.ok(ai.includes("rivisBlobToDataUrl(alphaBlob)"));
 assert.ok(ai.includes("onCutoutProgress"));
 assert.ok(ai.includes("scene.cutoutProcessed=generated.cutoutProcessed===true"));
});


test('PNG Transparent mode allows Auto Cutout to be disabled and exports a solid-background PNG',()=>{
 const support=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const ai=fs.readFileSync(path.join(root,'hybrid/rivis.ai.js'),'utf8');
 assert.ok(support.includes("id='rasterAutoCutoutControl'"));
 assert.ok(support.includes('id="rasterAutoCutoutCheckbox"'));
 assert.ok(support.includes('Auto Cutout'));
 assert.ok(support.includes("autoCutout:transparent?saved.autoCutout!==false:false"));
 assert.ok(support.includes("function autoCutoutEnabledForIdea(idea)"));
 assert.ok(support.includes("mode==='png-transparent'&&p.autoCutout&&idea.cutoutProcessed!==true"));
 assert.ok(support.includes("Unduh PNG (BG Solid)"));
 assert.ok(support.includes("CUTOUT OFF"));
 assert.ok(ai.includes("autoCutout:autoCutout"));
 assert.ok(ai.includes("current.cutoutProcessingStatus='skipped'"));
 assert.ok(ai.includes("Auto Cutout dinonaktifkan; PNG disimpan dengan background solid."));
 assert.ok(ai.includes("PNG background solid (Auto Cutout OFF)"));
});

test('Metadata generation shows only one percentage indicator',()=>{
 const ai=fs.readFileSync(path.join(root,'hybrid/rivis.ai.js'),'utf8');
 const start=ai.indexOf('function startRivisMetadataProgress(');
 const end=ai.indexOf('\nasync function syncGeneratedMetadataToCloud',start);
 assert.ok(start>=0&&end>start,'Metadata progress function must exist');
 const progress=ai.slice(start,end);
 assert.ok(progress.includes("btn.innerHTML='<span>'+label+'</span>'"));
 assert.equal(progress.includes('data-rivis-meta-percent'),false,'No separate percentage span may duplicate inner-progress');
 assert.ok(progress.includes('setInnerProgress(btn,pct,true)'),'Estimated percentage uses the shared progress indicator');
 assert.ok(progress.includes('setInnerProgress(btn,100)'),'Completion percentage uses the same indicator');
});


test('Reference watermarks are ignored during reference analysis and excluded from generated artwork',()=>{
 const ai=fs.readFileSync(path.join(root,'hybrid/rivis.ai.js'),'utf8');
 assert.match(ai,/Ignore any visible watermark, stock-provider mark, copyright notice, creator signature, translucent repeated text or attribution overlay/);
 assert.match(ai,/Ignore any watermark, stock-site mark, copyright notice, creator signature, translucent repeated text or attribution overlay/);
 const start=ai.indexOf('const referenceWatermarkGuard=');
 const requestStart=ai.indexOf('const requestImage=async(prompt,referencePart=null)=>',start);
 const requestEnd=ai.indexOf('let anchorReferencePart=',requestStart);
 assert.ok(start>0&&requestStart>start&&requestEnd>requestStart,'Watermark guard must be attached to reference-backed image requests');
 const request=ai.slice(start,requestEnd);
 assert.match(request,/REFERENCE WATERMARK EXCLUSION/);
 assert.match(request,/Never copy, trace, imitate, recreate, translate, or place it anywhere in the generated image/);
 assert.match(request,/Do not use its typography, colors, opacity, position, diagonal repetition, or pattern as design cues/);
 assert.match(request,/Do not attempt to reveal or reconstruct content obscured beneath the overlay/);
 assert.ok(request.includes("parts[0].text+='\\nORIGINAL REFERENCE IMAGE GUIDANCE: '+instructions+'\\n'+referenceWatermarkGuard;"));
 assert.match(ai,/No watermarks, stock-site marks, copyright notices, signatures, logos, text, trademarked or protected designs/);
});

test('Admin account API denies ordinary users before touching the D1 directory',async()=>{
 setEnv();
 const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000,email:'member@gmail.com',role:'user'});
 const adminUsers=require('../cloudflare-gateway/handlers/admin-users.cjs').handler;
 const res=await adminUsers({httpMethod:'GET',headers:{cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session)}});
 assert.equal(res.statusCode,403);
 assert.equal(JSON.parse(res.body).error,'admin_required');
 process.env={...oldEnv};
});
test('Cloud JSON migration is blocked for a non-admin account',async()=>{
 setEnv();
 const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000,email:'member@gmail.com',user:{email:'member@gmail.com',role:'user',drive_folder_id:'userfolder123'}});
 const res=await cloudData({httpMethod:'POST',headers:{cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'},body:JSON.stringify({action:'migrate',limit:1})});
 assert.equal(res.statusCode,502);
 assert.match(JSON.parse(res.body).error,/administrator account only/i);
 process.env={...oldEnv};
});

test('RIVIS UI access gate is enabled only by admin-managed Gateway mode',()=>{
 const support=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 assert.match(support,/checkRivisMultiUserMode/);
 assert.match(support,/config\.multiUserEnabled===true/);
 assert.match(support,/gatewayVerified\)\{accessGate\.hidden=true/);
 assert.match(support,/Hanya Gmail yang didaftarkan admin/);
});

test('Read-only catalog list and state never initialize a Drive file',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'token_test',expires_at:Date.now()+3600000}),orig=global.fetch,mock=driveJsonMock();
 global.fetch=mock.fetch;
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session)};
  for(const action of ['list','state'])assert.equal((await handler({httpMethod:'GET',headers,queryStringParameters:{action}})).statusCode,200);
  assert.equal(mock.files.size,0);
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Catalog entry cannot read JSON moved outside the personal Drive folder',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'token_test',expires_at:Date.now()+3600000}),orig=global.fetch,mock=driveJsonMock();global.fetch=mock.fetch;
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const saved=await handler({httpMethod:'POST',headers,body:JSON.stringify({action:'save',idea:{ideaId:'audit_fixture',conceptName:'test'}})});
  assert.equal(saved.statusCode,200,saved.body);
  mock.files.get(JSON.parse(saved.body).fileId).parents=['foreign_folder'];
  const read=await handler({httpMethod:'GET',headers,queryStringParameters:{action:'load',ideaId:'audit_fixture'}});
  assert.notEqual(read.statusCode,200);
  assert.match(read.body,/ownership|filename/i);
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Library write acknowledgement waits for the account-bound transaction and reports failure',async()=>{
 const source=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const start=source.indexOf('function persistSavedIdeas(){'),end=source.indexOf('let libraryDeleteBusy',start);
 let complete,fail,key,record;
 const env={offlineTestMode:false,libraryAccount:'alice@gmail.com',libraryReady:true,state:{savedIdeas:[{ideaId:'one',nested:{value:1}}]},libraryPaintDirty:false,
  ensureConceptBlueprint(){},refreshStorageStatus(){},structuredClone,showToast(){},isOfflineDemo:()=>false,
  libraryPersistQueue:Promise.resolve(),accountLibraryKey:account=>'library:'+account,
  idbSet:(k,v)=>{key=k;record=v;return new Promise((r,j)=>{complete=r;fail=j;});}};
 const run=vm.runInNewContext(source.slice(start,end)+'\npersistSavedIdeas',env);
 let acknowledged=false;const result=run().then(v=>{acknowledged=true;return v;});
 env.libraryAccount='bob@gmail.com';env.state.savedIdeas[0].nested.value=2;
 await new Promise(r=>setImmediate(r));assert.equal(acknowledged,false);
 assert.equal(key,'library:alice@gmail.com');assert.equal(record[0].nested.value,1);
 complete(true);assert.equal(await result,true);
 const bad=run();await new Promise(r=>setImmediate(r));fail(new Error('quota'));assert.equal(await bad,false);
});

test('Spreadsheet CSV escapes formula-starting values including minus and preserves normal cells',()=>{
 const source=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const start=source.indexOf('function adobeCsvCell('),end=source.indexOf('\n',start);
 const cell=vm.runInNewContext(source.slice(start,end)+'\nadobeCsvCell',{});
 for(const v of ['=2+2','  +1','-1','\t@test'])assert.ok(cell(v).startsWith("\"'"));
 assert.equal(cell('red, blue'),'"red, blue"');assert.equal(cell('a"b'),'"a""b"');
});

test('Drive save retries an orphan without creating a duplicate and preserves its assets',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'token_test',expires_at:Date.now()+3600000}),orig=global.fetch;
 let failCatalog=true;
 const mock=driveJsonMock({rejectUpdate:file=>failCatalog&&file.name==='RIVIS_CLOUD_CATALOG.json'});
 global.fetch=mock.fetch;
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const save=body=>handler({httpMethod:'POST',headers,body:JSON.stringify({action:'save',...body})});
  const ideaId='orphan_fixture';
  const first=await save({idea:{ideaId,conceptName:'first'},assets:[{assetId:'fixture_asset',driveFileId:'fixture_drive',assetType:'generated'}]});
  assert.equal(first.statusCode,502,first.body);assert.equal([...mock.files.values()].filter(x=>x.mimeType==='application/json').length,2,'catalog+idea JSON, no duplicate');
  failCatalog=false;
  const retry=await save({idea:{ideaId,conceptName:'retry'}});
  assert.equal(retry.statusCode,200,retry.body);assert.equal([...mock.files.values()].filter(x=>x.mimeType==='application/json').length,2,'retry creates no duplicate JSON');
  const doc=mock.files.get(JSON.parse(retry.body).fileId).doc;
  assert.equal(doc.idea.conceptName,'retry');assert.equal(doc.assets.length,1);
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Drive refuses an update without the ETag from the document read and rejects duplicate catalogs',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'token_test',expires_at:Date.now()+3600000}),orig=global.fetch;
 let omit=false;
 const mock=driveJsonMock({missingEtag:file=>omit&&file.name.startsWith('RIVIS_IDEA_')});global.fetch=mock.fetch;
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const save=name=>handler({httpMethod:'POST',headers,body:JSON.stringify({action:'save',idea:{ideaId:'etag_fixture',conceptName:name}})});
  const initial=await save('initial');assert.equal(initial.statusCode,200,initial.body);
  omit=true;
  const rejected=await save('rejected');assert.equal(rejected.statusCode,409,rejected.body);
  assert.equal(mock.files.get(JSON.parse(initial.body).fileId).doc.idea.conceptName,'initial');
  const catalog=[...mock.files.values()].find(f=>f.name==='RIVIS_CLOUD_CATALOG.json');
  mock.files.set('duplicate_catalog',{...catalog,id:'duplicate_catalog'});
  const listed=await handler({httpMethod:'GET',headers,queryStringParameters:{action:'list'}});
  assert.equal(listed.statusCode,409,listed.body);
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Library deletion waits for persistence, restores failed cards and does not restore data into a switched account',async()=>{
 const source=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 let settle;const messages=[];
 const env={offlineTestMode:false,libraryAccount:'alice@gmail.com',libraryReady:true,state:{savedIdeas:[{ideaId:'one'},{ideaId:'two'}]},
  persistSavedIdeas:()=>new Promise(resolve=>settle=resolve),showToast:(msg,type)=>messages.push([msg,type]),updateBadges(){},renderSavedIdeasGrid(){},refreshStorageStatus(){}};
 const remove=vm.runInNewContext(source.slice(source.indexOf('let libraryDeleteBusy'),source.indexOf('let clearAllSavedArmed'))+'\nremoveSavedIdea',env);
 const first=remove('one');assert.equal(messages.length,0);assert.equal(env.state.savedIdeas.length,1);
 settle(false);assert.equal(await first,false);assert.equal(env.state.savedIdeas.length,2);assert.equal(messages.at(-1)[1],'error');
 const second=remove('one');settle(true);assert.equal(await second,true);assert.equal(messages.at(-1)[1],'success');
 const third=remove('two');env.libraryAccount='bob@gmail.com';env.state.savedIdeas=[{ideaId:'bob'}];settle(false);assert.equal(await third,false);assert.equal(env.state.savedIdeas[0].ideaId,'bob');
});

test('Gateway retains Canvas opener during OAuth in a separate tab, then displays explicit pairing',async()=>{
 const source=fs.readFileSync(path.join(root,'public/rivis-cloud/gateway.js'),'utf8');
 const channel='a'.repeat(48),elements=new Map(),messages=[],listeners={},storage=new Map(),local=new Map(),timers=[];
 let connected=false,childUrl,redirect,authRequests=0;
 const element=()=>({dataset:{},hidden:false,disabled:false,textContent:'',lastElementChild:{},addEventListener(k,fn){this[k]=fn;}});
 const opener={postMessage:data=>messages.push(data)};
 const window={opener,crypto:crypto.webcrypto,open:url=>{childUrl=url;return {};},confirm:()=>true,addEventListener:(name,fn)=>{listeners[name]=fn;}};
 const context={window,document:{getElementById:id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id);}},
  location:Object.assign(new URL('https://rivis-cloud.pages.dev/rivis-cloud/?channel='+channel),{assign:url=>{redirect=url;}}),
  history:{replaceState(){}},URL,AbortController,setTimeout,clearTimeout,setInterval:fn=>{timers.push(fn);return timers.length;},clearInterval(){},
  sessionStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
  localStorage:{getItem:k=>local.get(k)||null,setItem:(k,v)=>local.set(k,v),removeItem:k=>local.delete(k)},
  fetch:async url=>{const p=url.split('/api/')[1];let data;
   if(p==='gateway-config')data={gatewayVersion:'1.6.2',storageConfigured:true,multiUserEnabled:true,oauthConfigured:true};
   else if(p==='session')data=connected?{connected:true,user:{email:'member@gmail.com',role:'user'}}:{connected:false,reason:'not_connected'};
   else if(p==='cloud-test')data={ok:true,storageMode:'drive-json',folder:{name:'Fixture'}};
   else if(p==='user-heartbeat')data={ok:true};
   else if(p==='auth-start'){authRequests++;throw Error('Primary tab must not navigate');}
   else throw Error('Unexpected '+p);
   return {ok:true,status:200,text:async()=>JSON.stringify(data)};
  }};
 vm.runInNewContext(source,context);
 for(let i=0;i<20;i++)await new Promise(r=>setImmediate(r));
 assert.equal(messages.length,0);assert.equal(elements.get('connectionBadge').textContent,'Belum masuk');
 await elements.get('loginBtn').click({preventDefault(){}});
 assert.match(childUrl,/^\/rivis-cloud\/\?oauth-only=1&attempt=[a-f0-9]{48}$/);assert.equal(redirect,undefined);assert.equal(authRequests,0);
 connected=true;await timers[0]();
 assert.equal(messages[0].type,'RIVIS_CLOUD_HELLO');assert.equal(elements.get('pairCanvasPanel').hidden,false);
 const port={postMessage:data=>messages.push(data),close(){}};
 listeners.message({source:opener,origin:'null',data:{type:'RIVIS_CLOUD_ACK',channel,protocol:2},ports:[port]});
 assert.equal(elements.get('pairCanvasBtn').hidden,false);assert.equal(messages.length,1);
 window.confirm=()=>false;elements.get('pairCanvasBtn').click();assert.equal(messages.length,1);
 window.confirm=()=>true;elements.get('pairCanvasBtn').click();
 assert.equal(messages.at(-1).type,'RIVIS_CLOUD_STATUS');assert.equal(messages.at(-1).verified,true);assert.equal(elements.get('pairCanvasPanel').hidden,true);
});

test('Hosted Canvas opens a same-origin Gateway panel and reuses its frame',()=>{
 const s=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const fragment=s.slice(s.indexOf('function showGatewayPanel(){'),s.indexOf("window.addEventListener('message',event=>",s.indexOf('function openCloudGateway(){')));
 const fakeElement=tag=>({tag,style:{},children:[],contentWindow:tag==='iframe'?{}:undefined,setAttribute(){},addEventListener(){},append(...children){this.children.push(...children);}});
 const document={createElement:fakeElement,body:fakeElement('body'),head:fakeElement('head')};
 const ctx={embeddedGateway:true,document,URL,URLSearchParams,location:new URL('https://rivis-cloud.pages.dev/app/?auth=failed&reason=not_registered'),history:{replaceState(){}},
  window:{crypto:{getRandomValues:bytes=>bytes.fill(5)},open(){throw Error('Gateway popup forbidden');}},
  GATEWAY_ORIGIN:'https://rivis-cloud.pages.dev',gatewayFrame:null,gatewayPanel:null,gatewayClose:null,gatewayPopup:null,gatewayChannel:'',gatewayPort:null,gatewayVerified:false,gatewayConnected:false,gatewayHelloId:'',gatewayHelloAt:0,accessGateMessage:'',cloudPending:new Map(),updateRivisAccessGate(){},status(){}};
 const open=vm.runInNewContext(fragment+'\nopenCloudGateway',ctx);
 open();const frame=ctx.gatewayFrame;
 assert.match(frame.src,/^https:\/\/rivis-cloud.pages.dev\/rivis-cloud\/\?channel=[a-f0-9]{48}&embedded=1&auth=failed&reason=not_registered$/);
 open();assert.equal(ctx.gatewayFrame,frame);assert.equal(ctx.gatewayPopup,frame.contentWindow);
 assert.equal(document.body.children.length,1);
 assert.equal(ctx.gatewayClose.hidden,true);
 ctx.gatewayVerified=true;open();assert.equal(ctx.gatewayClose.hidden,false);
 vm.runInNewContext(fragment+'\ncloseGatewayPanel()',ctx);assert.equal(ctx.gatewayPanel.hidden,true);
});
test('Hosted Canvas package serves hashed runtime and permits only same-origin Gateway framing',()=>{
 const build=fs.readFileSync(path.join(root,'cloudflare-gateway/build.mjs'),'utf8');
 const template=fs.readFileSync(path.join(root,'public/app/index.html'),'utf8');
 assert.match(build,/createHash\('sha256'\)/);
 assert.match(build,/X-Frame-Options: SAMEORIGIN/);
 assert.match(build,/X-Frame-Options: DENY/);
 assert.match(template,/const raw='\/app\/runtime\/';/);
 assert.match(template,/actual!==files\[name\]/);
});

test('Verified admin Gateway stays open; ordinary users advance once and reopened panels stay open',async()=>{
 const source=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const fragment=source.slice(source.indexOf('async function handleGatewayMessage(d){'),source.indexOf('\n\nconst cfg=()=>',source.indexOf('async function handleGatewayMessage(d){')));
 for(const role of ['admin','user']){
  const ctx={gatewayChannel:'fixture',gatewayConnected:false,gatewayVerified:false,libraryAccount:'fixture@example.test',libraryReady:true,gatewayPanel:{hidden:false},gatewayClose:{hidden:true},
    invalidateGateway(){throw Error('Unexpected invalidation');},updateRivisAccessGate(){},updateCloudControls(){},closeGatewayPanel(){ctx.gatewayPanel.hidden=true;},status(){},refreshCloudGallery(){}};
  const handler=vm.runInNewContext(fragment+'\nhandleGatewayMessage',ctx);
  const message={type:'RIVIS_CLOUD_STATUS',channel:'fixture',connected:true,verified:true,accountId:'fixture@example.test',accountRole:role};
  await handler(message);
  assert.equal(ctx.gatewayVerified,true);
  assert.equal(ctx.gatewayClose.hidden,false);
  assert.equal(ctx.gatewayPanel.hidden,role==='user');
  ctx.gatewayPanel.hidden=false;
  await handler(message);
  assert.equal(ctx.gatewayPanel.hidden,false,'A manually reopened panel must not close on repeated verification');
  ctx.gatewayPanel.hidden=true;
  await handler(message);
  assert.equal(ctx.gatewayPanel.hidden,true,'A closed panel must not reopen on repeated verification');
 }
});

test('Large Cloud Gallery deletion uses the catalog asset index instead of scanning every card',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'test-token',refresh_token:'refresh-token',expires_at:Date.now()+3600000}),orig=global.fetch,mock=driveJsonMock({
  missingEtag:f=>measuring&&f.name==='RIVIS_IDEA_large_target.json',
  metaVersion:f=>measuring&&f.name==='RIVIS_IDEA_large_target.json'?Math.min(++reads,2):1
 });
 let reads=0;
 let requests=0,measuring=false,max=0;
 global.fetch=async(url,opts={})=>{
  if(measuring&&++requests>45)throw Error('Simulated subrequest limit');
  return mock.fetch(url,opts);
 };
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const post=body=>handler({httpMethod:'POST',headers,body:JSON.stringify(body)});
  const ideaId='large_target',assetIds=Array.from({length:12},(_,i)=>'large_asset_'+String(i).padStart(3,'0'));
  const assets=assetIds.map((driveFileId,i)=>({assetId:'as_large_'+i,ideaId,driveFileId,assetType:'generated'}));
  for(const asset of assets)mock.files.set(asset.driveFileId,{id:asset.driveFileId,name:asset.assetId+'_photo.png',mimeType:'image/png',parents:['folder12345'],description:'RIVIS Cloud Asset · Idea '+ideaId+' · generated'});
  assert.equal((await post({action:'save',idea:{ideaId,conceptName:'Large target'},assets})).statusCode,200);
  for(let i=0;i<28;i++){
   const id='other_card_'+i,otherAssets=i===19?[{...assets[0],ideaId:id,isActive:false}, {assetId:'other_cover',ideaId:id,assetType:'generated',driveFileId:'other_cover_123'}]:[];
   assert.equal((await post({action:'save',idea:{ideaId:id},assets:otherAssets})).statusCode,200);
  }
  const batchId='test_delete_batch_123456',run=async id=>{
   measuring=true;let result,steps=0,scan=0;
   do{
    requests=0;
    const r=await post({action:'delete',permanent:true,ideaId:id,batchId});max=Math.max(max,requests);
    assert.equal(r.statusCode,200,r.body);
    result=JSON.parse(r.body);steps++;assert.ok(steps<30);
    if(result.pending&&result.phase==='scan')scan++;
    if(result.pending)assert.ok([...mock.files.values()].some(x=>x.name==='RIVIS_IDEA_'+id+'.json'),'Card JSON must remain while work is pending');
   }while(result.pending);
   measuring=false;return {result,steps,scan};
  };
  const first=await run(ideaId);
  assert.equal(first.steps,1,'Catalog assetRefs must make delete a single request');
  assert.equal(first.scan,0,'No per-card scan phase with a complete asset index');
  assert.equal(first.result.fastPath,true);
  assert.equal(first.result.permanent,true);assert.equal(first.result.trashedDriveFiles,11);
  assert.equal(first.result.skippedSharedAssets,1);
  assert.notEqual(mock.files.get(assetIds[0]).trashed,true,'Even a non-cover inactive shared reference must stay');
  for(const fileId of assetIds.slice(1))assert.equal(mock.files.get(fileId).trashed,true);
  const second=await run('other_card_0');
  assert.equal(second.steps,1,'Same bulk job must reuse the verified index after catalog removal');
  assert.equal(second.result.permanent,true);assert.ok(max<=45);
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Deletion plan is invalidated by another catalog mutation before any destructive work',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'test-token',refresh_token:'refresh-token',expires_at:Date.now()+3600000}),orig=global.fetch,mock=driveJsonMock();global.fetch=mock.fetch;
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const post=body=>handler({httpMethod:'POST',headers,body:JSON.stringify(body)});
  const ideaId='invalidate_target',fileId='shared_later_123',asset={ideaId,assetId:'asset_later',driveFileId:fileId,assetType:'generated'};
  mock.files.set(fileId,{id:fileId,name:'asset_later_photo.png',mimeType:'image/png',parents:['folder12345'],description:'RIVIS Cloud Asset · Idea '+ideaId+' · generated'});
  await post({action:'save',idea:{ideaId},assets:[asset]});
  for(let i=0;i<20;i++)await post({action:'save',idea:{ideaId:'invalidate_other_'+i}});
  // Simulate a legacy catalog written before the assetRefs index existed.
  const catalogFile=[...mock.files.values()].find(x=>x.name==='RIVIS_CLOUD_CATALOG.json');
  for(const entry of catalogFile.doc.ideas)delete entry.assetRefs;
  const batchId='invalidate_batch_123456',request={action:'delete',permanent:true,ideaId,batchId};
  const initial=JSON.parse((await post(request)).body);assert.equal(initial.pending,true);assert.equal(initial.phase,'scan');
  assert.notEqual(mock.files.get(fileId).trashed,true);
  await post({action:'save',idea:{ideaId:'invalidate_other_0'},assets:[{...asset,ideaId:'invalidate_other_0'}]});
  let result,steps=0;
  do{const r=await post(request);assert.equal(r.statusCode,200,r.body);result=JSON.parse(r.body);assert.ok(++steps<20);}while(result.pending);
  assert.equal(result.skippedSharedAssets,1);assert.notEqual(mock.files.get(fileId).trashed,true);
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Bulk Gallery deletion confirms selection, includes off-page IDs, preserves failed selection',async()=>{
 const source=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const start=source.indexOf('let cloudGalleryDeleteBusy=false;'),end=source.indexOf('\nasync function saveCardToCloud(',start);
 const calls=[],messages=[],ctx={
  gatewayVerified:true,cloudGalleryItems:[{ideaId:'visible'}],cloudGalleryPage:1,cloudGalleryTotal:4,cloudGallerySelectedIds:new Set(['visible','offpage','failed']),
  cloudGalleryNavigationId:0,cloudGalleryMutationRevision:0,cloudGallerySelectionRevision:0,cloudGalleryAllIds:new Set(['visible','offpage','failed']),cloudGcToken:0,scheduleCloudGc(){return 0;},cloudGalleryPrefetchTimer:null,cloudGalleryPageRequests:new Map(),cloudGalleryPageCache:new Map(),
  CLOUD_GALLERY_CACHE_KEY:'cache',CLOUD_GALLERY_PAGE_SIZE:20,clearTimeout(){},setTimeout(){},localStorage:{removeItem(){}},showToast:(...a)=>messages.push(a),cloudSyncStatus(){},updateCloudGallerySelectionUI(){},renderCloudGallery(){},refreshCloudGallery:async()=>{},
  sendCloudCommand:async(action,body)=>{assert.equal(action,'deleteMany');calls.push(body);return {ok:true,permanent:true,assetDisposition:'trash',deletedIds:['visible','offpage'],missingIds:[],failures:[{ideaId:'failed',error:'fixture failed'}],trashedDriveFiles:2};}
 };
 const del=vm.runInNewContext(source.slice(start,end)+'\ndeleteSelectedCloudGalleryIdeas',ctx);
 const button={dataset:{},isConnected:true,setAttribute(){},removeAttribute(){}};
 await del(button);assert.equal(calls.length,0);assert.match(button.textContent,/Yakin hapus 3/);
 const result=await del(button);
 assert.equal(result.succeeded,2);assert.equal(result.failed,1);assert.equal(calls.length,1,'Bulk delete chunks deleteMany at 20 IDs');assert.match(messages.flat().join(' '),/metadata gabungan\/manifest di Files tetap disimpan/);
 assert.ok(calls[0].ideaIds.includes('offpage'),'Off-page selections are included');
 assert.deepEqual([...ctx.cloudGallerySelectedIds],['failed']);
 assert.equal(button.textContent,'Hapus Pilihan');
});

test('Catalog summary carries a complete assetRefs index for fast shared-asset checks',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'token_test',expires_at:Date.now()+3600000});
 const orig=global.fetch,mock=driveJsonMock();global.fetch=mock.fetch;
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const assets=[1,2,3].map(i=>({assetId:'asset_ref_'+i,ideaId:'idea_refs_123',assetType:'generated',driveFileId:'ref_file_'+i}));
  const saved=await handler({httpMethod:'POST',headers,body:JSON.stringify({action:'save',idea:{ideaId:'idea_refs_123'},assets})});
  assert.equal(saved.statusCode,200,saved.body);
  const catalog=[...mock.files.values()].find(x=>x.name==='RIVIS_CLOUD_CATALOG.json');
  assert.deepEqual(catalog.doc.ideas[0].assetRefs,['ref_file_1','ref_file_2','ref_file_3']);
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('deleteMany removes several cards in one pass and protects assets shared with remaining cards',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'token_test',expires_at:Date.now()+3600000});
 const orig=global.fetch,mock=driveJsonMock();global.fetch=mock.fetch;
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const post=body=>handler({httpMethod:'POST',headers,body:JSON.stringify(body)});
  const files={a:'many_file_a1',b:'many_file_b1',shared:'many_file_shared',keep:'many_file_keep'};
  for(const [key,id] of Object.entries(files))mock.files.set(id,{id,name:'asset_'+key+'_photo.png',mimeType:'image/png',parents:['folder12345'],description:'RIVIS Cloud Asset · Idea idea_many_'+key+' · generated'});
  await post({action:'save',idea:{ideaId:'idea_many_a'},assets:[{assetId:'asset_a',ideaId:'idea_many_a',assetType:'generated',driveFileId:files.a},{assetId:'asset_shared',ideaId:'idea_many_a',assetType:'generated',driveFileId:files.shared}]});
  await post({action:'save',idea:{ideaId:'idea_many_b'},assets:[{assetId:'asset_b',ideaId:'idea_many_b',assetType:'generated',driveFileId:files.b}]});
  await post({action:'save',idea:{ideaId:'idea_many_keep'},assets:[{assetId:'asset_keep',ideaId:'idea_many_keep',assetType:'generated',driveFileId:files.keep},{assetId:'asset_shared',ideaId:'idea_many_keep',assetType:'generated',driveFileId:files.shared}]});
  const res=await post({action:'deleteMany',permanent:true,ideaIds:['idea_many_a','idea_many_b','idea_many_missing']});
  assert.equal(res.statusCode,200,res.body);
  const data=JSON.parse(res.body);
  assert.equal(data.permanent,true);assert.equal(data.assetDisposition,'trash');
  assert.deepEqual(data.deletedIds.sort(),['idea_many_a','idea_many_b']);
  assert.deepEqual(data.missingIds,['idea_many_missing']);
  assert.equal(data.trashedDriveFiles,2);
  assert.equal(data.skippedSharedAssets,1);
  assert.equal(mock.files.get(files.a).trashed,true);
  assert.equal(mock.files.get(files.b).trashed,true);
  assert.notEqual(mock.files.get(files.shared).trashed,true,'Asset shared with a remaining card stays');
  assert.notEqual(mock.files.get(files.keep).trashed,true);
  const listed=JSON.parse((await handler({httpMethod:'GET',headers,queryStringParameters:{action:'list'}})).body);
  assert.deepEqual(listed.ideas.map(x=>x.ideaId),['idea_many_keep']);
  // Idempotent retry: already-deleted IDs come back as missing, not errors.
  const retry=JSON.parse((await post({action:'deleteMany',permanent:true,ideaIds:['idea_many_a']})).body);
  assert.deepEqual(retry.missingIds,['idea_many_a']);assert.deepEqual(retry.deletedIds,[]);
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Legacy catalog without assetRefs is backfilled during delete so the next delete is fast',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'token_test',expires_at:Date.now()+3600000});
 const orig=global.fetch,mock=driveJsonMock();global.fetch=mock.fetch;
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const post=body=>handler({httpMethod:'POST',headers,body:JSON.stringify(body)});
  mock.files.set('legacy_file_1',{id:'legacy_file_1',name:'asset_legacy_photo.png',mimeType:'image/png',parents:['folder12345'],description:'RIVIS Cloud Asset · Idea idea_legacy_a · generated'});
  await post({action:'save',idea:{ideaId:'idea_legacy_a'},assets:[{assetId:'asset_legacy',ideaId:'idea_legacy_a',assetType:'generated',driveFileId:'legacy_file_1'}]});
  await post({action:'save',idea:{ideaId:'idea_legacy_b'},assets:[{assetId:'asset_legacy',ideaId:'idea_legacy_b',assetType:'generated',driveFileId:'legacy_file_1'}]});
  const catalog=[...mock.files.values()].find(x=>x.name==='RIVIS_CLOUD_CATALOG.json');
  for(const entry of catalog.doc.ideas)delete entry.assetRefs;
  let result,steps=0;
  do{const r=await post({action:'delete',permanent:true,ideaId:'idea_legacy_a'});assert.equal(r.statusCode,200,r.body);result=JSON.parse(r.body);assert.ok(++steps<10);}while(result.pending);
  assert.equal(result.skippedSharedAssets,1);
  assert.notEqual(mock.files.get('legacy_file_1').trashed,true);
  const remaining=catalog.doc.ideas.find(x=>x.ideaId==='idea_legacy_b');
  assert.deepEqual(remaining.assetRefs,['legacy_file_1'],'Scan backfills the catalog asset index');
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('deleteMany backfills legacy catalog in its own request within the subrequest budget',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'token_test',expires_at:Date.now()+3600000});
 const orig=global.fetch,mock=driveJsonMock();
 let requests=0,measuring=false,max=0;
 global.fetch=async(url,opts={})=>{if(measuring&&++requests>45)throw Error('Simulated subrequest limit');return mock.fetch(url,opts);};
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const post=body=>handler({httpMethod:'POST',headers,body:JSON.stringify(body)});
  const assetIds=Array.from({length:12},(_,i)=>'bulk_asset_'+String(i).padStart(3,'0'));
  const assets=assetIds.map((driveFileId,i)=>({assetId:'as_bulk_'+i,ideaId:'idea_bulk_target',driveFileId,assetType:'generated'}));
  for(const asset of assets)mock.files.set(asset.driveFileId,{id:asset.driveFileId,name:asset.assetId+'_photo.png',mimeType:'image/png',parents:['folder12345'],description:'RIVIS Cloud Asset · Idea idea_bulk_target · generated'});
  assert.equal((await post({action:'save',idea:{ideaId:'idea_bulk_target'},assets})).statusCode,200);
  for(let i=0;i<12;i++)assert.equal((await post({action:'save',idea:{ideaId:'idea_bulk_keep_'+i}})).statusCode,200);
  const catalog=[...mock.files.values()].find(x=>x.name==='RIVIS_CLOUD_CATALOG.json');
  for(const entry of catalog.doc.ideas)delete entry.assetRefs;
  let result,steps=0;
  measuring=true;
  do{requests=0;const r=await post({action:'deleteMany',permanent:true,ideaIds:['idea_bulk_target']});max=Math.max(max,requests);assert.equal(r.statusCode,200,r.body);result=JSON.parse(r.body);assert.ok(++steps<10);}while(result.pending);
  measuring=false;
  assert.ok(steps>=2,'Legacy backfill and deletion run in separate requests');
  assert.ok(max<=45,'Every request stays within the simulated subrequest budget, saw '+max);
  assert.deepEqual(result.deletedIds,['idea_bulk_target']);
  assert.equal(result.trashedDriveFiles,12);
  for(const fileId of assetIds)assert.equal(mock.files.get(fileId).trashed,true);
  assert.equal(catalog.doc.ideas.length,12);
  assert.ok(catalog.doc.ideas.every(x=>Array.isArray(x.assetRefs)),'Remaining entries are backfilled');
 }finally{global.fetch=orig;process.env={...oldEnv};}
});



test('Pilih Semua (current page) is instant, page-scoped and preserves selections across pages',()=>{
 const source=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 assert.match(source,/>Pilih Semua<\/button>/,'existing single button label unchanged, no extra button');
 assert.doesNotMatch(source,/>Pilih Halaman Ini<\/button>/);
 const start=source.indexOf('function selectCurrentCloudGalleryPage()'),end=source.indexOf('\nfunction clearCloudGallerySelection',start);
 const fn=source.slice(start,end);
 assert.doesNotMatch(fn,/cloudGalleryAllIds|sendCloudCommand|renderCloudGallery|loadCloudGalleryThumbnails|await /,'page select must not use all IDs, hit network or rerender');
 const uiStart=source.indexOf('function setCloudGallerySelectionStatus(message)'),uiEnd=source.indexOf('\nfunction selectCurrentCloudGalleryPage',uiStart);
 const uiFn=source.slice(uiStart,uiEnd);
 let uiUpdates=0,status='';
 const elements={rvCloudSelectionCount:{textContent:''},rvCloudSelectAll:{disabled:false},rvCloudClearSelection:{disabled:false,dataset:{}},rvCloudDeleteSelected:{disabled:false,dataset:{}},rvCloudDownloadSelected:{disabled:false,dataset:{}},rvCloudGalleryGrid:{querySelectorAll:()=>[]},rvCloudSyncStatus:{textContent:''}};
 const ctx={gatewayVerified:true,cloudGalleryDeleteBusy:false,cloudGalleryTotal:5,CLOUD_GALLERY_PAGE_SIZE:2,
  cloudGalleryItems:[{ideaId:'a'},{ideaId:'b'}],cloudGallerySelectedIds:new Set(['manual-other-page']),
  cloudGallerySelectionRevision:0,cloudGallerySelectionStatus:'',showToast(){throw Error('no toast expected')},
  cloudSyncStatus(message){status=message;elements.rvCloudSyncStatus.textContent=message;},$ :id=>elements[id]||null};
 ctx.updateCloudGallerySelectionUI=vm.runInNewContext(uiFn+'\nupdateCloudGallerySelectionUI',ctx);
 const selectPage=vm.runInNewContext(fn+'\nselectCurrentCloudGalleryPage',ctx);
 selectPage();
 assert.deepEqual([...ctx.cloudGallerySelectedIds].sort(),['a','b','manual-other-page'],'only displayed page added; prior selection preserved');
 assert.equal(elements.rvCloudSelectionCount.textContent,'3 card dipilih','count is total selected');
 assert.equal(elements.rvCloudSelectAll.disabled,true,'disabled once current page fully selected');
 assert.match(status,/2 card di halaman ini dipilih\. Total 3 card dipilih\./);
 // Paging replaces displayed items but must not clear selections.
 ctx.cloudGalleryItems=[{ideaId:'c'},{ideaId:'d'}];
 ctx.updateCloudGallerySelectionUI();
 assert.equal(elements.rvCloudSelectAll.disabled,false,'enabled again on a page not fully selected');
 selectPage();
 assert.deepEqual([...ctx.cloudGallerySelectedIds].sort(),['a','b','c','d','manual-other-page'],'selections accumulate across pages');
 assert.equal(elements.rvCloudSelectAll.disabled,true);
 assert.match(fs.readFileSync(path.join(root,'cloudflare-gateway/handlers/cloud-data.cjs'),'utf8'),/ids:ideas\.map\(idea=>String\(idea\.ideaId\)\),gcPending,gcReady/,'list response still carries IDs + GC state for other uses');
});

test('Cloud Gallery refresh label and selection footer reset on success, error, cancel and page change',async()=>{
 const source=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 // Selection footer: select page -> clear/toggle/page-change must never leave
 // the old "N card di halaman ini dipilih" text under a different count.
 const selStart=source.indexOf('function toggleCloudGalleryCardSelection(ideaId)');
 const selEnd=source.indexOf('\nfunction cloudGeneratedAssets',selStart);
 const elements={rvCloudSelectionCount:{textContent:''},rvCloudSelectAll:{disabled:false},rvCloudClearSelection:{disabled:false,dataset:{}},rvCloudDeleteSelected:{disabled:false,dataset:{}},rvCloudDownloadSelected:{disabled:false,dataset:{}},rvCloudGalleryGrid:{querySelectorAll:()=>[]},rvCloudSyncStatus:{textContent:''}};
 const selCtx={gatewayVerified:true,cloudGalleryDeleteBusy:false,CLOUD_GALLERY_PAGE_SIZE:2,
  cloudGalleryItems:[{ideaId:'a'},{ideaId:'b'}],cloudGallerySelectedIds:new Set(),
  cloudGallerySelectionRevision:0,cloudGallerySelectionStatus:'',
  showToast(){throw Error('no toast expected')},
  cloudSyncStatus(message){elements.rvCloudSyncStatus.textContent=message;},
  $:id=>elements[id]||null};
 vm.runInNewContext(source.slice(selStart,selEnd),selCtx);
 selCtx.selectCurrentCloudGalleryPage();
 assert.equal(elements.rvCloudSyncStatus.textContent,'2 card di halaman ini dipilih. Total 2 card dipilih.');
 selCtx.clearCloudGallerySelection();
 assert.equal(elements.rvCloudSelectionCount.textContent,'0 card dipilih');
 assert.equal(elements.rvCloudSyncStatus.textContent,'Pilihan dibatalkan. 0 card dipilih.','clear resets footer');
 selCtx.toggleCloudGalleryCardSelection('a');
 assert.equal(elements.rvCloudSyncStatus.textContent,'1 card dipilih.');
 selCtx.toggleCloudGalleryCardSelection('a');
 assert.equal(elements.rvCloudSyncStatus.textContent,'Pilihan dibatalkan. 0 card dipilih.','toggle-off resets footer');
 selCtx.selectCurrentCloudGalleryPage();
 selCtx.cloudGalleryItems=[{ideaId:'c'},{ideaId:'d'}];
 selCtx.updateCloudGallerySelectionUI();
 assert.equal(elements.rvCloudSyncStatus.textContent,'2 card dipilih.','page change drops stale page-selection footer');

 // Refresh button: canonical label restored on every terminal path, and a
 // superseded request cannot strand or overwrite the latest navigation.
 const refStart=source.indexOf('async function refreshCloudGallery(');
 const refEnd=source.indexOf('\nasync function loadCloudGalleryIdea',refStart);
 const button={textContent:'Loading...',disabled:true,attrs:{},
  setAttribute(k,v){this.attrs[k]=v;},removeAttribute(k){delete this.attrs[k];}};
 const grid={innerHTML:''};
 let pageRequest=null,status='';
 const refCtx={gatewayVerified:true,cloudGalleryDeleteBusy:false,cloudGalleryPage:1,cloudGalleryTotal:2,
  cloudGalleryNavigationId:0,cloudGalleryRefreshOwner:0,cloudGalleryPrefetchTimer:null,
  cloudGalleryPageCache:new Map(),CLOUD_GALLERY_PAGE_SIZE:20,
  CLOUD_GALLERY_REFRESH_LABEL:'↻ Refresh Gallery',
  readCloudGalleryCache:()=>[],clearTimeout(){},
  cloudPageRequest:page=>pageRequest(page),
  cloudRememberAllIds(){},cloudRememberPage(){},renderCloudGallery(){},
  scheduleCloudGc(){},cloudPrefetchNextPage(){},
  cloudSyncStatus(message){status=message;},
  $:id=>id==='rvCloudRefreshGallery'?button:id==='rvCloudGalleryGrid'?grid:null};
 vm.runInNewContext(source.slice(refStart,refEnd),refCtx);
 const assertRestored=(disabled=false)=>{
  assert.equal(button.textContent,'↻ Refresh Gallery');
  assert.equal(button.disabled,disabled);
  assert.equal(button.attrs['aria-busy'],undefined);
  assert.equal(refCtx.cloudGalleryRefreshOwner,0);
 };
 pageRequest=async()=>({ideas:[{ideaId:'a'}],page:1,total:1,totalPages:1,ids:['a']});
 await refCtx.refreshCloudGallery(1,true);
 assertRestored();
 pageRequest=async()=>{throw Error('network down');};
 await assert.rejects(refCtx.refreshCloudGallery(1,true),/network down/);
 assertRestored();
 assert.match(status,/Gagal memuat halaman 1: network down/);
 // Older network refresh superseded by a cached page: cards visible, label back.
 let resolveFirst;pageRequest=()=>new Promise(resolve=>{resolveFirst=resolve;});
 const first=refCtx.refreshCloudGallery(1,true);
 assert.equal(button.textContent,'Loading...');assert.equal(button.disabled,true);
 refCtx.cloudGalleryPageCache.set(2,{ideas:[{ideaId:'c'}],total:21});
 const cached=await refCtx.refreshCloudGallery(2,false);
 assert.equal(cached.fromCache,true);assertRestored();
 resolveFirst({ideas:[{ideaId:'a'}],page:1,total:1,totalPages:1,ids:['a']});
 await first;assertRestored();
 // Older network refresh superseded by a newer network refresh: the newer
 // navigation keeps Loading... until it finishes.
 refCtx.cloudGalleryPageCache.clear();
 const resolvers=[];pageRequest=()=>new Promise(resolve=>resolvers.push(resolve));
 const older=refCtx.refreshCloudGallery(1,true);
 const newer=refCtx.refreshCloudGallery(1,true);
 resolvers[0]({ideas:[],page:1,total:0,totalPages:1,ids:[]});
 await older;
 assert.equal(button.textContent,'Loading...','superseded request must not restore over newer refresh');
 assert.equal(button.disabled,true);
 resolvers[1]({ideas:[{ideaId:'a'}],page:1,total:1,totalPages:1,ids:['a']});
 await newer;assertRestored();
 refCtx.gatewayVerified=false;button.textContent='Loading...';
 await refCtx.refreshCloudGallery(1,true);assertRestored(true);
 refCtx.gatewayVerified=true;refCtx.cloudGalleryDeleteBusy=true;button.textContent='Loading...';
 await refCtx.refreshCloudGallery(1,true);assertRestored(false);
});

test('GC trashes every card-owned file incl packageLegacy, assetRefs-only and orphan sweep; shared/unknown/exports retained',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'token_test',expires_at:Date.now()+3600000});
 const orig=global.fetch,mock=driveJsonMock();global.fetch=mock.fetch;
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const post=async body=>{const r=await handler({httpMethod:'POST',headers,body:JSON.stringify(body)});assert.equal(r.statusCode,200,r.body);return JSON.parse(r.body);};
  const F='application/vnd.google-apps.folder';
  mock.files.set('datefolder1',{id:'datefolder1',name:'2026-12-21',mimeType:F,parents:['folder12345']});
  mock.files.set('cardfolder1',{id:'cardfolder1',name:'Card',mimeType:F,parents:['datefolder1']});
  mock.files.set('filesfolder1',{id:'filesfolder1',name:'Files',mimeType:F,parents:['datefolder1']});
  const owned=(id,name,parents=['cardfolder1'],desc='RIVIS Card Package · Idea idea_gc_all · cardfile',mimeType='application/octet-stream')=>mock.files.set(id,{id,name,mimeType,parents,description:desc});
  owned('master_gc01','abcd_master.png',['cardfolder1'],'RIVIS Cloud Asset · Idea idea_gc_all · generated','image/png');
  owned('data_gc0001','abcd_master_data.json');
  owned('legacy_gc01','abcd_master_prompt.txt');
  owned('cover_gc001','abcd_master_cover.jpg',['cardfolder1'],'RIVIS Cloud Asset · Idea idea_gc_all · generated','image/jpeg');
  owned('scene_gc001','abcd_scene1.png',['cardfolder1'],'RIVIS Cloud Asset · Idea idea_gc_all · generated','image/png');
  owned('ref_gc00001','abcd_reference.png',['cardfolder1'],'RIVIS Cloud Asset · Idea idea_gc_all · reference','image/png');
  owned('indexonly01','abcd_index_only.png'); // only in catalog assetRefs, not in doc
  owned('orphan_gc01','abcd_orphan_data.json'); // no refs at all, provable by description + Card folder
  owned('shared_gc01','abcd_shared.png');
  mock.files.set('unknown_gc1',{id:'unknown_gc1',name:'catatan-pribadi.txt',mimeType:'text/plain',parents:['cardfolder1'],description:''});
  mock.files.set('meta_gc0001',{id:'meta_gc0001',name:'metadata_2026-12-21_120000_1cards.csv',mimeType:'text/csv',parents:['filesfolder1'],description:'RIVIS All Files export · 2026-12-21 · metadata.csv + manifest'});
  const asset=(driveFileId,assetType='cardfile',extra={})=>({assetId:'as_'+driveFileId,ideaId:'idea_gc_all',driveFileId,assetType,...extra});
  const assets=[asset('master_gc01','generated'),asset('data_gc0001'),asset('legacy_gc01'),asset('cover_gc001','generated'),asset('scene_gc001','generated',{sceneId:'scene1'}),asset('ref_gc00001','reference'),asset('shared_gc01')];
  await post({action:'save',idea:{ideaId:'idea_gc_all',conceptName:'GC All',cloudAssetRefs:{cover:assets[0],reference:assets[5],scenes:[assets[4]],package:[assets[1]],packageLegacy:[assets[2],assets[3]]}},assets});
  await post({action:'save',idea:{ideaId:'idea_gc_keep'},assets:[{assetId:'as_keep',ideaId:'idea_gc_keep',driveFileId:'shared_gc01',assetType:'cardfile'}]});
  const catalog=[...mock.files.values()].find(x=>x.name==='RIVIS_CLOUD_CATALOG.json');
  catalog.doc.ideas.find(x=>x.ideaId==='idea_gc_all').assetRefs.push('indexonly01');
  await post({action:'deleteMany',ideaIds:['idea_gc_all']});
  let gc,rounds=0;
  do{gc=await post({action:'gc',force:true});assert.ok(++rounds<10);}while(gc.gcPending>0);
  assert.deepEqual(gc.gcDeletedIds,['idea_gc_all']);
  for(const id of ['master_gc01','data_gc0001','legacy_gc01','cover_gc001','scene_gc001','ref_gc00001','indexonly01','orphan_gc01'])
   assert.equal(mock.files.get(id)?.trashed,true,id+' trashed by GC');
  assert.notEqual(mock.files.get('shared_gc01')?.trashed,true,'shared with remaining card retained');
  assert.notEqual(mock.files.get('unknown_gc1')?.trashed,true,'unknown file never touched');
  assert.notEqual(mock.files.get('meta_gc0001')?.trashed,true,'combined metadata batch export retained');
  assert.equal([...mock.files.values()].some(x=>x.name==='RIVIS_IDEA_idea_gc_all.json'),false,'idea JSON removed');
  assert.deepEqual(catalog.doc.ideas.map(x=>x.ideaId),['idea_gc_keep'],'catalog entry removed');
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('save/download UX: one-row right-aligned panel, All Files ZIP cloud export allowed only as export asset',()=>{
 const support=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 assert.match(support,/rivisSaveDownloadPanel/);
 // One row, right-aligned, no group labels and no footer explainer text.
 assert.match(support,/\.rsd-row\{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:nowrap\}/);
 assert.doesNotMatch(support,/rsd-group|rsd-foot|All Files = kartu \+ metadata\.csv · Cards = arsip proyek/);
 assert.match(support,/Cloud All Files<small>kartu \+ metadata\.csv<\/small>/);
 assert.match(support,/Download All Files<small>1 ZIP gabungan<\/small>/);
 assert.match(support,/Download All Cards<small>ZIP per kartu<\/small>/);
 // Mobile: sticky bottom, all three buttons share one row, sublabels hidden.
 assert.match(support,/@media\(max-width:767px\)[\s\S]*?button\{flex:1 1 0;min-width:0;padding:8px 6px;font-size:11px/);
 assert.match(support,/button small\{display:none\}/);
 assert.match(support,/min-height:36px/);
 assert.match(support,/padding:8px 12px;font-size:12px/);
 assert.doesNotMatch(support,/min-height:64px/);
 // Distinct color per button: green save, blue download files, purple download cards.
 assert.match(support,/\.rsd-save\{background:#047857\}/);
 assert.match(support,/\.rsd-download-files\{background:#1d4ed8\}/);
 assert.match(support,/\.rsd-download-cards\{background:#6d28d9\}/);
 // Chris rule: bump RIVIS patch version on every change/PR.
 assert.equal(JSON.parse(fs.readFileSync(path.join(root,'hybrid/version.json'),'utf8')).version,'3.4.208');
 // CORS preflight must allow every custom header the gateway client sends,
 // or Canvas fetch fails with 'Failed to fetch' before the chunk PUT runs.
 const buildSrc=fs.readFileSync(path.join(root,'cloudflare-gateway/build.mjs'),'utf8');
 const allow=buildSrc.match(/Access-Control-Allow-Headers':'([^']+)'/)[1];
 for(const h of ['Authorization','Content-Type','X-RIVIS-Account','X-RIVIS-Upload-Url','X-RIVIS-Mime-Type','X-RIVIS-Asset-Type','Content-Range','X-RIVIS-Query-Status','X-RIVIS-Total-Bytes'])
  assert.ok(allow.includes(h),'CORS allow-headers missing '+h);
 assert.match(buildSrc,/Access-Control-Allow-Methods':'GET, POST, PUT, OPTIONS'/);
 assert.match(support,/async function saveAllFilesToCloud/);
 assert.match(support,/assetType:'export',fileName:up\.fileName,mimeType:up\.mimeType/);
 assert.match(support,/async function buildAllFilesZip/);
 assert.match(support,/metadata_'\+dateFolder\+'_'\+hhmmss\+'_'\+withMetadata\.length\+'cards\.csv/);
 const initSrc=fs.readFileSync(path.join(root,'cloudflare-gateway/handlers/cloud-upload-init.cjs'),'utf8');
 assert.match(initSrc,/findOrCreateFolder\(dateFolder,folderId/);
 assert.match(initSrc,/dateFolderFallback/);
 const init=fs.readFileSync(path.join(root,'cloudflare-gateway/handlers/cloud-upload-init.cjs'),'utf8');
 const complete=fs.readFileSync(path.join(root,'cloudflare-gateway/handlers/cloud-upload-complete.cjs'),'utf8');
 for(const src of [init,complete]){
  assert.match(src,/fileExport=assetType==='export'&&\['application\/zip','text\/csv','application\/json'\]\.includes\(mime\)/);
  assert.match(src,/ZIP, CSV, and JSON are supported for export assets only/);
 }
});

test('update badge: backend-only version bump is detected and deployed runtime hash changes',()=>{
 const loader=fs.readFileSync(path.join(root,'scripts/make-canvas-release.py'),'utf8');
 const build=fs.readFileSync(path.join(root,'cloudflare-gateway/build.mjs'),'utf8');
 const version=JSON.parse(fs.readFileSync(path.join(root,'hybrid/version.json'),'utf8')).version;
 // Loader compares version as well as hashes and cache-busts the manifest.
 assert.match(loader,/release\.json\?t='\+Date\.now\(\).*cache:'no-store'/);
 assert.match(loader,/manifest\.version===RELEASE\.version&&NAMES\.every/);
 assert.match(loader,/Sudah versi terbaru v'\+manifest\.version/);
 assert.match(loader,/Update v'\+manifest\.version\+' ditemukan, memuat ulang/);
 assert.match(loader,/Gagal memeriksa update: /);
 assert.match(loader,/b\.textContent='v'\+RELEASE\.version/,'badge comes from stored/pinned release version');
 // Simulate the exact regression: identical module hashes, newer version.
 const names=['rivis.ai.js','rivis.ai-vector.js','rivis.support.js','rivis.meta-gen.html','rivis.gateway.js'];
 const hashes=Object.fromEntries(names.map(n=>[n,'a'.repeat(64)]));
 const isLatest=(manifest,current)=>manifest.version===current&&names.every(n=>manifest.hashes[n]===hashes[n]);
 assert.equal(isLatest({version:'3.4.188',hashes},'3.4.188'),true);
 assert.equal(isLatest({version:'3.4.189',hashes},'3.4.188'),false,'version-only bump must trigger store+reload, not Sudah versi terbaru');
 // Build stamps deployed runtime bytes from the same version.json source of
 // truth before hashing, so already-installed hash-only loaders also update.
 assert.match(build,/const releaseVersion=JSON\.parse\(read\(path\.join\(root,'hybrid','version\.json'\)\)\)\.version/);
 assert.match(build,/RIVIS release '\+releaseVersion/);
 assert.ok(build.indexOf('Buffer.concat([sourceBytes,stamp])')<build.indexOf("release.hashes[name]=createHash('sha256').update(bytes)"),'hash computed after version stamp');
 const support=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'));
 const stamped188=crypto.createHash('sha256').update(Buffer.concat([support,Buffer.from('\n/* RIVIS release 3.4.188 */\n')])).digest('hex');
 const stampedCurrent=crypto.createHash('sha256').update(Buffer.concat([support,Buffer.from('\n/* RIVIS release '+version+' */\n')])).digest('hex');
 assert.notEqual(stampedCurrent,stamped188,'client-visible support hash changes on version bump');
 assert.notEqual(stampedCurrent,crypto.createHash('sha256').update(support).digest('hex'));
});

test('boot auto-update: checks once on open, manual refresh unchanged once open',()=>{
 const loader=fs.readFileSync(path.join(root,'scripts/make-canvas-release.py'),'utf8');
 const support=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 // Loader checks release before loading modules, cache-busted + no-store.
 assert.match(loader,/async function bootUpdateCheck\(\)/);
 assert.ok(loader.indexOf('await bootUpdateCheck()')<loader.indexOf('const sources=await Promise.all(modules.map(verifiedFetch))'),'boot check runs before module load');
 assert.match(loader,/release\.json\?t='\+Date\.now\(\),\{cache:'no-store',signal:c\.signal\}/);
 assert.match(loader,/manifest\.version===RELEASE\.version&&NAMES\.every\(n=>manifest\.hashes\[n\]===files\[n\]\)/,'version+hash comparison');
 // No reload loop: one attempt per fingerprint per session.
 assert.match(loader,/sessionStorage\.getItem\('rivis\.release\.bootUpdate'\)===fingerprint/);
 assert.match(loader,/sessionStorage\.setItem\('rivis\.release\.bootUpdate',fingerprint\)/);
 // Offline/failed check falls back to cached/pinned release, manual button stays.
 assert.match(loader,/Cek update otomatis gagal, membuka versi v'\+RELEASE\.version/);
 assert.match(loader,/refresh\.onclick=async\(\)=>\{refresh\.disabled=true/,'manual refresh handler unchanged');
 assert.match(loader,/Sudah versi terbaru v'\+manifest\.version/);
 // Already-installed loaders get the same boot check from the remote module,
 // but never reload after the user has started interacting.
 assert.match(support,/async function checkRivisBootUpdate\(\)/);
 assert.match(support,/sessionStorage\.getItem\('rivis\.release\.bootUpdate'\)===fingerprint/,'no reload loop');
 assert.match(support,/if\(isLatest\|\|rivisBootInteracted\)return;/,'no mid-work reload');
 assert.match(support,/Cek update otomatis gagal/,'offline fallback is honest');
 assert.match(support,/setTimeout\(\(\)=>\{checkRivisBootUpdate\(\);\},0\)/);
});

test('save/download panel: handlers bound directly with visible feedback, sticky on mobile',()=>{
 const support=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 // Regression: save handlers live inside the gateway IIFE, not on window, so
 // inline onclick="saveAllFilesToCloud(this)" was a silent ReferenceError in Canvas.
 assert.doesNotMatch(support,/onclick="saveAllFilesToCloud\(this\)"/);
 assert.doesNotMatch(support,/onclick="saveAllToCloud\(this\)"/);
 assert.doesNotMatch(support,/onclick="handleDownloadResultsZip\(this\)"/);
 assert.doesNotMatch(support,/onclick="handleDownloadAllCardsZip\(this\)"/);
 for(const action of ['save-files','download-files','download-cards'])
  assert.match(support,new RegExp('data-rsd-action="'+action+'"'));
 assert.match(support,/panel\.querySelectorAll\('\[data-rsd-action\]'\)\.forEach\(btn=>btn\.addEventListener\('click'/);
 assert.match(support,/'save-files':saveAllFilesToCloud,'download-files':handleDownloadResultsZip,'download-cards':handleDownloadAllCardsZip/);
 // Visible status line inside the panel for every action outcome.
 assert.match(support,/id="rivisSaveDownloadStatus" class="rsd-status" role="status" aria-live="polite"/);
 assert.match(support,/function setSaveDownloadStatus\(message,type='info'\)/);
 assert.match(support,/setSaveDownloadStatus\('Fase 1\/2: menyimpan semua kartu/);
 assert.match(support,/setSaveDownloadStatus\('Fase 2\/2: menyimpan metadata\.csv \+ manifest/);
 assert.match(support,/metadata\.csv & manifest di '\+location/);
 assert.match(support,/metadata\.csv\/manifest gagal: '/);
 assert.match(support,/setSaveDownloadStatus\('Belum terhubung ke Google/);
 assert.match(support,/setSaveDownloadStatus\(saved\+' card berhasil disimpan ke Cloud Gallery\.'/);
 assert.match(support,/setSaveDownloadStatus\('Download All Files selesai: '/);
 assert.match(support,/setSaveDownloadStatus\('Gagal membuat ZIP kartu: '/);
 // Busy state on the clicked button.
 assert.match(support,/button\.disabled=true;button\.setAttribute\('aria-busy','true'\);button\.textContent='Menyimpan kartu\.\.\.'/);
 // Sticky bottom panel on mobile widths with safe-area padding.
 assert.match(support,/@media\(max-width:767px\)\{#rivisSaveDownloadPanel\{position:sticky;bottom:calc\(\.5rem \+ env\(safe-area-inset-bottom,0px\)\);z-index:40/);
});

test('one-click All Files cloud: cards + metadata.csv + manifest, no image ZIP duplicate',()=>{
 const support=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const fn=support.slice(support.indexOf('async function saveAllFilesToCloud'),support.indexOf('/* RIVIS save/download UX:'));
 // Sequence: save all cards first, then upload only CSV + manifest.
 assert.ok(fn.indexOf('await saveAllToCloud(null)')<fn.indexOf("mimeType:'text/csv'"),'cards saved before metadata upload');
 assert.match(fn,/buildAdobeStockCsv\(withMetadata\)/);
 assert.match(fn,/metadata_'\+dateFolder\+'_'\+hhmmss\+'_'\+withMetadata\.length\+'cards\.csv/);
 assert.match(fn,/manifest_'\+dateFolder\+'_'\+hhmmss\+'_'\+withMetadata\.length\+'cards\.json/);
 assert.match(fn,/cardFolder:dateFolder\+'\/Card',filesFolder:dateFolder\+'\/Files',assetFolder:dateFolder\+'\/Files\/asset'/);
 assert.doesNotMatch(fn,/svgFolder|Files\/svg/,'manifest points at Files/asset, not legacy Files/svg');
 assert.match(fn,/rasterFilename:/);
 assert.match(fn,/RIVIS CLOUD LIBRARY\/'\+\(fallback\?'':dateFolder\+'\/Files\/'\)\+csvName/);
 assert.match(fn,/mimeType:'application\/json'/);
 assert.doesNotMatch(fn,/buildAllFilesZip|application\/zip/,'no duplicate image ZIP in cloud save');
 // Partial-failure reporting + retry safety.
 assert.match(fn,/metadata\.csv\/manifest gagal/);
 assert.match(fn,/tidak akan dobel/);
 assert.match(fn,/rivisCombinedCsvPlan\(libraryIdeas,assess,cards\)/,'partial save blocks combined CSV');
 assert.match(fn,/Fase 1\/2/);
 assert.match(fn,/Fase 2\/2/);
 // Single Cloud save button beside the two Download buttons in one row.
 assert.match(support,/data-rsd-action="save-files"/);
 assert.doesNotMatch(support,/data-rsd-action="save-cards"/);
 assert.match(support,/data-rsd-action="download-files"/);
 assert.match(support,/data-rsd-action="download-cards"/);
 // Backend accepts csv/json only as export assets into the date folder.
 for(const f of ['cloud-upload-init.cjs','cloud-upload-complete.cjs']){
  const src=fs.readFileSync(path.join(root,'cloudflare-gateway/handlers',f),'utf8');
  assert.match(src,/fileExport=assetType==='export'&&\['application\/zip','text\/csv','application\/json'\]\.includes\(mime\)/);
 }
});

test('downloads restored to pre-2026-12-18 original: no WORKBENCH: no date folder/manifest, original ZIP names and entries',()=>{
 const support=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const slice=(a,b)=>support.slice(support.indexOf(a),support.indexOf(b,support.indexOf(a)));
 // Download All Files (originally Download Result): one combined ZIP named
 // <theme>_dan_<n-1>_lainnya_<YYYY-MM-DD>.zip (no WORKBENCH_ prefix), entries at ZIP root.
 const allFiles=slice('async function buildAllFilesZip','async function handleDownloadResultsZip');
 assert.match(allFiles,/filename:getResultZipFilename\(generated\[0\],generated\.length\)/);
 assert.doesNotMatch(support,/WORKBENCH/,'no WORKBENCH.txt or WORKBENCH_ prefix in any download path');
 assert.match(support,/function getResultZipFilename\(idea,count\)\{const date=new Date\(\)\.toISOString\(\)\.slice\(0,10\);[\s\S]*?_dan_\$\{count-1\}_lainnya/);
 assert.match(allFiles,/zip\.file\(exported\.filename,exported\.data/,'raster at ZIP root, original base name');
 assert.match(allFiles,/zip\.file\(`series\/\$\{getCardBaseFilename\(idea\)\}\/\$\{exported\.filename\}`/,'series scenes under series/<base>/ as before');
 assert.match(allFiles,/zip\.file\(`series\/\$\{getCardBaseFilename\(idea\)\}\/series_bible\.json`/);
 assert.match(allFiles,/zip\.file\('metadata\.csv','Filename,Title,Keywords,Category,Releases/,'combined metadata.csv at root, original name');
 // No date-main structure, manifest, or svg folder inside downloads.
 assert.doesNotMatch(allFiles,/dateFolder|manifest|svg\/|metadata_'\+dateFolder/);
 // Download All Cards (originally Download All Card): one ZIP per card named
 // <base>.zip; non-series entries at ZIP root with original base naming.
 const allCards=slice('async function handleDownloadAllCardsZip','function getResultZipFilename');
 assert.match(allCards,/filename:getCardBaseFilename\(idea\)\+'\.zip'/);
 assert.doesNotMatch(allCards,/dateFolder|manifest/);
 const fourFile=slice('async function createFourFileCardZip','/* Canvas can suppress');
 assert.match(fourFile,/zip\.file\(exported\.filename,exported\.data/);
 assert.match(fourFile,/zip\.file\(base\+'_prompt\.txt'/);
 assert.match(fourFile,/zip\.file\(base\+'_blueprint\.json'/);
 assert.match(fourFile,/zip\.file\(base\+'_metadata\.csv','Filename,Title,Keywords,Category,Releases/);
 assert.doesNotMatch(fourFile,/dateFolder|manifest|svg\//);
 // Series card ZIP keeps original helper layout: scenes/ + scene metadata.
 const helper=slice('async function helperCreateCardZipContent','function qualityDownloadNotice');
 assert.match(helper,/zip\.file\(`\$\{prefix\}scenes\/\$\{exported\.filename\}`/);
 assert.match(helper,/\$\{baseName\}_scene_metadata\.csv/);
 assert.match(helper,/\$\{baseName\}_series_bible\.json/);
 assert.match(helper,/\$\{baseName\}_data\.json/);
 // Original naming rule: raster filename is base name without -edt/prefix/cover;
 // only metadata filename (CSV row) carries -edt.svg for vector assets.
 assert.match(support,/const filename=`\$\{getCardBaseFilename\(idea\)\}\.\$\{format\}`/,'exported raster keeps original base name');
 assert.match(support,/if\(!isRasterIdea\(idea\)\)return`\$\{base\}-edt\.svg`;/,'metadata filename is -edt.svg');
 assert.doesNotMatch(allFiles+fourFile,/-cover|-edt\.(?:png|jpe?g)/,'no -cover or -edt raster names in downloads');
});

test('export upload end-to-end: init -> chunk/status -> complete accepts CSV and JSON only as export',async()=>{
 setEnv();
 const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000});
 const orig=global.fetch;
 const headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
 try{
  for(const [mimeType,fileName,content,format] of [
   ['text/csv','metadata_1037.csv','Filename,Title\nx.svg,Test\n','csv'],
   ['application/json','manifest_1037.json','{"cards":4}','json'],
   ['application/zip','files_1037.zip','PK\x03\x04zip','zip']
  ]){
   const bytes=Buffer.from(content);
   const driveFile={id:'exportfile_'+format,name:fileName,mimeType,size:String(bytes.length),parents:['filesfolder1']};
   const seen=[];
   global.fetch=async(url,opts={})=>{
    const uri=String(url);seen.push((opts.method||'GET')+' '+uri.split('?')[0]);
    const resp=(body,status=200,hdrs={})=>({ok:status>=200&&status<300,status,headers:{get:n=>hdrs[n.toLowerCase()]||null},text:async()=>JSON.stringify(body),json:async()=>body});
    if(uri.includes('/drive/v3/files?q=')){
     const q=decodeURIComponent(uri);
     if(q.includes("name = '2026-12-21'"))return resp({files:[{id:'datefolder1',name:'2026-12-21',mimeType:'application/vnd.google-apps.folder',parents:['folder12345']}]});
     if(q.includes("name = 'Files'"))return resp({files:[{id:'filesfolder1',name:'Files',mimeType:'application/vnd.google-apps.folder',parents:['datefolder1']}]});
     return resp({files:[]});
    }
    if(uri.includes('/upload/drive/v3/files?uploadType=resumable')&&opts.method==='POST'){
     assert.equal(opts.headers['X-Upload-Content-Type'],mimeType);
     assert.equal(JSON.parse(opts.body).parents[0],'filesfolder1','combined metadata lands in YYYY-MM-DD/Files/');assert.equal(JSON.parse(opts.body).name,fileName,'exact filename, no prefix');
     return resp({},200,{location:'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=export_'+format});
    }
    if(uri.includes('/upload/drive/v3/files')&&opts.method==='PUT'){
     assert.equal(opts.headers['Content-Type'],mimeType);
     if(opts.headers['Content-Range']===`bytes */${bytes.length}`)
      return resp(driveFile,200);
     assert.equal(opts.headers['Content-Range'],`bytes 0-${bytes.length-1}/${bytes.length}`);
     assert.deepEqual(opts.body,bytes);
     return resp(driveFile,201);
    }
    if(uri.includes('/drive/v3/files/exportfile_'+format))return resp(driveFile);
    if(uri.includes('/drive/v3/files/filesfolder1'))
     return resp({id:'filesfolder1',name:'Files',mimeType:'application/vnd.google-apps.folder',parents:['datefolder1']});
    if(uri.includes('/drive/v3/files/datefolder1'))
     return resp({id:'datefolder1',name:'2026-12-21',mimeType:'application/vnd.google-apps.folder',parents:['folder12345']});
    throw Error('Unexpected Drive call '+uri);
   };
   const initRes=await cloudUploadInit({httpMethod:'POST',headers,body:JSON.stringify({ideaId:'batch_20261221',assetId:'exp_'+format+'_test',assetType:'export',fileName,mimeType,size:bytes.length,dateFolder:'2026-12-21'})});
   assert.equal(initRes.statusCode,200,initRes.body);
   const init=JSON.parse(initRes.body);assert.equal(init.assetType,'export');assert.ok(init.uploadUrl);
   const chunkHeaders={...headers,'x-rivis-upload-url':init.uploadUrl,'x-rivis-mime-type':mimeType,'x-rivis-asset-type':init.assetType};
   const chunkRes=await cloudUploadChunk({httpMethod:'PUT',isBase64Encoded:true,headers:{...chunkHeaders,'content-range':`bytes 0-${bytes.length-1}/${bytes.length}`},body:bytes.toString('base64')});
   assert.equal(chunkRes.statusCode,200,chunkRes.body);
   assert.equal(JSON.parse(chunkRes.body).done,true);
   const statusRes=await cloudUploadChunk({httpMethod:'PUT',headers:{...chunkHeaders,'x-rivis-query-status':'1','x-rivis-total-bytes':String(bytes.length)}});
   assert.equal(statusRes.statusCode,200,statusRes.body);
   assert.equal(JSON.parse(statusRes.body).done,true);
   const completeRes=await cloudUploadComplete({httpMethod:'POST',headers,body:JSON.stringify({ideaId:'batch_20261221',assetId:'exp_'+format+'_test',driveFileId:driveFile.id,assetType:'export',mimeType,fileName,size:bytes.length,dateFolder:'2026-12-21'})});
   assert.equal(completeRes.statusCode,200,completeRes.body);
   const asset=JSON.parse(completeRes.body).asset;
   assert.equal(asset.format,format);assert.equal(asset.mimeType,mimeType);
   assert.ok(seen.length>=5,'full init/chunk/status/complete path exercised');
  }
  // Same MIME without assetType=export must still be rejected at chunk layer,
  // and card image MIME restrictions are unchanged.
  global.fetch=async()=>{throw Error('must not reach Drive');};
  for(const [mimeType,assetType] of [['text/csv','generated'],['application/json',''],['application/zip','reference'],['text/plain','export'],['text/plain','generated'],['text/csv','reference'],['image/tiff','generated']]){
   const res=await cloudUploadChunk({httpMethod:'PUT',isBase64Encoded:true,headers:{...headers,'x-rivis-upload-url':'https://www.googleapis.com/upload/drive/v3/files?upload_id=x1','x-rivis-mime-type':mimeType,'x-rivis-asset-type':assetType,'content-range':'bytes 0-2/3'},body:Buffer.from('abc').toString('base64')});
   assert.equal(res.statusCode,415,mimeType+'/'+assetType+' '+res.body);
  }
  // Client must declare asset type on chunk + status requests.
  for(const f of ['hybrid/rivis.gateway.js','public/rivis-cloud/gateway.js']){
   const src=fs.readFileSync(path.join(root,f),'utf8');
   assert.equal((src.match(/X-RIVIS-Asset-Type/g)||[]).length,2,f);
  }
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('date is main structure: exact metadata filename in YYYY-MM-DD folder, legacy root kept, outside rejected',async()=>{
 // Helper-level parent verification.
 assert.equal(h.isDateFolderName('2026-12-21'),true);
 assert.equal(h.isDateFolderName('2026-02-30'),false);
 assert.equal(h.isDateFolderName('Files'),false);
 const metaById={
  datefolder1:{id:'datefolder1',name:'2026-12-21',mimeType:'application/vnd.google-apps.folder',parents:['folder12345']},
  svgfolder1:{id:'svgfolder1',name:'svg',mimeType:'application/vnd.google-apps.folder',parents:['datefolder1']},
  filesfolder1:{id:'filesfolder1',name:'Files',mimeType:'application/vnd.google-apps.folder',parents:['folder12345']},
  randomfolder1:{id:'randomfolder1',name:'Random',mimeType:'application/vnd.google-apps.folder',parents:['folder12345']},
  outsidefolder1:{id:'outsidefolder1',name:'2026-12-21',mimeType:'application/vnd.google-apps.folder',parents:['someoneelse1']}
 };
 const fakeFetch=async(url)=>{const id=String(url).split('/files/')[1].split('?')[0];const meta=metaById[id];
  return {ok:!!meta,status:meta?200:404,json:async()=>meta||{}};};
 const inside=parents=>h.isInsideLibrary('tok','folder12345',parents,{fetchImpl:fakeFetch});
 assert.equal(await inside(['folder12345']),true,'legacy root asset');
 assert.equal(await inside(['datefolder1']),true,'date folder asset');
 assert.equal(await inside(['svgfolder1']),true,'svg subfolder asset');
 assert.equal(await inside(['filesfolder1']),true,'legacy Files export');
 assert.equal(await inside(['randomfolder1']),false,'non-date subfolder rejected');
 assert.equal(await inside(['outsidefolder1']),false,'date folder outside library rejected');
 assert.equal(await inside(['unknownfolder1']),false,'unknown parent rejected');
 assert.equal(await inside([]),false);

 setEnv();
 const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000,email:'member@gmail.com',user:{email:'member@gmail.com',role:'user',drive_folder_id:'folder12345'}});
 const orig=global.fetch;
 const headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
 const resp=(body,status=200,hdrs={})=>({ok:status>=200&&status<300,status,headers:{get:n=>hdrs[n.toLowerCase()]||null},text:async()=>JSON.stringify(body),json:async()=>body});
 try{
  // 1) New card master: date folder is created, filename is the exact
  // metadata stem (no assetId_ prefix, no -cover).
  let createdFolders=[],uploadMeta=null;
  global.fetch=async(url,opts={})=>{
   const uri=String(url);
   if(uri.includes('/drive/v3/files?q='))return resp({files:[]});
   if(uri.includes('/drive/v3/files?fields=id,name')&&opts.method==='POST'){
    const createdFolder=JSON.parse(opts.body);createdFolders.push(createdFolder);
    return resp({id:createdFolder.name==='Card'?'cardfolder1':'datefolder1',name:createdFolder.name,mimeType:'application/vnd.google-apps.folder',parents:createdFolder.parents});
   }
   if(uri.includes('/upload/drive/v3/files?uploadType=resumable')&&opts.method==='POST'){
    uploadMeta=JSON.parse(opts.body);
    return resp({},200,{location:'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=date1'});
   }
   throw Error('Unexpected Drive call '+uri);
  };
  const initRes=await cloudUploadInit({httpMethod:'POST',headers,body:JSON.stringify({ideaId:'idea_date1',assetId:'as_date1',assetType:'generated',fileName:'1xdw_botanical_garde.png',mimeType:'image/png',size:1234,dateFolder:'2026-12-21'})});
  assert.equal(initRes.statusCode,200,initRes.body);
  assert.deepEqual(createdFolders.map(f=>f.name),['2026-12-21','Card']);
  assert.deepEqual(createdFolders[0].parents,['folder12345']);
  assert.deepEqual(createdFolders[1].parents,['datefolder1']);
  assert.equal(uploadMeta.name,'1xdw_botanical_garde.png','original base name, no -edt/prefix/cover');
  assert.deepEqual(uploadMeta.parents,['cardfolder1']);
  const init=JSON.parse(initRes.body);
  assert.equal(init.dateFolder,'2026-12-21');assert.equal(init.dateFolderFallback,false);

  // 2) Existing date folder is reused (no second folder created).
  global.fetch=async(url,opts={})=>{
   const uri=String(url);
   if(uri.includes('/drive/v3/files?q=')){
    const q=decodeURIComponent(uri);
    if(q.includes("name = '2026-12-21'"))return resp({files:[{id:'datefolder1',name:'2026-12-21',mimeType:'application/vnd.google-apps.folder',parents:['folder12345']}]});
    if(q.includes("name = 'Card'"))return resp({files:[{id:'cardfolder1',name:'Card',mimeType:'application/vnd.google-apps.folder',parents:['datefolder1']}]});
    return resp({files:[]});
   }
   if(uri.includes('/drive/v3/files?fields=id,name')&&opts.method==='POST')throw Error('must reuse date folder');
   if(uri.includes('/upload/drive/v3/files?uploadType=resumable'))return resp({},200,{location:'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=date2'});
   throw Error('Unexpected Drive call '+uri);
  };
  const reuseRes=await cloudUploadInit({httpMethod:'POST',headers,body:JSON.stringify({ideaId:'idea_date2',assetId:'as_date2',assetType:'generated',fileName:'kd23_easter_egg_hunt.png',mimeType:'image/png',size:99,dateFolder:'2026-12-21'})});
  assert.equal(reuseRes.statusCode,200,reuseRes.body);

  // 3) Legacy prefixed root asset with identical content is renamed to the
  // exact name and moved into the date folder, not re-uploaded.
  let patchUrl='',patchBody=null;
  global.fetch=async(url,opts={})=>{
   const uri=String(url);
   if(uri.includes('/drive/v3/files?q=')){
    const q=decodeURIComponent(uri);
    if(q.includes("name = '2026-12-21'"))return resp({files:[{id:'datefolder1',name:'2026-12-21',mimeType:'application/vnd.google-apps.folder',parents:['folder12345']}]});
    if(q.includes("name = 'Card'"))return resp({files:[{id:'cardfolder1',name:'Card',mimeType:'application/vnd.google-apps.folder',parents:['datefolder1']}]});
    return resp({files:[]});
   }
   if(uri.includes('/drive/v3/files/legacyfile1')&&opts.method==='PATCH'){
    patchUrl=uri;patchBody=JSON.parse(opts.body);
    return resp({id:'legacyfile1',name:patchBody.name,mimeType:'image/png',size:'1234',parents:['datefolder1']});
   }
   if(uri.includes('/drive/v3/files/legacyfile1'))
    return resp({id:'legacyfile1',name:'as_date1_1xdw_botanical_garde-cover.png',mimeType:'image/png',size:'1234',parents:['folder12345'],description:'RIVIS Cloud Asset · Idea idea_date1 · generated'});
   throw Error('Unexpected Drive call '+uri);
  };
  const renameRes=await cloudUploadInit({httpMethod:'POST',headers,body:JSON.stringify({ideaId:'idea_date1',assetId:'as_date1',assetType:'generated',fileName:'1xdw_botanical_garde.png',mimeType:'image/png',size:1234,dateFolder:'2026-12-21',existingDriveFileId:'legacyfile1'})});
  assert.equal(renameRes.statusCode,200,renameRes.body);
  const renamed=JSON.parse(renameRes.body);
  assert.equal(renamed.recovered,true);assert.equal(renamed.renamed,true);
  assert.equal(patchBody.name,'1xdw_botanical_garde.png');
  assert.ok(decodeURIComponent(patchUrl).includes('addParents=cardfolder1'));
  assert.ok(decodeURIComponent(patchUrl).includes('removeParents=folder12345'));

  // 4) Complete/download/thumbnail accept date-folder and legacy-root
  // parents, reject outside folders.
  const fileMeta={id:'assetfile1',name:'1xdw_botanical_garde.png',mimeType:'image/png',size:'4',parents:['datefolder1'],thumbnailLink:'https://thumb.example/x'};
  global.fetch=async(url,opts={})=>{
   const uri=String(url);
   if(uri.includes('/drive/v3/files/assetfile1'))return resp(fileMeta);
   if(uri.includes('/drive/v3/files/datefolder1'))return resp(metaById.datefolder1);
   if(uri.includes('/drive/v3/files/outsidefolder1'))return resp(metaById.outsidefolder1);
   if(uri.startsWith('https://thumb.example/'))return {ok:true,status:200,headers:{get:()=>'image/jpeg'},arrayBuffer:async()=>Buffer.from([1,2,3]).buffer,json:async()=>({})};
   throw Error('Unexpected Drive call '+uri);
  };
  const completeBody={ideaId:'idea_date1',assetId:'as_date1',driveFileId:'assetfile1',assetType:'generated',mimeType:'image/png',fileName:fileMeta.name,size:4,dateFolder:'2026-12-21'};
  const completeRes=await cloudUploadComplete({httpMethod:'POST',headers,body:JSON.stringify(completeBody)});
  assert.equal(completeRes.statusCode,200,completeRes.body);
  assert.equal(JSON.parse(completeRes.body).asset.dateFolder,'2026-12-21');
  assert.equal(JSON.parse(completeRes.body).asset.fileName,'1xdw_botanical_garde.png');
  const thumbRes=await cloudThumbnail({httpMethod:'GET',headers,queryStringParameters:{fileId:'assetfile1'}});
  assert.equal(thumbRes.statusCode,200,thumbRes.body);
  fileMeta.parents=['folder12345']; // legacy root still works
  assert.equal((await cloudUploadComplete({httpMethod:'POST',headers,body:JSON.stringify(completeBody)})).statusCode,200);
  fileMeta.parents=['outsidefolder1']; // outside library rejected everywhere
  assert.equal((await cloudUploadComplete({httpMethod:'POST',headers,body:JSON.stringify(completeBody)})).statusCode,403);
  assert.equal((await cloudThumbnail({httpMethod:'GET',headers,queryStringParameters:{fileId:'assetfile1'}})).statusCode,404);
  assert.equal((await cloudDownload({httpMethod:'GET',headers,queryStringParameters:{fileId:'assetfile1'}})).statusCode,404);

  // Client wiring: local date folder sent, exact stem names, no -cover.
  const support=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
  assert.match(support,/function localDateFolder/);
  assert.match(support,/dateFolder:localDateFolder\(\)/);
  assert.match(support,/uploadCloudImage\(idea,idea\.generatedImageUrl,'generated','',base,old\.cover,/,'raster master uses original base name without -edt');
  assert.match(support,/filename:marker\.metadataFilename,svgFilename:marker\.assetFilename,\.\.\.marker,primarySearchQuery:/);
  assert.doesNotMatch(support,/base\+'-cover'/);
  const dataSrc=fs.readFileSync(path.join(root,'cloudflare-gateway/handlers/cloud-data.cjs'),'utf8');
  assert.match(dataSrc,/isInsideLibrary\(ctx\.token,ctx\.folderId,metadata\?\.parents/,'delete/GC parent check accepts date folder');
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('Cloud All Files structure: YYYY-MM-DD/Card flat extracted package + YYYY-MM-DD/Files combined metadata',async()=>{
 // Parent verification for the flat layout.
 const metaById={
  datefolder1:{id:'datefolder1',name:'2026-12-21',mimeType:'application/vnd.google-apps.folder',parents:['folder12345']},
  cardfolder1:{id:'cardfolder1',name:'Card',mimeType:'application/vnd.google-apps.folder',parents:['datefolder1']},
  filesfolder1:{id:'filesfolder1',name:'Files',mimeType:'application/vnd.google-apps.folder',parents:['datefolder1']},
  filessvg1:{id:'filessvg1',name:'svg',mimeType:'application/vnd.google-apps.folder',parents:['filesfolder1']},
  filesasset1:{id:'filesasset1',name:'asset',mimeType:'application/vnd.google-apps.folder',parents:['filesfolder1']},
  basefolder1:{id:'basefolder1',name:'1xdw_botanical_garde',mimeType:'application/vnd.google-apps.folder',parents:['cardfolder1']},
  randomdate1:{id:'randomdate1',name:'Random',mimeType:'application/vnd.google-apps.folder',parents:['datefolder1']}
 };
 const fakeFetch=async(url)=>{const id=String(url).split('/files/')[1].split('?')[0];const meta=metaById[id];
  return {ok:!!meta,status:meta?200:404,json:async()=>meta||{}};};
 const inside=parents=>h.isInsideLibrary('tok','folder12345',parents,{fetchImpl:fakeFetch});
 assert.equal(await inside(['cardfolder1']),true,'flat Card package');
 assert.equal(await inside(['filesfolder1']),true,'Files combined metadata');
 assert.equal(await inside(['filesasset1']),true,'Files/asset finals');
 assert.equal(await inside(['filessvg1']),true,'legacy Files/svg finals stay readable for Gallery/GC/dedupe');
 assert.equal(await inside(['basefolder1']),false,'no per-card subfolder');
 assert.equal(await inside(['randomdate1']),false,'random folder under date rejected');

 setEnv();
 const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000});
 const orig=global.fetch;
 const headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
 const resp=(body,status=200,hdrs={})=>({ok:status>=200&&status<300,status,headers:{get:n=>hdrs[n.toLowerCase()]||null},text:async()=>JSON.stringify(body),json:async()=>body});
 try{
  const folders={'2026-12-21|folder12345':'datefolder1','Card|datefolder1':'cardfolder1','Files|datefolder1':'filesfolder1'};
  const created=[],uploads=[];
  global.fetch=async(url,opts={})=>{
   const uri=String(url);
   if(uri.includes('/drive/v3/files?q=')){
    const q=decodeURIComponent(uri);
    const name=(q.match(/name = '([^']+)'/)||[])[1];
    const parent=(q.match(/'([^']+)' in parents/)||[])[1];
    const id=folders[name+'|'+parent];
    if(id)return resp({files:[{id,name,mimeType:'application/vnd.google-apps.folder',parents:[parent]}]});
    return resp({files:[]});
   }
   if(uri.includes('/drive/v3/files?fields=id,name')&&opts.method==='POST'){
    const body=JSON.parse(opts.body);created.push(body);
    const id=body.name.toLowerCase()+'folder1';folders[body.name+'|'+body.parents[0]]=id;
    return resp({id,name:body.name,mimeType:'application/vnd.google-apps.folder',parents:body.parents});
   }
   if(uri.includes('/upload/drive/v3/files?uploadType=resumable')&&opts.method==='POST'){
    uploads.push(JSON.parse(opts.body));
    return resp({},200,{location:'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=flat1'});
   }
   throw Error('Unexpected Drive call '+uri);
  };
  // Raster master + card package file land flat in Card/.
  for(const body of [
   {ideaId:'idea_flat1',assetId:'as_flat1',assetType:'generated',fileName:'1xdw_botanical_garde.png',mimeType:'image/png',size:1234,dateFolder:'2026-12-21',folderPath:['Card']},
   {ideaId:'idea_flat1',assetId:'as_flat2',assetType:'cardfile',fileName:'1xdw_botanical_garde_prompt.txt',mimeType:'text/plain',size:42,dateFolder:'2026-12-21',folderPath:['Card'],contentHash:'a'.repeat(64)},
   {ideaId:'idea_flat1',assetId:'as_flat3',assetType:'cardfile',fileName:'1xdw_botanical_garde_metadata.csv',mimeType:'text/csv',size:42,dateFolder:'2026-12-21',folderPath:['Card']}
  ]){
   const res=await cloudUploadInit({httpMethod:'POST',headers,body:JSON.stringify(body)});
   assert.equal(res.statusCode,200,res.body);
   assert.deepEqual(JSON.parse(res.body).folderPath,['Card']);
  }
  assert.deepEqual(uploads.map(u=>u.parents[0]),['cardfolder1','cardfolder1','cardfolder1'],'all card files flat in Card/');
  assert.match(uploads[1].description,/RIVIS Card Package · Idea idea_flat1 · cardfile · sha256:/);
  // Combined metadata lands in Files/.
  const expRes=await cloudUploadInit({httpMethod:'POST',headers,body:JSON.stringify({ideaId:'batch_flat',assetId:'exp_flat',assetType:'export',fileName:'metadata_2026-12-21_112400_4cards.csv',mimeType:'text/csv',size:10,dateFolder:'2026-12-21',folderPath:['Files']})});
  assert.equal(expRes.statusCode,200,expRes.body);
  assert.deepEqual(JSON.parse(expRes.body).folderPath,['Files'],'metadata/manifest stay in Files/');
  assert.equal(uploads.at(-1).parents[0],'filesfolder1');
  // Final assets target Files/asset/ (production is not SVG-only); the
  // asset folder is created on demand under Files/.
  const assetRes=await cloudUploadInit({httpMethod:'POST',headers,body:JSON.stringify({ideaId:'batch_flat',assetId:'exp_asset',assetType:'export',fileName:'manifest_2026-12-21_112400_4cards.json',mimeType:'application/json',size:10,dateFolder:'2026-12-21',folderPath:['Files','asset']})});
  assert.equal(assetRes.statusCode,200,assetRes.body);
  assert.deepEqual(JSON.parse(assetRes.body).folderPath,['Files','asset']);
  assert.deepEqual(uploads.at(-1).parents,['assetfolder1'],'final asset lands in Files/asset/');
  assert.ok(created.some(c=>c.name==='asset'&&c.parents[0]==='filesfolder1'),'asset folder created under Files/');
  // Legacy payload asking for Files/svg/ is normalized to Files/asset/;
  // no new svg folder is created.
  const legacySvgRes=await cloudUploadInit({httpMethod:'POST',headers,body:JSON.stringify({ideaId:'batch_flat',assetId:'exp_legacysvg',assetType:'export',fileName:'manifest_2026-12-21_112500_4cards.json',mimeType:'application/json',size:10,dateFolder:'2026-12-21',folderPath:['Files','svg']})});
  assert.equal(legacySvgRes.statusCode,200,legacySvgRes.body);
  assert.deepEqual(JSON.parse(legacySvgRes.body).folderPath,['Files','asset'],'legacy Files/svg payload normalized');
  assert.deepEqual(uploads.at(-1).parents,['assetfolder1'],'legacy payload lands in Files/asset/, not Files/svg/');
  assert.ok(!created.some(c=>c.name==='svg'),'no new svg folder created');
  // Per-card subfolder path is canonicalized back to flat Card/ server-side.
  const badRes=await cloudUploadInit({httpMethod:'POST',headers,body:JSON.stringify({ideaId:'idea_flat1',assetId:'as_bad',assetType:'generated',fileName:'1xdw_botanical_garde.png',mimeType:'image/png',size:10,dateFolder:'2026-12-21',folderPath:['Card','1xdw_botanical_garde']})});
  assert.equal(badRes.statusCode,200,badRes.body);
  assert.deepEqual(JSON.parse(badRes.body).folderPath,['Card']);
  assert.deepEqual(uploads.at(-1).parents,['cardfolder1']);
  // Changed card package content updates the owned file in place.
  global.fetch=async(url,opts={})=>{
   const uri=String(url);
   if(uri.includes('/drive/v3/files?q=')){
    const q=decodeURIComponent(uri);
    if(q.includes("name = '2026-12-21'"))return resp({files:[{id:'datefolder1',name:'2026-12-21',mimeType:'application/vnd.google-apps.folder',parents:['folder12345']}]});
    if(q.includes("name = 'Card'"))return resp({files:[{id:'cardfolder1',name:'Card',mimeType:'application/vnd.google-apps.folder',parents:['datefolder1']}]});
    if(q.includes("name = '1xdw_botanical_garde_prompt.txt'"))return resp({files:[{id:'promptfile1',name:'1xdw_botanical_garde_prompt.txt',mimeType:'text/plain',size:'40',parents:['cardfolder1'],description:'RIVIS Card Package · Idea idea_flat1 · cardfile · sha256:'+'b'.repeat(64)}]});
    return resp({files:[]});
   }
   if(uri.includes('/upload/drive/v3/files/promptfile1')&&opts.method==='PATCH')
    return resp({},200,{location:'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=upd1'});
   throw Error('Unexpected Drive call '+uri);
  };
  const updRes=await cloudUploadInit({httpMethod:'POST',headers,body:JSON.stringify({ideaId:'idea_flat1',assetId:'as_flat2',assetType:'cardfile',fileName:'1xdw_botanical_garde_prompt.txt',mimeType:'text/plain',size:42,dateFolder:'2026-12-21',folderPath:['Card'],contentHash:'a'.repeat(64)})});
  assert.equal(updRes.statusCode,200,updRes.body);
  const upd=JSON.parse(updRes.body);
  assert.equal(upd.updateFileId,'promptfile1','changed package file updates in place, no duplicate');
  assert.ok(upd.uploadUrl&&!upd.existingFileId);
  // Client wiring: flat Card extraction + Files combined metadata.
  const support=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
  assert.match(support,/function buildCardPackageFiles/);
  assert.match(support,/folderPath:\['Card'\]/);
  assert.doesNotMatch(support,/\['Card',base/,'no per-card subfolder');
  // Two files per card: package upload is only <base>_data.json.
  const pkg=support.slice(support.indexOf('function buildCardPackageFiles'),support.indexOf('// Legacy redundant package files'));
  assert.match(pkg,/_data\.json',mimeType:'application\/json'/);
  assert.doesNotMatch(pkg,/_prompt\.txt|_metadata\.|_blueprint\.json|_series_bible\.json|_scene_prompts|_scene_metadata/,'no redundant package uploads');
  assert.match(support,/packageVersion:2/);
  assert.match(support,/jsonClean\.blueprint=blueprint/);
  assert.match(support,/jsonClean\.tags=/);
  assert.match(support,/migrateRedundantRefs:redundantRefs/);
  assert.match(support,/assetType:'cardfile'/);
  assert.match(support,/folderPath:\['Files'\]/);
  assert.match(support,/dateFolder\+'\/Files\/'\)\+csvName/);
  assert.doesNotMatch(support,/WORKBENCH/);
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('cloud filename parity: old loader slug-cover normalized to Download kode_nama20 in Card',async()=>{
 // Download, Cloud master/data and metadata all derive from one base.
 const support=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const baseStart=support.indexOf('function getCardUniqueCode');
 const baseEnd=support.indexOf('const ADOBE_STOCK_CATEGORIES',baseStart);
 const api=vm.runInNewContext(support.slice(baseStart,baseEnd)+'\n({getCardBaseFilename})',{});
 const idea={ideaId:'idea_31aq',shortCode:'31aq',metadata:{stockTitle:'Reading reward badges for classroom motivation'}};
 const base=api.getCardBaseFilename(idea);
 assert.equal(base,'31aq_reading_reward_');
 assert.equal(base.length,20,'full-title base is exactly kode_nama 20 chars');
 assert.equal(base+'.jpg','31aq_reading_reward_.jpg','Download/Cloud raster name');
 assert.equal(base+'-edt.svg','31aq_reading_reward_-edt.svg','metadata/SVG name');
 assert.match(support,/cardBaseFilename:String\(fileName\|\|''\)\.replace\(\/-reference\$\/,' '\)|cardBaseFilename:String\(fileName\|\|''\)\.replace\(\/-reference\$\/,' '\)|cardBaseFilename:String\(fileName\|\|''\)/,'client sends explicit Download base to Cloud');
 assert.match(support,/cardBaseFilename:getCardBaseFilename\(idea\)/,'data.json sends explicit Download base');
 // Filename inside combined Cloud metadata == filename inside Download
 // metadata for the same card: both go through buildAdobeStockCsvRow ->
 // getMetadataAssetFilename -> kode_nama20 + -edt.svg (vector mode).
 const metaStart=support.indexOf('function getMetadataAssetFilename');
 const metaEnd=support.indexOf('function checkForDuplicateConcept',metaStart);
 const metaApi=vm.runInNewContext(
  support.slice(baseStart,baseEnd)+support.slice(metaStart,metaEnd)+
  '\n({getCardBaseFilename,getMetadataAssetFilename,buildAdobeStockCsv,buildAdobeStockCsvRow})',
  {isRasterIdea:()=>false,rasterSnapshot:()=>({format:'jpg'}),isOfflineDemo:()=>false,
   adobeCsvCell:v=>'"'+String(v??'').replace(/"/g,'""')+'"',
   normalizeAdobeStockMetadata:(idea,meta)=>({stockTitle:meta.stockTitle,keywords:meta.keywords||['a'],adobeCategoryCode:8,releases:''}),
   seriesSceneAssetIdea:(idea,scene)=>idea});
 const metaIdea={...idea,metadata:{stockTitle:'Reading reward badges for classroom motivation',keywords:['reading','reward']}};
 const cloudCsv=metaApi.buildAdobeStockCsv([metaIdea]);
 const downloadRow=metaApi.buildAdobeStockCsvRow(metaIdea,metaIdea.metadata,base+'.jpg');
 const cloudFilename=cloudCsv.split('\r\n')[1].split(',')[0].replace(/^"|"$/g,'');
 const downloadFilename=downloadRow.split(',')[0].replace(/^"|"$/g,'');
 assert.equal(cloudFilename,'31aq_reading_reward_-edt.svg');
 assert.equal(cloudFilename,downloadFilename,'Cloud metadata filename equals Download metadata filename');
 assert.ok(!cloudFilename.includes('-cover')&&cloudFilename.replace('-edt.svg','').length===20);
 const cloudSave=support.slice(support.indexOf('async function saveAllFilesToCloud'),support.indexOf('function installSaveDownloadPanel'));
 assert.match(cloudSave,/const csv=buildAdobeStockCsv\(withMetadata\)/,'Cloud combined metadata uses same CSV builder as Download');
 const downloadZip=support.slice(support.indexOf('async function buildAllFilesZip'),support.indexOf('async function handleDownloadResultsZip'));
 assert.match(downloadZip,/buildAdobeStockCsvRow\(idea,idea\.metadata,exported\?\.filename/,'Download metadata uses same row builder');
 assert.doesNotMatch(support,/rasterFilename:i\.cloudAssetRefs\?\.cover\?\.fileName/,'manifest does not trust stale catalog filename after Drive rename');
 assert.match(support,/find\(x=>\/_data\\\.json\$\/i\.test\(String\(x\.fileName\|\|''\)\)\)/,'package dedupe survives stale catalog data filename');

 setEnv();
 const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000});
 const orig=global.fetch;
 const headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
 const resp=(body,status=200,hdrs={})=>({ok:status>=200&&status<300,status,headers:{get:n=>hdrs[n.toLowerCase()]||null},text:async()=>JSON.stringify(body),json:async()=>body});
 try{
  const folders={'2026-12-22|folder12345':'datefolder1','Card|datefolder1':'cardfolder1','Files|datefolder1':'filesfolder1','asset|filesfolder1':'assetfolder1'};
  const uploads=[];
  global.fetch=async(url,opts={})=>{
   const uri=String(url);
   if(uri.includes('/drive/v3/files?q=')){
    const q=decodeURIComponent(uri);
    const name=(q.match(/name = '([^']+)'/)||[])[1];
    const parent=(q.match(/'([^']+)' in parents/)||[])[1];
    const id=folders[name+'|'+parent];
    if(id)return resp({files:[{id,name,mimeType:'application/vnd.google-apps.folder',parents:[parent]}]});
    return resp({files:[]});
   }
   if(uri.includes('/upload/drive/v3/files?uploadType=resumable')&&opts.method==='POST'){
    uploads.push(JSON.parse(opts.body));
    return resp({},200,{location:'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=parity1'});
   }
   throw Error('Unexpected Drive call '+uri);
  };
  // Exact old-loader shape: long concept slug + -cover, no folderPath,
  // no cardBaseFilename. Gateway must still produce the Download name.
  const oldRes=await cloudUploadInit({httpMethod:'POST',headers,body:JSON.stringify({
   ideaId:'idea_7b6q',assetId:'as_old1',assetType:'generated',
   fileName:'modern-folk-hedgehog-corner-botanical-l-frame-cover.jpg',
   mimeType:'image/jpeg',size:1234,dateFolder:'2026-12-22'})});
  assert.equal(oldRes.statusCode,200,oldRes.body);
  assert.equal(JSON.parse(oldRes.body).fileName,'7b6q_modern_folk_hed.jpg');
  assert.deepEqual(JSON.parse(oldRes.body).folderPath,['Card']);
  assert.equal(uploads.at(-1).name,'7b6q_modern_folk_hed.jpg');
  assert.deepEqual(uploads.at(-1).parents,['cardfolder1'],'old loader master no longer flat in date folder');
  assert.ok(!uploads.at(-1).name.includes('-cover'));
  assert.equal(uploads.at(-1).name.replace(/\.jpg$/,'').length,20);

  // Boundary title: trailing underscore is part of the 20-char base.
  const boundaryRes=await cloudUploadInit({httpMethod:'POST',headers,body:JSON.stringify({
   ideaId:'idea_31aq',assetId:'as_old2',assetType:'generated',
   fileName:'reading-reward-badges-for-classroom-motivation-cover.jpg',
   mimeType:'image/jpeg',size:1234,dateFolder:'2026-12-22'})});
  assert.equal(JSON.parse(boundaryRes.body).fileName,'31aq_reading_reward_.jpg');

  // Explicit current-client base wins even if a stale slug is supplied.
  const explicitRes=await cloudUploadInit({httpMethod:'POST',headers,body:JSON.stringify({
   ideaId:'idea_zzzz',assetId:'as_new1',assetType:'generated',
   fileName:'stale-long-slug-cover.jpg',cardBaseFilename:'6x0n_editable_classr',
   mimeType:'image/jpeg',size:1234,dateFolder:'2026-12-22',folderPath:[]})});
  assert.equal(JSON.parse(explicitRes.body).fileName,'6x0n_editable_classr.jpg');
  assert.deepEqual(JSON.parse(explicitRes.body).folderPath,['Card']);

  // Legacy data.json name follows the same base; export defaults to Files.
  const dataRes=await cloudUploadInit({httpMethod:'POST',headers,body:JSON.stringify({
   ideaId:'idea_7b6q',assetId:'as_old3',assetType:'cardfile',
   fileName:'modern-folk-hedgehog-corner-botanical-l-frame_data.json',
   mimeType:'application/json',size:42,dateFolder:'2026-12-22'})});
  assert.equal(JSON.parse(dataRes.body).fileName,'7b6q_modern_folk_hed_data.json');
  assert.deepEqual(uploads.at(-1).parents,['cardfolder1']);
  const exportRes=await cloudUploadInit({httpMethod:'POST',headers,body:JSON.stringify({
   ideaId:'batch_parity',assetId:'exp_parity',assetType:'export',
   fileName:'metadata_2026-12-22_120000_10cards.csv',
   mimeType:'text/csv',size:10,dateFolder:'2026-12-22'})});
  assert.deepEqual(JSON.parse(exportRes.body).folderPath,['Files']);
  assert.deepEqual(uploads.at(-1).parents,['filesfolder1']);

  // Final-asset target is Files/asset/; a legacy Files/svg/ payload is
  // normalized there and the kode_nama20/-edt.svg filename is untouched.
  for(const requested of [['Files','asset'],['Files','svg']]){
   const assetRes=await cloudUploadInit({httpMethod:'POST',headers,body:JSON.stringify({
    ideaId:'batch_parity',assetId:'exp_asset_'+requested[1],assetType:'export',
    fileName:'31aq_reading_reward_-edt.svg',mimeType:'application/json',size:10,
    dateFolder:'2026-12-22',folderPath:requested})});
   assert.equal(assetRes.statusCode,200,assetRes.body);
   assert.deepEqual(JSON.parse(assetRes.body).folderPath,['Files','asset']);
   assert.equal(JSON.parse(assetRes.body).fileName,'31aq_reading_reward_-edt.svg','filename parity unchanged in Files/asset/');
   assert.deepEqual(uploads.at(-1).parents,['assetfolder1']);
  }
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('folder race: canonical oldest, re-check after create, duplicate consolidation',async()=>{
 const F='application/vnd.google-apps.folder';
 // Deterministic canonical: oldest createdTime, tie by smallest id.
 assert.equal(h.canonicalFolder([
  {id:'folder_bbb1',createdTime:'2026-12-21T04:00:00Z'},
  {id:'folder_aaa1',createdTime:'2026-12-21T04:00:00Z'},
  {id:'folder_ccc1',createdTime:'2026-12-21T05:00:00Z'}]).id,'folder_aaa1');
 assert.equal(h.isOwnedDriveFile({name:'x.png',mimeType:'image/png',description:'RIVIS Cloud Asset · Idea i1 · generated'}),true);
 assert.equal(h.isOwnedDriveFile({name:'RIVIS_CATALOG.json',mimeType:'application/json',description:'RIVIS Cloud Asset · Idea i1 · x'}),false,'catalog never touched');
 assert.equal(h.isOwnedDriveFile({name:'random.txt',mimeType:'text/plain',description:''}),false);

 function mockDrive(initial){
  const files=new Map(initial.map(f=>[f.id,{trashed:false,parents:[],...f}]));
  let seq=0;const calls={create:0,patch:[]};
  const resp=(body,status=200)=>({ok:status<300,status,headers:{get:()=>null},json:async()=>body});
  const fetchImpl=async(url,opts={})=>{
   const uri=String(url);
   if(uri.includes('/drive/v3/files?q=')){
    const q=decodeURIComponent(uri);
    const name=(q.match(/name = '([^']+)'/)||[])[1];
    const parent=(q.match(/'([^']+)' in parents/)||[])[1];
    const found=[...files.values()].filter(f=>!f.trashed&&(!name||f.name===name)&&(!parent||f.parents.includes(parent))&&(!q.includes('mimeType =')||f.mimeType===F));
    return resp({files:found});
   }
   if(opts.method==='POST'&&uri.includes('/drive/v3/files?fields=')){
    calls.create++;const body=JSON.parse(opts.body);seq++;
    const f={id:'created_'+seq+'_folder',name:body.name,mimeType:F,parents:body.parents,description:body.description,createdTime:'2026-12-21T06:00:0'+seq+'Z',trashed:false};
    files.set(f.id,f);return resp(f);
   }
   const id=decodeURIComponent((uri.match(/\/drive\/v3\/files\/([^?]+)/)||[])[1]||'');
   const file=files.get(id);
   if(opts.method==='PATCH'){
    calls.patch.push({id,uri,body:JSON.parse(opts.body||'{}')});
    if(!file)return resp({},404);
    const add=(uri.match(/addParents=([^&]+)/)||[])[1],rem=(uri.match(/removeParents=([^&]+)/)||[])[1];
    if(add&&!file.parents.includes(decodeURIComponent(add)))file.parents.push(decodeURIComponent(add));
    if(rem)file.parents=file.parents.filter(p=>p!==decodeURIComponent(rem));
    if(JSON.parse(opts.body||'{}').trashed)file.trashed=true;
    return resp(file);
   }
   return file?resp(file):resp({},404);
  };
  return {files,calls,fetchImpl};
 }

 // Parallel batch race in one isolate: serialized, exactly one create.
 {
  const d=mockDrive([]);
  const [a,b]=await Promise.all([
   h.resolveDriveFolder('tok_race','Card','datefolder1','desc',{fetchImpl:d.fetchImpl}),
   h.resolveDriveFolder('tok_race','Card','datefolder1','desc',{fetchImpl:d.fetchImpl})]);
  assert.equal(a,b,'parallel resolves converge');
  assert.equal(d.calls.create,1,'serialized find-or-create creates once');
 }

 // Re-check after create: an older folder appeared meanwhile -> converge to
 // it and trash our empty created duplicate.
 {
  const older={id:'card_older1',name:'Card',mimeType:F,parents:['datefolder1'],createdTime:'2026-12-21T01:00:00Z'};
  let lists=0;
  const d=mockDrive([]);
  const fetchImpl=async(url,opts)=>{
   if(String(url).includes('/drive/v3/files?q=')&&++lists===2)d.files.set(older.id,{...older,trashed:false});
   return d.fetchImpl(url,opts);
  };
  const id=await h.resolveDriveFolder('tok_recheck','Card','datefolder1','desc',{fetchImpl});
  assert.equal(id,'card_older1','converges on oldest after create');
  const created=[...d.files.values()].find(f=>f.id.startsWith('created_'));
  assert.equal(created.trashed,true,'empty created duplicate trashed');
 }

 // Existing duplicate Card folders: owned master/package move to canonical,
 // duplicate trashed only once empty; unowned/catalog files block trashing.
 {
  const d=mockDrive([
   {id:'card_newer1',name:'Card',mimeType:F,parents:['datefolder1'],createdTime:'2026-12-21T05:00:00Z'},
   {id:'card_older1',name:'Card',mimeType:F,parents:['datefolder1'],createdTime:'2026-12-21T04:00:00Z'},
   {id:'masterfile1',name:'1xdw_botanical_garde.png',mimeType:'image/png',parents:['card_newer1'],description:'RIVIS Cloud Asset · Idea idea1 · generated'},
   {id:'promptfile1',name:'1xdw_botanical_garde_prompt.txt',mimeType:'text/plain',parents:['card_newer1'],description:'RIVIS Card Package · Idea idea1 · cardfile'}]);
  const id=await h.resolveDriveFolder('tok_dup','Card','datefolder1','desc',{fetchImpl:d.fetchImpl});
  assert.equal(id,'card_older1');
  assert.deepEqual(d.files.get('masterfile1').parents,['card_older1'],'master moved, not deleted');
  assert.equal(d.files.get('masterfile1').trashed,false);
  assert.deepEqual(d.files.get('promptfile1').parents,['card_older1']);
  assert.equal(d.files.get('card_newer1').trashed,true,'empty duplicate trashed');
  assert.equal(d.files.get('card_older1').trashed,false,'canonical kept');
 }
 {
  const d=mockDrive([
   {id:'card_older1',name:'Card',mimeType:F,parents:['datefolder1'],createdTime:'2026-12-21T04:00:00Z'},
   {id:'card_newer1',name:'Card',mimeType:F,parents:['datefolder1'],createdTime:'2026-12-21T05:00:00Z'},
   {id:'catalogfile',name:'RIVIS_CATALOG.json',mimeType:'application/json',parents:['card_newer1'],description:'RIVIS Cloud Asset · Idea idea1 · x'},
   {id:'userfile001',name:'notes.txt',mimeType:'text/plain',parents:['card_newer1'],description:''}]);
  await h.resolveDriveFolder('tok_keep','Card','datefolder1','desc',{fetchImpl:d.fetchImpl});
  assert.deepEqual(d.files.get('catalogfile').parents,['card_newer1'],'catalog untouched');
  assert.deepEqual(d.files.get('userfile001').parents,['card_newer1'],'unowned file untouched');
  assert.equal(d.files.get('card_newer1').trashed,false,'non-empty duplicate never trashed');
 }

 // Duplicate date folders consolidate recursively through Card/.
 {
  const d=mockDrive([
   {id:'date_older1',name:'2026-12-21',mimeType:F,parents:['folder12345'],createdTime:'2026-12-21T04:00:00Z'},
   {id:'date_newer1',name:'2026-12-21',mimeType:F,parents:['folder12345'],createdTime:'2026-12-21T05:00:00Z'},
   {id:'card_canon1',name:'Card',mimeType:F,parents:['date_older1'],createdTime:'2026-12-21T04:01:00Z'},
   {id:'card_dup001',name:'Card',mimeType:F,parents:['date_newer1'],createdTime:'2026-12-21T05:01:00Z'},
   {id:'files_dup01',name:'Files',mimeType:F,parents:['date_newer1'],createdTime:'2026-12-21T05:02:00Z'},
   {id:'masterfile1',name:'a.png',mimeType:'image/png',parents:['card_dup001'],description:'RIVIS Cloud Asset · Idea idea1 · generated'},
   {id:'metadata001',name:'metadata_2026-12-21_112530_4cards.csv',mimeType:'text/csv',parents:['files_dup01'],description:'RIVIS All Files export · 2026-12-21 · metadata.csv + manifest'}]);
  const id=await h.resolveDriveFolder('tok_date','2026-12-21','folder12345','desc',{fetchImpl:d.fetchImpl});
  assert.equal(id,'date_older1');
  assert.deepEqual(d.files.get('masterfile1').parents,['card_canon1'],'master into canonical Card');
  assert.equal(d.files.get('card_dup001').trashed,true);
  // Files/ had no canonical counterpart: whole folder moves under canonical date.
  assert.deepEqual(d.files.get('files_dup01').parents,['date_older1']);
  assert.deepEqual(d.files.get('metadata001').parents,['files_dup01'],'metadata kept inside moved Files');
  assert.equal(d.files.get('date_newer1').trashed,true,'empty duplicate date trashed');
 }
});

test('two files per card: legacy redundant package migrates to Trash on save, master/data/shared retained',async()=>{
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const orig=global.fetch,mock=driveJsonMock();global.fetch=mock.fetch;
 const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000,user:{drive_folder_id:'folder12345'}});
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const post=async body=>{const r=await handler({httpMethod:'POST',headers,body:JSON.stringify(body)});assert.equal(r.statusCode,200,r.body);return JSON.parse(r.body);};
  const owned=(id,name,mimeType='text/plain')=>mock.files.set(id,{id,name,mimeType,parents:['folder12345'],description:'RIVIS Card Package · Idea idea_two1 · cardfile'});
  owned('master_two1','abcd_asset.png','image/png');
  owned('data_two001','abcd_asset_data.json','application/json');
  owned('prompt_two1','abcd_asset_prompt.txt');
  owned('blue_two001','abcd_asset_blueprint.json','application/json');
  owned('dupdata_two','abcd_asset_data.json','application/json');
  owned('shared_two1','abcd_asset_metadata.csv','text/csv');
  // Another catalog card references the shared file: it must be retained.
  await post({action:'save',idea:{ideaId:'idea_other1',conceptName:'Other'},assets:[{assetId:'a_other',ideaId:'idea_other1',driveFileId:'shared_two1',assetType:'cardfile',fileName:'abcd_asset_metadata.csv'}]});
  const assets=[
   {assetId:'a_master',ideaId:'idea_two1',driveFileId:'master_two1',assetType:'generated',fileName:'abcd_asset.png'},
   {assetId:'a_data',ideaId:'idea_two1',driveFileId:'data_two001',assetType:'cardfile',fileName:'abcd_asset_data.json'},
   {assetId:'a_prompt',ideaId:'idea_two1',driveFileId:'prompt_two1',assetType:'cardfile',fileName:'abcd_asset_prompt.txt'},
   {assetId:'a_blue',ideaId:'idea_two1',driveFileId:'blue_two001',assetType:'cardfile',fileName:'abcd_asset_blueprint.json'},
   {assetId:'a_dup',ideaId:'idea_two1',driveFileId:'dupdata_two',assetType:'cardfile',fileName:'abcd_asset_data.json'},
   {assetId:'a_shared',ideaId:'idea_two1',driveFileId:'shared_two1',assetType:'cardfile',fileName:'abcd_asset_metadata.csv'}];
  const saved=await post({action:'save',idea:{ideaId:'idea_two1',conceptName:'Two Files',cloudAssetRefs:{cover:assets[0],package:[assets[1]],packageLegacy:assets.slice(2)}},assets,
   migrateRedundantRefs:assets.slice(2).map(a=>({driveFileId:a.driveFileId,fileName:a.fileName}))});
  assert.deepEqual(saved.migration.trashedIds.sort(),['blue_two001','dupdata_two','prompt_two1']);
  assert.deepEqual(saved.migration.retainedIds,['shared_two1'],'shared with another card retained');
  assert.equal(mock.files.get('master_two1').trashed,undefined,'master never trashed');
  assert.equal(mock.files.get('data_two001').trashed,undefined,'current data.json never trashed');
  assert.equal(mock.files.get('prompt_two1').trashed,true);
  const loaded=JSON.parse((await handler({httpMethod:'GET',headers,queryStringParameters:{action:'load',ideaId:'idea_two1'}})).body);
  assert.deepEqual(loaded.assets.map(a=>a.driveFileId).sort(),['data_two001','master_two1','shared_two1'],'catalog refs keep master+data (+retained shared)');
  // Without a data.json ref in the save, nothing migrates.
  owned('prompt_two2','abcd_asset_prompt.txt');
  const noData=await post({action:'save',idea:{ideaId:'idea_two1',conceptName:'Two Files'},assets:[assets[0]],
   migrateRedundantRefs:[{driveFileId:'prompt_two2',fileName:'abcd_asset_prompt.txt'}]});
  assert.deepEqual(noData.migration.retainedIds,['prompt_two2']);
  assert.equal(mock.files.get('prompt_two2').trashed,undefined);
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('dedupe resurrect-after-trash: trashed master still referenced is untrashed+moved to Card, complete rejects trashed, manifest only saved cards',async()=>{
 setEnv();
 const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000,email:'member@gmail.com',user:{email:'member@gmail.com',role:'user',drive_folder_id:'folder12345'}});
 const orig=global.fetch;
 const headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
 const resp=(body,status=200,hdrs={})=>({ok:status>=200&&status<300,status,headers:{get:n=>hdrs[n.toLowerCase()]||null},text:async()=>JSON.stringify(body),json:async()=>body});
 const hash='b'.repeat(64);
 try{
  // Master was GC-trashed but the catalog/local cache still reference it.
  // Save must verify through the gateway and restore it into Card/,
  // never skip the upload on a local-cache dedupe hit.
  let patchUrl='',patchBody=null;
  global.fetch=async(url,opts={})=>{
   const uri=String(url);
   if(uri.includes('/drive/v3/files?q=')){
    const q=decodeURIComponent(uri);
    if(q.includes("name = '2026-12-21'"))return resp({files:[{id:'datefolder1',name:'2026-12-21',mimeType:'application/vnd.google-apps.folder',parents:['folder12345']}]});
    if(q.includes("name = 'Card'"))return resp({files:[{id:'cardfolder1',name:'Card',mimeType:'application/vnd.google-apps.folder',parents:['datefolder1']}]});
    return resp({files:[]});
   }
   if(uri.includes('/drive/v3/files/trashedmaster1')&&opts.method==='PATCH'){
    patchUrl=uri;patchBody=JSON.parse(opts.body);
    return resp({id:'trashedmaster1',name:patchBody.name,mimeType:'image/jpeg',size:'1234',parents:['cardfolder1'],trashed:false});
   }
   if(uri.includes('/drive/v3/files/trashedmaster1'))
    return resp({id:'trashedmaster1',name:'aoa8_gen_z_skateboar.jpg',mimeType:'image/jpeg',size:'1234',parents:['oldcardfolder1'],trashed:true,description:'RIVIS Cloud Asset · Idea idea_trash1 · generated · sha256:'+hash});
   if(uri.includes('/drive/v3/files/oldcardfolder1'))
    return resp({id:'oldcardfolder1',name:'Card',mimeType:'application/vnd.google-apps.folder',parents:['datefolder1']});
   if(uri.includes('/drive/v3/files/datefolder1'))
    return resp({id:'datefolder1',name:'2026-12-21',mimeType:'application/vnd.google-apps.folder',parents:['folder12345']});
   throw Error('Unexpected Drive call '+uri);
  };
  const initRes=await cloudUploadInit({httpMethod:'POST',headers,body:JSON.stringify({ideaId:'idea_trash1',assetId:'as_trash1',assetType:'generated',fileName:'aoa8_gen_z_skateboar.jpg',mimeType:'image/jpeg',size:1234,dateFolder:'2026-12-21',folderPath:['Card'],contentHash:hash,existingDriveFileId:'trashedmaster1'})});
  assert.equal(initRes.statusCode,200,initRes.body);
  const init=JSON.parse(initRes.body);
  assert.equal(init.recovered,true,'trashed master recovered, not re-uploaded or skipped');
  assert.equal(init.existingFileId,'trashedmaster1');
  assert.equal(patchBody.trashed,false,'gateway untrashes the verified master');
  assert.equal(patchBody.name,'aoa8_gen_z_skateboar.jpg');
  assert.ok(decodeURIComponent(patchUrl).includes('addParents=cardfolder1'),'moved into current YYYY-MM-DD/Card');
  assert.ok(decodeURIComponent(patchUrl).includes('removeParents=oldcardfolder1'));

  // A trashed file whose hash does not verify must NOT be untrashed;
  // init falls through to a fresh upload session instead.
  patchBody=null;
  global.fetch=async(url,opts={})=>{
   const uri=String(url);
   if(uri.includes('/drive/v3/files?q=')){
    const q=decodeURIComponent(uri);
    if(q.includes("name = '2026-12-21'"))return resp({files:[{id:'datefolder1',name:'2026-12-21',mimeType:'application/vnd.google-apps.folder',parents:['folder12345']}]});
    if(q.includes("name = 'Card'"))return resp({files:[{id:'cardfolder1',name:'Card',mimeType:'application/vnd.google-apps.folder',parents:['datefolder1']}]});
    return resp({files:[]});
   }
   if(uri.includes('/drive/v3/files/trashedmaster1')&&opts.method==='PATCH'){patchBody=JSON.parse(opts.body);return resp({});}
   if(uri.includes('/drive/v3/files/trashedmaster1'))
    return resp({id:'trashedmaster1',name:'aoa8_gen_z_skateboar.jpg',mimeType:'image/jpeg',size:'1234',parents:['folder12345'],trashed:true,description:'RIVIS Cloud Asset · Idea idea_trash1 · generated · sha256:'+'c'.repeat(64)});
   if(uri.includes('/upload/drive/v3/files?uploadType=resumable'))
    return resp({},200,{location:'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=fresh1'});
   throw Error('Unexpected Drive call '+uri);
  };
  const mismatchRes=await cloudUploadInit({httpMethod:'POST',headers,body:JSON.stringify({ideaId:'idea_trash1',assetId:'as_trash1',assetType:'generated',fileName:'aoa8_gen_z_skateboar.jpg',mimeType:'image/jpeg',size:1234,dateFolder:'2026-12-21',folderPath:['Card'],contentHash:hash,existingDriveFileId:'trashedmaster1'})});
  assert.equal(mismatchRes.statusCode,200,mismatchRes.body);
  assert.ok(JSON.parse(mismatchRes.body).uploadUrl,'hash mismatch falls through to fresh upload');
  assert.equal(patchBody,null,'unverified trashed file is never untrashed');

  // Upload-complete is the last line of defense: a trashed asset is rejected.
  global.fetch=async(url)=>{
   const uri=String(url);
   if(uri.includes('/drive/v3/files/trashedmaster1'))
    return resp({id:'trashedmaster1',name:'aoa8_gen_z_skateboar.jpg',mimeType:'image/jpeg',size:'1234',parents:['folder12345'],trashed:true});
   throw Error('Unexpected Drive call '+uri);
  };
  const completeRes=await cloudUploadComplete({httpMethod:'POST',headers,body:JSON.stringify({ideaId:'idea_trash1',assetId:'as_trash1',driveFileId:'trashedmaster1',assetType:'generated',mimeType:'image/jpeg',fileName:'aoa8_gen_z_skateboar.jpg',size:1234,dateFolder:'2026-12-21',folderPath:['Card']})});
  assert.equal(completeRes.statusCode,409,completeRes.body);
  assert.match(completeRes.body,/Trash/);

  // Client: no local-cache dedupe early return for image/package files,
  // and metadata/manifest only include cards saved in this batch.
  const support=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
  assert.doesNotMatch(support,/existingRef\?\.fingerprint===fingerprint&&existingRef\?\.fileName===exactName/,'image save always verifies via gateway');
  assert.doesNotMatch(support,/existingRef\?\.fingerprint===fingerprint&&existingRef\?\.fileName===file\.fileName/,'package save always verifies via gateway');
  assert.match(support,/savedIds\.push\(String\(idea\.ideaId\)\)/,'saveAllToCloud tracks succeeded card ids');
  assert.match(support,/return\{saved,total,failures,savedIds\}/);
  const fn=support.slice(support.indexOf('async function saveAllFilesToCloud'),support.indexOf('/* RIVIS save/download UX:'));
  // Total block: combined CSV/manifest only when every Library card is
  // CSV READY and saved; a partial batch never produces a partial CSV.
  assert.match(fn,/const preflight=rivisCombinedCsvPlan\(libraryIdeas,assess\)/);
  assert.match(fn,/const postSave=rivisCombinedCsvPlan\(libraryIdeas,assess,cards\)/);
  assert.match(fn,/metadata\.csv gabungan dan manifest TIDAK dibuat/,'no partial combined CSV');
 }finally{global.fetch=orig;process.env={...oldEnv};}
});

test('metadata gate: 30-40 singular composition, first-10 singular, Graphic Resources, synonyms',()=>{
 const support=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const ai=fs.readFileSync(path.join(root,'hybrid/rivis.ai.js'),'utf8');
 const metaGen=fs.readFileSync(path.join(root,'hybrid/rivis.meta-gen.html'),'utf8');
 const start=support.indexOf('function getCardUniqueCode');
 const end=support.indexOf('function checkForDuplicateConcept',start);
 const api=vm.runInNewContext(support.slice(start,end)+'\n({metadataKeywordPlan,normalizeAdobeStockMetadata,metadataSimilarityWarnings,getMetadataAssetFilename,buildAdobeStockCsv,buildAdobeStockCsvRow})',{
  state:{selectedCategory:null,selectedSubcategory:''},scanIpRisk:()=>[],isRasterIdea:idea=>idea?.outputMode==='photo',rasterSnapshot:()=>({format:'jpg'}),isOfflineDemo:()=>false,seriesSceneAssetIdea:(idea,scene)=>idea
 });
 const singles=['teacher','classroom','reading','reward','badge','badges','book','books','school','student','students','education','learning','motivation','blank','editable','printable','folk','botanical','hedgehog','nursery','autumn','organisation','mothering','sunday','gift','tags','candle','labels','sensory','break','choice','board','frame','corner','wreath','pattern','clipart','vector','sage','terracotta','cream','forest','aqua'];
 const phrases=['blank gift tags','mothering sunday','classroom reward badges','sensory break cards','teacher classroom decor','reading reward chart','blank candle labels','folk botanical frame','nursery wall art','editable classroom labels','printable reward badges','school reading log','handmade candle packaging','special education resources','uk mothers day','design element','graphic design','modern illustration','isolated composition','creative concept','folk hedgehog','botanical frame','gift tag','reading badge','sensory break','candle label'];
 const candidates=[...singles,...phrases,...singles];
 const cases=[
  [{productionType:'collection',suggestedAssetType:'Clipart Set',conceptName:'Folk hedgehog elements',mainSubject:'hedgehog botanical elements'},27,3,'collection'],
  [{productionType:'single',suggestedAssetType:'Template',conceptName:'Teacher reading reward badges',mainSubject:'blank reading reward badges',targetBuyer:'teachers',designNeed:'classroom reward badges',commercialUseCase:'classroom decor'},27,3,'template'],
  [{productionType:'single',suggestedAssetType:'Gift Tag Set',conceptName:'Mothering Sunday gift tags',mainSubject:'blank gift tags with teapot',targetBuyer:'uk card designers',designNeed:'blank gift tags',commercialUseCase:'mothering sunday'},27,3,'seasonal'],
  [{productionType:'single',suggestedAssetType:'Vector Illustration',conceptName:'Folk hedgehog frame',mainSubject:'hedgehog botanical corner frame'},27,3,'single']
 ];
 for(const [idea,single,phrase,kind] of cases){
  const plan=api.metadataKeywordPlan(idea,{});
  assert.deepEqual({single:plan.single,phrase:plan.phrase,kind:plan.kind},{single,phrase,kind});
  const meta=api.normalizeAdobeStockMetadata(idea,{stockTitle:idea.conceptName,keywords:candidates,adobeCategory:'Animals'});
  // P0: this mixed candidate pool is rejected where irrelevant instead of
  // padded to 30; validator fails honestly and metadata cannot become Ready.
  // The research-query case below supplies a truthful pool and reaches 30.
  assert.ok(meta.keywords.length<=40,kind+' never exceeds 40 after dedupe/filter');
  if(meta.keywords.length<30)assert.ok(meta.seoReport.validator.failCount>0,kind+' under-30 metadata is not Ready');
  assert.ok(meta.keywords.filter(k=>!k.includes(' ')).length>=meta.keywords.length-4,kind+' one-word count');
  assert.ok(meta.keywords.filter(k=>k.includes(' ')).length<=4&&(meta.keywords.length<30||meta.keywords.filter(k=>k.includes(' ')).length>=2),kind+' phrase count or honest under-30 CHECK');if(meta.keywords.filter(k=>!k.includes(' ')).length>=10)assert.ok(meta.keywords.slice(0,10).every(k=>!k.includes(' ')),kind+' first 10 one-word');assert.ok(!meta.keywords.some(k=>k.trim().split(/\s+/).length>2),kind+' no 3+ word phrase');
  assert.ok(single>phrase,'one-word tags are majority');
  assert.equal(meta.adobeCategoryCode,kind==='single'?1:8,kind+' category follows functional graphic product or visible subject');
  assert.ok(!meta.keywords.some(k=>['design element','graphic design','modern illustration','isolated composition','creative concept'].includes(k)),'generic phrases suppressed');
 }
 const teacher=api.normalizeAdobeStockMetadata(cases[1][0],{stockTitle:'Teacher reading reward badges for classroom',keywords:candidates,adobeCategory:'People'});
 const first10=teacher.keywords.slice(0,10).join(' ');
 assert.match(first10,/teacher/);assert.match(first10,/classroom|reward/);assert.match(first10,/badge|badges|printable|editable/);
 assert.ok(!teacher.keywords.includes('preschool')&&!teacher.keywords.includes('kindergarten'),'nursery synonyms need visible nursery context');
 assert.ok(!teacher.keywords.includes('fall')&&!teacher.keywords.includes('organization'),'seasonal/spelling synonyms need visible counterpart');
 const mothering=api.normalizeAdobeStockMetadata(cases[2][0],{stockTitle:'Mothering Sunday blank gift tags',keywords:candidates,adobeCategory:'Plants and Flowers'});
 assert.ok(mothering.keywords.includes('mothering sunday'),'Mothering Sunday two-word synonym');assert.ok(!mothering.keywords.includes("uk mother's day"),'3-word synonym rejected');
 const photo=api.normalizeAdobeStockMetadata({outputMode:'photo',suggestedAssetType:'Commercial Photography',conceptName:'Cat portrait',mainSubject:'grey cat portrait'},{stockTitle:'Grey cat portrait',keywords:['cat','portrait','grey'],adobeCategory:'Animals'});
 assert.equal(photo.adobeCategoryCode,1,'pure raster subject category preserved');
 const warnings=api.metadataSimilarityWarnings([
  {ideaId:'a',metadata:{stockTitle:'Teacher reading reward badges',keywords:teacher.keywords}},
  {ideaId:'b',metadata:{stockTitle:'Teacher reading reward badges',keywords:teacher.keywords}}
 ]);
 assert.equal(warnings.length,1,'similar metadata flagged without blocking export');
 assert.match(ai,/Target Buyer/);assert.match(ai,/Design Need \/ Buyer Job/);assert.match(ai,/44 truthful candidates/);assert.match(ai,/Hard-ban etsy/);assert.match(ai,/validator 0 FAIL/);assert.match(ai,/attempt<2/);
 assert.match(metaGen,/initial target of 30/);assert.match(metaGen,/Only 2-4 keywords may be two-word phrases/);assert.match(metaGen,/Hard-ban etsy/);
 assert.match(support,/metadataSimilarityWarnings:metadataSimilarityWarnings\(withMetadata\)/);
 assert.match(support,/assetFolder:dateFolder\+'\/Files\/asset'/,'Card/Files/asset structure unchanged');
});

test('metadata gate: research query split, validator 0 FAIL ready, similarity gate, performance structure',()=>{
 const support=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const ai=fs.readFileSync(path.join(root,'hybrid/rivis.ai.js'),'utf8');
 const start=support.indexOf('function getCardUniqueCode');
 const end=support.indexOf('function checkForDuplicateConcept',start);
 const api=vm.runInNewContext(support.slice(start,end)+'\n({normalizeAdobeStockMetadata,metadataSimilarityGate,metadataResearch,getMetadataAssetFilename})',{
  state:{selectedCategory:null,selectedSubcategory:''},scanIpRisk:()=>[],isRasterIdea:()=>false,rasterSnapshot:()=>({format:'jpg'}),isOfflineDemo:()=>false,seriesSceneAssetIdea:(idea,scene)=>idea
 });
 const idea={ideaId:'idea_jmog',productionType:'single',suggestedAssetType:'Appointment Card Template',conceptName:'Dog grooming rebooking card',mainSubject:'happy dog with scissors comb shampoo towel paw',finalGenerationPrompt:'dog grooming appointment card scissors comb shampoo towel paw blank lines bath brush clipper dryer collar leash bone bubbles water care service visit next date time name phone booking reminder schedule customer business happy clean',targetBuyer:'independent dog groomers',designNeed:'rebooking appointment card',commercialUseCase:'pet salon rebooking',visualDifferentiation:'blank rebooking lines with grooming tools',seoResearch:{primarySearchQuery:'dog grooming appointment card',buyer:'independent dog groomers',job:'rebooking appointment card',format:'appointment card template',mustIncludeKeywords:['pet salon appointment','blank appointment card'],avoidKeywords:['christmas dog','beautiful'],market:'US/UK',seasonDeadline:''},performance:{views:200,downloads:10,accepted:true,rejected:false,uploadDate:'2026-12-23'}};
 const singles=['dog','grooming','appointment','card','pet','salon','groomer','scissors','comb','shampoo','towel','paw','blank','editable','printable','rebooking','booking','reminder','schedule','customer','business','happy','clean','bath','brush','clipper','dryer','collar','leash','bone','bubble','bubbles','water','care','service','visit','next','date','time','name','phone','christmas','beautiful','animal','nature'];
 const phrases=['dog grooming appointment card','pet salon appointment','blank appointment card','dog groomer business','grooming rebooking card','pet care reminder','dog salon booking','appointment reminder card','blank booking card','grooming appointment reminder','pet appointment card','dog bath service','salon customer card','next appointment card','printable appointment card','editable booking template','dog grooming','appointment card','pet salon','blank card','christmas dog','design element'];
 const meta=api.normalizeAdobeStockMetadata(idea,{stockTitle:'Beautiful dog picture',keywords:[...singles,...phrases],adobeCategory:'Animals'});
 assert.ok(!meta.keywords.includes('dog grooming appointment card'),'long primary query stays in research field');assert.ok(['dog','grooming','appointment','card'].every(w=>meta.keywords.slice(0,10).includes(w)),'primary query component words in first 10');
 assert.ok(!meta.keywords.includes('pet salon appointment')&&!meta.keywords.includes('blank appointment card'),'long must-include phrases split');
 assert.ok(!meta.keywords.includes('christmas dog')&&!meta.keywords.includes('christmas')&&!meta.keywords.includes('beautiful')&&!meta.keywords.includes('animal'),'avoid/broad/irrelevant seasonal rejected');
 assert.ok(meta.keywords.length>=30&&meta.keywords.length<=40);assert.ok(meta.keywords.filter(k=>k.includes(' ')).length>=2&&meta.keywords.filter(k=>k.includes(' ')).length<=4);assert.ok(!meta.keywords.some(k=>k.trim().split(/\s+/).length>2));assert.ok(meta.keywords.slice(0,10).every(k=>!k.includes(' ')));
 assert.equal(meta.adobeCategoryCode,8,'graphic product category priority');
 assert.match(meta.stockTitle,/Dog Grooming Appointment Card/,'title leads with primary query');
 assert.ok(meta.seoScore>=90,'SEO score target 9/10, got '+meta.seoScore+' '+JSON.stringify(meta.seoReport));
 assert.equal(meta.seoReport.validator.failCount,0,JSON.stringify(meta.seoReport.validator));assert.equal(meta.seoStatus,'ready');assert.ok(meta.stockTitle.length<70);
 assert.equal(meta.performance.conversionRate,0.05);assert.equal(meta.performance.primarySearchQuery,'dog grooming appointment card');assert.equal(meta.performance.firstKeywords.length,10);
 assert.match(api.getMetadataAssetFilename({...idea,metadata:meta}),/-edt\.svg$/,'metadata filename unchanged');
 const banned=api.normalizeAdobeStockMetadata(idea,{stockTitle:'Dog grooming appointment card template for independent groomer business',keywords:['etsy','commercial use','seller resource','print on demand','dogs','badges',...singles,...phrases],adobeCategory:'Animals'});
 assert.ok(!banned.keywords.some(k=>/etsy|commercial use|seller resource|print on demand/.test(k)),'hard-banned terms removed');assert.ok(!banned.keywords.includes('dogs')&&!banned.keywords.includes('badges'),'plural keywords singularized');
 const invalid=api.normalizeAdobeStockMetadata({...idea,conceptName:'Dog',mainSubject:'dog',finalGenerationPrompt:'dog',seoResearch:{...idea.seoResearch,primarySearchQuery:'',mustIncludeKeywords:[]}},{stockTitle:'x'.repeat(90),keywords:['dog'],adobeCategory:'Animals'});
 assert.ok(invalid.stockTitle.length<70,'title hard gate truncates under 70');assert.ok(invalid.seoReport.validator.failCount>0);assert.notEqual(invalid.seoStatus,'ready','ready requires validator 0 FAIL');
 const gate=api.metadataSimilarityGate([{...idea,metadata:meta},{...idea,ideaId:'idea_copy',metadata:meta}]);
 assert.equal(gate.status,'review');assert.ok(gate.warnings[0].primaryQuerySimilarity===1);assert.match(gate.fix,/not permanently blocked/);
 assert.match(ai,/Primary Search Query/);assert.match(ai,/Must Include Keywords/);assert.match(ai,/Avoid Keywords/);assert.match(ai,/seoResearch/);
 assert.match(support,/metadataSimilarityGate:metadataSimilarityGate\(withMetadata\)/);
 assert.doesNotMatch(JSON.stringify(meta),/recraftPlan|commercialRights/,'forbidden fields not introduced');
});

test('asset edit marker: unedited SVG has no -edt, metadata keeps -edt.svg, consolidation/GC/dedupe recognize both',async()=>{
 const support=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const start=support.indexOf('function getCardUniqueCode');
 const end=support.indexOf('function checkForDuplicateConcept',start);
 const api=vm.runInNewContext(support.slice(start,end)+'\n({getAssetFilename,assetEditMarker,getMetadataAssetFilename,buildAdobeStockCsvRow})',{
  state:{selectedCategory:null,selectedSubcategory:''},scanIpRisk:()=>[],isRasterIdea:idea=>idea?.outputMode==='photo',rasterSnapshot:()=>({format:'jpg'}),isOfflineDemo:()=>false,seriesSceneAssetIdea:(idea,scene)=>idea
 });
 const idea={ideaId:'idea_7b6q',conceptName:'Modern folk hedgehog frame',metadata:{stockTitle:'Modern folk hedgehog frame',keywords:['hedgehog'],adobeCategory:'Graphic Resources'}};
 assert.equal(api.getAssetFilename(idea),'7b6q_modern_folk_hed.svg','Kat-uploaded unedited SVG has no -edt');
 assert.equal(api.getMetadataAssetFilename(idea),'7b6q_modern_folk_hed-edt.svg','metadata filename keeps -edt.svg');
 assert.deepEqual({...api.assetEditMarker(idea)},{assetFilename:'7b6q_modern_folk_hed.svg',metadataFilename:'7b6q_modern_folk_hed-edt.svg',assetEditStatus:'unedited'});
 assert.deepEqual({...api.assetEditMarker({...idea,assetEditStatus:'edited'})},{assetFilename:'7b6q_modern_folk_hed-edt.svg',metadataFilename:'7b6q_modern_folk_hed-edt.svg',assetEditStatus:'edited'});
 assert.match(api.buildAdobeStockCsvRow(idea),/7b6q_modern_folk_hed-edt\.svg/,'CSV unchanged');
 // Manifest/data carry the marker; legacy filename/exportedFilename stay metadata names.
 assert.match(support,/filename:marker\.metadataFilename,svgFilename:marker\.assetFilename,\.\.\.marker,primarySearchQuery:/);
 assert.match(support,/exportedFilename:editMarker\.metadataFilename,\.\.\.editMarker,packageVersion:2/);
 // Download helper contents/naming are untouched by the marker fields.
 const helper=support.slice(support.indexOf('async function helperCreateCardZipContent'),support.indexOf('function qualityDownloadNotice'));
 assert.doesNotMatch(helper,/assetEditStatus|assetFilename/,'download ZIP contents unchanged');

 // Owned-file recognition: exact kode_nama20 SVG in both marker states.
 assert.equal(h.isFinalAssetSvgName('7b6q_modern_folk_hed.svg'),true);
 assert.equal(h.isFinalAssetSvgName('7b6q_modern_folk_hed-edt.svg'),true);
 assert.equal(h.isFinalAssetSvgName('random.svg'),false,'arbitrary SVG not claimed by name');
 assert.equal(h.isOwnedDriveFile({name:'7b6q_modern_folk_hed.svg',mimeType:'image/svg+xml',description:''}),true,'unedited final recognized');
 assert.equal(h.isOwnedDriveFile({name:'7b6q_modern_folk_hed-edt.svg',mimeType:'image/svg+xml',description:''}),true,'edited final recognized');
 assert.equal(h.isOwnedDriveFile({name:'random.svg',mimeType:'image/svg+xml',description:''}),false,'unknown SVG retained');

 // Duplicate Files/asset + legacy Files/svg consolidation into canonical asset.
 const F='application/vnd.google-apps.folder';
 const files=new Map([
  ['files_canon1',{id:'files_canon1',name:'Files',mimeType:F,parents:['datefolder1'],createdTime:'2026-12-22T01:00:00Z'}],
  ['asset_canon1',{id:'asset_canon1',name:'asset',mimeType:F,parents:['files_canon1'],createdTime:'2026-12-22T01:01:00Z'}],
  ['files_dup001',{id:'files_dup001',name:'Files',mimeType:F,parents:['datefolder1'],createdTime:'2026-12-22T02:00:00Z'}],
  ['asset_dup001',{id:'asset_dup001',name:'asset',mimeType:F,parents:['files_dup001'],createdTime:'2026-12-22T02:01:00Z'}],
  ['svg_dup00001',{id:'svg_dup00001',name:'svg',mimeType:F,parents:['files_dup001'],createdTime:'2026-12-22T02:02:00Z'}],
  ['unedited001',{id:'unedited001',name:'7b6q_modern_folk_hed.svg',mimeType:'image/svg+xml',parents:['asset_dup001'],description:''}],
  ['edited00001',{id:'edited00001',name:'dna7_feline_dental_h-edt.svg',mimeType:'image/svg+xml',parents:['svg_dup00001'],description:''}],
  ['legacy00001',{id:'legacy00001',name:'r576_teacher_sensory.svg',mimeType:'image/svg+xml',parents:['svg_dup00001'],description:''}],
  ['unknown0001',{id:'unknown0001',name:'random.svg',mimeType:'image/svg+xml',parents:['svg_dup00001'],description:''}]
 ]);
 const resp=(body,status=200)=>({ok:status<300,status,headers:{get:()=>null},json:async()=>body});
 const fetchImpl=async(url,opts={})=>{
  const uri=String(url);
  if(uri.includes('/drive/v3/files?q=')){
   const q=decodeURIComponent(uri);
   const name=(q.match(/name = '([^']+)'/)||[])[1];
   const parent=(q.match(/'([^']+)' in parents/)||[])[1];
   return resp({files:[...files.values()].filter(f=>!f.trashed&&(!name||f.name===name)&&(!parent||f.parents.includes(parent))&&(!q.includes('mimeType =')||f.mimeType===F))});
  }
  const id=decodeURIComponent((uri.match(/\/drive\/v3\/files\/([^?]+)/)||[])[1]||'');
  const file=files.get(id);
  if(opts.method==='PATCH'){
   if(!file)return resp({},404);
   const add=(uri.match(/addParents=([^&]+)/)||[])[1],rem=(uri.match(/removeParents=([^&]+)/)||[])[1];
   if(add&&!file.parents.includes(decodeURIComponent(add)))file.parents.push(decodeURIComponent(add));
   if(rem)file.parents=file.parents.filter(p=>p!==decodeURIComponent(rem));
   if(JSON.parse(opts.body||'{}').trashed)file.trashed=true;
   return resp(file);
  }
  return file?resp(file):resp({},404);
 };
 await h.consolidateDuplicateFolders('tok_marker',files.get('files_canon1'),[files.get('files_dup001')],'Files','datefolder1',fetchImpl);
 assert.deepEqual(files.get('unedited001').parents,['asset_canon1'],'unedited SVG consolidated from duplicate asset');
 assert.deepEqual(files.get('edited00001').parents,['asset_canon1'],'edited SVG consolidated from legacy svg');
 assert.deepEqual(files.get('legacy00001').parents,['asset_canon1'],'unedited SVG consolidated from legacy svg');
 assert.deepEqual(files.get('unknown0001').parents,['svg_dup00001'],'unknown SVG never moved');
 assert.equal(files.get('asset_dup001').trashed,true,'empty duplicate asset trashed');
 assert.notEqual(files.get('svg_dup00001').trashed,true,'legacy svg with unknown file retained');
 assert.notEqual(files.get('files_dup001').trashed,true,'duplicate Files with retained legacy svg not trashed');

 // GC orphan sweep reaches Files/asset + legacy Files/svg, but only with
 // exact owner-description proof; metadata/manifest/unknown stay retained.
 setEnv();delete process.env.RIVIS_SPREADSHEET_ID;
 const session=h.seal({access_token:'token_test',refresh_token:'refresh_test',expires_at:Date.now()+3600000});
 const orig=global.fetch,mock=driveJsonMock();global.fetch=mock.fetch;
 try{
  const handler=freshCloudData(),headers={cookie:h.COOKIE_SESSION+'='+encodeURIComponent(session),origin:'https://rivis-cloud.pages.dev'};
  const post=async body=>{const r=await handler({httpMethod:'POST',headers,body:JSON.stringify(body)});assert.equal(r.statusCode,200,r.body);return JSON.parse(r.body);};
  mock.files.set('datefolder1',{id:'datefolder1',name:'2026-12-22',mimeType:F,parents:['folder12345']});
  mock.files.set('cardfolder1',{id:'cardfolder1',name:'Card',mimeType:F,parents:['datefolder1']});
  mock.files.set('filesfolder1',{id:'filesfolder1',name:'Files',mimeType:F,parents:['datefolder1']});
  mock.files.set('assetfolder1',{id:'assetfolder1',name:'asset',mimeType:F,parents:['filesfolder1']});
  mock.files.set('svgfolder01',{id:'svgfolder01',name:'svg',mimeType:F,parents:['filesfolder1']});
  const owner='RIVIS Cloud Asset · Idea idea_marker · generated';
  mock.files.set('master_m001',{id:'master_m001',name:'7b6q_modern_folk_hed.jpg',mimeType:'image/jpeg',parents:['cardfolder1'],description:owner});
  mock.files.set('unedited_gc1',{id:'unedited_gc1',name:'7b6q_modern_folk_hed.svg',mimeType:'image/svg+xml',parents:['assetfolder1'],description:owner});
  mock.files.set('edited_gc01',{id:'edited_gc01',name:'7b6q_modern_folk_hed-edt.svg',mimeType:'image/svg+xml',parents:['svgfolder01'],description:owner});
  mock.files.set('unknown_gc2',{id:'unknown_gc2',name:'dna7_feline_dental_h.svg',mimeType:'image/svg+xml',parents:['assetfolder1'],description:''});
  mock.files.set('meta_m00001',{id:'meta_m00001',name:'metadata_2026-12-22_120000_1cards.csv',mimeType:'text/csv',parents:['filesfolder1'],description:'RIVIS All Files export · 2026-12-22 · metadata.csv + manifest'});
  mock.files.set('manifest_m01',{id:'manifest_m01',name:'manifest_2026-12-22_120000_1cards.json',mimeType:'application/json',parents:['filesfolder1'],description:'RIVIS All Files export · 2026-12-22 · metadata.csv + manifest'});
  await post({action:'save',idea:{ideaId:'idea_marker',conceptName:'Marker'},assets:[{assetId:'as_master_m',ideaId:'idea_marker',driveFileId:'master_m001',assetType:'generated'}]});
  await post({action:'deleteMany',ideaIds:['idea_marker']});
  let gc,rounds=0;
  do{gc=await post({action:'gc',force:true});assert.ok(++rounds<10);}while(gc.gcPending>0);
  assert.equal(mock.files.get('unedited_gc1')?.trashed,true,'owned unedited SVG in Files/asset swept by GC');
  assert.equal(mock.files.get('edited_gc01')?.trashed,true,'owned edited SVG in legacy Files/svg swept by GC');
  assert.notEqual(mock.files.get('unknown_gc2')?.trashed,true,'unknown final SVG retained');
  assert.notEqual(mock.files.get('meta_m00001')?.trashed,true,'metadata archive retained');
  assert.notEqual(mock.files.get('manifest_m01')?.trashed,true,'manifest archive retained');
 }finally{global.fetch=orig;process.env={...oldEnv};}

 // Dedupe never crosses the edit marker, and upload naming preserves both.
 const initSrc=fs.readFileSync(path.join(root,'cloudflare-gateway/handlers/cloud-upload-init.cjs'),'utf8');
 assert.match(initSrc,/markerMismatch/,'dedupe guard present');
 assert.match(initSrc,/owned&&!markerMismatch/,'recovery skipped across marker states');
 const dataSrc=fs.readFileSync(path.join(root,'cloudflare-gateway/handlers/cloud-data.cjs'),'utf8');
 assert.match(dataSrc,/folder\.kind==='files'&&\(child\.name==='asset'\|\|child\.name==='svg'\)/,'GC traverses asset + legacy svg');
});


test('duplicate folder prevention: D1 lease, registry reuse, catalog duplicate consolidation',async()=>{
 const {DatabaseSync}=require('node:sqlite');
 const sqlite=new DatabaseSync(':memory:');
 for(const name of ['0004_cloud_mutation_locks.sql','0006_cloud_mutation_queue.sql','0007_folder_registry.sql'])
  sqlite.exec(fs.readFileSync(path.join(root,'cloudflare-gateway/migrations',name),'utf8'));
 const db={prepare(sql){const stmt=sqlite.prepare(sql);return{bind:(...args)=>({first:()=>stmt.get(...args),run:()=>({meta:stmt.run(...args)})})};}};
 try{
  // Cross-isolate lease: same user/date key serializes, FIFO order kept.
  const order=[];
  await Promise.all([
   h.withDriveFolderLease('folder:folder12345:2026-12-22',async()=>{order.push('a-start');await new Promise(r=>setTimeout(r,30));order.push('a-end');},{db,pollMs:5}),
   h.withDriveFolderLease('folder:folder12345:2026-12-22',async()=>{order.push('b');},{db,pollMs:5})]);
  assert.deepEqual(order,['a-start','a-end','b'],'folder lease serializes concurrent upload-init');
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM rivis_cloud_locks').get().n,0,'lease released');
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM rivis_cloud_queue').get().n,0,'queue tickets cleaned');

  const F='application/vnd.google-apps.folder';
  const resp=(body,status=200)=>({ok:status<300,status,headers:{get:()=>null},json:async()=>body});
  // Registry reuse when Drive list lags and returns no folders: verify the
  // registered ID by metadata instead of creating a duplicate.
  await h.registerFolderId('folder12345','2026-12-22/Card','card_canon1',{db});
  let creates=0;
  const lagFetch=async(url,opts={})=>{
   const uri=String(url);
   if(uri.includes('/drive/v3/files?q='))return resp({files:[]});
   if(opts.method==='POST'){creates++;return resp({id:'card_dup001',name:'Card',mimeType:F,parents:['datefolder1'],createdTime:'2026-12-22T03:00:00Z'});}
   if(uri.includes('/drive/v3/files/card_canon1'))
    return resp({id:'card_canon1',name:'Card',mimeType:F,parents:['datefolder1'],createdTime:'2026-12-22T01:00:00Z',trashed:false});
   return resp({},404);
  };
  const reused=await h.resolveDriveFolder('tok_registry','Card','datefolder1','desc',
   {fetchImpl:lagFetch,db,registryRootId:'folder12345',registryPath:'2026-12-22/Card'});
  assert.equal(reused,'card_canon1','registered canonical folder reused despite list lag');
  assert.equal(creates,0,'no duplicate folder created');

  // Catalog-referenced duplicate Card: exact kode_nama20 master/data move by
  // file ID even without owner description; unknown file stays and blocks trash.
  const files=new Map([
   ['card_canon1',{id:'card_canon1',name:'Card',mimeType:F,parents:['datefolder1'],createdTime:'2026-12-22T01:00:00Z',trashed:false}],
   ['card_dup001',{id:'card_dup001',name:'Card',mimeType:F,parents:['datefolder1'],createdTime:'2026-12-22T02:00:00Z',trashed:false}],
   ['master_dup1',{id:'master_dup1',name:'31aq_reading_reward_.jpg',mimeType:'image/jpeg',parents:['card_dup001'],description:'',trashed:false}],
   ['data_dup001',{id:'data_dup001',name:'31aq_reading_reward__data.json',mimeType:'application/json',parents:['card_dup001'],description:'',trashed:false}],
   ['unknown001',{id:'unknown001',name:'notes.txt',mimeType:'text/plain',parents:['card_dup001'],description:'',trashed:false}]]);
  const fetchImpl=async(url,opts={})=>{
   const uri=String(url);
   if(uri.includes('/drive/v3/files?q=')){
    const q=decodeURIComponent(uri),name=(q.match(/name = '([^']+)'/)||[])[1],parent=(q.match(/'([^']+)' in parents/)||[])[1];
    return resp({files:[...files.values()].filter(f=>!f.trashed&&(!name||f.name===name)&&(!parent||f.parents.includes(parent))&&(!q.includes('mimeType =')||f.mimeType===F))});
   }
   const id=decodeURIComponent((uri.match(/\/drive\/v3\/files\/([^?]+)/)||[])[1]||''),file=files.get(id);
   if(opts.method==='PATCH'){
    if(!file)return resp({},404);
    const add=(uri.match(/addParents=([^&]+)/)||[])[1],rem=(uri.match(/removeParents=([^&]+)/)||[])[1];
    if(add&&!file.parents.includes(decodeURIComponent(add)))file.parents.push(decodeURIComponent(add));
    if(rem)file.parents=file.parents.filter(x=>x!==decodeURIComponent(rem));
    if(JSON.parse(opts.body||'{}').trashed)file.trashed=true;
    return resp(file);
   }
   return file?resp(file):resp({},404);
  };
  const warnings=[];
  const id=await h.resolveDriveFolder('tok_catalog_dup','Card','datefolder1','desc',
   {fetchImpl,db,registryRootId:'folder12345',registryPath:'2026-12-22/Card',onDuplicates:x=>warnings.push(x)});
  assert.equal(id,'card_canon1');
  assert.deepEqual(files.get('master_dup1').parents,['card_canon1'],'catalog master ID preserved and moved');
  assert.deepEqual(files.get('data_dup001').parents,['card_canon1'],'catalog data ID preserved and moved');
  assert.deepEqual(files.get('unknown001').parents,['card_dup001'],'unknown preserved');
  assert.equal(files.get('card_dup001').trashed,false,'duplicate with unknown not trashed');
  assert.equal(warnings.at(-1).remaining,1,'post-save duplicate warning reported');
  assert.equal(await h.registeredFolderId('folder12345','2026-12-22/Card',{db}),'card_canon1','canonical ID registered');

  const initSrc=fs.readFileSync(path.join(root,'cloudflare-gateway/handlers/cloud-upload-init.cjs'),'utf8');
  assert.ok(initSrc.includes("withDriveFolderLease('folder:'+folderId+':'+dateFolder"),'upload-init folder resolution serialized per user/date');
  assert.match(initSrc,/registryPath/,'canonical folder IDs registered per structural path');
  assert.match(initSrc,/duplicateFolderWarnings/,'remaining duplicates surfaced after save');
 }finally{sqlite.close();}
});


test('forbidden fields stripped recursively from manifest and _data.json outputs',()=>{
 const support=fs.readFileSync(path.join(root,'hybrid/rivis.support.js'),'utf8');
 const start=support.indexOf('function getCardUniqueCode');
 const end=support.indexOf('function checkForDuplicateConcept',start);
 const api=vm.runInNewContext(support.slice(start,end)+'\n({stripForbiddenOutputFields})',{
  state:{selectedCategory:null,selectedSubcategory:''},scanIpRisk:()=>[],isRasterIdea:()=>false,rasterSnapshot:()=>({format:'jpg'}),isOfflineDemo:()=>false,seriesSceneAssetIdea:(idea,scene)=>idea
 });
 const dirty={createdAt:'2026-12-22T00:00:00.000Z',updatedAt:'x',recraftPlan:'Free',recraftCreditsBefore:47,recraftCreditsAfter:42,recraftCreditsUsed:5,commercialRights:'x',assetFilename:'7b6q_modern_folk_hed.svg',metadataFilename:'7b6q_modern_folk_hed-edt.svg',assetEditStatus:'unedited',metadata:{stockTitle:'Folk hedgehog frame',updatedAt:'x',commercialRights:'x'},cards:[{code:'7B6Q',updatedAt:'x',nested:{recraftPlan:'Free',keep:1}}]};
 const clean=JSON.parse(JSON.stringify(api.stripForbiddenOutputFields(dirty)));
 assert.deepEqual(clean,{createdAt:'2026-12-22T00:00:00.000Z',assetFilename:'7b6q_modern_folk_hed.svg',metadataFilename:'7b6q_modern_folk_hed-edt.svg',assetEditStatus:'unedited',metadata:{stockTitle:'Folk hedgehog frame'},cards:[{code:'7B6Q',nested:{keep:1}}]});
 for(const field of ['recraftPlan','recraftCreditsBefore','recraftCreditsAfter','recraftCreditsUsed','commercialRights','updatedAt'])
  assert.equal(JSON.stringify(clean).includes(field),false,field+' removed at every level');
 assert.match(support,/JSON\.stringify\(stripForbiddenOutputFields\(jsonClean\),null,2\)/,'download _data.json stripped');
 assert.match(support,/return stripForbiddenOutputFields\(jsonClean\);/,'cloud _data.json stripped');
 assert.match(support,/const manifest=JSON\.stringify\(stripForbiddenOutputFields\(\{batch:/,'cloud manifest stripped');
});
