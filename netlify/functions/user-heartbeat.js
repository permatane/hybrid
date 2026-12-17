'use strict';
const h=require('./_shared.cjs');
exports.handler=async(event)=>{
 if(event.httpMethod!=='POST')return h.json(405,{error:'Method not allowed'});
 if((event.headers?.origin||event.headers?.Origin||'')!==h.baseUrl())return h.json(403,{error:'Origin not allowed'});
 try{
  const auth=await h.activeSession(event);
  if(auth.error)return h.json(auth.error==='not_connected'?401:403,{error:auth.error});
  const email=h.normalizeEmail(auth.session.user?.email||auth.session.email);
  if(!email)return h.json(401,{error:'not_connected'});
  const timestamp=new Date().toISOString();
  await h.database().prepare("UPDATE rivis_users SET last_seen_at=?,updated_at=? WHERE email=? AND status='active'").bind(timestamp,timestamp,email).run();
  const headers=auth.newCookie?{'Set-Cookie':auth.newCookie}:{};
  return h.json(200,{ok:true,last_seen_at:timestamp},headers);
 }catch(error){
  console.error('RIVIS user-heartbeat:',error?.message||error);
  return h.json(500,{error:'Activity update failed.'});
 }
};
