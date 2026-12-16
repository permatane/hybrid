'use strict';
const h=require('./_shared.cjs');
const emailValue=v=>String(v||'').trim().toLowerCase();
exports.handler=async(event)=>{
 if(!['GET','POST'].includes(event.httpMethod))return h.json(405,{error:'Method not allowed'});
 if(event.httpMethod==='POST'&&(event.headers?.origin||event.headers?.Origin||'')!==h.baseUrl())return h.json(403,{error:'Invalid request origin'});
 const auth=await h.activeSession(event);if(auth.error)return h.json(401,{error:auth.error});
 if(auth.session.role!=='admin')return h.json(403,{error:'Admin access required'});
 const db=process.env.RIVIS_DB;if(!db)return h.json(503,{error:'RIVIS account database is not configured'});
 try{
  if(event.httpMethod==='GET'){
   const [users,invites]=await Promise.all([db.prepare('SELECT id,email,display_name,role,status,created_at,updated_at FROM rivis_users ORDER BY created_at DESC').all(),db.prepare('SELECT email,role,status,invited_by,created_at,accepted_at FROM rivis_invitations ORDER BY created_at DESC').all()]);
   return h.json(200,{ok:true,users:users.results||[],invitations:invites.results||[]});
  }
  let body;try{body=JSON.parse(event.body||'{}');}catch(_){return h.json(400,{error:'Invalid JSON'});}
  const action=String(body.action||''),email=emailValue(body.email),now=new Date().toISOString();
  if(action==='invite'){
   if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return h.json(400,{error:'Invalid email'});
   const existing=await db.prepare('SELECT id FROM rivis_users WHERE email=?').bind(email).first();if(existing)return h.json(409,{error:'Email is already registered as a RIVIS user'});
   const role=body.role==='admin'?'admin':'user';
   await db.prepare("INSERT INTO rivis_invitations(email,role,status,invited_by,created_at) VALUES(?,?,'pending',?,?) ON CONFLICT(email) DO UPDATE SET role=excluded.role,status='pending',invited_by=excluded.invited_by,created_at=excluded.created_at,accepted_at=NULL").bind(email,role,auth.session.email,now).run();
   return h.json(200,{ok:true,invited:email,role});
  }
  if(action==='revoke-invite'){
   await db.prepare("UPDATE rivis_invitations SET status='revoked' WHERE email=? AND status='pending'").bind(email).run();return h.json(200,{ok:true});
  }
  if(action==='user-update'){
   const target=await db.prepare('SELECT id,email,role,status FROM rivis_users WHERE email=?').bind(email).first();if(!target)return h.json(404,{error:'User not found'});
   const role=body.role==='admin'?'admin':'user',status=body.status==='disabled'?'disabled':'active';
   if(target.email===auth.session.email&&(status==='disabled'||role!=='admin'))return h.json(400,{error:'Cannot disable or downgrade your own admin account'});
   if(target.role==='admin'&&(role!=='admin'||status!=='active')){const count=await db.prepare("SELECT COUNT(*) AS total FROM rivis_users WHERE role='admin' AND status='active'").first();if(Number(count?.total||0)<=1)return h.json(409,{error:'At least one active administrator must remain'});}
   await db.prepare('UPDATE rivis_users SET role=?,status=?,updated_at=? WHERE id=?').bind(role,status,now,target.id).run();return h.json(200,{ok:true,email,role,status});
  }
  return h.json(400,{error:'Unknown admin action'});
 }catch(e){console.error('RIVIS admin users:',e?.message||e);return h.json(500,{error:'Admin operation failed'});}
};
