'use strict';
const h=require('./_shared.cjs');
exports.handler=async(event)=>{
 if(!h.onlyGet(event))return h.json(405,{error:'Method not allowed'});
 const result=await h.activeSession(event);
 if(result.error)return h.json(200,{connected:false,reason:result.error});
 const s=result.session,headers=result.newCookie?{'Set-Cookie':result.newCookie}:{};
 return h.json(200,{connected:true,expires_at:s.expires_at,user:{id:s.user_id,email:s.email,name:s.name,role:s.role}},headers);
};
