// Render the actual four list routes. Only synthetic fixture data; no production requests.
// This geometry suite does not replace visual acceptance against owner's screenshots.
const {chromium}=require("playwright");
const {buildPreview}=require("./client-roster-preview.cjs");
const checkMasterBillingCards=require("./fixtures/check-master-billing-cards.cjs");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),http=require("node:http");
const assert=require("node:assert/strict");

async function checkOperationalBillingColumns(browser,origin){
 const order=["select","ledger-code","ledger-username","ledger-name","ledger-phone","ledger-zone",
  "ledger-package","ledger-expire","ledger-monthly","ledger-received","ledger-due","ledger-paymentDate","ledger-server",
  "control","status","actions","ledger-clientType","ledger-connectionType","ledger-speed","ledger-vat","ledger-advance"];
 const page=await browser.newPage({viewport:{width:1896,height:980}});
 try{
  await page.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  await page.addInitScript(order=>{
   localStorage.setItem("jupiter-list-columns:v4:billing:10",JSON.stringify(["c7"]));
   localStorage.setItem("jupiter-list-columns:v4:billing:11",JSON.stringify(["c7","c11"]));
   const owner=encodeURIComponent("fixture:admin");
   const key="jupiter.staff-grid.v2."+location.host+"."+owner+".shared";
   if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify({order,widths:{"ledger-name":150,"ledger-received":78},hidden:[]}));
   if(!localStorage.getItem("jupiter-list-columns:v5:"+owner))
     localStorage.setItem("jupiter-list-columns:v5:"+owner,JSON.stringify(["address"]));
  },order);
  await page.goto(origin+"/?page=billing&scenario=operational-columns");
  const table=page.locator("#billing-list-table[data-personal-grid=true]");
  await table.waitFor();
  assert.equal(await page.locator(".list-columns,.staff-col-settings,.staff-card-editor").count(),0,"Operational page keeps settings in the Customizer");
  const check=async(stage,omitted)=>{
   const geometry=await table.evaluate(async table=>{
    await document.fonts.ready;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const visible=row=>Array.from(row.cells).filter(cell=>cell.getBoundingClientRect().width>0)
     .sort((a,b)=>a.getBoundingClientRect().left-b.getBoundingClientRect().left);
    const head=table.tHead.rows[0],headers=visible(head),bounds=cell=>cell.getBoundingClientRect();
    const keys=headers.map(cell=>cell.dataset.staffCol||"unassigned");
    const issues=[],rows=Array.from(table.tBodies[0].rows);
    for(const key of ["expire","received"]){
     const header=head.querySelector('[data-ledger-key="'+key+'"]'),range=document.createRange();
     range.selectNodeContents(header.firstChild);
     const box=range.getBoundingClientRect(),sort=header.querySelector(".staff-sort");
     if(range.getClientRects().length!==1||box.right>bounds(sort).left)issues.push(["wrapped or overlapping heading",key]);
    }
    for(const row of rows){
     const cells=visible(row);
     if(cells.length!==headers.length)issues.push([row.dataset.clientId,"cell count",cells.length]);
     cells.forEach((cell,i)=>{
      const header=headers[i];
      if(!header||cell.dataset.staffCol!==keys[i]||Math.abs(bounds(cell).left-bounds(header).left)>=1||
       Math.abs(bounds(cell).right-bounds(header).right)>=1)issues.push([row.dataset.clientId,keys[i],cell.dataset.staffCol]);
     });
    }
    return {
     tracks:getComputedStyle(head).gridTemplateColumns.split(" ").length,keys,
     slots:headers.map(h=>Number(h.style.getPropertyValue("--staff-slot"))),
     width:Math.round(bounds(headers.find(h=>h.dataset.ledgerKey==="name")).width),receivedWidth:Math.round(bounds(headers.find(h=>h.dataset.ledgerKey==="received")).width),rowCount:rows.length,issues
    };
   });
   assert.deepEqual(geometry.keys,order.filter(key=>key!==omitted),stage+" exact visible order, including five columns after Action");
   assert.deepEqual(geometry.slots,geometry.keys.map((_,i)=>i+1),stage+" no gaps or overlaps");
   assert.equal(geometry.tracks,geometry.keys.length,stage+" one grid track per visible header");
   assert.equal(geometry.width,150,stage+" saved width");
   assert.ok(geometry.receivedWidth>=96,stage+" repair legacy narrow Received width without changing other saved widths");
   assert.equal(geometry.rowCount,8,stage+" mixed billing records");
   assert.deepEqual(geometry.issues,[],stage+" every cell has the same left and right edges as its header");
  };
  await check("Initial saved visibility");
  await page.reload();
  await table.waitFor();
  await check("Saved billing columns after reload");
  const size=page.getByLabel("Show entries",{exact:true});
  await size.selectOption("25");
  await table.locator("th[data-ledger-key=code]").waitFor({state:"detached"});
  await check("Inspector hides Customer Code","ledger-code");
  await size.selectOption("50");
  await table.locator("th[data-ledger-key=code]").waitFor({state:"attached"});
  await check("Inspector restores Customer Code");
  await page.setViewportSize({width:1366,height:900});
  await check("Laptop after revalidation");
  // Revision 11 must not resurrect retired list-specific preferences.
  await size.selectOption("100");
  await table.locator("th[data-ledger-key=monthly]").waitFor({state:"visible"});
  await page.evaluate(()=>{
    const owner=encodeURIComponent("fixture:admin");
    if(localStorage.getItem("jupiter-list-columns:v4:billing:11")!==null)throw Error("Retired v4 preferences survived");
    localStorage.setItem("jupiter-list-columns:v5:"+owner,JSON.stringify(["address","monthly"]));
    window.dispatchEvent(new Event("jupiter-shared-source-columns"));
  });
  await table.locator("th[data-ledger-key=monthly]").waitFor({state:"hidden"});
  await check("Next saved visibility revision","ledger-monthly");
  await checkMasterBillingCards(page,origin);
  console.log("PASS operational Billing List column restoration, saved order, widths and row alignment");
 }finally{await page.close()}
}

// A saved grid can put Actions in the middle of the row. Re-enable the six
// columns to its right through the real visibility menu after a cold reload.
async function checkRestoredClientColumns(browser,origin){
 const order=["select","ledger-code","ledger-username","ledger-name","ledger-phone","ledger-zone",
  "ledger-package","ledger-speed","ledger-expire","ledger-monthly","ledger-due","ledger-server",
  "control","status","actions","ledger-clientType","ledger-connectionType","ledger-received",
  "ledger-vat","ledger-advance","ledger-paymentDate"];
 const page=await browser.newPage({viewport:{width:2390,height:1280},deviceScaleFactor:0.8});
 const errors=[];
 page.on("pageerror",error=>errors.push(error.message));
 await page.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
 try{
  await page.goto(origin+"/?page=customers&status_fixture=1&scenario=all-columns");
  const table=page.locator("#customer-list-table[data-personal-grid=true]");
  const columns=page.locator(".list-columns"),summary=columns.locator("summary");
  await table.waitFor();
  // Only this isolated localhost browser context gets synthetic preferences.
  await page.evaluate(order=>{
   const key=location.host+"."+encodeURIComponent("fixture:admin")+".shared";
   localStorage.setItem("jupiter-list-columns:v5:"+encodeURIComponent("fixture:admin"),JSON.stringify(["address","profile","mac","remaining"]));
   localStorage.setItem("jupiter.staff-grid.v2."+key,JSON.stringify({widths:{},hidden:[],order}));
   localStorage.setItem("jupiter.ledger-groups.v2."+key,JSON.stringify({
    code:["username"],name:["phone"],username:["opticalRx","opticalTx"]
   }));
  },order);
  await page.reload();
  await table.waitFor();
  await summary.click();
  for(const label of ["Client Type","Connection Type","Received","VAT","Advance","Payment Date"]){
   await columns.getByLabel(label,{exact:true}).uncheck();
  }
  const check=async(expected,label)=>{
   await table.locator("tr[data-client-id='1'] [data-ledger-extra=opticalTx]").waitFor();
   const result=await table.evaluate(async t=>{
    await document.fonts.ready;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const rect=el=>el.getBoundingClientRect();
    const visible=row=>Array.from(row.cells).filter(cell=>rect(cell).width>0)
     .sort((a,b)=>rect(a).left-rect(b).left);
    const heads=visible(t.tHead.rows[0]),rows=Array.from(t.tBodies[0].rows),issues=[];
    for(const head of heads.filter(h=>["control","status","actions"].includes(h.dataset.rosterGroup))){
     const before=getComputedStyle(head,"::before");
     if(parseFloat(getComputedStyle(head).fontSize)!==0||!(parseFloat(before.fontSize)>0)||
        before.display==="none"||["none","normal",'""'].includes(before.content))
      issues.push(["missing or repeated heading",head.dataset.staffCol]);
    }
    const textLeft=el=>{
     const range=document.createRange();range.selectNodeContents(el);
     return range.getClientRects()[0]?.left;
    };
    for(const row of rows){
     const cells=visible(row),id=row.dataset.clientId;
     if(cells.length!==heads.length)issues.push(["count",id,cells.length]);
     for(const [i,cell] of cells.entries()){
      const head=heads[i],box=rect(cell);
      if(!head||head.dataset.staffCol!==cell.dataset.staffCol||
         Math.abs(box.left-rect(head).left)>1||Math.abs(box.width-rect(head).width)>1||
         Math.abs(box.right-rect(head).right)>1||Math.abs(box.top-rect(row).top)>1)
       issues.push(["alignment",id,cell.dataset.staffCol,i]);
     }
     const name=row.querySelector(".ledger-person-lines .ledger-name-text");
     const phone=row.querySelector(".ledger-person-lines [data-ledger-extra=phone]");
     if(!name||!phone||!(Math.abs(textLeft(name)-textLeft(phone))<=1)||
        rect(phone).top-rect(name).bottom<2||rect(phone).top-rect(name).bottom>3||
        phone.textContent!==row.querySelector("td[data-ledger-key=phone]").textContent)
      issues.push(["name and phone",id]);
    }
    const first=rows[0],identity=first.querySelector("td[data-ledger-key=username]");
    return {headers:heads.map(h=>h.dataset.staffCol),rows:rows.length,issues:issues.slice(0,12),
     overflow:document.documentElement.scrollWidth-innerWidth,
     extras:Array.from(first.querySelectorAll("[data-ledger-extra]"),el=>el.dataset.ledgerExtra),
     identity:identity.innerText.trim().split(/\s+/),
     href:identity.querySelector("[data-ledger-live-ip] a")?.getAttribute("href")};
   });
   assert.deepEqual(result.headers,expected,label+" exact visible order");
   assert.equal(result.rows,13,label+" populated rows");
   assert.deepEqual(result.issues,[],label+" heading, cell and name alignment");
   assert.ok(result.overflow<=1,label+" no page overflow");
   assert.deepEqual(result.extras,["username","opticalRx","opticalTx","phone"],label+" saved extra fields");
   assert.deepEqual(result.identity,["demo1001","100.64.1.11","-19.25","2.15"],label+" live address and optical values");
   assert.equal(result.href,"http://100.64.1.11/",label+" verified address link");
  };
  await page.reload();
  await check(order.slice(0,-6),"Six hidden columns after reload");
  await summary.click();
  await columns.getByRole("button",{name:"Show all columns",exact:true}).click();
  assert.equal(await columns.locator("input[type=checkbox]:not(:checked)").count(),0);
  await summary.click();
  for(const width of [1280,1440,1536,1920,2390]){
   await page.setViewportSize({width,height:1280});
   await check(order,"All 21 columns at "+width);
  }
  await page.reload();
  await check(order,"Restored 21 columns after reload");
  const reads=()=>page.evaluate(()=>window.__fixtureRequests.filter(r=>r.url.startsWith("/api/client-remote-ip")).length);
  assert.equal(await reads(),0,"A list render must not contact a router");
  const second=table.locator('tr[data-client-id="2"] td[data-ledger-key=username]');
  await second.locator(".ledger-ip-refresh").click();
  await second.locator("[data-ledger-live-ip] a").waitFor();
  assert.equal(await second.locator("[data-ledger-live-ip] a").innerText(),"100.64.1.12");
  assert.equal(await reads(),1,"One scoped request per click");
  const fifth=table.locator('tr[data-client-id="5"] td[data-ledger-key=username]');
  await fifth.locator(".ledger-ip-refresh").click();
  await fifth.getByText("IP unavailable",{exact:false}).waitFor();
  assert.equal(await fifth.locator("[data-ledger-live-ip]").count(),0);
  assert.equal(await table.locator('tr[data-client-id="3"] .ledger-ip-refresh').count(),0,"Offline row");
  assert.equal(await table.locator('tr[data-client-id="3"] [data-menu-key="receive-bill"]').count(),0,"Free row");
  assert.deepEqual(errors,[],"Browser errors in the saved 13-row Client grid");
  console.log("PASS 13 synthetic clients, six restored columns after Actions, 21 headings at five widths and reload");
 }finally{await page.close()}
}

(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"jupiter-4-list-"));
 const evidence=path.join("artifacts","client-roster","four-list-matrix");
 fs.mkdirSync(evidence,{recursive:true});
 let server,browser;
 try{
  await buildPreview(dir,{brandPages:true});
  server=http.createServer((req,res)=>{
   const target=new URL(req.url,"http://fixture.invalid").pathname==="/app.js"?"app.js":"index.html";
   res.setHeader("content-type",target==="app.js"?"application/javascript":"text/html");
   res.end(fs.readFileSync(path.join(dir,target)));
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const origin="http://127.0.0.1:"+server.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_BIN||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
  await checkOperationalBillingColumns(browser,origin);
  await checkRestoredClientColumns(browser,origin);
  let completed=0;
  // The old test compared only the four list routes, all of which inherited
  // the same WRONG list-only palette. Compare each one against a non-list
  // Configuration route as well; this catches sidebar/header color jumps.
  const chrome=page=>page.evaluate(()=>{
   const selectors=[".j-sidebar",".j-topbar"];
   return Object.fromEntries(selectors.map(selector=>{
    const el=document.querySelector(selector);
    if(!el)throw Error("Missing shared shell "+selector);
    const css=getComputedStyle(el);
    const r=el.getBoundingClientRect();
    return [selector,{backgroundColor:css.backgroundColor,backgroundImage:css.backgroundImage,color:css.color,borderColor:css.borderColor,
     display:css.display,height:Math.round(r.height*10)/10,paddingTop:css.paddingTop,paddingBottom:css.paddingBottom,borderBottomWidth:css.borderBottomWidth}];
   }));
  });
  // The sidebar is intentionally hidden on phone/tablet widths.
  // Open it with the real menu button, verify it and close it before
  // screenshotting; compare actual shown chrome with Configuration.
  const assertClosedDrawer=async(page,phase)=>{
   const result=await page.evaluate(()=>{
    const roots=[document.querySelector(".j-sidebar"),document.querySelector(".j-sidebar-backdrop")].filter(Boolean);
    const paint=roots.flatMap(root=>[root,...root.querySelectorAll("*")]).filter(el=>{
     const r=el.getBoundingClientRect(),css=getComputedStyle(el);
     return css.display!=="none"&&css.visibility==="visible"&&Number(css.opacity)>0&&r.width>0&&r.height>0&&r.right>0&&r.bottom>0&&r.left<innerWidth&&r.top<innerHeight;
    }).map(el=>el.tagName+"."+String(el.getAttribute("class")||""));
    const hits=[];
    for(const x of [8,Math.floor(innerWidth/2),innerWidth-8])for(const y of [8,Math.floor(innerHeight/2),innerHeight-8]){
     const hit=document.elementFromPoint(x,y);
     if(roots.some(root=>hit&&root.contains(hit)))hits.push([x,y]);
    }
    return {paint,hits};
   });
   assert.deepEqual(result,{paint:[],hits:[]},phase+" closed drawer descendants and backdrop must not paint or intercept the page");
  };
  const assertLeftCurrent=async(sidebar,view)=>{
   if(view!=="left")return;
   const links=sidebar.locator('a[href="/customers"],a[href="/network/online-clients"],a[href="/customers/left"]');
   assert.equal(await links.count(),3,"Exactly one ordinary roster, Client Monitoring and Left list link must remain available");
   const states=await links.evaluateAll(nodes=>nodes.map(a=>({path:new URL(a.href).pathname,current:a.getAttribute("aria-current")==="page",active:a.classList.contains("active")})));
   assert.deepEqual(states.map(s=>s.path),["/customers","/network/online-clients","/customers/left"],"Owner-approved Clients lifecycle retains unique ordered ordinary, monitoring and Left destinations");
   assert.deepEqual(states.filter(s=>s.current||s.active).map(s=>s.path),["/customers/left"],"Left roster must not also highlight ordinary Client List or Client Monitoring");
  };
  const visibleChrome=async(page,width,view)=>{
   const sidebar=page.locator(".j-sidebar").first();
   await sidebar.waitFor({state:"attached"});
   if(width>=1101){
    await sidebar.waitFor({state:"visible"});
    await assertLeftCurrent(sidebar,view);
    return chrome(page);
   }
   const toggle=page.locator(".j-menu-toggle").first();
   await toggle.waitFor({state:"visible"});
   assert.equal(await toggle.getAttribute("aria-expanded"),"false","narrow sidebar begins closed");
   assert.equal(await sidebar.isVisible(),false,"closed sidebar is hidden");
   await assertClosedDrawer(page,"before open");
   await toggle.click();
   await sidebar.waitFor({state:"visible",timeout:6000});
   assert.equal(await toggle.getAttribute("aria-expanded"),"true","menu toggles open");
   await assertLeftCurrent(sidebar,view);
   const measured=await chrome(page);
   const backdrop=page.locator(".j-sidebar-backdrop.j-backdrop-open").first();
   if(await backdrop.count())await backdrop.click({position:{x:width-8,y:400}});
   else await toggle.click();
   await sidebar.waitFor({state:"hidden",timeout:6000});
   assert.equal(await toggle.getAttribute("aria-expanded"),"false","menu closes");
   await assertClosedDrawer(page,"after close");
   return measured;
  };
  const nonListChrome=new Map(),shellBaseline=new Map(),billingRowHeight=new Map(),billingKpiGeometry=new Map();
  for(const width of [360,390,412,980,1024,1280,1440,1536])
   for(const theme of ["light","dark"]){
    const page=await browser.newPage({viewport:{width,height:880},colorScheme:theme});
    try{
     await page.goto(origin+"/?page=configuration&theme="+theme+"&scenario=connection-status",{waitUntil:"domcontentloaded"});
     await page.locator(".j-sidebar").first().waitFor({state:"attached"});
     nonListChrome.set(width+"-"+theme,await visibleChrome(page,width));
    }finally{await page.close()}
   }
  for(const view of ["billing","customers","monitoring","left"])
   for(const width of [360,390,412,980,1024,1280,1440,1536])
    for(const theme of ["light","dark"]){
     const page=await browser.newPage({viewport:{width,height:880},colorScheme:theme});
     const errors=[];
     page.on("pageerror",e=>errors.push(e.message));
     await page.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
     try{
      await page.goto(origin+"/?page="+view+"&theme="+theme+"&scenario=connection-status",{waitUntil:"domcontentloaded"});
      const root=view==="left"?"[data-billing-reference-list=left]":"[data-staff-list-root]";
      await page.locator(root).first().waitFor();
      // The accepted Billing phone view collapses status pills by default.
      // Exercise the REAL Filter control; never force hidden CSS visible or
      // treat the presence of a hidden nav as a passing interaction.
      const quickSelector=view==="monitoring"?"[data-staff-kpis].ocm-stats.billing-reference-kpis":".billing-reference-quickbar";
      const quick=page.locator(root+" "+quickSelector).first();
      await quick.waitFor({state:"attached"});
      if(!(await quick.isVisible())){
       const toggle=page.locator(root+" .ref-mobile-filter, "+root+" .ref-client-filter").first();
       assert.ok(await toggle.isVisible(),view+" "+width+" "+theme+" must expose an accessible filter toggle when the quick pills are collapsed");
       assert.equal(await toggle.getAttribute("aria-expanded"),"false",view+" phone filters start collapsed");
       await toggle.click();
       assert.equal(await toggle.getAttribute("aria-expanded"),"true",view+" clicking Filter expands the real panel");
      }
      await quick.waitFor({state:"visible",timeout:5000});
      if(view==="monitoring"){
       assert.equal(await page.locator(root+" .billing-reference-quickbar, "+root+" .ocm-tabs").count(),0,"Monitoring removes duplicate quick navigation");
       const statusLinks=await quick.locator("a.ocm-stat[data-status]").evaluateAll(nodes=>nodes.map(a=>({status:a.dataset.status,query:new URL(a.href).searchParams.get("status")||"all",active:a.getAttribute("aria-current")})));
       assert.deepEqual(statusLinks.map(x=>[x.status,x.query]),[["all","all"],["online","online"],["offline","offline"],["unknown","unknown"]]);
       assert.equal(statusLinks.filter(x=>x.active==="page").length,1,"Monitoring retains current status selection");
      }
      // Prove a single canonical design token reaches the actual four routes.
      // Preserve the accepted layout: restore the test value before geometry QA.
      const workspaceKey=view==="customers"?"clients":view;
      const sharedRoot=page.locator('[data-billing-reference-workspace="'+workspaceKey+'"][data-billing-reference-master="billing"]');
      assert.equal(await sharedRoot.count(),1,view+" must use the shared Billing-reference workspace root");
      assert.equal(await sharedRoot.getAttribute("data-billing-reference-status"),view==="left"?"left":"all",view+" base view stays in the same design contract");
      const tokenProof=await sharedRoot.evaluate((el,view)=>{
       // Monitoring now uses accessible KPI status anchors rather than duplicate pills.
       // Its real default filter panel uses the shared branded workspace surface
       // (13px radius overrides older Billing-reference panel radius tokens).
       const pill=el.querySelector(view==="monitoring"?"[data-staff-filters]":".billing-reference-pills>a");
       if(!pill)throw Error("Missing actual canonical quick-filter control or panel");
       const token=view==="monitoring"?"--ws-card":"--billing-reference-pill-radius";
       const read=()=>view==="monitoring"?getComputedStyle(pill).backgroundColor:getComputedStyle(pill).borderTopLeftRadius;
       const before=read(),radius=getComputedStyle(pill).borderTopLeftRadius,previous=el.style.getPropertyValue(token),priority=el.style.getPropertyPriority(token);
       try{
        el.style.setProperty(token,view==="monitoring"?"rgb(23, 45, 67)":"23px");
        return {before,radius,after:read()};
       }finally{
        if(previous)el.style.setProperty(token,previous,priority);else el.style.removeProperty(token);
       }
      },view);
      if(view==="monitoring"){
       assert.equal(tokenProof.before,theme==="dark"?"rgb(21, 28, 53)":"rgb(255, 255, 255)","Monitoring retains the actual shared theme surface");
       assert.equal(tokenProof.radius,"13px","Monitoring default shared filter panel radius");
       assert.equal(tokenProof.after,"rgb(23, 45, 67)","Monitoring must automatically inherit the shared workspace surface token");
      }else{
       assert.equal(tokenProof.before,width<=800?"8px":"20px",view+" preserves Billing's canonical responsive quick-pill radius at "+width+" "+theme);
       assert.equal(tokenProof.after,"23px",view+" must automatically inherit a shared Billing-reference design token change");
      }
      // This is a real desktop-grid bootstrap check, not a source-only
      // selector check. The legacy tablet CSS hid Monitoring's header
      // before its width-based personalization could initialize at 1024px.
      if(width>=1000&&view!=="left"){
       const id=view==="billing"?"billing-list-table":view==="customers"?"customer-list-table":"monitoring-list-table";
       const table=page.locator("#"+id);
       try{
        await table.locator("thead").waitFor({state:"visible",timeout:5000});
        await page.waitForFunction(id=>{
         const t=document.getElementById(id);
         return t?.dataset.personalGrid==="true"&&Array.from(t.tHead?.rows[0]?.cells||[]).some(th=>th.dataset.staffCol&&th.getBoundingClientRect().width>.5);
        },id,{timeout:5000});
       }catch(error){
        const diagnostic=await table.evaluate(t=>({grid:t.dataset.personalGrid||null,flat:t.dataset.flatLedger||null,headerDisplay:t.tHead?getComputedStyle(t.tHead).display:null,columns:Array.from(t.tHead?.rows[0]?.cells||[]).map(th=>({key:th.dataset.staffCol||th.dataset.ledgerKey||th.dataset.rosterGroup||null,width:th.getBoundingClientRect().width,display:getComputedStyle(th).display}))}));
        throw new Error(view+" desktop grid bootstrap failed "+width+" "+theme+" "+JSON.stringify(diagnostic),{cause:error});
       }
      }
      // A real loading/idle React revalidation must retain the shared desktop
      // grid slots and the same visible row layout, in either theme.
      if(view!=="left"){
       const stable=await page.evaluate(async()=>{
        const snapshot=()=>{
         const table=document.querySelector("[data-staff-list-root] table.client-roster-table");
         const row=table?.querySelector("tbody tr[data-client-id]");
         const rect=element=>{const b=element.getBoundingClientRect();return [Math.round(b.x),Math.round(b.width)]};
         return {grid:table?.dataset.personalGrid||null,template:table?.style.getPropertyValue("--staff-grid-template")||"",id:row?.dataset.clientId||null,scroll:table?.closest(".client-roster-wrap")?.scrollLeft||0,header:Array.from(table?.tHead?.rows[0]?.cells||[]).map(cell=>[cell.dataset.staffCol||null,...rect(cell)]),row:Array.from(row?.cells||[]).map(cell=>[cell.dataset.staffCol||null,...rect(cell)])};
        };
        const before=snapshot(),count=window.__revalidations;
        await window.__fixtureRefresh();
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        return {before,after:snapshot(),calls:window.__revalidations-count};
       });
       assert.equal(stable.calls,1,view+" one fixture revalidation");
       assert.deepEqual(stable.after,stable.before,view+" refresh retains columns and row geometry at "+width+" "+theme);
      }
      const result=await page.evaluate(view=>{
       const root=view==="left"?document.querySelector("[data-billing-reference-list=left]"):document.querySelector("[data-staff-list-root]");
       const quick=root.querySelector(view==="monitoring"?"[data-staff-kpis].ocm-stats.billing-reference-kpis":".billing-reference-quickbar");
       const actions=root.querySelector(".billing-reference-actions");
       const filter=root.querySelector(".billing-reference-filterbar");
       const result=root.querySelector(view==="left"?"[data-left-list-results]":"[data-staff-results]");
       const table=root.querySelector(view==="left"?"table.left-card-table":"table.client-roster-table");
       const scroll=table?.closest(view==="left"?".left-billing-scroll":".client-roster-wrap");
       const rect=e=>e?.getBoundingClientRect();
       const q=rect(quick),f=rect(filter),r=rect(root);
       const rows=[...root.querySelectorAll(view==="left"?"tbody>tr[data-left-row]":"tbody>tr[data-client-id]")].filter(el=>rect(el)?.height>0).slice(0,4);
       // Exercise the default list skin through the real Light/Dark cascade.
       // Custom Appearance colors and saved columns stay outside this check.
       if(view!=="left"&&rows.length&&root.closest('[data-workspace-surface="default"]')){
        const style=getComputedStyle(root);
        const sheet=style.getPropertyValue("--list-sheet").trim();
        if(!sheet||!style.getPropertyValue("--list-cta").includes("linear-gradient"))
         throw Error(view+" is missing the shared subscriber palette");
        const cards=[...root.querySelectorAll("[data-staff-kpis]>[data-summary-card]:not([data-card-color],[data-card-size])")].filter(el=>rect(el).height>0);
        if(!cards.length||cards.some(el=>!getComputedStyle(el).backgroundImage.includes("linear-gradient")))
         throw Error(view+" visible default metrics must use the shared tint");
        if(innerWidth<=412){
         for(const row of rows){
          const portrait=rect(row.querySelector(".roster-avatar"));
          const control=rect(row.querySelector("[data-roster-group=control] .connection-pill"));
          if(portrait?.width&&control?.width&&portrait.bottom>control.top+1)
           throw Error(view+" portrait must stay above the connection control");
          if(parseFloat(getComputedStyle(row).borderTopLeftRadius)<10)
           throw Error(view+" must keep the phone card surface");
         }
        }
       }
       if(view==="left"&&innerWidth>=1000&&rows.length){
        const color=key=>getComputedStyle(rows[0].querySelector('[data-left-field="'+key+'"]')).backgroundColor;
        if(color("code")===color("username"))throw Error("Left must distinguish its leading data cell");
       }
       if(view!=="left"&&innerWidth>=1000&&rows.length>1){
        const first=rows[0].querySelector("td[data-staff-first]"),others=[...rows[0].cells].filter(c=>c.matches("td[data-staff-col]")&&c.offsetWidth>0&&!c.classList.contains("roster-select"));
        const bg=cell=>getComputedStyle(cell).backgroundColor;
        if(!first||first!==others.sort((a,b)=>rect(a).left-rect(b).left)[0])
         throw Error(view+" must keep the leading data cell first");
        if(view==="monitoring"||view==="billing"||view==="customers"){
         if(bg(others[1])===bg(rows[1].querySelector('td[data-staff-col="'+others[1].dataset.staffCol+'"]')))
          throw Error(view+" must distinguish the first and second rows by striping");
         if(bg(first)!==bg(others[1])||getComputedStyle(first).boxShadow!=="none")
          throw Error(view+" must keep the first row free of a leading accent");
         for(const row of rows){
          const cells=[...row.cells].filter(c=>c.hasAttribute("data-staff-col")&&c.offsetWidth>0);
          const bottom=rect(cells[0]).bottom;
          if(cells.some(c=>Math.abs(rect(c).bottom-bottom)>1))
           throw Error(view+" cell borders must align: "+JSON.stringify(cells.map(c=>[c.dataset.staffCol,rect(c).bottom-bottom])));
         }
        }else throw Error("Unrecognized ledger "+view);
       }
       const rowHeights=rows.map(el=>Math.round(rect(el).height*10)/10);
       const kpis=[...root.querySelectorAll("[data-staff-kpis]>[data-summary-card]")].filter(el=>rect(el)?.height>0).slice(0,4).map(el=>({x:rect(el).x,y:rect(el).y,width:rect(el).width,height:rect(el).height}));
       const rowCount=view==="left"?root.querySelectorAll("tr[data-left-row]").length:root.querySelectorAll("tbody tr[data-client-id]").length;
       return {bodyOverflow:document.documentElement.scrollWidth-innerWidth,rootWidth:r?.width||0,
        quickVisible:!!q&&q.width>0&&q.height>0,filtersVisible:!!f&&f.width>0&&f.height>0,
        ordered:!!q&&!!f&&q.top<=f.top,actions:!!actions,results:!!result,table:!!table,
        rowCount,rowHeights,kpis,scrollable:!!scroll,scrollWidth:scroll?.scrollWidth||0,clientWidth:scroll?.clientWidth||0,
        isRealLeft:view!=="left"||!!root.querySelector("tr[data-left-row] [data-left-field=recovery]"),
        badPage:view==="left"&&!!root.querySelector("#customer-list-table"),
        theme:getComputedStyle(document.documentElement).colorScheme
       };
      },view);
      assert.ok(result.quickVisible&&result.filtersVisible&&result.ordered,view+" actual canonical quick/filter DOM "+width+" "+theme+" "+JSON.stringify(result));
      assert.ok(result.actions&&result.results&&result.table&&result.rowCount>0&&result.scrollable,view+" real populated list "+width+" "+theme+" "+JSON.stringify(result));
      assert.ok(result.bodyOverflow<=2,view+" horizontal scroll belongs inside list, not document "+width+" "+theme+" "+JSON.stringify(result));
      assert.ok(result.isRealLeft&&!result.badPage,view+" genuine Left route, not Client fallback");
      if(view==="left"){
       const totals=page.locator("[data-left-list-results] [role=status]");
       assert.ok(await totals.isVisible(),"Left page totals must render");
       const totalsText=await totals.innerText();
       assert.match(totalsText,/unique customers\): 3/,"The actual Left page displays the fixture customer count");
       assert.match(totalsText,/৳ 2,100/,"Left page displays monthly bill from its loader totals");
       assert.match(totalsText,/৳ 150/,"Left page displays due from its loader totals");
      }
      assert.deepEqual(errors,[],view+" runtime errors "+width+" "+theme);
      const shell=await visibleChrome(page,width,view);
      const shellKey=width+"-"+theme;
      assert.deepEqual(shell,nonListChrome.get(shellKey),view+" sidebar/top-header palette must match Configuration (not merely other list routes) "+shellKey);
      if(view==="billing"){
       shellBaseline.set(shellKey,shell);
       if(result.rowHeights.length)billingRowHeight.set(shellKey,result.rowHeights.slice().sort((a,b)=>a-b)[Math.floor(result.rowHeights.length/2)]);
      }else{
       assert.deepEqual(shell,shellBaseline.get(shellKey),view+" must preserve Billing sidebar and top-header colours at "+shellKey);
      }
      if(width>=1280&&result.rowHeights.length&&view!=="billing"){
       const median=result.rowHeights.slice().sort((a,b)=>a-b)[Math.floor(result.rowHeights.length/2)];
       const accepted=billingRowHeight.get(shellKey);
       const maximum=view==="left"?Math.max(90,accepted*2):Math.max(82,accepted*1.85);
       assert.ok(median<=maximum,view+" is not Billing-density compact at "+shellKey+": median "+median+"px vs Billing "+accepted+"px (limit "+maximum+"px)");
      }
      if(width<=412&&view!=="left"){
       // The CURRENT, APPROVED Billing view is the sole reference: it uses
       // four compact cards side by side in a horizontally scrolling ribbon.
       // Compare actual other-list geometry to rendered Billing; never
       // change Billing dimensions to accommodate a hardcoded fixture.
       assert.equal(result.kpis.length,4,view+" must show four permitted first-row KPI cards "+width+" "+theme);
       const first=result.kpis[0];
       assert.ok(result.kpis.every(card=>card.width>0&&card.height>0&&Math.abs(card.y-first.y)<=3),
        view+" must keep the first four KPI cards on one compact row "+width+" "+theme+" "+JSON.stringify(result.kpis));
       const gaps=result.kpis.slice(1).map((card,i)=>card.x-(result.kpis[i].x+result.kpis[i].width));
       assert.ok(gaps.every(gap=>gap>=-1&&gap<=12),
        view+" KPI cards must not overlap or have unapproved gaps "+width+" "+theme+" "+JSON.stringify(gaps));
       if(view==="billing")billingKpiGeometry.set(shellKey,result.kpis);
       else{
        const accepted=billingKpiGeometry.get(shellKey);
        assert.ok(accepted&&accepted.length===4,"Billing must be measured before comparing "+view+" "+shellKey);
        for(let i=0;i<4;i++){
         const card=result.kpis[i],reference=accepted[i];
         assert.ok(Math.abs(card.width-reference.width)<=10&&
          Math.abs((card.x-first.x)-(reference.x-accepted[0].x))<=12,
          view+" KPI "+(i+1)+" must match measured Billing card widths and gaps "+shellKey+
          ": got "+JSON.stringify(card)+", Billing "+JSON.stringify(reference));
        }
       }
      }
      // Test rendered ink against the composited actual cell surface, not a
      // hardcoded light palette. Canvas normalizes CSS Color 4 color-mix results.
      if(width>=801){
       const contrast=await page.evaluate(view=>{
        const table=document.querySelector(view==="left"?"table.left-card-table":view==="billing"?"#billing-list-table":view==="customers"?"#customer-list-table":"#monitoring-list-table");
        const canvas=document.createElement("canvas");canvas.width=canvas.height=1;const ctx=canvas.getContext("2d",{willReadFrequently:true});
        const rgba=value=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=value;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data];};
        const blend=(fg,bg)=>fg.slice(0,3).map((n,i)=>n*(fg[3]/255)+bg[i]*(1-fg[3]/255)).concat(255);
        const luminance=rgb=>rgb.slice(0,3).map(n=>{const v=n/255;return v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4;}).reduce((sum,n,i)=>sum+n*[0.2126,0.7152,0.0722][i],0);
        const background=el=>{const stack=[];for(let n=el;n;n=n.parentElement)stack.unshift(n);return stack.reduce((bg,n)=>blend(rgba(getComputedStyle(n).backgroundColor),bg),[255,255,255,255]);};
        const visible=el=>{const r=el.getBoundingClientRect(),s=getComputedStyle(el);return r.width>0&&r.height>0&&s.visibility==="visible"&&s.display!=="none";};
        let checked=0;const failures=[];
        const inspect=(el,style,label,min)=>{const bg=background(el),fg=blend(rgba(style.color),bg),a=luminance(fg),b=luminance(bg),ratio=(Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);checked++;if(ratio<min)failures.push({label,ratio:Number(ratio.toFixed(2)),color:style.color,background:bg});};
        for(const th of table?.querySelectorAll("thead th")||[]){
         if(!visible(th))continue;
         const style=getComputedStyle(th),label=th.textContent.trim();
         const dark=document.querySelector(".j-shell").dataset.theme==="dark";
         // Canonical logo-derived heading palette; retain the independent contrast checks below.
         const paper=dark?"color-mix(in srgb,#0098d2 11%,#151c35)":"color-mix(in srgb,#0098d2 5%,#ffffff)";
         const ink=dark?"#F8FAFC":"#0F172A";
         if(JSON.stringify(rgba(style.backgroundColor))!==JSON.stringify(rgba(paper))||JSON.stringify(rgba(style.color))!==JSON.stringify(rgba(ink))||style.backgroundImage!=="none")
          failures.push({label,paper:style.backgroundColor,ink:style.color,image:style.backgroundImage});
         if(label&&parseFloat(style.fontSize)>0)inspect(th,style,label,7);
         const pseudo=getComputedStyle(th,"::before");
         if(pseudo.display!=="none"&&!["none","normal",'""',"''"].includes(pseudo.content)&&parseFloat(pseudo.fontSize)>0)inspect(th,pseudo,pseudo.content,7);
         for(const sort of th.querySelectorAll(".staff-sort"))if(visible(sort))inspect(sort,getComputedStyle(sort),"sort "+label,7);
        }
        return {checked,failures};
       },view);
       if(width>=1000)assert.ok(contrast.checked>0,view+" visible desktop header labels "+width+" "+theme+" "+JSON.stringify(contrast));
       assert.deepEqual(contrast.failures,[],view+" readable header and sort contrast "+width+" "+theme+" "+JSON.stringify(contrast));
      }
      if(view==="monitoring"&&width<=412){
       const lines=await page.locator("#monitoring-list-table .connection-status-line:visible").evaluateAll(nodes=>nodes.map(el=>{
        const b=el.getBoundingClientRect(),label=el.querySelector("span:last-child"),range=document.createRange();range.selectNodeContents(label);
        const glyphs=[...range.getClientRects()].filter(r=>r.width>0);
        const cell=el.closest('td[data-roster-group="control"]').getBoundingClientRect();
        return {text:label.textContent,font:parseFloat(getComputedStyle(label).fontSize),fitsReadableScale:getComputedStyle(label).transform==='none'||Number(getComputedStyle(label).transform.match(/^matrix\(([^,]+)/)?.[1])>.45,oneLine:glyphs.length===1,fits:glyphs.every(r=>r.left>=b.left-1&&r.right<=b.right+1)&&el.scrollWidth<=el.clientWidth+1&&b.left>=cell.left-1&&b.right<=cell.right+1};
       }));
       assert.ok(lines.length>0,"Monitoring renders its existing independent connection observations");
       assert.ok(lines.every(l=>l.oneLine&&l.fits&&l.fitsReadableScale&&l.font===11),"Monitoring status must fit on one readable compact line "+width+" "+theme+" "+JSON.stringify(lines));
      }
      await page.screenshot({path:path.join(evidence,view+"-"+width+"-"+theme+".png"),fullPage:false});
      // Enforce the existing release-build Monitoring 360px limit here too.
      // This prevents a passing Oracle matrix from masking a known release failure.
      if(view==="monitoring"&&width===360){
       const geometry=await page.locator("#monitoring-list-table tbody>tr[data-client-id]").first().evaluate(row=>{
        const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,bottom:r.bottom}};
        const css=getComputedStyle(row),portrait=row.querySelector(".roster-avatar"),control=row.querySelector("td[data-roster-group=control]");
        return {height:rect(row).height,tracks:css.gridTemplateRows,gap:css.rowGap,padding:css.padding,portrait:portrait?rect(portrait):null,control:control?rect(control):null,cells:[...row.querySelectorAll(":scope>td[data-roster-group]")].map(e=>({group:e.dataset.rosterGroup,...rect(e),padding:getComputedStyle(e).padding})).filter(e=>e.width>0&&e.height>0)};
       });
       console.log("Monitoring 360 compact geometry "+theme+" "+JSON.stringify(geometry));
       assert.ok(geometry.portrait?.width===60&&geometry.portrait?.height===60,"Monitoring portrait must match Client List at "+theme+": "+JSON.stringify(geometry));
       assert.ok(geometry.height<=175,"Collapsed Monitoring must reserve the larger portrait without oversized card rows at "+theme+": "+JSON.stringify(geometry));
       if(geometry.portrait?.height&&geometry.control?.height)assert.ok(geometry.portrait.bottom<=geometry.control.y+1,"Portrait and preserved connection control must not overlap "+theme+" "+JSON.stringify(geometry));
      }
      completed++;
     }finally{await page.close()}
    }
  assert.equal(completed,64);
  // All five ordinary Billing Status views render through the SAME route root;
  // Left is already covered at all 16 viewport/theme combinations above.
  // These fixtures check visual propagation; actual data scope is tested in
  // the real Client and Billing loader suites, not inferred from a mock.
  let statusCases=0;
  for(const status of ["pending","active","free","personal","inactive"])
   for(const view of ["billing","customers"])
    for(const width of [360,1440])
     for(const theme of ["light","dark"]){
      const page=await browser.newPage({viewport:{width,height:880},colorScheme:theme});
      const errors=[];
      page.on("pageerror",e=>errors.push(e.message));
      await page.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      try{
       await page.goto(origin+"/?page="+view+"&theme="+theme+"&scenario=connection-status&status_fixture=1&billing_status="+status,{waitUntil:"domcontentloaded"});
       const workspace=view==="billing"?"billing":"clients";
       const root=page.locator('[data-billing-reference-workspace="'+workspace+'"][data-billing-reference-master="billing"][data-billing-reference-status="'+status+'"]');
       await root.waitFor();
       // Open the actual controls before inspecting the status field: Billing
       // conditionally mounts its advanced form; Client uses a native details
       // panel behind the Filter drawer. Never force these controls visible.
       const quick=root.locator(".billing-reference-quickbar").first();
       if(!(await quick.isVisible())){
        const toggle=root.locator(".ref-mobile-filter,.ref-client-filter").first();
        await toggle.click();
        assert.equal(await toggle.getAttribute("aria-expanded"),"true");
       }
       await quick.waitFor({state:"visible",timeout:5000});
       const statusSelect=root.locator('select[name="billing_status"]');
       if(view==="billing"){
        const advanced=root.locator('.bl-advanced-toggle[aria-controls="billing-advanced-filters"]');
        if(!await advanced.isVisible()){
         // Quick payment tabs stay visible even when mobile filters are closed.
         const toggle=root.locator(".ref-mobile-filter");
         assert.equal(await toggle.getAttribute("aria-expanded"),"false");
         await toggle.click();
         assert.equal(await toggle.getAttribute("aria-expanded"),"true");
        }
        assert.equal(await advanced.getAttribute("aria-expanded"),"false","Billing advanced filters initially collapsed");
        await advanced.click();
        assert.equal(await advanced.getAttribute("aria-expanded"),"true","Open Billing advanced filters through the real button");
       }else{
        const drawer=root.locator(".ref-client-filter");
        if(await drawer.getAttribute("aria-expanded")==="false")await drawer.click();
        assert.equal(await drawer.getAttribute("aria-expanded"),"true","Open Client filter drawer through the real button");
        const advanced=root.locator("#client-list-filters>.list-filters");
        assert.equal(await advanced.getAttribute("open"),null,"Client advanced filters initially collapsed");
        await advanced.locator(":scope>summary").click();
        assert.notEqual(await advanced.getAttribute("open"),null,"Open Client advanced filters through its real summary");
       }
       await statusSelect.waitFor({state:"visible",timeout:5000});
       assert.equal(await statusSelect.count(),1,"Exactly one real Billing Status selector");
       const blocked=view==="billing"&&status!=="active";
       assert.equal(await statusSelect.inputValue(),blocked?"":status,"Only eligible statuses are selectable");
       if(view==="billing"){
        const values=await statusSelect.locator("option").evaluateAll(options=>options.map(o=>o.value).sort());
        assert.deepEqual(values,["","active","due","expired"]);
       }else{
        for(const key of ["pending","free","inactive"]){
         const tab=root.locator('[data-client-status-tab="'+key+'"]');
         assert.equal(new URL(await tab.getAttribute("href"),origin).searchParams.get("billing_status"),key);
         assert.equal(await tab.getAttribute("aria-current"),key===status?"page":null);
        }
        assert.equal(new URL(await quick.locator("a").first().getAttribute("href"),origin).searchParams.has("billing_status"),false);
       }
       assert.ok(!(await statusSelect.locator("option").evaluateAll(options=>options.map(o=>o.value.toLowerCase()))).includes("left"),"Left is excluded from ordinary status filters");
       // The connection-status scenario intentionally seeds six customers:
       // the sixth (ID 6) maps to Pending alongside ID 1. Assert exact IDs
       // rather than a blanket row count or a non-empty result.
       const expectedIds=blocked?[]:{pending:["1","6"],active:["2"],free:["3"],personal:["4"],inactive:["5"]}[status];
       const renderedIds=await root.locator("tbody>tr[data-client-id]").evaluateAll(rows=>rows.map(row=>row.dataset.clientId).sort());
       assert.deepEqual(renderedIds,expectedIds,"Render exactly the corresponding scoped synthetic status rows");
       if(view==="billing"){
        await root.locator(".bl-advanced-toggle").click();
        assert.equal(await root.locator("#billing-advanced-filters").count(),0,"Billing advanced form closes");
       }else{
        const advanced=root.locator("#client-list-filters>.list-filters");
        await advanced.locator(":scope>summary").click();
        assert.equal(await advanced.getAttribute("open"),null,"Client advanced form closes");
       }
       await quick.waitFor({state:"visible",timeout:5000});
       const proof=await root.evaluate(el=>{
        const pill=el.querySelector(".billing-reference-pills>a"),token="--billing-reference-pill-radius";
        if(!pill)throw Error("Missing shared quick filter");
        const value=el.style.getPropertyValue(token),priority=el.style.getPropertyPriority(token),before=getComputedStyle(pill).borderTopLeftRadius;
        try{el.style.setProperty(token,"23px");return {before,radius:getComputedStyle(pill).borderTopLeftRadius,overflow:document.documentElement.scrollWidth-innerWidth};}
        finally{if(value)el.style.setProperty(token,value,priority);else el.style.removeProperty(token);}
       });
       assert.equal(proof.before,width<=800?"8px":"20px",status+" "+view+" preserves Billing's responsive quick-pill radius");
       assert.equal(proof.radius,"23px",status+" "+view+" inherits the Billing master design");
       assert.ok(proof.overflow<=2,status+" "+view+" must not overflow the page");
       assert.deepEqual(errors,[],status+" "+view+" browser errors");
       statusCases++;
      }finally{await page.close()}
     }
  assert.equal(statusCases,40);
  console.log("PASS Client detail tabs and Billing exclusions across 5 statuses: "+statusCases+" actual route render cases; Left checked in the core matrix");
  // The owner's reported tall Client list used saved/published custom-v4
  // columns; testing only the default Billing reference hides that regression.
  let savedLayoutCases=0;
  for(const width of [1280,1440,1536])for(const theme of ["light","dark"]){
   const page=await browser.newPage({viewport:{width,height:880},colorScheme:theme});
   try{
    await page.goto(origin+"/?page=customers&layout=custom-v4&theme="+theme+"&scenario=connection-status",{waitUntil:"domcontentloaded"});
    const table=page.locator("#customer-list-table[data-flat-ledger=false]");
    await table.first().waitFor();
    const first=table.locator("tbody tr[data-client-id]").first();
    const height=await first.evaluate(el=>el.getBoundingClientRect().height);
    const billing=billingRowHeight.get(width+"-"+theme);
    assert.ok(height<=Math.max(94,billing*2.1),"Saved custom Client roster is still abnormally tall at "+width+" "+theme+": "+height+"px vs Billing "+billing+"px");
    assert.ok(await first.locator(".roster-details-item").count(),"Saved layout must retain its own Details action");
    const rowMenu=first.locator(".list-row-actions>summary").first();
    await rowMenu.click();
    const actionContrast=await rowMenu.evaluate(el=>{
      const style=getComputedStyle(el),canvas=document.createElement("canvas");canvas.width=canvas.height=1;
      const ctx=canvas.getContext("2d",{willReadFrequently:true});
      const lum=color=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data].slice(0,3).map(n=>{const v=n/255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((sum,n,i)=>sum+n*[.2126,.7152,.0722][i],0)};
      const a=lum(style.color),b=lum(style.backgroundColor);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
    });
    assert.ok(actionContrast>=4.5,"Open row menu readable in "+theme+": "+actionContrast);
    await first.locator(".roster-details-item").first().click();
    assert.equal(await first.getAttribute("data-ref-expanded"),"true","Saved Client layout must expand authorized detail");
    await page.screenshot({path:path.join(evidence,"customers-custom-"+width+"-"+theme+".png"),fullPage:false});
    savedLayoutCases++;
   }finally{await page.close()}
  }
  assert.equal(savedLayoutCases,6);
  console.log("PASS actual four-route visual geometry: "+completed+" core screenshots + "+savedLayoutCases+" expanded saved-layout screens; Configuration chrome baseline at all 16 viewports");
 }finally{
  await browser?.close();
  if(server?.listening)await new Promise(resolve=>server.close(resolve));
  fs.rmSync(dir,{recursive:true,force:true});
 }
})().catch(error=>{console.error(error);process.exitCode=1});
