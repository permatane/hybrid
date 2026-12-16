'use strict';
const crypto=require('node:crypto');
const h=require('./_shared.cjs');
const fail=(reason)=>h.redirect(h.baseUrl()+'/rivis-cloud/?auth=failed&reason='+encodeURIComponent(reason),[h.cookie(h.COOKIE_STATE,'',0)]);
exports.handler=async(event)=>{
 if(!h.onlyGet(event))return h.json(405,{error:'Method not allowed'});
 try{
  if(event.queryStringParameters?.error)return fail('google_denied');
  const state=event.queryStringParameters?.state,saved=h.parseCookie(event,h.COOKIE_STATE),code=event.queryStringParameters?.code;
  if(typeof state!=='string'||!saved||!code)return fail('state_missing');
  const a=Buffer.from(state),b=Buffer.from(saved);if(a.length!==b.length||!crypto.timingSafeEqual(a,b))return fail('state_mismatch');
  const {clientId,clientSecret}=h.tokenEnv();
  const tokens=await h.googleToken({client_id:clientId,client_secret:clientSecret,redirect_uri:h.redirectUri(),code,grant_type:'authorization_code'});
  if(!tokens.access_token)return fail('no_access_token');
  const about=await fetch('https://www.googleapis.com/oauth2/v2/userinfo?alt=json',{headers:{Authorization:'Bearer '+tokens.access_token},cache:'no-store'});
  if(!about.ok)return fail('identity_unavailable');
  const profile=await about.json(),email=String(profile.email||'').trim().toLowerCase();
  if(!email||profile.verified_email!==true)return fail('email_unverified');
  const db=process.env.RIVIS_DB;if(!db)return fail('account_registry_unavailable');
  const now=new Date().toISOString(),admins=new Set(String(process.env.RIVIS_ADMIN_EMAILS||'').toLowerCase().split(/[,;\s]+/).filter(Boolean));
  if(admins.has(email)){
   await db.prepare("INSERT INTO rivis_users(id,email,display_name,google_sub,role,status,created_at,updated_at) VALUES(?,?,?,?, 'admin','active',?,?) ON CONFLICT(email) DO UPDATE SET role='admin',status='active',display_name=excluded.display_name,google_sub=excluded.google_sub,updated_at=excluded.updated_at")
    .bind(crypto.randomUUID(),email,String(profile.name||''),String(profile.id||''),now,now).run();
  }
  let user=await db.prepare('SELECT id,email,display_name,role,status,drive_folder_id,legacy_migration_enabled FROM rivis_users WHERE email=?').bind(email).first();
  if(!user){
   const invite=await db.prepare("SELECT role FROM rivis_invitations WHERE email=? AND status='pending'").bind(email).first();
   if(!invite)return fail('not_invited');
   const uid=crypto.randomUUID();
   await db.prepare("INSERT INTO rivis_users(id,email,display_name,google_sub,role,status,created_at,updated_at) VALUES(?,?,?,?,?,'active',?,?)").bind(uid,email,String(profile.name||''),String(profile.id||''),invite.role,now,now).run();
   await db.prepare("UPDATE rivis_invitations SET status='accepted',accepted_at=? WHERE email=? AND status='pending'").bind(now,email).run();
   user={id:uid,email,display_name:String(profile.name||''),role:invite.role,status:'active'};
  }
  if(user.status!=='active')return fail('account_disabled');
  let driveFolderId=String(user.drive_folder_id||''),legacyMigrationEnabled=Number(user.legacy_migration_enabled)===1;
  if(!h.validFileId(driveFolderId)){
   const legacyFolder=String(process.env.RIVIS_DRIVE_FOLDER_ID||'');
   if(user.role==='admin'&&h.validFileId(legacyFolder)){
    const legacyCheck=await fetch('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(legacyFolder)+'?fields=id,name,mimeType,capabilities(canAddChildren)',{headers:{Authorization:'Bearer '+tokens.access_token},cache:'no-store'});
    const legacyInfo=await legacyCheck.json().catch(()=>({}));
    if(legacyCheck.ok&&legacyInfo.mimeType==='application/vnd.google-apps.folder'&&legacyInfo.capabilities?.canAddChildren!==false){driveFolderId=legacyInfo.id;legacyMigrationEnabled=true;}
   }
   if(!h.validFileId(driveFolderId)){
    const created=await fetch('https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType',{method:'POST',headers:{Authorization:'Bearer '+tokens.access_token,'Content-Type':'application/json'},body:JSON.stringify({name:'RIVIS CLOUD LIBRARY',mimeType:'application/vnd.google-apps.folder',description:'Private RIVIS Cloud Gallery for '+email}),cache:'no-store'});
    const folder=await created.json().catch(()=>({}));
    if(!created.ok||!h.validFileId(folder.id)||folder.mimeType!=='application/vnd.google-apps.folder')return fail('drive_folder_create_failed');
    driveFolderId=folder.id;legacyMigrationEnabled=false;
   }
   await db.prepare('UPDATE rivis_users SET drive_folder_id=?,legacy_migration_enabled=?,updated_at=? WHERE id=?').bind(driveFolderId,legacyMigrationEnabled?1:0,now,user.id).run();
  }
  const session={access_token:tokens.access_token,refresh_token:tokens.refresh_token||'',expires_at:Date.now()+(Number(tokens.expires_in)||3600)*1000,user_id:user.id,email:user.email,name:user.display_name||profile.name||'',role:user.role,google_sub:String(profile.id||''),drive_folder_id:driveFolderId,legacy_migration_enabled:legacyMigrationEnabled};
  const savedSession=await h.sessionCookie(session);
  return h.redirect(h.baseUrl()+'/rivis-cloud/?auth=connected',[h.cookie(h.COOKIE_STATE,'',0),savedSession]);
 }catch(e){console.error('RIVIS multi-user OAuth callback:',e?.message||e);return fail('callback_error');}
};
