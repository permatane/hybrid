'use strict';
(async()=>{
 const $=id=>document.getElementById(id),params=new URL(location.href).searchParams;
 const marker='rivis.oauth.canvasLogin',channel=params.get('channel')||'';
 const show=message=>{$('message').textContent=message;};
 const fail=err=>{show(String(err.message||err)+' · Tutup jendela ini dan coba Login kembali.');$('approve').hidden=true;$('switchAccount').hidden=true;};
 async function api(path,body){
  const r=await fetch('/api/'+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});
  const data=await r.json();if(!r.ok)throw Error(data.error||'HTTP '+r.status);return data;
 }
 const showApprove=(flow,email)=>{
   $('heading').textContent='Konfirmasi akun';
   $('account').textContent=email;
   show('Izinkan Canvas yang baru Anda buka ('+(flow.origin==='null'?'sandbox Canvas':flow.origin)+') untuk mengakses Library akun ini. Lanjutkan hanya bila Anda memulai login sendiri.');
   $('approve').hidden=false;$('switchAccount').hidden=false;
   $('switchAccount').onclick=async()=>{
    $('switchAccount').disabled=true;$('approve').disabled=true;
    try{
     // End the persistent gateway session so Google shows its account picker
     // instead of silently reusing the previous account.
     await api('logout',{});
     const {url,state,proof}=await api('auth-start',{});
     if(new URL(url).origin!=='https://accounts.google.com')throw Error('Alamat Google tidak valid');
     sessionStorage.setItem('rivis.oauth.pending',JSON.stringify({state,proof}));
     location.assign(url);
    }catch(e){fail(e);}
   };
   $('approve').onclick=async()=>{
    $('approve').disabled=true;
    try{
     await api('canvas-auth',{action:'finish',id:flow.id,finish:flow.finish,email});
     sessionStorage.removeItem(marker);sessionStorage.removeItem('rivis.oauth.pending');
     $('approve').hidden=true;$('switchAccount').hidden=true;$('heading').textContent='Login berhasil';show('Kembali ke RIVIS Canvas. Jendela ini boleh ditutup.');window.close();
    }catch(e){fail(e);}
   };
 };
 try{
  if(params.has('auth')){
   const flow=JSON.parse(sessionStorage.getItem(marker)||'null');
   if(!flow)throw Error('Sesi login Canvas tidak ditemukan');
   if(params.get('auth')!=='connected'){await api('canvas-auth',{action:'cancel',id:flow.id,finish:flow.finish}).catch(()=>{});sessionStorage.removeItem(marker);throw Error('Login Google gagal: '+(params.get('reason')||'tidak selesai'));}
   const session=await api('session');
   if(!session.connected||!session.user?.email)throw Error('Sesi Google tidak aktif');
   showApprove(flow,session.user.email);
   return;
  }
  if(!window.opener||!/^[a-f0-9]{48}$/.test(channel))throw Error('Buka login dari RIVIS Canvas');
  const parent=window.opener;
  const request=await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{window.removeEventListener('message',receive);reject(Error('Canvas tidak merespons'));},20000);
   function receive(e){
    if(e.source!==parent||e.data?.type!=='RIVIS_CANVAS_LOGIN_START'||e.data.channel!==channel||!/^[a-f0-9]{64}$/.test(e.data.claimHash||''))return;
    clearTimeout(timer);window.removeEventListener('message',receive);resolve({origin:e.origin,claimHash:e.data.claimHash});
   }
   window.addEventListener('message',receive);
   parent.postMessage({type:'RIVIS_CANVAS_LOGIN_HELLO',channel},'*');
  });
  const flow=await api('canvas-auth',{action:'init',...request});
  sessionStorage.setItem(marker,JSON.stringify({...flow,origin:request.origin}));
  parent.postMessage({type:'RIVIS_CANVAS_LOGIN_RELAY',channel,id:flow.id},request.origin==='null'?'*':request.origin);
  // A live 30-day gateway session needs no new Google OAuth round-trip:
  // one confirmation click is enough to hand Canvas a fresh claim.
  const existing=await api('session').catch(()=>null);
  if(existing?.connected&&existing.user?.email){showApprove({...flow,origin:request.origin},existing.user.email);return;}
  const {url,state,proof}=await api('auth-start',{});
  if(new URL(url).origin!=='https://accounts.google.com')throw Error('Alamat Google tidak valid');
  sessionStorage.setItem('rivis.oauth.pending',JSON.stringify({state,proof}));
  location.assign(url);
 }catch(e){fail(e);}
})();
