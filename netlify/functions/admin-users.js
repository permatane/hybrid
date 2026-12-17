'use strict';
const h=require('./_shared.cjs');
const EMAIL=/^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const now=()=>new Date().toISOString();
exports.handler=async(event)=>{
 if(!['GET','POST'].includes(event.httpMethod))return h.json(405,{error:'Method not allowed'});
 if(event.httpMethod==='POST'&&(event.headers?.origin||event.headers?.Origin||'')!==h.baseUrl())return h.json(403,{error:'Origin not allowed'});
 const auth=await h.adminOnly(event);if(auth.error)return h.json(auth.error==='not_connected'?401:403,{error:auth.error});
 const db=h.database(),actor=auth.session.user.email,superAdmin=actor===String(process.env.RIVIS_ADMIN_EMAIL||'').trim().toLowerCase();
 try{
  if(event.httpMethod==='GET'){
   const [users,invitations]=await Promise.all([
    db.prepare('SELECT email,name,role,status,created_at,updated_at,last_seen_at FROM rivis_users ORDER BY created_at DESC').all(),
    db.prepare('SELECT email,status,invited_by,created_at,accepted_at FROM rivis_invitations ORDER BY created_at DESC').all()
   ]);
   return h.json(200,{ok:true,superAdmin,users:users.results||[],invitations:invitations.results||[]});
  }
  let body;try{body=JSON.parse(event.body||'{}');}catch(_){return h.json(400,{error:'Invalid JSON body'});}
  const action=String(body.action||''),email=h.normalizeEmail(body.email);
  if(!EMAIL.test(email))return h.json(400,{error:'A valid Gmail address is required.'});
  if(action==='invite'){
   if(email===String(process.env.RIVIS_ADMIN_EMAIL||'').trim().toLowerCase())return h.json(409,{error:'The bootstrap administrator is already authorized.'});
   const existing=await db.prepare('SELECT status FROM rivis_users WHERE email=?').bind(email).first();if(existing?.status==='active')return h.json(409,{error:'This account is already active.'});
   await db.prepare("INSERT INTO rivis_invitations(email,status,invited_by,created_at,updated_at,accepted_at) VALUES(?,'invited',?,?,?,NULL) ON CONFLICT(email) DO UPDATE SET status='invited',invited_by=excluded.invited_by,updated_at=excluded.updated_at,accepted_at=NULL").bind(email,actor,now(),now()).run();
   await db.prepare("UPDATE rivis_users SET status='disabled',updated_at=? WHERE email=? AND role!='admin'").bind(now(),email).run();
   return h.json(200,{ok:true,action,email,status:'invited'});
  }
  if(action==='revoke'){
   const target=await db.prepare('SELECT role FROM rivis_users WHERE email=?').bind(email).first();
   if(target?.role==='admin')return h.json(409,{error:'Administrator accounts cannot be revoked from this screen.'});
   await db.prepare("INSERT INTO rivis_invitations(email,status,invited_by,created_at,updated_at) VALUES(?,'revoked',?,?,?) ON CONFLICT(email) DO UPDATE SET status='revoked',updated_at=excluded.updated_at").bind(email,actor,now(),now()).run();
   await db.prepare("UPDATE rivis_users SET status='disabled',updated_at=? WHERE email=?").bind(now(),email).run();
   return h.json(200,{ok:true,action,email,status:'revoked'});
  }
  if(action==='status'){
   const status=body.status==='active'?'active':'disabled';
   const target=await db.prepare('SELECT role FROM rivis_users WHERE email=?').bind(email).first();
   if(!target)return h.json(404,{error:'User not found'});
   if(target.role==='admin'&&status==='disabled')return h.json(409,{error:'Administrator cannot be disabled from this screen.'});
   if(status==='active'&&target.role!=='admin'){
    const invite=await db.prepare("SELECT status FROM rivis_invitations WHERE email=?").bind(email).first();
    if(!invite||!['active','invited'].includes(invite.status))return h.json(403,{error:'A valid invitation is required before activation.'});
    await db.prepare("UPDATE rivis_invitations SET status='active',updated_at=? WHERE email=?").bind(now(),email).run();
   }
   await db.prepare('UPDATE rivis_users SET status=?,updated_at=? WHERE email=?').bind(status,now(),email).run();
   return h.json(200,{ok:true,action,email,status});
  }
  if(action==='role'){
   const role=body.role==='admin'?'admin':'user';
   if(role==='user'&&email===String(process.env.RIVIS_ADMIN_EMAIL||'').trim().toLowerCase())return h.json(409,{error:'The bootstrap administrator must remain an administrator.'});
   const target=await db.prepare('SELECT role,status FROM rivis_users WHERE email=?').bind(email).first();
   if(!target)return h.json(404,{error:'User not found'});
   if(target.role==='admin'&&role==='user'){
    const count=await db.prepare("SELECT COUNT(*) AS total FROM rivis_users WHERE role='admin' AND status='active'").first();
    if(Number(count?.total||0)<=1)return h.json(409,{error:'At least one active administrator must remain.'});
   }
   await db.prepare('UPDATE rivis_users SET role=?,updated_at=? WHERE email=?').bind(role,now(),email).run();
   return h.json(200,{ok:true,action,email,role});
  }
  return h.json(400,{error:'Unknown admin action'});
 }catch(error){console.error('RIVIS admin-users:',error?.message||error);return h.json(500,{error:'Account management operation failed.'});}
};
