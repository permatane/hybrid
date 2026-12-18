'use strict';
const crypto=require('node:crypto');
const h=require('./_shared.cjs');
exports.handler=async(event)=>{
 const post=event.httpMethod==='POST';
 if(!post&&!h.onlyGet(event))return h.json(405,{error:'Method not allowed'});
 if(post&&event.headers?.origin!==h.baseUrl())return h.json(403,{error:'Origin not allowed'});
 const {state,code,error,proof}=post?Object.fromEntries(new URLSearchParams(event.body)):event.queryStringParameters||{};
 const saved=h.parseCookie(event,h.COOKIE_STATE);
 const clearState=h.cookie(h.COOKIE_STATE,'',0);
 const fail=(reason,cookies=[])=>h.redirect(h.baseUrl()+'/rivis-cloud/?auth=failed&reason='+encodeURIComponent(reason),cookies);
 if(typeof state!=='string'||!state)return fail('state_missing');
 if(post){
  if(!/^[\w-]{43}$/.test(state)||!/^\d{13}\.[\w-]{43}$/.test(proof||''))return fail('state_mismatch');
  const expires=Number(proof.split('.')[0]);
  const expected=h.loginProof(state,expires);
  if(expected.length!==proof.length||!crypto.timingSafeEqual(Buffer.from(proof),Buffer.from(expected)))return fail('state_mismatch');
  if(expires<=Date.now())return fail('state_expired');
 }else if(!saved||Buffer.byteLength(saved)!==Buffer.byteLength(state)||!crypto.timingSafeEqual(Buffer.from(saved),Buffer.from(state))){
  if(/^[\w-]{43}$/.test(state)&&(code||error))return recoveryPage();
  return fail(saved?'state_mismatch':'state_cookie_missing');
 }
 const reject=reason=>fail(reason,[clearState,h.cookie(h.COOKIE_SESSION,'',0)]);
 if(error||!code)return reject('google_denied');
 let stage='oauth_credentials';
 try{
  const {clientId,clientSecret}=h.tokenEnv();
  stage='token_exchange';
  const tokens=await h.googleToken({client_id:clientId,client_secret:clientSecret,redirect_uri:h.redirectUri(),code,code_verifier:h.pkceVerifier(state),grant_type:'authorization_code'});
  if(!tokens.access_token)return reject('no_access_token');
  let session={access_token:tokens.access_token,refresh_token:tokens.refresh_token||'',expires_at:Date.now()+(Number(tokens.expires_in)||3600)*1000};
  if(process.env.RIVIS_MULTI_USER_ENABLED==='true'||process.env.RIVIS_DB){
   stage='google_identity';
   const identity=await h.googleIdentity(tokens.access_token);
   if(tokens.scope && !tokens.scope.split(/\s+/).some(scope=>['https://www.googleapis.com/auth/drive.file','https://www.googleapis.com/auth/drive'].includes(scope)))return reject('drive_permission_required');
   stage='account_authorization';
   const authorized=await h.authorizeAccount(identity,tokens.access_token);
   if(authorized.error)return reject(authorized.error);
   // activeSession resolves the current role and private folder from D1 on every request.
   session.email=authorized.user.email;
   session=await h.registerSession(session);
  }
  stage='session_encryption';
  const savedSession=await h.sessionCookie(session);
  return h.redirect(h.baseUrl()+'/rivis-cloud/?auth=connected',[clearState,savedSession]);
 }catch(error){
  console.error('RIVIS OAuth callback failed at '+stage,error?.name);
  return reject('callback_'+stage+'_failed');
 }
};
// The proof stays in the initiating tab. Never accept the URL state alone.
function recoveryPage(){
 const nonce=crypto.randomBytes(16).toString('base64url');
 return {statusCode:200,headers:{
  'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
  'Referrer-Policy':'same-origin','X-Frame-Options':'DENY',
  'Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+nonce+"'; base-uri 'none'; frame-ancestors 'none'"
 },body:`<!doctype html><html lang="id"><meta charset="utf-8">
 <meta name="viewport" content="width=device-width,initial-scale=1">
 <title>RIVIS · Login</title><p>Memeriksa sesi Google…</p>
 <script nonce="${nonce}">
 (()=>{
  const params=new URLSearchParams(location.search);
  history.replaceState(null,'',location.pathname);
  let attempt;
  try{attempt=JSON.parse(sessionStorage.getItem('rivis.oauth.pending'));}catch{}
  if(!attempt?.proof || attempt.state!==params.get('state')){
   location.replace('/rivis-cloud/?auth=failed&reason=state_cookie_missing');
   return;
  }
  sessionStorage.removeItem('rivis.oauth.pending');
  const form=document.createElement('form');
  form.method='POST';
  form.action=location.pathname;
  for(const [name,value] of Object.entries({state:attempt.state,proof:attempt.proof,code:params.get('code'),error:params.get('error')})){
   const input=document.createElement('input');
   input.type='hidden';input.name=name;input.value=value||'';form.append(input);
  }
  document.body.append(form);form.submit();
 })();
 </script></html>`};
}
