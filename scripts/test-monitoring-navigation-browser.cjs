// Actual staff shell + native monitoring component, synthetic fixture only.
const assert=require("node:assert/strict"), fs=require("node:fs"), os=require("node:os"), path=require("node:path"),http=require("node:http");
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||"playwright"),{buildPreview}=require("./client-roster-preview.cjs");
(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"monitoring-navigation-"));
 let browser,server;
 try{
  await buildPreview(dir,{brandPages:true});
  server=http.createServer((req,res)=>{const file=new URL(req.url,"http://fixture.invalid").pathname==="/app.js"?"app.js":"index.html";res.setHeader("content-type",file==="app.js"?"application/javascript":"text/html");res.end(fs.readFileSync(path.join(dir,file)));});
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const origin="http://127.0.0.1:"+server.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_BIN||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
  for(const [width,theme,language,readOnly] of [[1440,"light","en",false],[1440,"dark","bn",false],[390,"light","en",false],[360,"dark","bn",false],[390,"dark","en",true]]){
   const page=await browser.newPage({viewport:{width,height:900}}),errors=[],external=[];
   try{
    page.on("pageerror",e=>errors.push(e.message));
    await page.route("**/*",route=>{const url=new URL(route.request().url());if(url.origin!==origin){if(url.hostname==="fonts.googleapis.com"&&route.request().resourceType()==="stylesheet")return route.fulfill({contentType:"text/css",body:""});external.push(url.origin);return route.abort();}return route.continue();});
    const fixture=origin+"/?page=monitoring&menu=published&scenario=connection-status&monitoring-navigation=1&theme="+theme+"&language="+language+(readOnly?"&permissions=read-only":"");
    await page.goto(fixture);
    const main=page.locator(".ocm-page"),form=main.locator(".ocm-filter-form"),summary=main.locator('[data-menu-key="monitoring-tools"]');
    await main.locator("#monitoring-list-table").waitFor();
    assert.equal(await page.locator(".nm-workspace").count(),0,"No unrelated Graphs tabs on monitoring");
    assert.equal(await main.locator("[data-staff-kpis] a.ocm-stat").count(),4);
    for(const [status,count] of [["all","6"],["online","2"],["offline","3"],["unknown","1"]]){
      const card=main.locator('nav[data-staff-kpis] a[data-menu-key="client-monitoring-status-'+status+'"]');
      assert.equal(await card.locator("strong").textContent(),count);
      const href=new URL(await card.getAttribute("href"),origin);
      assert.equal(href.pathname,"/network/online-clients");
      assert.equal(href.searchParams.get("status"),status==="all"?null:status);
      assert.equal(href.searchParams.get("page"),"1");
    }
    assert.equal(await main.locator(".ocm-tabs").count(),0);
    assert.equal(await form.locator('input[type="search"]').count(),1);
    assert.equal(await form.locator(".ocm-search-submit").count(),1);
    assert.equal(await form.locator(".erp-search-button").count(),0);
    assert.equal(await form.locator('select[name="server"]').count(),1);
    assert.equal(await form.locator('select[name="zone"]').count(),1);
    await form.locator(".ocm-advanced>summary").click();
    await form.locator('select[name="status"]').waitFor();
    await form.locator('select[name="status"]').selectOption("offline");
    assert.equal(await form.evaluate(el=>new FormData(el).get("status")),"offline","Hidden customized cards do not remove filter access");
    await form.locator(".ocm-advanced>summary").click();
    const top=main.locator("[data-staff-head]");
    assert.equal(await top.locator('a[href="/customers/new"]').count(),readOnly?0:1);
    assert.equal(await top.locator(':scope a[href="/network/olt-dashboard"]').isVisible().catch(()=>false),false);
    await summary.click();
    const panel=summary.locator("..").locator(".roster-menu-panel");
    await panel.waitFor({state:"visible"});
    assert.equal(await panel.locator('a[href*="view=network"]').count(),1);
    assert.equal(await panel.locator('a[href="/network/olt-dashboard"]').count(),readOnly?0:1);
    if(readOnly)assert.equal(await panel.locator('[data-menu-key="monitoring-client-settings"]').count(),0);
    else assert.equal(await panel.locator('[data-menu-key="monitoring-client-settings"]').count(),1);
    await page.keyboard.press("Escape");
    await panel.waitFor({state:"hidden"});
    const before=await page.evaluate(()=>window.__revalidations);
    await main.locator(".ocm-refresh-control").click();
    await page.waitForFunction(n=>window.__revalidations>n,before);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    if(process.env.JUPITER_MONITORING_PREVIEW_DIR&&!readOnly)await page.screenshot({path:path.join(process.env.JUPITER_MONITORING_PREVIEW_DIR,"monitoring-"+width+"-"+theme+".png")});
    // Real native menu, separate sibling hit targets; route identity and
    // accessible disclosure stay independent on desktop and mobile.
    const toggle=page.locator('.j-topbar .j-menu-toggle[aria-controls="staff-sidebar"]');if(await toggle.isVisible()&&await toggle.getAttribute("aria-expanded")==="false")await toggle.click();
    const landing=page.locator('.j-nav-parent-landing[href="/branches"]').first();
    await landing.waitFor({state:"attached"});
    const ancestors=landing.locator("xpath=ancestor::details");
    for(let i=0;i<await ancestors.count();i++){const group=ancestors.nth(i);if(!await group.evaluate(e=>e.open))await group.locator(":scope>summary").click();}
    await landing.waitFor({state:"visible",timeout:5000});
    const container=landing.locator(".."),disclosure=container.locator(":scope>details"),arrow=disclosure.locator(":scope>summary");
    assert.equal(await arrow.locator("a").count(),0);
    const [labelBox,arrowBox]=await Promise.all([landing.boundingBox(),arrow.boundingBox()]);
    assert.ok(labelBox.x+labelBox.width<=arrowBox.x+arrowBox.width-15,"Landing leaves independent arrow hit target "+JSON.stringify({labelBox,arrowBox,position:await landing.evaluate(el=>getComputedStyle(el).position)}));
    const previous=await disclosure.evaluate(e=>e.open);
    await arrow.click({position:{x:arrowBox.width-5,y:arrowBox.height/2}});
    assert.equal(await disclosure.evaluate(e=>e.open),!previous);
    assert.equal(page.url(),fixture);
    await arrow.focus();await page.keyboard.press("Space");
    assert.equal(await disclosure.evaluate(e=>e.open),previous);
    assert.equal(await landing.getAttribute("href"),"/branches");
    if(process.env.JUPITER_MONITORING_PREVIEW_DIR&&!readOnly)await page.screenshot({path:path.join(process.env.JUPITER_MONITORING_PREVIEW_DIR,"sidebar-"+width+"-"+theme+".png")});
    // Click the actual landing; local fixture server handles only synthetic URL.
    await Promise.all([page.waitForURL(origin+"/branches"),landing.click()]);
    assert.equal(new URL(page.url()).pathname,"/branches");
    assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
    console.log("PASS native monitoring + independent navigation/disclosure",width,theme,language,readOnly?"read-only":"authorized");
   }finally{await page.close();}
  }
 }finally{if(browser)await browser.close();if(server)await new Promise(resolve=>server.close(resolve));fs.rmSync(dir,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
