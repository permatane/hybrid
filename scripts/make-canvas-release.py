"""Create a pinned Canvas HTML from the owner's original Canvas export.
Usage: python scripts/make-canvas-release.py ORIGINAL.html COMMIT OUT.html [GATEWAY_ORIGIN]
Run in a checkout of the exact reviewed COMMIT. Never point a test build at production.
"""
import hashlib, json, pathlib, re, sys
original, commit, output = sys.argv[1:4]
origin = sys.argv[4] if len(sys.argv)>4 else 'https://rivis-cloud.pages.dev'
assert re.fullmatch(r'[0-9a-f]{40}',commit), 'Require immutable Git commit'
assert re.fullmatch(r'https://[a-z0-9.-]+\.pages\.dev',origin), 'Require verified Pages HTTPS origin'
root=pathlib.Path(__file__).resolve().parents[1]
version=json.loads((root/'hybrid/version.json').read_text())['version']
files=['rivis.ai.js','rivis.ai-vector.js','rivis.support.js','rivis.meta-gen.html','rivis.gateway.js']
digests={name:hashlib.sha256((root/'hybrid'/name).read_bytes()).hexdigest() for name in files}
release=json.dumps(dict(commit=commit,version=version,hashes=digests,gateway=origin),separators=(',',':'))
loader=r"""
<script id="rivis-core-loader">
(()=>{
'use strict';
const PINNED=Object.freeze(__RELEASE__);
const NAMES=['rivis.ai.js','rivis.ai-vector.js','rivis.support.js','rivis.meta-gen.html','rivis.gateway.js'];
const validManifest=m=>m&&typeof m.version==='string'&&/^[0-9.]{3,20}$/.test(m.version)&&m.hashes&&NAMES.every(n=>/^[0-9a-f]{64}$/.test(m.hashes[n]||''));
let stored=null;try{const parsed=JSON.parse(localStorage.getItem('rivis.release.v1')||'null');if(validManifest(parsed))stored=parsed;}catch(_){}
const RELEASE=Object.freeze(stored?{...PINNED,version:stored.version,hashes:stored.hashes,updated:true}:PINNED);
const files=Object.freeze(RELEASE.hashes);
const raw='https://raw.githubusercontent.com/permatane/hybrid/'+RELEASE.commit+'/hybrid/';
const cdn='https://cdn.jsdelivr.net/gh/permatane/hybrid@'+RELEASE.commit+'/hybrid/';
const gatewayRuntime=RELEASE.gateway+'/app/runtime/';
const overlay=document.createElement('div');
overlay.style.cssText='position:fixed;inset:0;z-index:2147483647;background:#080f20;color:#e2e8f0;display:grid;place-items:center;padding:20px;font:15px system-ui';
const box=document.createElement('div');box.style.cssText='max-width:430px;padding:24px;border:1px solid #475569;border-radius:16px;background:#111827';
const msg=document.createElement('p');msg.textContent='Memverifikasi rilis RIVIS '+RELEASE.version+'…';
const retry=document.createElement('button');retry.textContent='Muat ulang halaman';retry.hidden=true;retry.onclick=()=>location.reload();
box.append(msg,retry);overlay.append(box);document.body.append(overlay);
async function verifiedFetch(name){
 if(!Object.hasOwn(files,name))throw Error('Unknown runtime file');
 const errors=[];
 for(const base of (RELEASE.updated?[gatewayRuntime]:[cdn,raw])){
  const c=new AbortController(),timer=setTimeout(()=>c.abort(),20000);
  try{
   // Updated modules come from a mutable gateway path: cache-bust by hash so
   // a stale cached copy can never fail verification and roll back the update.
   const url=RELEASE.updated?base+name+'?v='+files[name].slice(0,16):base+name;
   const r=await fetch(url,{cache:RELEASE.updated?'no-store':'force-cache',signal:c.signal});
   if(!r.ok)throw Error('HTTP '+r.status);
   const bytes=await r.arrayBuffer();
   if(bytes.byteLength>2*1024*1024)throw Error('Runtime exceeds size bound');
   const actual=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
   if(actual!==files[name])throw Error('SHA-256 mismatch: '+name);
   return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  }catch(e){errors.push(String(e.message||e));}
  finally{clearTimeout(timer);}
 }
 throw Error('Verified file unavailable: '+name+' · '+errors.join(' | '));
}
Object.defineProperty(window,'RIVIS_VERIFIED_RUNTIME_FETCH',{value:verifiedFetch,writable:false,configurable:false});
Object.defineProperty(window,'RIVIS_GATEWAY_ORIGIN',{value:RELEASE.gateway,writable:false,configurable:false});
async function bootUpdateCheck(){
 // Boot-only auto-update: check once before modules load so the latest
 // release opens directly. Once open, updates stay manual via the ↻ button.
 msg.textContent='Memeriksa update RIVIS…';
 const c=new AbortController(),timer=setTimeout(()=>c.abort(),6000);
 try{
  const r=await fetch(RELEASE.gateway+'/app/release.json?t='+Date.now(),{cache:'no-store',signal:c.signal});
  if(!r.ok)throw Error('HTTP '+r.status);
  const manifest=await r.json();if(!validManifest(manifest))throw Error('Manifest tidak valid');
  if(manifest.version===RELEASE.version&&NAMES.every(n=>manifest.hashes[n]===files[n]))return;
  const fingerprint=manifest.version+':'+manifest.hashes['rivis.support.js'].slice(0,16);
  if(sessionStorage.getItem('rivis.release.bootUpdate')===fingerprint)return;
  sessionStorage.setItem('rivis.release.bootUpdate',fingerprint);
  localStorage.setItem('rivis.release.v1',JSON.stringify({version:manifest.version,hashes:manifest.hashes}));
  msg.textContent='Update v'+manifest.version+' ditemukan, memuat versi terbaru…';
  location.reload();
  await new Promise(()=>{});
 }catch(e){
  // Offline/failed check must not block boot: open the cached/pinned release
  // and leave the manual ↻ check available once the dashboard is open.
  msg.textContent='Cek update otomatis gagal, membuka versi v'+RELEASE.version+'…';
 }finally{clearTimeout(timer);}
}
(async()=>{
 try{
  if(!window.crypto?.subtle)throw Error('Web Crypto is required for runtime verification.');
  await bootUpdateCheck();
  const modules=['rivis.ai.js','rivis.ai-vector.js','rivis.support.js'];
  // Verify ALL modules before executing any. Lazy META GEN uses identical pin/hash checks.
  const sources=await Promise.all(modules.map(verifiedFetch));
  for(let i=0;i<modules.length;i++){
   msg.textContent='Memuat '+modules[i]+'…';
   const script=document.createElement('script');script.textContent=sources[i]+'\n//# sourceURL='+modules[i];
   document.body.append(script);
   const ok=[window.RIVIS_AI_MODULE_LOADED===true,window.RIVIS_AI_VECTOR_MODULE_LOADED===true&&!!window.RIVIS_AI_VECTOR,window.RIVIS_SUPPORT_MODULE_READY===true&&!!window.RIVIS_LIBRARY_BRIDGE][i];
   if(!ok)throw Error('Runtime initialization incomplete. Reload required: '+modules[i]);
  }
  window.RIVIS_BUILD=Object.freeze({version:RELEASE.version,canvasVersion:'3.4.68',supportVersion:RELEASE.version,verified:true,source:'SHA-256 pinned Git commit',commit:RELEASE.commit});
  const setBadge=()=>{const h=document.querySelector('header h1');if(!h)return false;const b=document.createElement('span');b.className='rivis-version';b.textContent='v'+RELEASE.version;b.title='RIVIS v'+RELEASE.version;for(const s of h.querySelectorAll('span'))if(/^v(?:\d+\.\d+\.\d+|…|\.{3})/.test((s.textContent||'').trim()))s.remove();h.append(b);
   const refresh=document.createElement('button');refresh.type='button';refresh.textContent='↻';refresh.title='Periksa update RIVIS';refresh.setAttribute('aria-label','Periksa update RIVIS');
   refresh.style.cssText='margin-left:6px;padding:2px 8px;border-radius:999px;border:1px solid #475569;background:#1e293b;color:#e2e8f0;cursor:pointer;font-size:13px;line-height:1.4';
   refresh.onclick=async()=>{refresh.disabled=true;refresh.textContent='…';
    try{const r=await fetch(RELEASE.gateway+'/app/release.json?t='+Date.now(),{cache:'no-store'});if(!r.ok)throw Error('HTTP '+r.status);
     const manifest=await r.json();if(!validManifest(manifest))throw Error('Manifest tidak valid');
     if(manifest.version===RELEASE.version&&NAMES.every(n=>manifest.hashes[n]===files[n])){refresh.textContent='✓';refresh.title='Sudah versi terbaru v'+manifest.version;setTimeout(()=>{refresh.textContent='↻';refresh.disabled=false;},2500);return;}
     localStorage.setItem('rivis.release.v1',JSON.stringify({version:manifest.version,hashes:manifest.hashes}));
     refresh.textContent='↻';refresh.title='Update v'+manifest.version+' ditemukan, memuat ulang';location.reload();
    }catch(e){refresh.textContent='!';refresh.title='Gagal memeriksa update: '+String(e.message||e);setTimeout(()=>{refresh.textContent='↻';refresh.disabled=false;},3000);}};
   h.append(refresh);return true;};
  if(!setBadge()){const observer=new MutationObserver(()=>{if(setBadge())observer.disconnect();});observer.observe(document.body,{childList:true,subtree:true});}
  overlay.remove();
 }catch(e){if(RELEASE.updated&&!sessionStorage.getItem('rivis.release.fallback')){sessionStorage.setItem('rivis.release.fallback','1');localStorage.removeItem('rivis.release.v1');location.reload();return;}
  msg.textContent='RIVIS tidak dapat dimuat dengan aman. '+String(e.message||e);retry.hidden=false;}
})();
})();
</script>
"""
source=pathlib.Path(original).read_text()
match=re.search(r'<script id="rivis-core-loader">[\s\S]*?</script>',source)
assert match, 'Original loader not found'
result=source[:match.start()]+loader.replace('__RELEASE__',release)+source[match.end():]
result=result.replace('RIVIS Canvas Lite · v3.4.68 · GitHub Runtime','RIVIS Canvas · '+version+' · Verified Runtime',1)
result=re.sub(r'<title>RIVIS Canvas · [0-9.]+ · Verified Runtime</title>', '<title>RIVIS Canvas · '+version+' · Verified Runtime</title>',result)
pathlib.Path(output).write_text(result)
print('Canvas release',version,commit,origin,output)
