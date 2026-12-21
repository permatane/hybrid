'use strict';
const crypto=require('node:crypto');
const h=require('./_shared.cjs');
const safeName=s=>String(s||'rivis-asset').replace(/[^a-zA-Z0-9._-]+/g,'_').slice(0,120);
exports.handler=async(event)=>{
 if(event.httpMethod!=='POST')return h.json(405,{error:'Method not allowed'});
 const origin=event.headers?.origin||event.headers?.Origin||'';
 if(origin!==h.baseUrl())return h.json(403,{error:'Invalid request origin'});
 const state=await h.activeSession(event);if(state.error)return h.json(401,{error:state.error});
 const headers=state.newCookie?{'Set-Cookie':state.newCookie}:{};
 try{
  const body=JSON.parse(event.body||'{}');
  const folderId=state.session.user?.drive_folder_id||process.env.RIVIS_DRIVE_FOLDER_ID||'';
  if(!h.validFileId(folderId))return h.json(500,{error:'Personal RIVIS Drive folder is not initialized'},headers);
  if(!h.validFileId(body.ideaId))return h.json(400,{error:'Invalid ideaId'},headers);
  const assetId=body.assetId&&/^[A-Za-z0-9_-]{1,128}$/.test(body.assetId)?body.assetId:'as_'+crypto.randomBytes(9).toString('hex');
  const mime=String(body.mimeType||'');
  const assetType=String(body.assetType||'reference');
  const rasterMime=['image/png','image/jpeg','image/webp','image/gif'].includes(mime);
  const svgReference=mime==='image/svg+xml'&&assetType==='reference';
  const fileExport=assetType==='export'&&['application/zip','text/csv','application/json'].includes(mime);
  if(!rasterMime&&!svgReference&&!fileExport)return h.json(415,{error:'Only PNG, JPEG, WEBP, or GIF images are accepted; SVG is supported for reference assets only; ZIP, CSV, and JSON are supported for export assets only'},headers);
  const size=Number(body.size);
  if(!Number.isSafeInteger(size)||size<1||size>100*1024*1024)return h.json(413,{error:'Asset size must be between 1 byte and 100 MB'},headers);
  const fileName=safeName(body.fileName||assetId+'.'+(mime.split('/')[1]||'png'));
  // Date is the main structure: every new asset (card master, reference,
  // scene, metadata/manifest export) lands in RIVIS CLOUD LIBRARY/YYYY-MM-DD/
  // with its exact original filename (no assetId_ prefix, no -cover rename),
  // matching the filename stem in the combined metadata.csv. The client
  // sends its local save date; the catalog JSON stays app-managed in root.
  const today=new Date().toISOString().slice(0,10);
  const dateFolder=body.dateFolder===undefined||body.dateFolder==='' ? today : String(body.dateFolder);
  if(!h.isDateFolderName(dateFolder))return h.json(400,{error:'Invalid dateFolder (expected YYYY-MM-DD)'},headers);
  let targetFolderId=folderId,dateFolderFallback=false;
  try{
   const q=`trashed = false and name = '${dateFolder}' and mimeType = 'application/vnd.google-apps.folder' and '${folderId}' in parents`;
   const lookup='https://www.googleapis.com/drive/v3/files?q='+encodeURIComponent(q)+'&fields='+encodeURIComponent('files(id,name,mimeType,parents)')+'&pageSize=5&supportsAllDrives=true&includeItemsFromAllDrives=true';
   const found=await fetch(lookup,{headers:{Authorization:'Bearer '+state.session.access_token}});
   const foundBody=found.ok?await found.json().catch(()=>({})):{} ;
   const existing=(foundBody.files||[]).find(x=>h.validFileId(x.id)&&(x.parents||[]).includes(folderId));
   if(existing)targetFolderId=existing.id;
   else{
    const created=await fetch('https://www.googleapis.com/drive/v3/files?fields=id,name,parents&supportsAllDrives=true',{method:'POST',headers:{Authorization:'Bearer '+state.session.access_token,'Content-Type':'application/json'},body:JSON.stringify({name:dateFolder,mimeType:'application/vnd.google-apps.folder',parents:[folderId],description:'RIVIS batch '+dateFolder+' · master gambar + metadata.csv + manifest (SVG final di subfolder svg/)'})});
    const createdBody=await created.json().catch(()=>({}));
    if(created.ok&&h.validFileId(createdBody.id))targetFolderId=createdBody.id;
    else dateFolderFallback=true; // drive.file may not allow a child of a pre-existing folder; exact-name root file is the fallback.
   }
  }catch(_){dateFolderFallback=true;}
  const folderInfo={dateFolder,dateFolderId:dateFolderFallback?undefined:targetFolderId,dateFolderFallback,exportFolderId:fileExport&&!dateFolderFallback?targetFolderId:undefined,exportFolderFallback:fileExport?dateFolderFallback:undefined};
  // Legacy asset with identical content (client fingerprint match): rename it
  // to the exact metadata filename and move it into the date folder instead
  // of uploading a duplicate. Ownership is verified before touching it.
  if(h.validFileId(String(body.existingDriveFileId||''))){
   try{
    const metaRes=await fetch('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(body.existingDriveFileId)+'?fields=id,name,mimeType,size,parents,description&supportsAllDrives=true',{headers:{Authorization:'Bearer '+state.session.access_token}});
    const meta=metaRes.ok?await metaRes.json().catch(()=>({})):{};
    const owned=String(meta.description||'').includes('RIVIS Cloud Asset · Idea '+body.ideaId+' ·')||String(meta.name||'').startsWith(assetId+'_');
    if(meta.id&&meta.mimeType===mime&&Number(meta.size)===size&&owned&&await h.isInsideLibrary(state.session.access_token,folderId,meta.parents)){
     const oldParents=(meta.parents||[]).filter(x=>x!==targetFolderId);
     const move=oldParents.length&&!dateFolderFallback?'&addParents='+encodeURIComponent(targetFolderId)+'&removeParents='+oldParents.map(encodeURIComponent).join(','):'';
     const patch=await fetch('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(meta.id)+'?supportsAllDrives=true&fields=id,name,mimeType,size,parents'+move,{method:'PATCH',headers:{Authorization:'Bearer '+state.session.access_token,'Content-Type':'application/json'},body:JSON.stringify({name:fileName})});
     if(patch.ok)return h.json(200,{ok:true,recovered:true,renamed:true,existingFileId:meta.id,assetId,ideaId:body.ideaId,fileName,mimeType:mime,size,
      assetType,sceneId:String(body.sceneId||''),width:Number(body.width)||null,height:Number(body.height)||null,megapixels:Number(body.megapixels)||null,version:Number(body.version)||1,sourceAssetId:String(body.sourceAssetId||''),...folderInfo},headers);
    }
   }catch(_){/* fall through to a fresh exact-name upload */}
  }
  const metadata={name:fileName,mimeType:mime,parents:[targetFolderId],description:fileExport?'RIVIS All Files export · '+dateFolder+' · metadata.csv + manifest':'RIVIS Cloud Asset · Idea '+body.ideaId+' · '+assetType};
  // Reuse a previously uploaded Drive file when indexing failed on an earlier attempt.
  // This requires a stable assetId derived from idea + type + image fingerprint.
  try {
   const q=`trashed = false and name = '${metadata.name}' and '${targetFolderId}' in parents`;
   const lookup='https://www.googleapis.com/drive/v3/files?q='+encodeURIComponent(q)+'&fields='+encodeURIComponent('files(id,name,mimeType,size,parents,description),nextPageToken')+'&pageSize=15&supportsAllDrives=true&includeItemsFromAllDrives=true';
   const lookupControl=new AbortController();const lookupTimer=setTimeout(()=>lookupControl.abort(),7000);
   let matches;try{matches=await fetch(lookup,{headers:{Authorization:'Bearer '+state.session.access_token},signal:lookupControl.signal});}finally{clearTimeout(lookupTimer);}
   if(matches.ok){
    const found=await matches.json();
    const match=(found.files||[]).find(x=>x.id&&x.name===metadata.name&&x.mimeType===mime&&Number(x.size)===size&&(x.parents||[]).includes(targetFolderId)&&(fileExport||String(x.description||'').includes('RIVIS Cloud Asset · Idea '+body.ideaId+' ·')));
    if(match)return h.json(200,{ok:true,recovered:true,existingFileId:match.id,assetId,ideaId:body.ideaId,fileName,mimeType:mime,size,
      assetType,sceneId:String(body.sceneId||''),width:Number(body.width)||null,height:Number(body.height)||null,megapixels:Number(body.megapixels)||null,version:Number(body.version)||1,sourceAssetId:String(body.sourceAssetId||''),...folderInfo},headers);
   }
  }catch(_){/* The lookup is optional; an inaccessible/missing index must not block a fresh upload. */}

  const url='https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,mimeType,webViewLink,size';
  const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),18000);
  let response;
  try{response=await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+state.session.access_token,'Content-Type':'application/json; charset=UTF-8','X-Upload-Content-Type':mime,'X-Upload-Content-Length':String(size)},body:JSON.stringify(metadata),signal:controller.signal});}
  finally{clearTimeout(timer);}
  const location=response.headers?.get?.('location')||response.headers?.get?.('Location')||'';
  if(!response.ok||!location){const error=await response.json().catch(()=>({}));return h.json(502,{error:'Could not start Google Drive resumable upload ('+response.status+'): '+(error.error?.message||'Google Drive did not return an upload session')},headers);}
  if(!/^https:\/\/www\.googleapis\.com\/upload\/drive\/v3\/files\?/.test(location))return h.json(502,{error:'Google Drive returned an unexpected upload session URL'},headers);
  return h.json(200,{ok:true,assetId,ideaId:body.ideaId,fileName,mimeType:mime,size,uploadUrl:location,assetType,sceneId:String(body.sceneId||''),width:Number(body.width)||null,height:Number(body.height)||null,megapixels:Number(body.megapixels)||null,version:Number(body.version)||1,sourceAssetId:String(body.sourceAssetId||''),...folderInfo},headers);
 }catch(error){const timeout=error?.name==='AbortError'||error?.name==='TimeoutError';return h.json(timeout?504:502,{error:timeout?'Google Drive resumable upload initialization timed out (18 s).':(error.message||'Drive upload initialization failed')},headers);}
};
