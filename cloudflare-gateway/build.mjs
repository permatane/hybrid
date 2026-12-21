import fs from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
// Cloudflare Pages build: bundle the handlers
// and isolate environment variables and session state for every request.
const here=path.dirname(fileURLToPath(import.meta.url));
const root=path.resolve(here,'..');
const source=path.join(here,'handlers');
const publicDir=path.join(root,'public','rivis-cloud');
const dist=path.join(here,'dist');
const functions=path.join(here,'functions');
const names=['auth-start','auth-callback','session','logout','gateway-config','cloud-test','cloud-data','cloud-upload-init','cloud-upload-chunk','cloud-upload-complete','cloud-thumbnail','cloud-download','admin-users','user-heartbeat','canvas-auth'];
const read=file=>fs.readFileSync(file,'utf8');
function legacySource(file){
 const c=read(file).replace(/(?:const|let|var)\s+crypto\s*=\s*require\(['"]node:crypto['"]\)\s*;?/g,'').replace(/(?:const|let|var)\s+h\s*=\s*require\(['"]\.\/_shared\.cjs['"]\)\s*;?/g,'');
 if(/require\(/.test(c))throw Error('Unsupported require in '+file);
 return c.replace(/crypto\.randomBytes\(\s*(\d+)\s*\)/g,(_match,count)=>"Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array("+count+")))");
}
fs.rmSync(dist,{recursive:true,force:true});
fs.mkdirSync(path.join(dist,'rivis-cloud'),{recursive:true});
for(const name of ['index.html','gateway.css','gateway.js','canvas-login.js']){
 let c=read(path.join(publicDir,name));
 fs.writeFileSync(path.join(dist,'rivis-cloud',name),c);
}
fs.mkdirSync(path.join(dist,'rivis-cloud','canvas-login'),{recursive:true});
fs.copyFileSync(path.join(publicDir,'canvas-login.html'),path.join(dist,'rivis-cloud','canvas-login','index.html'));
// Serve the complete Canvas and Gateway from the same trusted origin. Runtime hashes
// are generated from the exact deployment bytes, rather than fetching mutable GitHub branches.
const runtimeNames=['rivis.ai.js','rivis.ai-vector.js','rivis.support.js','rivis.meta-gen.html','rivis.gateway.js'];
const runtimeDir=path.join(dist,'app','runtime');fs.mkdirSync(runtimeDir,{recursive:true});
const appAssets=path.join(dist,'app','assets');fs.mkdirSync(appAssets,{recursive:true});
const tailwindInput=path.join(here,'tailwind.input.css');
execFileSync(process.execPath,[path.join(here,'node_modules','tailwindcss','lib','cli.js'),'-i',tailwindInput,'-o',path.join(appAssets,'tailwind.css'),'--content',path.join(root,'hybrid','*.{js,html}'),'--minify'],{stdio:'inherit',cwd:root});
fs.copyFileSync(path.join(here,'node_modules','jszip','dist','jszip.min.js'),path.join(appAssets,'jszip.min.js'));
const releaseVersion=JSON.parse(read(path.join(root,'hybrid','version.json'))).version;
const release={version:releaseVersion,hashes:{}};
for(const name of runtimeNames){
 const sourceBytes=fs.readFileSync(path.join(root,'hybrid',name));
 // Stamp deployed runtime bytes with the single-source release version. A
 // backend-only version bump therefore changes every client hash, so even
 // an already-installed loader (which compares hashes) detects the update,
 // stores the new manifest and reloads with the new badge.
 const stamp=Buffer.from(name.endsWith('.html')?'\n<!-- RIVIS release '+releaseVersion+' -->\n':'\n/* RIVIS release '+releaseVersion+' */\n');
 const bytes=Buffer.concat([sourceBytes,stamp]);
 release.hashes[name]=createHash('sha256').update(bytes).digest('hex');
 fs.writeFileSync(path.join(runtimeDir,name),bytes);
}
const appHtml=read(path.join(root,'public','app','index.html')).replace('__RIVIS_RELEASE__',JSON.stringify(release)).replace('__RIVIS_VERSION__',release.version);
fs.writeFileSync(path.join(dist,'app','index.html'),appHtml);
fs.writeFileSync(path.join(dist,'app','release.json'),JSON.stringify(release));
fs.writeFileSync(path.join(dist,'index.html'), '<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/app/"><title>RIVIS</title><a href="/app/">Open RIVIS</a></html>');
fs.mkdirSync(path.join(functions,'api'),{recursive:true});
fs.mkdirSync(path.join(functions,'rivis-cloud'),{recursive:true});

function cloudflareShared(){
 let c=legacySource(path.join(source,'_shared.cjs'));
 c=c.replace("const secret = process.env.RIVIS_SESSION_SECRET;",
  "const secret = String(process.env.RIVIS_SESSION_SECRET || '').trim().replace(/^['\\\"]|['\\\"]$/g, '').replace(/\\s+/g, '');");
 const start=c.indexOf('function seal(obj) {');
 const stop=c.indexOf('function json(statusCode',start);
 if(start<0||stop<0)throw Error('Shared session functions changed');
 const replacement=String.raw`
async function seal(obj) {
 const iv=globalThis.crypto.getRandomValues(new Uint8Array(12));
 const key=await globalThis.crypto.subtle.importKey('raw',sessionKey(),{name:'AES-GCM'},false,['encrypt']);
 const enc=new Uint8Array(await globalThis.crypto.subtle.encrypt({name:'AES-GCM',iv,tagLength:128},key,new TextEncoder().encode(JSON.stringify(obj))));
 return Buffer.concat([Buffer.from(iv),Buffer.from(enc.slice(-16)),Buffer.from(enc.slice(0,-16))]).toString('base64url');
}
async function unseal(value) {
 try{
  if(!value)return null;
  const bytes=Buffer.from(value,'base64url');
  if(bytes.length<29)return null;
  const key=await globalThis.crypto.subtle.importKey('raw',sessionKey(),{name:'AES-GCM'},false,['decrypt']);
  const plain=await globalThis.crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.subarray(0,12),tagLength:128},key,Buffer.concat([bytes.subarray(28),bytes.subarray(12,28)]));
  const session=JSON.parse(new TextDecoder().decode(plain));
  return session?.refresh_token||session?.access_token?session:null;
 }catch(_){return null;}
}
async function readSession(event){return unseal(parseCookie(event,COOKIE_SESSION));}
async function sessionCookie(session){return cookie(COOKIE_SESSION,await seal(session),COOKIE_MAX_AGE);}
`;
 c=c.slice(0,start)+replacement+c.slice(stop);
 if(!c.includes('const s=readSession(event);')||!c.includes('newCookie:sessionCookie(updated)'))throw Error('Session call sites changed');
 return c.replace('const s=readSession(event);','const s=await readSession(event);')
         .replace('newCookie:sessionCookie(updated)','newCookie:await sessionCookie(updated)');
}

function cloudflareCatalog(){ return legacySource(path.join(source,'cloud-data.cjs')); }

const generated=[
 "import crypto from 'node:crypto';",
 "import {Buffer} from 'node:buffer';",
 "function makeShared(env){",
 " const process={env}; const module={exports:{}};",
 cloudflareShared(),
 " return module.exports;",
 "}"
];
for(const name of names){
 generated.push(
  'function handler_'+name.replace(/-/g,'_')+'(env){',
  ' const process={env}; const h=makeShared(env); const exports={};',
  name==='cloud-data' ? cloudflareCatalog()
   : legacySource(path.join(source,name+'.cjs')),
  " if(typeof exports.handler!=='function')throw Error('Handler missing');",
  ' return exports.handler;',
  '}'
 );
}
// Secure VectorichQC launch: requires an existing Google Drive OAuth session.
// The key and allowed email exist only in Cloudflare Secrets, never in this repository.
generated.push(String.raw`
function handler_qc_launch(env){
 const h=makeShared(env);
 return async event=>{
  if(!h.onlyGet(event))return h.json(405,{error:'Method not allowed'});
  try{
   const secret=String(env.VQC_LAUNCH_SECRET||'').trim();
   const allowed=new Set(String(env.VQC_ALLOWED_EMAIL||'').toLowerCase().split(/[,;\s]+/).filter(Boolean));
   const key=Buffer.from(secret,'base64url');
   if(key.length!==32||allowed.size===0)return h.json(503,{error:'VectorichQC signed access belum dikonfigurasi'});
   const auth=await h.activeSession(event);
   if(auth.error||!auth.session?.access_token)return h.redirect(h.baseUrl()+'/rivis-cloud/?qc=connect');
   const about=await fetch('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)',{headers:{Authorization:'Bearer '+auth.session.access_token},cache:'no-store'});
   if(!about.ok)return h.json(403,{error:'Gagal memverifikasi akun Google Drive'});
   const info=await about.json();
   const email=String(info?.user?.emailAddress||'').trim().toLowerCase();
   if(!email||!allowed.has(email))return h.json(403,{error:'Akun Google ini tidak memiliki izin VectorichQC',account_hint:email?email.replace(/^(.).*(@.*)$/,'$1***$2'):'tidak tersedia'});
   const exp=Math.floor(Date.now()/1000)+30;
   const nonce=Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(16))).toString('base64url');
   const msg='vqc:launch:v1\n'+exp+'\n'+nonce;
   const sig=crypto.createHmac('sha256',key).update(msg).digest('base64url');
   const url='https://vectorichqc-prv.pages.dev/open?t='+encodeURIComponent(exp+'.'+nonce+'.'+sig);
   const cookies=auth.newCookie?[auth.newCookie]:[];
   return h.redirect(url,cookies);
  }catch(e){console.error('VectorichQC launch failed:',e?.message||e);return h.json(503,{error:'VectorichQC private launch sementara tidak tersedia'});}
 };
}
`);
generated.push('const handlers={');
for(const name of names)generated.push(JSON.stringify(name)+':handler_'+name.replace(/-/g,'_')+',');
generated.push("'qc-launch':handler_qc_launch,");
generated.push('};');
generated.push(String.raw`
const bridgeEndpoints=new Set(['session','logout','cloud-test','cloud-data','cloud-upload-init','cloud-upload-chunk','cloud-upload-complete','cloud-thumbnail','cloud-download','admin-users','user-heartbeat']);
const bridgeCors={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, POST, PUT, OPTIONS','Access-Control-Allow-Headers':'Authorization, Content-Type, X-RIVIS-Account, X-RIVIS-Upload-Url, X-RIVIS-Mime-Type, X-RIVIS-Asset-Type, Content-Range, X-RIVIS-Query-Status, X-RIVIS-Total-Bytes','Cache-Control':'no-store'};
export async function dispatch(ctx,endpoint){
 const request=ctx.request,url=new URL(request.url);
 const env={...ctx.env,RIVIS_MULTI_USER_ENABLED:'true',RIVIS_BASE_URL:ctx.env.RIVIS_BASE_URL||url.origin};
 const bridge=endpoint.startsWith('canvas-bridge-');
 if(bridge)endpoint=endpoint.slice('canvas-bridge-'.length);
 const cors=bridge?bridgeCors:endpoint==='canvas-auth'?{'Access-Control-Allow-Origin':'*','Cache-Control':'no-store'}:{};
 const error=(status,message)=>Response.json({error:message},{status,headers:cors});
 if(bridge&&!bridgeEndpoints.has(endpoint))return error(404,'Unknown bridge endpoint');
 const factory=handlers[endpoint];
 if(!factory)return error(404,'Unknown gateway endpoint');
 if(bridge&&request.method==='OPTIONS')return new Response(null,{status:204,headers:bridgeCors});
 const headers=Object.fromEntries(request.headers.entries());
 let relay=null;
 try{
  if(bridge){
   const h=makeShared(env);
   const match=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(headers.authorization||'');
   if(!match)return error(401,'Canvas login required');
   const hash=crypto.createHash('sha256').update(match[1]).digest('hex');
   relay=await h.database().prepare('SELECT * FROM rivis_canvas_sessions WHERE claim_hash=? AND claimed_at IS NOT NULL AND access_expires_at>?').bind(hash,Date.now()).first();
   if(!relay||!relay.sealed_session||headers.origin!==relay.origin)return error(401,'Canvas session expired');
   // Admin management from Canvas needs a fresh login approval (step-up):
   // the 30-day persistent claim alone must not carry admin rights.
   if(endpoint==='admin-users'&&Date.now()-Number(relay.claimed_at||0)>12*3600000)return error(403,'ADMIN_STEP_UP_REQUIRED: Konfirmasi login admin diperlukan untuk mengelola pengguna.');
   // Never trust an ambient cookie or client-supplied account authorization.
   headers.cookie=h.COOKIE_SESSION+'='+encodeURIComponent(relay.sealed_session);
   headers.origin=h.baseUrl();delete headers.authorization;
   const auth=await h.activeSession({headers});
   if(auth.error)return error(401,auth.error);
   // Sliding renewal: an actively used Canvas login stays alive up to the
   // underlying 30-day session, refreshed at most once a day.
   const renewTo=Math.min(auth.session.absolute_expires_at||0,Date.now()+30*24*3600000);
   if(renewTo>relay.access_expires_at&&relay.access_expires_at-Date.now()<29*24*3600000){
    await h.database().prepare('UPDATE rivis_canvas_sessions SET access_expires_at=? WHERE relay_id=? AND access_expires_at=?').bind(renewTo,relay.relay_id,relay.access_expires_at).run();
    relay.access_expires_at=renewTo;
   }
   if(auth.newCookie&&auth.session.session_id===relay.session_id){
    const sealed=await h.seal(auth.session);
    await h.database().prepare('UPDATE rivis_canvas_sessions SET sealed_session=? WHERE relay_id=? AND sealed_session=?').bind(sealed,relay.relay_id,relay.sealed_session).run();
    headers.cookie=h.COOKIE_SESSION+'='+encodeURIComponent(sealed);relay.sealed_session=sealed;
   }
  }
  const binary=endpoint==='cloud-upload-chunk'&&request.method==='PUT'&&request.headers.get('x-rivis-query-status')!=='1';
  let body='',isBase64Encoded=false;
  if(request.method!=='GET'&&request.method!=='HEAD'){
   const cap=endpoint==='canvas-auth'?8192:binary?2*1024*1024:8*1024*1024;
   if(Number(request.headers.get('content-length'))>cap)return error(413,'Request too large');
   const chunks=[];let size=0;const reader=request.body?.getReader();
   if(reader){while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>cap){await reader.cancel();return error(413,'Request too large');}chunks.push(Buffer.from(part.value));}}
   body=Buffer.concat(chunks).toString(binary?'base64':'utf8');isBase64Encoded=binary;
  }
  const event={httpMethod:request.method,headers,queryStringParameters:Object.fromEntries(url.searchParams),body,isBase64Encoded};
  const r=await factory(env)(event);
  const responseHeaders=new Headers(r.headers||{});
  for(const [key,values] of Object.entries(r.multiValueHeaders||{}))
   for(const value of values||[])responseHeaders.append(key,value);
  if(bridge){
   const h=makeShared(env),db=h.database();
   if(endpoint==='logout'&&r.statusCode===200){
    await db.prepare('DELETE FROM rivis_canvas_sessions WHERE relay_id=?').bind(relay.relay_id).run();
   }else{
    const cookie=responseHeaders.get('Set-Cookie')||'';
    const m=cookie.match(/(?:^|,\s*)__Host-rivis_session=([^;]+)/);
    if(m){const sealed=decodeURIComponent(m[1]);const session=await h.unseal(sealed);
      if(session?.session_id===relay.session_id)await db.prepare('UPDATE rivis_canvas_sessions SET sealed_session=? WHERE relay_id=? AND sealed_session=?').bind(sealed,relay.relay_id,relay.sealed_session).run();
    }
   }
   responseHeaders.delete('Set-Cookie');
   for(const [key,value] of Object.entries(bridgeCors))responseHeaders.set(key,value);
  }
  responseHeaders.set('Cache-Control','no-store');
  responseHeaders.set('X-Content-Type-Options','nosniff');
  const status=r.statusCode||200;
  return new Response(status===204||status===304?null:r.body||'',{status,headers:responseHeaders});
 }catch(e){
  console.error('RIVIS gateway error:',endpoint,e?.message||e);
  return error(500,'Gateway request failed');
 }
}
`);

fs.writeFileSync(path.join(here,'legacy-runtime.generated.js'),generated.join('\n\n'));
fs.writeFileSync(path.join(functions,'api','[endpoint].js'),
 "import {dispatch} from '../../legacy-runtime.generated.js';\nexport const onRequest=ctx=>dispatch(ctx,String(ctx.params.endpoint||''));\n");
fs.writeFileSync(path.join(functions,'rivis-cloud','callback.js'),
 "import {dispatch} from '../../legacy-runtime.generated.js';\nexport const onRequest=ctx=>dispatch(ctx,'auth-callback');\n");
fs.writeFileSync(path.join(dist,'_headers'),
 '/rivis-cloud/*\n  Cache-Control: no-store\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n  X-Frame-Options: SAMEORIGIN\n  Content-Security-Policy: frame-ancestors \'self\'; script-src \'self\'; object-src \'none\'; base-uri \'self\'\n/app/*\n  Cache-Control: no-store\n  X-Content-Type-Options: nosniff\n  X-Frame-Options: DENY\n  Content-Security-Policy: frame-ancestors \'none\'; script-src \'self\' \'unsafe-inline\'; object-src \'none\'; base-uri \'self\'\n');
for (const file of [path.join(here,'legacy-runtime.generated.js'),path.join(functions,'api','[endpoint].js'),path.join(functions,'rivis-cloud','callback.js')]) execFileSync(process.execPath,['--check',file],{stdio:'inherit'});
console.log('Cloudflare Pages Gateway built and syntax-checked with '+names.length+' API endpoints');
