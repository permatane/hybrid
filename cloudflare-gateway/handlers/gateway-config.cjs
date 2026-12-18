'use strict';
const h=require('./_shared.cjs');
exports.handler=async(event)=>{
 const cors={'Access-Control-Allow-Origin':'*','Vary':'Origin'};
 if(event.httpMethod==='OPTIONS')return h.json(204,{},cors);
 if(!h.onlyGet(event))return h.json(405,{error:'Method not allowed'},cors);
 const multiUserEnabled=process.env.RIVIS_MULTI_USER_ENABLED==='true'||!!process.env.RIVIS_DB;
 const adminConfigured=!!String(process.env.RIVIS_ADMIN_EMAIL||'').trim();
 const storageConfigured=multiUserEnabled?!!process.env.RIVIS_DB&&adminConfigured:h.validFileId(process.env.RIVIS_DRIVE_FOLDER_ID||'');
 let oauthConfigured=false;try{h.tokenEnv();h.sessionKey();oauthConfigured=true;}catch(_){}
 return h.json(200,{gatewayVersion:'1.6.7',canvasBridgeEnabled:true,oauthConfigured,storageConfigured,multiUserEnabled,adminConfigured,storageMode:'drive-json',storageLabel:'Personal Google Drive JSON Gallery',origin:h.baseUrl()},cors);
};
