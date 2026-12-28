// Real React + Chromium. Mock only HTTP; abort every non-fixture request.
// This suite intentionally creates no screenshots or production operations.
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),{chromium}=require("playwright");
const f=require("./fixtures/vpn-node-ui.cjs"),bundle=f.browserBundle();
const css=["app/styles/theme-tokens.css","app/components/vpn-node-workspace.css"].map(file=>fs.readFileSync(path.join(f.root,file),"utf8")).join("\n")+"\n*{box-sizing:border-box}body{margin:0;padding:12px;font:14px/1.5 system-ui,sans-serif}.j-shell{max-width:1500px;margin:auto}";
async function mount(browser,{mode="light",width=1280,initial=f.board(),handler}={}){
  const page=await browser.newPage({viewport:{width,height:1100}}),errors=[],unexpected=[],requests=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.route("**/*",async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!=="https://fixture.invalid"){unexpected.push(url.origin);await route.abort();return;}
    if(url.pathname==="/"){await route.fulfill({contentType:"text/html",body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div>'});return;}
    assert.equal(url.pathname,"/api/network/vpn-nodes");const body=request.method()==="POST"?request.postDataJSON():null;requests.push({body,url});
    const result=handler?await handler(body,url):{json:initial};await route.fulfill(result);
  });
  await page.goto("https://fixture.invalid");await page.evaluate(({mode,initial})=>{localStorage.setItem("jupiter-ui-language","en");window.fixtureMode=mode;window.fixtureBoard=initial;},{mode,initial});await page.addStyleTag({content:css});await page.addScriptTag({content:bundle});
  await page.getByRole("heading",{name:"VPN Nodes",exact:true}).waitFor();
  return{page,errors,unexpected,requests,async finish(){assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);await page.close();}};
}
async function noOverflow(page,label){assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth+1),false,label+" has no horizontal overflow");}
async function step(page,key){await page.locator('[data-menu-key="vpn-node-step-'+key+'"]').click();}

(async()=>{
  const executable=process.env.BROWSER_BIN||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||(fs.existsSync(chromium.executablePath())?undefined:"/usr/bin/chromium");
  const browser=await chromium.launch({headless:true,...(executable?{executablePath:executable}:{})});
  try{
    for(const [mode,width] of [["light",1280],["dark",1280],["light",390],["dark",320]]){
      let view=f.board(),imports=0;
      const fixture=await mount(browser,{mode,width,handler:async body=>{
        if(!body)return{json:view};
        if(body.operation==="save"){assert.equal(body.id,view.page.nodes[0].id);assert.equal(body.draft.allowedPorts.length,6);const saved={...view.page.nodes[0],...body.draft,revision:2,configurationRevision:2,configurationSha256:"b".repeat(64)};view={...view,page:{...view.page,nodes:[saved]}};return{json:{ok:true,...view,node:saved}};}
        if(body.operation==="check_ingress")return{json:{ok:true,...view,ingress:f.report(view.page.nodes[0])}};
        if(body.operation==="import_diagnostic"){imports++;assert.equal(body.diagnosticKind,"oci");return{json:{ok:true,...view,ingress:f.report(view.page.nodes[0])}};}
        assert.fail("Unexpected operation "+body.operation);
      }});const {page}=fixture;
      assert.equal(await page.locator('input[type="checkbox"]').count(),4);assert.equal(await page.locator('input[type="number"]').count(),6);
      const search=page.locator('input[name="vpn_node_search"]');assert.equal(await search.evaluate(el=>el.scrollWidth<=el.clientWidth),true,"Search input does not scroll");
      const placeholderFits=await search.evaluate(el=>{const style=getComputedStyle(el),canvas=document.createElement("canvas"),context=canvas.getContext("2d");context.font=style.font;return context.measureText(el.placeholder).width<=el.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);});assert(placeholderFits,"Full search placeholder fits the mobile input");
      await page.locator('input[name="vpn_node_protocol_wireguard"]').uncheck();assert.equal(await page.locator('input[name="vpn_node_port_wireguard"]').count(),0,"Protocol OFF removes its fields");await page.locator('input[name="vpn_node_protocol_wireguard"]').check();
      await page.locator('input[name="vpn_node_name"]').fill("Updated fixture node");await page.locator('[data-menu-key="vpn-node-save"]').click();await page.getByText("Node settings saved. Continue with host enrollment.",{exact:true}).waitFor();
      await noOverflow(page,mode+" "+width+" enrollment");assert.match(await page.locator('[data-section-key="vpn-node-enrollment"]').innerText(),/publicly trusted certificate/);
      await step(page,"ingress");await page.locator('[data-menu-key="vpn-node-check-ingress"]').click();await page.getByText("Ingress check completed. Review each listener and its evidence.",{exact:true}).waitFor();
      assert.equal(await page.locator('[data-status="OPEN"]').count(),3);assert.equal(await page.locator('[data-status="UNVERIFIED"]').count(),3);assert.match(await page.locator('[data-protocol="wireguard"]').innerText(),/UNVERIFIED/);
      assert.equal(await page.locator('#vpn-node-firewall-code code').textContent(),f.report().templates.ociJson);await page.getByRole("tab",{name:"UFW",exact:true}).click();assert.equal(await page.locator('#vpn-node-firewall-code code').textContent(),f.report().templates.ufw);
      const details=page.locator(".vn-import");if(!await details.evaluate(el=>el.open))await details.locator("summary").click();await page.locator('select[name="vpn_node_diagnostic_kind"]').selectOption("oci");
      await page.locator('textarea[name="vpn_node_diagnostic"]').fill('{"ingressSecurityRules":[]}');await page.locator('[data-menu-key="vpn-node-import"]').click();await page.getByText("Diagnostic imported. The evidence and its verification level are shown below.",{exact:true}).waitFor();assert.equal(imports,1);assert.equal(await page.locator('textarea[name="vpn_node_diagnostic"]').inputValue(),"");
      await noOverflow(page,mode+" "+width+" ingress");await step(page,"activation");assert.match(await page.locator('[data-section-key="vpn-node-activation"]').innerText(),/Protocol reachability is not yet fully verified/);await noOverflow(page,mode+" "+width+" activation");await fixture.finish();
    }
    for(const [mode,width] of [["light",1280],["dark",320]]){
      const oldPem="-----BEGIN CERTIFICATE-----\nOLDPUBLICCERTIFICATE\n-----END CERTIFICATE-----\n",newPem="-----BEGIN CERTIFICATE-----\nRENEWEDPUBLICCERTIFICATE\n-----END CERTIFICATE-----\n";
      let selected=f.node({lifecycle:"active",enrollment:{enrolledAt:new Date(Date.now()-86400000).toISOString(),certificateExpiresAt:new Date(Date.now()+86400000).toISOString(),certificateSha256:"1".repeat(64),certificatePem:oldPem}}),renewed=0;
      const view=()=>f.board({page:{nodes:[selected],tenantId:selected.tenantId,nextCursor:null}});
      const fixture=await mount(browser,{mode,width,initial:view(),handler:async body=>{
        assert.deepEqual(body,{operation:"renew_identity",id:selected.id,revision:selected.revision});renewed++;await new Promise(resolve=>setTimeout(resolve,80));
        selected={...selected,revision:selected.revision+1,enrollment:{...selected.enrollment,certificateSha256:"2".repeat(64),certificateExpiresAt:new Date(Date.now()+90*86400000).toISOString(),certificatePem:newPem}};
        return{json:{ok:true,...view(),node:selected,identityRenewal:{certificateSha256:selected.enrollment.certificateSha256,certificateExpiresAt:selected.enrollment.certificateExpiresAt,hostSnapshotUpdated:false}}};
      }});const{page}=fixture;await step(page,"enrollment");await noOverflow(page,mode+" "+width+" identity renewal");
      await page.locator('[data-menu-key="vpn-node-renew-identity"]').evaluate(button=>{button.click();button.click();});
      await page.getByText("ERP node identity renewed. Existing keys and host configuration are preserved. The host's saved certificate file was not changed.",{exact:true}).waitFor();assert.equal(renewed,1);
      const [download]=await Promise.all([page.waitForEvent("download"),page.locator('[data-menu-key="vpn-node-download-identity"]').click()]);
      assert.equal(download.suggestedFilename(),"vpn-node-"+selected.id+"-identity.pem");assert.equal(fs.readFileSync(await download.path(),"utf8"),newPem);
      await page.evaluate(initial=>window.renderFixture(initial),view());await step(page,"enrollment");
      const off=view();off.disabled=["section.identity_renewal"];await page.evaluate(initial=>window.renderFixture(initial),off);
      await page.locator('[data-section-key="vpn-node-identity-renewal"]').waitFor({state:"hidden"});assert.equal(await page.locator('[data-menu-key="vpn-node-download-identity"]').count(),0);
      assert.equal(fixture.requests.length,1,"Downloading the public certificate and hiding renewal never re-enrolls the host");await fixture.finish();
    }
    {
      let enrolled=0;
      const fixture=await mount(browser,{handler:async body=>{
        if(body?.operation==="enrollment"){enrolled++;await new Promise(resolve=>setTimeout(resolve,80));return{json:{ok:true,...f.board(),enrollmentCommand:{command:"synthetic-once-only-ticket",expiresAt:new Date(Date.now()+30000).toISOString()}}};}
        return{json:f.board({mayManage:false})};
      }});const{page}=fixture;await step(page,"enrollment");await page.locator('[data-menu-key="vpn-node-enroll"]').evaluate(button=>{button.click();button.click();});await page.getByLabel("Host enrollment command").waitFor();assert.equal(enrolled,1);
      assert.equal(await page.getByLabel("Host enrollment command").inputValue(),"synthetic-once-only-ticket");await page.locator('[data-menu-key="vpn-node-refresh"]').click();await page.locator('[data-menu-key="vpn-node-enroll"]').waitFor({state:"hidden"});assert.equal(await page.getByLabel("Host enrollment command").count(),0);assert(!(await page.content()).includes("synthetic-once-only-ticket"));await fixture.finish();
    }
    {
      const fixture=await mount(browser,{initial:f.board({disabled:["action.add","action.edit","field.publicAddress","protocol.wireguard","section.summary"]})});const{page}=fixture;
      for(const selector of ['[data-menu-key="vpn-node-add"]','[data-menu-key="vpn-node-save"]','input[name="vpn_node_publicAddress"]','input[name="vpn_node_protocol_wireguard"]',".vn-summary"])assert.equal(await page.locator(selector).count(),0,"OFF completely hides "+selector);await fixture.finish();
    }
    console.log("PASS VPN node browser: actual Light/Dark desktop/mobile wizard, full search placeholder, honest listener evidence, configurable protocols, JSON import, exact firewall templates, identity renewal and actual public PEM download on desktop/320px, one-time double-submit and permission-loss erasure, strict OFF, no external requests.");
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
