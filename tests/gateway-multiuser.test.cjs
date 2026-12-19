const test=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {execFileSync}=require('node:child_process');
const path=require('node:path');
const origin='https://gateway.example';
const drive='https://www.googleapis.com/auth/drive.file';
const folderType='application/vnd.google-apps.folder';

test('Cloudflare gateway with independent Google identities',async t=>{
 execFileSync(process.execPath,[path.resolve(__dirname,'../cloudflare-gateway/build.mjs')]);
 const {dispatch}=await import('../cloudflare-gateway/legacy-runtime.generated.js');
 const db=new DatabaseSync(':memory:');
 t.after(()=>db.close());
 db.exec(`CREATE TABLE rivis_users(email TEXT PRIMARY KEY COLLATE NOCASE,name TEXT,role TEXT,status TEXT,drive_folder_id TEXT,created_at TEXT,updated_at TEXT,last_seen_at TEXT);
`);
 const env={GOOGLE_CLIENT_ID:'test',GOOGLE_CLIENT_SECRET:'test',RIVIS_SESSION_SECRET:Buffer.alloc(32,1).toString('base64'),
  RIVIS_ADMIN_EMAIL:'admin@gmail.com',RIVIS_DRIVE_FOLDER_ID:'folder_admin',RIVIS_CLOUD_QUEUE_WAIT_MS:'1000',RIVIS_DB:{prepare(sql){
   const stmt=db.prepare(sql);
   return {first:()=>stmt.get(),all:()=>({results:stmt.all()}),bind:(...args)=>({first:()=>stmt.get(...args),run:()=>({meta:stmt.run(...args)})})};
  }}};
 db.exec(require('node:fs').readFileSync(path.resolve(__dirname,'../cloudflare-gateway/migrations/0003_session_registry.sql'),'utf8'));
 db.exec(require('node:fs').readFileSync(path.resolve(__dirname,'../cloudflare-gateway/migrations/0004_cloud_mutation_locks.sql'),'utf8'));
 db.exec(require('node:fs').readFileSync(path.resolve(__dirname,'../cloudflare-gateway/migrations/0006_cloud_mutation_queue.sql'),'utf8'));
 db.exec(require('node:fs').readFileSync(path.resolve(__dirname,'../cloudflare-gateway/migrations/0005_canvas_sessions.sql'),'utf8')); let scope=drive,denyFolder=false;
 const created=[];
 // Drive v3 fixture with real Response headers and no ETag on either
 // metadata or media. Versions can exceed JS safe integer precision.
 let jsonFiles=null,seq=0,conflictAt='',withoutVersion=false,ideaMetadataReads=0,patches=0;
 t.mock.method(globalThis,'fetch',async (url,opts)=>{
  const u=new URL(url);
  if(u.hostname==='oauth2.googleapis.com')return Response.json({access_token:opts.body.get('code'),scope});
  const id=opts.headers.Authorization.slice(7);
  if(u.pathname.endsWith('/userinfo'))return Response.json({email:id+'@gmail.com',verified_email:true,name:id});
  if(u.pathname==='/drive/v3/files'&&opts.method==='POST'){
   if(denyFolder)return Response.json({error:{}},{status:403});
   created.push(id);
   return Response.json({id:'folder_'+id});
  }
  if(u.pathname==='/drive/v3/files/folder_'+id)return Response.json({name:id,mimeType:folderType,capabilities:{canAddChildren:true}});
  if(jsonFiles&&id==='bob'){
   const q=u.searchParams.get('q')||'';
   if(u.pathname==='/drive/v3/files'&&q.includes("'folder_bob'")){
    const name=q.match(/name = '([^']+)'/)?.[1];
    return Response.json({files:[...jsonFiles.values()].filter(f=>f.name===name).map(({doc,...meta})=>meta)});
   }
   if(u.pathname==='/upload/drive/v3/files'&&opts.method==='POST'){
    const boundary=opts.headers['Content-Type'].split('boundary=')[1];
    const parts=opts.body.split('--'+boundary),part=raw=>JSON.parse(raw.slice(raw.indexOf('\r\n\r\n')+4).trim());
    const meta=part(parts[1]),doc=part(parts[2]);
    assert.deepEqual(meta.parents,['folder_bob']);
    const file={...meta,doc,id:'json_fixture_'+String(++seq).padStart(8,'0'),version:'9007199254740993'};
    jsonFiles.set(file.id,file);
    return Response.json({id:file.id});
   }
   const match=u.pathname.match(/^(\/upload)?\/drive\/v3\/files\/([^/]+)$/);
   if(match&&jsonFiles.has(match[2])){
    const file=jsonFiles.get(match[2]),isIdea=file.name.startsWith('RIVIS_IDEA_');
    if(match[1]&&opts.method==='PATCH'){
     assert.equal(opts.headers['If-Match'],undefined,'Do not manufacture an ETag');
     const lease=db.prepare('SELECT * FROM rivis_cloud_locks WHERE folder_id=?').get('folder_bob');
     assert.ok(lease?.expires_at>Date.now(),'Version fallback must hold an active D1 lease');
     file.doc=JSON.parse(opts.body);file.version=String(BigInt(file.version)+1n);patches++;
     return Response.json({id:file.id,version:file.version});
    }
    if(u.searchParams.get('alt')==='media')return Response.json(file.doc);
    if(isIdea&&++ideaMetadataReads===(conflictAt==='read'?2:conflictAt==='save'?3:-1)){
     file.version=String(BigInt(file.version)+1n);file.doc.idea.conceptName='external edit';
    }
    const {doc,...meta}=file;
    if(withoutVersion&&isIdea)delete meta.version;
    return Response.json(meta);
   }
  }
  if(u.pathname==='/drive/v3/files'&&(u.searchParams.get('q')||'').includes("'folder_"+id+"'"))return Response.json({files:[]});
  if(u.pathname==='/upload/drive/v3/files'&&opts.body.includes('"parents":["folder_'+id+'"]'))return Response.json({id:'catalog_'+id});
  throw Error('Unexpected API or cross-account access '+u.pathname);
 });
 const api=(name,cookie='',body,query='')=>dispatch({env,request:new Request(origin+'/api/'+name+query,{headers:{origin,cookie},method:body?'POST':'GET',body:JSON.stringify(body)})},name);
 async function login(id,expected){
  const start=await api('auth-start');
  const params=new URL(start.headers.get('location')).searchParams;
  assert.match(params.get('prompt'),/select_account/);
  assert.equal(params.get('code_challenge_method'),'S256');
  assert.match(params.get('code_challenge'),/^[A-Za-z0-9_-]{43}$/);
  const state=start.headers.getSetCookie()[0].split(';')[0];
  const result=await api('auth-callback',state,undefined,'?state='+params.get('state')+'&code='+id);
  const out=new URL(result.headers.get('location')).searchParams;
  assert.equal(out.get('auth'),expected?'failed':'connected',out.toString());
  assert.equal(out.get('reason'),expected||null);
  return result.headers.getSetCookie()[1].split(';')[0];
 }
 await t.test('admin-only directory needs no invitations table or mail delivery',async()=>{
  assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name='rivis_invitations'").get(),undefined);
  await login('unknown','not_registered');
  assert.equal(db.prepare('SELECT count(*) AS n FROM rivis_users').get().n,0);
 });
 await t.test('missing D1 cannot enable public sign-in',async()=>{
  const config=await dispatch({env:{...env,RIVIS_DB:undefined,RIVIS_MULTI_USER_ENABLED:'false'},request:new Request(origin+'/api/gateway-config')},'gateway-config');
  const data=await config.json();
  assert.equal(data.multiUserEnabled,true);
  assert.equal(data.storageConfigured,false);
 });
 const admin=await login('admin');
 for(const id of ['alice','bob']){
  const calls=globalThis.fetch.mock.callCount();
  assert.equal((await api('admin-users',admin,{action:'add',email:id+'@gmail.com'})).status,200);
  assert.equal(globalThis.fetch.mock.callCount(),calls);
 }
 await t.test('wrong account, partial consent and Drive refusal',async()=>{
  await login('stranger','not_registered');
  scope='openid email';
  await login('alice','drive_permission_required');
  scope=drive;denyFolder=true;
  await login('alice','drive_folder_failed');denyFolder=false;
  assert.deepEqual(created,[]);
 });
 const [alice,bob]=await Promise.all([login('alice'),login('bob')]);
 await t.test('Canvas relay is isolated from cookies, origin-bound and revocable',async()=>{
  const crypto=require('node:crypto'),claim=crypto.randomBytes(32).toString('base64url'),claimHash=crypto.createHash('sha256').update(claim).digest('hex');
  const canvasOrigin='null';
  const send=(endpoint,method,headers={},body)=>dispatch({env,request:new Request(origin+'/api/'+endpoint,{method,headers,body:body?JSON.stringify(body):undefined})},endpoint);
  const auth=(data,headers={origin:canvasOrigin})=>send('canvas-auth','POST',{'Content-Type':'application/json',...headers},data);
  const bridge=(endpoint,headers={},method='GET',body)=>send('canvas-bridge-'+endpoint,method,{origin:canvasOrigin,Authorization:'Bearer '+claim,...headers},body);
  const preflight=await send('canvas-bridge-cloud-upload-chunk','OPTIONS',{origin:canvasOrigin});
  assert.equal(preflight.status,204);assert.equal(preflight.headers.get('access-control-allow-origin'),'*');
  assert.equal((await auth({action:'init',origin:canvasOrigin,claimHash})).status,403);
  const init=await auth({action:'init',origin:canvasOrigin,claimHash},{origin});
  assert.equal(init.status,200);const {id,finish}=await init.json();
  const cookie=alice;
  assert.equal((await bridge('session',{cookie})).status,401);
  assert.equal((await auth({action:'claim',id,claim})).status,200);
  assert.equal((await auth({action:'finish',id,finish:'x'.repeat(43),email:'alice@gmail.com'},{origin,cookie})).status,403);
  assert.equal((await auth({action:'finish',id,finish,email:'bob@gmail.com'},{origin,cookie})).status,409);
  assert.equal((await auth({action:'finish',id,finish,email:'alice@gmail.com'},{origin,cookie})).status,200);
  assert.equal((await bridge('session')).status,401);
  assert.equal((await auth({action:'claim',id,claim},{origin:'https://evil.example'})).status,403);
  assert.equal((await auth({action:'claim',id,claim:'x'.repeat(43)})).status,403);
  const claimed=await (await auth({action:'claim',id,claim})).json();
  assert.equal(claimed.ready,true);
  assert.ok(claimed.accessExpiresAt>Date.now()+29*24*3600000,'Canvas access lasts ~30 days, not 12 hours');
  const connected=await bridge('session');assert.equal(connected.status,200);assert.equal(connected.headers.get('set-cookie'),null);
  assert.equal((await connected.json()).user.email,'alice@gmail.com');
  assert.equal((await bridge('session',{origin:'https://evil.example'})).status,401);
  assert.equal((await bridge('session',{'X-RIVIS-Account':'bob@gmail.com'})).status,401);
  assert.equal((await bridge('auth-start')).status,404);
  assert.equal((await bridge('admin-users')).status,403,'non-admin Canvas claim cannot manage users');
  db.prepare('UPDATE rivis_canvas_sessions SET claimed_at=?').run(Date.now()-13*3600000);
  const stepUp=await bridge('admin-users');
  assert.equal(stepUp.status,403);
  assert.match((await stepUp.json()).error,/ADMIN_STEP_UP_REQUIRED/,'stale persistent claim needs fresh admin approval');
  assert.equal((await bridge('logout',{},'POST',{})).status,200);
  assert.equal((await bridge('session')).status,401);
  assert.equal((await (await api('session',cookie)).json()).connected,true);
 });
 await t.test('recover lost Google state cookie from the initiating tab only',async()=>{
  const start=await api('auth-start','',{});
  const {url,state,proof}=await start.json();
  assert.equal(new URL(url).searchParams.get('state'),state);
  assert.ok(!url.includes(proof));
  const search='?code=bob&state='+state;
  const res=await api('auth-callback','',undefined,search);
  assert.equal(res.status,200);
  const html=await res.text();
  assert.ok(!html.includes(proof));
  const script=html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1];
  function simulate(pending){
   const fields=new URLSearchParams();
   let redirect,submitted=false;
   const form={append:input=>fields.set(input.name,input.value),submit:()=>{submitted=true;}};
   require('node:vm').runInNewContext(script,{
    URLSearchParams,location:{search,pathname:'/rivis-cloud/callback',replace:to=>{redirect=to;}},
    history:{replaceState(){}},sessionStorage:{getItem:()=>JSON.stringify(pending),removeItem(){}},
    document:{body:{append(){}},createElement:tag=>tag==='form'?form:{}}
   });
   return {fields,redirect,submitted};
  }
  assert.match(simulate(null).redirect,/state_cookie_missing/);
  assert.equal(simulate({state:'different',proof}).submitted,false);
  const {fields,submitted}=simulate({state,proof});
  assert.ok(submitted);
  const send=(body,source=origin)=>dispatch({env,request:new Request(origin+'/rivis-cloud/callback',{
    method:'POST',headers:{origin:source},body
  })},'auth-callback');
  assert.equal((await send(fields,'https://other.example')).status,403);
  const fake=new URLSearchParams(fields);
  fake.set('proof',proof.slice(0,14)+'x'.repeat(43));
  assert.match((await send(fake)).headers.get('location'),/state_mismatch/);
  const original=Date.now;
  try{
   Date.now=()=>original()+601000;
   assert.match((await send(fields)).headers.get('location'),/state_expired/);
  }finally{Date.now=original;}
  const recovered=await send(fields);
  assert.match(recovered.headers.get('location'),/auth=connected/);
  const cookie=recovered.headers.getSetCookie()[1].split(';')[0];
  assert.equal((await (await api('session',cookie)).json()).user.email,'bob@gmail.com');
  assert.equal((await api('cloud-test',cookie)).status,200);
 });
 await t.test('sessions, personal folders, heartbeat and permissions',async()=>{
  for(const [id,cookie] of [['admin',admin],['alice',alice],['bob',bob]]){
   const session=await (await api('session',cookie)).json();
   assert.equal(session.user.email,id+'@gmail.com');
   const result=await (await api('cloud-test',cookie)).json();
   assert.equal(result.folder.name,id);
   assert.equal((await api('user-heartbeat',cookie,{})).status,200);
  }
  assert.equal((await api('admin-users',alice)).status,403);
  await login('alice');
  assert.deepEqual(created.sort(),['alice','bob']);
 });
 await t.test('role escalation, session revocation, and absolute expiration',async()=>{
  assert.equal((await api('admin-users',admin,{action:'role',email:'alice@gmail.com',role:'admin'})).status,200);
  assert.equal((await api('admin-users',alice,{action:'role',email:'bob@gmail.com',role:'admin'})).status,403);
  assert.equal((await api('admin-users',admin,{action:'role',email:'alice@gmail.com',role:'user'})).status,200);
  const copy=await login('bob');
  assert.equal((await api('cloud-test',copy)).status,200);
  assert.equal((await api('logout',copy,{})).status,200);
  assert.equal((await api('cloud-test',copy)).status,401);
  const old=Date.now;
  try{Date.now=()=>old()+31*86400000;assert.equal((await api('cloud-test',bob)).status,401);}
  finally{Date.now=old;}
 });
 await t.test('gateway notifies RIVIS after OAuth and displays rejected accounts',async ui=>{
  const script=require('node:fs').readFileSync(path.resolve(__dirname,'../cloudflare-gateway/dist/rivis-cloud/gateway.js'),'utf8');
  async function open(cookie,query){
   let pending,redirect;
   const elements={},messages=[],channel='0123456789abcdef';
   const document={getElementById:id=>elements[id]??={addEventListener(type,fn){this[type]=fn;},dataset:{},lastElementChild:{}}};
   const opener={postMessage:data=>messages.push(data)};
   let listener;
   const window={opener,confirm:()=>true,addEventListener:(name,fn)=>{listener=fn;}};
   require('node:vm').runInNewContext(script,{
    document,window,location:Object.assign(new URL(origin+'/rivis-cloud/?'+query),{assign:url=>{redirect=url;}}),history:{replaceState(){}},
    sessionStorage:{getItem:()=>channel,setItem:(key,value)=>{if(key==='rivis.oauth.pending')pending=JSON.parse(value);}},URL,AbortController,setTimeout,clearTimeout,setInterval:()=>1,
    fetch:(url,opts)=>api(url.slice(5),cookie,opts.method==='POST'?JSON.parse(opts.body||'{}'):undefined)
   });
   for(let i=0;i<100&&!elements.connectionBadge?.textContent;i++)await new Promise(resolve=>setTimeout(resolve,2));
   for(let i=0;i<50;i++)await new Promise(resolve=>setTimeout(resolve,2));
   assert.equal(messages[0]?.type,cookie?'RIVIS_CLOUD_HELLO':undefined);
   const port={postMessage:data=>messages.push(data),close(){}};
   listener({source:opener,origin:'https://studio.example',data:{type:'RIVIS_CLOUD_ACK',channel,protocol:2},ports:[port]});
   assert.equal(port.onmessage,undefined);
   if(cookie)elements.pairCanvasBtn.click();
   const pairedStatus=messages.at(-1);
   assert.equal(elements.loginBtn.hidden,!!cookie);
   assert.equal(elements.logoutBtn.hidden,!cookie);
   assert.equal(elements.loginBtn.textContent,'Login');
   await elements.loginBtn.click({preventDefault(){}});
   if(cookie){assert.equal(redirect,undefined);assert.equal(pending,undefined);}
   else{assert.equal(new URL(redirect).searchParams.get('state'),pending.state);assert.ok(pending.proof);}
   return {elements,window,status:pairedStatus};
  }
  await ui.test('admin can cancel or confirm removal of a typo and refresh the list',async()=>{
   const email='typo@gmail.com';
   await api('admin-users',admin,{action:'add',email});
   const {elements,window}=await open(admin,'auth=connected');
   assert.equal(elements.connectionBadge.textContent,'Terhubung');
   assert.equal(elements.userCount.textContent,'4');
   const list=elements.adminUsers;
   assert.match(list.innerHTML,/aria-label="Hapus pengguna · typo@gmail.com"/);
   assert.match(list.innerHTML,/href="#trash"/);
   assert.match(list.innerHTML,/data-action="delete" data-email="typo@gmail.com"/);
   assert.doesNotMatch(list.innerHTML,/data-action="delete" data-email="admin@gmail.com"/);
   const button={dataset:{action:'delete',email}};
   const event={target:{closest:()=>button}};
   // Inline two-tap confirmation (window.confirm is blocked in Canvas):
   // first tap only arms the button, second tap executes.
   await list.click(event);
   assert.equal(button.dataset.confirm,'1');
   assert.ok(db.prepare('SELECT email FROM rivis_users WHERE email=?').get(email));
   await list.click(event);
   assert.ok(!list.innerHTML.includes(email));
   assert.ok(list.innerHTML.includes('admin@gmail.com'));
   assert.equal(db.prepare('SELECT email FROM rivis_users WHERE email=?').get(email),undefined);
  });
  const ok=await open(bob,'auth=connected');
  assert.equal(ok.status.type,'RIVIS_CLOUD_STATUS');
  assert.equal(ok.status.verified,true);
  assert.equal(ok.elements.adminCard.hidden,true);
  const denied=await open('','auth=failed&reason=not_registered');
  assert.equal(denied.status,undefined,'unauthenticated Gateway must not initiate pairing');
  assert.equal(denied.elements.pairCanvasBtn.hidden,true);
  assert.equal(denied.elements.connectionBadge.textContent,'Belum masuk');
  assert.equal(denied.elements.storageState.textContent,'Menunggu');
  assert.equal(denied.elements.adminCard.hidden,true);
  assert.match(denied.elements.authMessage.textContent,/belum terdaftar/);
 });
 await t.test('new user catalog ignores administrator Sheets',async()=>{
  env.RIVIS_SPREADSHEET_ID='legacy_sheet';
  const data=await (await api('cloud-data',bob)).json();
  assert.deepEqual(data.ideas,[],JSON.stringify(data));
  assert.ok(!data.migrationRequired);
 });
 await t.test('Cloud Gallery mutations serialize per personal folder and expired leases are reclaimed',async()=>{
  const insert=db.prepare('INSERT INTO rivis_cloud_locks(folder_id,lease_id,expires_at) VALUES(?,?,?)');
  insert.run('folder_bob','lease_busy',Date.now()+60000);
  const blocked=await api('cloud-data',bob,{action:'compact'});
  assert.equal(blocked.status,409,await blocked.text());
  assert.equal((await api('cloud-data',alice,{action:'compact'})).status,200,'different user folders must not wait behind Bob');
   assert.equal(db.prepare('SELECT count(*) AS n FROM rivis_cloud_queue').get().n,0,'timed-out queue tickets must be removed');
  db.prepare('UPDATE rivis_cloud_locks SET expires_at=? WHERE folder_id=?').run(Date.now()-1,'folder_bob');
  assert.equal((await api('cloud-data',bob,{action:'compact'})).status,200);
  assert.equal(db.prepare('SELECT count(*) AS n FROM rivis_cloud_locks').get().n,0);
  // Two same-folder mutations wait in FIFO order, then both complete after the active lease clears.
  insert.run('folder_bob','lease_queue_fixture',Date.now()+60000);
  const first=api('cloud-data',bob,{action:'compact'});
  await new Promise(resolve=>setTimeout(resolve,100));
  const second=api('cloud-data',bob,{action:'compact'});
  await new Promise(resolve=>setTimeout(resolve,200));
  assert.equal(db.prepare('SELECT count(*) AS n FROM rivis_cloud_queue WHERE folder_id=?').get('folder_bob').n,2);
  db.prepare('UPDATE rivis_cloud_locks SET expires_at=? WHERE folder_id=?').run(Date.now()-1,'folder_bob');
  const [firstResult,secondResult]=await Promise.all([first,second]);
  assert.equal(firstResult.status,200,await firstResult.clone().text());
  assert.equal(secondResult.status,200,await secondResult.clone().text());
  assert.equal(db.prepare('SELECT count(*) AS n FROM rivis_cloud_queue').get().n,0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM rivis_cloud_locks').get().n,0);
 });
 await t.test('Drive v3 without ETags saves under version checks and rejects stale or unverifiable snapshots',async()=>{
  jsonFiles=new Map();
  const save=name=>api('cloud-data',bob,{action:'save',idea:{ideaId:'version_fixture',conceptName:name}});
  const initial=await save('initial');assert.equal(initial.status,200,await initial.clone().text());
  const file=jsonFiles.get((await initial.json()).fileId);
  const catalog=[...jsonFiles.values()].find(f=>f.name==='RIVIS_CLOUD_CATALOG.json');
  assert.equal(catalog.doc.ideas.length,1);assert.equal(patches,1);
  const update=await save('updated');assert.equal(update.status,200,await update.clone().text());
  assert.equal(file.doc.idea.conceptName,'updated');assert.equal(patches,3);
  const meta=await api('cloud-data',bob,{action:'metadata',ideaId:'version_fixture',metadata:{title:'new title'}});
  assert.equal(meta.status,200,await meta.clone().text());assert.equal(file.doc.idea.metadata.title,'new title');
  for(const stage of ['read','save']){
   const before=patches;conflictAt=stage;ideaMetadataReads=0;
   const rejected=await save('stale');assert.equal(rejected.status,409,await rejected.clone().text());
   assert.equal(file.doc.idea.conceptName,'external edit');assert.equal(patches,before);
  }
  conflictAt='';withoutVersion=true;
  const before=patches,rejected=await save('no version');assert.equal(rejected.status,409,await rejected.clone().text());
  assert.equal(patches,before);assert.equal(file.doc.idea.conceptName,'external edit');
  withoutVersion=false;
  const archive=await api('cloud-data',bob,{action:'archive',ideaId:'version_fixture'});
  assert.equal(archive.status,200,await archive.clone().text());assert.equal(file.doc.idea.status,'Archived');
  assert.equal(db.prepare('SELECT count(*) AS n FROM rivis_cloud_locks').get().n,0);
  jsonFiles=null;
 });
 await t.test('disabled account loses access immediately',async()=>{
  db.exec("UPDATE rivis_users SET status='disabled' WHERE email='alice@gmail.com'");
  assert.equal((await api('cloud-test',alice)).status,401);
  await login('alice','account_disabled');
  db.exec("UPDATE rivis_users SET status='active' WHERE email='alice@gmail.com'");
  assert.equal((await api('cloud-test',alice)).status,401);
  assert.equal((await api('cloud-test',bob)).status,200);
 });
 await t.test('delete protects admins and denies non-admin or cross-origin calls',async()=>{
  const remove=email=>({action:'delete',email});
  assert.equal((await api('admin-users',bob,remove('alice@gmail.com'))).status,403);
  const request=new Request(origin+'/api/admin-users',{method:'POST',headers:{origin:'https://other.example',cookie:admin},body:JSON.stringify(remove('alice@gmail.com'))});
  assert.equal((await dispatch({env,request},'admin-users')).status,403);
  assert.equal((await api('admin-users',admin,remove('admin@gmail.com'))).status,409);
  db.exec("INSERT INTO rivis_users(email,role,status) VALUES('other@gmail.com','admin','active')");
  assert.equal((await api('admin-users',admin,remove('other@gmail.com'))).status,409);
  assert.equal((await api('admin-users',admin,remove('missing@gmail.com'))).status,404);
 });
 await t.test('deletion ignores legacy invitations, blocks sessions and leaves Drive untouched',async()=>{
  db.exec('CREATE TABLE rivis_invitations(email TEXT PRIMARY KEY,status TEXT,accepted_at TEXT,updated_at TEXT)');
  for(const id of ['alice','bob']){
   const email=id+'@gmail.com';
   db.prepare("INSERT INTO rivis_invitations(email,status) VALUES(?,'active')").run(email);
   const before=globalThis.fetch.mock.callCount();
   assert.equal((await api('admin-users',admin,{action:'delete',email})).status,200);
   assert.equal(globalThis.fetch.mock.callCount(),before);
   assert.equal(db.prepare('SELECT email FROM rivis_users WHERE email=?').get(email),undefined);
   assert.equal(db.prepare('SELECT status FROM rivis_invitations WHERE email=?').get(email).status,'active');
   assert.equal((await api('cloud-test',id==='bob'?bob:alice)).status,401);
   await login(id,'not_registered');
  }
  assert.equal((await api('cloud-test',admin)).status,200);
 });
});
