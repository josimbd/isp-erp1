// Isolated client-only React fixture. Never contacts production.
const {chromium}=require('playwright');
const {buildPreview}=require('./client-roster-preview.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http');
(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jupiter-language-'));let server,browser;
 try{
  await buildPreview(dir,{brandPages:true});
  server=http.createServer((req,res)=>{const file=new URL(req.url,'http://fixture.invalid').pathname==='/app.js'?'app.js':'index.html';res.setHeader('Content-Type',file==='app.js'?'application/javascript':'text/html');res.end(fs.readFileSync(path.join(dir,file)));});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_BIN||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined,args:['--no-sandbox','--disable-dev-shm-usage']});
  for(const theme of ['light','dark'])for(const width of [320,360,390,412,980,1024,1280,1440,1536]){
   const context=await browser.newContext({viewport:{width,height:850}});const external=[];
   await context.route('**/*',route=>{const url=route.request().url();if(new URL(url).origin===origin)return route.continue();if(/translate\.google|translation\.googleapis|googleusercontent.*translate/i.test(url))external.push(url);return route.abort();});
   // The percentage card is optional. Enable it only in this synthetic
   // staff profile so we assert the translated card, not its editor option.
   await context.addInitScript(()=>{
    const key="jupiter.staff-cards.v1."+location.host+"."+encodeURIComponent("fixture:admin")+".monitoring";
    if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify({"client-monitoring-online-percent":{off:false}}));
   });
   const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
   const url=view=>origin+'/?page='+view+'&theme='+theme+'&persistLanguage=1';
   const tabs=page.locator('.j-topbar .j-language-tabs[role="group"]');
   const expectLanguage=async(lang)=>{
    await page.waitForFunction(l=>document.documentElement.lang===l&&document.querySelector('.j-language-tabs button.active')?.textContent?.trim()===(l==='en'?'EN':'বাংলা'),lang);
    assert.equal(await page.locator('html').getAttribute('translate'),'no');
    assert.equal(await tabs.getAttribute('aria-label'),lang==='en'?'Select interface language':'ইন্টারফেসের ভাষা নির্বাচন করুন');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth<=2),true,theme+'/'+width+'/'+lang+' page overflow');
   };
   const select=async(lang)=>{
    // Language controls stay in the header, independent of the subscription popover.
    const label=theme+'/'+width+'/'+lang;
    assert.equal(await tabs.count(),1,label+' language group');
    assert.equal(await tabs.isVisible(),true,label+' language tabs');
    assert.equal(await tabs.evaluate(el=>el.closest('.j-header-preferences')===null),true,label+' inline selector');
    assert.equal(await tabs.locator('button').count(),2,label+' language buttons');
    assert.equal(await tabs.locator('button.active[aria-pressed="true"]').count(),1,label+' current language');
    const target=tabs.getByRole('button',{name:lang==='en'?'EN':'বাংলা',exact:true});
    assert.equal(await target.isVisible(),true,label+' switch visible');
    assert.equal(await target.getAttribute('aria-pressed'),'false',label+' alternate language');
    const rect=await target.boundingBox();
    assert.ok(rect&&rect.width>0&&rect.height>0&&rect.x>=0&&rect.y>=0&&rect.x+rect.width<=width&&rect.y+rect.height<=850,label+' switch in viewport');
    await target.click();
    await expectLanguage(lang);
    assert.equal(await tabs.locator('button.active[aria-pressed="true"]').textContent(),lang==='en'?'EN':'বাংলা',label+' selected language');
    assert.equal(await page.evaluate(()=>localStorage.getItem('jupiter-ui-language')),lang);assert.ok((await context.cookies()).some(c=>c.name==='jupiter-ui-language'&&c.value===lang));};
   await page.goto(url('billing'));await expectLanguage('bn');
   for(const lang of ['en','bn']){
    await select(lang);
    await page.reload();await expectLanguage(lang);
    for(const [view,selector,en,bn] of [
      ['billing','nav[data-staff-kpis]','Billing summary','বিলিংয়ের সারসংক্ষেপ'],
      ['monitoring','nav[data-staff-kpis] [data-menu-key="client-monitoring-online-percent"][data-card-title]','Online percentage','অনলাইন থাকার শতকরা হার'],
      ['customers','.roster-title-count','Subscriber workspace','গ্রাহক ব্যবস্থাপনার কর্মক্ষেত্র'],
      ['left','.left-row-actions-panel','Recovery details','পুনরুদ্ধারের বিস্তারিত']
    ]){
     await page.goto(url(view));await expectLanguage(lang);const locator=page.locator(selector).first();await locator.waitFor({state:'attached'});
     const actual=view==='billing'?await locator.getAttribute('aria-label'):view==='monitoring'?await locator.getAttribute('data-card-title'):await locator.textContent();
     assert.ok(actual?.includes(lang==='en'?en:bn),theme+'/'+width+'/'+view+'/'+lang+': '+actual);
    }
   }
   assert.deepEqual(errors,[]);assert.deepEqual(external,[]);await context.close();
  }
  console.log('PASS built-in BN/EN selector, reload, cookie/localStorage persistence, cross-list labels and mobile/desktop light/dark fixture');
 }finally{await browser?.close();if(server)await new Promise(r=>server.close(r));fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
