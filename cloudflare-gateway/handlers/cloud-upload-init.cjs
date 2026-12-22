'use strict';
const crypto=require('node:crypto');
const h=require('./_shared.cjs');
const safeName=s=>String(s||'rivis-asset').replace(/[^a-zA-Z0-9._-]+/g,'_').slice(0,120);
// Cloud filenames must match Download exactly: kode_nama (20 chars for a
// full title), raster and Kat-uploaded unedited SVG without -edt, metadata
// filename with -edt.svg (Bub adds -edt to the SVG after editing). Current
// clients send cardBaseFilename from the same getCardBaseFilename() used by
// Download. Older Canvas loaders instead sent a long concept slug such as
// modern-folk-hedgehog-...-cover.jpg and no folderPath; normalize that
// payload here so the master still lands in Card/ with the Download base.
// The card code is the last four alphanumeric ideaId chars, matching
// getCardUniqueCode() when no explicit shortCode was sent.
const CARD_BASE_RE=/^[a-z0-9]{4}_[a-z0-9_]{1,15}$/;
function slugToCardBase(ideaId,rawStem){
 const cleanId=String(ideaId||'').replace(/[^a-zA-Z0-9]/g,'');
 const code=(cleanId.length>=4?cleanId.slice(-4):'0000').toLowerCase();
 let stem=String(rawStem||'').toLowerCase()
  .replace(/^as_[a-z0-9]+_/,'')
  .replace(/-(?:cover|reference)$/,'')
  .replace(/[^a-z0-9]+/g,'_')
  .replace(/^_+|_+$/g,'');
 if(CARD_BASE_RE.test(stem))return stem;
 // A legacy name may already carry the code in front of a long slug.
 if(stem.startsWith(code+'_'))stem=stem.slice(code.length+1);
 return code+'_'+(stem.slice(0,15)||'stock_asset'.slice(0,15));
}
function normalizeCloudFileName(body,assetType,mime){
 const fallbackExt=mime==='image/jpeg'?'jpg':(mime.split('/')[1]||'png');
 const requested=safeName(body.fileName||'');
 const extMatch=requested.match(/\.([a-z0-9]+)$/i);
 const ext=(extMatch?extMatch[1]:fallbackExt).toLowerCase();
 const stem=extMatch?requested.slice(0,-extMatch[0].length):requested;
 const explicitBase=String(body.cardBaseFilename||'').toLowerCase();
 const base=CARD_BASE_RE.test(explicitBase)?explicitBase:slugToCardBase(body.ideaId,stem.replace(/_data$/i,''));
 if(assetType==='generated'&&!body.sceneId)return base+'.'+ext;
 if(assetType==='reference')return base+'-reference.'+ext;
 if(assetType==='cardfile'&&/_data\.json$/i.test(requested))return base+'_data.json';
 return requested||safeName(body.assetId+'.'+fallbackExt);
}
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
  const cardFile=assetType==='cardfile'&&['text/plain','text/csv','application/json'].includes(mime);
  if(!rasterMime&&!svgReference&&!fileExport&&!cardFile)return h.json(415,{error:'Only PNG, JPEG, WEBP, or GIF images are accepted; SVG is supported for reference assets only; ZIP, CSV, and JSON are supported for export assets only; TXT, CSV, and JSON are supported for card package files only'},headers);
  const size=Number(body.size);
  if(!Number.isSafeInteger(size)||size<1||size>100*1024*1024)return h.json(413,{error:'Asset size must be between 1 byte and 100 MB'},headers);
  const fileName=normalizeCloudFileName({...body,assetId},assetType,mime);
  // Date is the main structure, split by purpose:
  //   YYYY-MM-DD/Card/         extracted card packages, FLAT (unique code
  //                            master raster + prompt/blueprint/metadata)
  //   YYYY-MM-DD/Files/        combined metadata.csv + manifest
  //   YYYY-MM-DD/Files/asset/  final assets (not SVG-only going forward)
  // Exact Download filenames, no assetId_ prefix and no -cover suffix; the
  // raster and unedited SVG have no -edt, metadata uses -edt.svg.
  // Current clients send local save date + folderPath; both are normalized
  // above for older loaders. Catalog JSON stays app-managed in _system/.
  const today=new Date().toISOString().slice(0,10);
  const dateFolder=body.dateFolder===undefined||body.dateFolder==='' ? today : String(body.dateFolder);
  if(!h.isDateFolderName(dateFolder))return h.json(400,{error:'Invalid dateFolder (expected YYYY-MM-DD)'},headers);
  // Canonical structure is enforced server-side as well: card masters/data
  // always go to Card/, combined exports to Files/. Old loaders that omit
  // folderPath therefore no longer save masters flat in the date folder.
  const requestedPath=Array.isArray(body.folderPath)?body.folderPath.map(x=>String(x)):[];
  // Legacy clients asked for Files/svg/; normalize to Files/asset/ so new
  // finals never land in the old folder. Existing Files/svg/ contents stay
  // readable via isInsideLibrary (Gallery/GC/dedupe by Drive file ID).
  const rawPath=fileExport
   ?(requestedPath.length===2&&requestedPath[0]==='Files'&&(requestedPath[1]==='asset'||requestedPath[1]==='svg')?['Files','asset']:['Files'])
   :['Card'];
  const segmentOk=x=>/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(x)&&x!=='.'&&x!=='..';
  const pathOk=rawPath.length<=3&&rawPath.every(segmentOk)&&
   (rawPath.length===0||rawPath[0]==='Card'||rawPath[0]==='Files')&&
   (rawPath[0]!=='Files'||rawPath.length===1||(rawPath.length===2&&rawPath[1]==='asset'))&&
   (rawPath[0]!=='Card'||rawPath.length===1);
  if(!pathOk)return h.json(400,{error:'Invalid folderPath (expected Card or Files[/asset])'},headers);
  const folderPath=rawPath;
  const contentHash=/^[a-f0-9]{64}$/.test(String(body.contentHash||''))?String(body.contentHash):'';
  const auth={'Authorization':'Bearer '+state.session.access_token};
  // Deterministic canonical folder (oldest createdTime) with re-check
  // after create + duplicate consolidation; parallel batch uploads are
  // serialized per parent+name and cached within this request.
  const folderCache=new Map(),duplicateFolderWarnings=[];
  const findOrCreateFolder=(name,parentId,description,registryPath)=>
   h.resolveDriveFolder(state.session.access_token,name,parentId,description,{cache:folderCache,registryRootId:folderId,registryPath,
    onDuplicates:info=>{if(info.remaining)duplicateFolderWarnings.push(info);}});
  let targetFolderId=folderId,dateFolderFallback=false,canonicalDateFolderId='';
  try{
   // Serialize the whole date/Card/Files/asset resolution cross-isolate.
   // Without this, parallel upload-init requests can both observe an empty
   // Drive list (eventual consistency) and create same-named folders.
   targetFolderId=await h.withDriveFolderLease('folder:'+folderId+':'+dateFolder,async()=>{
    let cursor=await findOrCreateFolder(dateFolder,folderId,'RIVIS batch '+dateFolder+' · Card/ paket kartu terekstraksi + Files/ metadata gabungan',dateFolder);
    if(!cursor)return '';
    canonicalDateFolderId=cursor;
    let registryPath=dateFolder;
    for(const segment of folderPath){
     const desc=segment==='Card'?'RIVIS Card · ekstraksi semua card '+dateFolder:segment==='Files'?'RIVIS Files · metadata gabungan '+dateFolder+' (asset final di asset/)':'RIVIS '+folderPath.join('/')+' · '+dateFolder;
     registryPath+='/'+segment;
     cursor=await findOrCreateFolder(segment,cursor,desc,registryPath);
     if(!cursor)return '';
    }
    return cursor;
   });
   if(!targetFolderId){targetFolderId=folderId;dateFolderFallback=true;}
  }catch(error){
   if(String(error?.message||'').includes('DRIVE_FOLDER_QUEUE_WAIT'))
    return h.json(409,{error:'Folder Drive sedang disiapkan proses lain. Coba simpan lagi.'},headers);
   dateFolderFallback=true;
  }
  const folderInfo={dateFolder,folderPath,dateFolderId:dateFolderFallback?undefined:canonicalDateFolderId,targetFolderId:dateFolderFallback?undefined:targetFolderId,dateFolderFallback,exportFolderId:fileExport&&!dateFolderFallback?targetFolderId:undefined,exportFolderFallback:fileExport?dateFolderFallback:undefined,
   ...(duplicateFolderWarnings.length?{duplicateFolderWarnings}:{})};
  // Existing asset with identical content (client fingerprint match):
  // verify it in Drive, rename to the exact filename, untrash if GC or
  // cleanup trashed it while the catalog still referenced it, and move
  // it into the target folder instead of uploading a duplicate.
  // Ownership + mime + size are always verified; a trashed file is only
  // resurrected when its content hash also verifies (description
  // sha256 or Drive sha256Checksum), otherwise fall through to upload.
  if(h.validFileId(String(body.existingDriveFileId||''))){
   try{
    const metaRes=await fetch('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(body.existingDriveFileId)+'?fields=id,name,mimeType,size,parents,description,trashed,sha256Checksum&supportsAllDrives=true',{headers:{Authorization:'Bearer '+state.session.access_token}});
    const meta=metaRes.ok?await metaRes.json().catch(()=>({})):{};
    const owned=String(meta.description||'').includes('RIVIS Cloud Asset · Idea '+body.ideaId+' ·')||String(meta.description||'').includes('RIVIS Card Package · Idea '+body.ideaId+' ·')||String(meta.name||'').startsWith(assetId+'_');
    // Never dedupe across the edit marker: <base>.svg (unedited) and
    // <base>-edt.svg (edited by Bub) are distinct states, even when the
    // content hash happens to match.
    const markerStem=name=>String(name||'').toLowerCase().replace(/-edt\.svg$/i,'.svg');
    const markerMismatch=h.isFinalAssetSvgName(meta.name)&&h.isFinalAssetSvgName(fileName)&&
     markerStem(meta.name)===markerStem(fileName)&&String(meta.name).toLowerCase()!==fileName.toLowerCase();
    const descHash=(String(meta.description||'').match(/sha256:([a-f0-9]{64})/)||[])[1]||'';
    const hashOk=!contentHash||!descHash||descHash===contentHash;
    const trashedHashOk=Boolean(contentHash)&&(descHash===contentHash||String(meta.sha256Checksum||'')===contentHash);
    if(meta.id&&meta.mimeType===mime&&Number(meta.size)===size&&owned&&!markerMismatch&&hashOk&&(!meta.trashed||trashedHashOk)&&await h.isInsideLibrary(state.session.access_token,folderId,meta.parents)){
     const oldParents=(meta.parents||[]).filter(x=>x!==targetFolderId);
     const move=oldParents.length&&!dateFolderFallback?'&addParents='+encodeURIComponent(targetFolderId)+'&removeParents='+oldParents.map(encodeURIComponent).join(','):'';
     // Healthy file already exact-named in the target folder: verified
     // in place, no Drive write needed.
     const needsPatch=meta.trashed===true||meta.name!==fileName||Boolean(move);
     const patch=needsPatch?await fetch('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(meta.id)+'?supportsAllDrives=true&fields=id,name,mimeType,size,parents,trashed'+move,{method:'PATCH',headers:{Authorization:'Bearer '+state.session.access_token,'Content-Type':'application/json'},body:JSON.stringify({name:fileName,trashed:false})}):{ok:true,json:async()=>({trashed:false})};
     const patched=patch.ok?await patch.json().catch(()=>({})):{};
     if(patch.ok&&patched.trashed!==true)return h.json(200,{ok:true,recovered:true,renamed:true,existingFileId:meta.id,assetId,ideaId:body.ideaId,fileName,mimeType:mime,size,
      assetType,sceneId:String(body.sceneId||''),width:Number(body.width)||null,height:Number(body.height)||null,megapixels:Number(body.megapixels)||null,version:Number(body.version)||1,sourceAssetId:String(body.sourceAssetId||''),...folderInfo},headers);
    }
   }catch(_){/* fall through to a fresh exact-name upload */}
  }
  const ownerDesc=fileExport?'RIVIS All Files export · '+dateFolder+' · metadata.csv + manifest':cardFile?'RIVIS Card Package · Idea '+body.ideaId+' · '+assetType:'RIVIS Cloud Asset · Idea '+body.ideaId+' · '+assetType;
  const metadata={name:fileName,mimeType:mime,parents:[targetFolderId],description:ownerDesc+(contentHash?' · sha256:'+contentHash:'')};
  // Reuse a previously uploaded Drive file when indexing failed on an earlier attempt.
  // This requires a stable assetId derived from idea + type + image fingerprint.
  try {
   const q=`trashed = false and name = '${metadata.name}' and '${targetFolderId}' in parents`;
   const lookup='https://www.googleapis.com/drive/v3/files?q='+encodeURIComponent(q)+'&fields='+encodeURIComponent('files(id,name,mimeType,size,parents,description),nextPageToken')+'&pageSize=15&supportsAllDrives=true&includeItemsFromAllDrives=true';
   const lookupControl=new AbortController();const lookupTimer=setTimeout(()=>lookupControl.abort(),7000);
   let matches;try{matches=await fetch(lookup,{headers:{Authorization:'Bearer '+state.session.access_token},signal:lookupControl.signal});}finally{clearTimeout(lookupTimer);}
   if(matches.ok){
    const found=await matches.json();
    const ownedBy=x=>fileExport?String(x.description||'').includes('RIVIS All Files export · '+dateFolder+' ·'):(String(x.description||'').includes('RIVIS Cloud Asset · Idea '+body.ideaId+' ·')||String(x.description||'').includes('RIVIS Card Package · Idea '+body.ideaId+' ·'));
    const sameName=(found.files||[]).filter(x=>x.id&&x.name===metadata.name&&x.mimeType===mime&&(x.parents||[]).includes(targetFolderId)&&ownedBy(x));
    const identical=sameName.find(x=>Number(x.size)===size&&(!contentHash||String(x.description||'').includes('sha256:'+contentHash)));
    if(identical)return h.json(200,{ok:true,recovered:true,existingFileId:identical.id,assetId,ideaId:body.ideaId,fileName,mimeType:mime,size,
      assetType,sceneId:String(body.sceneId||''),width:Number(body.width)||null,height:Number(body.height)||null,megapixels:Number(body.megapixels)||null,version:Number(body.version)||1,sourceAssetId:String(body.sourceAssetId||''),...folderInfo},headers);
    // Same owned name, changed content: update that Drive file in place via
    // a resumable media session instead of creating a duplicate name.
    if(sameName.length){
     const upd=await fetch('https://www.googleapis.com/upload/drive/v3/files/'+encodeURIComponent(sameName[0].id)+'?uploadType=resumable&supportsAllDrives=true&fields=id,name,mimeType,webViewLink,size',{method:'PATCH',headers:{...auth,'Content-Type':'application/json; charset=UTF-8','X-Upload-Content-Type':mime,'X-Upload-Content-Length':String(size)},body:JSON.stringify({name:fileName,description:metadata.description})});
     const updLocation=upd.headers?.get?.('location')||upd.headers?.get?.('Location')||'';
     if(upd.ok&&/^https:\/\/www\.googleapis\.com\/upload\/drive\/v3\/files\?/.test(updLocation))
      return h.json(200,{ok:true,updateFileId:sameName[0].id,assetId,ideaId:body.ideaId,fileName,mimeType:mime,size,uploadUrl:updLocation,assetType,sceneId:String(body.sceneId||''),width:Number(body.width)||null,height:Number(body.height)||null,megapixels:Number(body.megapixels)||null,version:Number(body.version)||1,sourceAssetId:String(body.sourceAssetId||''),...folderInfo},headers);
    }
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
