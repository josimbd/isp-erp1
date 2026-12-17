// Actual React route, synthetic configuration and explicit local-only boundaries.
const assert=require('node:assert/strict');
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const esbuild=require('esbuild');
const {chromium}=require(process.env.PAYMENT_PROXY_TEST_PLAYWRIGHT||'playwright');
const repo=path.resolve(__dirname,'..');
const target=path.join(repo,'app/routes/settings.payments.static-ip-proxy.tsx');
const fixtureToken='ab'.repeat(32),ip='192.0.2.22';
const fixturePrimary={label:'Fixture primary',endpoint:'https://proxy.example.test',port:null,enabled:false,collectorId:null,hasSecret:true,health:null};
const config={success:true,timeoutMs:4000,slots:{primary:null,backup:{label:'Fixture backup',endpoint:'',port:8080,enabled:false,collectorId:'fixture-node',hasSecret:true,health:null}},collectors:[{id:'fixture-node',label:'Fixture Oracle',paymentProxyDeploy:true}],deploymentAvailable:true};
const requests=[];
const mocked={
 'react-router':`import React from 'react';export const Link=({to,children,...rest})=>React.createElement('a',{href:to,...rest},children);export const useLoaderData=()=>({provisioned:!location.search.includes('unprovisioned')});`,
 '../components/CollectorHosts':`export const confirmCollectorAction=async payload=>{const response=await fetch('/api/collector/hosts',{method:'POST',body:JSON.stringify(payload)});return response.json();};`,
 '../lib/auth.server':`export const getStaffSession=()=>{throw Error('Server authorization may not execute in the browser');};`,
 '../lib/payment-settings-access.server':`export const settingsTabAccess=()=>{throw Error('Server authorization may not execute in the browser');};`,
 '../lib/payment-proxy.server':`export const paymentProxyProvisioned=()=>{throw Error('Server provisioning may not execute in the browser');};`,
 '../lib/use-ui-language':`export const useUiLanguage=()=>({t:value=>value});`,
};
async function main(){
 const built=await esbuild.build({absWorkingDir:repo,stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import Route from ${JSON.stringify(target)};createRoot(document.getElementById('root')).render(React.createElement(Route));`,resolveDir:repo,loader:'tsx'},bundle:true,write:false,outfile:'fixture.js',plugins:[{name:'offline-proxy-ui',setup(build){build.onResolve({filter:/.*/},args=>Object.hasOwn(mocked,args.path)?{path:args.path,namespace:'mock',sideEffects:false}:null);build.onLoad({filter:/.*/,namespace:'mock'},args=>({contents:mocked[args.path],resolveDir:repo}));}}]});
 const files=new Map(built.outputFiles.map(file=>['/'+path.basename(file.path),file]));
 const server=http.createServer(async(req,res)=>{
  const uri=new URL(req.url,'http://localhost').pathname;
  if(files.has(uri)){res.setHeader('Content-Type',uri.endsWith('.css')?'text/css':'text/javascript');return res.end(files.get(uri).contents);}
  if(uri==='/fixture-font.woff2'){res.setHeader('Content-Type','font/woff2');return res.end(fs.readFileSync(path.join(repo,'public/fonts/appearance/plus-jakarta-sans-latin-wght-normal.woff2')));}
  if(uri==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');return res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><style>@font-face{font-family:FixtureJakarta;src:url(/fixture-font.woff2)}body{font-family:FixtureJakarta,sans-serif;line-height:1.4}</style><div id="root"></div><script src="/fixture.js"></script>');}
  const json=(value,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(value));};
  if(uri==='/api/payment-proxy/settings'&&req.method==='GET'){requests.push({method:'GET'});return json(config);}
  if(req.method!=='POST'){res.writeHead(404);return res.end();}
  let body='';for await(const chunk of req)body+=chunk;
  const payload=JSON.parse(body);requests.push({uri,...payload});
  if(uri==='/api/collector/hosts'){return json({id:'fixture-job'});}
  if(uri!=='/api/payment-proxy/settings'){return json({success:false},404);}
  if(payload.intent==='save'&&payload.slot==='primary'){
   const exists=!!config.slots.primary;
   config.slots.primary={...fixturePrimary,...payload,health:config.slots.primary?.health??null};
   config.timeoutMs=payload.timeoutMs;
   return json({success:true,...(!exists&&{secret:fixtureToken})});
  }
  if(payload.intent==='test'&&payload.slot==='primary'){
   config.slots.primary.health={state:'online',outboundIp:ip,latencyMs:42,checkedAt:Date.now()};
   return json({success:true});
  }
  return json({success:false},400);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 let browser;
 try{
  browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined,headless:true,args:['--no-sandbox']});
  const context=await browser.newContext({viewport:{width:390,height:840},permissions:['clipboard-read','clipboard-write']});
  await context.route('**/*',route=>route.request().url().startsWith(origin+'/')?route.continue():route.abort());
  const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(origin+'/?unprovisioned');
  await page.getByText('Proxy routing is OFF. Existing payments are unchanged.').waitFor();
  assert.equal(await page.getByRole('button',{name:'Save proxy',exact:true}).count(),0);
  assert.deepEqual(requests,[]);
  await page.goto(origin);
  const primary=page.getByRole('region',{name:'Primary proxy'}),backup=page.getByRole('region',{name:'Backup proxy'});
  await primary.getByText('Not tested').waitFor();
  assert.equal(await primary.getByRole('checkbox').count(),0);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
  await primary.getByLabel('Proxy label').fill(fixturePrimary.label);
  await primary.getByLabel('HTTPS endpoint or static IP URL').fill(fixturePrimary.endpoint);
  await primary.getByRole('button',{name:'Save proxy',exact:true}).click();
  const secret=primary.getByRole('textbox',{name:'One-time proxy token',exact:true});
  await secret.waitFor();
  assert.equal(await secret.inputValue(),fixtureToken);
  await primary.getByRole('button',{name:'Copy token',exact:true}).click();
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),fixtureToken);
  assert.equal(await primary.getByRole('checkbox').count(),0);
  await primary.getByRole('button',{name:'Hide token',exact:true}).click();
  assert.equal(await secret.count(),0);
  await primary.getByRole('button',{name:'Test connection & check outbound IP',exact:true}).click();
  await primary.getByText('Online',{exact:true}).waitFor();
  const enable=primary.getByRole('checkbox',{name:'Enable proxy routing'});
  await enable.waitFor();
  await page.getByRole('button',{name:'Copy IPs for whitelisting'}).click();
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),ip);
  await enable.check();
  await primary.getByRole('button',{name:'Save proxy',exact:true}).click();
  await primary.getByText('ON',{exact:true}).waitFor();
  assert.equal(await primary.getByRole('button',{name:'Rotate secret token'}).count(),0);
  await backup.getByRole('button',{name:'Deploy proxy on Ubuntu'}).click();
  await backup.getByText('Installation queued; wait for the collector to confirm it.').waitFor();
  assert.deepEqual(requests.find(x=>x.uri==='/api/collector/hosts'),{uri:'/api/collector/hosts',op:'payment-proxy-install',node:'fixture-node',target:'payment-proxy',pop:0});
  config.collectors[0].paymentProxyDeploy=false;
  await page.setViewportSize({width:1440,height:900});
  await page.reload();
  await primary.getByText('ON',{exact:true}).waitFor();
  assert.equal(await backup.getByRole('button',{name:'Deploy proxy on Ubuntu'}).count(),0);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),1440);
  assert.equal(await secret.count(),0);
  assert.equal(await page.locator('input').evaluateAll(inputs=>inputs.some(input=>input.value===('ab'.repeat(32)))),false);
  assert.deepEqual(errors,[]);
  assert.deepEqual(requests.filter(x=>x.uri==='/api/payment-proxy/settings').map(x=>[x.intent,x.slot,x.enabled]),[['save','primary',false],['test','primary',undefined],['save','primary',true]]);
  console.log('PASS: proxy UI fail-closed provisioning, save OFF, one-time token, test/egress, enable, passkey job input and 390px layout.');
 }finally{if(browser)await browser.close();server.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
