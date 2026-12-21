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
// with final SVGs reserved under YYYY-MM-DD/svg/. Legacy root assets and the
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
  const res=await (fetchImpl||fetch)('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(fileId)+'?fields=id,name,mimeType,parents&supportsAllDrives=true',{headers:{Authorization:'Bearer '+accessToken}});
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
 //   YYYY-MM-DD/Files/[/svg/]         (combined metadata + future SVG finals)
 //   YYYY-MM-DD/svg/                  (legacy reserved SVG folder)
 //   Files/                           (legacy export folder)
 // Anything else (random subfolder, outside library) is rejected.
 async function chainOk(id,depth){
  if(id===folderId)return depth>=1;
  if(depth>4||!validFileId(String(id||'')))return false;
  const m=await meta(id);if(!isFolder(m))return false;
  for(const pid of m.parents){
   if(pid===folderId){
    if(isDateFolderName(m.name)||m.name==='Files')return true;
    continue;
   }
   const parent=await meta(pid);if(!isFolder(parent))continue;
   if(isDateFolderName(parent.name)&&parent.parents.includes(folderId)){
    if(m.name==='Card'||m.name==='Files'||m.name==='svg')return true;
    continue;
   }
   if(parent.name==='Files'&&m.name==='svg'){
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

module.exports={isDateFolderName,isInsideLibrary,registerSession,revokeSession,pkceVerifier,pkceChallenge,loginProof,baseUrl,redirectUri,cookie,parseCookie,sessionKey,seal,unseal,readSession,sessionCookie,json,redirect,onlyGet,tokenEnv,googleToken,activeSession,validFileId,normalizeError,googleIdentity,authorizeAccount,adminOnly,database,normalizeEmail,COOKIE_SESSION,COOKIE_STATE,DRIVE_SCOPE};
