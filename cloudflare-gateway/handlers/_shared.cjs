'use strict';
const crypto = require('node:crypto');
const ORIGIN_DEFAULT = 'https://rivis-cloud.pages.dev';
const COOKIE_SESSION = '__Host-rivis_session';
const COOKIE_STATE = '__Host-rivis_oauth_state';
const COOKIE_MAX_AGE = 30 * 24 * 3600;
const DRIVE_SCOPE = 'openid email profile https://www.googleapis.com/auth/drive.file';
const ADMIN_EMAIL = () => String(process.env.RIVIS_ADMIN_EMAIL || '').trim().toLowerCase();
function database(){const db=process.env.RIVIS_DB;if(!db||typeof db.prepare!=='function')throw new Error('RIVIS_DB D1 binding is required for admin-managed multi-user mode');return db;}
function normalizeEmail(value){return String(value||'').trim().toLowerCase().slice(0,254);}
async function googleIdentity(accessToken){const response=await fetch('https://www.googleapis.com/oauth2/v2/userinfo',{headers:{Authorization:'Bearer '+accessToken},cache:'no-store'});const data=await response.json().catch(()=>({}));if(!response.ok||!data.email||data.verified_email!==true)throw new Error('Google account email could not be verified');return {email:normalizeEmail(data.email),name:String(data.name||'').slice(0,160)};}
async function driveFolder(accessToken,email){const response=await fetch('https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType',{method:'POST',headers:{Authorization:'Bearer '+accessToken,'Content-Type':'application/json'},body:JSON.stringify({name:'RIVIS Cloud Library',mimeType:'application/vnd.google-apps.folder'})});const data=await response.json().catch(()=>({}));if(!response.ok||!validFileId(data.id))throw new Error('Could not create personal RIVIS folder in Google Drive: '+(data.error?.message||response.status));return data.id;}
async function authorizeAccount(identity,accessToken){
 const db=database(),email=normalizeEmail(identity.email),admin=ADMIN_EMAIL(),timestamp=new Date().toISOString();
 if(!email)throw new Error('Verified Google email is missing');
 let row;
 if(admin&&email===admin){
  await db.prepare("INSERT INTO rivis_users(email,name,role,status,drive_folder_id,created_at,updated_at) VALUES(?,?,'admin','active',?,?,?) ON CONFLICT(email) DO UPDATE SET name=excluded.name,role='admin',status='active',updated_at=excluded.updated_at")
   .bind(email,identity.name||'',validFileId(process.env.RIVIS_DRIVE_FOLDER_ID||'')?process.env.RIVIS_DRIVE_FOLDER_ID:null,timestamp,timestamp).run();
  row=await db.prepare('SELECT email,name,role,status,drive_folder_id FROM rivis_users WHERE email=?').bind(email).first();
 }else{
  row=await db.prepare('SELECT email,name,role,status,drive_folder_id FROM rivis_users WHERE email=?').bind(email).first();
  if(row&&row.status!=='active')return {error:'account_disabled'};
  if(!row)return {error:'not_registered'};
  await db.prepare('UPDATE rivis_users SET name=?,updated_at=? WHERE email=?').bind(identity.name||row.name||'',timestamp,email).run();
  row.name=identity.name||row.name||'';
 }
 if(!row||row.status!=='active')return {error:'account_disabled'};
 let folderId=row.drive_folder_id;
 if(!validFileId(folderId)){
  try{folderId=await driveFolder(accessToken,email);}
  catch(_){return {error:'drive_folder_failed'};}
  await db.prepare('UPDATE rivis_users SET drive_folder_id=?,updated_at=? WHERE email=?').bind(folderId,new Date().toISOString(),email).run();
 }
 return {user:{email:row.email,name:row.name||identity.name||'',role:row.role,status:row.status,drive_folder_id:folderId}};
}
async function accountForSession(session){if(!session?.email)return {error:'account_required'};const row=await database().prepare('SELECT email,name,role,status,drive_folder_id FROM rivis_users WHERE email=?').bind(normalizeEmail(session.email)).first();if(!row||row.status!=='active')return {error:'account_disabled'};if(!validFileId(row.drive_folder_id))return {error:'drive_not_initialized'};return {user:{email:row.email,name:row.name||'',role:row.role,status:row.status,drive_folder_id:row.drive_folder_id}};}
async function adminOnly(event){const state=await activeSession(event);if(state.error)return {error:state.error};if(state.session.user?.role!=='admin')return {error:'admin_required'};return state;}


function baseUrl() {
  const value = (process.env.RIVIS_BASE_URL || ORIGIN_DEFAULT).replace(/\/$/, '');
  const uri = new URL(value);
  if (uri.protocol !== 'https:' && !(uri.hostname === 'localhost' && uri.protocol === 'http:')) {
    throw new Error('RIVIS_BASE_URL must be HTTPS (or localhost for testing)');
  }
  return uri.origin;
}
function redirectUri() {return baseUrl() + '/rivis-cloud/callback';}
function cookie(name, value, seconds) {
  const secure = baseUrl().startsWith('https:') ? '; Secure' : '';
  const maxAge = typeof seconds === 'number' ? '; Max-Age=' + seconds : '';
  return name + '=' + encodeURIComponent(value) + '; Path=/; HttpOnly; SameSite=Lax' + secure + maxAge;
}
function parseCookie(event, name) {
  const raw = event.headers?.cookie || event.headers?.Cookie || '';
  const found = raw.split(';').map(v => v.trim()).find(v => v.startsWith(name + '='));
  if (!found) return null;
  try {return decodeURIComponent(found.slice(name.length + 1));} catch (_) {return null;}
}
function sessionKey() {
  const secret = process.env.RIVIS_SESSION_SECRET;
  if (!secret) throw new Error('RIVIS_SESSION_SECRET is not configured');
  const key = Buffer.from(secret, 'base64');
  if (key.length !== 32) throw new Error('RIVIS_SESSION_SECRET must be 32 random bytes encoded as base64');
  return key;
}
function seal(obj) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', sessionKey(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}
function unseal(value) {
  try {
    if (!value) return null;
    const bytes = Buffer.from(value, 'base64url');
    if (bytes.length < 29) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', sessionKey(), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const plain = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
    const session = JSON.parse(plain.toString('utf8'));
    return session?.refresh_token || session?.access_token ? session : null;
  } catch (_) {return null;}
}
function readSession(event) {return unseal(parseCookie(event, COOKIE_SESSION));}
function sessionCookie(session) {return cookie(COOKIE_SESSION, seal(session), COOKIE_MAX_AGE);}
function json(statusCode, object, headers={}) {
  return {statusCode, headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers},body:JSON.stringify(object)};
}
function redirect(location, cookies=[]) {
  return {statusCode:302,multiValueHeaders:{'Set-Cookie':cookies},headers:{Location:location,'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer'},body:''};
}
function onlyGet(event) {return event.httpMethod==='GET';}
function tokenEnv() {
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) throw new Error('Missing GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET');
  return {clientId: process.env.GOOGLE_CLIENT_ID,clientSecret:process.env.GOOGLE_CLIENT_SECRET};
}
async function googleToken(params) {
  const response=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(params)});
  const data=await response.json();
  if (!response.ok || data.error) throw new Error('Google token exchange failed: '+(data.error || response.status));
  return data;
}
async function registerSession(session){
 const db=database(),now=Date.now(),session_id=crypto.randomBytes(32).toString('base64url');
 const absolute_expires_at=now+COOKIE_MAX_AGE*1000;
 await db.prepare('DELETE FROM rivis_sessions WHERE expires_at<=?').bind(now).run();
 const result=await db.prepare("INSERT INTO rivis_sessions(session_id,email,expires_at) SELECT ?,email,? FROM rivis_users WHERE email=? AND status='active'").bind(session_id,absolute_expires_at,session.email).run();
 if(result.meta.changes!==1)throw new Error('Account no longer active');
 return {...session,session_id,absolute_expires_at};
}
async function verifySession(session){
 if(!/^[A-Za-z0-9_-]{43}$/.test(session?.session_id||'')||!Number.isSafeInteger(session.absolute_expires_at)||session.absolute_expires_at<=Date.now())return false;
 const row=await database().prepare('SELECT session_id FROM rivis_sessions WHERE session_id=? AND email=? AND expires_at=? AND expires_at>?').bind(session.session_id,normalizeEmail(session.email),session.absolute_expires_at,Date.now()).first();
 return Boolean(row);
}
async function revokeSession(event){
 const s=await readSession(event);
 if(s?.session_id&&s.email)await database().prepare('DELETE FROM rivis_sessions WHERE session_id=? AND email=?').bind(s.session_id,normalizeEmail(s.email)).run();
}
function pkceVerifier(state){
 return crypto.createHmac('sha256',sessionKey()).update('rivis-pkce-v1:'+state).digest('base64url');
}
function pkceChallenge(state){return crypto.createHash('sha256').update(pkceVerifier(state)).digest('base64url');}
async function activeSession(event) {
  const s=readSession(event);
  if (!s) return {error:'not_connected'};
  if(process.env.RIVIS_MULTI_USER_ENABLED==='true'||process.env.RIVIS_DB){try{if(!await verifySession(s))return {error:'needs_reconnect'};const account=await accountForSession(s);if(account.error)return account;s.user=account.user;const expected=event.headers?.['x-rivis-account'];if(expected&&expected!==s.user.email)return {error:'account_changed'};}catch(e){return {error:e.message.includes('RIVIS_DB')?'multi_user_not_configured':'account_verification_failed'};}}
  if (s.expires_at && s.expires_at > Date.now()+60_000 && s.access_token) return {session:s};
  if (!s.refresh_token) return {error:'needs_reconnect'};
  try {
    const {clientId,clientSecret}=tokenEnv();
    const res=await googleToken({client_id:clientId,client_secret:clientSecret,refresh_token:s.refresh_token,grant_type:'refresh_token'});
    const updated={...s,access_token:res.access_token,expires_at:Date.now()+(Number(res.expires_in)||3600)*1000};
    return {session:updated,newCookie:sessionCookie(updated)};
  }catch(_){return {error:'needs_reconnect'};}
}
function validFileId(id) {return typeof id==='string' && /^[A-Za-z0-9_-]{8,128}$/.test(id);}
function normalizeError(error) {
  return error?.message?.includes('not configured') || error?.message?.includes('Missing GOOGLE') ? 'Server configuration incomplete' : 'Request failed';
}
function loginProof(state,expires){
 const mac=crypto.createHmac('sha256',sessionKey()).update('rivis-oauth-v1:'+state+':'+expires).digest('base64url');
 return expires+'.'+mac;
}
// Date is the main Drive structure: RIVIS CLOUD LIBRARY/YYYY-MM-DD/<files>,
// with final assets under YYYY-MM-DD/Files/asset/ (legacy Files/svg/ and
// YYYY-MM-DD/svg/ stay readable). Legacy root assets and the
// old Files/ export folder stay readable/deletable; anything outside the
// library root structure (date/Card, date/Files) is rejected.
const DATE_FOLDER_RE=/^\d{4}-\d{2}-\d{2}$/;
function isDateFolderName(name){
 if(!DATE_FOLDER_RE.test(String(name||'')))return false;
 const [y,m,d]=String(name).split('-').map(Number);
 const dt=new Date(Date.UTC(y,m-1,d));
 return dt.getUTCFullYear()===y&&dt.getUTCMonth()===m-1&&dt.getUTCDate()===d;
}
async function driveFileMeta(accessToken,fileId,cache,fetchImpl){
 if(cache&&cache.has(fileId))return cache.get(fileId);
 let meta=null;
 try{
  const res=await (fetchImpl||fetch)('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(fileId)+'?fields=id,name,mimeType,parents,createdTime,description,trashed&supportsAllDrives=true',{headers:{Authorization:'Bearer '+accessToken}});
  if(res.ok)meta=await res.json().catch(()=>null);
 }catch(_){meta=null;}
 if(cache)cache.set(fileId,meta);
 return meta;
}
async function isInsideLibrary(accessToken,folderId,parents,options={}){
 if(!validFileId(folderId)||!Array.isArray(parents)||!parents.length)return false;
 if(parents.includes(folderId))return true; // legacy root asset / catalog JSON
 const cache=options.cache||new Map();
 const meta=id=>driveFileMeta(accessToken,id,cache,options.fetchImpl);
 const isFolder=m=>m&&m.mimeType==='application/vnd.google-apps.folder'&&Array.isArray(m.parents);
 // Accepted chains (date is the main structure):
 //   YYYY-MM-DD/                      (legacy date-root master)
 //   YYYY-MM-DD/Card/         (extracted card packages, flat)
 //   YYYY-MM-DD/Files/[/asset/]       (combined metadata + final assets)
 //   YYYY-MM-DD/Files/svg/            (legacy final-asset folder, read/GC)
 //   YYYY-MM-DD/svg/                  (legacy reserved SVG folder)
 //   Files/                           (legacy export folder)
 //   _system/                         (catalog + per-idea JSON database)
 // Anything else (random subfolder, outside library) is rejected.
 async function chainOk(id,depth){
  if(id===folderId)return depth>=1;
  if(depth>4||!validFileId(String(id||'')))return false;
  const m=await meta(id);if(!isFolder(m))return false;
  for(const pid of m.parents){
   if(pid===folderId){
    if(isDateFolderName(m.name)||m.name==='Files'||m.name==='_system')return true;
    continue;
   }
   const parent=await meta(pid);if(!isFolder(parent))continue;
   if(isDateFolderName(parent.name)&&parent.parents.includes(folderId)){
    if(m.name==='Card'||m.name==='Files'||m.name==='svg')return true;
    continue;
   }
   if(parent.name==='Files'&&(m.name==='asset'||m.name==='svg')){
    for(const gid of parent.parents){
     const grand=await meta(gid);
     if(isFolder(grand)&&isDateFolderName(grand.name)&&grand.parents.includes(folderId))return true;
    }
    continue;
   }
  }
  return false;
 }
 for(const parentId of parents){if(await chainOk(parentId,1))return true;}
 return false;
}

// --- Deterministic Drive folder resolution (date/Card/Files/asset) ---
// Parallel card uploads race find-or-create and Drive happily creates two
// same-named folders. Canonical = oldest createdTime (tie: smallest id).
// Resolution re-checks after creating and converges on the canonical folder;
// same-name duplicates are consolidated on save: owned files move into the
// canonical folder, then a duplicate folder is trashed ONLY if it is empty
// afterwards and its name/parent were re-verified. Catalog JSON and masters
// are never deleted (masters only move; catalog files are left untouched).
const FOLDER_MIME='application/vnd.google-apps.folder';
function canonicalFolder(folders){
 const valid=(folders||[]).filter(x=>x&&validFileId(x.id));
 if(!valid.length)return null;
 return [...valid].sort((a,b)=>{
  const ta=Date.parse(a.createdTime||'')||0,tb=Date.parse(b.createdTime||'')||0;
  if(ta!==tb)return ta-tb;
  return String(a.id)<String(b.id)?-1:String(a.id)>String(b.id)?1:0;
 })[0];
}
// System database files live in _system/ so the library root holds only
// date folders + _system. Variants cover older catalog/idea naming.
const SYSTEM_FOLDER_NAME='_system';
const SYSTEM_JSON_NAME=/^(RIVIS_CLOUD_CATALOG\.json|RIVIS_IDEA_.+\.json|RIVIS_CATALOG.*\.json|catalog_rivis_.*\.json|rivis-catalog\.json|idea_.+\.json)$/i;
function isSystemJsonName(name){return SYSTEM_JSON_NAME.test(String(name||''));}
// Final SVG edit marker: Kat uploads <kode_nama20>.svg before Bub edits;
// Bub renames the edited file to <kode_nama20>-edt.svg, matching metadata.
// Both exact forms are RIVIS final assets. An arbitrary user SVG without
// the 20-character kode_nama base is not claimed by name alone.
const FINAL_ASSET_SVG_RE=/^[a-z0-9]{4}_[a-z0-9_]{15}(?:-edt)?\.svg$/i;
function isFinalAssetSvgName(name){return FINAL_ASSET_SVG_RE.test(String(name||''));}
function isOwnedDriveFile(file){
 if(!file||file.mimeType===FOLDER_MIME)return false;
 const name=String(file.name||'');
 if(/^RIVIS_(CATALOG|IDEA_)/i.test(name)||/catalog/i.test(name))return false; // never touch catalog
 const desc=String(file.description||'');
 return desc.includes('RIVIS Cloud Asset ·')||desc.includes('RIVIS Card Package ·')||
  desc.includes('RIVIS All Files export ·')||/^metadata_\d{4}-\d{2}-\d{2}_\d{6}_\d+cards\.csv$/.test(name)||
  /^manifest_\d{4}-\d{2}-\d{2}_\d{6}_\d+cards\.json$/.test(name)||isFinalAssetSvgName(name)||/-edt\.svg$/i.test(name)||
  /^as_[a-z0-9]+_/i.test(name)||
  /^[a-z0-9]{4}_[a-z0-9_]{15}(?:_data\.json|\.(?:jpg|jpeg|png|webp|gif))$/i.test(name);
}
async function driveList(accessToken,query,fetchImpl){
 const files=[];let pageToken='';
 for(let page=0;page<10;page++){
  const url='https://www.googleapis.com/drive/v3/files?q='+encodeURIComponent(query)+
   '&fields='+encodeURIComponent('files(id,name,mimeType,parents,createdTime,description,trashed),nextPageToken')+
   '&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true'+(pageToken?'&pageToken='+encodeURIComponent(pageToken):'');
  const res=await (fetchImpl||fetch)(url,{headers:{Authorization:'Bearer '+accessToken}});
  if(!res.ok)break;
  const body=await res.json().catch(()=>({}));
  files.push(...(body.files||[]));
  pageToken=body.nextPageToken||'';
  if(!pageToken)break;
 }
 return files;
}
async function listNamedFolders(accessToken,name,parentId,fetchImpl){
 const q=`trashed = false and name = '${String(name).replace(/'/g,"\\'")}' and mimeType = '${FOLDER_MIME}' and '${parentId}' in parents`;
 const found=await driveList(accessToken,q,fetchImpl);
 return found.filter(x=>x.name===name&&x.mimeType===FOLDER_MIME&&(x.parents||[]).includes(parentId)&&!x.trashed);
}
async function listFolderChildren(accessToken,folderId,fetchImpl){
 return driveList(accessToken,`trashed = false and '${folderId}' in parents`,fetchImpl);
}
async function drivePatch(accessToken,fileId,body,query,fetchImpl){
 try{
  const res=await (fetchImpl||fetch)('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(fileId)+'?supportsAllDrives=true&fields=id,name,mimeType,parents,createdTime,description,trashed'+(query||''),
   {method:'PATCH',headers:{Authorization:'Bearer '+accessToken,'Content-Type':'application/json'},body:JSON.stringify(body||{})});
  return res.ok;
 }catch(_){return false;}
}
async function moveDriveFile(accessToken,file,fromId,toId,fetchImpl){
 if(fromId===toId)return true;
 const query='&addParents='+encodeURIComponent(toId)+'&removeParents='+encodeURIComponent(fromId);
 return drivePatch(accessToken,file.id,{},query,fetchImpl);
}
// Trash a duplicate folder only when re-verified (name/parent/mime, not the
// canonical/root) and provably empty at trash time.
async function trashFolderIfEmpty(accessToken,folder,expectedName,parentId,canonicalId,fetchImpl){
 if(!folder||folder.id===canonicalId||folder.id===parentId)return false;
 const meta=await driveFileMeta(accessToken,folder.id,null,fetchImpl);
 if(!meta||meta.name!==expectedName||meta.mimeType!==FOLDER_MIME||!(meta.parents||[]).includes(parentId))return false;
 const children=await listFolderChildren(accessToken,folder.id,fetchImpl);
 if(children.length)return false;
 return drivePatch(accessToken,folder.id,{trashed:true},'',fetchImpl);
}
// Move owned contents of duplicate folders into the canonical folder.
// Subfolders that belong to the structure (date -> Card/Files/svg,
// Files -> asset, legacy svg) are consolidated recursively; unknown
// folders/files and catalog files stay put, which keeps the duplicate non-empty and untrashed.
async function consolidateDuplicateFolders(accessToken,canonical,duplicates,expectedName,parentId,fetchImpl,depth=0){
 if(!canonical||depth>3)return {remaining:0,moved:0};
 let remaining=0,moved=0;
 const attempts=globalThis.__rivisFolderConsolidation||(globalThis.__rivisFolderConsolidation=new Map());
 for(const dup of duplicates||[]){
  if(!dup||dup.id===canonical.id)continue;
  // A duplicate blocked by unowned/catalog files would otherwise be
  // re-scanned on every upload init in the batch; retry at most every 5 min.
  const attemptKey=accessToken+'|'+canonical.id+'|'+dup.id;
  if(Date.now()-(attempts.get(attemptKey)||0)<5*60*1000){remaining++;continue;}
  try{
   const children=await listFolderChildren(accessToken,dup.id,fetchImpl);
   for(const child of children){
    if(child.mimeType===FOLDER_MIME){
     const structural=(isDateFolderName(expectedName)&&['Card','Files','svg'].includes(child.name))||
      (expectedName==='Files'&&(child.name==='asset'||child.name==='svg'));
     if(!structural)continue;
     // Legacy Files/svg consolidates into the current Files/asset folder,
     // preserving both unedited <base>.svg and edited <base>-edt.svg names.
     const targetName=expectedName==='Files'&&child.name==='svg'?'asset':child.name;
     const targets=await listNamedFolders(accessToken,targetName,canonical.id,fetchImpl);
     const target=canonicalFolder(targets);
     if(!target&&targetName===child.name){
      // No same-name folder in canonical yet: move the whole subfolder.
      if(await moveDriveFile(accessToken,child,dup.id,canonical.id,fetchImpl))moved++;
     }else{
      const canonicalTarget=target||{id:await resolveDriveFolder(accessToken,targetName,canonical.id,'RIVIS Files/asset · final assets',{fetchImpl})};
      if(canonicalTarget.id){
       const nested=await consolidateDuplicateFolders(accessToken,canonicalTarget,[child,...targets.filter(x=>x.id!==canonicalTarget.id)],targetName,canonical.id,fetchImpl,depth+1);
       moved+=nested.moved||0;
      }
     }
    }else if(isOwnedDriveFile(child)||(expectedName===SYSTEM_FOLDER_NAME&&child.mimeType==='application/json'&&isSystemJsonName(child.name))){
     // Duplicate _system folders: catalog/idea JSON moves (never deleted)
     // into the canonical folder; unknown files stay and block trashing.
     if(await moveDriveFile(accessToken,child,dup.id,canonical.id,fetchImpl))moved++;
    }
   }
   const trashed=await trashFolderIfEmpty(accessToken,dup,expectedName,(dup.parents||[])[0]||parentId,canonical.id,fetchImpl);
   if(!trashed){
    remaining++;
    // Only throttle a duplicate that is still blocked (unknown/catalog
    // contents). A duplicate whose owned files just moved, or one created
    // by an in-flight upload, is retried on the next save immediately.
    const left=await listFolderChildren(accessToken,dup.id,fetchImpl).catch(()=>[]);
    if(left.some(x=>x.mimeType!==FOLDER_MIME&&!isOwnedDriveFile(x)&&!(expectedName===SYSTEM_FOLDER_NAME&&x.mimeType==='application/json'&&isSystemJsonName(x.name))))
     attempts.set(attemptKey,Date.now());
   }
  }catch(_){remaining++;/* consolidation is best-effort; never block the save */}
 }
 return {remaining,moved};
}

// Cross-isolate folder lease + canonical registry. Drive list/create is not
// atomic and list results can lag, so parallel upload-init requests in
// different isolates must serialize folder resolution per user/date and
// reuse the registered canonical folder ID instead of trusting list alone.
// Registry reads/writes are best-effort: before migration 0007 is applied,
// deterministic oldest-folder lookup + consolidation still applies.
const folderWait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function withDriveFolderLease(lockKey,fn,options={}){
 if(!process.env.RIVIS_DB&&!options.db)return fn();
 const db=options.db||database();
 const key=String(lockKey||'').slice(0,240);
 const leaseId='folder_'+crypto.randomBytes(12).toString('hex');
 const ticketId='fticket_'+crypto.randomBytes(12).toString('hex');
 const started=Date.now(),waitMs=options.waitMs??20000,leaseMs=options.leaseMs??45000;
 await db.prepare('INSERT INTO rivis_cloud_queue(folder_id,ticket_id,created_at,expires_at) VALUES(?,?,?,?)')
  .bind(key,ticketId,started,started+120000).run();
 let acquired=false;
 try{
  while(Date.now()-started<waitMs){
   const time=Date.now();
   await db.prepare('DELETE FROM rivis_cloud_queue WHERE expires_at<=?').bind(time).run();
   const head=await db.prepare('SELECT ticket_id FROM rivis_cloud_queue WHERE folder_id=? ORDER BY queue_id ASC LIMIT 1').bind(key).first();
   if(head?.ticket_id===ticketId){
    const result=await db.prepare('INSERT INTO rivis_cloud_locks(folder_id,lease_id,expires_at) VALUES(?,?,?) ON CONFLICT(folder_id) DO UPDATE SET lease_id=excluded.lease_id,expires_at=excluded.expires_at WHERE rivis_cloud_locks.expires_at<=?')
     .bind(key,leaseId,time+leaseMs,time).run();
    if(result.meta.changes===1){
     acquired=true;
     await db.prepare('DELETE FROM rivis_cloud_queue WHERE ticket_id=?').bind(ticketId).run();
     return await fn();
    }
   }
   await folderWait(options.pollMs??150);
  }
  throw new Error('DRIVE_FOLDER_QUEUE_WAIT: Folder Drive sedang disiapkan proses lain. Coba lagi.');
 }finally{
  try{await db.prepare('DELETE FROM rivis_cloud_queue WHERE ticket_id=?').bind(ticketId).run();}catch(_){}
  if(acquired)try{await db.prepare('DELETE FROM rivis_cloud_locks WHERE folder_id=? AND lease_id=?').bind(key,leaseId).run();}catch(_){}
 }
}
async function registeredFolderId(rootId,path,options={}){
 if(!validFileId(rootId)||!path||(!process.env.RIVIS_DB&&!options.db))return '';
 try{
  const row=await (options.db||database()).prepare('SELECT folder_id FROM rivis_folder_registry WHERE root_folder_id=? AND folder_path=?')
   .bind(rootId,String(path).slice(0,240)).first();
  return validFileId(row?.folder_id)?row.folder_id:'';
 }catch(_){return '';}
}
async function registerFolderId(rootId,path,folderId,options={}){
 if(!validFileId(rootId)||!validFileId(folderId)||!path||(!process.env.RIVIS_DB&&!options.db))return;
 try{
  await (options.db||database()).prepare('INSERT INTO rivis_folder_registry(root_folder_id,folder_path,folder_id,updated_at) VALUES(?,?,?,?) ON CONFLICT(root_folder_id,folder_path) DO UPDATE SET folder_id=excluded.folder_id,updated_at=excluded.updated_at')
   .bind(rootId,String(path).slice(0,240),folderId,Date.now()).run();
 }catch(_){/* migration pending: deterministic lookup remains authoritative */}
}
async function resolveDriveFolderOnce(accessToken,name,parentId,description,fetchImpl,options={}){
 let existing=await listNamedFolders(accessToken,name,parentId,fetchImpl);
 const registeredId=await registeredFolderId(options.registryRootId,options.registryPath,options);
 if(registeredId&&!existing.some(x=>x.id===registeredId)){
  const meta=await driveFileMeta(accessToken,registeredId,null,fetchImpl);
  if(meta&&meta.name===name&&meta.mimeType===FOLDER_MIME&&(meta.parents||[]).includes(parentId)&&!meta.trashed)
   existing.push(meta);
 }
 let canonical=canonicalFolder(existing);
 if(!canonical){
  const created=await (fetchImpl||fetch)('https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType,parents,createdTime,description&supportsAllDrives=true',
   {method:'POST',headers:{Authorization:'Bearer '+accessToken,'Content-Type':'application/json'},
    body:JSON.stringify({name,mimeType:FOLDER_MIME,parents:[parentId],description})});
  const body=created.ok?await created.json().catch(()=>({})):{} ;
  if(!validFileId(body.id))return null;
  // Re-check after create: a parallel request may have created the same
  // folder first; converge on the deterministic canonical one.
  existing=await listNamedFolders(accessToken,name,parentId,fetchImpl);
  if(!existing.some(x=>x.id===body.id))existing.push({id:body.id,name,mimeType:FOLDER_MIME,parents:[parentId],createdTime:body.createdTime||''});
  canonical=canonicalFolder(existing);
 }
 if(existing.length>1){
  const result=await consolidateDuplicateFolders(accessToken,canonical,existing.filter(x=>x.id!==canonical.id),name,parentId,fetchImpl);
  if(options.onDuplicates)options.onDuplicates({name,parentId,canonicalId:canonical.id,duplicates:existing.length-1,remaining:result.remaining});
 }
 await registerFolderId(options.registryRootId,options.registryPath,canonical.id,options);
 return canonical.id;
}
// Serialize concurrent resolutions for the same parent+name within this
// isolate (batch uploads arrive as parallel requests) and cache within a
// request via options.cache. Cross-isolate races converge via the re-check
// + consolidation above on this or the next save.
async function resolveDriveFolder(accessToken,name,parentId,description,options={}){
 const cacheKey=parentId+'|'+name;
 if(options.cache&&options.cache.has(cacheKey))return options.cache.get(cacheKey);
 const inflight=globalThis.__rivisFolderInflight||(globalThis.__rivisFolderInflight=new Map());
 const key=accessToken+'|'+cacheKey;
 let pending=inflight.get(key);
 if(!pending){
  pending=resolveDriveFolderOnce(accessToken,name,parentId,description,options.fetchImpl,options)
   .finally(()=>{if(inflight.get(key)===pending)inflight.delete(key);});
  inflight.set(key,pending);
 }
 const id=await pending;
 if(options.cache&&id)options.cache.set(cacheKey,id);
 return id;
}

module.exports={withDriveFolderLease,registeredFolderId,registerFolderId,canonicalFolder,isOwnedDriveFile,isFinalAssetSvgName,consolidateDuplicateFolders,resolveDriveFolder,isDateFolderName,isInsideLibrary,SYSTEM_FOLDER_NAME,isSystemJsonName,driveList,listNamedFolders,listFolderChildren,moveDriveFile,registerSession,revokeSession,pkceVerifier,pkceChallenge,loginProof,baseUrl,redirectUri,cookie,parseCookie,sessionKey,seal,unseal,readSession,sessionCookie,json,redirect,onlyGet,tokenEnv,googleToken,activeSession,validFileId,normalizeError,googleIdentity,authorizeAccount,adminOnly,database,normalizeEmail,COOKIE_SESSION,COOKIE_STATE,DRIVE_SCOPE};
