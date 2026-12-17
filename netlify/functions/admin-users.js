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
   const users=await db.prepare('SELECT email,name,role,status,created_at,updated_at,last_seen_at FROM rivis_users ORDER BY created_at DESC').all();
   return h.json(200,{ok:true,superAdmin,users:users.results||[]});
  }
  let body;try{body=JSON.parse(event.body||'{}');}catch(_){return h.json(400,{error:'Invalid JSON body'});}
  const action=String(body.action||''),email=h.normalizeEmail(body.email);
  if(!EMAIL.test(email))return h.json(400,{error:'A valid Gmail address is required.'});
  if(action==='add') {
   if(!email.endsWith('@gmail.com'))return h.json(400,{error:'Gunakan alamat Gmail (@gmail.com).'});
   if(email===String(process.env.RIVIS_ADMIN_EMAIL||'').trim().toLowerCase())return h.json(409,{error:'Akun Super Admin sudah terdaftar.'});
   const existing=await db.prepare('SELECT role,status FROM rivis_users WHERE email=?').bind(email).first();
   if(existing?.status==='active')return h.json(409,{error:'Akun ini sudah aktif.'});
   await db.prepare("INSERT INTO rivis_users(email,name,role,status,drive_folder_id,created_at,updated_at) VALUES(?,'','user','active',NULL,?,?) ON CONFLICT(email) DO UPDATE SET status='active',updated_at=excluded.updated_at").bind(email,now(),now()).run();
   return h.json(200,{ok:true,action,email,status:'active'});
  }
  if(action==='delete'){
   const owner=String(process.env.RIVIS_ADMIN_EMAIL||'').trim().toLowerCase();
   if(email===actor||email===owner)return h.json(409,{error:'Akun sendiri dan admin utama tidak dapat dihapus.'});
   const target=await db.prepare('SELECT role FROM rivis_users WHERE email=?').bind(email).first();
   if(!target)return h.json(404,{error:'Pengguna tidak ditemukan.'});
   if(target.role!=='user')return h.json(409,{error:'Akun admin tidak dapat dihapus.'});
   // Revoke legacy access in the same D1 transaction so OAuth cannot restore the account.
   const [,removed]=await db.batch([
    db.prepare("UPDATE rivis_invitations SET status='revoked',updated_at=? WHERE email=? AND EXISTS (SELECT 1 FROM rivis_users WHERE email=? AND role='user')").bind(now(),email,email),
    db.prepare("DELETE FROM rivis_users WHERE email=? AND role='user'").bind(email)
   ]);
   if(removed.meta.changes!==1)return h.json(409,{error:'Akun berubah. Muat ulang daftar pengguna.'});
   return h.json(200,{ok:true,action,email});
  }
  if(action==='revoke'){
   const target=await db.prepare('SELECT role FROM rivis_users WHERE email=?').bind(email).first();
   if(target?.role==='admin')return h.json(409,{error:'Administrator accounts cannot be revoked from this screen.'});
   // Access is controlled by rivis_users; legacy invitation rows are no longer used.
   await db.prepare("UPDATE rivis_users SET status='disabled',updated_at=? WHERE email=?").bind(now(),email).run();
   return h.json(200,{ok:true,action,email,status:'revoked'});
  }
  if(action==='status'){
   const status=body.status==='active'?'active':'disabled';
   const target=await db.prepare('SELECT role FROM rivis_users WHERE email=?').bind(email).first();
   if(!target)return h.json(404,{error:'User not found'});
   if(target.role==='admin'&&status==='disabled')return h.json(409,{error:'Administrator cannot be disabled from this screen.'});
   // Reactivation is controlled directly by the account status; no invitation is required.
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
