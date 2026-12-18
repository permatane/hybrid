// Cross-origin browser acceptance with simulated OAuth (no live account or Drive writes).
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'../cloudflare-gateway/dist');
const canvas='https://canvas.example',gateway='https://gateway.example';
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE||undefined,headless:true,args:['--no-sandbox']});
 try{
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const sessions=new Map(),relays=new Map();let next='alice@example.test',account='',popups=0,logouts=0,starts=0;
  const roleFor=email=>email==='bob@example.test'?'admin':'user';
  const gallery=[{ideaId:'fixture-one',conceptName:'Fixture one',productionType:'single',cloudAssets:[]},{ideaId:'fixture-two',conceptName:'Fixture two',productionType:'single',cloudAssets:[]}];
  const deleteCalls=[];
  const users=[{email:'alice@example.test',role:'user',status:'active'},{email:'bob@example.test',role:'admin',status:'active'}];
  await context.route('**/*',async route=>{
   const request=route.request(),u=new URL(request.url()),method=request.method(),headers=request.headers();
   const cors={'access-control-allow-origin':'*','access-control-allow-headers':'authorization,content-type,x-rivis-account','access-control-allow-methods':'GET, POST, OPTIONS'};
   const json=(value,status=200)=>route.fulfill({status,headers:cors,contentType:'application/json',body:JSON.stringify(value)});
   if(method==='OPTIONS')return route.fulfill({status:204,headers:cors});
   if(u.hostname==='accounts.google.com'){
    account=next;starts++;
    return route.fulfill({status:200,headers:{'Cross-Origin-Opener-Policy':'same-origin'},contentType:'text/html',body:'<script>location.replace('+JSON.stringify(gateway+'/rivis-cloud/?auth=connected')+')</script>'});
   }
   if(u.origin===gateway&&u.pathname.startsWith('/api/')){
    const ep=u.pathname.slice(5),body=request.postDataJSON?.()||{};
    if(ep==='gateway-config')return json({gatewayVersion:'1.6.7',canvasBridgeEnabled:true,oauthConfigured:true,storageConfigured:true,multiUserEnabled:true,adminConfigured:true});
    if(ep==='auth-start')return json({url:'https://accounts.google.com/test-only',state:'state',proof:'proof'});
    if(ep==='session')return json({connected:!!account,user:{email:account,role:roleFor(account)}});
    if(ep==='canvas-auth'){
     if(body.action==='init'){const id=crypto.randomBytes(32).toString('base64url'),finish=crypto.randomBytes(32).toString('base64url');relays.set(id,{...body,finish});return json({id,finish});}
     const row=relays.get(body.id);assert.ok(row);
     if(body.action==='finish'){assert.equal(body.finish,row.finish);assert.equal(body.email,account);row.account=account;return json({ok:true});}
     if(body.action==='claim'){
      assert.equal(headers.origin,row.origin);assert.equal(crypto.createHash('sha256').update(body.claim).digest('hex'),row.claimHash);
      if(row.account)sessions.set(body.claim,row.account);
      return json({ready:!!row.account});
     }
    }
    if(ep.startsWith('canvas-bridge-')){
     assert.equal(headers.cookie,undefined);const token=headers.authorization?.slice(7),email=sessions.get(token);
     if(!email)return json({error:'inactive'},401);
     assert.ok(!headers['x-rivis-account']||headers['x-rivis-account']===email);
     if(ep.endsWith('-session'))return json({connected:true,user:{email,role:roleFor(email)}});
     if(ep.endsWith('-cloud-test'))return json({ok:true,storageMode:'drive-json',folder:{name:email}});
     if(ep.endsWith('-cloud-data')){
      if(method==='POST'&&body.action==='delete'){
       deleteCalls.push(body);
       const times=deleteCalls.filter(c=>c.ideaId===body.ideaId).length;
       if(times===1)return json({ok:true,pending:true,phase:'scan',completed:1,total:2});
       const pos=gallery.findIndex(x=>x.ideaId===body.ideaId);assert.ok(pos>=0);gallery.splice(pos,1);
       return json({ok:true,permanent:true,assetDisposition:'trash',trashedDriveFiles:1});
      }
      return json({ok:true,storageMode:'drive-json',migrationRequired:false,ideas:email==='alice@example.test'?gallery:[],total:email==='alice@example.test'?gallery.length:0,ids:gallery.map(x=>x.ideaId),page:1,totalPages:1});
     }
     if(ep.endsWith('-user-heartbeat'))return json({ok:true});
     if(ep.endsWith('-admin-users')){
      assert.equal(roleFor(email),'admin');
      if(method==='POST'){assert.equal(body.action,'add');users.push({email:body.email,role:'user',status:'active'});return json({ok:true});}
      return json({users,superAdmin:true});
     }
     if(ep.endsWith('-logout')){sessions.delete(token);logouts++;return json({ok:true});}
    }
    return json({error:'Unknown endpoint'},404);
   }
   if(u.origin!==gateway&&u.origin!==canvas)return route.abort();
   let f=path.join(root,u.pathname);if(u.pathname.endsWith('/'))f=path.join(f,'index.html');
   if(!fs.existsSync(f))return route.fulfill({status:404,body:'not found'});
   const type=f.endsWith('.html')?'text/html':f.endsWith('.js')?'application/javascript':f.endsWith('.css')?'text/css':'application/octet-stream';
   let data=fs.readFileSync(f);
   if(u.origin===canvas&&u.pathname==='/app/')data=data.toString().replace('value:location.origin','value:'+JSON.stringify(gateway));
   return route.fulfill({contentType:type,body:data});
  });
  const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('popup',()=>popups++);
  await page.goto(canvas+'/app/');
  async function login(expected){
   await page.locator('#rivisIntegratedGateway #loginBtn').waitFor({state:'visible',timeout:15000});
   const popupPromise=context.waitForEvent('page');
   await page.locator('#rivisIntegratedGateway #loginBtn').click();
   const popup=await popupPromise;popup.on('pageerror',e=>errors.push(e.message));
   await popup.locator('#approve').waitFor({state:'visible',timeout:15000}).catch(async e=>{console.log('POPUP DEBUG',popup.url(),await popup.locator('body').innerText().catch(()=>''),errors,await page.locator('#rivisIntegratedGateway #connectionStatus').innerText().catch(()=>''),relays.size,starts);throw e;});
   assert.equal(await popup.locator('#account').innerText(),expected);
   await popup.locator('#approve').click();
   await page.waitForFunction(()=>window.RIVIS_CLOUD_STATUS?.().verified===true,null,{timeout:15000});
   if(roleFor(expected)==='user'){
    assert.equal(await page.locator('#rivisIntegratedGateway').isVisible(),false);
    await page.locator('#rivisIntegratedAccount').click();
   }else{
    assert.equal(await page.locator('#rivisIntegratedGateway').isVisible(),true);
    await page.getByRole('button',{name:'Kembali ke RIVIS'}).waitFor({state:'visible'});
   }
   assert.equal(await page.locator('#rivisIntegratedGateway #accountInfo').innerText(),expected);
   assert.equal(await page.locator('#rivisIntegratedGateway iframe').count(),0);
   assert.equal(await page.locator('#rivisIntegratedGateway #loginBtn').isVisible(),false);
  }
  await login(next);
  await page.getByRole('button',{name:'Kembali ke RIVIS'}).click();
  await page.evaluate(()=>window.switchTab('cloud_library'));
  const grid=page.locator('#rvCloudGalleryGrid');
  await grid.locator('[data-cloud-select-id="fixture-one"]').waitFor({state:'visible',timeout:10000});
  await grid.locator('[data-cloud-select-id="fixture-one"]').click();
  await grid.locator('[data-cloud-select-id="fixture-two"]').click();
  const deleteButton=page.locator('#rvCloudDeleteSelected'),clear=page.locator('#rvCloudClearSelection');
  assert.equal(await deleteButton.isEnabled(),true);
  const boxes=await Promise.all([deleteButton.boundingBox(),clear.boundingBox()]);
  assert.ok(Math.abs(boxes[0].y-boxes[1].y)<2,'Mobile clear and delete buttons must align side by side');
  await deleteButton.click();
  assert.match(await deleteButton.innerText(),/Yakin hapus 2/);assert.equal(deleteCalls.length,0);
  await deleteButton.click();
  await page.waitForFunction(()=>document.getElementById('rvCloudSelectionCount')?.textContent==='0 card dipilih',null,{timeout:10000});
  await page.waitForFunction(()=>document.getElementById('rvCloudSyncStatus')?.textContent.includes('2 card dihapus'),null,{timeout:10000});
  assert.equal(deleteCalls.length,4);assert.equal(new Set(deleteCalls.map(c=>c.batchId)).size,1);
  assert.equal(await grid.locator('[data-cloud-select-id]').count(),0);
  await page.locator('#rivisIntegratedAccount').click();
  await page.locator('#rivisIntegratedGateway #logoutBtn').click();
  await page.locator('#rivisIntegratedGateway #loginBtn').waitFor({state:'visible',timeout:15000});
  assert.equal(logouts,1);assert.equal(sessions.size,0);
  next='bob@example.test';await login(next);
  // Confirm administrators can actually modify the fixture user list with the panel open.
  const admin=page.locator('#rivisIntegratedGateway');
  await admin.locator('#adminCard').waitFor({state:'visible'});
  await admin.locator('#adminUsers').getByText('alice@example.test',{exact:true}).waitFor();
  await admin.locator('#newUserEmail').fill('new@example.test');
  await admin.locator('#addUserForm button[type=submit]').click();
  await admin.locator('#adminUsers').getByText('new@example.test',{exact:true}).waitFor();
  assert.equal(await admin.isVisible(),true);
  await page.getByRole('button',{name:'Kembali ke RIVIS'}).click();
  assert.equal(await admin.isVisible(),false);
  await page.locator('#rivisIntegratedAccount').click();
  assert.equal(await admin.isVisible(),true);
  assert.equal(popups,2);assert.equal(starts,2);assert.deepEqual(errors,[]);
  console.log('PASS: mobile Chromium cross-origin Canvas, native account panel, one OAuth popup per login, logout and second identity, admin user editing and manual return, resumable bulk Gallery deletion, no cookie bridge.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
