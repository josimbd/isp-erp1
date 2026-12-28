// Actual ClientBypassControl component, isolated React fixture, synthetic API.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {build}=require('esbuild'),{chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
(async()=>{
 const js=(await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import {ClientBypassControl} from './app/components/cache-management/ClientBypassControl';const portal=new URL(location.href).searchParams.get('fixture')==='portal';createRoot(document.getElementById('app')).render(portal?<ClientBypassControl portal/>:<ClientBypassControl customerId={27}/>);`},bundle:true,write:false,platform:'browser',jsx:'automatic',loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"production"'}})).outputFiles[0].text;
 const css=['theme-tokens','jupiter-brand'].map(n=>fs.readFileSync('app/styles/'+n+'.css','utf8')).join('\n')+'\n'+fs.readFileSync('app/components/cache-management/cache.css','utf8');
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE_PATH||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined,args:['--no-sandbox','--disable-dev-shm-usage']});
 try{for(const [width,mode] of [[1440,'light'],[1440,'dark'],[390,'light'],[390,'dark']]){
  for(const kind of ['staff','portal']){
   const page=await browser.newPage({viewport:{width,height:900}});let enabled=false,bypass;let calls=0;let posted=[];
   const reset=()=>{bypass={desired_enabled:false,verified:false,applied_enabled:null,state:'UNKNOWN',revision:0,updated_at:null,can_request:true,emergency_paused:false};};reset();
   await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());if(url.origin!=='https://bypass-fixture.invalid')return route.abort();
    if(url.pathname.startsWith('/fonts/appearance/')&&url.pathname.endsWith('.woff2'))return route.fulfill({contentType:'font/woff2',body:fs.readFileSync('public'+url.pathname)});
    if(url.pathname.startsWith('/api/')){
     calls++;assert.equal(url.pathname,kind==='portal'?'/api/client/cache-bypass':'/api/cache/client-bypass');assert.equal(url.search,kind==='portal'?'':'?customerId=27');
     if(!enabled)return route.fulfill({status:404,json:{success:false}});
     if(req.method()==='POST'){const body=req.postDataJSON();assert.deepEqual(Object.keys(body).sort(),['enabled','revision']);assert.equal(body.revision,bypass.revision);posted.push(body);bypass={...bypass,desired_enabled:body.enabled,state:'PENDING',revision:bypass.revision+1};}
     return route.fulfill({json:{success:true,bypass}});
    }
    return route.fulfill({contentType:'text/html; charset=utf-8',body:`<meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><div class='j-shell' data-theme='${mode}'><p style='font:600 12px system-ui;color:var(--jos-muted)'>REVIEW FIXTURE | SYNTHETIC DATA | NOT LIVE · ${kind==='portal'?'Customer Portal':'Client Edit'}</p><div id='app'></div></div>`});
   });
   async function mount(){await page.goto(`https://bypass-fixture.invalid/?fixture=${kind}`);await page.evaluate(()=>localStorage.setItem('jupiter-ui-language','en'));await page.addStyleTag({content:css+'\nbody{margin:0}.j-shell{padding:10px;background:var(--jos-canvas);min-height:100vh;font-family:var(--font-family-base)}'});await page.addScriptTag({content:js});}
   await mount();await page.waitForFunction(()=>!!document.getElementById('app'));for(let i=0;i<25&&calls===0;i++)await new Promise(r=>setTimeout(r,20));assert.equal(await page.getByRole('region',{name:'Cache bypass request'}).count(),0);
   enabled=true;await mount();await page.getByText('No saved request',{exact:true}).waitFor();
   await page.getByRole('button',{name:'Request bypass ON'}).click();await page.getByText('Pending / unapplied',{exact:true}).waitFor();await page.getByText('Request saved. Router application is not verified.',{exact:true}).waitFor();
   assert.equal(posted.length,1);assert.deepEqual(posted[0],{enabled:true,revision:0});
   assert.ok(await page.getByText('Actual router bypass: unverified.',{exact:false}).isVisible());assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   if(process.env.CACHE_SCREENSHOT_DIR){fs.mkdirSync(process.env.CACHE_SCREENSHOT_DIR,{recursive:true});await page.evaluate(()=>document.fonts.ready);await page.screenshot({path:path.join(process.env.CACHE_SCREENSHOT_DIR,`cache-bypass-${kind}-${width}-${mode}.png`),fullPage:true});}
   await page.getByRole('button',{name:'Request bypass OFF'}).click();await page.waitForFunction(()=>document.querySelector('.cache-banner strong')?.textContent==='OFF');assert.deepEqual(posted[1],{enabled:false,revision:1});
   enabled=false;await mount();await page.waitForTimeout(100);assert.equal(await page.getByRole('region',{name:'Cache bypass request'}).count(),0);
   await page.close();console.log(`PASS ${kind} ${width}/${mode}: module OFF hidden, ON/OFF requests only, pending/unverified, no overflow`);
  }
 }}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
