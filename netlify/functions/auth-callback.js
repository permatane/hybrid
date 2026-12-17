'use strict';
const crypto=require('node:crypto');
const h=require('./_shared.cjs');
exports.handler=async(event)=>{
 if(!h.onlyGet(event))return h.json(405,{error:'Method not allowed'});
 const {state,code,error}=event.queryStringParameters||{};
 const saved=h.parseCookie(event,h.COOKIE_STATE);
 const clearState=h.cookie(h.COOKIE_STATE,'',0);
 const fail=(reason,cookies=[])=>h.redirect(h.baseUrl()+'/rivis-cloud/?auth=failed&reason='+encodeURIComponent(reason),cookies);
 if(typeof state!=='string'||!saved)return fail('state_cookie_missing');
 const a=Buffer.from(state),b=Buffer.from(saved);
 if(a.length!==b.length||!crypto.timingSafeEqual(a,b))return fail('state_mismatch');
 const reject=reason=>fail(reason,[clearState,h.cookie(h.COOKIE_SESSION,'',0)]);
 if(error||!code)return reject('google_denied');
 let stage='oauth_credentials';
 try{
  const {clientId,clientSecret}=h.tokenEnv();
  stage='token_exchange';
  const tokens=await h.googleToken({client_id:clientId,client_secret:clientSecret,redirect_uri:h.redirectUri(),code,grant_type:'authorization_code'});
  if(!tokens.access_token)return reject('no_access_token');
  const session={access_token:tokens.access_token,refresh_token:tokens.refresh_token||'',expires_at:Date.now()+(Number(tokens.expires_in)||3600)*1000};
  if(process.env.RIVIS_MULTI_USER_ENABLED==='true'||process.env.RIVIS_DB){
   stage='google_identity';
   const identity=await h.googleIdentity(tokens.access_token);
   if(tokens.scope && !tokens.scope.split(/\s+/).some(scope=>['https://www.googleapis.com/auth/drive.file','https://www.googleapis.com/auth/drive'].includes(scope)))return reject('drive_permission_required');
   stage='account_authorization';
   const authorized=await h.authorizeAccount(identity,tokens.access_token);
   if(authorized.error)return reject(authorized.error);
   // activeSession resolves the current role and private folder from D1 on every request.
   session.email=authorized.user.email;
  }
  stage='session_encryption';
  const savedSession=await h.sessionCookie(session);
  return h.redirect(h.baseUrl()+'/rivis-cloud/?auth=connected',[clearState,savedSession]);
 }catch(error){
  console.error('RIVIS OAuth callback failed at '+stage,error?.name);
  return reject('callback_'+stage+'_failed');
 }
};
