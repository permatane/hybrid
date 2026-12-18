'use strict';
const crypto=require('node:crypto');
const h=require('./_shared.cjs');
exports.handler=async(event)=>{
  const prepare=event.httpMethod==='POST';
  if(prepare&&event.headers?.origin!==h.baseUrl())return h.json(403,{error:'Origin not allowed'});
  if(!prepare&&!h.onlyGet(event))return h.json(405,{error:'Method not allowed'});
  try {
    const {clientId}=h.tokenEnv();h.sessionKey();if(process.env.RIVIS_MULTI_USER_ENABLED==='true'||process.env.RIVIS_DB){h.database();if(!String(process.env.RIVIS_ADMIN_EMAIL||'').trim())throw new Error('RIVIS_ADMIN_EMAIL is required for admin-managed multi-user mode');}
    const state=crypto.randomBytes(32).toString('base64url');
    const oauth=new URL('https://accounts.google.com/o/oauth2/v2/auth');
    for(const [key,value] of Object.entries({client_id:clientId,redirect_uri:h.redirectUri(),response_type:'code',scope:h.DRIVE_SCOPE,access_type:'offline',prompt:'select_account consent',state,code_challenge:h.pkceChallenge(state),code_challenge_method:'S256'}))oauth.searchParams.set(key,value);
    const cookie=h.cookie(h.COOKIE_STATE,state,600);
    if(prepare)return h.json(200,{url:oauth.href,state,proof:h.loginProof(state,Date.now()+600000)},{'Set-Cookie':cookie});
    return h.redirect(oauth.href,[cookie]);
  }catch(e){return h.json(500,{error:e?.message?.includes('RIVIS_SESSION_SECRET')?'Gateway session configuration is missing or invalid':e?.message?.includes('GOOGLE_CLIENT')?'Google OAuth client configuration is missing':'Google OAuth initialization failed',code:'oauth_init_failed'});}
};
