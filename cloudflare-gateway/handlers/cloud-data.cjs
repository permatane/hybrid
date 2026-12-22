'use strict';
const crypto = require('node:crypto');
const h = require('./_shared.cjs');
const SPREADSHEET_ID = () => process.env.RIVIS_SPREADSHEET_ID || '';
const HEADERS = {
  IDEAS: ['Idea ID','Card Code','Title','Production Type','Data Type','Category','Subcategory','Visual Style','Asset Type','Color Palette','Target Buyer','Design Need','Commercial Value Score','Status','Created At','Updated At','Parent Idea ID','Drive Folder ID','Cover Asset ID','Active Prompt ID','Notes'],
  PROMPTS: ['Prompt ID','Idea ID','Prompt Type','Version','Simple Prompt','Visual Prompt','Final Prompt','Reference Asset ID','Active Version','Created At','Updated At','Notes'],
  ASSETS: ['Asset ID','Idea ID','Scene ID','Asset Type','Drive File ID','File Name','MIME Type','Format','Width px','Height px','Megapixels','File Size Bytes','Version','Is Active','Created At','Source Asset ID'],
  GROUPS: ['Group ID','Idea ID','Group Type','Group Title','Series Bible','Continuity Lock','Visual Style','Color Palette','Character Description','Location','Scene Count','Created At','Updated At'],
  'GROUP ITEMS': ['Item ID','Group ID','Idea ID','Sequence','Scene ID','Scene Title','Scene Action','Prompt ID','Active Asset ID','Generation Status','Created At','Updated At'],
  'GENERATION LOG': ['Run ID','Idea ID','Scene ID','Prompt ID','Prompt Version','AI Provider','Model','Resolution','Aspect Ratio','Generation Date','Status','Output Asset ID','Error Message']
};
const now = () => new Date().toISOString();
const id = prefix => prefix + '_' + crypto.randomBytes(9).toString('hex');
function parseBody(event) { try { return JSON.parse(event.body || '{}'); } catch (_) { return null; } }
function sheetId() { const value = SPREADSHEET_ID(); if (!h.validFileId(value)) throw new Error('RIVIS_SPREADSHEET_ID is not configured'); return value; }
function range(tab, rows='A:Z') { return "'" + tab.replace(/'/g,"''") + "'!" + rows; }
function columnName(number) {
  let n=number,out='';
  while(n>0){const r=(n-1)%26;out=String.fromCharCode(65+r)+out;n=Math.floor((n-1)/26);}
  return out;
}
function googleFailure(label, result) {
  const status = result.response?.status || 'unknown';
  const error = result.data?.error || result.data || {};
  const detail = error.message || error.error_description || result.data?.raw || 'Google Sheets API returned an empty error response';
  const reason = error.status && error.status !== String(status) ? ' · ' + error.status : '';
  return new Error(label + ' (' + status + reason + '): ' + String(detail).slice(0, 1200));
}
async function google(event, url, options={}) {
  const state = await h.activeSession(event);
  if (state.error) return { error: state.error };
  const response = await fetch(url, { ...options, headers: { Authorization: 'Bearer ' + state.session.access_token, ...(options.headers||{}) } });
  const text = await response.text(); let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch (_) { data = { raw: text.slice(0,500) }; }
  return { response, data, newCookie: state.newCookie };
}
async function values(event, tab, method='GET', rowValues=null, rowNumber=null) {
  const id = sheetId();
  const baseWidth = HEADERS[tab]?.length || 26;
  const width = Math.max(baseWidth + (!rowValues && !rowNumber ? 1 : 0), rowValues?.length || 0);
  const lastColumn = columnName(width);
  const r = rowNumber ? range(tab, `A${rowNumber}:${lastColumn}${rowNumber}`) : range(tab, `A:${lastColumn}`);
  const url = 'https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(id) + '/values/' + encodeURIComponent(r) + (method==='POST' ? ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS' : method==='PUT' ? '?valueInputOption=RAW' : '');
  const options = { method: method==='GET'?'GET':method==='POST'?'POST':'PUT' };
  if (rowValues) { options.headers={'Content-Type':'application/json'}; options.body=JSON.stringify({majorDimension:'ROWS',values:[rowValues]}); }
  return google(event,url,options);
}
async function rows(event, tab) {
  const result=await values(event,tab);
  if(result.error) throw new Error(result.error);
  if(!result.response.ok) throw googleFailure('Sheets read failed', result);
  const data = result.data.values || [];
  const expected = HEADERS[tab];
  // Repair rows written by Gateway 1.3.0 with a one-column right shift.
  // A valid record always has its primary ID in column A; a blank A plus ID in B
  // is the exact legacy pattern produced by the previous B:Z write range.
  if (expected && data[0]?.[0] === expected[0]) {
    for (let i = 1; i < data.length; i++) {
      const row = data[i] || [];
      if (String(row[0] || '').trim() !== '' || !/^[A-Za-z0-9_-]{1,128}$/.test(String(row[1] || ''))) continue;
      const repaired = row.slice(1, expected.length + 1);
      while (repaired.length < expected.length) repaired.push('');
      const write = await values(event, tab, 'PUT', [...repaired, ''], i + 1);
      if (write.error) throw new Error(write.error);
      if (!write.response.ok) throw googleFailure('Legacy shifted row repair failed in ' + tab, write);
      data[i] = repaired;
    }
  }
  return data;
}

async function rowsMany(event,tabs){
 const spreadsheet=sheetId(),query=tabs.map(tab=>'ranges='+encodeURIComponent(range(tab))).join('&');
 const result=await google(event,'https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(spreadsheet)+'/values:batchGet?'+query);
 if(result.error)throw new Error(result.error);
 if(!result.response.ok)throw googleFailure('Sheets batch read failed',result);
 const valueRanges=result.data.valueRanges||[],output={};
 for(let index=0;index<tabs.length;index++){
  const tab=tabs[index],data=valueRanges[index]?.values||[],expected=HEADERS[tab];
  if(expected&&data[0]?.[0]===expected[0])for(let i=1;i<data.length;i++){
   const row=data[i]||[];
   if(String(row[0]||'').trim()!==''||!/^[A-Za-z0-9_-]{1,128}$/.test(String(row[1]||'')))continue;
   const repaired=row.slice(1,expected.length+1);while(repaired.length<expected.length)repaired.push('');
   const write=await values(event,tab,'PUT',[...repaired,''],i+1);
   if(write.error)throw new Error(write.error);
   if(!write.response.ok)throw googleFailure('Legacy shifted row repair failed in '+tab,write);
   data[i]=repaired;
  }
  output[tab]=data;
 }
 return output;
}
async function batchUpsert(event,tables){
 const tabs=Object.keys(tables).filter(tab=>HEADERS[tab]&&Array.isArray(tables[tab])&&tables[tab].length);
 if(!tabs.length)return {};
 const current=await rowsMany(event,tabs),data=[],result={};
 for(const tab of tabs){
  const existing=current[tab]||[],expected=HEADERS[tab].length,lastColumn=columnName(expected),rowIndex=new Map();
  for(let i=1;i<existing.length;i++){const key=String(existing[i]?.[0]||'');if(key)rowIndex.set(key,i+1);}
  const updates=new Map(),appends=new Map();
  for(const source of tables[tab]){
   const key=text(source?.[0],128);if(!key)throw new Error('Missing primary key in '+tab);
   const clean=source.slice(0,expected);while(clean.length<expected)clean.push('');
   const index=rowIndex.get(key);if(index)updates.set(index,clean);else appends.set(key,clean);
  }
  for(const [rowNumber,row] of updates)data.push({range:range(tab,'A'+rowNumber+':'+lastColumn+rowNumber),majorDimension:'ROWS',values:[row]});
  if(appends.size){
   const start=Math.max(1,existing.length)+1,rowsToAppend=[...appends.values()];
   data.push({range:range(tab,'A'+start+':'+lastColumn+(start+rowsToAppend.length-1)),majorDimension:'ROWS',values:rowsToAppend});
  }
  result[tab]={created:appends.size,updated:updates.size};
 }
 if(data.length){
  const write=await google(event,'https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(sheetId())+'/values:batchUpdate?valueInputOption=RAW',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({valueInputOption:'RAW',data})});
  if(write.error)throw new Error(write.error);
  if(!write.response.ok)throw googleFailure('Sheets batch update failed',write);
 }
 return result;
}

async function upsert(event, tab, key, row) {
  const existing=await rows(event,tab);
  const index=existing.findIndex((r,i)=>i>0 && String(r[0]||'')===String(key));
  const expected=HEADERS[tab].length;
  const clean=row.slice(0,expected);
  while(clean.length<expected)clean.push('');
  if(index>0){
    const result=await values(event,tab,'PUT',clean,index+1);
    if(result.error)throw new Error(result.error);
    if(!result.response.ok)throw googleFailure('Sheets update failed', result);
    return 'updated';
  }
  const result=await values(event,tab,'POST',clean);
  if(result.error)throw new Error(result.error);
  if(!result.response.ok)throw googleFailure('Sheets append failed', result);
  return 'created';
}
function jsonObject(value) { if(typeof value==='object' && value!==null)return value; if(typeof value==='string'){try{return JSON.parse(value);}catch(_){}} return {}; }
function text(v,max=30000) { if(v===undefined||v===null)return ''; return String(v).slice(0,max); }
function ideaRow(idea) {
  const created=idea.createdAt||now(),updated=now();
  const notes=JSON.stringify(idea);
  return [text(idea.ideaId,128),text(idea.cardCode||idea.uniqueCode||idea.ideaId,128),text(idea.conceptName||idea.title||idea.name,500),text(idea.productionType,100),text(idea.dataType,100),text(idea.category,200),text(idea.subcategory,200),text(idea.visualStyle||idea.style,300),text(idea.assetType,200),text(Array.isArray(idea.colorPalette)?idea.colorPalette.join(', '):idea.colorPalette,2000),text(idea.targetBuyer,1000),text(idea.designNeed,1000),text(idea.commercialValueScore??idea.score,40),text(idea.status||'Saved',80),created,updated,text(idea.parentIdeaId,128),text(idea.driveFolderId,128),text(idea.coverAssetId,128),text(idea.activePromptId,128),notes];
}
function promptRow(idea,prompt) {
  const p={...idea,...prompt};
  return [text(p.promptId||id('pr'),128),text(idea.ideaId,128),text(p.promptType||idea.productionType||'single',100),text(p.version||1,40),text(p.simplePrompt||idea.simplePrompt,30000),text(p.visualPrompt||idea.visualPrompt||idea.imagePrompt,30000),text(p.finalPrompt||p.finalGenerationPrompt||idea.finalGenerationPrompt||idea.finalPrompt,30000),text(p.referenceAssetId||idea.referenceAssetId,128),String(p.activeVersion??true),text(p.createdAt||now(),80),now(),JSON.stringify(prompt)];
}
function assetRow(asset,ideaId) { return [text(asset.assetId||id('as'),128),text(ideaId,128),text(asset.sceneId,128),text(asset.assetType||'reference',80),text(asset.driveFileId,128),text(asset.fileName,500),text(asset.mimeType,120),text(asset.format,40),text(asset.width,30),text(asset.height,30),text(asset.megapixels,30),text(asset.fileSizeBytes,40),text(asset.version||1,30),String(asset.isActive??true),text(asset.createdAt||now(),80),text(asset.sourceAssetId,128)]; }
function groupRow(g,ideaId){return [text(g.groupId||id('gp'),128),text(ideaId,128),text(g.groupType||'collection',80),text(g.groupTitle||g.title,500),text(g.seriesBible,10000),text(g.continuityLock,10000),text(g.visualStyle,300),text(g.colorPalette,2000),text(g.characterDescription,5000),text(g.location,2000),text(g.sceneCount,30),text(g.createdAt||now(),80),now()];}
function itemRow(x,ideaId,groupId){return [text(x.itemId||id('it'),128),text(x.groupId||groupId,128),text(ideaId,128),text(x.sequence,30),text(x.sceneId,128),text(x.sceneTitle,500),text(x.sceneAction,5000),text(x.promptId,128),text(x.activeAssetId,128),text(x.generationStatus||'saved',80),text(x.createdAt||now(),80),now()];}
function logRow(x,ideaId){return [text(x.runId||id('run'),128),text(ideaId,128),text(x.sceneId,128),text(x.promptId,128),text(x.promptVersion,40),text(x.aiProvider,100),text(x.model,200),text(x.resolution,50),text(x.aspectRatio,40),text(x.generationDate||now(),80),text(x.status,80),text(x.outputAssetId,128),text(x.errorMessage,2000)];}
function parseIdeaRow(r){const note=jsonObject(r[20]);return {...note,ideaId:r[0],cardCode:r[1],conceptName:r[2],productionType:r[3],dataType:r[4],category:r[5],subcategory:r[6],visualStyle:r[7],assetType:r[8],colorPalette:r[9],targetBuyer:r[10],designNeed:r[11],commercialValueScore:r[12],status:r[13],createdAt:r[14],updatedAt:r[15],parentIdeaId:r[16],driveFolderId:r[17],coverAssetId:r[18],activePromptId:r[19]};}
async function listIdeas(event){
 const loaded=await rowsMany(event,['IDEAS','ASSETS']);
 const data=loaded.IDEAS||[],assetRows=loaded.ASSETS||[];
 const assets=assetRows.slice(1).filter(r=>r[0]&&r[1]).map(r=>({assetId:r[0],ideaId:r[1],sceneId:r[2]||'',assetType:r[3]||'reference',driveFileId:r[4]||'',fileName:r[5]||'',mimeType:r[6]||'',format:r[7]||'',width:r[8]||'',height:r[9]||'',megapixels:r[10]||'',fileSizeBytes:r[11]||'',version:r[12]||1,isActive:r[13]??'true',createdAt:r[14]||'',sourceAssetId:r[15]||''}));
 return data.slice(1).filter(r=>r[0]&&!['deleted','archived'].includes(String(r[13]||'').trim().toLowerCase())).map(row=>{
  const idea=parseIdeaRow(row),linked=assets.filter(a=>String(a.ideaId)===String(idea.ideaId));
  idea.cloudAssets=linked;
  const cover=linked.find(a=>a.assetType==='generated'&&!a.sceneId&&String(a.isActive).toLowerCase()!=='false')||linked.find(a=>a.assetType==='generated'&&String(a.isActive).toLowerCase()!=='false');
  if(cover){idea.coverAssetId=idea.coverAssetId||cover.assetId;idea.cloudAssetRefs={...(idea.cloudAssetRefs||{}),cover:idea.cloudAssetRefs?.cover||cover};}
  return idea;
 }).sort((a,b)=>String(b.updatedAt).localeCompare(String(a.updatedAt)));
}
async function loadIdea(event,ideaId,mode='library'){
 const names=mode==='explore'?['IDEAS','PROMPTS','ASSETS']:['IDEAS','PROMPTS','ASSETS','GROUPS','GROUP ITEMS','GENERATION LOG'];
 const loaded=await rowsMany(event,names);
 const ideas=loaded.IDEAS||[],prompts=loaded.PROMPTS||[],assets=loaded.ASSETS||[],groups=loaded.GROUPS||[],items=loaded['GROUP ITEMS']||[],logs=loaded['GENERATION LOG']||[];
 const r=ideas.slice(1).find(x=>String(x[0])===ideaId);if(!r||['deleted','archived'].includes(String(r[13]||'').trim().toLowerCase()))return null;
 const byIdea=x=>x.slice(1).filter(y=>String(y[1])===ideaId);
 return {idea:parseIdeaRow(r),prompts:byIdea(prompts).map(x=>({...jsonObject(x[11]),promptId:x[0],ideaId:x[1],promptType:x[2],version:x[3],simplePrompt:x[4],visualPrompt:x[5],finalPrompt:x[6],referenceAssetId:x[7],activeVersion:x[8]})),assets:byIdea(assets).map(x=>({assetId:x[0],ideaId:x[1],sceneId:x[2],assetType:x[3],driveFileId:x[4],fileName:x[5],mimeType:x[6],format:x[7],width:x[8],height:x[9],megapixels:x[10],fileSizeBytes:x[11],version:x[12],isActive:x[13],createdAt:x[14],sourceAssetId:x[15]})),groups:byIdea(groups).map(x=>({groupId:x[0],ideaId:x[1],groupType:x[2],groupTitle:x[3],seriesBible:x[4],continuityLock:x[5],visualStyle:x[6],colorPalette:x[7],characterDescription:x[8],location:x[9],sceneCount:x[10],createdAt:x[11],updatedAt:x[12]})),groupItems:items.slice(1).filter(x=>String(x[2])===ideaId).map(x=>({itemId:x[0],groupId:x[1],ideaId:x[2],sequence:x[3],sceneId:x[4],sceneTitle:x[5],sceneAction:x[6],promptId:x[7],activeAssetId:x[8],generationStatus:x[9],createdAt:x[10],updatedAt:x[11]})),generationLogs:byIdea(logs).map(x=>({runId:x[0],ideaId:x[1],sceneId:x[2],promptId:x[3],promptVersion:x[4],aiProvider:x[5],model:x[6],resolution:x[7],aspectRatio:x[8],generationDate:x[9],status:x[10],outputAssetId:x[11],errorMessage:x[12]}))};
}

const CATALOG_NAME='RIVIS_CLOUD_CATALOG.json';
let legacySnapshotCache=null,legacySnapshotAt=0;
// Bounded FIFO tickets serialize mutations per personal Drive folder without storing OAuth tokens.
const JSON_LIMIT=8*1024*1024,LEASE_MS=90*1000;
const QUEUE_WAIT_MS=Math.max(1000,Math.min(12000,Number(process.env.RIVIS_CLOUD_QUEUE_WAIT_MS)||8000));
const QUEUE_TICKET_MS=2*60*1000,QUEUE_POLL_MS=150;
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function acquireMutationLease(ctx){
 if(!process.env.RIVIS_DB)return;
 const db=h.database(),leaseId=id('lease'),ticketId=id('ticket'),started=Date.now();
 ctx.queueTicket=ticketId;
 await db.prepare('INSERT INTO rivis_cloud_queue(folder_id,ticket_id,created_at,expires_at) VALUES(?,?,?,?)')
  .bind(ctx.folderId,ticketId,started,started+QUEUE_TICKET_MS).run();
 let acquired=false;
 try{
  while(Date.now()-started<QUEUE_WAIT_MS){
   const time=Date.now();
   await db.prepare('DELETE FROM rivis_cloud_queue WHERE expires_at<=?').bind(time).run();
   const head=await db.prepare('SELECT ticket_id FROM rivis_cloud_queue WHERE folder_id=? ORDER BY queue_id ASC LIMIT 1').bind(ctx.folderId).first();
   if(head?.ticket_id===ticketId){
    const result=await db.prepare('INSERT INTO rivis_cloud_locks(folder_id,lease_id,expires_at) VALUES(?,?,?) ON CONFLICT(folder_id) DO UPDATE SET lease_id=excluded.lease_id,expires_at=excluded.expires_at WHERE rivis_cloud_locks.expires_at<=?')
     .bind(ctx.folderId,leaseId,time+LEASE_MS,time).run();
    if(result.meta.changes===1){
     ctx.leaseId=leaseId;ctx.leaseRenewedAt=time;acquired=true;
     await db.prepare('DELETE FROM rivis_cloud_queue WHERE ticket_id=?').bind(ticketId).run();
     ctx.queueTicket=null;if(ctx.timing)ctx.timing.queueWaitMs=Date.now()-started;return;
    }
   }
   await wait(QUEUE_POLL_MS);
  }
  throw new Error('DRIVE_JSON_QUEUE_WAIT: Cloud Gallery sedang memproses antrean folder ini. Permintaan akan mencoba kembali otomatis.');
 }finally{
  if(!acquired)await db.prepare('DELETE FROM rivis_cloud_queue WHERE ticket_id=?').bind(ticketId).run();
 }
}
async function renewMutationLease(ctx){
 if(!process.env.RIVIS_DB)return;
 const time=Date.now();
 // Lease lasts 90s; renewing on every Drive fetch adds a D1 write per call.
 if(ctx.leaseRenewedAt&&time-ctx.leaseRenewedAt<30000)return;
 if(!ctx.leaseId)throw new Error('DRIVE_JSON_CONFLICT: Missing Cloud Gallery write lease.');
 const result=await h.database().prepare('UPDATE rivis_cloud_locks SET expires_at=? WHERE folder_id=? AND lease_id=? AND expires_at>?').bind(time+LEASE_MS,ctx.folderId,ctx.leaseId,time).run();
 if(result.meta.changes!==1)throw new Error('DRIVE_JSON_CONFLICT: Cloud Gallery write lease expired. Retry.');
 ctx.leaseRenewedAt=time;
}
async function releaseMutationLease(ctx){
 if(ctx.leaseId)await h.database().prepare('DELETE FROM rivis_cloud_locks WHERE folder_id=? AND lease_id=?').bind(ctx.folderId,ctx.leaseId).run();
}
async function boundedJsonText(res){
 const size=Number(res.headers?.get?.('content-length')||0);
 if(size>JSON_LIMIT)throw new Error('JSON document exceeds the 8 MB safety limit.');
 if(!res.body?.getReader){const raw=await res.text();if(Buffer.byteLength(raw,'utf8')>JSON_LIMIT)throw new Error('JSON document exceeds the 8 MB safety limit.');return raw;}
 const reader=res.body.getReader(),decoder=new TextDecoder(),parts=[];
 let total=0,finished=false,timer;
 try{
  const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Drive JSON read timed out')),22000);});
  while(true){const {value,done}=await Promise.race([reader.read(),deadline]);if(done){finished=true;break;}total+=value.byteLength;if(total>JSON_LIMIT)throw new Error('JSON document exceeds the 8 MB safety limit.');parts.push(decoder.decode(value,{stream:true}));}
  parts.push(decoder.decode());return parts.join('');
 }finally{clearTimeout(timer);if(!finished)reader.cancel().catch(()=>{});}
}
function timingOf(ctx){const t=ctx.timing||{};return {totalMs:Date.now()-(t.startedAt||Date.now()),driveCalls:t.driveCalls||0,driveMs:Math.round(t.driveMs||0),queueWaitMs:Math.round(t.queueWaitMs||0)};}
function driveError(label,response,data){return new Error(label+' ('+response.status+'): '+String(data?.error?.message||data?.message||'Google Drive API error').slice(0,900));}
async function driveFetch(ctx,url,options={},timeout=22000){
 if(ctx.deleteBatch&&++ctx.deleteFetches>(ctx.deleteFetchLimit||26))throw new Error('Batas aman batch Drive tercapai; ulangi penghapusan untuk melanjutkan.');
 if(ctx.leaseId)await renewMutationLease(ctx);
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeout),started=Date.now();
 try{return await fetch(url,{...options,signal:controller.signal,headers:{Authorization:'Bearer '+ctx.token,...(options.headers||{})}});}
 finally{clearTimeout(timer);if(ctx.timing){ctx.timing.driveCalls++;ctx.timing.driveMs+=Date.now()-started;}}
}
// System JSON (catalog + per-idea documents) lives in _system/ so the
// library root holds only date folders + _system. Migration is idempotent
// and runs on catalog access (list/save/refresh/delete): root system files
// are moved (Drive file IDs preserved, so catalog refs stay valid), never
// copied or deleted. Reads fall back to the root copy while a move is
// pending or fails, so a failed migration never loses data. POST mutations
// are serialized by the FIFO lease; concurrent GET moves are idempotent
// (a second move of an already-moved file is verified, not fatal).
async function systemFolderId(ctx,create=false){
 if(ctx.systemFolderId)return ctx.systemFolderId;
 if(create){
  const id=await h.resolveDriveFolder(ctx.token,h.SYSTEM_FOLDER_NAME,ctx.folderId,'RIVIS system · katalog dan JSON kartu',{cache:ctx.folderCache||(ctx.folderCache=new Map()),registryRootId:ctx.folderId,registryPath:h.SYSTEM_FOLDER_NAME,fetchImpl:(url,options)=>driveFetch(ctx,url,options)});
  if(id)ctx.systemFolderId=id;
  return id||null;
 }
 const found=await h.listNamedFolders(ctx.token,h.SYSTEM_FOLDER_NAME,ctx.folderId,(url,options)=>driveFetch(ctx,url,options));
 const canonical=h.canonicalFolder(found);
 if(canonical)ctx.systemFolderId=canonical.id;
 return ctx.systemFolderId||null;
}
async function migrateSystemFiles(ctx){
 if(ctx.systemMigrated)return;
 ctx.systemMigrated=true;
 const children=await driveListChildren(ctx,ctx.folderId);
 const systemFolders=children.filter(x=>x.name===h.SYSTEM_FOLDER_NAME&&x.mimeType==='application/vnd.google-apps.folder'&&!x.trashed);
 const rootSystemFiles=children.filter(x=>!x.trashed&&x.mimeType==='application/json'&&h.isSystemJsonName(x.name)&&(x.parents||[]).includes(ctx.folderId));
 if(systemFolders.length===1&&!rootSystemFiles.length){ctx.systemFolderId=systemFolders[0].id;return;}
 // Read-only list/state on a fresh library must not create anything:
 // _system is created by the first write, or here only to receive
 // root system files that actually need migrating.
 if(!systemFolders.length&&!rootSystemFiles.length)return;
 const systemId=await systemFolderId(ctx,true);
 if(!systemId||!rootSystemFiles.length)return;
 const existingNames=new Set((await driveListChildren(ctx,systemId)).filter(x=>!x.trashed).map(x=>x.name));
 for(const file of rootSystemFiles){
  // A same-name file already in _system wins; the root duplicate is left
  // untouched rather than merged blindly (reads prefer _system).
  if(existingNames.has(file.name))continue;
  const moved=await h.moveDriveFile(ctx.token,file,ctx.folderId,systemId,(url,options)=>driveFetch(ctx,url,options));
  if(moved){existingNames.add(file.name);continue;}
  // Concurrent migration may have moved it first; verify before giving up.
  try{
   const meta=await driveFetch(ctx,'https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(file.id)+'?supportsAllDrives=true&fields=id,name,mimeType,parents,trashed');
   const body=await meta.json().catch(()=>({}));
   if(meta.ok&&body.parents?.includes(systemId))existingNames.add(file.name);
  }catch(_){/* root fallback read keeps the file usable */}
 }
}
async function driveFindJsonIn(ctx,name,parentId){
 const q="'"+parentId+"' in parents and name = '"+String(name).replace(/'/g,"\\'")+"' and trashed = false";
 const url='https://www.googleapis.com/drive/v3/files?q='+encodeURIComponent(q)+'&pageSize=10&supportsAllDrives=true&includeItemsFromAllDrives=true&fields='+encodeURIComponent('nextPageToken,files(id,name,mimeType,modifiedTime,version,parents,trashed,sha256Checksum)');
 const res=await driveFetch(ctx,url),data=await res.json().catch(()=>({}));if(!res.ok)throw driveError('Drive JSON index search failed',res,data);
 const matches=(data.files||[]).filter(file=>file.name===name&&file.mimeType==='application/json'&&file.parents?.includes(parentId));
 if(matches.length>1||data.nextPageToken)throw new Error('DRIVE_JSON_CONFLICT: Ambiguous Drive JSON filename; resolve duplicates before writing.');
 return matches[0]||null;
}
async function driveFindJson(ctx,name){
 const systemId=await systemFolderId(ctx,false);
 if(systemId){
  const inSystem=await driveFindJsonIn(ctx,name,systemId);
  if(inSystem)return inSystem;
 }
 // Backward-compatible fallback: pre-migration root copy.
 return driveFindJsonIn(ctx,name,ctx.folderId);
}
async function validateJsonOwnership(ctx,fileId,name){
 if(!h.validFileId(fileId))throw new Error('Invalid Drive JSON ID');
 const meta=await driveFetch(ctx,'https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(fileId)+'?supportsAllDrives=true&fields=id,name,mimeType,parents,trashed,version,sha256Checksum');
 const file=await meta.json().catch(()=>({}));
 if(!meta.ok)throw driveError('Drive JSON read failed',meta,file);
 const systemId=file.parents?.includes(ctx.folderId)?null:await systemFolderId(ctx,false);
 if(file.trashed||file.name!==name||file.mimeType!=='application/json'||!(file.parents?.includes(ctx.folderId)||(systemId&&file.parents?.includes(systemId))))throw new Error('Drive JSON ownership or filename mismatch');
 return file;
}
function driveFileVersion(file){
 const value=file?.version;
 if(typeof value==='number'&&!Number.isSafeInteger(value))return '';
 const version=String(value??'');
 return /^[0-9]{1,20}$/.test(version)?version:'';
}
async function driveReadJson(ctx,fileId,name,previous=null,attempt=0){
 const before=previous||await validateJsonOwnership(ctx,fileId,name);
 const res=await driveFetch(ctx,'https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(fileId)+'?alt=media&supportsAllDrives=true');
 if(!res.ok){const data=await res.json().catch(()=>({}));throw driveError('Drive JSON read failed',res,data);}
 const raw=await boundedJsonText(res);let document;try{document=JSON.parse(raw);}catch(_){throw new Error('JSON file in Google Drive is invalid: '+fileId);}
 const etag=res.headers?.get?.('etag')||'';
 // Drive v3 may omit ETag on media downloads. A stable file version across
 // the read is the alternative snapshot marker; never infer it at write time.
 if(etag)return {document,etag,version:'',checksum:crypto.createHash('sha256').update(raw,'utf8').digest('hex')};
 const beforeChecksum=String(before.sha256Checksum||'').toLowerCase();
 if(beforeChecksum&&beforeChecksum===crypto.createHash('sha256').update(raw,'utf8').digest('hex'))
  return {document,etag:'',version:driveFileVersion(before),checksum:beforeChecksum};
 const after=await validateJsonOwnership(ctx,fileId,name);
 const version=driveFileVersion(before),afterVersion=driveFileVersion(after);
 if(ctx.deleteBatch&&!etag){
  // Drive can advance metadata versions without changing the JSON bytes.
  const digest=String(after.sha256Checksum||'').toLowerCase();
  if(digest&&digest===crypto.createHash('sha256').update(raw,'utf8').digest('hex'))
   return {document,etag:'',version:afterVersion,checksum:digest};
  if(digest||(version&&afterVersion&&version!==afterVersion)){
   if(attempt>=2||ctx.deleteFetches>22)throw new Error('DRIVE_JSON_CONFLICT: Data Drive masih berubah. Coba hapus lagi setelah sinkronisasi selesai.');
   await new Promise(resolve=>setTimeout(resolve,150*(attempt+1)));
   return driveReadJson(ctx,fileId,name,after,attempt+1);
  }
 }
 if(version&&afterVersion&&version!==afterVersion)throw new Error('DRIVE_JSON_CONFLICT: File changed during read. Retry the operation.');
 return {document,etag:'',version:version&&version===afterVersion?version:'',checksum:String(after.sha256Checksum||crypto.createHash('sha256').update(raw,'utf8').digest('hex')).toLowerCase()};
}
async function driveWriteJson(ctx,{fileId=null,name,document,etag='',version='',checksum=''}){
 const payload=JSON.stringify(document);if(Buffer.byteLength(payload,'utf8')>8*1024*1024)throw new Error('JSON document exceeds the 8 MB safety limit.');
 if(fileId){
  // Fallback is only safe for serialized RIVIS mutations with a verified
  // original version. Drive has no atomic version precondition on this upload;
  // direct external Drive edits between the check and PATCH remain possible.
  if(!etag){
   if(!version||!ctx.leaseId||!process.env.RIVIS_DB)throw new Error('DRIVE_JSON_CONFLICT: Missing original ETag or verifiable Drive version with write lease; refusing unversioned update.');
   await renewMutationLease(ctx);
  }
  // With an ETag, If-Match makes the PATCH itself atomic; ownership was
  // verified when the snapshot was read. Without one, revalidate version.
  const current=etag?null:await validateJsonOwnership(ctx,fileId,name);
  if(!etag&&driveFileVersion(current)!==version){
   const expected=String(checksum||'').toLowerCase(),actual=String(current.sha256Checksum||'').toLowerCase();
   // Drive may advance `version` for metadata-only changes. Permit the write
   // only when the content checksum still matches the exact snapshot we read.
   if(!expected||!actual||expected!==actual)throw new Error('DRIVE_JSON_CONFLICT: File version changed during save. Retry the operation.');
  }
  const headers={'Content-Type':'application/json; charset=UTF-8'};
  if(etag)headers['If-Match']=etag;
  const url='https://www.googleapis.com/upload/drive/v3/files/'+encodeURIComponent(fileId)+'?uploadType=media&supportsAllDrives=true&fields=id,name,mimeType,modifiedTime,version';
  const res=await driveFetch(ctx,url,{method:'PATCH',headers,body:payload}),data=await res.json().catch(()=>({}));
  if(res.status===412)throw new Error('DRIVE_JSON_CONFLICT: File changed during save. Retry the operation.');
  if(!res.ok)throw driveError('Drive JSON update failed',res,data);return {fileId:data.id||fileId,etag:res.headers?.get?.('etag')||''};
 }
 const parentId=await systemFolderId(ctx,true)||ctx.folderId;
 const boundary='rivis_'+crypto.randomBytes(12).toString('hex'),metadata={name,mimeType:'application/json',parents:[parentId],description:'RIVIS Cloud JSON Database · '+name};
 const body='--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+JSON.stringify(metadata)+'\r\n--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+payload+'\r\n--'+boundary+'--';
 const url='https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,mimeType,parents';
 const res=await driveFetch(ctx,url,{method:'POST',headers:{'Content-Type':'multipart/related; boundary='+boundary},body}),data=await res.json().catch(()=>({}));
 if(!res.ok)throw driveError('Drive JSON create failed',res,data);return {fileId:data.id,etag:res.headers?.get?.('etag')||''};
}
async function getCatalog(ctx){
 await migrateSystemFiles(ctx);
 const file=await driveFindJson(ctx,CATALOG_NAME);
 if(!file)return null;
 const current=await driveReadJson(ctx,file.id,CATALOG_NAME,file);
 if(!current.document||!Array.isArray(current.document.ideas))throw new Error('Invalid Drive JSON catalog; no replacement was created.');
 return {fileId:file.id,...current};
}
function emptyCatalog(){return {schema:'rivis-drive-json',schemaVersion:5,revision:1,createdAt:now(),updatedAt:now(),migration:{status:'complete',offset:0,total:0,source:'new'},ideas:[]};}
async function createCatalog(ctx,catalog){const saved=await driveWriteJson(ctx,{name:CATALOG_NAME,document:catalog});return {fileId:saved.fileId,...await driveReadJson(ctx,saved.fileId,CATALOG_NAME)};}
async function saveCatalog(ctx,catalog,fileId,etag='',version='',checksum=''){const nextRevision=Number(catalog.revision||0)+1;if(catalog.deletePlan?.data?.revision!==nextRevision)delete catalog.deletePlan;catalog.revision=nextRevision;catalog.updatedAt=now();const saved=await driveWriteJson(ctx,{fileId,name:CATALOG_NAME,document:catalog,etag,version,checksum});return saved;}
function assetFromRow(r){return {assetId:r[0],ideaId:r[1],sceneId:r[2]||'',assetType:r[3]||'reference',driveFileId:r[4]||'',fileName:r[5]||'',mimeType:r[6]||'',format:r[7]||'',width:r[8]||'',height:r[9]||'',megapixels:r[10]||'',fileSizeBytes:r[11]||'',version:r[12]||1,isActive:r[13]??'true',createdAt:r[14]||'',sourceAssetId:r[15]||''};}
function promptFromRow(r){return {...jsonObject(r[11]),promptId:r[0],ideaId:r[1],promptType:r[2],version:r[3],simplePrompt:r[4],visualPrompt:r[5],finalPrompt:r[6],referenceAssetId:r[7],activeVersion:r[8],createdAt:r[9],updatedAt:r[10]};}
function groupFromRow(r){return {groupId:r[0],ideaId:r[1],groupType:r[2],groupTitle:r[3],seriesBible:r[4],continuityLock:r[5],visualStyle:r[6],colorPalette:r[7],characterDescription:r[8],location:r[9],sceneCount:r[10],createdAt:r[11],updatedAt:r[12]};}
function groupItemFromRow(r){return {itemId:r[0],groupId:r[1],ideaId:r[2],sequence:r[3],sceneId:r[4],sceneTitle:r[5],sceneAction:r[6],promptId:r[7],activeAssetId:r[8],generationStatus:r[9],createdAt:r[10],updatedAt:r[11]};}
function logFromRow(r){return {runId:r[0],ideaId:r[1],sceneId:r[2],promptId:r[3],promptVersion:r[4],aiProvider:r[5],model:r[6],resolution:r[7],aspectRatio:r[8],generationDate:r[9],status:r[10],outputAssetId:r[11],errorMessage:r[12]};}
async function readLegacySnapshot(ctx){
 if(!h.validFileId(SPREADSHEET_ID()))return null;if(legacySnapshotCache&&Date.now()-legacySnapshotAt<5*60*1000)return legacySnapshotCache;
 const tables=await rowsMany(ctx.event,['IDEAS','PROMPTS','ASSETS','GROUPS','GROUP ITEMS','GENERATION LOG']);
 const ideas=(tables.IDEAS||[]).slice(1).filter(r=>r[0]).map(parseIdeaRow),prompts=(tables.PROMPTS||[]).slice(1).filter(r=>r[0]&&r[1]).map(promptFromRow),assets=(tables.ASSETS||[]).slice(1).filter(r=>r[0]&&r[1]).map(assetFromRow),groups=(tables.GROUPS||[]).slice(1).filter(r=>r[0]&&r[1]).map(groupFromRow),groupItems=(tables['GROUP ITEMS']||[]).slice(1).filter(r=>r[0]&&r[2]).map(groupItemFromRow),generationLogs=(tables['GENERATION LOG']||[]).slice(1).filter(r=>r[0]&&r[1]).map(logFromRow);
 const docs=ideas.map(idea=>{const ideaId=String(idea.ideaId),doc={schemaVersion:2,idea,prompts:prompts.filter(x=>String(x.ideaId)===ideaId),assets:assets.filter(x=>String(x.ideaId)===ideaId),groups:groups.filter(x=>String(x.ideaId)===ideaId),groupItems:groupItems.filter(x=>String(x.ideaId)===ideaId),generationLogs:generationLogs.filter(x=>String(x.ideaId)===ideaId)};idea.cloudAssets=doc.assets;idea.cloudPrompts=doc.prompts;idea.cloudGroups=doc.groups;idea.cloudGroupItems=doc.groupItems;idea.cloudGenerationLogs=doc.generationLogs;return doc;});
 legacySnapshotCache=docs;legacySnapshotAt=Date.now();return docs;
}
// RIVIS performance: compact Series scene references avoid a Drive JSON read per gallery card.
function compactSceneManifest(idea,generated,assetSummary){
 if(idea?.productionType!=='series')return null;
 const scenes=Array.isArray(idea.seriesScenes)?idea.seriesScenes:[];
 const latestByScene=new Map();
 for(const asset of generated)if(asset?.sceneId&&asset?.driveFileId)latestByScene.set(String(asset.sceneId),assetSummary(asset));
 return {
  seriesLength:Math.min(12,Math.max(0,scenes.length,Number(idea.seriesLength)||0,latestByScene.size)),
  seriesScenes:scenes.slice(0,12).map((scene,index)=>({sceneId:String(scene.sceneId||String(idea.ideaId)+'_scene_'+(index+1)),sceneTitle:String(scene.sceneTitle||'').slice(0,160)})),
  sceneAssets:[...latestByScene.values()].slice(0,12)
 };
}
function catalogSummary(doc,fileId){
 const idea=doc.idea||{},prompts=Array.isArray(doc.prompts)?doc.prompts:[],assets=Array.isArray(doc.assets)?doc.assets:[];
 const active=prompts.find(p=>String(p.promptId)===String(idea.activePromptId))||prompts.find(p=>['true','1','yes'].includes(String(p.activeVersion).toLowerCase()))||prompts.at(-1)||{};
 const generated=assets.filter(a=>a.assetType==='generated'&&String(a.isActive).toLowerCase()!=='false');
 const cover=generated.filter(a=>!a.sceneId).at(-1)||generated.at(-1)||null;
 const reference=assets.filter(a=>a.assetType==='reference'&&String(a.isActive).toLowerCase()!=='false').at(-1)||null;
 const previewAsset=cover||reference;
 const assetSummary=asset=>({assetId:asset.assetId,sceneId:asset.sceneId||'',assetType:asset.assetType,driveFileId:asset.driveFileId||'',fileName:asset.fileName||'',mimeType:asset.mimeType||'',width:asset.width||'',height:asset.height||'',isActive:asset.isActive??'true'});
 const seriesPreview=compactSceneManifest(idea,generated,assetSummary);
 const prompt=String(idea.simplePrompt||active.simplePrompt||active.finalPrompt||active.visualPrompt||idea.finalGenerationPrompt||'').slice(0,221);
 return {
  ideaId:idea.ideaId,fileId,
  conceptName:idea.conceptName||idea.title||idea.name||'Untitled Idea',
  title:idea.title||idea.conceptName||'Untitled Idea',
  productionType:idea.productionType||'single',
  dataType:idea.dataType||'',
  commercialValueScore:idea.commercialValueScore??idea.score??null,
  score:idea.score??idea.commercialValueScore??null,
  status:idea.status||'Saved',
  createdAt:idea.createdAt||now(),
  updatedAt:idea.updatedAt||now(),
  activePromptId:idea.activePromptId||active.promptId||'',
  simplePrompt:prompt,
  cloudAssets:seriesPreview?[...seriesPreview.sceneAssets,...(cover&&!cover.sceneId?[assetSummary(cover)]:[]),...(reference?[assetSummary(reference)]:[])]:previewAsset?[assetSummary(previewAsset)]:[],
  // Complete asset reference index: lets delete check shared assets from the
  // catalog alone instead of reading every idea JSON in the folder.
  assetRefs:[...new Set([...driveReferencedAssets(doc),...driveReferencedAssets(idea)].map(a=>String(a.driveFileId)))].sort(),
  ...(seriesPreview?{seriesLength:seriesPreview.seriesLength,seriesScenes:seriesPreview.seriesScenes}:{})
 };
}
function cleanJsonValue(value){if(typeof value==='string'&&(value.startsWith('data:image/')||value.startsWith('blob:')))return '';if(Array.isArray(value))return value.map(cleanJsonValue);if(value&&typeof value==='object'){const out={};for(const [key,item] of Object.entries(value)){if(['referenceImageBlob','referenceImageFile','imageBase64'].includes(key))continue;out[key]=cleanJsonValue(item);}return out;}return value;}
async function readExistingIdea(ctx,ideaId,fileId=''){
 const name='RIVIS_IDEA_'+ideaId+'.json';
 const foundFile=fileId?null:await driveFindJson(ctx,name);
 const found=fileId||(foundFile?.id||'');
 if(!found)return null;
 const loaded=await driveReadJson(ctx,found,name,foundFile);
 if(String(loaded.document?.idea?.ideaId)!==ideaId)throw new Error('DRIVE_JSON_CONFLICT: Idea JSON identity mismatch.');
 return {fileId:found,...loaded};
}
async function writeIdeaDocument(ctx,doc,fileId='',etag='',version='',checksum=''){
 const safeId=String(doc.idea?.ideaId||'');if(!/^[A-Za-z0-9_-]{1,128}$/.test(safeId))throw new Error('Invalid ideaId for Drive JSON document.');
 const name='RIVIS_IDEA_'+safeId+'.json';
 // Callers must read existing documents before updating; never discover a newer
 // revision and patch it using an older snapshot.
 if(!fileId&&(await driveFindJson(ctx,name)))throw new Error('DRIVE_JSON_CONFLICT: Idea already exists; retry the save.');
 return (await driveWriteJson(ctx,{fileId:fileId||null,name,document:cleanJsonValue(doc),etag,version,checksum})).fileId;
}
async function initializeCatalog(ctx){
 const current=await getCatalog(ctx);if(current)return current;
 if(ctx.allowLegacyMigration&&h.validFileId(SPREADSHEET_ID())){const docs=await readLegacySnapshot(ctx),catalog={schema:'rivis-drive-json',schemaVersion:5,revision:1,createdAt:now(),updatedAt:now(),migration:{status:docs.length?'pending':'complete',offset:0,total:docs.length,source:'Google Sheets'},ideas:docs.map(doc=>catalogSummary(doc,''))};return createCatalog(ctx,catalog);}
 return createCatalog(ctx,emptyCatalog());
}
async function migrateLegacyBatch(ctx,limit=8){
 if(!ctx.allowLegacyMigration)throw new Error('Legacy migration is available to the administrator account only.');
 const current=await initializeCatalog(ctx),catalog=current.document;if(catalog.migration?.status==='complete')return {done:true,migrated:0,total:Number(catalog.migration.total||0),offset:Number(catalog.migration.offset||0)};
 if(!h.validFileId(SPREADSHEET_ID()))throw new Error('Legacy migration requires RIVIS_SPREADSHEET_ID. Keep the old Spreadsheet ID configured until migration is complete.');
 const docs=await readLegacySnapshot(ctx),total=docs.length,offset=Math.max(0,Math.min(total,Number(catalog.migration?.offset)||0)),batch=docs.slice(offset,Math.min(total,offset+Math.max(1,Math.min(8,Number(limit)||8))));
 const results=await Promise.all(batch.map(async doc=>{const entry=catalog.ideas.find(x=>String(x.ideaId)===String(doc.idea.ideaId)),loaded=await readExistingIdea(ctx,String(doc.idea.ideaId),entry?.fileId||''),fileId=loaded?.fileId||await writeIdeaDocument(ctx,doc);return {ideaId:doc.idea.ideaId,fileId,summary:catalogSummary(loaded?.document||doc,fileId)};}));
 const latest=await getCatalog(ctx);if(!latest)throw new Error('Cloud JSON catalog disappeared during migration.');
 for(const result of results){const index=latest.document.ideas.findIndex(x=>String(x.ideaId)===String(result.ideaId));if(index>=0)latest.document.ideas[index]=result.summary;else latest.document.ideas.push(result.summary);}
 const nextOffset=Math.min(total,offset+batch.length);latest.document.migration={status:nextOffset>=total?'complete':'pending',offset:nextOffset,total,source:'Google Sheets',completedAt:nextOffset>=total?now():null};
 await saveCatalog(ctx,latest.document,latest.fileId,latest.etag,latest.version,latest.checksum);return {done:nextOffset>=total,migrated:batch.length,total,offset:nextOffset};
}
function compactCatalogEntry(entry){
 const assets=Array.isArray(entry.cloudAssets)?entry.cloudAssets:[];
 const refs=entry.cloudAssetRefs||{};
 const generated=assets.filter(a=>a.assetType==='generated'&&String(a.isActive).toLowerCase()!=='false');
 const cover=generated.filter(a=>!a.sceneId).at(-1)||generated.at(-1)||refs.cover||null;
 const reference=assets.filter(a=>a.assetType==='reference'&&String(a.isActive).toLowerCase()!=='false').at(-1)||refs.reference||null;
 const previewAsset=cover||reference;
 const assetSummary=a=>({assetId:a.assetId,sceneId:a.sceneId||'',assetType:a.assetType,driveFileId:a.driveFileId||'',fileName:a.fileName||'',mimeType:a.mimeType||'',width:a.width||'',height:a.height||'',isActive:a.isActive??'true'});
 const prompts=Array.isArray(entry.prompts)?entry.prompts:[];
 const active=prompts.find(p=>String(p.promptId||'')===String(entry.activePromptId||''))||prompts.at(-1)||null;
 const seriesPreview=compactSceneManifest(entry,generated,assetSummary);
 const prompt=String(entry.simplePrompt||active?.simplePrompt||active?.finalPrompt||active?.visualPrompt||'').slice(0,221);
 return {
  ideaId:entry.ideaId,fileId:entry.fileId,
  conceptName:entry.conceptName||entry.title||'Untitled Idea',
  title:entry.title||entry.conceptName||'Untitled Idea',
  productionType:entry.productionType||'single',
  dataType:entry.dataType||'',
  commercialValueScore:entry.commercialValueScore??entry.score??null,
  score:entry.score??entry.commercialValueScore??null,
  status:entry.status||'Saved',
  createdAt:entry.createdAt||'',
  updatedAt:entry.updatedAt||'',
  activePromptId:entry.activePromptId||active?.promptId||'',
  simplePrompt:prompt,
  cloudAssets:seriesPreview?[...seriesPreview.sceneAssets,...(cover&&!cover.sceneId?[assetSummary(cover)]:[]),...(reference?[assetSummary(reference)]:[])]:previewAsset?[assetSummary(previewAsset)]:[],
  ...(Array.isArray(entry.assetRefs)?{assetRefs:[...new Set(entry.assetRefs.map(String).filter(x=>h.validFileId(x)))].sort()}:{}),
  ...(seriesPreview?{seriesLength:seriesPreview.seriesLength,seriesScenes:seriesPreview.seriesScenes}:{})
 };
}
async function compactCatalogIfNeeded(ctx,current){
 let latest=current;
 for(let attempt=0;attempt<5;attempt++){
  if(Number(latest.document.schemaVersion||0)>=5)return latest;
  const catalog=latest.document;
  catalog.ideas=(Array.isArray(catalog.ideas)?catalog.ideas:[]).map(compactCatalogEntry);
  catalog.schemaVersion=5;
  try{await saveCatalog(ctx,catalog,latest.fileId,latest.etag,latest.version,latest.checksum);return {fileId:latest.fileId,...await driveReadJson(ctx,latest.fileId,CATALOG_NAME)};}
  catch(error){if(!String(error.message).includes('DRIVE_JSON_CONFLICT')||attempt===4)throw error;latest=await getCatalog(ctx);if(!latest)throw new Error('Cloud JSON catalog disappeared during compaction.');}
 }
 return latest;
}
async function ensureJsonCatalog(ctx){const existing=await getCatalog(ctx);if(existing)return compactCatalogIfNeeded(ctx,existing);if(ctx.allowLegacyMigration&&h.validFileId(SPREADSHEET_ID()))return null;return initializeCatalog(ctx);}
async function updateCatalogEntry(ctx,summary,initialCurrent=null){
 let current=initialCurrent;
 for(let attempt=0;attempt<7;attempt++){
  if(!current)current=await initializeCatalog(ctx);
  const catalog=current.document,index=catalog.ideas.findIndex(x=>String(x.ideaId)===String(summary.ideaId));
  if(index>=0)catalog.ideas[index]=summary;else catalog.ideas.push(summary);
  catalog.schemaVersion=5;
  try{await saveCatalog(ctx,catalog,current.fileId,current.etag,current.version,current.checksum);return;}
  catch(error){
   if(!String(error.message).includes('DRIVE_JSON_CONFLICT')||attempt===6)throw error;
   await new Promise(resolve=>setTimeout(resolve,Math.min(900,80*Math.pow(2,attempt))));
   current=await getCatalog(ctx);
   if(!current)throw new Error('Cloud JSON catalog disappeared during concurrent update.');
  }
 }
}
async function updateIdeaStatus(ctx,ideaId,status){
 const catalog=await ensureJsonCatalog(ctx);if(!catalog)return {migrationRequired:true};const entry=catalog.document.ideas.find(x=>String(x.ideaId)===String(ideaId));if(!entry||!entry.fileId)return null;
 const loaded=await driveReadJson(ctx,entry.fileId,'RIVIS_IDEA_'+ideaId+'.json'),doc=loaded.document;doc.idea=doc.idea||{};doc.idea.status=status;doc.idea.updatedAt=now();
 const saved=await driveWriteJson(ctx,{fileId:entry.fileId,name:'RIVIS_IDEA_'+String(ideaId)+'.json',document:cleanJsonValue(doc),etag:loaded.etag,version:loaded.version,checksum:loaded.checksum});await updateCatalogEntry(ctx,catalogSummary(doc,saved.fileId),catalog);return {ideaId,status,retainedDriveAssets:true};
}


/* Remove the card and JSON from the catalog; image/reference assets go to
   Google Drive Trash. All operations remain scoped to the verified RIVIS folder. */
function driveReferencedAssets(item){
 const refs=item?.cloudAssetRefs||{};
 return [
  ...(Array.isArray(item?.assets)?item.assets:[]),
  ...(Array.isArray(item?.cloudAssets)?item.cloudAssets:[]),
  ...(refs.cover?[refs.cover]:[]),...(refs.reference?[refs.reference]:[]),
  ...(Array.isArray(refs.scenes)?refs.scenes:[]),...(Array.isArray(refs.package)?refs.package:[]),...(Array.isArray(refs.packageLegacy)?refs.packageLegacy:[])
 ].filter(x=>x&&h.validFileId(String(x.driveFileId||'')));
}
async function boundedCloudWork(items,limit,work){
 let cursor=0;
 const outputs=new Array(items.length);
 await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{
  while(cursor<items.length){const index=cursor++;try{outputs[index]=await work(items[index]);}
   catch(e){outputs[index]={kind:'error',message:String(e?.message||e).slice(0,250)};}}
 }));
 return outputs;
}
async function driveDeleteVerified(ctx,fileId,isOwned,disposition='delete'){
 if(!h.validFileId(String(fileId||''))||fileId===ctx.folderId)throw new Error('Invalid target Drive file ID');
 const base='https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(fileId);
 const metadataUrl=base+'?supportsAllDrives=true&fields='+encodeURIComponent('id,name,mimeType,parents,description,trashed');
 const retryable=status=>[429,500,502,503,504].includes(status);
 const attempts=ctx.deleteBatch?1:3;
 let metadata=null;
 for(let attempt=0;attempt<attempts;attempt++){
  const res=await driveFetch(ctx,metadataUrl);
  if(res.status===404)return {kind:'missing'};
  if(retryable(res.status)&&attempt<attempts-1){await new Promise(r=>setTimeout(r,180*(attempt+1)));continue;}
  const data=await res.json().catch(()=>({}));
  if(!res.ok)throw driveError('Drive metadata check failed',res,data);
  metadata=data;break;
 }
 if(!await h.isInsideLibrary(ctx.token,ctx.folderId,metadata?.parents,{cache:ctx.parentCache||(ctx.parentCache=new Map()),fetchImpl:(url,options)=>driveFetch(ctx,url,options)})||!isOwned(metadata))return {kind:'skipped'};
 if(disposition==='trash'&&metadata.trashed===true)return {kind:'alreadyTrashed'};
 for(let attempt=0;attempt<attempts;attempt++){
  const trash=disposition==='trash';
  const url=base+'?supportsAllDrives=true'+(trash?'&fields=id,trashed':'');
  const res=await driveFetch(ctx,url,trash?{
   method:'PATCH',headers:{'Content-Type':'application/json; charset=UTF-8'},body:JSON.stringify({trashed:true})
  }:{method:'DELETE'});
  if(res.status===404)return {kind:'missing'};
  if(res.ok){
   if(!trash)return {kind:'deleted'};
   const body=await res.json().catch(()=>({}));
   if(body.trashed!==true)throw new Error('Google Drive did not confirm the image was moved to Trash');
   return {kind:'trashed'};
  }
  if(retryable(res.status)&&attempt<attempts-1){await new Promise(r=>setTimeout(r,240*(attempt+1)));continue;}
  throw driveError(trash?'Drive Trash move failed':'Drive delete failed',res,await res.json().catch(()=>({})));
 }
 throw new Error('Drive file operation retry limit exceeded');
}

// Delete is resumable across HTTP requests. A short-lived, signed scan snapshot
// lives in the user's existing catalog, not a new D1 table. Catalog mutations
// advance the revision, invalidating stale scans. The same bulk job reuses its
// scan after a confirmed removal; a fresh job scans again.
const DELETE_SCAN_BATCH=12,DELETE_SCAN_PARALLEL=6,DELETE_ASSET_BATCH=8,DELETE_PLAN_TTL=10*60*1000;
function deletionCatalogFingerprint(entries){
 return crypto.createHash('sha256').update(JSON.stringify(entries.map(x=>[String(x.ideaId),String(x.fileId||'')]))).digest('hex');
}
function deletionPlanMac(folderId,data){
 return crypto.createHmac('sha256',h.sessionKey()).update('rivis-delete-v1:'+folderId+':'+JSON.stringify(data)).digest('hex');
}
function validDeletionPlan(ctx,catalog,batchId,entries){
 const stored=catalog.document.deletePlan,data=stored?.data;
 if(!data||data.batchId!==batchId||data.revision!==Number(catalog.document.revision||0)||data.expiresAt<=Date.now()||
    data.catalogFingerprint!==deletionCatalogFingerprint(entries)||!Array.isArray(data.rows)||data.rows.length>entries.length||
    !/^[a-f0-9]{64}$/.test(stored.mac||''))return null;
 const expected=deletionPlanMac(ctx.folderId,data);
 if(!crypto.timingSafeEqual(Buffer.from(expected,'hex'),Buffer.from(stored.mac,'hex')))return null;
 if(data.rows.some((row,i)=>row?.ideaId!==String(entries[i].ideaId)||row?.fileId!==String(entries[i].fileId||'')||!Array.isArray(row.refs)))return null;
 return data;
}
function attachDeletionPlan(ctx,catalog,plan){
 plan.revision=Number(catalog.document.revision||0)+1;
 plan.catalogFingerprint=deletionCatalogFingerprint(catalog.document.ideas||[]);
 plan.expiresAt=Date.now()+DELETE_PLAN_TTL;
 if(Buffer.byteLength(JSON.stringify(plan),'utf8')>2*1024*1024)throw new Error('Indeks pemeriksaan terlalu besar untuk penghapusan aman.');
 catalog.document.deletePlan={data:plan,mac:deletionPlanMac(ctx.folderId,plan)};
}
async function persistDeletionPlan(ctx,catalog,plan){
 attachDeletionPlan(ctx,catalog,plan);
 // Save once. If the version changed, the next call must load the latest
 // catalog and rebuild its evidence rather than overwriting concurrent edits.
 await saveCatalog(ctx,catalog.document,catalog.fileId,catalog.etag,catalog.version,catalog.checksum);
}
function deletionRefs(doc,entry){
 return [...new Set([...driveReferencedAssets(doc),...driveReferencedAssets(doc?.idea),...driveReferencedAssets(entry),...(entryAssetRefs(entry)||[]).map(driveFileId=>({driveFileId}))].map(a=>String(a.driveFileId)))].sort();
}
async function readDeletionDocument(ctx,entry){
 if(!h.validFileId(String(entry.fileId||'')))throw new Error('Invalid idea JSON file ID; deletion cancelled');
 let doc=null;
 try{doc=(await driveReadJson(ctx,entry.fileId,'RIVIS_IDEA_'+entry.ideaId+'.json')).document;}
 catch(e){if(!/Drive JSON read failed \(404\)/.test(String(e.message)))throw e;}
 if(doc&&String(doc.idea?.ideaId)!==String(entry.ideaId))throw new Error('Idea JSON identity mismatch; deletion cancelled');
 return doc;
}
function entryAssetRefs(entry){
 return Array.isArray(entry?.assetRefs)?entry.assetRefs.map(String).filter(x=>h.validFileId(x)):null;
}
async function trashVerifiedAssets(ctx,targets,ownerIdeaIds){
 const results=await boundedCloudWork(targets,DELETE_ASSET_BATCH,([fileId,asset])=>driveDeleteVerified(ctx,fileId,meta=>{
  const description=String(meta.description||''),assetId=String(asset.assetId||'');
  return ownerIdeaIds.some(owner=>description.includes('RIVIS Cloud Asset \u00b7 Idea '+owner+' \u00b7')||description.includes('RIVIS Card Package \u00b7 Idea '+owner+' \u00b7'))||
   (assetId.length>=3&&String(meta.name||'').startsWith(assetId+'_')&&String(meta.mimeType||'').startsWith('image/'));
 },'trash'));
 const errors=results.filter(x=>x?.kind==='error');
 if(errors.length)throw new Error(errors.length+' file gambar gagal dipindahkan ke Trash; klik Hapus untuk mencoba lagi. '+errors[0].message);
 const counts={trashed:0,alreadyTrashed:0,missing:0,skipped:0};
 for(const result of results)if(Object.hasOwn(counts,result.kind))counts[result.kind]++;
 return counts;
}
// Two-files-per-card migration: legacy redundant package files go to
// Trash only after the merged <base>_data.json ref is present in this
// save, ownership + inside-library verify, the name matches the legacy
// redundant set (or a duplicate _data.json copy), and no other catalog
// entry references the file. Master/current data/catalog never match.
const REDUNDANT_PACKAGE_NAME=/(_prompt\.txt|_metadata\.txt|_metadata\.csv|_blueprint\.json|_series_bible\.json|_scene_prompts\.txt|_scene_metadata\.csv|_meta\.json|_tags\.json|_image\.jpe?g|_cover[^/]*)$/i;
async function migrateRedundantPackageFiles(ctx,catalog,ideaId,assets,requested){
 const result={trashedIds:[],alreadyTrashedIds:[],missingIds:[],retainedIds:[]};
 const list=Array.isArray(requested)?requested.slice(0,40):[];
 if(!list.length)return result;
 const dataRef=(assets||[]).find(a=>/_data\.json$/i.test(String(a?.fileName||''))&&h.validFileId(String(a?.driveFileId||'')));
 if(!dataRef){result.retainedIds=list.map(x=>String(x?.driveFileId||'')).filter(Boolean);return result;}
 const keepIds=new Set((assets||[]).map(a=>String(a?.driveFileId||'')).filter(id=>id&&!list.some(x=>String(x?.driveFileId||'')===id)));
 const otherRefs=new Set();
 for(const entry of catalog?.document?.ideas||[]){
  if(String(entry.ideaId)===String(ideaId))continue;
  for(const id of entryAssetRefs(entry)||[])otherRefs.add(id);
 }
 const seen=new Set();
 for(const item of list){
  const fileId=String(item?.driveFileId||''),name=String(item?.fileName||'');
  if(!h.validFileId(fileId)||seen.has(fileId))continue;seen.add(fileId);
  const duplicateData=/_data\.json$/i.test(name)&&fileId!==String(dataRef.driveFileId);
  if(keepIds.has(fileId)||otherRefs.has(fileId)||(!duplicateData&&!REDUNDANT_PACKAGE_NAME.test(name))){result.retainedIds.push(fileId);continue;}
  try{
   const outcome=await driveDeleteVerified(ctx,fileId,meta=>{
    const description=String(meta.description||'');
    return String(meta.name||'')===name&&(description.includes('RIVIS Card Package \u00b7 Idea '+ideaId+' \u00b7')||description.includes('RIVIS Cloud Asset \u00b7 Idea '+ideaId+' \u00b7'));
   },'trash');
   if(outcome.kind==='trashed')result.trashedIds.push(fileId);
   else if(outcome.kind==='alreadyTrashed')result.alreadyTrashedIds.push(fileId);
   else if(outcome.kind==='missing')result.missingIds.push(fileId);
   else result.retainedIds.push(fileId);
  }catch(_){result.retainedIds.push(fileId);}
 }
 return result;
}
const SOFT_DELETE_GRACE_MS=15000;
async function softDeleteIdeas(ctx,ideaIds){
 const catalog=await getCatalog(ctx);
 if(!catalog)return ctx.allowLegacyMigration&&h.validFileId(SPREADSHEET_ID())?{migrationRequired:true}:null;
 if(catalog.document.migration?.status==='pending')return {migrationRequired:true};
 const entries=catalog.document.ideas||[],idSet=new Set(ideaIds),deletedIds=[],missingIds=[];
 for(const ideaId of ideaIds){
  const entry=entries.find(x=>String(x.ideaId)===ideaId);
  if(!entry){missingIds.push(ideaId);continue;}
  if(String(entry.status||'').toLowerCase()!=='deleted'){entry.status='deleted';entry.deletedAt=new Date().toISOString();}
  deletedIds.push(ideaId);
 }
 if(deletedIds.length)await saveCatalog(ctx,catalog.document,catalog.fileId,catalog.etag,catalog.version,catalog.checksum);
 return {status:'SoftDeleted',softDeleted:true,permanent:false,assetDisposition:'trash-pending',deletedIds,missingIds,failures:[],trashedDriveFiles:0,undoWindowMs:SOFT_DELETE_GRACE_MS};
}
async function restoreIdeas(ctx,ideaIds){
 const catalog=await getCatalog(ctx);
 if(!catalog)return null;
 const entries=catalog.document.ideas||[],restoredIds=[],missingIds=[];
 for(const ideaId of ideaIds){
  const entry=entries.find(x=>String(x.ideaId)===ideaId);
  if(!entry||String(entry.status||'').toLowerCase()!=='deleted'){missingIds.push(ideaId);continue;}
  entry.status='Saved';delete entry.deletedAt;restoredIds.push(ideaId);
 }
 if(restoredIds.length)await saveCatalog(ctx,catalog.document,catalog.fileId,catalog.etag,catalog.version,catalog.checksum);
 return {status:'Restored',restoredIds,missingIds};
}
async function gcDeletedIdeas(ctx,force=false){
 const catalog=await getCatalog(ctx);
 if(!catalog)return {gcDeletedIds:[],gcPending:0};
 const nowMs=Date.now(),tombstones=(catalog.document.ideas||[]).filter(x=>String(x.status||'').toLowerCase()==='deleted');
 const ready=tombstones.filter(x=>force||nowMs-Date.parse(x.deletedAt||0)>=SOFT_DELETE_GRACE_MS).map(x=>String(x.ideaId));
 if(!ready.length)return {gcDeletedIds:[],gcPending:tombstones.length};
 const result=await deleteIdeasPermanently(ctx,ready.slice(0,20));
 const deleted=result?.deletedIds?.length||0;
 return {gcDeletedIds:result?.deletedIds||[],gcPending:tombstones.length-deleted,gcReady:ready.length-deleted,pending:Boolean(result?.pending)||tombstones.length-deleted>0,gcResult:result,retainedBatchExports:true};
}
async function deleteIdeaPermanently(ctx,ideaId,requestedBatchId){
 ctx.deleteBatch=true;ctx.deleteFetches=0;ctx.deleteFetchLimit=64;
 // Do not compact or initialize the catalog during destructive work.
 const catalog=await getCatalog(ctx);
 if(!catalog)return ctx.allowLegacyMigration&&h.validFileId(SPREADSHEET_ID())?{migrationRequired:true}:null;
 if(catalog.document.migration?.status==='pending')return {migrationRequired:true};
 const entries=catalog.document.ideas||[],entry=entries.find(x=>String(x.ideaId)===ideaId);
 if(!entry)return null;
 const bulk=typeof requestedBatchId==='string'&&/^[A-Za-z0-9_-]{16,128}$/.test(requestedBatchId);
 const batchId=bulk?requestedBatchId:'single:'+ideaId;
 const doc=await readDeletionDocument(ctx,entry);
 const all=[...driveReferencedAssets(doc),...driveReferencedAssets(doc?.idea),...driveReferencedAssets(entry),...(entryAssetRefs(entry)||[]).map(driveFileId=>({driveFileId}))];
 const unique=new Map();
 for(const asset of all){const fileId=String(asset.driveFileId);if(!unique.has(fileId)||(!unique.get(fileId).assetId&&asset.assetId))unique.set(fileId,asset);}
 const fingerprint=crypto.createHash('sha256').update(JSON.stringify([...unique].map(([fileId,a])=>[fileId,String(a.assetId||'')]).sort((a,b)=>a[0].localeCompare(b[0])))).digest('hex');
 // Fast path: every other catalog entry carries a complete assetRefs index,
 // so shared-asset detection needs no per-card Drive JSON reads at all.
 const others=entries.filter(x=>String(x.ideaId)!==ideaId);
 if(unique.size<=16&&others.every(x=>entryAssetRefs(x)!==null)){
  const shared=new Set(others.flatMap(x=>entryAssetRefs(x)));
  const targets=[...unique].filter(([fileId])=>fileId!==entry.fileId&&!shared.has(fileId)).sort((a,b)=>a[0].localeCompare(b[0]));
  const counts=await trashVerifiedAssets(ctx,targets,[ideaId]);
  const json=await driveDeleteVerified(ctx,String(entry.fileId),meta=>meta.name==='RIVIS_IDEA_'+ideaId+'.json'&&meta.mimeType==='application/json');
  if(json.kind!=='deleted'&&json.kind!=='missing')throw new Error('JSON file outside the RIVIS folder or not owned by this card');
  catalog.document.ideas=others;delete catalog.document.deletePlan;
  await saveCatalog(ctx,catalog.document,catalog.fileId,catalog.etag,catalog.version,catalog.checksum);
  return {ideaId,status:'RemovedWithTrashedAssets',permanent:true,assetDisposition:'trash',fastPath:true,
   trashedDriveFiles:counts.trashed,alreadyTrashedFiles:counts.alreadyTrashed,
   deletedDriveFiles:json.kind==='deleted'?1:0,alreadyMissingFiles:counts.missing+(json.kind==='missing'?1:0),
   skippedSharedAssets:unique.size-targets.length,skippedUnverifiedAssets:counts.skipped,
   retainedDriveAssets:true,recoverableAssets:true};
 }
 let plan=validDeletionPlan(ctx,catalog,batchId,entries);
 if(!plan)plan={batchId,rows:[],current:null};
 // A target whose manifest changed gets a fresh asset cursor, even if an
 // external Drive edit did not update the catalog revision.
 const scanSlice=entries.slice(plan.rows.length,plan.rows.length+DELETE_SCAN_BATCH);
 const scanned=await boundedCloudWork(scanSlice,DELETE_SCAN_PARALLEL,async other=>{
  const same=String(other.ideaId)===ideaId;
  const otherDoc=same?doc:(other.fileId?await readDeletionDocument(ctx,other):null);
  return {ideaId:String(other.ideaId),fileId:String(other.fileId||''),refs:deletionRefs(otherDoc,other)};
 });
 const scanError=scanned.find(x=>x?.kind==='error');
 if(scanError)throw new Error(scanError.message);
 plan.rows.push(...scanned);
 // Update the target's evidence from its current manifest. The signed scan
 // protects other cards; shared assets are always retained.
 const targetRow=plan.rows.find(x=>x.ideaId===ideaId);
 if(targetRow)targetRow.refs=deletionRefs(doc,entry);
 if(plan.rows.length<entries.length){
  await persistDeletionPlan(ctx,catalog,plan);
  return {ideaId,pending:true,phase:'scan',completed:plan.rows.length,total:entries.length};
 }
 // Backfill the catalog asset index from this scan so the next delete can
 // take the fast path; persisted by the plan/catalog save below.
 for(const row of plan.rows){const target=entries.find(x=>String(x.ideaId)===row.ideaId);if(target)target.assetRefs=row.refs;}
 const shared=new Set();
 for(const row of plan.rows)if(row.ideaId!==ideaId)for(const ref of row.refs)shared.add(ref);
 const targets=[...unique].filter(([fileId])=>fileId!==entry.fileId&&!shared.has(fileId)).sort((a,b)=>a[0].localeCompare(b[0]));
 const targetFingerprint=crypto.createHash('sha256').update(fingerprint+JSON.stringify(targets.map(([fileId])=>fileId))).digest('hex');
 let progress=plan.current;
 if(!progress||progress.ideaId!==ideaId||progress.fingerprint!==targetFingerprint||!Number.isInteger(progress.cursor)||progress.cursor<0||progress.cursor>targets.length){
  progress={ideaId,fingerprint:targetFingerprint,cursor:0,counts:{trashed:0,alreadyTrashed:0,missing:0,skipped:0}};plan.current=progress;
 }
 const batch=targets.slice(progress.cursor,progress.cursor+DELETE_ASSET_BATCH);
 const batchCounts=await trashVerifiedAssets(ctx,batch,[ideaId]);
 for(const kind of Object.keys(progress.counts))progress.counts[kind]+=batchCounts[kind]||0;
 progress.cursor+=batch.length;
 if(progress.cursor<targets.length){
  await persistDeletionPlan(ctx,catalog,plan);
  return {ideaId,pending:true,phase:'trash',completed:progress.cursor,total:targets.length};
 }
 // Never permanently remove the card JSON until every non-shared asset was
 // verified, trashed, missing, or explicitly retained as unverified.
 const json=await driveDeleteVerified(ctx,String(entry.fileId),meta=>meta.name==='RIVIS_IDEA_'+ideaId+'.json'&&meta.mimeType==='application/json');
 if(json.kind!=='deleted'&&json.kind!=='missing')throw new Error('JSON file outside the RIVIS folder or not owned by this card');
 catalog.document.ideas=entries.filter(x=>String(x.ideaId)!==ideaId);
 if(bulk){
  plan.rows=plan.rows.filter(row=>row.ideaId!==ideaId);plan.current=null;
  attachDeletionPlan(ctx,catalog,plan);
 }else delete catalog.document.deletePlan;
 await saveCatalog(ctx,catalog.document,catalog.fileId,catalog.etag,catalog.version,catalog.checksum);
 const counts=progress.counts;
 return {ideaId,status:'RemovedWithTrashedAssets',permanent:true,assetDisposition:'trash',
  trashedDriveFiles:counts.trashed,alreadyTrashedFiles:counts.alreadyTrashed,
  deletedDriveFiles:json.kind==='deleted'?1:0,alreadyMissingFiles:counts.missing+(json.kind==='missing'?1:0),
  skippedSharedAssets:unique.size-targets.length,skippedUnverifiedAssets:counts.skipped,
  retainedDriveAssets:true,recoverableAssets:true};
}


// Orphan sweep: files whose refs were lost from the card document/catalog
// index are still provably card-owned when they sit in root/date/Card or
// date/Files/asset (legacy date/Files/svg) and carry the exact RIVIS owner
// description for a deleted idea. Both final SVG edit-marker forms
// (<kode_nama20>.svg unedited and <kode_nama20>-edt.svg edited) are swept
// only with that owner proof. Unknown files, catalog JSON and Files/
// metadata/manifest batch archives are never touched. Traversal is
// resumable via catalog state so a large date-folder history cannot blow
// the Worker subrequest budget.
async function driveListChildren(ctx,parentId){
 const q="'"+parentId+"' in parents and trashed = false",files=[];
 let pageToken='';
 for(let page=0;page<10;page++){
  const url='https://www.googleapis.com/drive/v3/files?q='+encodeURIComponent(q)+'&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true&fields='+encodeURIComponent('nextPageToken,files(id,name,mimeType,parents,description,trashed,createdTime)')+(pageToken?'&pageToken='+encodeURIComponent(pageToken):'');
  const res=await driveFetch(ctx,url),data=await res.json().catch(()=>({}));
  if(!res.ok)throw driveError('Drive folder scan failed',res,data);
  files.push(...(data.files||[]));
  pageToken=data.nextPageToken||'';
  if(!pageToken)break;
 }
 return files;
}
function orphanOwnerIdeaId(file,ideaIds){
 const desc=String(file?.description||'');
 for(const ideaId of ideaIds){
  if(desc.includes('RIVIS Cloud Asset \u00b7 Idea '+ideaId+' \u00b7')||desc.includes('RIVIS Card Package \u00b7 Idea '+ideaId+' \u00b7'))return ideaId;
 }
 return '';
}
async function sweepOrphanCardFiles(ctx,catalog,ideaIds,shared){
 const key=crypto.createHash('sha256').update([...ideaIds].sort().join(',')).digest('hex');
 let state=catalog.document.gcOrphanSweep;
 if(!state||state.key!==key||state.version!==2||!Array.isArray(state.scanned)||!Array.isArray(state.found)||!Array.isArray(state.queue)){
  state={key,version:2,scanned:[],found:[],queue:[{id:ctx.folderId,kind:'root'}]};
  catalog.document.gcOrphanSweep=state;
 }
 const scanned=new Set(state.scanned),found=new Map(state.found.map(x=>[String(x.driveFileId),x]));
 let budget=7;
 while(state.queue.length&&budget-->0){
  const folder=state.queue.shift();
  if(scanned.has(folder.id))continue;
  const children=await driveListChildren(ctx,folder.id);
  scanned.add(folder.id);
  for(const child of children){
   if(child.trashed)continue;
   if(child.mimeType==='application/vnd.google-apps.folder'){
    if(folder.kind==='root'&&h.isDateFolderName(child.name))state.queue.push({id:child.id,kind:'date'});
    else if(folder.kind==='date'&&child.name==='Card')state.queue.push({id:child.id,kind:'card'});
    else if(folder.kind==='date'&&child.name==='Files')state.queue.push({id:child.id,kind:'files'});
    else if(folder.kind==='files'&&(child.name==='asset'||child.name==='svg'))state.queue.push({id:child.id,kind:'asset'});
    continue;
   }
   const owner=orphanOwnerIdeaId(child,ideaIds);
   if(!owner||shared.has(String(child.id)))continue;
   if(/^RIVIS_(CATALOG|IDEA_)/i.test(String(child.name||'')))continue;
   if(/^(metadata|manifest)_\d{4}-\d{2}-\d{2}_\d{6}_\d+cards\.(csv|json)$/i.test(String(child.name||'')))continue;
   found.set(String(child.id),{driveFileId:String(child.id),ideaId:owner,assetId:'',fileName:String(child.name||'')});
  }
 }
 state.scanned=[...scanned];state.found=[...found.values()];
 return {complete:state.queue.length===0,found:state.found,scannedFolders:state.scanned.length,queuedFolders:state.queue.length};
}

// Bulk delete in one lease/catalog pass: shared assets are computed once from
// the catalog asset index, legacy entries are backfilled in bounded parallel
// batches, and the catalog is written once per request. Work is budgeted so a
// single Worker request stays within Drive subrequest limits; the caller
// repeats with remainingIds while pending is true (already-deleted IDs are
// reported as missing, so retries are idempotent).
async function deleteIdeasPermanently(ctx,ideaIds){
 ctx.deleteBatch=true;ctx.deleteFetches=0;ctx.deleteFetchLimit=96;
 const catalog=await getCatalog(ctx);
 if(!catalog)return ctx.allowLegacyMigration&&h.validFileId(SPREADSHEET_ID())?{migrationRequired:true}:null;
 if(catalog.document.migration?.status==='pending')return {migrationRequired:true};
 const entries=catalog.document.ideas||[],idSet=new Set(ideaIds);
 const targets=entries.filter(x=>idSet.has(String(x.ideaId)));
 const missingIds=ideaIds.filter(id=>!targets.some(x=>String(x.ideaId)===id));
 const remaining=entries.filter(x=>!idSet.has(String(x.ideaId))&&String(x.status||'').toLowerCase()!=='deleted');
 let dirty=false;
 const unindexed=targets.length?remaining.filter(x=>entryAssetRefs(x)===null):[];
 if(unindexed.length){
  const slice=unindexed.slice(0,DELETE_SCAN_BATCH);
  const scanned=await boundedCloudWork(slice,DELETE_SCAN_PARALLEL,async other=>{
   const otherDoc=other.fileId?await readDeletionDocument(ctx,other):null;
   return {entry:other,refs:deletionRefs(otherDoc,other)};
  });
  const scanError=scanned.find(x=>x?.kind==='error');
  if(scanError)throw new Error(scanError.message);
  for(const row of scanned){row.entry.assetRefs=row.refs;dirty=true;}
  // Backfill gets its own request: scanning up to 12 legacy cards already
  // spends ~24 Drive fetches, so deleting a large card in the same request
  // could exceed the Worker subrequest budget. The caller repeats while
  // pending, and the next request starts with a clean budget.
  delete catalog.document.deletePlan;
  await saveCatalog(ctx,catalog.document,catalog.fileId,catalog.etag,catalog.version,catalog.checksum);
  return {pending:true,phase:'scan',completed:remaining.length-unindexed.length+slice.length,total:remaining.length,remainingIds:ideaIds,deletedIds:[],missingIds,failures:[],permanent:true,assetDisposition:'trash'};
 }
 const shared=new Set(remaining.flatMap(x=>entryAssetRefs(x)||[]));
 const sweep=targets.length?await sweepOrphanCardFiles(ctx,catalog,targets.map(x=>String(x.ideaId)),shared):{complete:true,found:[]};
 if(!sweep.complete){
  await saveCatalog(ctx,catalog.document,catalog.fileId,catalog.etag,catalog.version,catalog.checksum);
  return {pending:true,phase:'orphan-scan',remainingIds:ideaIds,deletedIds:[],missingIds,failures:[],permanent:true,assetDisposition:'trash',retainedBatchExports:true,scannedFolders:sweep.scannedFolders,queuedFolders:sweep.queuedFolders};
 }
 const orphanByIdea=new Map();
 for(const orphan of sweep.found){if(!orphanByIdea.has(orphan.ideaId))orphanByIdea.set(orphan.ideaId,[]);orphanByIdea.get(orphan.ideaId).push(orphan);}
 const handled=new Set(),deletedIds=[],failures=[];
 const counts={trashed:0,alreadyTrashed:0,missing:0,skipped:0};
 let deletedJson=0,skippedShared=0,pendingIds=[];
 for(let i=0;i<targets.length;i++){
  const entry=targets[i],ideaId=String(entry.ideaId);
  if(deletedIds.length&&ctx.deleteFetches>30){pendingIds=targets.slice(i).map(x=>String(x.ideaId));break;}
  try{
   const doc=await readDeletionDocument(ctx,entry);
   const unique=new Map();
   for(const asset of [...driveReferencedAssets(doc),...driveReferencedAssets(doc?.idea),...driveReferencedAssets(entry),...(entryAssetRefs(entry)||[]).map(driveFileId=>({driveFileId})),...(orphanByIdea.get(ideaId)||[])]){
    const fileId=String(asset.driveFileId);
    if(!unique.has(fileId)||(!unique.get(fileId).assetId&&asset.assetId))unique.set(fileId,asset);
   }
   const toTrash=[...unique].filter(([fileId])=>fileId!==entry.fileId&&!shared.has(fileId)&&!handled.has(fileId));
   // Each trash costs a metadata check plus the PATCH, and the JSON delete
   // plus catalog save need headroom. Defer a large card to the next request
   // instead of crossing the subrequest budget mid-card; the first card
   // always proceeds so the job can never stall without progress.
   if(deletedIds.length&&ctx.deleteFetches+toTrash.length*2+6>42){pendingIds=targets.slice(i).map(x=>String(x.ideaId));break;}
   skippedShared+=[...unique.keys()].filter(fileId=>shared.has(fileId)).length;
   const cardCounts=await trashVerifiedAssets(ctx,toTrash,ideaIds);
   for(const kind of Object.keys(counts))counts[kind]+=cardCounts[kind]||0;
   for(const [fileId] of toTrash)handled.add(fileId);
   const json=await driveDeleteVerified(ctx,String(entry.fileId),meta=>meta.name==='RIVIS_IDEA_'+ideaId+'.json'&&meta.mimeType==='application/json');
   if(json.kind!=='deleted'&&json.kind!=='missing')throw new Error('JSON file outside the RIVIS folder or not owned by this card');
   if(json.kind==='deleted')deletedJson++;
   deletedIds.push(ideaId);dirty=true;
  }catch(error){failures.push({ideaId,error:String(error?.message||error).slice(0,250)});}
 }
 if(dirty){
  const deletedSet=new Set(deletedIds);
  catalog.document.ideas=entries.filter(x=>!deletedSet.has(String(x.ideaId)));
  if(!pendingIds.length)delete catalog.document.gcOrphanSweep;
  delete catalog.document.deletePlan;
  await saveCatalog(ctx,catalog.document,catalog.fileId,catalog.etag,catalog.version,catalog.checksum);
 }
 return {status:'RemovedWithTrashedAssets',permanent:true,assetDisposition:'trash',
  pending:pendingIds.length>0,remainingIds:pendingIds,deletedIds,missingIds,failures,
  trashedDriveFiles:counts.trashed,alreadyTrashedFiles:counts.alreadyTrashed,
  deletedDriveFiles:deletedJson,alreadyMissingFiles:counts.missing,
  skippedSharedAssets:skippedShared,skippedUnverifiedAssets:counts.skipped,orphanFilesFound:sweep.found.length,
  retainedDriveAssets:true,recoverableAssets:true,retainedBatchExports:true};
}

exports.handler=async(event)=>{
 if(event.httpMethod==='OPTIONS')return h.json(204,{});
 if(event.httpMethod==='POST'&&(event.headers?.origin||event.headers?.Origin||'')!==h.baseUrl())return h.json(403,{error:'Invalid request origin'});
 if(!['GET','POST'].includes(event.httpMethod))return h.json(405,{error:'Method not allowed'});
 const state=await h.activeSession(event);if(state.error)return h.json(401,{error:state.error});
 const headers=state.newCookie?{'Set-Cookie':state.newCookie}:{},folderId=state.session.user?.drive_folder_id||process.env.RIVIS_DRIVE_FOLDER_ID||'';
 if(!h.validFileId(folderId))return h.json(500,{error:'Personal RIVIS Drive folder is not initialized'},headers);
 const ctx={event,token:state.session.access_token,folderId,timing:{startedAt:Date.now(),driveCalls:0,driveMs:0,queueWaitMs:0},allowLegacyMigration:state.session.user?.email===String(process.env.RIVIS_ADMIN_EMAIL||'').trim().toLowerCase()||!state.session.user};
 try{
  if(event.httpMethod==='GET'){
   const action=event.queryStringParameters?.action||'list';
   if(action==='state'){
    const current=await getCatalog(ctx);
    if(!current){const pending=ctx.allowLegacyMigration&&h.validFileId(SPREADSHEET_ID());return h.json(200,{ok:true,timing:timingOf(ctx),storageMode:'drive-json',migrationRequired:pending,migration:{status:pending?'pending':'complete',offset:0,total:0},totalIdeas:0},headers);}
    const migration=current.document.migration||{status:'complete',offset:0,total:0};
    return h.json(200,{ok:true,timing:timingOf(ctx),storageMode:'drive-json',migrationRequired:migration.status==='pending',migration,totalIdeas:(current.document.ideas||[]).length},headers);
   }
   if(action==='list'){
    const current=await getCatalog(ctx);if(!current)return h.json(200,{ok:true,timing:timingOf(ctx),storageMode:'drive-json',migrationRequired:ctx.allowLegacyMigration&&h.validFileId(SPREADSHEET_ID()),ideas:[],total:0,ids:[]},headers);
    if(current.document.migration?.status==='pending')return h.json(200,{ok:true,timing:timingOf(ctx),storageMode:'drive-json',migrationRequired:true,migration:current.document.migration,ideas:[]},headers);
    const ideas=(current.document.ideas||[]).filter(x=>x.ideaId&&!['deleted','archived'].includes(String(x.status||'').toLowerCase())).sort((a,b)=>String(b.updatedAt||'').localeCompare(String(a.updatedAt||''))||String(a.ideaId).localeCompare(String(b.ideaId)));
    const total=ideas.length,gcPending=(current.document.ideas||[]).filter(x=>String(x.status||'').toLowerCase()==='deleted').length,gcReady=(current.document.ideas||[]).filter(x=>String(x.status||'').toLowerCase()==='deleted'&&Date.now()-Date.parse(x.deletedAt||0)>=SOFT_DELETE_GRACE_MS).length,idsOnly=['1','true','yes'].includes(String(event.queryStringParameters?.idsOnly||'').toLowerCase());
    if(idsOnly)return h.json(200,{ok:true,timing:timingOf(ctx),storageMode:'drive-json',total,ids:ideas.map(idea=>String(idea.ideaId))},headers);
    const page=Math.max(1,Math.floor(Number(event.queryStringParameters?.page)||1));
    const pageSize=Math.max(1,Math.min(100,Math.floor(Number(event.queryStringParameters?.pageSize)||20)));
    const totalPages=Math.max(1,Math.ceil(total/pageSize)),safePage=Math.min(page,totalPages),start=(safePage-1)*pageSize;
    return h.json(200,{ok:true,timing:timingOf(ctx),storageMode:'drive-json',total,page:safePage,pageSize,totalPages,ids:ideas.map(idea=>String(idea.ideaId)),gcPending,gcReady,ideas:ideas.slice(start,start+pageSize)},headers);
   }
   if(action==='load'){
    const ideaId=String(event.queryStringParameters?.ideaId||'');if(!/^[A-Za-z0-9_-]{1,128}$/.test(ideaId))return h.json(400,{error:'Invalid ideaId'},headers);
    const current=await getCatalog(ctx);if(!current)return h.json(404,{error:'Idea not found'},headers);
    if(current.document.migration?.status==='pending')return h.json(409,{error:'Legacy migration is still in progress.',migrationRequired:true},headers);
    const entry=current.document.ideas.find(x=>String(x.ideaId)===ideaId);if(!entry||!entry.fileId||['deleted','archived'].includes(String(entry.status||'').toLowerCase()))return h.json(404,{error:'Idea not found'},headers);
    const loaded=await driveReadJson(ctx,entry.fileId,'RIVIS_IDEA_'+ideaId+'.json'),doc=loaded.document;if(!doc?.idea||String(doc.idea.ideaId)!==ideaId)return h.json(409,{error:'Drive JSON document does not match its catalog entry.'},headers);
    const idea=doc.idea;idea.cloudAssets=doc.assets||[];idea.cloudPrompts=doc.prompts||[];idea.cloudGroups=doc.groups||[];idea.cloudGroupItems=doc.groupItems||[];idea.cloudGenerationLogs=doc.generationLogs||[];
    return h.json(200,{ok:true,timing:timingOf(ctx),storageMode:'drive-json',idea,prompts:doc.prompts||[],assets:doc.assets||[],groups:doc.groups||[],groupItems:doc.groupItems||[],generationLogs:doc.generationLogs||[]},headers);
   }
   return h.json(400,{error:'Unknown action'},headers);
  }
  const body=parseBody(event);if(!body)return h.json(400,{error:'Invalid JSON body'},headers);
  await acquireMutationLease(ctx);
  if(body.action==='compact'){const current=await getCatalog(ctx);if(current)await compactCatalogIfNeeded(ctx,current);return h.json(200,{ok:true},headers);}
  if(body.action==='migrate')return h.json(200,{ok:true,timing:timingOf(ctx),storageMode:'drive-json',migration:await migrateLegacyBatch(ctx,body.limit||8)},headers);
  if(body.action==='save'){
   const idea=jsonObject(body.idea),ideaId=text(idea.ideaId||id('idea'),128);if(!/^[A-Za-z0-9_-]{1,128}$/.test(ideaId))return h.json(400,{error:'Invalid ideaId'},headers);
   if(idea.demoOnly===true||/^OFFLINE-/i.test(ideaId))return h.json(400,{error:'Demo assets are not production data'},headers);
   const current=await ensureJsonCatalog(ctx);if(!current)return h.json(409,{error:'Legacy migration is required before saving. Keep RIVIS_SPREADSHEET_ID configured and open Cloud Gallery once.',migrationRequired:true},headers);
   if(current.document.migration?.status==='pending')return h.json(409,{error:'Legacy migration is still in progress.',migrationRequired:true},headers);
   const existing=current.document.ideas.find(x=>String(x.ideaId)===ideaId),existingLoaded=await readExistingIdea(ctx,ideaId,existing?.fileId||''),existingDoc=existingLoaded?.document||null;
   if(existingDoc&&String(existingDoc?.idea?.ideaId)!==ideaId)return h.json(409,{error:'Idea JSON identity mismatch'},headers);
   Object.assign(idea,{...existingDoc?.idea,...idea});
   idea.ideaId=ideaId;idea.createdAt=idea.createdAt||existingDoc?.idea?.createdAt||now();idea.updatedAt=now();idea.status=idea.status||'Saved';
   const prompts=Array.isArray(body.prompts)&&body.prompts.length?body.prompts:(Array.isArray(idea.cloudPrompts)?idea.cloudPrompts:(Array.isArray(idea.prompts)?idea.prompts:(existingDoc?.prompts||[])));
   const assets=Array.isArray(body.assets)&&body.assets.length?body.assets:(Array.isArray(idea.cloudAssets)?idea.cloudAssets:(existingDoc?.assets||[]));
   const groups=Array.isArray(body.groups)&&body.groups.length?body.groups:(Array.isArray(idea.cloudGroups)?idea.cloudGroups:(existingDoc?.groups||[]));
   const groupItems=Array.isArray(body.groupItems)&&body.groupItems.length?body.groupItems:(Array.isArray(idea.cloudGroupItems)?idea.cloudGroupItems:(existingDoc?.groupItems||[]));
   const generationLogs=Array.isArray(body.generationLogs)&&body.generationLogs.length?body.generationLogs:(Array.isArray(idea.cloudGenerationLogs)?idea.cloudGenerationLogs:(existingDoc?.generationLogs||[]));
   const migration=await migrateRedundantPackageFiles(ctx,current,ideaId,assets,body.migrateRedundantRefs);
   const migratedIds=new Set([...migration.trashedIds,...migration.alreadyTrashedIds,...migration.missingIds]);
   const keptAssets=assets.filter(a=>!migratedIds.has(String(a?.driveFileId||'')));
   if(idea.cloudAssetRefs&&Array.isArray(idea.cloudAssetRefs.packageLegacy))idea.cloudAssetRefs.packageLegacy=idea.cloudAssetRefs.packageLegacy.filter(a=>!migratedIds.has(String(a?.driveFileId||'')));
   idea.cloudAssets=keptAssets;idea.cloudPrompts=prompts;idea.cloudGroups=groups;idea.cloudGroupItems=groupItems;idea.cloudGenerationLogs=generationLogs;
   const doc=cleanJsonValue({schemaVersion:2,idea,prompts,assets:keptAssets,groups,groupItems,generationLogs,updatedAt:idea.updatedAt});
   const fileId=await writeIdeaDocument(ctx,doc,existingLoaded?.fileId||'',existingLoaded?.etag||'',existingLoaded?.version||'',existingLoaded?.checksum||'');await updateCatalogEntry(ctx,catalogSummary(doc,fileId),current);
   return h.json(200,{ok:true,timing:timingOf(ctx),storageMode:'drive-json',ideaId,migration,result:{idea:existing?'updated':'created',prompts:prompts.length,assets:keptAssets.length,groups:groups.length,groupItems:groupItems.length,generationLogs:generationLogs.length},fileId},headers);
  }
  if(body.action==='metadata'){
   const ideaId=text(body.ideaId,128);if(!/^[A-Za-z0-9_-]{1,128}$/.test(ideaId))return h.json(400,{error:'Invalid ideaId'},headers);
   const metadata=body.metadata&&typeof body.metadata==='object'&&!Array.isArray(body.metadata)?cleanJsonValue(body.metadata):null;
   const sceneUpdates=Array.isArray(body.seriesScenes)?body.seriesScenes:[];
   for(let attempt=0;attempt<4;attempt++){
    const current=await ensureJsonCatalog(ctx);if(!current)return h.json(409,{error:'Legacy migration is required before metadata sync.',migrationRequired:true},headers);
    if(current.document.migration?.status==='pending')return h.json(409,{error:'Legacy migration is still in progress.',migrationRequired:true},headers);
    const entry=current.document.ideas.find(x=>String(x.ideaId)===ideaId);
    if(!entry||!entry.fileId)return h.json(404,{error:'Idea not found'},headers);
    const loaded=await driveReadJson(ctx,entry.fileId,'RIVIS_IDEA_'+ideaId+'.json'),doc=loaded.document;
    if(!doc?.idea||String(doc.idea.ideaId)!==ideaId)return h.json(409,{error:'Drive JSON document does not match its catalog entry.'},headers);
    if(metadata)doc.idea.metadata=metadata;
    if(typeof body.metadataOutdated==='boolean')doc.idea.metadataOutdated=body.metadataOutdated;
    if(sceneUpdates.length){
     const scenes=Array.isArray(doc.idea.seriesScenes)?doc.idea.seriesScenes:[];
     for(const update of sceneUpdates){
      let index=Number.isInteger(Number(update.index))?Number(update.index):-1;
      if(update.sceneId)index=scenes.findIndex(scene=>String(scene.sceneId||'')===String(update.sceneId));
      if(index<0||index>=scenes.length)continue;
      if(update.metadata&&typeof update.metadata==='object'&&!Array.isArray(update.metadata))scenes[index].metadata=cleanJsonValue(update.metadata);
      if(typeof update.metadataOutdated==='boolean')scenes[index].metadataOutdated=update.metadataOutdated;
     }
     doc.idea.seriesScenes=scenes;
    }
    doc.idea.updatedAt=now();doc.updatedAt=doc.idea.updatedAt;
    try{
     const fileId=await writeIdeaDocument(ctx,doc,entry.fileId,loaded.etag||'',loaded.version||'',loaded.checksum||'');
     await updateCatalogEntry(ctx,catalogSummary(doc,fileId),current);
     return h.json(200,{ok:true,timing:timingOf(ctx),storageMode:'drive-json',ideaId,metadataUpdated:Boolean(metadata),scenesUpdated:sceneUpdates.length},headers);
    }catch(error){
     if(!String(error.message).includes('DRIVE_JSON_CONFLICT')||attempt===3)throw error;
     await new Promise(resolve=>setTimeout(resolve,Math.min(700,100*Math.pow(2,attempt))));
    }
   }
  }
  if(body.action==='deleteMany'||body.action==='restore'){
   const ideaIds=[...new Set((Array.isArray(body.ideaIds)?body.ideaIds:[]).map(x=>text(x,128)))];
   if(!ideaIds.length||ideaIds.length>20||ideaIds.some(x=>!/^[A-Za-z0-9_-]{1,128}$/.test(x)))return h.json(400,{error:'Invalid ideaIds'},headers);
   const result=body.action==='restore'?await restoreIdeas(ctx,ideaIds):body.permanent===true?await deleteIdeasPermanently(ctx,ideaIds):await softDeleteIdeas(ctx,ideaIds);
   if(!result)return h.json(404,{error:'Idea not found'},headers);if(result.migrationRequired)return h.json(409,{error:'Legacy migration is required before changing these items.',migrationRequired:true},headers);
   return h.json(200,{ok:true,timing:timingOf(ctx),storageMode:'drive-json',...result},headers);
  }
  if(body.action==='delete'||body.action==='archive'){
   const ideaId=text(body.ideaId,128);if(!/^[A-Za-z0-9_-]{1,128}$/.test(ideaId))return h.json(400,{error:'Invalid ideaId'},headers);
   const soft=body.action==='delete'&&body.permanent!==true?await softDeleteIdeas(ctx,[ideaId]):null;
   const result=body.action==='delete'?(body.permanent===true?await deleteIdeaPermanently(ctx,ideaId,body.batchId):soft?{...soft,ideaId}:null):await updateIdeaStatus(ctx,ideaId,'Archived');
   if(!result)return h.json(404,{error:'Idea not found'},headers);if(result.migrationRequired)return h.json(409,{error:'Legacy migration is required before changing this item.',migrationRequired:true},headers);
   return h.json(200,{ok:true,timing:timingOf(ctx),storageMode:'drive-json',...result},headers);
  }
  if(body.action==='gc'){const result=await gcDeletedIdeas(ctx,body.force===true);return h.json(200,{ok:true,timing:timingOf(ctx),storageMode:'drive-json',...result},headers);}
  return h.json(400,{error:'Unknown action'},headers);
 }catch(error){
  const timeout=error?.name==='AbortError'||error?.name==='TimeoutError'||error?.message==='Drive JSON read timed out',message=String(error?.message||''),conflict=message.includes('DRIVE_JSON_CONFLICT')||message.includes('DRIVE_JSON_QUEUE_WAIT:');
  return h.json(conflict?409:timeout?504:502,{error:error.message||'Cloud JSON operation failed'},headers);
 }finally{try{await releaseMutationLease(ctx);}catch(_){/* Lease expires automatically; do not mask the operation result. */}}
};
