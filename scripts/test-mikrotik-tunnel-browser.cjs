// Real React/browser form lifecycle; HTTP and all configuration are synthetic.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {buildSync}=require('esbuild'),{chromium}=require('playwright');
const pool={cidr:'10.77.20.0/24',gateway:'10.77.20.1',revision:1};
const config={protocol:'wireguard',endpoint:'vpn.fixture.invalid',port:51820,interfaceName:'fixture-tunnel',managementCidrs:[pool.cidr],serverPublicKey:'A'.repeat(43)+'=',clientCertificate:'',keepalive:25};
const empty=()=>({success:true,routerId:7,pool:null,mayEdit:true,mayInstall:true,mayManagePool:true,identityConfirmed:true,routerOsVersion:'7.24.5',provider:{available:false,protocols:[],reason:'No approved VPN server provisioner is installed on the registered backend.'},profile:null});
function ready(){const view=empty();view.pool=pool;view.provider={available:true,protocols:['wireguard','l2tp','sstp','openvpn'],reason:null,installerTrustReady:true,installerCaFingerprints:['a'.repeat(64)],listeners:[{protocol:'wireguard',endpoint:config.endpoint,port:config.port,serverPublicKey:config.serverPublicKey,serverCaFingerprints:[]}]};view.profile={revision:3,config,address:'10.77.20.2',publicKey:'B'.repeat(43)+'=',username:'',secretConfigured:true,state:'server_ready',receipt:{tenantId:'fixture',routerId:7,generation:'12345678-1234-1234-1234-123456789abc',address:'10.77.20.2',protocol:'wireguard',state:'server_ready',checkedAt:new Date().toISOString(),code:'fixture_verified',transports:['api','api_ssl','direct_rest','snmp']},updatedAt:new Date().toISOString()};return view;}
const bundle=buildSync({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
  import React from "react";import {createRoot} from "react-dom/client";import {MemoryRouter} from "react-router";
  import {RouterTunnelSetup} from "./app/components/RouterTunnelSetup";
  import {UiLanguageContext} from "./app/lib/ui-language-context";
  import {themeVariables} from "./app/components/PublishedUi";import {defaultUi} from "./app/lib/ui-catalog";
  localStorage.setItem("jupiter-ui-language","en");
  const root=createRoot(document.getElementById("app"));window.unmountFixture=()=>root.unmount();
  const mode=window.fixtureMode||"light",theme=defaultUi().theme;
  root.render(<MemoryRouter><UiLanguageContext.Provider value="en"><main className="j-shell" data-theme={mode} data-customized="yes" style={{...themeVariables(theme,mode),maxWidth:860,margin:"24px auto",padding:24,borderRadius:16,background:"var(--jos-paper)",color:"var(--jos-ink)"}}><RouterTunnelSetup routerId={7} routerName="Fixture Core Router" routerOsVersion="7.24.5"/></main></UiLanguageContext.Provider></MemoryRouter>);
`},bundle:true,write:false,platform:'browser',jsx:'automatic',loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"production"'}}).outputFiles[0].text;
const css=['app/styles/theme-tokens.css','app/styles/erp-responsive.css','app/components/router-tunnel-setup.css'].map(file=>fs.readFileSync(file,'utf8')).join('\n')+'\n*{box-sizing:border-box}body{margin:0;padding:10px;background:#eaf0f6;font:14px/1.5 system-ui,sans-serif}.j-shell[data-theme=dark]{background:var(--jos-paper,#162131)}';
async function isolateNetwork(page){
  const unexpected=[];
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!=='https://fixture.invalid'){unexpected.push(url.origin);await route.abort();return;}
    await route.fallback();
  });
  return unexpected;
}

(async()=>{
  // Oracle's pinned lane installs only the Chromium shell and exports BROWSER_BIN.
  const executable=process.env.BROWSER_BIN||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||(fs.existsSync(chromium.executablePath())?undefined:'/usr/bin/chromium');
  const browser=await chromium.launch({headless:true,...(executable?{executablePath:executable}:{})});
  try{
    for(const [mode,width] of [['light',1100],['dark',1100],['light',390],['dark',390]]){
      const page=await browser.newPage({viewport:{width,height:1100}}),errors=[],requests=[];let view=empty();
      const unexpected=await isolateNetwork(page);
      page.on('pageerror',error=>errors.push(error.message));
      await page.route('https://fixture.invalid/**',async route=>{
        const request=route.request(),url=new URL(request.url());
        if(url.pathname==='/'){await route.fulfill({contentType:'text/html',body:'<div id="app"></div>'});return;}
        if(url.pathname!=='/api/mikrotik/tunnel'){await route.abort();return;}
        if(request.method()==='POST'){
          const b=request.postDataJSON();requests.push(b);
          if(b.operation==='save_pool'){assert.deepEqual(b.pool,{cidr:pool.cidr,gateway:pool.gateway});view.pool=pool;}
          else if(b.operation==='save'){
            assert.equal(b.config.protocol,'l2tp');assert.equal(b.password,'synthetic-form-password');assert.equal(b.ipsecSecret,'synthetic-ipsec-secret');
            view.profile={revision:1,config:b.config,address:'10.77.20.2',publicKey:'',username:b.username,secretConfigured:true,state:'prepared',receipt:null,updatedAt:new Date().toISOString()};
          }else assert.fail('Unconfigured backend must not dispatch '+b.operation);
        }
        await route.fulfill({json:view});
      });
      await page.goto('https://fixture.invalid');await page.evaluate(mode=>{window.fixtureMode=mode;},mode);await page.addStyleTag({content:css});await page.addScriptTag({content:bundle});
      await page.getByText('VPN server setup required',{exact:true}).waitFor();
      const options=page.locator('[data-field-key=tunnel-protocol] option');assert.equal(await options.count(),4);assert.equal(await options.evaluateAll(rows=>rows.some(r=>r.disabled)),false,'Every protocol remains selectable');
      await page.locator('[data-field-key=tunnel-pool-cidr]').fill(pool.cidr);await page.locator('[data-field-key=tunnel-pool-gateway]').fill(pool.gateway);
      await page.locator('[data-menu-key=network-tunnel-save-pool]').click();await page.getByText('Private pool saved. Addresses will be reserved automatically.',{exact:true}).waitFor();
      await page.locator('[data-field-key=tunnel-protocol]').selectOption('l2tp');assert.equal(await page.locator('[data-field-key=tunnel-port]').inputValue(),'1701');
      await page.locator('[data-field-key=tunnel-endpoint]').fill('vpn.fixture.invalid');await page.locator('[data-field-key=tunnel-username]').fill('fixture-router');
      await page.locator('[data-field-key=tunnel-password]').fill('synthetic-form-password');await page.locator('[data-field-key=tunnel-ipsec-secret]').fill('synthetic-ipsec-secret');
      await page.locator('[data-menu-key=network-tunnel-save]').click();await page.getByText('10.77.20.2',{exact:true}).waitFor();
      assert.equal(await page.locator('[data-field-key=tunnel-password]').inputValue(),'');assert.equal(await page.locator('[data-field-key=tunnel-ipsec-secret]').inputValue(),'');
      assert.equal(await page.locator('[data-menu-key=network-tunnel-prepare]').isDisabled(),true);assert.equal(await page.locator('[data-menu-key=network-tunnel-installer]').isDisabled(),true);
      assert.equal(requests.filter(b=>b.operation==='save').length,1);assert(!(await page.content()).includes('synthetic-form-password'));
      const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth+1);assert.equal(overflow,false,mode+' '+width+' has no horizontal overflow');
      if(process.env.PHASE2_PREVIEW_DIR&&width===1100){fs.mkdirSync(process.env.PHASE2_PREVIEW_DIR,{recursive:true});await page.screenshot({path:path.join(process.env.PHASE2_PREVIEW_DIR,'phase2-tunnel-'+mode+'.png'),fullPage:true});}
      assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[],'No non-fixture network attempt is permitted');await page.close();
    }
    // Visibility OFF removes controls from the real DOM; a missing permission
    // field also fails closed during a staggered frontend/backend deployment.
    for(const restriction of ['installer','edit','missing']){
      const page=await browser.newPage(),errors=[],requests=[],view=ready(),unexpected=await isolateNetwork(page);
      view.mayInstall=false;if(restriction==='edit')view.mayEdit=false;if(restriction==='missing'){delete view.mayEdit;delete view.mayInstall;}
      page.on('pageerror',e=>errors.push(e.message));
      await page.route('https://fixture.invalid/**',async route=>{
        const request=route.request(),url=new URL(request.url());
        if(url.pathname==='/'){await route.fulfill({contentType:'text/html',body:'<div id="app"></div>'});return;}
        if(url.pathname!=='/api/mikrotik/tunnel'){await route.abort();return;}
        if(request.method()==='POST'){requests.push(request.postDataJSON());await route.fulfill({status:403,json:{success:false}});return;}
        await route.fulfill({json:view});
      });
      await page.goto('https://fixture.invalid');await page.addStyleTag({content:css});await page.addScriptTag({content:bundle});await page.getByText('10.77.20.2',{exact:true}).waitFor();
      for(const key of ['network-tunnel-installer','network-tunnel-copy'])assert.equal(await page.locator('[data-menu-key='+key+']').count(),0,restriction+' removes '+key);
      assert.equal(await page.getByLabel('Tunnel connect command').count(),0);
      for(const key of ['network-tunnel-save-pool','network-tunnel-save','network-tunnel-prepare','network-tunnel-status'])assert.equal(await page.locator('[data-menu-key='+key+']').count(),restriction==='installer'?1:0,restriction+' correctly gates '+key);
      assert.deepEqual(requests,[]);assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[],'No non-fixture network attempt is permitted');await page.close();
    }
    {
      const page=await browser.newPage(),errors=[],requests=[],unexpected=await isolateNetwork(page);let view=ready(),checks=0;
      page.on('pageerror',e=>errors.push(e.message));
      await page.route('https://fixture.invalid/**',async route=>{
        const request=route.request(),url=new URL(request.url());if(url.pathname==='/'){await route.fulfill({contentType:'text/html',body:'<div id="app"></div>'});return;}
        if(url.pathname!=='/api/mikrotik/tunnel'){await route.abort();return;}
        if(request.method()==='POST'){
          const body=request.postDataJSON();requests.push(body);
          if(body.operation==='status'){checks++;view={...view,mayInstall:false,mayEdit:checks===1};}
          else assert.equal(body.operation,'installer');
          // A stale installer field must never survive a newer OFF policy.
          await route.fulfill({json:{...view,installer:{line:'synthetic-policy-revoked-ticket',expires:Date.now()+10000}}});return;
        }
        await route.fulfill({json:view});
      });
      await page.goto('https://fixture.invalid');await page.addStyleTag({content:css});await page.addScriptTag({content:bundle});
      await page.locator('[data-menu-key=network-tunnel-installer]').click();await page.getByLabel('Tunnel connect command').waitFor();
      await page.locator('[data-menu-key=network-tunnel-status]').click();await page.locator('[data-menu-key=network-tunnel-installer]').waitFor({state:'hidden'});
      assert.equal(await page.getByLabel('Tunnel connect command').count(),0,'Successful refresh with installer OFF erases an existing ticket');
      assert(!(await page.content()).includes('synthetic-policy-revoked-ticket'),'Revoked response ticket is discarded instead of redisplayed');
      await page.locator('[data-menu-key=network-tunnel-status]').click();await page.locator('[data-menu-key=network-tunnel-status]').waitFor({state:'hidden'});
      for(const key of ['network-tunnel-save-pool','network-tunnel-save','network-tunnel-prepare','network-tunnel-installer','network-tunnel-copy'])assert.equal(await page.locator('[data-menu-key='+key+']').count(),0,'Live edit revocation removes '+key);
      assert.deepEqual(requests.map(v=>v.operation),['installer','status','status']);assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[],'No non-fixture network attempt is permitted');await page.close();
    }
    const page=await browser.newPage(),errors=[];let view=ready(),installerCalls=0;
    const unexpected=await isolateNetwork(page);
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('https://fixture.invalid/**',async route=>{
      const request=route.request(),url=new URL(request.url());if(url.pathname==='/'){await route.fulfill({contentType:'text/html',body:'<div id="app"></div>'});return;}
      if(url.pathname!=='/api/mikrotik/tunnel'){await route.abort();return;}
      if(request.method()==='POST'){
        const b=request.postDataJSON();
        if(b.operation==='installer'){installerCalls++;await new Promise(r=>setTimeout(r,80));await route.fulfill({json:{...view,installer:{line:'synthetic-single-use-bearer-ticket',expires:Date.now()+10000}}});return;}
        if(b.operation==='status'){await route.fulfill({status:403,json:{success:false,error:'No permission'}});return;}
        assert.fail('Unexpected '+b.operation);
      }
      await route.fulfill({json:view});
    });
    await page.goto('https://fixture.invalid');await page.addStyleTag({content:css});await page.addScriptTag({content:bundle});
    const button=page.locator('[data-menu-key=network-tunnel-installer]');await button.waitFor();await button.evaluate(el=>{el.click();el.click();});
    await page.getByLabel('Tunnel connect command').waitFor();assert.equal(installerCalls,1,'Immediate double click issues one ticket');
    await page.locator('[data-menu-key=network-tunnel-status]').click();await page.getByRole('alert').waitFor();
    assert.equal(await page.getByLabel('Tunnel connect command').count(),0,'Permission loss removes ticket immediately');
    assert(!(await page.content()).includes('synthetic-single-use-bearer-ticket'));assert.deepEqual(errors,[]);
    await page.evaluate(()=>window.unmountFixture());assert.deepEqual(unexpected,[],'No non-fixture network attempt is permitted');await page.close();
    console.log('PASS tunnel browser: four selectable protocols, default-open setup, configurable pool/address save, masked credentials erased after save, no pretend activation, Light/Dark desktop/mobile layout, installer/edit OFF completely hidden, missing permission fields fail closed, ticket double-submit and policy/permission-loss erasure.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
