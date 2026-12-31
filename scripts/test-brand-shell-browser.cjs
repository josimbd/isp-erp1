// Real staff shell and list components at mobile and desktop widths, no production requests.
const {chromium}=require("playwright"),{buildPreview}=require("./client-roster-preview.cjs");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),http=require("node:http"),assert=require("node:assert/strict");
// Check the surfaces that actually paint the sidebar. A matching parent alone
// can hide different fills on the logo strip, scrollable menu or footer.
// Expected colours are calculated from the approved base palette and weights, not read from the shell CSS.
function expectedChrome(theme){
 return theme==="dark"?{paper:"rgb(18, 24, 39)",ink:"rgb(248, 250, 252)"}:
  {paper:"rgb(239, 244, 250)",ink:"rgb(15, 23, 42)"};
}
async function checkShellShade(page,theme,label){
 const {paper,ink}=expectedChrome(theme);
 const surfaces=await page.locator(".j-shell[data-jupiter-brand]").evaluate(shell=>{
  const header=shell.querySelector(".j-topbar").getBoundingClientRect(),sidebar=shell.querySelector(".j-sidebar").getBoundingClientRect();
  const parts=[".j-topbar",".j-sidebar",".j-topbar>.j-brand",".j-sidebar>.j-nav",".j-sidebar>.j-mobile-logout"];
  return {theme:shell.dataset.theme,bar:header.height,top:sidebar.top,rail:sidebar.width,
   phone:matchMedia("(max-width:767px),(max-device-width:760px)").matches,viewport:innerWidth,
   search:shell.querySelector(".j-menu-search").getBoundingClientRect().height,
   colors:parts.map(selector=>{
    const style=getComputedStyle(shell.querySelector(selector));
    return {selector,color:style.backgroundColor,image:style.backgroundImage,ink:style.color};
   })};
 });
 assert.equal(surfaces.theme,theme,label+" selected theme");
 assert.equal(surfaces.bar,surfaces.phone?46:64,label+" exact header height");
 assert.equal(surfaces.rail,surfaces.phone?155:Math.min(210,Math.max(185,surfaces.viewport-1255)),label+" exact sidebar width");
 assert.equal(surfaces.top,surfaces.bar,label+" no seam");
 assert.equal(surfaces.search,28,label+" sidebar search");
 for(const {selector,color,image,ink:actualInk} of surfaces.colors){
  const glass=selector===".j-topbar"||selector===".j-sidebar";
  assert.equal(image,"none",label+" "+selector+" background");
  assert.equal(color,glass?paper:"rgba(0, 0, 0, 0)",label+" "+selector+" surface");
  assert.equal(actualInk,ink,label+" "+selector+" ink");
 }
}

// Check real text bounds, not only the CSS grid definition. A restored source
// column used to create an implicit second row while the other slots looked OK.
async function checkDesktopLedger(table, expected, label){
 const result=await table.evaluate(async el=>{
  await document.fonts.ready;
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  const visible=row=>Array.from(row.cells).filter(cell=>cell.getBoundingClientRect().width>0)
   .sort((a,b)=>a.getBoundingClientRect().left-b.getBoundingClientRect().left);
  const heads=visible(el.tHead.rows[0]),problems=[];
  const slot=cell=>Number(cell.style.getPropertyValue("--staff-slot"));
  for(const [i,head] of heads.entries()){
   if(slot(head)!==i+1)problems.push(["header slot",head.dataset.staffCol,slot(head),i+1]);
   const sort=head.querySelector(".staff-sort")?.getBoundingClientRect();
   if(!sort||!head.dataset.ledgerKey)continue;
   for(const node of head.childNodes){
    if(node.nodeType!==Node.TEXT_NODE||!node.textContent.trim())continue;
    const range=document.createRange();range.selectNodeContents(node);
    for(const rect of range.getClientRects()){
     if(rect.right>sort.left+0.5)problems.push(["text overlaps sort",head.dataset.staffCol,rect.right,sort.left]);
    }
   }
  }
  const rows=Array.from(el.querySelectorAll("tbody tr[data-client-id][data-ref-expanded=false]"));
  for(const row of rows){
   const cells=visible(row);
   if(cells.length!==heads.length)problems.push(["cell count",row.dataset.clientId,cells.length,heads.length]);
   for(const [i,cell] of cells.entries()){
    const box=cell.getBoundingClientRect(),head=heads[i]?.getBoundingClientRect();
    if(!head||cell.dataset.staffCol!==heads[i].dataset.staffCol||slot(cell)!==i+1||
       Math.abs(box.left-head.left)>1||Math.abs(box.right-head.right)>1||
       Math.abs(box.top-row.getBoundingClientRect().top)>1)
     problems.push(["row slot",row.dataset.clientId,cell.dataset.staffCol,i+1,slot(cell)]);
   }
  }
  const wrap=el.closest(".client-roster-wrap");
  return {keys:heads.map(c=>c.dataset.staffCol),rows:rows.length,problems:problems.slice(0,8),
   overflow:document.documentElement.scrollWidth-innerWidth,width:el.getBoundingClientRect().width,
   viewport:wrap.clientWidth,scrollWidth:wrap.scrollWidth,mode:getComputedStyle(wrap).overflowX};
 });
 assert.deepEqual(result.keys,expected,label+" visible headers");
 assert.ok(result.rows>=5,label+" populated fixture");
 assert.deepEqual(result.problems,[],label+" aligned cells and readable headings");
 const fits=result.width<=result.viewport+1;
 const scrollable=result.scrollWidth>=result.width-1&&["auto","scroll"].includes(result.mode);
 assert.ok(result.overflow<=1&&(fits||scrollable),label+" columns fit or scroll within the table "+JSON.stringify(result));
}

async function checkPersonLines(cell, order, label){
 const lines=await cell.locator(".ledger-person-lines").evaluate(async container=>{
  await document.fonts.ready;
  return Array.from(container.querySelectorAll(".ledger-name-text,.ledger-extra-line[data-ledger-extra]"),line=>{
   const rect=line.getBoundingClientRect(),text=document.createRange();
   text.selectNodeContents(line);
   return {key:line.dataset.ledgerExtra||"name",x:text.getClientRects()[0]?.left,top:rect.top,bottom:rect.bottom};
  });
 });
 assert.deepEqual(lines.map(line=>line.key),["name",...order],label+" follows selection order");
 for(let i=1;i<lines.length;i++){
  const gap=lines[i].top-lines[i-1].bottom;
  assert.ok(Math.abs(lines[i].x-lines[0].x)<=1,label+" aligns extra text with the name "+JSON.stringify(lines));
  assert.ok(gap>=2&&gap<=3,label+" has a 2–3px gap between lines "+JSON.stringify(lines));
 }
}

async function checkLedgerSources(page,table,start,expected,view){
 // Use the standard IPv4, IPv6 and stale samples here. The separate connection
 // scenario deliberately changes the third client to offline for timer checks.
 await page.goto(start);
 const cell=id=>table.locator('tr[data-client-id="'+id+'"] td[data-ledger-key=username]');
 const link=id=>cell(id).locator("[data-ledger-live-ip] a[data-menu-key=client-remote-ip]");
 const columns=page.locator(".list-columns"),summary=columns.locator("summary");
 const server=columns.getByLabel("Server",{exact:true}),presence=columns.getByLabel("M.Status / Last Seen",{exact:true});
 for(const [id,user,ip,href] of [[1,"rafiq1081","100.64.1.11","http://100.64.1.11/"],[3,"fatema3001","2001:db8::13","http://[2001:db8::13]/"]]){
  await link(id).waitFor();
  assert.deepEqual((await cell(id).innerText()).trim().split(/\s+/),[user,ip],view+" ID and one live address");
  assert.equal(await link(id).getAttribute("href"),href);
 }
 for(const [id,user] of [[2,"mamun2082"],[5,"mizan5007"]]){
  assert.equal((await cell(id).innerText()).trim(),user,view+" no offline or stale address");
  assert.equal(await link(id).count(),0);
 }
 await page.goto(start+"&ledger_denied=1");await cell(1).waitFor();
 assert.equal(await table.locator("td[data-ledger-key=username] [data-ledger-live-ip]").count(),0,view+" denied IP never mounted");
 assert.equal((await cell(1).innerText()).trim(),"rafiq1081");
 await page.goto(start);await link(1).waitFor();
 await summary.click();await presence.uncheck();await link(1).waitFor({state:"hidden"});
 assert.equal((await cell(1).innerText()).trim(),"rafiq1081",view+" hidden presence suppresses IP only");
 await presence.check();await link(1).waitFor();await server.uncheck();await link(1).waitFor({state:"hidden"});
 assert.equal((await cell(1).innerText()).trim(),"rafiq1081",view+" hidden Server suppresses IP only");
 await columns.getByLabel("Mobile Number",{exact:true}).uncheck();
 await columns.getByLabel("Payment Date",{exact:true}).uncheck();
 await page.reload();await cell(1).waitFor();await link(1).waitFor({state:"hidden"});
 await checkDesktopLedger(table,expected.filter(k=>!["ledger-phone","ledger-server","ledger-paymentDate"].includes(k)),view+" hidden after reload");
 await summary.click();assert.equal(await server.isChecked(),false);
 await columns.getByRole("button",{name:"Show all columns",exact:true}).click();
 assert.equal(await columns.locator('input[type=checkbox]:not(:checked)').count(),0);
 await summary.click();await link(1).waitFor();
 await checkDesktopLedger(table,expected,view+" show all");
 await page.reload();await link(1).waitFor();
 await checkDesktopLedger(table,expected,view+" show all after reload");
 await summary.click();await columns.getByRole("button",{name:"Reset",exact:true}).click();await summary.click();
}

// The compact Dashboard can put Client status above the viewport midpoint.
// Centering an already-visible target can leave scrollY===0. Exercise a real
// positive scroll instead, keeping that same client-status link below the fixed
// header, and prove the actual hit targets plus a safe GET navigation.
async function checkDashboardStickyHeader(page,origin){
 const topbar=page.locator(".j-main>.j-topbar");
 const pending=page.locator('.jbd-client-status[data-dash-card="status"] a[data-status="pending"]');
 const expected={routers:"/modules/mikrotik",newClient:"/customers/new",receive:"/billing/collections",support:"/support"};
 for(const width of [320,360,390,412])for(const theme of ["light","dark"])for(const language of ["en","bn"]){
  const label=[width,theme,language].join(" ");
  await page.setViewportSize({width,height:860});
  await page.goto(origin+"/?page=dashboard&theme="+theme+"&language="+language);
  await topbar.locator('[data-header-shortcut="routers"]').waitFor();
  await pending.waitFor();
  assert.equal(await page.locator('.j-staff-dock a[href="/network/online-clients"]').count(),1,"Monitoring remains available from mobile navigation "+label);
  if(width===360&&theme==="light"&&language==="en"){
   // Preserve the original both-drawer dismissal check before scroll.
   for(const trigger of [topbar.locator(".j-menu-toggle"),page.locator(".j-staff-dock button")]){
    await trigger.click();await page.locator(".j-sidebar.j-sidebar-open").waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".j-sidebar.j-sidebar-open").waitFor({state:"detached"});
   }
  }
  const geometry=await pending.evaluate(link=>{
   const bar=document.querySelector(".j-main>.j-topbar");
   const target=link.getBoundingClientRect(),header=bar.getBoundingClientRect();
   window.scrollTo({top:Math.max(1,scrollY+target.top-header.bottom-16),behavior:"instant"});
   const r=link.getBoundingClientRect(),b=bar.getBoundingClientRect();
   const actions=[...bar.querySelectorAll("[data-header-shortcut]")].map(a=>{
    const box=a.getBoundingClientRect(),hit=document.elementFromPoint(box.left+box.width/2,box.top+box.height/2);
    return {id:a.dataset.headerShortcut,href:a.getAttribute("href"),hit:a.contains(hit),inside:box.left>=b.left-1&&box.right<=b.right+1&&box.top>=b.top-1&&box.bottom<=b.bottom+1};
   });
   return {scrollY,headerTop:b.top,headerHeight:b.height,targetTop:r.top,targetBottom:r.bottom,viewport:innerHeight,actions};
  });
  assert.ok(geometry.scrollY>0&&Math.abs(geometry.headerTop)<1&&geometry.headerHeight===46&&
   geometry.targetTop>=geometry.headerHeight&&geometry.targetBottom<=geometry.viewport&&geometry.actions.length===4&&
   geometry.actions.every(a=>a.hit&&a.inside&&expected[a.id]===a.href),
   "Phone header actions remain tappable when scrolled to Client status "+label+" "+JSON.stringify(geometry));
  assert.deepEqual(Object.fromEntries(geometry.actions.map(a=>[a.id,a.href])),expected,"All four authorized header destinations "+label);
  // Only a safe read-only fixture route. Click is a real browser hit test; no
  // actual bill collection, hardware mutation, or external service request.
  await Promise.all([page.waitForURL(url=>url.pathname==="/support"),topbar.locator('[data-header-shortcut="support"]').click()]);
  assert.equal(new URL(page.url()).origin,origin);
  console.log("PASS native sticky header "+label+" scrollY="+geometry.scrollY+" targetTop="+geometry.targetTop+" four hits, Support GET navigation");
 }
 console.log("PASS all 16 mobile sticky header cases (320/360/390/412 EN/BN light/dark)");
}

async function checkDashboardNoFullAutoSync(browser,origin){
 const page=await browser.newPage({viewport:{width:390,height:860}});
 try{
  await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  await page.clock.install();
  await page.goto(origin+"/?page=dashboard&theme=light&language=en&header_shortcuts=fresh");
  await page.locator(".jbd-dashboard").waitFor();
  const count=()=>page.evaluate(()=>window.__revalidations);
  const telemetry=()=>page.evaluate(()=>window.__fixtureRequests.filter(r=>r.method==="GET"&&new URL(r.url,location.origin).pathname==="/api/network-ingest/status"&&new URL(r.url,location.origin).searchParams.get("view")==="dashboard").length);
  await page.clock.runFor(100);
  const initial=await count(),initialTelemetry=await telemetry();
  assert.equal(initial,0);
  assert.equal(await page.locator("[data-auto-sync-panel],.staff-auto-sync-fallback").count(),0);
  await page.evaluate(()=>window.__fixtureCustomerUpdates.publishCustomerUpdate(1,"payment"));
  await page.clock.runFor(100);
  await page.clock.fastForward(61_000);
  await page.clock.runFor(100);
  assert.equal(await count(),initial,"Neither customer invalidation nor 60s timer fully revalidates Dashboard");
  assert.ok(await telemetry()>initialTelemetry,"Narrow read-only telemetry stays active");
  const refresh=page.getByRole("button",{name:"Refresh Live",exact:true});
  await refresh.click();await page.clock.runFor(100);
  assert.equal(await count(),initial+1,"Intentional manual Refresh Live still revalidates exactly once");
  console.log("PASS Dashboard 61s + customer event: 0 full revalidations; narrow telemetry and 1 manual refresh");
 }finally{await page.close();}
}
async function checkDashboardTelemetryLifecycle(browser,origin){
 const page=await browser.newPage({viewport:{width:390,height:860}});
 try{
  const errors=[];page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  await page.clock.install();
  await page.addInitScript(()=>{
   let visible=false;
   Object.defineProperty(document,"visibilityState",{configurable:true,get:()=>visible?"visible":"hidden"});
   Object.defineProperty(document,"hidden",{configurable:true,get:()=>!visible});
   window.__fixtureVisible=value=>{visible=value;document.dispatchEvent(new Event("visibilitychange"));};
  });
  const go=async(query="")=>{await page.goto(origin+"/?page=dashboard&theme=light&language=en&header_shortcuts=fresh"+query);await page.locator(".jbd-dashboard").waitFor();await page.clock.runFor(100);};
  const reads=()=>page.evaluate(()=>window.__fixtureRequests.filter(r=>r.method==="GET"&&new URL(r.url,location.origin).pathname==="/api/network-ingest/status"&&new URL(r.url,location.origin).searchParams.get("view")==="dashboard").length);
  const aborts=()=>page.evaluate(()=>window.__fixtureTelemetryAborts||0);
  const visibility=async(value)=>{await page.evaluate(value=>window.__fixtureVisible(value),value);await page.clock.runFor(100);};
  const mode=async(value)=>page.evaluate(value=>window.__fixtureTelemetryMode=value,value);
  const advance=async(ms)=>{await page.clock.fastForward(ms);await page.clock.runFor(100);};
  const observed=page.locator('[data-header-shortcut="routers"][data-observed]');
  await go();await advance(61_000);assert.equal(await reads(),0,"Hidden dashboard initial read suppressed");
  await visibility(true);await observed.waitFor();assert.equal(await reads(),1);
  await visibility(true);assert.equal(await reads(),1,"Repeated visible event does not duplicate");
  await mode("slow");await advance(30_000);assert.equal(await reads(),2);
  await visibility(false);assert.equal(await aborts(),1,"Hiding cancels in-flight request");assert.equal(await observed.count(),0);
  await advance(61_000);assert.equal(await reads(),2,"Hidden timer does not read");
  await mode("slow");await visibility(true);assert.equal(await reads(),3,"Resume immediately");
  await advance(10_001);assert.equal(await aborts(),2,"Timeout cancels hung request");assert.equal(await observed.count(),0);
  await mode("ok");await advance(30_000);await observed.waitFor();assert.equal(await reads(),4,"Visible polling recovers without overlap");
  await mode("503");await advance(30_000);assert.equal(await observed.count(),0,"Transient failure clears observations");
  await mode("ok");await advance(30_000);await observed.waitFor();
  await mode("403");await advance(30_000);const denied=await reads();assert.equal(await observed.count(),0,"Permission denial clears observations");
  await mode("ok");await advance(91_000);await visibility(false);await visibility(true);assert.equal(await reads(),denied,"Denied scope stays paused until new loader authorization");
  await page.evaluate(()=>window.__fixtureSetTelemetryAllowed(false));await page.clock.runFor(100);await advance(61_000);assert.equal(await reads(),denied,"A revoked loader never polls");
  await page.evaluate(()=>window.__fixtureSetTelemetryAllowed(true));await page.clock.runFor(100);await observed.waitFor();assert.equal(await reads(),denied+1,"New authorized loader starts fresh observation");
  await page.evaluate(()=>window.__fixtureRootTelemetryPermission(["dashboard.view"]));await page.clock.runFor(100);
  const rootDenied=await reads();assert.equal(await observed.count(),0,"Root authority mismatch clears stale dashboard observation");
  await advance(61_000);assert.equal(await reads(),rootDenied,"Root and child scope must agree");
  await page.evaluate(()=>window.__fixtureRootTelemetryPermission(["*"]));await page.clock.runFor(100);await observed.waitFor();
  await mode("401");await advance(30_000);const unauth=await reads();assert.equal(await observed.count(),0);await advance(61_000);assert.equal(await reads(),unauth,"Authentication denial stops polling");
  await mode("slow");await page.evaluate(()=>window.__fixtureSetTelemetryAllowed(true));await page.clock.runFor(100);
  assert.equal(await reads(),unauth+1);
  const aborted=await aborts();
  await page.evaluate(()=>window.__fixtureUnmount());await page.clock.runFor(100);assert.equal(await aborts(),aborted+1,"Unmount cancels in-flight request");await advance(61_000);assert.equal(await reads(),unauth+1);
  await go("&telemetry_denied=1");await visibility(true);await advance(61_000);assert.equal(await reads(),0,"Server-denied loader never polls even with wide UI role");
  await go("&dashboard_role=billing");await visibility(true);await advance(61_000);assert.equal(await reads(),0,"Unrelated billing role never polls");
  assert.deepEqual(errors,[]);
  console.log("PASS Dashboard telemetry lifecycle: hidden/visible, dedupe, abort, timeout, error/revoke clearance, new scope, unmount and denied roles");
 }finally{await page.close();}
}
const dashboardNoFullSyncOnly=process.argv.includes("--dashboard-no-full-sync-only");
// Semantic colors must survive a non-color saved tenant revision. Check the
// actual rendered Dashboard, not a CSS-only mock or position-based palette.
async function checkDashboardPalette(browser,origin){
 const page=await browser.newPage();const errors=[],external=[];
 const evidence=process.env.DASHBOARD_PALETTE_EVIDENCE_DIR;
 if(evidence)fs.mkdirSync(evidence,{recursive:true});
 page.on("pageerror",error=>errors.push(error.message));
 await page.route("**/*",route=>{if(new URL(route.request().url()).origin===origin)return route.continue();external.push(route.request().url());return route.abort();});
 const base=origin+"/?page=dashboard&header_shortcuts=fresh&snapshot_case=ready&finance_primary=ready&reporting_case=ready";
 const captures=[];
 // The shell and dashboard mount light before restoring persisted dark mode.
 // Semantic tokens change immediately but the card border animates for 160ms.
 // Wait for the requested rendered theme and finite transitions, then assert
 // the exact final colors (never retry or relax a failed color assertion).
 const settlePalette=async theme=>{
  const dashboard=page.locator('.j-shell[data-theme="'+theme+'"] .jbd-dashboard[data-theme="'+theme+'"]');
  await dashboard.waitFor({timeout:5000});
  await dashboard.evaluate(async dash=>{
   await document.fonts.ready;
   const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
   await frame();await frame();
   const deadline=performance.now()+2000;
   while(performance.now()<deadline){
    const transitions=dash.getAnimations({subtree:true}).filter(a=>a instanceof CSSTransition&&(a.pending||!["finished","idle"].includes(a.playState)));
    if(!transitions.length)return;
    await frame();
   }
   throw new Error("Dashboard CSS transitions did not settle");
  });
 };
 const readPalette=async theme=>{
  await settlePalette(theme);
  return page.locator(".jbd-dashboard").evaluate(async dash=>{
  await document.fonts.ready;
  const canvas=document.createElement("canvas");canvas.width=canvas.height=1;
  const ctx=canvas.getContext("2d",{willReadFrequently:true});
  const rgb=value=>{ctx.clearRect(0,0,1,1);ctx.fillStyle="#000";ctx.fillStyle=value;ctx.fillRect(0,0,1,1);return Array.from(ctx.getImageData(0,0,1,1).data).slice(0,3);};
  const colors=value=>(value.match(/(?:rgba?|color)\([^)]*\)/g)||[]).map(rgb);
  const lum=rgb=>rgb.map(n=>n/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4).reduce((s,n,i)=>s+n*[.2126,.7152,.0722][i],0);
  const contrast=(a,b)=>(Math.max(lum(a),lum(b))+.05)/(Math.min(lum(a),lum(b))+.05);
  const style=getComputedStyle(dash),shell=dash.closest(".j-shell"),paper=rgb(style.getPropertyValue("--jos-paper"));
  const semantic=["brand","secondary","positive","negative","attention","neutral","unknown","left","free","discount","sales","product","waiver","fresh"].map(tone=>[tone,rgb(style.getPropertyValue("--dash-tone-"+tone))]);
  const panel=id=>{const el=dash.querySelector('[data-dash-card="'+id+'"]');const ring=el.querySelector(".jbd-snapshot-ring");return {ring:ring?colors(getComputedStyle(ring).backgroundImage):[],center:ring?.querySelector("strong")?.textContent,
   legend:[...el.querySelectorAll(".jbd-snapshot-legend li")].map(li=>{const dot=rgb(getComputedStyle(li.querySelector("i")).backgroundColor),bg=getComputedStyle(li).backgroundColor,background=bg==="rgba(0, 0, 0, 0)"?paper:rgb(bg);return {tone:li.dataset.snapshotTone,dot,contrast:contrast(dot,background),amount:li.querySelector("b").textContent,progress:li.querySelector("progress")?rgb(getComputedStyle(li.querySelector("progress")).accentColor):null}})};};
  const cards=[...dash.querySelectorAll(".jbd-finance")].filter(e=>e.getBoundingClientRect().width>0).map(e=>{const cs=getComputedStyle(e),stops=colors(cs.backgroundImage),backgrounds=stops.length?stops:[rgb(cs.backgroundColor)];return {id:e.dataset.dashCard,tone:e.dataset.metricTone,unavailable:e.dataset.metricUnavailable==="true",override:e.dataset.cardColor,border:rgb(cs.borderInlineStartColor),image:cs.backgroundImage,amount:e.querySelector(".jbd-fin-value")?.textContent,ink:[...e.querySelectorAll(".jbd-fin-label,.jbd-fin-value,.jbd-fin-note")].map(n=>Math.min(...backgrounds.map(bg=>contrast(rgb(getComputedStyle(n).color),bg))))}});
  const live=[...dash.querySelectorAll(".jbd-live-status-card")].map(e=>{const cs=getComputedStyle(e),v=e.querySelector(".jbd-live-status-value");return {status:e.dataset.liveStatus,available:e.dataset.liveAvailable,edge:rgb(cs.borderInlineStartColor),value:v.textContent,ink:rgb(getComputedStyle(v).color),contrast:contrast(rgb(getComputedStyle(v).color),rgb(cs.backgroundColor))}});
  const columns=[...dash.querySelectorAll(".month-column>i")].slice(0,2).map(el=>getComputedStyle(el).backgroundImage);
  return {cyan:rgb(style.getPropertyValue("--jos-cyan")),plum:rgb(style.getPropertyValue("--jos-plum")),shellPrimary:getComputedStyle(shell).getPropertyValue("--erp-primary").trim(),semantic:Object.fromEntries(semantic),customer:panel("active-performance"),billing:panel("billing-snapshot"),cards,live,columns,overflow:document.documentElement.scrollWidth-innerWidth,
   packageColors:[...dash.querySelectorAll(".jbd-package-distribution .jbd-table i")].map(e=>rgb(getComputedStyle(e).backgroundColor)),receiptColors:[...dash.querySelectorAll(".jbd-recorded-receipts .jbd-snapshot-legend i")].map(e=>rgb(getComputedStyle(e).backgroundColor))};
  });
 };

 // Native appearance:none makes CSS accentColor insufficient. Sample actual
 // rasterized fill pixels, in the middle of each known synthetic amount.
 const checkPaintedProgress=async(result,label)=>{
  const bars=page.locator('.jbd-billing-bars progress');
  const actual=[];
  for(let i=0;i<3;i++){
   const bar=bars.nth(i),ratio=await bar.evaluate(el=>el.value/el.max);
   const screenshot=await bar.screenshot();
   const pixel=await page.evaluate(async({data,ratio})=>{
    const img=new Image();img.src='data:image/png;base64,'+data;await img.decode();
    const canvas=document.createElement('canvas');canvas.width=img.width;canvas.height=img.height;
    const context=canvas.getContext('2d');context.drawImage(img,0,0);
    return Array.from(context.getImageData(Math.floor(img.width*ratio/2),Math.floor(img.height/2),1,1).data).slice(0,3);
   },{data:screenshot.toString('base64'),ratio});
   const expected=result.billing.legend[i].dot;
   assert.ok(pixel.every((value,index)=>Math.abs(value-expected[index])<=3),label+' actual painted billing bar '+i+' '+pixel+' != '+expected);actual.push(pixel);
  }
  return actual;
 };
 const assertPalette=(result,label,custom=false)=>{
  const {semantic,cards,live,customer,billing}=result;
  assert.deepEqual(result.cyan,custom?[174,108,24]:[0,152,210],label+" selected primary/accent channel");
  assert.deepEqual(result.plum,custom?[158,53,113]:[140,37,142],label+" selected secondary/plum channel");
  if(custom)assert.equal(result.shellPrimary.toLowerCase(),"#276749","Other staff surfaces retain the actual published primary");
  assert.deepEqual(customer.legend.map(v=>v.tone),["attention","positive","negative","neutral","left","free","unknown"],label+" lifecycle identities");
  assert.deepEqual(billing.legend.map(v=>v.tone),["positive","negative","discount"],label+" receipt identities");
  for(const snapshot of [customer,billing]){
   assert.equal(new Set(snapshot.legend.map(v=>String(v.dot))).size,snapshot.legend.length,label+" non-monochrome series");
   for(const series of snapshot.legend){assert.deepEqual(series.dot,semantic[series.tone],label+" semantic legend "+series.tone);assert.ok(snapshot.ring.some(color=>String(color)===String(series.dot)),label+" ring agrees with legend "+series.tone);assert.ok(series.contrast>=3,label+" marker contrast "+series.tone+" "+series.contrast);if(series.progress)assert.deepEqual(series.progress,series.dot,label+" bill progress color");}
  }
  const [pr,pg,pb]=semantic.positive,[nr,ng,nb]=semantic.negative,[ar,ag,ab]=semantic.attention,[lr,lg,lb]=semantic.left,[fr,fg,fb]=semantic.free;
  assert.ok(pg>pr+15&&pg>pb&&nr>ng+25&&nr>nb+10&&ar>ag&&ag>ab&&lr>lg+15&&lb>lg+15&&fg>fr+25&&fb>fr+40,label+" green/red/orange/purple/blue roles");
  for(const tone of ["neutral","unknown"])assert.ok(Math.max(...semantic[tone])-Math.min(...semantic[tone])<=85,label+" neutral "+tone);
  const card=id=>cards.find(c=>c.id===id);
  for(const [id,tone] of [["finance:Collected Bill","positive"],["finance:Total Due","negative"],["finance:Monthly Bill","secondary"],["finance:Discount","discount"],["extra:Total Client","brand"],["extra:Running Clients","positive"],["finance:Service Sales Invoice","sales"],["finance:Product Sales Invoice","product"],["extra:Waiver Clients","waiver"],["extra:New Client","fresh"]]){
   const c=card(id);assert.ok(c,label+" card missing "+id);assert.equal(c.tone,tone,label+" metric tone "+id);assert.ok(c.border.every((v,i)=>Math.abs(v-semantic[tone][i])<=1),label+" metric accent "+id+" "+c.border+" != "+semantic[tone]);assert.ok(c.ink.every(v=>v>=4.5),label+" readable KPI "+id+" "+c.ink);
  }
  assert.equal(new Set(["finance:Collected Bill","finance:Total Due","finance:Discount","finance:Service Sales Invoice","finance:Product Sales Invoice","extra:Total Client","extra:Waiver Clients","extra:New Client"].map(id=>String(card(id).border))).size,8,label+" distinct data cards");
  assert.ok(card("extra:Total Client").image.includes("linear-gradient"),label+" brand hero gradient");
  assert.deepEqual(live.map(v=>v.status),["online","offline","disabled","missing"]);for(const [status,tone] of [["online","positive"],["offline","negative"],["disabled","unknown"],["missing","unknown"]]){const v=live.find(item=>item.status===status);assert.deepEqual(v.edge,semantic[tone],label+" live status "+status);assert.ok(v.contrast>=4.5,label+" live value contrast "+status+" "+v.contrast);}
  assert.equal(live[2].available,"false");assert.equal(live[3].available,"false");assert.deepEqual(live[2].ink,live[3].ink,label+" unavailable values remain neutral");
  assert.equal(new Set(result.packageColors.map(String)).size,result.packageColors.length,label+" package color distinctions");
  assert.equal(new Set(result.receiptColors.map(String)).size,result.receiptColors.length,label+" receipt method color distinctions");
  assert.ok(result.columns.length===2&&result.columns.every(v=>v.includes("linear-gradient"))&&result.columns[0]!==result.columns[1],label+" existing monthly two-series gradients");
  assert.ok(result.overflow<=1,label+" Dashboard fits viewport");
 };
 try{
  for(const width of [360,390,1440])for(const theme of ["light","dark"])for(const language of ["en","bn"]){
   const label=`${width}-${theme}-${language}`;await page.setViewportSize({width,height:900});
   await page.goto(base+`&theme=${theme}&language=${language}&published=surface`);await page.locator(".jbd-snapshot-ring").first().waitFor();
   const result=await readPalette(theme);assertPalette(result,label);result.paintedProgress=await checkPaintedProgress(result,label);captures.push({label,result});
   if(evidence){for(const [part,selector] of [["status",".jbd-snapshot-grid"],["cards",".jbd-client-primary"],["live",".jbd-live-status-strip"]])await page.locator(selector).screenshot({path:path.join(evidence,label+"-"+part+".png")});}
   console.log("PASS Dashboard logo/semantic palette, contrast and fit",label);
   if(width===360&&theme==="light"&&language==="en"){
    await page.locator(".erp-theme-tools button").click();
    const toggled=await readPalette("dark");
    const collected=toggled.cards.find(c=>c.id==="finance:Collected Bill");
    assert.notDeepEqual(toggled.semantic.positive,result.semantic.positive,"Actual theme toggle changes the positive tone");
    assert.deepEqual(collected.border,toggled.semantic.positive,"Actual theme toggle finishes the exact positive tone");
   }
  }
  await page.goto(base+"&theme=light&language=en&published=palette");await page.locator(".jbd-snapshot-ring").first().waitFor();const custom=await readPalette("light");assertPalette(custom,"explicit published tenant palette",true);custom.paintedProgress=await checkPaintedProgress(custom,"explicit published tenant palette");captures.push({label:"custom",result:custom});
  await page.evaluate(()=>localStorage.setItem("jupiter-dashboard-layout:1",JSON.stringify({"finance:Collected Bill":{color:"rose"},"finance:Discount":{visible:false}})));
  await page.reload();await page.locator('[data-dash-card="finance:Collected Bill"][data-card-color="rose"]').waitFor();
  await settlePalette("light");
  assert.equal(await page.locator('[data-dash-card="finance:Discount"]').count(),0,"Saved OFF metric omitted entirely");
  // Chromium may serialize the same opaque CSS color as rgb() or oklab().
  // Verify its actual sRGB channels and the painted edge, not that spelling.
  const savedCard=page.locator('[data-dash-card="finance:Collected Bill"]');
  const savedColor=await savedCard.evaluate(e=>{
   const style=getComputedStyle(e),serialized=style.borderInlineStartColor;
   const context=document.createElement("canvas").getContext("2d",{willReadFrequently:true});
   context.clearRect(0,0,1,1);context.fillStyle=serialized;context.fillRect(0,0,1,1);
   return {serialized,rgba:Array.from(context.getImageData(0,0,1,1).data),edgeWidth:parseFloat(style.borderInlineStartWidth),direction:style.direction};
  });
  assert.deepEqual(savedColor.rgba,[205,80,122,255],"Saved per-card color overrides default tone "+savedColor.serialized);
  assert.ok(savedColor.edgeWidth>=1,"Saved per-card edge must be visible");
  assert.notDeepEqual(savedColor.rgba.slice(0,3),custom.semantic.positive,"Saved rose does not fall back to collection green");
  const savedScreenshot=await savedCard.screenshot();
  const paintedSaved=await page.evaluate(async({data,edgeWidth,direction})=>{
   const img=new Image();img.src="data:image/png;base64,"+data;await img.decode();
   const canvas=document.createElement("canvas");canvas.width=img.width;canvas.height=img.height;
   const context=canvas.getContext("2d");context.drawImage(img,0,0);
   // Element screenshots round fractional layout bounds to pixels; allow
   // only the border width plus two pixels for that rounding at the edge.
   const width=Math.ceil(edgeWidth)+2,x=direction==="rtl"?img.width-width:0;
   const pixels=Array.from(context.getImageData(x,Math.floor(img.height/2),width,1).data);
   return Array.from({length:width},(_,i)=>pixels.slice(i*4,i*4+4));
  },{data:savedScreenshot.toString("base64"),edgeWidth:savedColor.edgeWidth,direction:savedColor.direction});
  assert.ok(paintedSaved.some(pixel=>pixel.every((value,index)=>Math.abs(value-savedColor.rgba[index])<=3)),"Saved rose actually paints the card edge: "+paintedSaved);
  console.log("PASS saved per-card rose computed and painted channels",savedColor.serialized,savedColor.rgba,paintedSaved);
  await page.evaluate(()=>localStorage.removeItem("jupiter-dashboard-layout:1"));
  await page.goto(base+"&theme=dark&language=bn&published=surface&live_presence=unknown");await page.locator(".jbd-live-status-strip").waitFor();
  const unknown=await readPalette("dark");assert.deepEqual(unknown.live[0].edge,unknown.semantic.unknown);assert.deepEqual(unknown.live[1].edge,unknown.semantic.unknown);assert.equal(unknown.live[0].available,"false");
  await page.goto(base.replace("snapshot_case=ready","snapshot_case=unreconciled")+"&theme=light&language=en&published=surface");await page.locator('[data-dash-card="billing-snapshot"] .jbd-snapshot-legend').waitFor();const unreconciled=await readPalette("light");assert.equal(unreconciled.billing.ring.length,0);assert.deepEqual(unreconciled.billing.legend.map(v=>v.dot),[unreconciled.semantic.positive,unreconciled.semantic.negative,unreconciled.semantic.discount]);
  assert.deepEqual(errors,[]);assert.ok(external.every(url=>new URL(url).origin==="https://fonts.googleapis.com"),"Only the pre-existing Google Fonts request was attempted; all external traffic aborted");if(evidence)fs.writeFileSync(path.join(evidence,"palette-metrics.json"),JSON.stringify({captures,external,errors},null,2));
  console.log("PASS actual custom tenant and saved per-card color, OFF, unknown/unavailable and unreconciled chart semantics");
 }finally{await page.close();}
}


async function checkDashboardOverviewDedupe(browser,origin){
 const page=await browser.newPage(),errors=[];
 page.on("pageerror",e=>errors.push(e.message));
 await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
 const central=page.locator(".central-overview"),tiles=central.locator(".ref-client-grid>.ref-metric"),live=page.locator(".jbd-live-status-strip");
 const base=origin+"/?page=dashboard&header_shortcuts=fresh&snapshot_case=ready&finance_primary=ready";
 try{
  for(const [width,language,theme] of [[360,"bn","dark"],[1440,"en","light"]]){
   await page.setViewportSize({width,height:900});await page.goto(base+`&language=${language}&theme=${theme}`);
   await central.waitFor();assert.equal(await live.locator("[data-live-status=online]").count(),1);assert.equal(await live.locator("[data-live-status=offline]").count(),1);
   assert.equal(await tiles.count(),0,"Client totals and presence appear once, above");
   assert.equal(await central.locator(".ref-revenue").count(),0);
   for(const marker of ["dashboard.collected","dashboard.due"])assert.equal(await central.locator('[data-erp-style="'+marker+'"]').count(),0,"Repeats a finance card "+marker);
   for(const marker of ["dashboard.billed","dashboard.advance"])assert.equal(await central.locator('[data-erp-style="'+marker+'"]').count(),1,"Retain independent finance "+marker);
   assert.equal(await central.locator("[aria-live=polite]").count(),1,"Keep important warning sources");
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   assert.equal(await central.locator(".ref-client-grid").count(),0,"No blank tile row");
  }
  await page.evaluate(()=>localStorage.setItem("jupiter-dashboard-layout:1",JSON.stringify({"extra:Offline Clients":{visible:false}})));await page.reload();
  await tiles.first().waitFor();assert.equal(await live.locator("[data-live-status=offline]").count(),0);assert.equal(await tiles.count(),1,"Authorized standalone offline fallback remains");
  await page.evaluate(()=>localStorage.setItem("jupiter-dashboard-layout:1",JSON.stringify({"extra:Online Clients":{visible:false},"extra:Offline Clients":{visible:false}})));await page.reload();await tiles.nth(1).waitFor();assert.equal(await live.locator("[data-live-status=online],[data-live-status=offline]").count(),0);assert.equal(await tiles.count(),2,"Independent overview remains available when top cards hidden");
  await page.evaluate(()=>localStorage.removeItem("jupiter-dashboard-layout:1"));await page.goto(base+"&theme=light&language=en&live_presence=unknown");await central.waitFor();
  assert.equal(await live.locator("[data-live-status=online][data-live-available=false]").count(),1);assert.equal(await tiles.count(),0,"The live strip alone reports unverified presence");
  const card=id=>page.locator('.jbd-dashboard [data-dash-card="'+id+'"]');
  const save=prefs=>page.evaluate(value=>localStorage.setItem("jupiter-dashboard-layout:1",JSON.stringify(value)),prefs);
  const empty=["finance:Income","finance:Expense","finance:Credited Amount","finance:POP Fund","finance:POP Bill","finance:Receivable Amount","finance:Bandwidth Provider Bill",
   "finance:Bandwidth Provider Due","finance:Bandwidth POP Bill","finance:Paid Salary","finance:SMS Balance","finance:Purchase Payable Due","finance:Purchase Paid Amount","finance:Cash On Hand","extra:Unpaid Extension","task-pending","task-processing"];
  await page.goto(base+"&theme=light&language=en&period_case=ready&reporting_case=ready");await central.waitFor();
  for(const id of [...empty,"extra:Online Clients","extra:Offline Clients","extra:Inactive Clients","extra:Left Clients","extra:Blocked Clients"])assert.equal(await card(id).count(),0,"Empty or repeated card stays hidden "+id);
  assert.equal(await page.locator('[data-dash-card=active-performance] .jbd-snapshot-legend a').count(),3,"Status panel keeps the links of its hidden cards");
  assert.equal(await page.locator(".jbd-period-result").count(),0,"Today's receipts are not repeated in the period bar");
  assert.equal(await page.locator(".metric-collection .jbd-receipt-count").count(),1);
  await page.goto(base+"&theme=light&language=en&period_case=ready&reporting_case=ready&from="+new Date(Date.now()+6*3600000-86400000).toISOString().slice(0,10)+"&to="+new Date(Date.now()+6*3600000).toISOString().slice(0,10));await central.waitFor();await page.locator(".jbd-period-result").waitFor();
  assert.equal(await page.locator(".jbd-receipt-count").count(),0,"Another period is never labelled as today's collection");
  await save(Object.fromEntries([...empty,"extra:Left Clients"].map(id=>[id,{visible:true}])));await page.reload();await card("finance:Income").waitFor();
  for(const id of [...empty,"extra:Left Clients"])assert.equal(await card(id).count(),1,"Manage Cards turns the card on "+id);
  await page.evaluate(()=>localStorage.removeItem("jupiter-dashboard-layout:1"));await page.goto(base+"&theme=light&language=en");await central.waitFor();
  await page.locator(".jbd-settings-gear").click();
  const income=page.locator("#dashboard-card-settings .jbd-card-choice").filter({has:page.locator("label",{hasText:/^Income$/})}).locator("input");
  assert.equal(await income.isChecked(),false,"Manage Cards shows an empty card as off");await income.check();await card("finance:Income").waitFor();
  await income.uncheck();await card("finance:Income").waitFor({state:"detached"});await page.evaluate(()=>localStorage.removeItem("jupiter-dashboard-layout:1"));
  await page.goto(base+"&dashboard_role=billing");await page.locator(".jbd-dashboard").waitFor();assert.equal(await central.count(),0,"Denied role never mounts Central Overview");
  assert.deepEqual(errors,[]);console.log("PASS actual Dashboard overview duplicate display, responsive fill, custom OFF fallback, unknown and denied role");
 }finally{await page.close();}
}
const overviewDupeOnly=process.argv.includes("--dashboard-overview-dupe-only");
const paletteOnly=process.argv.includes("--dashboard-palette-only");
const mobileSyncOnly=process.argv.includes("--mobile-sync-strip-only");
const stickyHeaderOnly=process.argv.includes("--sticky-header-only");
const editorGearOnly=process.argv.includes("--dashboard-editor-gear-only");
const brandRun=(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"jupiter-brand-"));
 const server=http.createServer((req,res)=>{const file=new URL(req.url,"http://fixture.invalid").pathname==="/app.js"?"app.js":"index.html";res.setHeader("content-type",file==="app.js"?"application/javascript":"text/html");res.end(fs.readFileSync(path.join(dir,file)))});
 let browser;
 try{
  await buildPreview(dir,{brandPages:true});await new Promise(ok=>server.listen(0,"127.0.0.1",ok));
  const origin="http://127.0.0.1:"+server.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||process.env.BROWSER_BIN||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
  const page=await browser.newPage();page.on("pageerror",err=>console.error("Preview error",page.url(),err.message));await page.route("**/*",req=>new URL(req.request().url()).origin===origin?req.continue():req.abort());
  if(overviewDupeOnly){await checkDashboardOverviewDedupe(browser,origin);return;}
  if(paletteOnly){await checkDashboardPalette(browser,origin);return;}
  if(!mobileSyncOnly&&!stickyHeaderOnly&&!editorGearOnly&&!dashboardNoFullSyncOnly){await checkDashboardPalette(browser,origin);await checkDashboardOverviewDedupe(browser,origin);}
  if(stickyHeaderOnly){await checkDashboardStickyHeader(page,origin);return;}
  if(dashboardNoFullSyncOnly){await checkDashboardNoFullAutoSync(browser,origin);await checkDashboardTelemetryLifecycle(browser,origin);return;}
  if(!mobileSyncOnly&&!editorGearOnly){await checkDashboardNoFullAutoSync(browser,origin);await checkDashboardTelemetryLifecycle(browser,origin);await require("./branch-settings-browser-cases.cjs")(browser);}
  // Gear remains a personal authorized preference control even when the
  // ordinary Dashboard receives no Studio editor catalog from its root.
  if(!mobileSyncOnly){
    for(const [width,theme] of [[360,"dark"],[1440,"light"]]){
      await page.setViewportSize({width,height:900});
      for(const [query,allowed,staff] of [["studio_available=1",true,false],["studio_available=1&dashboard_role=billing",true,true],["studio_available=1&dashboard_preferences=denied",false,true],["toolbar_guard=off",false,false]]){
        await page.goto(origin+"/?page=dashboard&theme="+theme+"&"+query);
        await page.locator(".jbd-dashboard").waitFor();
        const gear=page.locator(".jbd-settings-gear");
        assert.equal(await gear.count(),allowed?1:0,query+" gear authorization");
        assert.equal(await page.locator(".studio-native-nav,[data-studio-workspace='native']").count(),0);
        if(allowed){
          await gear.scrollIntoViewIfNeeded();await gear.click();
          const dialog=page.locator("#dashboard-card-settings");
          assert.equal(await dialog.evaluate(node=>node.matches(":popover-open")),true);
          assert.equal(await dialog.getByRole("button",{name:"Dashboard cards",exact:true}).count(),1);
          if(staff)assert.equal(await dialog.getByRole("button",{name:/Top menu|Team layout/}).count(),0);
          await dialog.getByRole("button",{name:"Close dashboard card settings",exact:true}).click();
        }else assert.equal(await page.locator("#dashboard-card-settings").count(),0);
      }
    }
    console.log("PASS installed Studio zero-catalog Dashboard keeps authorized personal gear; scoped role and denied/legacy guard verified 360/1440.");
  }
  if(editorGearOnly)return;
  if(!mobileSyncOnly){
  const topbar=page.locator(".j-main>.j-topbar");
  const shortcuts=topbar.locator(".j-header-shortcuts a");
  const pending=page.locator('.jbd-client-status[data-dash-card="status"] a[data-status="pending"]');
  const shortcutKeys=()=>shortcuts.evaluateAll(links=>links.map(a=>a.dataset.headerShortcut));
  for(const width of [360,1440]){
   await page.setViewportSize({width,height:860});
   await page.goto(origin+"/?page=customers&theme=light");
   await shortcuts.first().waitFor();
   assert.equal(await page.locator(".j-main>.j-header-shortcuts").count(),0,"No detached toolbar below the header");
   if(width===360)assert.ok(await topbar.evaluate(el=>el.getBoundingClientRect().height)===46,"Phone client header remains a single 46px row");
   assert.deepEqual(await shortcutKeys(),["support"]);
   assert.equal(await shortcuts.getAttribute("href"),"/support");
   assert.equal(await shortcuts.locator("b").innerText(),"3");
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)<=1,"Header fits "+width);
   await page.goto(origin+"/?page=customers&theme=light&header_shortcuts=off");
   await page.locator(".j-shell[data-jupiter-brand]").waitFor();
   assert.equal(await page.locator(".j-header-shortcuts").count(),0,"OFF routes have no header pills in DOM");
   for(const [scenario,count] of [["unknown","—"],["zero","0"],["off",null],["denied",null],["saved","4"]]){
    await page.goto(origin+"/?page=dashboard&theme=light&header_shortcuts="+scenario);
    await shortcuts.first().waitFor();
    assert.equal(await pending.count(),count===null?0:1,scenario+" pending visibility");
    if(count!==null)assert.equal(await pending.locator("b").innerText(),count,scenario+" pending total");
    if(scenario==="saved")assert.deepEqual(await shortcutKeys(),["support","receive"],"Keep saved order and exclude monitoring");
   }
   await page.goto(origin+"/?page=dashboard&theme=light&dashboard_role=billing");
   await topbar.locator('[data-header-shortcut="receive"]').waitFor();
   assert.equal(await page.locator(".jbd-compact-title h1").innerText(),"Billing Dashboard");
   assert.deepEqual(await shortcutKeys(),["receive"],"Role-denied pills are absent");
   assert.equal(await pending.count(),0);
   // Each collection permission is independently necessary. A viewer
   // must not gain an actionable receipt just because the dashboard loads.
   for(const denied of ["payments.create","payments.view","billing.view"]){
    await page.goto(origin+"/?page=dashboard&theme=light&dashboard_role=billing&collection_denied="+encodeURIComponent(denied));
    await page.locator(".jbd-compact-title h1").waitFor();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    assert.equal(await topbar.locator('[data-header-shortcut="receive"]').count(),0,"No receive action without "+denied+" at "+width+"px");
    assert.deepEqual(await shortcutKeys(),[],"No other staff action granted when "+denied+" is absent");
   }
  }
  for(const [theme,language] of [["light","en"],["light","bn"],["dark","en"],["dark","bn"]]){
   await page.goto(origin+"/?page=dashboard&theme="+theme+"&language="+language+"&header_shortcuts=fresh");
   await topbar.locator('[data-header-shortcut="routers"][data-observed][title*="Gbps"]').waitFor();
   await page.locator('.j-shell[data-theme="'+theme+'"]').waitFor();
   if(language==="en")assert.equal(await page.locator(".jbd-compact-title h1").innerText(),"Admin Dashboard");
   assert.equal(await page.locator(".jbd-dashboard .jbd-command-bar").count(),0,"Old dashboard banner removed");
   assert.deepEqual(await shortcutKeys(),["routers","newClient","receive","support"]);
   assert.deepEqual(await shortcuts.evaluateAll(links=>links.map(a=>a.getAttribute("href"))),["/modules/mikrotik","/customers/new","/billing/collections","/support"]);
   assert.equal(await page.locator(".j-main>.j-header-shortcuts").count(),0);
   assert.equal(await pending.getAttribute("href"),"/customers/inactive-pending?billing_status=pending");
   assert.equal(await pending.locator("b").innerText(),language==="bn"?"৪":"4");
   for(const width of [320,360,390,412,768,980,1101,1280,1440,1536]){
    await page.setViewportSize({width,height:860});
    // The approved default layout promotes finite finance metrics to the
    // 12-card primary grid. This synthetic fresh fixture has exactly three:
    // due, service and product sales. Cards without recorded data and the
    // presence repeated in the live strip stay out; the other 24 keep their
    // identities, values and destinations across the three grids.
    const expectedGroups=[
      ["finance:Total Due","finance:Service Sales Invoice","finance:Product Sales Invoice",
       "extra:Inactive Clients","extra:Deactivated Clients","extra:Left Clients","extra:Billing Clients","extra:Paid Clients",
       "extra:Total Client","extra:Running Clients","extra:New Client","extra:Waiver Clients"],
      ["extra:Renewed Clients","extra:Partially Paid","extra:Unpaid Clients","extra:Blocked Clients",
       "extra:Bill Date Expire","extra:Total POP","extra:Total POP Clients","extra:Enabled POP Clients","extra:Disabled POP Clients"],
      ["finance:Monthly Bill","finance:Collected Bill","finance:Discount"]
    ];
    const expectedValues=[
      ["৳1000","৳180","৳300","1","0","0","6","4","6","5","2","0"],
      ["Unavailable","1","1","0","Unavailable","1","5","3","2"],
      ["Unavailable","Unavailable","Unavailable"]
    ];
    const groups=await page.locator(".jbd-summary-grid:not(.jbd-problem-grid)").evaluateAll(grids=>grids.map(grid=>{
      const bounds=grid.getBoundingClientRect();
      const cards=Array.from(grid.children).map(card=>{
        const box=card.getBoundingClientRect();
        return {id:card.dataset.dashCard,path:card.querySelector("svg path")?.getAttribute("d"),
          href:card.getAttribute("href"),value:card.querySelector(".jbd-fin-value")?.textContent,
          x:box.x,y:box.y,right:box.right,bottom:box.bottom,width:box.width,height:box.height,
          visible:card.scrollWidth<=card.clientWidth+1,
          hero:card.dataset.brandHero==="true",ink:getComputedStyle(card.querySelector(".jbd-fin-value")).color,
          foreground:getComputedStyle(card).color};
      });
      return {cards,left:bounds.left,right:bounds.right,top:bounds.top,bottom:bounds.bottom,
        primary:grid.classList.contains("jbd-client-primary"),secondary:grid.classList.contains("jbd-client-secondary"),
        finance:grid.classList.contains("jbd-finance-grid")};
    }));
    const context=theme+" "+language+" "+width;
    assert.deepEqual(groups.map(g=>[g.primary,g.secondary,g.finance]),[[true,false,false],[false,true,false],[false,false,true]],"Approved grid placement "+context);
    assert.deepEqual(groups.map(g=>g.cards.map(c=>c.id)),expectedGroups,"Every authorized metric remains in its exact approved group/order "+context);
    const normalize=value=>String(value??"").replace(/[০-৯]/g,d=>String("০১২৩৪৫৬৭৮৯".indexOf(d))).replace(/পাওয়া যাচ্ছে না/g,"Unavailable").replace(/[\s,]/g,"");
    assert.deepEqual(groups.map(g=>g.cards.map(c=>normalize(c.value))),expectedValues,"Recorded fixture values stay attached to their original metrics "+context);
    for(const group of groups){
      // Owner-approved reference: the 12 leading cards sit three per row beside the snapshots.
      const columns=width<=900?2:group.primary&&width>=1280?3:4;
      const {cards}=group,first=cards[0];
      assert.equal(new Set(cards.map(card=>card.y)).size,Math.ceil(cards.length/columns),"Responsive row count "+context);
      for(const [index,card] of cards.entries()){
        assert.ok(card.width>0&&card.height>0&&Math.abs(card.width-first.width)<=1,card.id+" equal local grid width "+context);
        assert.ok(card.x>=group.left-1&&card.right<=group.right+1&&card.y>=group.top-1&&card.bottom<=group.bottom+1,card.id+" contained in its grid "+context);
        if(index%columns)assert.ok(card.x>=cards[index-1].right-1&&Math.abs(card.y-cards[index-1].y)<=1,card.id+" adjacent nonoverlapping column "+context);
        else if(index)assert.ok(card.y>=cards[index-columns].bottom-1&&Math.abs(card.x-first.x)<=1,card.id+" next responsive row "+context);
      }
    }
    const audit=groups.flatMap(g=>g.cards);
    assert.equal(audit.length,24);
    assert.equal(new Set(audit.map(c=>c.id)).size,24);
    assert.equal(new Set(audit.map(c=>c.path)).size,24);
    for(const card of audit){
      assert.ok(card.path&&card.href?.startsWith("/"),card.id+" has a link and icon");
      assert.ok(card.visible,card.id+" fits at "+width+" "+language);
      if(card.hero){
        assert.equal(card.ink,card.foreground,card.id+" consistent text");
        const rgb=card.ink.match(/\d+/g).slice(0,3).map(Number);
        const brightness=rgb[0]*0.2126+rgb[1]*0.7152+rgb[2]*0.0722;
        assert.ok(theme==="dark"?brightness>165:brightness<115,card.id+" contrast on "+theme+" tinted surface: "+card.ink);
      }
    }
    for(const id of ["due","month","clients","sms"])assert.equal(await page.locator('[data-dash-card="'+id+'"]').count(),0,"Duplicate "+id);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"Dashboard has no horizontal overflow "+context);
    if(process.env.ERP_BROWSER_EVIDENCE_DIR&&language==="en"&&[390,1440].includes(width)){
      for(const [name,selector] of [["jbd-client-summary",".jbd-client-primary"],["jbd-client-secondary",".jbd-client-secondary"],["jbd-finance-grid",".jbd-finance-grid"]]){
        await page.locator(selector+".jbd-summary-grid").screenshot({
          path:path.join(process.env.ERP_BROWSER_EVIDENCE_DIR,name+"-"+theme+"-"+width+".png"),animations:"disabled"
        });
      }
      await page.evaluate(()=>window.scrollTo({top:0,behavior:"instant"}));
    }
    assert.equal(await page.locator(".jbd-ticket-counts>a").count(),2,"Tasks stay hidden until task totals exist");
    assert.equal(await page.locator('[data-dash-card="top-unpaid-clients"]').count(),1);
    const metrics=await topbar.evaluate(async bar=>{
     await document.fonts.ready;
     await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
     const nav=bar.querySelector(".j-header-shortcuts"),rect=bar.getBoundingClientRect(),strip=nav.getBoundingClientRect();
     const avatar=bar.querySelector(".j-account-button").getBoundingClientRect();
     const aligned=strip.top>=rect.top-1&&strip.bottom<=rect.bottom+1&&avatar.width>0&&avatar.right<=rect.right;
     const links=Array.from(nav.children,a=>a.getBoundingClientRect());
     const toggle=bar.querySelector(".j-menu-toggle svg"),search=bar.querySelector(".j-top-search-wrap");
     const ticker=bar.querySelector(":scope > .j-notification-ticker")?.getBoundingClientRect();
     const searchRight=search.getBoundingClientRect().right;
     // The approved order intentionally leaves free space after Search/ticker.
     // Verify the theme, all quick actions and EN/BN form a compact right group.
     const themeBox=bar.querySelector(":scope>.erp-theme-tools").getBoundingClientRect();
     const account=bar.querySelector(":scope>.j-top-actions").getBoundingClientRect();
     const language=bar.querySelector(".j-language-tabs").getBoundingClientRect();
     const gapBefore=themeBox.left-(ticker?.width?ticker.right:searchRight);
     const themeGap=strip.left-themeBox.right;
     const gapAfter=account.left-strip.right;
     const tickerGap=ticker?.width?ticker.left-searchRight:0;
     const sameRow=box=>box.width>0&&box.height>0&&box.top>=rect.top-1&&box.bottom<=rect.bottom+1;
     const compact=gapBefore>=-1&&[tickerGap,themeGap,gapAfter].every(gap=>gap>=-1&&gap<=8)&&
       [themeBox,account,language].every(sameRow)&&links.at(-1).right<=language.left+1&&language.right<=avatar.left+1;
     if((innerWidth>=1536)!==!!ticker?.width)throw new Error("Dashboard notification strip visibility");
     const more=document.querySelector(".j-staff-dock button svg");
     return {compact,gapBefore,themeGap,gapAfter,fits:aligned&&rect.height===(innerWidth<=767?46:64)&&document.documentElement.scrollWidth<=innerWidth+1&&nav.scrollWidth<=nav.clientWidth+1&&
       links.every((box,i)=>box.width>0&&box.height>0&&box.top>=strip.top-1&&box.bottom<=strip.bottom+1&&(!i||box.left>=links[i-1].right-1)),
       ink:getComputedStyle(bar).color,menu:getComputedStyle(toggle).stroke,title:getComputedStyle(bar.querySelector(".j-brand")).color,
       search:getComputedStyle(search.querySelector(".erp-search-button")).color,dots:getComputedStyle(more).fill};
    });
    assert.ok(metrics.fits,[width,theme,language,"dashboard actions fit in one header row"].join(" "));
    assert.ok(metrics.compact,[width,theme,language,"shortcut gaps",metrics.gapBefore,metrics.themeGap,metrics.gapAfter].join(" "));
    if(width<=412&&theme==="light"){
     const {ink}=expectedChrome(theme);
     assert.equal(metrics.dots,ink,"More icon follows the light ink");
     for(const key of ["ink","menu","title","search"])assert.equal(metrics[key],ink,key+" uses readable light header ink");
    }
   }
  }
  await checkDashboardStickyHeader(page,origin);
  await page.setViewportSize({width:360,height:860});
  await page.goto(origin+"/?page=dashboard&theme=light&published=custom");
  await shortcuts.first().waitFor();
  const customInk=await topbar.evaluate(bar=>{
   const dock=document.querySelector(".j-staff-dock");
   return [getComputedStyle(bar).backgroundColor,getComputedStyle(dock).backgroundColor,
    getComputedStyle(bar.querySelector(".j-menu-toggle svg")).stroke,getComputedStyle(dock.querySelector("button svg")).fill];
  });
  assert.deepEqual(customInk,["rgb(226, 238, 229)","rgb(226, 238, 229)","rgb(22, 57, 37)","rgb(22, 57, 37)"],"Use the published light navigation palette on both menu controls");
  await page.setViewportSize({width:412,height:860});
  await page.goto(origin+"/?page=billing&theme=light&published=custom");
  assert.ok(await topbar.locator(".ref-mobile-title").evaluate(title=>title.scrollWidth<=title.clientWidth+1),"Company name fits next to the ticket shortcut");
  console.log("PASS dashboard header, mobile controls, scoped Pending Clients and saved menu across themes and languages");
  for (const [width, mode, language] of [[360,"dark","bn"],[1440,"light","en"]]) {
   await page.setViewportSize({width,height:width===360?800:900});
   const masterUrl=origin+"/?page=master&menu=published&theme="+mode+"&language="+language;
   await page.goto(masterUrl+"&master-access=platform-owner");
   const directory=page.locator("#master-settings-menu");
   await directory.locator('a[href="/settings/nocode-studio?workspace=master"]').waitFor();
   assert.equal(await page.locator('.j-sidebar a[href="/settings/master"]').count(),1);
   assert.equal(await page.locator('.j-sidebar a[href="/settings/payments"]').count(),0);
   // The grouped sidebar offers the authorized gateway route under Billing settings.
   const checkPayments=async(allowed=true)=>{
    assert.equal(await page.locator('.j-sidebar a[href="/payments?tab=gateways"]').count(),allowed?1:0);
    assert.equal(await page.locator('.j-sidebar a[href="/payments"]').count(),0);
    assert.equal(await directory.locator('a[href="/payments"],a[href^="/settings/payments"]').count(),0);
   };
   await checkPayments();
   const fits=await directory.evaluate(menu=>document.documentElement.scrollWidth<=innerWidth+1 &&
     [...menu.querySelectorAll("a")].every(a=>a.getBoundingClientRect().right<=innerWidth+1));
   assert.ok(fits,"Master directory fits the staff viewport at "+width);
   if(process.env.JUPITER_MASTER_PREVIEW_DIR)await page.screenshot({path:path.join(process.env.JUPITER_MASTER_PREVIEW_DIR,"master-settings-"+width+".png")});
   // Search a tenant-visible billing setting by its localized name.
   const invoiceBrand=directory.locator('a[href="/settings/invoice-brand?workspace=master"]');
   await invoiceBrand.waitFor();
   const searchbox=directory.getByRole("searchbox");
   const grace=directory.locator('a[href="/settings/billing-grace?workspace=master"]');
   const graceLabel=await grace.evaluate(a=>Array.from(a.childNodes).filter(node=>node.nodeType===Node.TEXT_NODE).map(node=>node.textContent).join("").trim());
   assert.ok(graceLabel);
   await searchbox.evaluate((input,value)=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,value);
    input.dispatchEvent(new Event("input",{bubbles:true}));
   },graceLabel);
   await directory.locator(".erp-search-button").evaluate(button=>button.click());
   await invoiceBrand.waitFor({state:"detached"});
   assert.ok(await grace.isVisible());
   // Keep the same tenant-local Super Admin role and wildcard permissions:
   // neither is a substitute for verified platform ownership.
   await page.goto(masterUrl+"&master-access=tenant-admin");
   await directory.locator('a[href="/settings/billing-grace?workspace=master"]').waitFor();
   await checkPayments();
   await directory.locator('a[href="/settings/nocode-studio?tab=theme&workspace=master"]').waitFor();
   await directory.locator('a[href="/settings/nocode-studio?tab=text&workspace=master"]').waitFor();
   assert.equal(await directory.locator('a[href="/settings/nocode-studio?workspace=master"],a[href="/settings/nocode-studio?tab=menu&workspace=master"],a[href="/settings/software-subscription?workspace=master"]').count(),0);
   await page.goto(masterUrl+"&master-access=tenant-admin&gateways=denied");
   await directory.locator('a[href="/settings/billing-grace?workspace=master"]').waitFor();
   await checkPayments(false);
  }
  console.log("PASS Master Settings Brand Shell: verified platform owner sees No-Code Studio, tenant Super Admin sees only scoped Theme and UI dictionary.");
  await page.goto(origin+"/?page=configuration&category=package&menu=published");
  const packagePanel=page.locator('[data-erp-style="item:configuration-package"]');
  await packagePanel.locator("table tbody tr").first().waitFor();
  const sidebarToggle=page.locator('.j-topbar .j-menu-toggle[aria-controls="staff-sidebar"]');
  if(await sidebarToggle.isVisible() && await sidebarToggle.getAttribute("aria-expanded")==="false")await sidebarToggle.click();
  const selectedPackage=page.locator('.j-sidebar a[aria-current="page"][href="/configuration/package"]');
  await selectedPackage.scrollIntoViewIfNeeded();
  assert.ok(await selectedPackage.isVisible());
  assert.equal(await page.locator('[data-master-settings-workspace],.package-admin').count(),0);
  if(process.env.JUPITER_MASTER_PREVIEW_DIR)await page.screenshot({path:path.join(process.env.JUPITER_MASTER_PREVIEW_DIR,"master-settings-package-1440.png")});
  await page.route("**/api/customer-documents/*/photo",route=>route.request().url().endsWith("/2/photo")?route.fulfill({status:404,body:""}):route.fulfill({contentType:"image/svg+xml",body:'<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="12" fill="#247"/></svg>'}));
  await page.setViewportSize({width:1600,height:760});
  for(const view of ["billing","customers","monitoring"]){
   await page.setViewportSize({width:view==="billing"?1645:1600,height:view==="billing"?1193:760});
   const start=origin+"/?page="+view+"&scenario=connection-status&long_label=1";await page.goto(start);
   const table=page.locator("table[data-personal-grid=true]").first(),tools=page.locator(".staff-list-tools"),header=key=>table.locator("th[data-staff-col='"+key+"']");
   await header("ledger-name").waitFor();
   if(view==="billing"){const note=await page.locator(".bl-period-note").boundingBox(),pills=await page.getByRole("navigation",{name:"Billing quick filters"}).boundingBox(),form=await page.locator(".bl-main-filters").boundingBox();assert.ok(note.y+note.height<=pills.y+1&&pills.y+pills.height<=form.y+1,"Month, quick filters and search occupy separate rows at 1645px");
   const quick=page.getByRole("navigation",{name:"Billing quick filters"});for(const name of ["Paid","Due","Partial","All"]){const link=quick.getByRole("link",{name:new RegExp("^"+name,"i")});const count=Number((await link.locator("b").innerText()).replace(/,/g,""));await link.click();await page.waitForFunction(n=>document.querySelectorAll("#billing-list-table tbody tr[data-client-id]").length===n,count);assert.equal(await link.getAttribute("aria-current"),"page");}}
   for(const w of [1248,1664,1920]){await page.setViewportSize({width:w,height:895});await page.waitForFunction(()=>document.querySelector("table[data-personal-grid=true]")?.offsetWidth>1000);const position=await table.evaluate(el=>{const visible=[...el.querySelectorAll("thead th .staff-sort")].filter(b=>b.getBoundingClientRect().width);const rail=document.querySelector(".j-sidebar"),bar=document.querySelector(".j-topbar"),brand=bar.querySelector(".j-brand"),style=getComputedStyle(rail),top=getComputedStyle(bar),wrap=el.closest(".client-roster-wrap")||el.parentElement;const offsets=visible.map(b=>{const a=b.closest("th").getBoundingClientRect(),r=b.getBoundingClientRect();return [a.right-r.right,Math.abs((a.y+a.height/2)-(r.y+r.height/2)),b.textContent]});return {offsets,rail:style.borderInlineEndColor,bar:top.backgroundColor,border:top.borderBottomColor,logoLine:getComputedStyle(brand).borderRightColor,logoWidth:parseFloat(getComputedStyle(brand).borderRightWidth),join:Math.abs(brand.getBoundingClientRect().bottom-bar.getBoundingClientRect().bottom),sw:parseFloat(style.borderInlineEndWidth),tw:parseFloat(top.borderBottomWidth),overflow:document.documentElement.scrollWidth-innerWidth,wide:el.offsetWidth,viewport:wrap.clientWidth}});assert.ok(position.offsets.length>=10&&position.offsets.every(([right,mid,glyph])=>right>=4&&right<=8&&mid<2&&glyph==="↕"),view+" stable sort placement "+JSON.stringify(position));assert.ok(position.rail===position.logoLine&&position.logoLine===position.border&&position.bar!=="rgb(255, 255, 255)"&&position.sw===1&&position.tw===1&&position.logoWidth===1&&position.join<=1&&position.overflow<=1&&position.wide>=position.viewport,view+" connected rail and inner table scroll "+JSON.stringify(position));}
   await page.setViewportSize({width:view==="billing"?1645:1600,height:view==="billing"?1193:760});
   const expected=["select","ledger-code","ledger-username","ledger-name","ledger-phone","ledger-zone","ledger-clientType","ledger-connectionType","ledger-package","ledger-speed","ledger-expire","ledger-monthly","ledger-received","ledger-vat","ledger-due","ledger-advance","ledger-paymentDate","ledger-server","control","status","actions"];
   // Check the compact Monitoring profile before exercising the full ledger.
   const gridMenu=tools.locator(".staff-col-settings"),fields=page.locator(".list-columns");
   if(view==="billing"){
    const hidden=["ledger-clientType","ledger-connectionType","ledger-speed","ledger-received","ledger-vat","ledger-advance","ledger-paymentDate"];
    await checkDesktopLedger(table,expected.filter(k=>!hidden.includes(k)),view+" default profile");
   }
   for(const panel of [gridMenu,fields]){
    await panel.locator("summary").click();
    const showAll=panel.getByRole("button",{name:"Show all columns",exact:true});
    if(await showAll.count()&&await showAll.isEnabled())await showAll.click();
    await panel.locator("summary").click();
   }
   await header("ledger-speed").waitFor();
   const actual=await table.locator("thead th[data-staff-col]").evaluateAll(cells=>cells.filter(c=>c.getBoundingClientRect().width).sort((a,b)=>a.getBoundingClientRect().x-b.getBoundingClientRect().x).map(c=>c.dataset.staffCol));assert.deepEqual(actual,expected,view+" desktop ledger order");assert.equal(await tools.getByLabel("Show entries").inputValue(),"100",view+" page size");
   const colors=await table.locator("tbody tr[data-client-id]>td:first-child").evaluateAll(cells=>cells.map(c=>getComputedStyle(c).backgroundColor));
   assert.ok(colors.length>=3&&colors[0]!==colors[1],view+" alternating row colors");
   assert.ok(colors.every((color,index)=>color===colors[index%2]),view+" consistent striping without a first-row accent");
   await checkLedgerSources(page,table,origin+"/?page="+view,expected,view);
   await page.goto(start);await header("ledger-name").waitFor();
   const editor=page.locator(".staff-card-editor");await editor.locator("summary").click();const available=editor.getByRole("combobox",{name:"Available cards"}),added=await available.inputValue();assert.ok(added);await editor.getByRole("button",{name:"Add card",exact:true}).click();
   const tile=page.locator('[data-summary-card="'+added+'"]'),choiceCard=editor.locator('[data-card-choice="'+added+'"]');await tile.waitFor();await choiceCard.getByRole("combobox").selectOption("large");await choiceCard.locator('input[type=color]').fill("#346ea2");await page.reload();await tile.waitFor();assert.equal(await tile.getAttribute("data-card-size"),"large");assert.equal(await tile.getAttribute("data-card-color"),"#346ea2");await editor.locator("summary").click();await choiceCard.getByRole("button",{name:/Remove card/}).click();assert.equal(await tile.count(),0);await editor.getByRole("button",{name:"Restore default cards"}).click();await editor.locator("summary").click();
   if(view==="billing"){await editor.locator("summary").click();for(const state of ["online","offline"]){const add=editor.getByRole("button",{name:"+ "+(state==="online"?"Online Clients":"Offline Clients"),exact:true});await add.click();await page.locator('[data-connection-card="'+state+'"]').waitFor()}await page.reload();for(const state of ["online","offline"]){const card=page.locator('[data-connection-card="'+state+'"]');const count=Number(await card.locator("strong").innerText());await card.click();await page.waitForFunction(n=>document.querySelectorAll("#billing-list-table tbody tr[data-client-id]").length===n,count)}await page.goto(start);await editor.locator("summary").click();await editor.getByRole("button",{name:"Restore default cards"}).click();await editor.locator("summary").click()}
   const faces=table.locator("td[data-ledger-key=name] .ledger-portrait img");await faces.first().waitFor();await page.waitForFunction(()=>[...document.querySelectorAll("td[data-ledger-key=name] .ledger-portrait img")].some(i=>i.naturalWidth>0));const circle=await faces.first().boundingBox();assert.ok(circle&&Math.abs(circle.width-circle.height)<1&&circle.width>=37&&circle.width<=40);assert.ok(await table.locator("td[data-ledger-key=name] .ledger-portrait:not(:has(img))").count()>0,"Photo fallback present");
   const portrait=table.locator('tr[data-client-id="1"] .ledger-portrait'),dot=portrait.locator(".ledger-presence-dot"),sync=portrait.getByRole("button",{name:/Refresh connection status/});
   assert.equal(await dot.getAttribute("data-presence"),"online",view+" latest sample");const dim=await portrait.evaluate(p=>{const r=p.getBoundingClientRect(),a=p.querySelector(":scope > .ledger-photo-sync").getBoundingClientRect(),b=p.querySelector(":scope > .ledger-presence-dot").getBoundingClientRect();return a.left>=r.left&&b.right<=r.right&&a.right<=b.left&&Math.max(a.bottom,b.bottom)<=r.bottom&&Math.min(a.top,b.top)>r.top+r.height/2-3});assert.ok(dim,view+" portrait corners");
   const url=page.url();await page.evaluate(()=>{window.__samePortraitDocument=1});
   for(const [status,age,expected] of [["offline",5000,"offline"],["online",310000,"unknown"],["online",-60000,"unknown"],["online",null,"unknown"],["online",0,"online"]]){
    await page.evaluate(([status,age])=>{window.__fixturePendingObservation={id:1,status,at:age===null?null:new Date(Date.now()-age).toISOString()}},[status,age]);await sync.click();
    assert.equal(await sync.getAttribute("aria-busy"),"true");assert.equal(await sync.locator("svg").evaluate(s=>getComputedStyle(s).animationName),"ledger-status-spin");
    await page.evaluate(()=>{window.__finishObservation();delete window.__finishObservation});await page.waitForFunction(()=>document.querySelector('tr[data-client-id="1"] .ledger-photo-sync')?.getAttribute("aria-busy")==="false");
    assert.equal(await dot.getAttribute("data-presence"),expected,view+" refreshed "+status+" "+age);assert.equal(await sync.locator("svg").evaluate(s=>getComputedStyle(s).animationName),"none");
   }assert.equal(page.url(),url);assert.equal(await page.evaluate(()=>window.__samePortraitDocument),1);
   await page.evaluate(()=>document.fonts.ready);
   const textStyle=await table.evaluate(async el=>{
    const st=q=>getComputedStyle(el.querySelector(q)),name=st("td[data-ledger-key=name] .ledger-name-text");
    // Check the default English/Bangla stack on the actual table. Exercise the
    // optional Studio font separately, even when the sample names are Latin.
    const fonts=await Promise.all([["Plus Jakarta Sans","Clients"],["Noto Sans Bengali","বাংলা"],["Hind Siliguri","বাংলা"]].map(async([family,sample])=>{
     const style='700 14px "' +family+ '"';
     const faces=await document.fonts.load(style,sample);
     return faces.some(f=>f.status==="loaded"&&f.family.includes(family))&&document.fonts.check(style,sample);
    }));
    return {head:parseFloat(st("th[data-ledger-key=name]").fontSize),first:parseFloat(st("tbody tr:first-child td[data-ledger-key=name]").fontSize),
     body:parseFloat(st("tbody tr:nth-child(2) td[data-ledger-key=name]").fontSize),weight:Number(name.fontWeight),family:name.fontFamily,fonts};
   });
   assert.ok(textStyle.head>textStyle.first&&textStyle.first>textStyle.body&&textStyle.weight>=700&&
    /Plus Jakarta Sans.*Inter.*Noto Sans Bengali/.test(textStyle.family)&&textStyle.fonts.every(Boolean),view+JSON.stringify(textStyle));
   const payment=table.locator("tr[data-ref-expanded=false] .billing-status-button.unpaid:enabled").first();await payment.waitFor();
   for(const state of ["rest","hover","focus"]){if(state==="hover")await payment.hover();if(state==="focus")await payment.focus();const face=payment.locator(".staff-ledger-pay-label");assert.equal(await face.innerText(),view==="billing"?"Collect Bill":"Pay Now");const g=await payment.evaluate(el=>{const b=el.getBoundingClientRect(),c=el.closest("td").getBoundingClientRect(),v=el.querySelector(".staff-ledger-pay-label").getBoundingClientRect();return {fit:b.x>=c.x-1&&b.right<=c.right+1&&v.x>=b.x&&v.right<=b.right+1,center:Math.abs(v.x+v.width/2-b.x-b.width/2),height:b.height}});assert.ok(g.fit&&g.center<2&&g.height>=23,view+" Pay Now fits the cell at "+state+JSON.stringify(g));}
   const menu=tools.locator(".staff-col-settings>summary"),choice=tools.locator("[data-col-choice=ledger-name]");
   await editor.locator("summary").click();await editor.getByRole("button",{name:"Save",exact:true}).click();assert.equal(await editor.locator("details").getAttribute("open"),null);
   await menu.click();await page.locator(".staff-list-tools>strong").first().click();assert.equal(await tools.locator(".staff-col-settings").getAttribute("open"),null);
   const before=await header("ledger-name").boundingBox(),row=table.locator("tbody tr[data-client-id]").first(),nameCell=row.locator("td[data-ledger-key=name]"),tableBefore=await table.boundingBox();await menu.click();
   const dest=tools.getByLabel("Destination column"),extra=tools.getByRole("group",{name:"Extra information",exact:true});
   const add=tools.getByRole("button",{name:"Add information",exact:true});
   const addFields=async (...keys)=>{
    assert.equal(await add.isEnabled(),false,"Add waits for a selection");
    for(const key of keys)await extra.locator('input[type=checkbox][value="'+key+'"]').check();
    assert.equal(await extra.locator("input:checked").count(),keys.length);
    await add.click();
    assert.equal(await extra.locator("input:checked").count(),0,"Clear the pending selection");
    for(const key of keys)assert.equal(await extra.locator('input[value="'+key+'"]').count(),0,"No duplicate "+key+" option");
   };
   await dest.selectOption("name");await addFields("phone");
   assert.equal(await nameCell.locator("[data-ledger-extra]").count(),1);
   assert.equal(await nameCell.locator("[data-ledger-extra=phone]").textContent(),await row.locator("td[data-ledger-key=phone]").textContent());
   assert.equal(await nameCell.locator("[data-ledger-extra=address]").count(),0);
   await tools.getByRole("button",{name:/Remove information · Mobile/}).click();
   assert.equal(await nameCell.locator("[data-ledger-extra]").count(),0);
   await addFields("phone","address");
   assert.equal(await nameCell.locator("[data-ledger-extra=phone]").count(),1);
   await menu.click();await nameCell.locator("[data-ledger-extra=phone]").waitFor();assert.equal(await nameCell.locator("[data-ledger-extra]").count(),2);assert.equal(await nameCell.locator("[data-ledger-extra=address]").textContent(),"Synthetic address · "+"Building-Avenue-South-".repeat(16));assert.equal(await nameCell.locator("[data-ledger-extra=address]>*").count(),0);const extraBox=await nameCell.locator("[data-ledger-extra=address]").evaluate(el=>({height:el.getBoundingClientRect().height,width:el.clientWidth,scroll:el.scrollWidth,lh:parseFloat(getComputedStyle(el).lineHeight)}));assert.ok(extraBox.height>extraBox.lh*2&&extraBox.scroll<=extraBox.width+1,"Long address wraps inside the same cell");
   await checkPersonLines(nameCell,["phone","address"],view+" grouped name");
   const headerColor=await header("ledger-name").evaluate(el=>getComputedStyle(el).backgroundColor),rowColor=await nameCell.evaluate(el=>getComputedStyle(el).backgroundColor);assert.notEqual(headerColor,rowColor,"Header has its own background");
   const widthAfter=await table.boundingBox();assert.ok(Math.abs(tableBefore.width-widthAfter.width)<2,"Grouped fields do not widen the table");
   await menu.click();await addFields("opticalRx");
   await nameCell.locator("[data-ledger-extra=opticalRx]").waitFor();assert.equal(await nameCell.locator("[data-ledger-extra=opticalRx]").innerText(),"-19.25");assert.equal(await nameCell.locator("[data-ledger-extra=opticalTx]").count(),0);
   await addFields("opticalTx");await nameCell.locator("[data-ledger-extra=opticalTx]").waitFor();assert.equal(await nameCell.locator("[data-ledger-extra=opticalTx]").innerText(),"2.15");
   await tools.getByRole("button",{name:"Remove information · Optical RX (dBm)",exact:true}).click();await tools.getByRole("button",{name:"Remove information · Optical TX (dBm)",exact:true}).click();
   // Re-add in reverse order to distinguish the user's selection from the
   // order in which the picker lists the fields.
   await tools.getByRole("button",{name:/Remove information · Mobile/}).click();
   await tools.getByRole("button",{name:"Remove information · Address",exact:true}).click();
   await addFields("address","phone");
   await tools.getByRole("button",{name:"Save",exact:true}).click();assert.equal(await tools.locator(".staff-col-settings").getAttribute("open"),null);
   await page.reload();await nameCell.locator("[data-ledger-extra=address]").waitFor();
   await checkPersonLines(nameCell,["address","phone"],view+" saved grouped name");
   await page.goto(start+"&staff=other");await header("ledger-name").waitFor();assert.equal(await nameCell.locator("[data-ledger-extra]").count(),0,"Another staff account cannot inherit combined fields");await page.goto(start);await nameCell.locator("[data-ledger-extra=address]").waitFor();await menu.click();await tools.getByRole("button",{name:"Remove information · Address",exact:true}).click();assert.equal(await nameCell.locator("[data-ledger-extra=address]").count(),0);
   await tools.getByRole("button",{name:"Restore default",exact:true}).click();assert.equal(await nameCell.locator("[data-ledger-extra]").count(),0);
   await gridMenu.getByRole("button",{name:"Show all columns",exact:true}).click();
   await choice.getByRole("button",{name:/Move right/}).click();await menu.click();
   await page.waitForFunction(x=>document.querySelector("th[data-staff-col=ledger-name]").getBoundingClientRect().x>x+4,before.x);
   await header("ledger-name").getByRole("separator").focus();await page.keyboard.press("ArrowRight");await page.keyboard.press("ArrowRight");
   await menu.click();const width=choice.getByRole("spinbutton");await width.fill("177");await width.press("Enter");await menu.click();await page.reload();await header("ledger-name").waitFor();
   await page.waitForFunction(()=>Math.abs(document.querySelector("th[data-staff-col=ledger-name]").getBoundingClientRect().width-177)<2);
   const reordered=expected.slice();reordered.splice(4,0,...reordered.splice(3,1));
   await checkDesktopLedger(table,reordered,view+" saved order and width");
   await menu.click();const phoneWidth=tools.locator("[data-col-choice=ledger-phone]").getByRole("spinbutton");
   await phoneWidth.fill("64");await phoneWidth.press("Enter");await menu.click();await page.reload();
   await page.waitForFunction(()=>Math.abs(document.querySelector("th[data-staff-col=ledger-phone]")?.getBoundingClientRect().width-64)<2);
   await checkDesktopLedger(table,reordered,view+" narrow saved heading");
   await menu.click();await tools.getByRole("button",{name:"Restore default"}).click();await menu.click();
   // A status refresh must not dismantle and rebuild every desktop grid slot:
   // that caused transient rightward Action button shifts on the dense Billing ledger.
   const refreshGeometry=await table.evaluate(async el=>{
    const section=el.closest("[data-staff-list-root]"),wrap=el.closest(".client-roster-wrap");
    const heads=Array.from(el.querySelectorAll("thead [data-staff-col]"));
    const action=el.querySelector("tbody tr[data-client-id] .list-row-actions>summary");
    const before={positions:heads.map(th=>th.getBoundingClientRect().x),actionX:action?.getBoundingClientRect().x,scrollLeft:wrap?.scrollLeft};
    let removed=0;const observer=new MutationObserver(records=>{for(const record of records)if(record.attributeName==="data-staff-col"&&!record.target.hasAttribute("data-staff-col"))removed++});
    observer.observe(el,{subtree:true,attributes:true,attributeFilter:["data-staff-col"]});
    section.dispatchEvent(new Event("change",{bubbles:true}));
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    observer.disconnect();
    return {removed,delta:Math.max(0,...heads.map((th,i)=>Math.abs(th.getBoundingClientRect().x-before.positions[i]))),actionDelta:Math.abs((action?.getBoundingClientRect().x??0)-(before.actionX??0)),scrollDelta:Math.abs((wrap?.scrollLeft??0)-(before.scrollLeft??0))};
   });
   assert.equal(refreshGeometry.removed,0,view+" desktop column slots stay mounted during refresh "+JSON.stringify(refreshGeometry));
   assert.ok(refreshGeometry.delta<2&&refreshGeometry.actionDelta<2&&refreshGeometry.scrollDelta<2,view+" table and Action stay fixed during refresh "+JSON.stringify(refreshGeometry));
   const detailRow=table.locator("tbody tr[data-client-id]").nth(3);const trigger=detailRow.locator(".list-row-actions>summary");await trigger.scrollIntoViewIfNeeded();
   await trigger.evaluate(el=>{const root=el.closest("details"),panel=root.querySelector("nav"),side=document.querySelector(".j-sidebar");window.__menuFrames=[];const check=()=>{const r=panel.getBoundingClientRect();if(root.open&&r.width&&getComputedStyle(panel).visibility==="visible")window.__menuFrames.push({ready:panel.dataset.anchorReady,x:r.x,right:side.getBoundingClientRect().right,scroll:window.scrollY});};window.__menuInitialScroll=window.scrollY;let live=true;const obs=new MutationObserver(check);obs.observe(root,{attributes:true,subtree:true});const tick=()=>{if(live){check();requestAnimationFrame(tick)}};requestAnimationFrame(tick);window.__stopMenuFrames=()=>{live=false;obs.disconnect()}});
   await trigger.click();await detailRow.locator("[data-anchor-ready=true]").waitFor();await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));const frames=await page.evaluate(()=>{window.__stopMenuFrames();return window.__menuFrames});assert.ok(frames.length&&frames.every(f=>f.ready==="true"&&f.x>=f.right&&Math.abs(f.scroll-frames[0].scroll)<2),view+" action stays beside the table from the first visible frame");await detailRow.locator(".roster-details-item").click();
   const edges=await detailRow.evaluate(r=>{const row=r.getBoundingClientRect(),tb=r.closest("tbody").getBoundingClientRect(),last=Math.max(...Array.from(r.cells,c=>c.getBoundingClientRect().right));return [tb.width-row.width,row.right-last]});assert.ok(edges.every(x=>Math.abs(x)<3),view+" expanded row fills the table: "+edges);await detailRow.locator(".list-row-actions>summary").click();await detailRow.locator(".roster-details-item").click();
   const side=page.locator(".j-sidebar"),geometry=await side.boundingBox();
   const divider=await side.evaluate(el=>({width:parseFloat(getComputedStyle(el).borderInlineEndWidth),edge:getComputedStyle(el).borderInlineEndColor}));
   assert.equal(divider.width,1,view+" one-pixel sidebar divider");const inset=await page.locator(".j-content").evaluate(el=>[getComputedStyle(el).paddingLeft,getComputedStyle(el).paddingRight]);assert.equal(inset[0],inset[1]);
   await page.setViewportSize({width:1600,height:420});await page.mouse.move(1100,350);await page.mouse.wheel(0,550);await page.waitForFunction(()=>window.scrollY>10||document.querySelector(".j-main").scrollTop>10);assert.ok(Math.abs((await side.boundingBox()).y-geometry.y)<1,view+" stationary sidebar during wheel scroll");await page.setViewportSize({width:1600,height:760});
   if(view==="billing"){await page.evaluate(()=>{window.__sameListDocument=document;window.__sameBillingTable=document.querySelector("#billing-list-table")});const amount=table.locator("th[data-ledger-key=monthly] .staff-sort");for(const dir of ["asc","desc"]){await amount.click();await page.waitForURL(u=>u.searchParams.get("sort")==="monthly"&&u.searchParams.get("dir")===dir);await table.locator("tbody td[data-ledger-key=monthly]").first().waitFor();assert.ok(await page.evaluate(()=>window.__sameListDocument===document&&window.__sameBillingTable===document.querySelector("#billing-list-table")),"Sorting preserves the running document and table");const values=await table.locator("tbody td[data-ledger-key=monthly]").allTextContents(),n=values.map(x=>Number(x.replace(/[^0-9.]/g,"")));assert.ok(new Set(n).size>=2);assert.deepEqual(n,[...n].sort((a,b)=>dir==="asc"?a-b:b-a))}}
  }
  console.log("PASS three staff tables: page size 100, shared alternating row colors, reordering, saved width, real wheel scroll and two-way amount sorting");
  }
  for(const width of mobileSyncOnly?[360]:[360,1440])for(const view of mobileSyncOnly?["customers","billing","monitoring","dashboard"]:["customers","billing","monitoring","configuration","package","dashboard","analyzer","vpn","network","collector","router-settings"]){
   if(mobileSyncOnly&&process.env.JUPITER_SYNC_VIEW&&!process.env.JUPITER_SYNC_VIEW.split(",").includes(view))continue;
   await page.setViewportSize({width,height:860});await page.goto(origin+"/?page="+(view==="package"?"configuration&category=package":view)+"&theme=light&scenario=connection-status");
   await page.locator(".j-shell[data-jupiter-brand]").waitFor();await page.locator(view==="dashboard"||view==="analyzer"?".central-overview":view==="network"?".router-wide-card":view==="collector"?".ref-collector-card":view==="router-settings"?"[data-section-key=mikrotik-workspace]":view==="vpn"?".vn-workspace":".j-content table tbody tr").first().waitFor({timeout:10000});
   const metrics=await page.evaluate(()=>{
    const css=q=>getComputedStyle(document.querySelector(q));
    return {bg:css(".j-content").backgroundColor,dock:css(".j-staff-dock").position,dockVisible:css(".j-staff-dock").display!=="none",top:css(".j-topbar").position,overflow:document.documentElement.scrollWidth-innerWidth};
   });
   await checkShellShade(page,"light",view+" "+width);
   assert.equal(metrics.bg,"rgba(0, 0, 0, 0)");
   assert.equal(metrics.dockVisible,width===360);assert.equal(metrics.top,"fixed");if(metrics.overflow>1)console.error(view,width,await page.evaluate(()=>[...document.querySelectorAll(".j-content *")].filter(e=>e.getBoundingClientRect().right>innerWidth+2).slice(0,12).map(e=>[e.tagName,e.className,Math.round(e.getBoundingClientRect().width)])));assert.ok(metrics.overflow<=1,view+" "+width+" "+JSON.stringify(metrics));
   if(width===360)assert.equal(metrics.dock,"fixed");
   if(view==="customers"){
    // Approved staff chrome and active menu follow the saved primary tint.
    const active=page.locator('.j-sidebar a[aria-current="page"]').first();
    async function checkActive(primary){
     const expected=primary==="#006d97"?"rgb(140, 37, 142)":"rgb(170, 51, 0)";
     const seen=await active.evaluate(async el=>{
      const css=getComputedStyle(el);
      await Promise.allSettled(el.getAnimations().filter(a=>a instanceof CSSTransition).map(a=>a.finished));
      return {paper:css.backgroundColor,ink:css.color,image:css.backgroundImage,shadow:css.boxShadow};});
     assert.equal(seen.paper,"rgba(0, 0, 0, 0)");assert.equal(seen.ink,expected);assert.match(seen.image,/^linear-gradient/);assert.match(seen.shadow,/inset/);
    }
    await checkActive("#006d97");
    const original=await page.locator(".j-shell").evaluate(s=>{
     const style=s.getAttribute("style");
     s.style.setProperty("--ws-sky","#117733");s.style.setProperty("--ws-violet","#aa3300");
     s.style.setProperty("--bg-sidebar","#15324b");return style;
    });
    await checkActive("#117733");
    await checkShellShade(page,"light",view+" custom primary "+width,"#117733");
    await page.locator(".j-shell").evaluate((s,style)=>style===null?s.removeAttribute("style"):s.setAttribute("style",style),original);
   }
   if(["customers","billing","monitoring"].includes(view)){
    const headerActions=page.locator(".billing-reference-actions").first();
    const quickSelector=view==="monitoring"?"[data-staff-kpis].ocm-stats.billing-reference-kpis":".billing-reference-quickbar";
    const quick=page.locator(quickSelector).first();
    const pills=quick.locator(view==="monitoring"?"a.ocm-stat[data-status]":".billing-reference-pills>a");
    const search=page.locator("[data-staff-filters] :is(.erp-search-bar,.ocm-search-field)").first();
    assert.equal(await headerActions.isVisible(),true,view+" uses canonical Billing header actions at "+width);
    const compactBilling=view==="billing"&&width===360;
    const mobileFilter=page.locator(".bl-main-filters > .ref-mobile-filter");
    const firstInvoice=page.locator("#billing-list-table tbody>tr[data-client-id]").first();
    let closedInvoiceHeight;
    if(compactBilling){
     assert.equal(await mobileFilter.getAttribute("aria-expanded"),"false","Billing mobile filters default closed");
     assert.equal(await quick.isVisible(),true,"Quick tabs remain available alongside closed advanced filters");
     assert.equal(await search.isVisible(),true,"Closed Billing filters retain search");
     closedInvoiceHeight=(await firstInvoice.boundingBox()).height;
     await mobileFilter.click();
     assert.equal(await mobileFilter.getAttribute("aria-expanded"),"true","Billing mobile filters open");
    }
    assert.equal(await quick.isVisible(),true,view+" uses canonical Billing quick bar at "+width);
    if(view==="monitoring"){
     assert.equal(await page.locator(".billing-reference-quickbar,.ocm-tabs").count(),0,"Monitoring removes duplicate status navigation");
     const statusLinks=await pills.evaluateAll(nodes=>nodes.map(a=>({status:a.dataset.status,query:new URL(a.href).searchParams.get("status")||"all",active:a.getAttribute("aria-current")})));
     assert.deepEqual(statusLinks.map(x=>[x.status,x.query]),[["all","all"],["online","online"],["offline","offline"],["unknown","unknown"]]);
     assert.equal(statusLinks.filter(x=>x.active==="page").length,1,"Monitoring retains the current selection");
    }else assert.ok(await pills.count()>=3,view+" has its authorized quick-filter choices");
    assert.equal(await search.isVisible(),true,view+" retains searchable filters");
    const placement=await page.evaluate(quickSelector=>{const q=document.querySelector(quickSelector),s=document.querySelector("[data-staff-filters] :is(.erp-search-bar,.ocm-search-field)");if(!q||!s)return null;const a=q.getBoundingClientRect(),b=s.getBoundingClientRect();return {quickTop:a.top,searchTop:b.top,quickWidth:a.width,searchWidth:b.width,overflow:document.documentElement.scrollWidth-innerWidth}},quickSelector);
    assert.ok(placement&&placement.quickTop<placement.searchTop+1&&placement.quickWidth>60&&placement.searchWidth>60&&placement.overflow<=1,"Billing filter order and geometry "+view+" "+width+" "+JSON.stringify(placement));
    if(compactBilling){
     assert.equal(await page.locator(".bl-filter-tools .list-columns>summary").isVisible(),true,"Opened Billing filters expose column settings");
     await mobileFilter.click();
     assert.equal(await mobileFilter.getAttribute("aria-expanded"),"false","Billing mobile filters close again");
     assert.equal(await quick.isVisible(),true,"Closing advanced filters retains quick tabs");
     assert.equal(await search.isVisible(),true,"Search remains reachable after closing filters");
     assert.ok(Math.abs((await firstInvoice.boundingBox()).height-closedInvoiceHeight)<1,"Filter toggle preserves compact Billing invoice row height");
    }
   }
   if(view==="customers"||view==="monitoring"){
    const panels=await page.locator('[data-staff-filters],[data-staff-results]').evaluateAll(nodes=>nodes.map(el=>{const style=getComputedStyle(el),box=el.getBoundingClientRect();return {radius:parseFloat(style.borderTopLeftRadius),border:style.borderTopStyle,background:style.backgroundColor,width:box.width,right:box.right}}));
    assert.equal(panels.length,2,"Billing-reference filter and result panels for "+view);
    assert.ok(panels.every(p=>p.radius>=8&&p.border==="solid"&&p.width>0),"Matching Billing panel treatment "+view+" "+width+" "+JSON.stringify(panels));
   }
   if(view==="monitoring"){
    const controls=page.locator('[data-menu-key="monitoring-list-view-settings"]');
    await controls.waitFor();const cols=controls.locator('.list-columns>summary');
    assert.ok(await cols.isVisible(),"Monitoring shares Billing-style visible column settings at "+width);
    await cols.click();assert.ok(await controls.locator(".list-column-options").isVisible(),"Monitoring column options open at "+width);
    if(width===360){
     const openedMenu=await controls.locator(".list-column-options").evaluate(el=>{const b=el.getBoundingClientRect();return {left:b.left,right:b.right,top:b.top,bottom:b.bottom,viewportWidth:innerWidth,viewportHeight:innerHeight,position:getComputedStyle(el).position}});
     assert.ok(openedMenu.left>=0&&openedMenu.right<=openedMenu.viewportWidth+1&&openedMenu.top>=0&&openedMenu.top<openedMenu.viewportHeight,"Monitoring mobile column menu stays inside the viewport "+JSON.stringify(openedMenu));
    }

    const readSharedColumns=()=>page.evaluate(()=>({
      hidden:JSON.parse(localStorage.getItem("jupiter-list-columns:v5:"+encodeURIComponent("fixture:admin"))||"null"),
      retired:Object.keys(localStorage).filter(k=>/^jupiter-list-columns:v4:(clients|billing|monitoring):/.test(k))
    }));
    const saved=await readSharedColumns();
    assert.ok(Array.isArray(saved.hidden));assert.deepEqual(saved.retired,[]);
    const firstChoice=controls.locator(".list-column-options input[type=checkbox]").first(),wasChecked=await firstChoice.isChecked();
    await firstChoice.setChecked(!wasChecked);
    const changed=await readSharedColumns();
    assert.deepEqual(changed.retired,[]);
    assert.deepEqual(changed.hidden.slice().sort(),(wasChecked?[...saved.hidden,"name"]:saved.hidden.filter(k=>k!=="name")).sort());
    await firstChoice.setChecked(wasChecked);await cols.click();
    assert.deepEqual((await readSharedColumns()).hidden.sort(),saved.hidden.sort());
    const tools=controls.locator('[data-menu-key="monitoring-tools"]');
    if(await tools.count()){await tools.click();await controls.locator(".roster-menu-panel[data-anchor-ready=true]").waitFor({state:"visible"});
     assert.match(await controls.locator('[data-menu-key="monitoring-client-settings"]').getAttribute("href"),/\/settings\/list-layout\/clients/);
     await page.keyboard.press("Escape");}
   }
   if(view==="customers"){
    assert.ok(await page.locator(".roster-filterbar .list-columns>summary").isVisible(),"Client column settings visible at "+width);
    const settings=page.locator('[data-menu-key="clients-visible-settings"]');
    if(await settings.count())assert.ok(await settings.isVisible(),"Client settings reachable from heading at "+width);
   }
   if(view==="dashboard")assert.equal(await page.locator("[data-auto-sync-panel],.staff-auto-sync-fallback").count(),0,"No Auto Sync panel on Dashboard");
   if(width===360&&["customers","billing","monitoring"].includes(view)){
    const menuKey={customers:"clients-tools",billing:"billing-tools",monitoring:"monitoring-tools"}[view];
    const summary=page.locator('[data-menu-key="'+menuKey+'"]'),menu=summary.locator(".."),sync=menu.locator("[data-auto-sync-panel]");
    await summary.waitFor();assert.equal(await page.locator("[data-auto-sync-panel]").count(),1,"One Auto Sync settings instance "+view);
    assert.equal(await sync.isVisible(),false,"Auto Sync settings are inside the closed list menu "+view);
    assert.equal(await page.locator(".staff-auto-sync-fallback").count(),0,"No extra sync toolbar "+view);
    await summary.scrollIntoViewIfNeeded();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const row=page.locator("table.client-roster-table tbody>tr").first(),before=await row.boundingBox(),header=await page.locator(".j-topbar").boundingBox(),scrollBefore=await page.evaluate(()=>scrollY);
    await summary.click();await sync.waitFor();assert.ok(await sync.getByRole("checkbox").first().isVisible(),"Sync settings remain accessible "+view);
    assert.ok(await sync.locator("select").isVisible()&&await sync.getByRole("button",{name:"Refresh",exact:true}).isVisible(),"Interval and manual refresh within Tools "+view);
    const box=await menu.locator(".roster-menu-panel").boundingBox(),after=await row.boundingBox(),scrollAfter=await page.evaluate(()=>scrollY);
    assert.ok(box.y>=header.y+header.height-1&&box.x>=0&&box.x+box.width<=width+1&&Math.abs(after.y+scrollAfter-before.y-scrollBefore)<1,"Menu remains below header, inside viewport, and does not push rows down "+view+" "+JSON.stringify({box,header,before,after,scrollBefore,scrollAfter}));
    await summary.press("Escape");assert.equal(await menu.getAttribute("open"),null,"Escape closes list Tools "+view);
    assert.equal(await sync.isVisible(),false);
   }
   if(view==="customers"){const row=page.locator("#customer-list-table tbody>tr").first(),box=await row.boundingBox();console.log("Client List initial row",width,Math.round(box.y),Math.round(box.height));assert.ok(box.height<=(width===360?135:70),"Compact initial client row at "+width+": "+box.height);if(width===360){assert.ok(box.y<380,"Mobile filters do not push clients below the fold");}}
   if(view==="customers"&&width===360){
    const filter=page.locator(".client-reference-filter-controls>.ref-client-filter");
    const search=page.locator(".client-reference-filter-controls>.list-search");
    const columns=page.locator(".client-reference-filter-controls>.list-columns>summary");
    const advanced=page.locator(".client-reference-filter-controls>select").first();
    const closed=await page.locator("#customer-list-table tbody>tr").first().boundingBox();
    assert.equal(await filter.getAttribute("aria-expanded"),"false");
    const boxes=await Promise.all([search.boundingBox(),filter.boundingBox(),columns.boundingBox()]);
    assert.ok(boxes.every(b=>b&&b.width>40)&&boxes.every(b=>Math.abs(b.y+b.height/2-(boxes[0].y+boxes[0].height/2))<2),"Closed client filters share one readable search/tools row");
    assert.ok(boxes[0].x+boxes[0].width<=boxes[1].x&&boxes[1].x+boxes[1].width<=boxes[2].x,"Client filter controls do not overlap");
    await filter.click();assert.equal(await filter.getAttribute("aria-expanded"),"true");
    assert.ok(await advanced.isVisible(),"Expanded Client filters remain accessible");
    assert.ok((await search.boundingBox()).width>boxes[0].width,"Expanded filters preserve full-width search");
    await filter.click();assert.equal(await filter.getAttribute("aria-expanded"),"false");
    assert.equal(await advanced.isVisible(),false);
    await columns.click();assert.ok(await page.locator(".client-reference-filter-controls>.list-columns .list-column-options").isVisible(),"Column visibility settings remain accessible");
    await columns.click();
    assert.ok(Math.abs((await page.locator("#customer-list-table tbody>tr").first().boundingBox()).y-closed.y)<1,"Closing filters restores compact client list");
   }
   if(view==="monitoring"&&width===360){
    const row=page.locator("#monitoring-list-table tbody>tr").first(),box=await row.boundingBox();
    assert.ok(box&&box.height<=175,"Collapsed Monitoring reserves the larger 60px portrait without oversized card rows: "+box?.height);
    assert.ok(await row.locator(".ocm-rate").isVisible(),"Fresh RX/TX rates remain visible in compact Monitoring");
    const optical=row.locator(".ocm-optical");
    if(await optical.count())assert.equal(await optical.isVisible(),false,"Secondary optical info must remain available on expansion only");
   }
   if(["customers","billing","monitoring"].includes(view)){
    const row=page.locator(".client-roster-table tbody>tr").first(),menu=row.locator(".list-row-actions"),trigger=menu.locator("summary").first(),before=await row.boundingBox(),url=page.url();
    assert.equal((await trigger.innerText()).trim(),"⋯");await trigger.click();await menu.locator(".roster-menu-panel[data-anchor-ready=true]").waitFor({state:"visible"});assert.ok(await menu.locator(".roster-menu-panel").isVisible());assert.equal(page.url(),url);assert.equal(await row.getAttribute("data-ref-expanded"),"false");assert.ok(Math.abs((await row.boundingBox()).height-before.height)<1,"Opening Actions keeps the same row height");
    if(width===1440){const cells=row.locator(":scope>td:visible");for(const cell of await cells.all())assert.equal(await cell.evaluate(el=>getComputedStyle(el).borderRightStyle),"solid");}
    await page.keyboard.press("Escape");assert.equal(await menu.getAttribute("open"),null);
   }
   if(view==="billing"){
    const row=page.locator("#billing-list-table tbody>tr").first();
    const layout=await row.evaluate(el=>{
      const box=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}};
      const get=q=>box(el.querySelector(q)),fields=["identity","package","control","status"].map(key=>get('[data-roster-group="'+key+'"]'));
      return {row:box(el),invoice:el.querySelector(".bill-invoice")?.getBoundingClientRect().height||0,fields,cells:["state","amount","date","month","received","due"].map(key=>get(".ref-invoice-"+key)),title:box(document.querySelector(".bl-head h1")),search:box(document.querySelector(".bl-main-filters")),tools:box(document.querySelector(".bl-head-actions"))};
    });
    const [id,plan,control,action]=layout.fields,[state,amount,date,month,received,due]=layout.cells;
    if(width===360){assert.ok(layout.invoice>=25&&layout.row.h<=140&&layout.row.y<350,"Compact first invoice including its direct action on phone "+JSON.stringify(layout));assert.ok(control.x<id.x&&id.x<state.x&&state.y<amount.y&&amount.y<action.y,"Photo/control, client metadata, and payment occupy the reference columns");assert.ok(date.x>=plan.x-1&&month.w===0&&received.w===0&&due.w===0,"Secondary ledger columns are folded on mobile");assert.ok(layout.tools.y>=layout.title.y+layout.title.h-1,"Toolbar clears the Billing title");}
    else{assert.ok(layout.row.h<=55,"Compact reference ledger");assert.ok((await page.locator("#billing-list-table th[data-ledger-key=monthly]").boundingBox()).width>0);}
   }
   if(view==="billing"){const field=page.locator('[name=q][type=search]').last();assert.ok((await field.boundingBox()).width>100,"Readable billing search at "+width)}
   if(view==="package")await page.locator("tbody tr").first().getByRole("button",{name:/Edit/i}).first().click();
   if(process.env.JUPITER_BRAND_PREVIEW_DIR)await page.screenshot({path:path.join(process.env.JUPITER_BRAND_PREVIEW_DIR,view+"-"+width+".png")});
  }

  if(mobileSyncOnly){console.log("PASS mobile sync strip and list geometry at 360px");return;}
  // Owner's live phone screenshots showed one-letter-wide cells and a
  // tall drawer. Test actual geometry, not only document scrollWidth.
  for(const width of [360,390])for(const theme of ["light","dark"])for(const view of ["customers","monitoring"]){
   await page.setViewportSize({width,height:844});
   await page.goto(origin+"/?page="+view+"&theme="+theme+"&scenario=connection-status");
   const table=page.locator(view==="customers"?"#customer-list-table":"#monitoring-list-table");
   const rows=table.locator("tbody>tr[data-client-id]");
   await rows.first().waitFor();
   const assertPhoneCells=async row=>{
    const metrics=await row.evaluate(el=>{
     const box=el.getBoundingClientRect();
     const cells=Array.from(el.querySelectorAll(":scope>td[data-roster-group]")).map(cell=>({group:cell.dataset.rosterGroup,rect:cell.getBoundingClientRect()})).filter(({rect})=>rect.width>0&&rect.height>0);
     const bad=cells.filter(({rect:r})=>r.width<20||r.left<box.left-1||r.right>box.right+1||r.top<box.top-1||r.bottom>box.bottom+1).map(c=>c.group);
     const overlaps=[];
     for(let i=0;i<cells.length;i++)for(let j=i+1;j<cells.length;j++){
      const a=cells[i],b=cells[j];
      if(Math.min(a.rect.right,b.rect.right)-Math.max(a.rect.left,b.rect.left)>2&&Math.min(a.rect.bottom,b.rect.bottom)-Math.max(a.rect.top,b.rect.top)>2)overlaps.push([a.group,b.group]);
     }
     return {height:box.height,bad,overlaps,overflow:document.documentElement.scrollWidth-innerWidth};
    });
    assert.deepEqual(metrics.bad,[],view+" phone cells fit the card "+JSON.stringify(metrics));
    assert.deepEqual(metrics.overlaps,[],view+" phone cells must not overlap");
    assert.ok(metrics.overflow<=1,view+" phone document width");
    return metrics.height;
   };
   for(const row of await rows.all())assert.ok(await assertPhoneCells(row)<=300,view+" compact collapsed card");
   const first=rows.first();
   await first.locator(".list-row-actions>summary").click();
   await first.locator(".roster-details-item").click();
   assert.equal(await first.getAttribute("data-ref-expanded"),"true");
   await assertPhoneCells(first);
   const dock=page.locator(".j-staff-dock");
   assert.equal(await dock.locator("a[aria-current=page]").count(),1,view+" one active bottom navigation destination");
   assert.equal(await dock.locator("a[aria-current=page]").getAttribute("href"),view==="customers"?"/customers":"/network/online-clients");
   await page.locator(".j-menu-toggle").click();
   const drawer=page.locator(".j-sidebar.j-sidebar-open");
   await drawer.waitFor();
   await checkShellShade(page,theme,view+" open drawer "+width);
   const geometry=await drawer.evaluate(el=>{
    const b=el.querySelector(".j-menu-search").getBoundingClientRect(),nav=el.querySelector(".j-nav"),n=nav.getBoundingClientRect(),foot=el.querySelector(".j-mobile-logout").getBoundingClientRect();
    const links=Array.from(nav.querySelectorAll("a,summary")).filter(x=>x.getClientRects().length>0).map(x=>({height:x.getBoundingClientRect().height,scroll:x.scrollWidth,client:x.clientWidth}));
    return {header:b.height,navHeight:n.height,headerBottom:b.bottom,navTop:n.top,navBottom:n.bottom,footerTop:foot.top,links};
   });
   assert.ok(geometry.header===28&&geometry.navHeight>0,view+" compact independent drawer header");
   assert.ok(geometry.headerBottom<=geometry.navTop+1&&geometry.navBottom<=geometry.footerTop+1,view+" drawer header/list/footer do not overlap");
   assert.ok(geometry.links.length&&geometry.links.every(l=>l.height>=25&&l.height<=28&&l.client<=155),view+" compact readable menu items "+JSON.stringify(geometry.links));
   await page.locator(".j-sidebar-backdrop").click({position:{x:width-10,y:100}});
   await page.waitForFunction(()=>!document.querySelector(".j-sidebar").classList.contains("j-sidebar-open"));
  }

  // Desktop site on a phone uses a ~980 CSS-pixel viewport, while tablets
  // and PCs can enter the configurable ledger immediately above 1000px.
  // Keep actual header/row geometry correct on both sides of that boundary.
  for(const width of [980,1024,1440,1536])for(const theme of ["light","dark"]){
   const desktop=await browser.newPage({viewport:{width,height:width<1100?1440:900},hasTouch:width<1100,isMobile:false});
   const errors=[];desktop.on("pageerror",error=>errors.push(error.message));
   await desktop.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
   try{
    await desktop.goto(origin+"/?page=billing&theme="+theme+"&scenario=connection-status&long_label=1");
    const ledger=desktop.locator("#billing-list-table"),rows=ledger.locator("tbody>tr[data-client-id]");
    await rows.first().waitFor();
    await checkShellShade(desktop,theme,"billing "+width);
    if(width>=1000)await desktop.waitForFunction(()=>document.querySelector("#billing-list-table")?.dataset.personalGrid==="true");
    const geometry=await ledger.evaluate(el=>{
     const wrap=el.closest(".bl-wrap"),visible=e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0;
     const key=c=>c.dataset.staffCol||c.dataset.ledgerKey||c.dataset.rosterGroup||(c.classList.contains("roster-select")?"select":Array.from(c.classList).find(k=>k.startsWith("ref-invoice-")&&k!=="ref-invoice-cell"));
     const heads=new Map(Array.from(el.tHead.rows[0].cells).filter(visible).map(c=>[key(c),c.getBoundingClientRect()]));
     const problems=[],heights=[];
     for(const row of el.tBodies[0].rows){
      if(!row.dataset.clientId)continue;
      const bounds=row.getBoundingClientRect();heights.push(bounds.height);
      for(const cell of Array.from(row.cells).filter(visible)){
       const id=key(cell),box=cell.getBoundingClientRect(),header=heads.get(id);
       if(!header||Math.abs(header.left-box.left)>2||Math.abs(header.width-box.width)>2||box.left<bounds.left-1||box.right>bounds.right+1||box.top<bounds.top-1||box.bottom>bounds.bottom+1)problems.push(id||cell.className);
      }
     }
     const note=document.querySelector(".bl-period-note").getBoundingClientRect(),quick=document.querySelector(".bl-quickbar").getBoundingClientRect(),filter=document.querySelector(".bl-main-filters").getBoundingClientRect();
     return {problems,heights,headerKeys:[...heads.keys()],width:el.getBoundingClientRect().width,wrap:wrap.clientWidth,scrollWidth:wrap.scrollWidth,overflow:document.documentElement.scrollWidth-innerWidth,toolbarSeparated:note.bottom<=quick.top+1&&quick.bottom<=filter.top+1};
    });
    assert.ok(geometry.headerKeys.length>=10,"Desktop Billing headings are visible "+width);
    assert.ok(geometry.headerKeys.includes(width<1000?"ref-invoice-date":"ledger-expire"),"Expiry has its own aligned heading");
    assert.deepEqual(geometry.problems,[],"Desktop Billing header/cell geometry "+width+" "+theme+" "+JSON.stringify(geometry));
    assert.ok(geometry.heights.length&&geometry.heights.every(h=>h<=150),"No tall single-letter-wrapped rows "+width+" "+JSON.stringify(geometry.heights));
    assert.ok(geometry.overflow<=1&&geometry.width>=geometry.wrap-2,"The ledger scrolls internally, not the entire page");
    if(width<1100)assert.ok(geometry.scrollWidth>geometry.wrap,"Narrow desktop site retains readable horizontal tracks");
    assert.ok(geometry.toolbarSeparated,"Month information, status filters and search must not overlap");
    const row=rows.first(),trigger=row.locator(".list-row-actions>summary"),url=desktop.url();
    await trigger.scrollIntoViewIfNeeded();await trigger.click();
    const panel=row.locator(".list-row-actions > .roster-menu-panel[data-anchor-ready=true]");await panel.waitFor({state:"visible"});
    const menu=await panel.boundingBox();assert.ok(menu&&menu.x>=-1&&menu.x+menu.width<=width+1&&menu.y>=-1&&menu.y+menu.height<=desktop.viewportSize().height+1,"Action menu is reachable inside desktop viewport");
    assert.equal(desktop.url(),url);assert.equal(await row.getAttribute("data-ref-expanded"),"false");
    await desktop.keyboard.press("Escape");
    assert.deepEqual(errors,[],"Desktop Billing browser errors");
    if(process.env.JUPITER_BRAND_PREVIEW_DIR)await desktop.screenshot({path:path.join(process.env.JUPITER_BRAND_PREVIEW_DIR,"billing-desktop-site-"+width+"-"+theme+".png")});
   }finally{await desktop.close()}
  }
  console.log("PASS actual staff shell on Clients, Billing, Billing Status, Edit Package, Analyzer, VPN, Network, MikroTik and Collectors at 360 and 1440 px, navigation, gradient, tenant color tokens and page width.");
 }finally{await browser?.close();if(server.listening)await new Promise(ok=>server.close(ok));fs.rmSync(dir,{recursive:true,force:true})}
})();
((overviewDupeOnly||paletteOnly||mobileSyncOnly||stickyHeaderOnly||editorGearOnly||dashboardNoFullSyncOnly)?brandRun:brandRun.then(()=>require("./test-mobile-header.cjs")())).catch(e=>{console.error(e);process.exitCode=1});
