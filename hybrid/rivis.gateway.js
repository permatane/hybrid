'use strict';
function createRivisGateway(options={}) {
  const direct=options.direct===true;
  const $ = id => (options.root||document).getElementById(id);
  const origin=direct?options.origin:location.origin;
  const API = direct?origin+'/api/canvas-bridge-':'/api/';
  let canvasToken='',disposed=false;
  // Persistent Canvas login: the claim token survives reloads in this
  // browser profile. It is origin-bound and revocable server-side; admin
  // management additionally needs a fresh login approval (step-up).
  const CLAIM_KEY='rivis.canvas.claim.v1';
  const loadClaim=()=>{try{const v=JSON.parse(localStorage.getItem(CLAIM_KEY)||'null');return v&&/^[A-Za-z0-9_-]{43}$/.test(v.claim||'')?v:null;}catch(_){return null;}};
  const storeClaim=(claim,email,expiresAt)=>{try{localStorage.setItem(CLAIM_KEY,JSON.stringify({claim,email:email||'',expiresAt:expiresAt||0}));}catch(_){}};
  const clearClaim=()=>{try{localStorage.removeItem(CLAIM_KEY);}catch(_){}};
  const credentials=direct?'omit':'same-origin';
  const authHeaders=()=>direct&&canvasToken?{Authorization:'Bearer '+canvasToken}:{};
  const STORAGE = 'rivis.gateway.selection.v1';
  const params = direct?new URLSearchParams():new URL(location.href).searchParams;
  const incomingChannel = params.get('channel') || '';
  const embedded=params.get('embedded')==='1'&&window.parent&&window.parent!==window&&window.parent===window.top;
  const peer=direct?null:embedded?window.parent:window.opener;
  if(!direct&&params.has('auth')&&(sessionStorage.getItem('rivis.oauth.canvasLogin')||'').startsWith('{')){location.replace('/rivis-cloud/canvas-login/?'+params);return;}
  // The hosted app and Gateway share the same origin. Neither session nor Drive tokens leave this frame.
  if(params.has('auth')&&!embedded&&window.top===window&&sessionStorage.getItem('rivis.oauth.returnToApp')==='1'){
    sessionStorage.removeItem('rivis.oauth.returnToApp');
    const returned=new URLSearchParams({auth:params.get('auth')});
    if(params.has('reason'))returned.set('reason',params.get('reason'));
    location.replace('/app/?'+returned);return;
  }
  // A separate OAuth tab must never inherit the primary tab's Canvas channel.
  const explicitChannel=/^[A-Za-z0-9_-]{16,128}$/.test(incomingChannel);
  const oauthOnly=!direct&&(params.get('oauth-only')==='1'||(!explicitChannel&&sessionStorage.getItem('rivis.oauth.only')==='1'));
  const incomingAttempt=params.get('attempt')||'';
  if(oauthOnly){
    sessionStorage.setItem('rivis.oauth.only','1');
    if(/^[a-f0-9]{48}$/.test(incomingAttempt))sessionStorage.setItem('rivis.oauth.attempt',incomingAttempt);
    sessionStorage.removeItem?.('rivis.cloud.bridge.channel');
  }else if (explicitChannel){sessionStorage.removeItem?.('rivis.oauth.only');sessionStorage.removeItem?.('rivis.oauth.attempt');sessionStorage.setItem('rivis.cloud.bridge.channel', incomingChannel);}
  const previousChannel = direct?options.channel:oauthOnly?'':(sessionStorage.getItem('rivis.cloud.bridge.channel') || '');
  const channel = /^[A-Za-z0-9_-]{16,128}$/.test(previousChannel) ? previousChannel : '';
  const helloId=Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
  let oauthWatch=null,oauthCheckBusy=false;
  let bridgePort=null, pendingPair=null, pairedEmail='';
  const inFlight=new Set();
  let config = null;
  let signedIn = false;
  let verifiedSelection = false;
  let storageInfo = null;
  let currentUser = null;
  let cloudMigrationReadyAt = 0;
  // Keep large image bytes in RIVIS; request only the chunk currently being uploaded.
  const chunkPending = new Map();
  let chunkSequence = 0;
  function remoteChunk(requestId, start, end) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end - start > 2*1024*1024) {
      return Promise.reject(new Error('Invalid RIVIS image chunk range'));
    }
    return new Promise((resolve,reject)=>{
      if (!channel || !bridgePort || !pairedEmail) { reject(new Error('RIVIS source window disconnected')); return; }
      const chunkId = String(++chunkSequence);
      const key = requestId+':'+chunkId;
      const timer = setTimeout(()=>{
        chunkPending.delete(key);
        reject(new Error('RIVIS belum mengirim potongan gambar selama 20000 ms. Pastikan tab RIVIS tetap aktif.'));
      },20000);
      chunkPending.set(key,{resolve:buffer=>{clearTimeout(timer);resolve(new Blob([buffer]));},reject:error=>{clearTimeout(timer);reject(error);}});
      try {
        bridgePort.postMessage({type:'RIVIS_CLOUD_BLOB_REQUEST',channel,requestId,chunkId,start,end});
      } catch(error){
        clearTimeout(timer);chunkPending.delete(key);reject(error);
      }
    });
  }
  function acceptRemoteChunk(event) {
    const d=event.data||{},key=String(d.requestId||'')+':'+String(d.chunkId||'');
    const pending=chunkPending.get(key);
    if (!pending) return;
    chunkPending.delete(key);
    if (d.error) {pending.reject(new Error(String(d.error)));return;}
    if (!(d.buffer instanceof ArrayBuffer) || d.buffer.byteLength!==Number(d.end)-Number(d.start)) {
      pending.reject(new Error('RIVIS sent invalid binary chunk'));return;
    }
    pending.resolve(d.buffer);
  }


  function escapeHtml(value){
    return String(value??'').replace(/[&<>"']/g,char=>({
      '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
    }[char]));
  }
  async function loadAdminUsers(){
    if(currentUser?.role!=='admin')return;
    const box=$('adminUsers');
    try{
      const data=await request('admin-users'),users=data.users||[];
      const roleActions=data.superAdmin===true;
      $('userCount').textContent=String(users.length);
      const userHtml=users.length?users.map(user=>{
        const seen=Date.parse(user.last_seen_at||'');
        const enabled=user.status==='active';
        const online=enabled&&Number.isFinite(seen)&&Date.now()-seen<=300000;
        const activity=Number.isFinite(seen)?new Date(seen).toLocaleString('id-ID',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}):'Belum login';
        const presence=!enabled?'Nonaktif':online?'Online':'Offline · '+activity;
        const admin=user.role==='admin';
        const email=escapeHtml(user.email);
        const initial=escapeHtml((user.name||user.email).trim().charAt(0).toUpperCase());
        const action=(key,icon,label,extra='')=>`<button type="button" class="${key==='delete'?'delete-user':''}" data-action="${key}" data-email="${email}" ${extra} title="${label}" aria-label="${label} · ${email}"><svg aria-hidden="true"><use href="#${icon}"/></svg></button>`;
        const role=roleActions&&user.email!==currentUser.email?action('role','shield',admin?'Jadikan pengguna':'Jadikan admin',admin?'data-role="user"':'data-role="admin"'):'';
        const toggle=admin?'':action('status',enabled?'pause':'check',enabled?'Nonaktifkan':'Aktifkan',enabled?'data-status="disabled"':'data-status="active"');
        const remove=admin?'':action('delete','trash','Hapus pengguna');
        return `<div class="admin-user">
          <span aria-hidden="true" class="avatar${admin?' admin':''}${online?' online':''}">${initial}</span>
          <div class="copy"><strong>${email}</strong><small title="${escapeHtml(user.name||'')}" >${user.superAdmin?'Super Admin':admin?'Admin':'Pengguna'} · ${presence}</small></div>
          <div class="admin-actions">${role}${toggle}${remove}</div>
        </div>`;
      }).join(''):'Belum ada pengguna.';
      box.innerHTML=userHtml;
    }catch(error){
      if(direct&&String(error.message||'').includes('ADMIN_STEP_UP_REQUIRED')){
        box.innerHTML='Untuk keamanan, kelola pengguna butuh konfirmasi login admin (berlaku 12 jam). <button type="button" id="adminStepUpBtn">Konfirmasi login admin</button>';
        $('adminStepUpBtn')?.addEventListener('click',async()=>{try{await beginCanvasLogin();await loadAdminUsers();}catch(e){box.textContent=e.message;}});
      }else box.textContent=error.message;
    }
  }
  async function adminAction(action,email,extra={}){
    await request('admin-users',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,email,...extra})});
    await loadAdminUsers();
  }
  function status(message, state='info') {
    const box = $('connectionStatus');
    if (!box) return;
    box.hidden=!message;
    box.dataset.state = state;
    box.lastElementChild.textContent = message;
  }
  function message(text) {
    $('authMessage').textContent = text;
    $('authMessage').hidden = !text;
  }
  function render() {
    const ready=signedIn&&verifiedSelection;
    const badge=$('connectionBadge');
    badge.textContent=ready?'Terhubung':signedIn?'Periksa Drive':'Belum masuk';
    updatePairingUI();
    badge.dataset.state=ready?'success':signedIn?'error':'idle';
    $('accountTitle').textContent=signedIn?(currentUser?.name||'Akun Google'):'Akun Google';
    $('accountInfo').textContent=signedIn?(currentUser?.email||'Sesi aktif'):'Gunakan Gmail yang didaftarkan admin.';
    $('loginBtn').textContent='Login';
    $('loginBtn').hidden=signedIn;
    $('loginBtn').dataset.state=signedIn?'active':'idle';
    $('logoutBtn').hidden=!signedIn;
    $('logoutBtn').disabled=!signedIn;
    $('storageState').textContent=ready?'Siap':signedIn?'Gagal':'Menunggu';
    $('storageState').dataset.state=ready?'success':signedIn?'error':'idle';
    $('folderState').textContent=ready?(storageInfo?.folder?.name||'Folder pribadi'):signedIn?'Akses belum terverifikasi':'Folder pribadi otomatis';
    if(!signedIn)$('testResult').textContent='Belum diperiksa';
    $('adminCard').hidden=currentUser?.role!=='admin';
    if(currentUser?.role!=='admin')$('adminUsers').textContent='';
  }
  async function request(path, options={}, timeoutMs=90000) {
    if(disposed||pairedEmail&&!bridgePort&&inFlight.size)throw new Error('Canvas disconnected');
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),timeoutMs);
    try {
      let response;
      try {response=await fetch(API+path,{...options,headers:{...options.headers,...authHeaders(),...(pairedEmail?{'X-RIVIS-Account':pairedEmail}:{})},credentials,cache:'no-store',signal:controller.signal});}
      catch(error){
        if(error?.name==='AbortError')throw new Error(path+': koneksi tidak merespons dalam '+Math.ceil(timeoutMs/1000)+' detik.');
        throw new Error(path+': '+(error?.message||'Koneksi ke Cloudflare gagal.'));
      }
      const raw=await response.text();
      let body={};try{body=raw?JSON.parse(raw):{};}catch(_){body={raw:raw.slice(0,500)};}
      if(response.status===401||response.status===403&&body.error==='account_changed'){closePair();canvasToken='';if(direct)clearClaim();signedIn=false;verifiedSelection=false;currentUser=null;render();}
      if(!response.ok)throw new Error((response.status===409&&String(body.error||'').startsWith('DRIVE_JSON_QUEUE_WAIT:')?'RIVIS_QUEUE_WAIT: ':'')+(body.error||body.raw||('HTTP '+response.status+' di '+path)));
      return body;
    }finally{clearTimeout(timer);}
  }
  const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  async function cloudMutation(payload,timeoutMs=90000){
    for(let attempt=0;attempt<4;attempt++){
      try{return await request('cloud-data',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)},timeoutMs);}
      catch(error){
        if(!String(error?.message||'').startsWith('RIVIS_QUEUE_WAIT:')||attempt===3)throw error;
        await delay(300*(attempt+1));
      }
    }
  }
  function progress(requestId,stage,completed,total,messageText){
    const percent=total>0?Math.min(100,Math.round(completed/total*100)):0;
    emit('RIVIS_CLOUD_PROGRESS',{requestId,stage,completed,total,percent,message:messageText||''});
    status(messageText||('Mengunggah gambar '+percent+'%...'), 'info');
  }
  async function sendBinaryChunk(init,blob,start,end,timeoutMs=48000){
    if(!bridgePort)throw new Error('Canvas disconnected');
    const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),timeoutMs);
    try {
      let response;
      try{
        const part=await blob.slice(start,end+1);
        if(!(part instanceof Blob) || part.size!==end-start+1)throw new Error('Data potongan gambar tidak lengkap.');
        response=await fetch(API+'cloud-upload-chunk',{
          method:'PUT',credentials,cache:'no-store',signal:controller.signal,
          headers:{'Content-Type':'application/octet-stream',...authHeaders(),...(pairedEmail?{'X-RIVIS-Account':pairedEmail}:{}),'X-RIVIS-Upload-Url':init.uploadUrl,
            'X-RIVIS-Mime-Type':init.mimeType,'X-RIVIS-Asset-Type':init.assetType||'','Content-Range':`bytes ${start}-${end}/${blob.size}`},
          body:part
        });
      }catch(error){
        if(error?.name==='AbortError')throw new Error('Upload chunk '+Math.floor(start/1048576+1)+' timeout setelah '+Math.ceil(timeoutMs/1000)+' detik.');
        throw new Error('Upload chunk ke Gateway gagal: '+(error?.message||'network error'));
      }
      const raw=await response.text();let body={};
      try{body=raw?JSON.parse(raw):{};}catch(_){body={};}
      if(!response.ok||body.ok!==true)throw new Error(body.error||'Upload chunk gagal HTTP '+response.status);
      return body;
    }finally{clearTimeout(timer);}
  }
  async function queryUploadStatus(init,total){
    return request('cloud-upload-chunk',{
      method:'PUT',headers:{...(pairedEmail?{'X-RIVIS-Account':pairedEmail}:{}),'X-RIVIS-Upload-Url':init.uploadUrl,'X-RIVIS-Mime-Type':init.mimeType,'X-RIVIS-Asset-Type':init.assetType||'',
        'X-RIVIS-Query-Status':'1','X-RIVIS-Total-Bytes':String(total)}
    },21000);
  }
  function emit(type, payload={}) {
    if (!channel || !bridgePort) return;
    try { bridgePort.postMessage({type, channel, ...payload,accountId:pairedEmail}); } catch (_) {}
  }
  function closePair(){
    emit('RIVIS_CLOUD_STATUS',{connected:false,verified:false});
    bridgePort?.close();bridgePort=null;if(!inFlight.size)pairedEmail='';
    pendingPair?.port.close();pendingPair=null;
    $('pairCanvasBtn').hidden=true;
    $('bridgeStatus').textContent='Belum terhubung';
    updatePairingUI();
    for(const [key,entry] of chunkPending){chunkPending.delete(key);entry.reject(new Error('Canvas disconnected'));}
  }
  async function validatePair(){
    if(!bridgePort||!pairedEmail||!signedIn||!verifiedSelection)return false;
    try{
      const session=await request('session');
      if(session.connected===true&&session.user?.email===pairedEmail)return true;
    }catch(_){}
    closePair();canvasToken='';signedIn=false;verifiedSelection=false;currentUser=null;render();return false;
  }
  function updatePairingUI(){
    const panel=$('pairCanvasPanel'),message=$('pairCanvasMessage');
    panel.hidden=direct||!channel||!signedIn||!verifiedSelection||!!bridgePort;
    if(panel.hidden)return;
    if(pendingPair)message.textContent='Login dan Drive siap. Konfirmasi koneksi Canvas untuk membuka halaman utama RIVIS.';
    else if(!peer)message.textContent='Google sudah terhubung, tetapi jendela Canvas terpisah. Kembali ke RIVIS dan tekan Periksa kembali untuk membuka Gateway baru.';
    else message.textContent='Menunggu permintaan Canvas. Jika tidak muncul, kembali ke RIVIS dan tekan Periksa kembali.';
    $('pairCanvasBtn').hidden=!pendingPair;
  }
  function notifyReady() {
    updatePairingUI();
    if (direct || !channel || !peer || !signedIn || !verifiedSelection || pendingPair || bridgePort) return;
    try { peer.postMessage({type:'RIVIS_CLOUD_HELLO', channel,helloId}, embedded?location.origin:'*'); } catch (_) {}
  }
  async function beginGoogleLogin(){
    const {url,state,proof}=await request('auth-start',{method:'POST'});
    if(new URL(url).origin!=='https://accounts.google.com')throw new Error('Alamat login Google tidak valid.');
    try{sessionStorage.setItem('rivis.oauth.pending',JSON.stringify({state,proof}));}catch{}
    closePair();
    if(embedded){sessionStorage.setItem('rivis.oauth.returnToApp','1');window.top.location.assign(url);}
    else location.assign(url);
  }
  function stopOAuthWatch(){
    if(oauthWatch){clearInterval(oauthWatch.timer);oauthWatch=null;}
  }
  async function checkOAuthCompletion(){
    const watch=oauthWatch;
    if(!watch||oauthCheckBusy)return;
    if(Date.now()>watch.expires){stopOAuthWatch();status('Waktu login habis. Kembali ke Canvas lalu tekan Periksa kembali.','warning');return;}
    oauthCheckBusy=true;
    try{
      let completed=false;try{completed=localStorage.getItem('rivis.oauth.complete.'+watch.id)==='1';}catch(_){}
      const session=await request('session',{},10000);
      // When switching an existing account, do not confuse its old cookie
      // with completion of the new OAuth attempt.
      if(oauthWatch!==watch||!session.connected||!session.user?.email||
         (watch.previousEmail===session.user.email&&!completed))return;
      stopOAuthWatch();
      try{localStorage.removeItem('rivis.oauth.complete.'+watch.id);}catch(_){}
      signedIn=true;currentUser=session.user;
      await testConnection();render();notifyReady();
      if(config?.multiUserEnabled){startActivityPulse();request('user-heartbeat',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).catch(()=>{});}
      if(currentUser?.role==='admin')await loadAdminUsers();
    }catch(_){}
    finally{oauthCheckBusy=false;}
  }
  function beginSeparateOAuth(){
    if(oauthWatch)return true;
    const random=window.crypto?.getRandomValues?.(new Uint8Array(24));
    if(!random||typeof window.open!=='function')return false;
    const attempt=Array.from(random,n=>n.toString(16).padStart(2,'0')).join('');
    const child=window.open('/rivis-cloud/?oauth-only=1&attempt='+attempt,'rivis_oauth_'+attempt,'popup=yes,width=560,height=760,resizable=yes,scrollbars=yes');
    if(!child)return false;
    const previousEmail=currentUser?.email||'';
    closePair();verifiedSelection=false;render();
    oauthWatch={id:attempt,previousEmail,expires:Date.now()+600000,timer:setInterval(checkOAuthCompletion,3000)};
    status('Selesaikan login di tab Google. Gateway ini akan mendeteksi koneksi secara otomatis.');
    return true;
  }
  async function testConnection() {
    try {
      status('Memeriksa akses Google Drive JSON...');
      const result = await request('cloud-test');
      storageInfo = result;
      verifiedSelection = result.ok === true && result.storageMode === 'drive-json';
      cloudMigrationReadyAt = 0;
      if (!verifiedSelection) throw new Error('Folder Google Drive belum dapat digunakan untuk RIVIS JSON Database.');
      status('');
      $('testResult').textContent = result.legacyMigrationAvailable?'Siap · Migrasi tersedia':'Siap';
      render();
      if(direct&&!bridgePort&&!disposed){
        bridgePort=options.port;pairedEmail=currentUser.email;
        const port=bridgePort;
        port.onmessage=event=>{
          if(bridgePort!==port||event.data?.channel!==channel)return;
          if(event.data.type==='RIVIS_CLOUD_BLOB_RESPONSE')acceptRemoteChunk(event);
          else if(event.data.type==='RIVIS_CLOUD_COMMAND')handleCanvasCommand(event);
        };
        $('bridgeStatus').textContent='Canvas terhubung · '+pairedEmail;
      }
      emit('RIVIS_CLOUD_STATUS', {connected:true, verified:true, accountRole:currentUser?.role, folderName:result.folder?.name, storageMode:'drive-json'});
      return true;
    } catch (error) {
      verifiedSelection = false;
      status('Cloud belum siap · ' + error.message, 'error');
      $('testResult').textContent = error.message;
      render();
      emit('RIVIS_CLOUD_STATUS', {connected:signedIn, verified:false});
      return false;
    }
  }
  async function disconnect() {
    try {
      stopOAuthWatch();
      await request('logout', {method:'POST', headers:{'Content-Type':'application/json'}, body:'{}'});
      closePair();
      canvasToken='';clearClaim();
      if(direct)options.onDisconnect?.();
      signedIn = false;
      if(activityPulse!==null){clearInterval(activityPulse);activityPulse=null;}
      currentUser = null;
      message('');
      verifiedSelection = false;
      storageInfo = null;
      cloudMigrationReadyAt = 0;
      render();
      status('Sesi Google diputus.', 'warning');
      emit('RIVIS_CLOUD_STATUS', {connected:false, verified:false});
    } catch (error) { status(error.message, 'error'); }
  }

  async function ensureCloudMigration(requestId,listOptions=null){
    if(!cloudMigrationReadyAt||Date.now()-cloudMigrationReadyAt>900000){
      let state=await request('cloud-data?action=state');let batches=0;
      while(state.migrationRequired){
        if(++batches>500)throw new Error('Migrasi Cloud lama melewati batas batch pengaman. Silakan ulangi dari Cloud Gallery.');
        const migrated=await cloudMutation({action:'migrate',limit:8},90000),migration=migrated.migration||{};
        progress(requestId,'migration',Number(migration.offset)||0,Number(migration.total)||0,'Migrasi data lama ke Drive JSON: '+(Number(migration.offset)||0)+' / '+(Number(migration.total)||0));
        if(!migration.done&&!migration.migrated&&Number(migration.total)>0)throw new Error('Migrasi tidak menghasilkan kemajuan. Periksa akses Spreadsheet lama dan folder Drive.');
        state=await request('cloud-data?action=state');
      }
      cloudMigrationReadyAt=Date.now();
    }
    if(!listOptions)return {ok:true,storageMode:'drive-json',migrationRequired:false};
    const params=new URLSearchParams();
    if(listOptions.idsOnly===true)params.set('idsOnly','1');
    else{
      params.set('page',String(Math.max(1,Number(listOptions.page)||1)));
      params.set('pageSize',String(Math.max(1,Math.min(100,Number(listOptions.pageSize)||20))));
    }
    return request('cloud-data?action=list&'+params.toString());
  }
  async function handleCanvasCommand(event) {
    const d = event.data || {};
    if (!bridgePort || !pairedEmail || d.type !== 'RIVIS_CLOUD_COMMAND' || d.channel !== channel || !/^[A-Za-z0-9_-]{1,128}$/.test(d.requestId||'') || inFlight.has(d.requestId) || inFlight.size>=8) return;
    const port=bridgePort,account=pairedEmail;
    const reply = (ok, result, error) => {
      if(bridgePort!==port||pairedEmail!==account)return;
      try { port.postMessage({type:'RIVIS_CLOUD_RESULT', channel, requestId:d.requestId, ok, result, error}); } catch (_) {}
    };
    inFlight.add(d.requestId);
    let heartbeat=null;
    try {
      if (!await validatePair()) throw new Error('Hubungkan Google terlebih dahulu.');
      let result;
      if(d.command==='upload'||d.command==='delete'){
        // Heartbeats prevent the UI from timing out on multi-file Drive deletes.
        heartbeat=setInterval(()=>emit('RIVIS_CLOUD_PROGRESS',{requestId:d.requestId,stage:'heartbeat',message:d.command==='delete'?'Menghapus file Google Drive…':'Cloud Gateway sedang memproses upload...'}),12000);
      }
      if (d.command === 'save') {
        const payload = d.payload || {};
        if (!payload.idea || typeof payload.idea !== 'object') throw new Error('Data idea tidak ditemukan.');
        await ensureCloudMigration(d.requestId);
        result = await cloudMutation({action:'save', idea:payload.idea, prompts:payload.prompts||[], assets:payload.assets||[], groups:payload.groups||[], groupItems:payload.groupItems||[], generationLogs:payload.generationLogs||[]});
      } else if (d.command === 'list') {
        result = await ensureCloudMigration(d.requestId,d.payload||{});
      } else if (d.command === 'load') {
        const ideaId = String(d.payload?.ideaId || '');
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(ideaId)) throw new Error('Idea ID tidak valid.');
        await ensureCloudMigration(d.requestId);
        result = await request('cloud-data?action=load&ideaId=' + encodeURIComponent(ideaId)+'&mode='+(d.payload?.mode==='explore'?'explore':'library'));
      } else if (d.command === 'upload') {
        const payload=d.payload||{};
        const streamed=payload.streamedBlob===true;
        if(!streamed&&(!(payload.blob instanceof Blob)||!payload.blob.size))throw new Error('Binary asset tidak ditemukan.');
        const total=streamed?Number(payload.size):payload.blob.size;
        if(!Number.isSafeInteger(total)||total<1||total>100*1024*1024)throw new Error('Ukuran file tidak valid untuk upload.');
        const uploadBlob=streamed?{size:total,slice:(start,end)=>remoteChunk(d.requestId,start,end)}:payload.blob;
        const initPayload={...payload};delete initPayload.blob;delete initPayload.streamedBlob;
        progress(d.requestId,'init',0,total,'Menyiapkan sesi upload Google Drive...');
        const init=await request('cloud-upload-init',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(initPayload)},24000);
        let uploaded=init.existingFileId?{id:init.existingFileId,name:init.fileName,mimeType:init.mimeType,size:total}:null;
        let offset=0,failures=0;
        const chunkSize=2*1024*1024; // Google Drive requires 256 KiB alignment.
        const started=Date.now();
        if(uploaded)progress(d.requestId,'resume',total,total,'Gambar ditemukan di Drive, memulihkan metadata aset...');
        while(!uploaded&&offset<total){
          if(Date.now()-started>12*60*1000)throw new Error('Batas waktu total upload 12 menit tercapai. Coba kembali dengan jaringan lebih stabil.');
          const end=Math.min(total,offset+chunkSize)-1;
          let part=null;
          try{part=await sendBinaryChunk(init,uploadBlob,offset,end);}
          catch(error){
            failures++;
            progress(d.requestId,'retry',offset,total,'Koneksi upload terputus. Memeriksa byte yang diterima Drive ('+failures+'/3)...');
            let resumeError='';
            try{
              const check=await queryUploadStatus(init,total);
              if(check.done&&check.file?.id){uploaded=check.file;offset=total;break;}
              const recovered=Number(check.nextStart);
              if(Number.isSafeInteger(recovered)&&recovered>offset&&recovered<=total){
                offset=recovered;failures=0;
                progress(d.requestId,'resume',offset,total,'Upload dipulihkan pada '+Math.round(offset/total*100)+'%');
                continue;
              }
            }catch(checkError){resumeError='; pemeriksaan status: '+checkError.message;}
            if(failures>=3)throw new Error('Upload gagal pada '+Math.round(offset/total*100)+'%: '+error.message+resumeError);
            await delay(500*failures);
            continue;
          }
          if(part.done&&part.file?.id){uploaded=part.file;offset=total;}
          else{
            const next=Number(part.nextStart);
            if(!Number.isSafeInteger(next)||next<=offset||next>total){
              // A 308 response without a valid Range must be reconciled before writing again.
              const check=await queryUploadStatus(init,total);
              if(check.done&&check.file?.id){uploaded=check.file;offset=total;}
              else if(Number(check.nextStart)>offset&&Number(check.nextStart)<=total)offset=Number(check.nextStart);
              else throw new Error('Google Drive tidak mengonfirmasi kemajuan upload pada '+offset+' byte.');
            }else offset=next;
          }
          failures=0;
          progress(d.requestId,'upload',offset,total,'Upload file '+Math.round(offset/total*100)+'%');
        }
        if(!uploaded?.id)throw new Error('Drive tidak mengonfirmasi file setelah semua chunk dikirim.');
        progress(d.requestId,'index',total,total,'Upload file 100% · memverifikasi aset di Drive...');
        let indexed=null;
        for(let attempt=1;attempt<=2;attempt++){
          try{
            indexed=await request('cloud-upload-complete',{method:'POST',headers:{'Content-Type':'application/json'},
              body:JSON.stringify({...init,driveFileId:uploaded.id,fileName:uploaded.name||init.fileName,
                mimeType:uploaded.mimeType||init.mimeType,size:uploaded.size||init.size})},47000);
            break;
          }catch(error){
            if(attempt>=2)throw new Error('File sudah tersimpan di Drive (ID '+uploaded.id+'), tetapi indeks ASSETS gagal: '+error.message);
            progress(d.requestId,'index-retry',total,total,'File tersimpan, mengulang verifikasi aset...');
            await delay(700);
          }
        }
        result=indexed;
        progress(d.requestId,'done',total,total,'File berhasil disimpan dan diverifikasi di Drive.');
      } else if (d.command === 'download') {
        const fileId = String(d.payload?.fileId || '');
        if (!/^[A-Za-z0-9_-]{8,128}$/.test(fileId)) throw new Error('Drive file ID tidak valid.');
        const start = Math.max(0, Number(d.payload?.start)||0);
        const chunkSize = Math.min(1024*1024, Math.max(1, Number(d.payload?.chunkSize)||1024*1024));
        result = await request('cloud-download?fileId=' + encodeURIComponent(fileId) + '&start=' + start + '&chunkSize=' + chunkSize);
      } else if (d.command === 'thumbnail') {
        const fileId = String(d.payload?.fileId || '');
        if (!/^[A-Za-z0-9_-]{8,128}$/.test(fileId)) throw new Error('Drive file ID tidak valid.');
        result = await request('cloud-thumbnail?fileId=' + encodeURIComponent(fileId));
      } else if (d.command === 'metadata') {
        const payload=d.payload||{},ideaId=String(payload.ideaId||'');
        if(!/^[A-Za-z0-9_-]{1,128}$/.test(ideaId))throw new Error('Idea ID tidak valid.');
        await ensureCloudMigration(d.requestId);
        result=await cloudMutation({
          action:'metadata',ideaId,metadata:payload.metadata||null,
          metadataOutdated:payload.metadataOutdated,
          seriesScenes:Array.isArray(payload.seriesScenes)?payload.seriesScenes:[]
        });
      } else if (d.command === 'deleteMany') {
        // One gateway pass for the whole selection; repeat only while the
        // Worker reports budgeted pending work (scan backfill or many cards).
        let remainingIds=Array.isArray(d.payload?.ideaIds)?d.payload.ideaIds.map(String):[];
        const aggregate={deletedIds:[],missingIds:[],failures:[],trashedDriveFiles:0,deletedDriveFiles:0,skippedSharedAssets:0,skippedUnverifiedAssets:0};
        for(let step=0;step<200&&remainingIds.length;step++){
          if(bridgePort!==port||pairedEmail!==account)throw new Error('Canvas terputus saat penghapusan.');
          const chunk=remainingIds.slice(0,20);
          result=await cloudMutation({action:'deleteMany',ideaIds:chunk},120000);
          aggregate.deletedIds.push(...(result.deletedIds||[]));
          aggregate.missingIds.push(...(result.missingIds||[]));
          aggregate.failures.push(...(result.failures||[]));
          aggregate.trashedDriveFiles+=Number(result.trashedDriveFiles)||0;
          aggregate.deletedDriveFiles+=Number(result.deletedDriveFiles)||0;
          aggregate.skippedSharedAssets+=Number(result.skippedSharedAssets)||0;
          aggregate.skippedUnverifiedAssets+=Number(result.skippedUnverifiedAssets)||0;
          const doneIds=new Set([...(result.deletedIds||[]),...(result.missingIds||[]),...(result.failures||[]).map(f=>String(f.ideaId))]);
          remainingIds=remainingIds.filter(id=>!doneIds.has(id));
          if(result?.pending!==true&&!remainingIds.length)break;
          if(result?.phase==='scan')progress(d.requestId,'delete-scan',Number(result.completed)||0,Number(result.total)||0,'Memeriksa referensi gambar '+(Number(result.completed)||0)+'/'+(Number(result.total)||0)+'…');
          else progress(d.requestId,'delete-trash',aggregate.deletedIds.length,aggregate.deletedIds.length+remainingIds.length,'Memindahkan gambar ke Trash…');
          if(result?.pending!==true&&remainingIds.length&&!doneIds.size)throw new Error('Penghapusan tidak menghasilkan kemajuan. Klik Hapus lagi untuk melanjutkan.');
        }
        if(remainingIds.length)throw new Error('Penghapusan masih sebagian. Klik Hapus lagi untuk melanjutkan.');
        result={...result,...aggregate,pending:false};
      } else if (d.command === 'archive' || d.command === 'delete') {
        if(d.command==='archive'){
          await ensureCloudMigration(d.requestId);
          result=await cloudMutation({action:'archive',ideaId:d.payload?.ideaId},45000);
        }else{
          // Each Worker request performs a bounded scan or trash batch. Keep
          // the Canvas operation alive across confirmed partial responses.
          const body=JSON.stringify({action:'delete',ideaId:d.payload?.ideaId,batchId:d.payload?.batchId});
          for(let step=0;step<600;step++){
            if(bridgePort!==port||pairedEmail!==account)throw new Error('Canvas terputus saat penghapusan.');
            result=await cloudMutation(JSON.parse(body),120000);
            if(result?.pending!==true)break;
            const done=Number(result.completed)||0,total=Number(result.total)||0;
            const label=result.phase==='scan'?'Memeriksa referensi gambar':'Memindahkan gambar ke Trash';
            progress(d.requestId,'delete-'+result.phase,done,total,label+' '+done+'/'+total+'…');
          }
          if(result?.pending===true)throw new Error('Penghapusan masih sebagian. Klik Hapus lagi untuk melanjutkan.');
        }
      } else if (d.command === 'restore') {
        result=await cloudMutation({action:'restore',ideaIds:(d.payload?.ideaIds||[]).map(String)},45000);
      } else if (d.command === 'gc') {
        result=await cloudMutation({action:'gc'},120000);
      } else throw new Error('Perintah Cloud Gallery tidak dikenal.');
      if(result?.timing)console.info('[RIVIS timing]',d.command,result.timing);
      reply(true, result, null);
    } catch (error) {
      status('Operasi Cloud gagal · '+String(error?.message||error).slice(0,250),'error');
      reply(false, null, error.message || 'Cloud operation failed');
    } finally {
      inFlight.delete(d.requestId);if(!bridgePort&&!inFlight.size)pairedEmail='';
      if(heartbeat!==null)clearInterval(heartbeat);
      for(const [key,pending] of chunkPending){
        if(key.startsWith(d.requestId+':')){chunkPending.delete(key);pending.reject(new Error('Upload request ended'));}
      }
    }
  }
  // Only the bootstrap message uses window.postMessage. A transferred port never
  // sends private payloads to a wildcard or a navigated opener.
  if(!direct)window.addEventListener('message', event => {
    if (!channel || !peer || event.source !== peer || event.data?.channel!==channel) return;
    if(embedded&&event.origin!==location.origin)return;
    if(event.data.type!=='RIVIS_CLOUD_ACK'||event.data.protocol!==2||event.ports?.length!==1)return;
    if(!embedded&&event.origin!=='null'&&!/^https:\/\//.test(event.origin))return;
    if(bridgePort||pendingPair||inFlight.size){event.ports[0].close();return;}
    if(!signedIn||!verifiedSelection||!currentUser?.email){event.ports[0].close();return;}
    pendingPair={port:event.ports[0],origin:event.origin,email:currentUser.email};
    $('bridgeStatus').textContent='Permintaan koneksi dari '+(event.origin==='null'?'Canvas sandbox (origin tidak diketahui)':event.origin)+' · '+currentUser.email;
    updatePairingUI();
    if(embedded)approvePair();
  });
  function approvePair(){
    if(!pendingPair||!signedIn||!verifiedSelection||pendingPair.email!==currentUser?.email)return;
    if(!embedded&&!window.confirm('Izinkan '+(pendingPair.origin==='null'?'Canvas sandbox yang baru Anda buka':pendingPair.origin)+' membaca dan mengubah Library Google Drive untuk '+pendingPair.email+'? Lanjut hanya jika Anda sendiri membuka RIVIS.'))return;
    bridgePort=pendingPair.port;pairedEmail=pendingPair.email;pendingPair=null;
    const port=bridgePort;
    port.onmessage=event=>{
      if(bridgePort!==port||event.data?.channel!==channel)return;
      if(event.data.type==='RIVIS_CLOUD_BLOB_RESPONSE')acceptRemoteChunk(event);
      else if(event.data.type==='RIVIS_CLOUD_COMMAND')handleCanvasCommand(event);
    };
    $('pairCanvasBtn').hidden=true;
    $('bridgeStatus').textContent='Canvas terhubung · '+pairedEmail;
    updatePairingUI();
    emit('RIVIS_CLOUD_STATUS',{connected:true,verified:true,accountRole:currentUser?.role,folderName:storageInfo?.folder?.name,storageMode:'drive-json'});
  }
  async function init() {
    $('gatewayOrigin').textContent = origin;
    $('oauthRedirect').textContent = origin + '/rivis-cloud/callback';
    const auth = params.get('auth');
    const reason = auth === 'failed' ? params.get('reason') : auth;
    const errors = {
      not_registered:'Gmail belum terdaftar. Pilih akun yang didaftarkan admin RIVIS.',
      account_disabled:'Akun RIVIS dinonaktifkan. Hubungi administrator.',
      google_denied:'Login Google dibatalkan atau ditolak.',
      state_missing:'Google tidak mengembalikan parameter state. Mulai ulang dari Connect Google.',
      state_expired:'Waktu login habis. Klik Connect Google dan selesaikan dalam 10 menit.',
      state_cookie_missing:'Cookie login tidak ditemukan. Gunakan browser yang sama dan izinkan cookie.',
      state_mismatch:'Sesi login berubah. Ulangi login di satu tab.',
      drive_permission_required:'Klik Connect Google lagi dan centang izin Google Drive.',
      drive_folder_failed:'Folder pribadi gagal dibuat. Periksa izin dan kuota Google Drive lalu coba lagi.',
      callback_google_identity_failed:'Email Google belum dapat diverifikasi.',
      callback_account_authorization_failed:'Verifikasi pengguna di D1 gagal. Hubungi administrator.',
      callback_session_encryption_failed:'Sesi tidak dapat disimpan. Administrator perlu memeriksa RIVIS_SESSION_SECRET.',
      callback_token_exchange_failed:'Google menolak pertukaran kode login. Periksa konfigurasi OAuth.',
      callback_oauth_credentials_failed:'Kredensial OAuth belum tersedia.',
      no_access_token:'Google tidak mengirim token akses.'
    };
    if (auth && auth !== 'connected') message(Object.hasOwn(errors,reason) ? errors[reason] : 'Login gagal ('+(reason||'unknown')+'). Coba lagi.');
    if (auth) history.replaceState(null, '', location.pathname + (channel ? '?channel=' + encodeURIComponent(channel)+(embedded?'&embedded=1':'') : ''));
    if(auth)sessionStorage.removeItem?.('rivis.oauth.pending');
    $('pairCanvasBtn').hidden=true;
    $('pairCanvasBtn').addEventListener('click',approvePair);
    $('loginBtn').addEventListener('click',async event=>{
      event.preventDefault();
      const link=$('loginBtn');
      if(link.dataset.busy||signedIn)return;
      link.dataset.busy='1';
      try{
        if(direct){await beginCanvasLogin();return;}
        if(!embedded&&!oauthOnly&&channel&&window.opener&&beginSeparateOAuth())return;
        await beginGoogleLogin();
      }catch(error){status(error.message,'error');}
      finally{delete link.dataset.busy;}
    });
    $('logoutBtn').addEventListener('click', disconnect);
    $('addUserForm').addEventListener('submit',async event=>{event.preventDefault();const email=$('newUserEmail').value.trim();try{await adminAction('add',email);$('newUserEmail').value='';status('Akses akun berhasil ditambahkan: '+email,'success');}catch(error){status(error.message,'error');}});
    $('adminUsers').addEventListener('click',async event=>{
      const button=event.target.closest('button[data-action]');
      if(!button||button.disabled)return;
      const {action,email,role,status:nextStatus}=button.dataset;
      const deleting=action==='delete';
      // Gemini Canvas runs in a sandboxed iframe where window.confirm is
      // blocked and silently returns false, so these buttons looked dead.
      // Use an inline two-tap confirmation instead: first tap arms the
      // button for 6 seconds, second tap executes.
      if(button.dataset.confirm!=='1'){
        for(const other of $('adminUsers').querySelectorAll?.('button[data-confirm]')||[])delete other.dataset.confirm;
        button.dataset.confirm='1';
        const label=action==='role'?(role==='admin'?'Jadikan admin':'Jadikan pengguna biasa')+' · '+email
          :action==='status'?(nextStatus==='active'?'Aktifkan':'Nonaktifkan')+' akses '+email
          :'Hapus '+email+' dari RIVIS (akses dicabut, file Drive tetap ada)';
        status(label+'? Klik tombol yang sama sekali lagi untuk konfirmasi.','warning');
        setTimeout(()=>{delete button.dataset.confirm;},6000);
        return;
      }
      delete button.dataset.confirm;
      button.disabled=true;
      try{
        await adminAction(action,email,{role,status:nextStatus});
        status(deleting?'Pengguna '+email+' dihapus dari RIVIS.':'Pengaturan akun diperbarui.','success');
      }catch(error){status(error.message,'error');}
      finally{button.disabled=false;}
    });

    if(direct){
      $('gatewayVersion').textContent='v1.6.8';
      render();status('');
      const saved=loadClaim();
      if(saved&&(!saved.expiresAt||saved.expiresAt>Date.now())){
        canvasToken=saved.claim;
        try{
          const session=await request('session',{},15000);
          if(!session.connected||!session.user?.email||(saved.email&&saved.email!==session.user.email))throw Error('Sesi Canvas tersimpan tidak aktif');
          signedIn=true;currentUser=session.user;render();
          if(await testConnection()){
            startActivityPulse();
            request('user-heartbeat',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).catch(()=>{});
            if(currentUser?.role==='admin')await loadAdminUsers();
          }
        }catch(_){canvasToken='';clearClaim();signedIn=false;currentUser=null;render();status('');}
      }else if(saved)clearClaim();
      return;
    }
    if(oauthOnly&&params.get('oauth-only')==='1'&&!auth){
      try{await beginGoogleLogin();}catch(error){status(error.message,'error');}
      return;
    }
    try {
      const [cfg, session] = await Promise.all([request('gateway-config'), request('session')]);
      config = cfg;
      $('gatewayVersion').textContent = /^[0-9]+\.[0-9]+\.[0-9]+$/.test(String(cfg.gatewayVersion || '')) ? 'v' + cfg.gatewayVersion : '—';
      signedIn = !!session.connected;
      currentUser = session.user || null;
      if (config.oauthConfigured===false) throw new Error('Google OAuth Gateway belum dikonfigurasi (client dan session secret).');
      if (!config.storageConfigured) throw new Error('Multi-user Gateway belum dikonfigurasi. Periksa D1 binding RIVIS_DB.');
      if (signedIn) {
        if(config.multiUserEnabled) request('user-heartbeat',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).catch(()=>{});
        if(config.multiUserEnabled) startActivityPulse();
        await testConnection();
        if(currentUser?.role==='admin')await loadAdminUsers();
      } else if(auth==='connected'||(session.reason && session.reason!=='not_connected')){
        status(Object.hasOwn(errors,session.reason) ? errors[session.reason] : 'Sesi Gateway tidak aktif ('+(session.reason||'cookie_missing')+'). Izinkan cookie dan login ulang.', 'error');
      } else status('');
    } catch (error) { status('Gateway belum siap · ' + error.message, 'error'); }
    render();
    if(oauthOnly&&auth==='connected'&&signedIn){
      const attempt=sessionStorage.getItem('rivis.oauth.attempt')||'';
      if(/^[a-f0-9]{48}$/.test(attempt))try{localStorage.setItem('rivis.oauth.complete.'+attempt,'1');}catch(_){}
      status('Login berhasil. Kembali ke tab Gateway RIVIS yang pertama; jangan tutup tab pertama.','success');
    }
    notifyReady();
  }
  let activityPulse=null;
  function startActivityPulse(){
    if(activityPulse!==null)clearInterval(activityPulse);
    if(!signedIn)return;
    activityPulse=setInterval(()=>{
      if(bridgePort)validatePair();
      if(document.visibilityState==='visible'){
        request('user-heartbeat',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})
          .then(()=>{if(currentUser?.role==='admin')loadAdminUsers();}).catch(()=>{});
      }
    },60000);
  }
  const visibilityChanged=()=>{
      if(disposed)return;
      if(document.visibilityState==='visible'&&oauthWatch)checkOAuthCompletion();
      if(document.visibilityState==='visible'&&signedIn){
        notifyReady();
        if(bridgePort)validatePair();
        request('user-heartbeat',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})
          .then(()=>{if(currentUser?.role==='admin')loadAdminUsers();}).catch(()=>{});
      }
  };
  if(typeof document.addEventListener==='function')document.addEventListener('visibilitychange',visibilityChanged);
  let loginCleanup=null;
  function beginCanvasLogin(){
    if(disposed||loginCleanup)return Promise.resolve();
    // Open synchronously from the Login click; the relay survives Google's opener isolation.
    const bytes=crypto.getRandomValues(new Uint8Array(32));
    const claim=btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
    const attempt=Array.from(crypto.getRandomValues(new Uint8Array(24)),b=>b.toString(16).padStart(2,'0')).join('');
    const popup=window.open(origin+'/rivis-cloud/canvas-login/?channel='+attempt,'rivis_canvas_login_'+attempt,'popup=yes,width=540,height=740,resizable=yes,scrollbars=yes');
    if(!popup)throw Error('Popup login diblokir browser. Izinkan popup untuk RIVIS.');
    status('Selesaikan login dan konfirmasi Google di jendela autentikasi.');
    return new Promise((resolve,reject)=>{
      let relay='',hello=false,busy=false,finished=false;
      const started=Date.now(),deadline=started+600000;
      let timer;
      function cleanup(){finished=true;clearInterval(timer);window.removeEventListener('message',receive);loginCleanup=null;try{popup.close();}catch{}}
      loginCleanup=()=>{cleanup();resolve();};
      async function receive(e){
        if(e.origin!==origin||e.source!==popup||e.data?.channel!==attempt||finished)return;
        if(e.data.type==='RIVIS_CANVAS_LOGIN_HELLO'&&!hello){
          hello=true;
          try{
            const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(claim));
            if(finished)return;
            popup.postMessage({type:'RIVIS_CANVAS_LOGIN_START',channel:attempt,claimHash:Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')},origin);
          }catch(e){cleanup();reject(e);}
        }else if(hello&&e.data.type==='RIVIS_CANVAS_LOGIN_RELAY'&&/^[A-Za-z0-9_-]{43}$/.test(e.data.id||'')&&!relay){relay=e.data.id;poll();}
      }
      async function poll(){
        if(finished||busy)return;
        if(Date.now()>deadline||(!relay&&Date.now()-started>30000)){cleanup();reject(Error('Login belum selesai atau jendela diblokir. Coba lagi.'));return;}
        if(!relay)return;
        busy=true;
        try{
          const r=await fetch(origin+'/api/canvas-auth',{method:'POST',credentials:'omit',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'claim',id:relay,claim}),signal:AbortSignal.timeout(12000)});
          if(finished)return;
          if([403,404,410].includes(r.status)){cleanup();reject(Error('Login tidak valid atau telah kedaluwarsa. Coba lagi.'));return;}
          if(!r.ok)return;
          const data=await r.json();
          if(!data.ready||finished)return;
          cleanup();canvasToken=claim;
          const session=await request('session');
          if(session.connected&&session.user?.email)storeClaim(claim,session.user.email,data.accessExpiresAt);
          if(!session.connected||!session.user?.email)throw Error('Sesi Canvas tidak aktif');
          signedIn=true;currentUser=session.user;render();
          if(!await testConnection()){
            status('Cloud belum siap. Logout kemudian login kembali untuk mencoba lagi.','error');
          }
          if(disposed)return resolve();
          startActivityPulse();
          request('user-heartbeat',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).catch(()=>{});
          if(currentUser?.role==='admin')await loadAdminUsers();
          resolve();
        }catch(error){
          if(finished){if(!signedIn)canvasToken='';reject(error);}
          // Transient polling failures retry until the deadline; no cookie fallback.
        }finally{busy=false;}
      }
      window.addEventListener('message',receive);
      timer=setInterval(poll,2000);
    });
  }
  init();
  return {dispose(){disposed=true;loginCleanup?.();canvasToken='';if(activityPulse!==null)clearInterval(activityPulse);document.removeEventListener?.('visibilitychange',visibilityChanged);closePair();}};
}
if(typeof window!=='undefined'){
  window.RIVIS_CREATE_GATEWAY=createRivisGateway;
  if(!window.RIVIS_GATEWAY_ORIGIN)createRivisGateway();
}

window.RIVIS_MOUNT_CANVAS_GATEWAY=function(host,options){
 const root=host.attachShadow({mode:"open"});
 const style=document.createElement("style");style.textContent=":host{color-scheme:dark;--bg:#0a0d14;--panel:#141923;--line:#28303e;--fg:#f3f6fb;--muted:#a1aec2;--mint:#63e6c0;--red:#ff929f;--pad:22px;font-size:14px;line-height:1.45;font-family:system-ui,-apple-system,\"Segoe UI\",Roboto,Arial,sans-serif}\n*{box-sizing:border-box}\n[hidden],.sprite{display:none!important}\n:host{margin:0;background:radial-gradient(ellipse 660px 360px at 50% 0,#10272d80,transparent),var(--bg);min-height:0;color:var(--fg)}\nmain{max-width:760px;margin:auto;padding:16px 20px 24px}\nheader,.row,.section-title,.actions,.admin-actions,form,summary,footer,.admin-user{display:flex;align-items:center}\nheader,.row,.admin-user{gap:14px}\nheader{margin:0 2px 24px}\nsvg{width:19px;height:19px;flex:none;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}\n.logo,.tile,.avatar{display:grid;place-items:center;flex:none}\n.logo{width:48px;height:48px;border-radius:15px;background:linear-gradient(140deg,#91f6ce,#3ad7bd);color:#083b35;box-shadow:0 5px 26px #3ad7bd15}\n.logo svg{width:30px;height:30px}\nh1,h2,p,dl,dd{margin:0}\n.brand{font-size:11px;letter-spacing:.22em;font-weight:800;color:var(--mint)}\nh1{font-size:25px;letter-spacing:-.045em;line-height:1.2}\nh2{font-size:15px;letter-spacing:-.02em;font-weight:650}\n.pill,#storageState{font-size:12px;font-weight:600;white-space:nowrap;color:var(--muted)}\n.pill{margin-left:auto;border-radius:99px;display:flex;align-items:center;gap:7px;border:1px solid var(--line);padding:6px 11px;background:#171d27}\n.pill:before{content:\"\";width:7px;height:7px;border-radius:50%;background:currentColor}\n.pill[data-state=success]{background:#10332d;border-color:#205147}\n[data-state=success],.pill[data-state=success],#storageState[data-state=success]{color:var(--mint)}\n[data-state=error],#storageState[data-state=error],#authMessage{color:var(--red)}\n.notice{margin:0 0 12px;border-radius:12px;padding:11px 15px;background:#1b2230;font-size:13px;overflow-wrap:anywhere}\n#authMessage,.notice[data-state=error]{background:#361f2a}\n.card{background:var(--panel);border:1px solid var(--line);border-radius:18px;margin-bottom:14px;padding:0 var(--pad);box-shadow:0 6px 20px #00000012}\n.row{padding:19px 0}\n.storage,.admin-user{border-top:1px solid var(--line)}\n.tile,.avatar{width:38px;height:38px;border-radius:12px;color:#99baff;background:#212f48}\n.account .tile{background:#f4f7fb}\n.google{width:21px;height:21px;stroke:none}\n.copy{flex:1;min-width:0;overflow-wrap:anywhere}\n.copy p,small{display:block;margin-top:3px;color:var(--muted);font-size:12px}\nbutton,.button,input{font:inherit;font-size:13px;min-height:42px;border-radius:11px;border:1px solid var(--line);color:inherit}\nbutton,.button,summary{cursor:pointer;font-weight:600}\nbutton,.button{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:0 13px;background:#202836;text-decoration:none;white-space:nowrap;transition:background .15s,color .15s}\nbutton:hover,.button:hover{background:#303b4d}\nbutton:disabled{opacity:.55;cursor:wait}\n.primary{background:var(--mint);color:#082e29;border-color:transparent;font-weight:700}\n.primary:hover{background:#96f4d6}\n:focus-visible{outline:2px solid var(--mint);outline-offset:3px}\n.actions,form,.section-title,summary{gap:10px}\n#logoutBtn,.admin-actions button{padding:0;width:42px;color:var(--muted)}\n#loginBtn[data-state=active]{background:#202836;color:var(--fg);border-color:#333d4e}\n#loginBtn[data-state=active]:hover{background:#303b4d}\n.section-title{padding:19px 0 15px;color:var(--mint)}\n.section-title h2{color:var(--fg);font-size:17px}\n#userCount{font-size:12px;border-radius:8px;padding:2px 8px;color:#c7d3e5;background:#293344;font-weight:650}\nform{margin-bottom:16px}\ninput{background:#0e121b;flex:1;min-width:0;padding:0 13px;border-color:#333c4c}\ninput::placeholder{color:#8492aa}\n.admin-user{padding:14px 0}\n.avatar{position:relative;border-radius:50%;font-weight:700;font-size:14px}\n.avatar.admin{background:#342c4e;color:#cdb9ff}\n.avatar:after{content:\"\";position:absolute;right:0;bottom:0;width:9px;height:9px;border-radius:50%;border:2px solid var(--panel);background:#78869a}\n.avatar.online:after{background:var(--mint)}\n.admin-user strong{font-size:14px;font-weight:600;overflow-wrap:anywhere}\n.admin-actions{gap:4px}\n.admin-actions button{background:transparent;border:0}\n.admin-actions button:hover{background:#283244;color:#fff}\n.admin-actions .delete-user,#logoutBtn:hover{color:var(--red)}\n.admin-actions .delete-user:hover{background:#40232e;color:#ffb6bb}\n.admin-actions button[data-confirm=\"1\"]{background:#4a3418;color:#ffd28a;outline:2px solid #e3a72f;outline-offset:-2px}\nsummary{padding:15px 0;color:#c0cadd;list-style:none;font-size:13px}\nsummary::-webkit-details-marker{display:none}\n.chevron{margin-left:auto}\ndetails[open] .chevron{transform:rotate(180deg)}\ndl{border-top:1px solid var(--line);display:grid;grid-template-columns:auto 1fr;gap:12px 22px;padding:16px 0;font-size:12px}\ndt,footer{color:var(--muted)}\ndd{overflow-wrap:anywhere;min-width:0}\nfooter{justify-content:center;gap:5px;font-size:11px;padding:4px 0;color:#8896ab}\n@media(max-width:580px){\n :host{--pad:15px}\n main{padding:24px 12px}\n header,.row,.admin-user{gap:10px}\n header{margin-bottom:18px}\n h1{font-size:20px}\n .logo{width:40px;height:40px;border-radius:12px}\n .logo svg{width:25px;height:25px}\n .brand{font-size:10px}\n .pill{font-size:11px;padding:5px 8px}\n .card{border-radius:15px;margin-bottom:12px}\n .row{padding:14px 0}\n .account{flex-wrap:wrap}\n .actions{width:100%;margin-top:3px}\n #loginBtn{flex:1}\n .tile{width:34px;height:34px}\n .avatar{width:30px;height:30px;font-size:12px}\n .admin-user{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:8px;padding:12px 0}\n .admin-user strong{font-size:13px}\n .admin-user small{font-size:11px}\n .admin-actions{gap:0}\n .admin-actions button{width:36px;min-height:42px}\n form{gap:7px}\n form button{padding:0 10px}\n input{font-size:16px;padding:0 10px}\n dl{grid-template-columns:1fr;gap:3px}\n dd{margin-bottom:6px}\n}\n@media(max-width:355px){\n .admin-user{grid-template-columns:auto minmax(0,1fr)}\n .admin-actions{grid-column:2;gap:0}\n .admin-actions:empty{display:none}\n .admin-actions button{background:#202836;flex:1}.admin-actions button+button{margin-left:6px}\n h1{font-size:18px}\n .pill{font-size:10px}\n}\n/* Keep icon spacing on older embedded browsers without flex gap. */\n@media(min-width:581px){.admin-user{display:grid;grid-template-columns:auto minmax(0,1fr) auto}}\nheader,.row,.section-title,form,summary{display:grid;grid-template-columns:auto minmax(0,1fr) auto}\n.section-title{grid-template-columns:auto auto auto;justify-content:start}\nform{grid-template-columns:minmax(0,1fr) auto}\n.pill,.actions,.primary,footer{gap:0}\n.pill:before{margin-right:7px}\n.actions #logoutBtn{margin-left:8px}\n.primary svg,footer span{margin-right:5px}\nfooter span{margin-left:5px}\n@media(max-width:580px){\n .account{grid-template-columns:auto minmax(0,1fr)}\n .actions{grid-column:1/-1}\n}\n\n.pairing{padding:18px var(--pad);border-color:#3d776a}.pairing h2{color:var(--mint);font-size:17px}.pairing p{margin:8px 0 12px;color:var(--muted);font-size:13px;line-height:1.6}.pairing button{width:100%;min-height:44px}\n\n/* Embedded account panel stays compact on mobile. */\n@media(max-width:520px){main{padding:18px 12px}header{margin-bottom:16px}}\n\n:host{display:block;overflow:auto;flex:1;min-height:0;width:100%}main{max-width:100%;padding:16px}header{margin-bottom:16px}";
 const template=document.createElement("template");template.innerHTML="\n  <svg class=\"sprite\" xmlns=\"http://www.w3.org/2000/svg\" aria-hidden=\"true\">\n    <symbol id=\"cloud\" viewBox=\"0 0 24 24\"><path d=\"M7 19a5 5 0 0 1-1-9.9A7 7 0 0 1 19.6 11 4 4 0 0 1 19 19H7Z\"/><path d=\"m9 13 3-3 3 3m-3-3v6\"/></symbol>\n    <symbol id=\"exit\" viewBox=\"0 0 24 24\"><path d=\"M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5m5-13 5 5-5 5m5-5H9\"/></symbol>\n    <symbol id=\"folder\" viewBox=\"0 0 24 24\"><path d=\"M3 7V6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Zm0 4h18\"/></symbol>\n    <symbol id=\"people\" viewBox=\"0 0 24 24\"><circle cx=\"9\" cy=\"8\" r=\"3.5\"/><path d=\"M2 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1m0-15a3.5 3.5 0 0 1 0 6m2 3a5 5 0 0 1 4 5v1\"/></symbol>\n    <symbol id=\"plus\" viewBox=\"0 0 24 24\"><path d=\"M5 12h14M12 5v14\"/></symbol>\n    <symbol id=\"shield\" viewBox=\"0 0 24 24\"><path d=\"M12 2 4 5v6q0 7 8 11 8-4 8-11V5Z\"/><path d=\"m9 12 2 2 4-4\"/></symbol>\n    <symbol id=\"pause\" viewBox=\"0 0 24 24\"><circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M10 9v6m4-6v6\"/></symbol>\n    <symbol id=\"check\" viewBox=\"0 0 24 24\"><circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"m8 12 3 3 5-6\"/></symbol>\n    <symbol id=\"trash\" viewBox=\"0 0 24 24\"><path d=\"M3 6h18M9 6V3h6v3M5 6l1 13a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-13m-9 4v7m4-7v7\"/></symbol>\n    <symbol id=\"pulse\" viewBox=\"0 0 24 24\"><path d=\"M2 12h5l3-9 4 18 3-9h5\"/></symbol>\n    <symbol id=\"down\" viewBox=\"0 0 24 24\"><path d=\"m6 9 6 6 6-6\"/></symbol>\n  </svg>\n  <main>\n    <header>\n      <span class=\"logo\"><svg aria-hidden=\"true\"><use href=\"#cloud\"/></svg></span>\n      <div><p class=\"brand\">RIVIS</p><h1>Cloud Gateway</h1></div>\n      <span id=\"connectionBadge\" class=\"pill\">Memeriksa</span>\n    </header>\n    <div id=\"connectionStatus\" class=\"notice\" role=\"status\"><span>Memeriksa koneksi\u2026</span></div>\n    <div id=\"authMessage\" class=\"notice\" role=\"alert\" hidden></div>\n    <section class=\"card\" aria-label=\"Koneksi Google\">\n      <div class=\"row account\">\n        <span class=\"tile\">\n          <svg viewBox=\"0 0 24 24\" aria-hidden=\"true\" class=\"google\"><path fill=\"#4285f4\" d=\"M22.6 12.2c0-.8-.1-1.5-.2-2.2H12v4.2h6a5.2 5.2 0 0 1-2.2 3.4v2.8h3.6c2.1-2 3.2-4.8 3.2-8.2Z\"/><path fill=\"#34a853\" d=\"M12 23c3 0 5.5-1 7.4-2.6l-3.6-2.8a6.7 6.7 0 0 1-10-3.5H2.1V17A11 11 0 0 0 12 23Z\"/><path fill=\"#fbbc05\" d=\"M5.8 14.1a7 7 0 0 1 0-4.2V7H2.1a11 11 0 0 0 0 10Z\"/><path fill=\"#ea4335\" d=\"M12 5.4c1.7 0 3.2.6 4.3 1.7L19.6 4A11 11 0 0 0 2.1 7l3.7 2.9A6.6 6.6 0 0 1 12 5.4Z\"/></svg>\n        </span>\n        <div class=\"copy\"><h2 id=\"accountTitle\">Akun Google</h2><p id=\"accountInfo\">Gunakan Gmail yang didaftarkan admin.</p></div>\n        <div class=\"actions\"><button id=\"loginBtn\" type=\"button\" class=\"button primary\" hidden>Login</button>\n        <button id=\"logoutBtn\" aria-label=\"Logout\" title=\"Logout\" hidden><svg aria-hidden=\"true\"><use href=\"#exit\"/></svg> Logout</button></div>\n      </div>\n      <div class=\"row storage\">\n        <span class=\"tile\"><svg aria-hidden=\"true\"><use href=\"#folder\"/></svg></span>\n        <div class=\"copy\"><h2>Google Drive</h2><p id=\"folderState\">Memeriksa folder\u2026</p></div>\n        <span id=\"storageState\">Menunggu</span>\n      </div>\n    </section>\n    <section class=\"card pairing\" id=\"pairCanvasPanel\" hidden aria-label=\"Koneksi Canvas\">\n      <h2>Hubungkan Canvas RIVIS</h2>\n      <p id=\"pairCanvasMessage\" aria-live=\"polite\">Menunggu permintaan Canvas\u2026</p>\n      <button id=\"pairCanvasBtn\" class=\"primary\" type=\"button\" hidden>Izinkan Canvas ini</button>\n    </section>\n    <section class=\"card users\" id=\"adminCard\" hidden>\n      <div class=\"section-title\"><svg aria-hidden=\"true\"><use href=\"#people\"/></svg><h2>Pengguna</h2><span id=\"userCount\"></span></div>\n      <form id=\"addUserForm\">\n        <input id=\"newUserEmail\" type=\"email\" aria-label=\"Gmail pengguna baru\" placeholder=\"nama@gmail.com\" required autocomplete=\"off\" autocapitalize=\"none\" spellcheck=\"false\">\n        <button class=\"primary\" type=\"submit\"><svg aria-hidden=\"true\"><use href=\"#plus\"/></svg>Tambah</button>\n      </form>\n      <div id=\"adminUsers\">Memuat daftar akun\u2026</div>\n    </section>\n    <details class=\"card\">\n      <summary><svg aria-hidden=\"true\"><use href=\"#pulse\"/></svg>Diagnostik koneksi<svg class=\"chevron\" aria-hidden=\"true\"><use href=\"#down\"/></svg></summary>\n      <dl>\n        <dt>Drive JSON Database</dt><dd id=\"testResult\">Belum diperiksa</dd>\n        <dt>Canvas Bridge</dt><dd id=\"bridgeStatus\">Belum terhubung</dd>\n        <dt>Gateway</dt><dd id=\"gatewayOrigin\">\u2014</dd>\n        <dt>OAuth Redirect URI</dt><dd id=\"oauthRedirect\">\u2014</dd>\n      </dl>\n    </details>\n    <footer>RIVIS <span>\u00b7</span> Gateway <span id=\"gatewayVersion\">\u2014</span></footer>\n  </main>\n";
 root.append(style,template.content.cloneNode(true));
 root.getElementById("loginBtn").removeAttribute("href");
 return window.RIVIS_CREATE_GATEWAY({...options,root,direct:true});
};
