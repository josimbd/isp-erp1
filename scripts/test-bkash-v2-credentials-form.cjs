// Browser regression for the actual Settings component; local synthetic API only.
const assert=require('node:assert/strict');
const http=require('node:http');
const {build}=require('esbuild');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const fields=['appKey','appSecret','username','password'];
const fixture=(mode)=>Object.fromEntries(fields.map(k=>[k,`fixture-${mode}-${k}`]));
const profiles={sandbox:{configured:false,updatedAt:null},live:{configured:false,updatedAt:null}};
const saved={};const requests=[];let rejectNext=false;
(async()=>{
 const mockServer={name:'server-only',setup(b){b.onResolve({filter:/\.server$/},a=>({path:a.path,namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const checkoutMerchant=()=>{},readV2Validity=()=>{},testState=()=>{},testRuntime=()=>{},activeMode=()=>{},configuredProfiles=()=>{},v2ConnectionObservations=()=>{},readV2Preference=()=>{},liveEndpoint=()=>{},getStaffSession=()=>{},hasPermission=()=>{},settingsTabAccess=()=>{},paymentPortalTenant=()=>{},all=()=>{},one=()=>{};'}))}};
 const cfg={validity:{sandbox:{activationAtMs:null,expiryAtMs:null},live:{activationAtMs:null,expiryAtMs:null}},preference:null,connections:{sandbox:null,live:null},environment:'sandbox',enabled:false,migrated:true,profiles,history:null,archive:null,erpTestAllowed:false,erpTest:{enabled:false,count:0,approved:false},liveMerchants:[],selectedLiveMerchant:0,productionBase:'https://tokenized.pay.bka.sh/v2/tokenized-checkout',liveEndpointReady:true,canReveal:true,runtimeEnabled:true,vaultReady:true};
 // Verify the real route's server-rendered form for both environments even on
 // a worker without Chromium. The actual interaction suite below is separate.
 const ssr=await build({stdin:{contents:`import React from 'react';import {renderToStaticMarkup} from 'react-dom/server';import {RouterProvider,createMemoryRouter} from 'react-router';import Page from './app/routes/settings.payments.bkash-v2';export function render(cfg){return renderToStaticMarkup(<RouterProvider router={createMemoryRouter([{id:'v2',path:'/',Component:Page,loader:()=>cfg}],{hydrationData:{loaderData:{v2:cfg}}})}/>);}`,resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false,platform:'node',format:'cjs',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},plugins:[mockServer]});
 const fixtureModule={exports:{}};new Function('module','exports','require',ssr.outputFiles[0].text)(fixtureModule,fixtureModule.exports,require);
 for(const environment of ['sandbox','live']){
  const html=fixtureModule.exports.render({...cfg,preference:{environment,desiredEnabled:false}});
  for(const field of fields)assert.equal((html.match(new RegExp('name="'+field+'"','g'))||[]).length,1);
  assert.ok(html.includes((environment==='sandbox'?'Sandbox':'Production')+' credentials · '));
  assert.equal((html.match(/Save encrypted credentials/g)||[]).length,1);
  assert.ok(html.includes('type="submit"'));
 }
 console.log('PASS actual rendered single profile form, exactly four named fields and one submit button in both environments.');
 if(process.argv.includes('--ssr-only')){console.log('SKIP Chromium interaction test (explicit SSR-only mode).');return;}
 const {chromium}=require('playwright');
 const js=await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import {createMemoryRouter,RouterProvider} from 'react-router';import Page from './app/routes/settings.payments.bkash-v2';
 createRoot(document.getElementById('root')).render(<RouterProvider router={createMemoryRouter([{path:'/',Component:Page,loader:()=>fetch('/fixture').then(r=>r.json())}])}/>);`,resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false,platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},plugins:[mockServer]});
 const server=http.createServer(async(req,res)=>{
  if(req.url==='/app.js'){res.setHeader('Content-Type','text/javascript');return res.end(js.outputFiles[0].text);}
  if(req.url==='/fixture'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(cfg));}
  if(req.url.startsWith('/api/payments/bkash-v2/')){
   let body='';for await(const chunk of req)body+=chunk;
   const b=JSON.parse(body),op=req.url.split('/').pop();requests.push({op,environment:b.environment,origin:req.headers.origin});res.setHeader('Content-Type','application/json');
   if(op==='profile-save'){
    assert.deepEqual(Object.fromEntries(fields.map(k=>[k,b[k]])),fixture(b.environment));
    if(rejectNext){rejectNext=false;res.statusCode=403;return res.end(JSON.stringify({error:'SAME_ORIGIN_POST_REQUIRED'}));}
    saved[b.environment]=Object.fromEntries(fields.map(k=>[k,b[k]]));profiles[b.environment]={configured:true,updatedAt:Date.now()};return res.end(JSON.stringify(profiles[b.environment]));
   }
   if(op==='profile-preference')return res.end(JSON.stringify({environment:b.environment,desiredEnabled:b.desiredEnabled}));
   if(op==='profile-reveal'){assert.equal(b.adminPassword,'fixture-admin');return res.end(JSON.stringify({environment:b.environment,credentials:saved[b.environment]}));}
   if(op==='connection')return res.end(JSON.stringify({source:'fixture'}));
   res.statusCode=404;return res.end('{}');
  }
  res.setHeader('Content-Type','text/html');res.end('<!doctype html><div id="root"></div><script defer src="/app.js"></script>');
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 const cache=process.env.PLAYWRIGHT_BROWSERS_PATH||path.join(os.homedir(),'.cache','ms-playwright');
 const candidates=fs.existsSync(cache)?fs.readdirSync(cache).filter(p=>p.startsWith('chromium_headless_shell-')).map(p=>path.join(cache,p,'chrome-headless-shell-linux64/chrome-headless-shell')):[];
 const executablePath=[process.env.BROWSER_BIN,'/usr/bin/chromium',...candidates].find(p=>p&&fs.existsSync(p));
 let browser;
 try{
  browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{}),args:['--no-sandbox']});const page=await browser.newPage();
  await page.goto(origin);await page.getByRole('heading',{name:'Gateway Information'}).waitFor();
  assert.equal(await page.locator('input[name=appKey]').count(),1,'only one credential profile may be mounted');
  const save=()=>page.getByRole('button',{name:'Save encrypted credentials',exact:true});
  await save().click();await page.getByRole('alert').filter({hasText:'all four fields are required'}).waitFor();assert.equal(requests.length,0);
  // Browser/password manager may fill DOM values without input/change events.
  await page.evaluate(v=>{for(const [k,x] of Object.entries(v))document.querySelector('input[name='+k+']').value=x;},fixture('sandbox'));
  rejectNext=true;await save().click();await page.getByRole('alert').filter({hasText:'HTTP 403'}).waitFor();
  assert.equal(await page.locator('input[name=appKey]').inputValue(),fixture('sandbox').appKey,'failed save must retain input');
  await save().click();await page.getByRole('heading',{name:'Sandbox credentials · Configured'}).waitFor();await page.waitForFunction(()=>document.querySelector('input[name=appKey]').value==='');
  assert.deepEqual(saved.sandbox,fixture('sandbox'));assert.equal(requests.filter(r=>r.op==='profile-save').length,2);assert.ok(requests.filter(r=>r.op==='profile-save').every(r=>r.origin===origin));
  await page.getByRole('button',{name:'Reveal saved credentials'}).click();await page.getByLabel('ERP admin password').fill('fixture-admin');await page.getByRole('button',{name:'Verify & Reveal'}).click();await page.waitForFunction(v=>document.querySelector('input[name=appSecret]').value===v,fixture('sandbox').appSecret);
  await page.getByRole('radio',{name:'Live / Production',exact:true}).check();await page.getByRole('heading',{name:'Production credentials · Missing'}).waitFor();assert.equal(await page.locator('input[name=appKey]').count(),1);assert.equal(await page.locator('input[name=appSecret]').inputValue(),'');
  for(const [k,v] of Object.entries(fixture('live')))await page.locator('input[name='+k+']').fill(v);
  await save().click();await page.getByRole('heading',{name:'Production credentials · Configured'}).waitFor();assert.deepEqual(saved.live,fixture('live'));assert.deepEqual(saved.sandbox,fixture('sandbox'));
  await page.getByRole('radio',{name:'Sandbox',exact:true}).check();await page.getByRole('heading',{name:'Sandbox credentials · Configured'}).waitFor();assert.equal(await page.locator('input[name=appKey]').inputValue(),'');
  assert.equal(requests.filter(x=>x.op==='settings'||x.op==='mode').length,0);
  console.log('PASS one selected profile form; DOM autofill save POST; same-origin JSON; error retention; encrypted-save response/readback status; authorized reveal; mode isolation; no activation.');
 }finally{await browser?.close();await new Promise(r=>server.close(r));}
})().catch(err=>{console.error(err);process.exitCode=1;});
