'use strict';
const crypto=require('node:crypto');
const h=require('./_shared.cjs');
exports.handler=async(event)=>{
  if(!h.onlyGet(event))return h.json(405,{error:'Method not allowed'});
  try {
    const {clientId}=h.tokenEnv();h.sessionKey();if(process.env.RIVIS_MULTI_USER_ENABLED==='true'||process.env.RIVIS_DB){h.database();if(!String(process.env.RIVIS_ADMIN_EMAIL||'').trim())throw new Error('RIVIS_ADMIN_EMAIL is required for invitation-only multi-user mode');}
    const state=crypto.randomBytes(32).toString('base64url');
    const oauth=new URL('https://accounts.google.com/o/oauth2/v2/auth');
    for(const [key,value] of Object.entries({client_id:clientId,redirect_uri:h.redirectUri(),response_type:'code',scope:h.DRIVE_SCOPE,access_type:'offline',prompt:'select_account consent',state}))oauth.searchParams.set(key,value);
    return h.redirect(oauth.href,[h.cookie(h.COOKIE_STATE,state,600)]);
  }catch(e){return h.json(500,{error:h.normalizeError(e)});}
};
