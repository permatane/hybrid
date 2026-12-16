'use strict';
const h=require('./_shared.cjs');
exports.handler=async(event)=>{
 if(!h.onlyGet(event))return h.json(405,{error:'Method not allowed'});
 const storageConfigured=!!process.env.RIVIS_DB||h.validFileId(process.env.RIVIS_DRIVE_FOLDER_ID||'');
 return h.json(200,{gatewayVersion:'1.5.0',storageConfigured,multiUser:true,storageMode:'drive-json',storageLabel:'Personal RIVIS Drive JSON Gallery',origin:h.baseUrl()});
};
