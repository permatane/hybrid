'use strict';
const crypto=require('node:crypto');
const h=require('./_shared.cjs');
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const secret=()=>crypto.randomBytes(32).toString('base64url');
const valid=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{43}$/.test(s);
const validOrigin=s=>s==='null'||(typeof s==='string'&&/^https:\/\/[^/\s?#]+$/.test(s)&&s.length<=512);
const cors={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'Content-Type','Access-Control-Allow-Methods':'POST, OPTIONS','Cache-Control':'no-store'};
exports.handler=async event=>{
 const send=(code,data)=>h.json(code,data,cors);
 if(event.httpMethod==='OPTIONS')return send(204,{});
 if(event.httpMethod!=='POST')return send(405,{error:'Method not allowed'});
 let b;try{b=JSON.parse(event.body||'{}');}catch{return send(400,{error:'Invalid JSON'});}
 const origin=event.headers?.origin,now=Date.now(),db=h.database();
 if(b.action==='init'){
  if(origin!==h.baseUrl()||!validOrigin(b.origin)||!/^[a-f0-9]{64}$/.test(b.claimHash||''))return send(403,{error:'Invalid bootstrap'});
  const id=secret(),finish=secret();
  await db.prepare('DELETE FROM rivis_canvas_sessions WHERE (claimed_at IS NULL AND expires_at<=?) OR access_expires_at<=?').bind(now,now).run();
  await db.prepare('INSERT INTO rivis_canvas_sessions(relay_id,claim_hash,finish_hash,origin,expires_at) VALUES(?,?,?,?,?)').bind(id,b.claimHash,hash(finish),b.origin,now+600000).run();
  return send(200,{id,finish});
 }
 if(!valid(b.id))return send(400,{error:'Invalid relay'});
 const row=await db.prepare('SELECT * FROM rivis_canvas_sessions WHERE relay_id=?').bind(b.id).first();
 if(!row)return send(404,{error:'Login expired'});
 if(b.action==='cancel'){
  if(origin!==h.baseUrl()||!valid(b.finish)||hash(b.finish)!==row.finish_hash||row.sealed_session)return send(403,{error:'Invalid cancellation'});
  await db.prepare('DELETE FROM rivis_canvas_sessions WHERE relay_id=? AND sealed_session IS NULL').bind(b.id).run();
  return send(200,{ok:true});
 }
 if(b.action==='finish'){
  if(origin!==h.baseUrl()||!valid(b.finish)||hash(b.finish)!==row.finish_hash||row.expires_at<=now||row.sealed_session)return send(403,{error:'Invalid login approval'});
  const auth=await h.activeSession(event);
  if(auth.error)return send(401,{error:'Google session inactive'});
  if(b.email!==auth.session.user?.email)return send(409,{error:'Google account changed; restart login'});
  // A distinct revocable session prevents Canvas logout from revoking unrelated tabs.
  const session=await h.registerSession(auth.session),sealed=await h.seal(session);
  const expiry=Math.min(session.absolute_expires_at,now+30*24*3600000);
  const result=await db.prepare('UPDATE rivis_canvas_sessions SET sealed_session=?, session_id=?, access_expires_at=? WHERE relay_id=? AND sealed_session IS NULL AND expires_at>?').bind(sealed,session.session_id,expiry,b.id,now).run();
  if(result.meta.changes!==1){
   await db.prepare('DELETE FROM rivis_sessions WHERE session_id=?').bind(session.session_id).run();
   return send(409,{error:'Login already completed'});
  }
  return send(200,{ok:true,accessExpiresAt:expiry});
 }
 if(b.action==='claim'){
  if(!valid(b.claim)||hash(b.claim)!==row.claim_hash||origin!==row.origin)return send(403,{error:'Invalid Canvas credential'});
  if(row.expires_at<=now||row.access_expires_at&&row.access_expires_at<=now)return send(410,{error:'Login expired'});
  if(!row.sealed_session)return send(200,{ready:false});
  await db.prepare('UPDATE rivis_canvas_sessions SET claimed_at=? WHERE relay_id=? AND claimed_at IS NULL AND expires_at>?').bind(now,b.id,now).run();
  return send(200,{ready:true,accessExpiresAt:row.access_expires_at});
 }
 return send(400,{error:'Invalid action'});
};
