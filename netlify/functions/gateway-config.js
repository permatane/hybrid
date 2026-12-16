'use strict';
const h=require('./_shared.cjs');
exports.handler=async(event)=>{
 if(!h.onlyGet(event))return h.json(405,{error:'Method not allowed'});
 const multiUserEnabled=process.env.RIVIS_MULTI_USER_ENABLED==='true'||!!process.env.RIVIS_DB;
 const storageConfigured=multiUserEnabled?!!process.env.RIVIS_DB:h.validFileId(process.env.RIVIS_DRIVE_FOLDER_ID||'');
 return h.json(200,{gatewayVersion:'1.5.0',storageConfigured,multiUserEnabled,storageMode:'drive-json',storageLabel:'Personal Google Drive JSON Gallery',origin:h.baseUrl()});
};
