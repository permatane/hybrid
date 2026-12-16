'use strict';
const crypto=require('node:crypto');
const h=require('./_shared.cjs');
exports.handler=async(event)=>{
 if(!h.onlyGet(event))return h.json(405,{error:'Method not allowed'});
 const fail=reason=>h.redirect(h.baseUrl()+'/rivis-cloud/?auth='+encodeURIComponent(reason),[h.cookie(h.COOKIE_STATE,'',0),h.cookie(h.COOKIE_SESSION,'',0)]);
 try{
  if(event.queryStringParameters?.error)return fail('failed');
  const state=event.queryStringParameters?.state,saved=h.parseCookie(event,h.COOKIE_STATE),code=event.queryStringParameters?.code;
  if(typeof state!=='string'||!saved||!code)return fail('failed');
  const a=Buffer.from(state),b=Buffer.from(saved);if(a.length!==b.length||!crypto.timingSafeEqual(a,b))return fail('failed');
  const {clientId,clientSecret}=h.tokenEnv();
  const tokens=await h.googleToken({client_id:clientId,client_secret:clientSecret,redirect_uri:h.redirectUri(),code,grant_type:'authorization_code'});
  if(!tokens.access_token)return fail('failed');
  let account={email:'',name:'',role:'user',drive_folder_id:''};
  if(process.env.RIVIS_MULTI_USER_ENABLED==='true'||process.env.RIVIS_DB){
   const identity=await h.googleIdentity(tokens.access_token),authorized=await h.authorizeAccount(identity,tokens.access_token);
   if(authorized.error)return fail(authorized.error);
   account=authorized.user;
  }
  const session={access_token:tokens.access_token,refresh_token:tokens.refresh_token||'',expires_at:Date.now()+(Number(tokens.expires_in)||3600)*1000,
   email:account.email,name:account.name,role:account.role,user:account};
  return h.redirect(h.baseUrl()+'/rivis-cloud/?auth=connected',[h.cookie(h.COOKIE_STATE,'',0),h.sessionCookie(session)]);
 }catch(error){console.error('RIVIS OAuth callback failed:',error?.message||error);return fail('failed');}
};
