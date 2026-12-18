const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'../cloudflare-gateway/dist');
let account='',next='alice@example.test',logouts=0,starts=0;
const server=http.createServer((req,res)=>{
 const u=new URL(req.url,'http://localhost'); const send=v=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(v))};
 if(u.pathname==='/api/gateway-config')return send({gatewayVersion:'1.6.6',oauthConfigured:true,storageConfigured:true,multiUserEnabled:true,adminConfigured:true});
 if(u.pathname==='/api/session')return send(account?{connected:true,user:{email:account,role:account==='bob@example.test'?'admin':'user',name:account}}:{connected:false,reason:'not_connected'});
 if(u.pathname==='/api/cloud-test')return send({ok:!!account,storageMode:'drive-json',folder:{name:account}});
 if(u.pathname==='/api/cloud-data')return send({ok:true,storageMode:'drive-json',migrationRequired:false,ideas:[],total:0});
 if(u.pathname==='/api/admin-users')return send({users:[{email:'alice@example.test',role:'user',status:'active'}],superAdmin:true});
 if(u.pathname==='/api/user-heartbeat')return send({ok:true});
 if(u.pathname==='/api/auth-start'){starts++;return send({url:'https://accounts.google.com/test-only',state:'test-state',proof:'test-proof'})}
 if(u.pathname==='/api/logout'){logouts++;account='';return send({ok:true})}
 let f=path.join(root,u.pathname);if(u.pathname.endsWith('/'))f=path.join(f,'index.html');
 if(!fs.existsSync(f)){res.statusCode=404;return res.end('not found')}
 if(u.pathname.startsWith('/app/')){res.setHeader('X-Frame-Options','DENY');res.setHeader('Content-Security-Policy',"frame-ancestors 'none'; script-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'")}
 if(u.pathname.startsWith('/rivis-cloud/')){res.setHeader('X-Frame-Options','SAMEORIGIN');res.setHeader('Content-Security-Policy',"frame-ancestors 'self'; script-src 'self'; object-src 'none'; base-uri 'self'")}
 res.setHeader('Content-Type',f.endsWith('.html')?'text/html':f.endsWith('.js')?'application/javascript':f.endsWith('.css')?'text/css':'application/octet-stream');res.end(fs.readFileSync(f));
});
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;let browser;
 try{
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE||undefined,headless:true,args:['--no-sandbox']});
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));let popups=0;page.on('popup',()=>popups++);
  await context.route('**/*',async route=>{
   const url=route.request().url();if(url.startsWith(origin))return route.continue();
   if(url==='https://accounts.google.com/test-only'){account=next;return route.fulfill({status:302,headers:{location:origin+'/rivis-cloud/?auth=connected'},body:''});}
   return route.abort();
  });
  await page.goto(origin+'/app/');
  let f=page.frameLocator('#rivisIntegratedGateway iframe');
  await f.locator('#loginBtn').waitFor({state:'visible',timeout:15000});
  assert.equal(await f.locator('#logoutBtn').isVisible(),false);
  await f.locator('#loginBtn').click();
  await page.waitForURL(origin+'/app/');
  await page.waitForFunction(()=>window.RIVIS_CLOUD_STATUS?.().verified===true,null,{timeout:10000}).catch(async e=>{console.log('DEBUG',page.url(),account,starts,errors,await page.evaluate(()=>({build:window.RIVIS_BUILD,status:window.RIVIS_CLOUD_STATUS?.(),body:document.body.innerText.slice(0,800)}))); console.log('FRAMES',page.frames().map(f=>f.url())); for(const fr of page.frames().slice(1))console.log('FRAME',await fr.locator('body').innerText());throw e;});
  assert.equal(await page.locator('#rivisIntegratedGateway').isVisible(),false);
  await page.locator('#rivisIntegratedAccount').click();
  f=page.frameLocator('#rivisIntegratedGateway iframe');
  assert.equal(await f.locator('#accountInfo').innerText(),'alice@example.test');
  assert.equal(await f.locator('#loginBtn').isVisible(),false);
  await f.locator('#logoutBtn').click();
  await f.locator('#loginBtn').waitFor({state:'visible',timeout:15000});
  assert.equal(logouts,1);assert.equal(account,'');
  next='bob@example.test';await f.locator('#loginBtn').click();
  await page.waitForFunction(()=>window.RIVIS_CLOUD_STATUS?.().verified===true,null,{timeout:10000}).catch(async e=>{console.log('DEBUG',page.url(),account,starts,errors,await page.evaluate(()=>({build:window.RIVIS_BUILD,status:window.RIVIS_CLOUD_STATUS?.(),body:document.body.innerText.slice(0,800)}))); console.log('FRAMES',page.frames().map(f=>f.url())); for(const fr of page.frames().slice(1))console.log('FRAME',await fr.locator('body').innerText());throw e;});
  assert.equal(await page.locator('#rivisIntegratedGateway').isVisible(),true);
  await page.getByRole('button',{name:'Kembali ke RIVIS'}).click();
  assert.equal(await page.locator('#rivisIntegratedGateway').isVisible(),false);
  await page.locator('#rivisIntegratedAccount').click();
  assert.equal(await page.frameLocator('#rivisIntegratedGateway iframe').locator('#accountInfo').innerText(),'bob@example.test');
  assert.equal(popups,0);assert.equal(starts,2);assert.deepEqual(errors,[]);
  console.log('PASS: Chromium mobile, same-tab mocked OAuth callback, automatic pairing, logout, second identity, zero popups. Page errors:',errors);
 }finally{await browser?.close();server.close()}
})().catch(e=>{console.error(e);process.exitCode=1;server.close()});
