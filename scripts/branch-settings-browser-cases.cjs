// Actual BranchWorkspace and grouped PublishedMenu with a synthetic router.
// All submissions are intercepted by the test action; no provider or live calls.
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {buildSync}=require("esbuild");
const {chromium}=require("playwright");
const css=["theme-tokens","jupiter-reference-ui","reference-workspaces","jupiter-brand","branch-suite","erp-responsive","settings-workspace","global-layout-margins","unified-search","workspace-theme"]
 .map(name=>fs.readFileSync("app/styles/"+name+".css","utf8")).join("\n");
const js=buildSync({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
 import React from "react";import {createRoot} from "react-dom/client";
 import {createMemoryRouter,RouterProvider,Outlet,redirect} from "react-router";
 import {BranchWorkspace} from "./app/components/BranchWorkspace";
 import {PublishedMenu} from "./app/components/PublishedUi";
 import {defaultMenu} from "./app/lib/ui-catalog";
 import {masterSettingsNavigation} from "./app/lib/master-settings-menu";
 import {UiLanguageContext} from "./app/lib/ui-language-context";
 const params=new URLSearchParams(location.search),language=params.get("language")||"en",theme=params.get("theme")||"light",headOffice=params.get("scoped")!=="1";
 const branches=[{id:1,name:"Fixture North",branch_code:"NORTH",status:"active"},{id:2,name:"Fixture South",branch_code:"SOUTH",status:"active"}];
 const pops=[{id:1,name:"Fixture POP 1",branch_id:1,pop_code:"POP1",pop_mode:"own",status:"active",edit_revision:"a".repeat(64)},
 {id:2,name:"Fixture POP 2",branch_id:2,pop_code:"POP2",pop_mode:"own",status:"active",edit_revision:"b".repeat(64)},
 {id:3,name:"Fixture POP 3",branch_id:1,pop_code:"POP3",pop_mode:"own",status:"active",edit_revision:"c".repeat(64)}];
 const policies=[{scope:"branch:1",grants_json:JSON.stringify(["switch.view","collector.edit"])},{scope:"pop:1",grants_json:JSON.stringify(["olt.view","collector.view"])},{scope:"pop:2",grants_json:"[]"}];
 const menu=defaultMenu();const find=(nodes,key)=>nodes.find(n=>n.routeKey===key)||nodes.map(n=>find(n.children,key)).find(Boolean);
 if(params.get("general")==="off")find(menu,"settings").visible=false;
 if(params.get("general")==="custom")find(menu,"modules-settings").label={en:"Custom security setup",bn:"নিজস্ব নিরাপত্তা সেটআপ"};
 if(params.get("settings")==="off"||!headOffice)find(menu,"modules-settings").visible=false;
 const workspace=masterSettingsNavigation(menu);
 const rootData={hiddenMenuPaths:[]};
 window.fixtureWrites=[];
 const action=async({request})=>{const body=await request.formData();window.fixtureWrites.push({intent:body.get("intent"),scope:body.get("pop_id")||body.get("branch_id"),matrix:body.has("hardware_matrix"),rights:body.getAll("rights")});return redirect("/branches"+(body.get("intent").startsWith("pop-")?"?tab=pops":""));};
 const router=createMemoryRouter([{id:"root",path:"/",loader:()=>rootData,element:<UiLanguageContext.Provider value={language}>
 <div className="j-shell appearance-shell" data-appearance-active="yes" data-theme={theme} data-jupiter-brand="default" data-staff-typography="default"
 style={{"--color-text-main":theme==="light"?"#1e293b":"#edf4ff","--bg-app":theme==="light"?"#f3f6fa":"#101c30","--bg-surface":theme==="light"?"white":"#192941"}}>
 <aside className="j-sidebar"><nav className="j-nav"><PublishedMenu items={workspace.sidebar} lang={language} directory={{sections:workspace.sections}}/></nav></aside>
 <div className="j-main"><div className="j-content"><Outlet/></div></div>
 </div></UiLanguageContext.Provider>,children:[{path:"branches",action,element:<BranchWorkspace headOffice={headOffice} writableBranches={headOffice?[]:[1]}
 branches={headOffice?branches:branches.slice(0,1)} pops={headOffice?pops:pops.filter(p=>p.branch_id===1)} policies={headOffice?policies:[]} staff={[]} scopes={[]}/> }]}],{initialEntries:["/branches"]});
 createRoot(document.getElementById("root")).render(<RouterProvider router={router}/>);
 `},bundle:true,write:false,format:"iife",platform:"browser",jsx:"automatic",loader:{".css":"text"},define:{"process.env.NODE_ENV":'"production"'}}).outputFiles[0].text;
const html='<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+'</style></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>';
const origin="https://branch-settings.test";
const screenshots=process.env.ERP_BROWSER_EVIDENCE_DIR;
async function fixture(browser,width,theme,language,query=""){
 const page=await browser.newPage({viewport:{width,height:900},colorScheme:theme}),errors=[],external=[];
 page.on("pageerror",e=>errors.push(e.message));
 await page.addInitScript(lang=>localStorage.setItem("jupiter-ui-language",lang),language);
 await page.route("**/*",route=>{
  const u=new URL(route.request().url());
  if(u.origin!==origin){if(u.hostname==="fonts.googleapis.com"&&route.request().resourceType()==="stylesheet")return route.fulfill({contentType:"text/css",body:""});external.push(u.origin);return route.abort();}
  if(u.pathname==="/fixture.js")return route.fulfill({contentType:"application/javascript",body:js});
  if(/^\/fonts\/appearance\/[\w.-]+\.woff2$/.test(u.pathname)){
   const filename=path.join("public",u.pathname.slice(1));if(fs.existsSync(filename))return route.fulfill({contentType:"font/woff2",body:fs.readFileSync(filename)});
  }
  return route.fulfill({contentType:"text/html",body:html});
 });
 await page.goto(origin+"/?theme="+theme+"&language="+language+query);
 await page.locator(".bp-workspace").waitFor();
 return {page,finish:async()=>{assert.deepEqual(errors,[]);assert.deepEqual(external,[]);await page.close();}};
}
const link=(page,url)=>page.locator('.j-nav a[href="'+url+'"]');
const matrix=page=>page.locator('dialog[open] .hardware-matrix');
const checked=page=>matrix(page).locator('input[name=rights]:checked').evaluateAll(nodes=>nodes.map(n=>n.value).sort());
const marker=page=>matrix(page).locator('input[name=hardware_matrix]').count();
const open=async(page,selector)=>{await page.locator(selector).first().click();await page.locator("dialog[open]").waitFor();};
const close=async page=>{await page.locator('dialog[open] header button').click();await page.locator("dialog").waitFor({state:"detached"});};
async function run(browser){
 for(const width of [360,1440])for(const theme of ["light","dark"])for(const language of ["en","bn"]){
  const {page,finish}=await fixture(browser,width,theme,language);
  try{
   const bn=language==="bn",label=width+"-"+theme+"-"+language;
   assert.equal(await page.locator(".hardware-matrix, input[name=hardware_matrix], input[name=intent][value=hardware-permissions]").count(),0,"No overview hardware controls");
   assert.equal(await link(page,"/modules/settings").count(),0,"Duplicate bare Settings omitted");
   assert.equal(await link(page,"/settings").count(),1);
   assert.equal(await link(page,"/settings/master").count(),1);
   const title=page.locator(".bp-mast h1");
   const contrast=await title.evaluate(h=>{const s=getComputedStyle(h),b=getComputedStyle(h.closest(".bp-mast"));
    return {text:s.color,background:b.backgroundImage,parent:b.color,opacity:s.opacity,display:s.display,overflows:h.scrollWidth>h.clientWidth+1};});
   const rgb=value=>value.match(/\d+/g).slice(0,3).map(Number);
   const luminance=channels=>channels.map(x=>{const n=x/255;return n<=.04045?n/12.92:((n+.055)/1.055)**2.4;}).reduce((sum,c,i)=>sum+c*[.2126,.7152,.0722][i],0);
   const ink=luminance(rgb(contrast.text)),stops=[...contrast.background.matchAll(/rgb\([^)]*\)|color\(srgb ([^)]*)\)/g)].map(m=>luminance(m[1]?m[1].split(" ").slice(0,3).map(x=>x*255):rgb(m[0])));
   assert.ok(stops.length===3&&stops.every(bg=>(Math.max(ink,bg)+.05)/(Math.min(ink,bg)+.05)>=4.5),label+" readable inverse masthead ink "+JSON.stringify(contrast));
   if(theme==="light")assert.equal(contrast.text,contrast.parent,"The light heading must inherit the inverse masthead instead of page ink");
   assert.ok(contrast.background.includes("linear-gradient")&&contrast.opacity==="1"&&!contrast.overflows);
   assert.equal(await title.textContent(),bn?"সব শাখা ও POP":"All Branches & POPs");
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),label+" responsive overview");
   if(screenshots)await page.screenshot({path:path.join(screenshots,"branch-overview-"+label+".png"),animations:"disabled"});
   // One button adds either type; the dialog switches between them.
   await open(page,'[data-erp-style="branch-pop-add"]');assert.equal(await page.locator('dialog[open] select[name=parent] option[value="pop:1"]').count(),0,"Sub-POP needs the database update");
   await page.locator('dialog[open] .bs-tabs button').first().click();assert.equal(await page.locator('dialog[open] input[name=intent]').inputValue(),"branch");assert.equal(await matrix(page).count(),1);assert.equal(await marker(page),1);assert.deepEqual(await checked(page),[]);
   await close(page);
   await open(page,'.bp-directory tbody tr:first-child button.bp-icon-button');
   assert.deepEqual(await checked(page),["collector.edit","switch.view"]);assert.equal(await marker(page),0,"Unchanged edit does not rewrite grants");
   await matrix(page).locator('input[value="switch.view"]').uncheck();
   assert.equal(await marker(page),1);
   await matrix(page).locator('input[value="switch.view"]').check();assert.equal(await marker(page),0,"Revert change preserves previous exact policy");
   await close(page);
   await open(page,'.bp-directory tbody tr:nth-child(2) button.bp-icon-button');
   assert.equal((await checked(page)).length,16,"Absent scoped policy retains existing unrestricted default");
   assert.equal(await marker(page),0);await close(page);
   await open(page,'[data-erp-style="branch-pop-add"]');assert.equal(await matrix(page).count(),1);assert.equal(await marker(page),1);assert.deepEqual(await checked(page),[]);await close(page);
   await page.locator(".bp-tabs button").nth(1).click();
   await open(page,'.bp-directory tbody tr:first-child .bp-icon-button');
   assert.deepEqual(await checked(page),["collector.view","olt.view"],"Do not read branch rights with same numeric ID");
   assert.equal(await marker(page),0);
   assert.equal(await page.locator('dialog[open] input[name=original_revision]').inputValue(),"a".repeat(64));
   assert.equal(await matrix(page).locator(":scope > legend").textContent(),bn?"হার্ডওয়্যার অনুমতি":"Hardware permissions");
   const rect=await page.locator("dialog[open]").boundingBox();assert.ok(rect.x>=0&&rect.x+rect.width<=width+1,label+" usable editor");
   if(screenshots){
    await page.screenshot({path:path.join(screenshots,"branch-pop-edit-"+label+".png"),animations:"disabled"});
    await matrix(page).locator(":scope > legend").scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(screenshots,"branch-pop-permissions-"+label+".png"),animations:"disabled"});
   }
   await matrix(page).locator('input[value="olt.view"]').uncheck();
   assert.equal(await marker(page),1);assert.deepEqual(await checked(page),["collector.view"]);
   await page.locator('dialog[open] .bp-primary').click();
   await page.waitForFunction(()=>window.fixtureWrites.length===1);
   assert.deepEqual(await page.evaluate(()=>window.fixtureWrites[0]),{intent:"pop-update-details",scope:"1",matrix:true,rights:["collector.view"]});
   await page.locator("dialog").waitFor({state:"detached"});
   // Delete names the POP and sends only its ID.
   await open(page,'.bp-directory tbody tr:first-child .pop-actions > .bs-icon[data-tone=bad]');
   assert.equal(await matrix(page).count(),0);assert.equal(await page.locator('dialog[open] input[name=pop_id]').inputValue(),"1");
   if(screenshots)await page.screenshot({path:path.join(screenshots,"branch-pop-delete-"+label+".png"),animations:"disabled"});
   await page.locator('dialog[open] .bp-primary').click();await page.waitForFunction(()=>window.fixtureWrites.length===2);
   assert.deepEqual(await page.evaluate(()=>[window.fixtureWrites[1].intent,window.fixtureWrites[1].scope]),["pop-delete","1"]);
   await page.locator("dialog").waitFor({state:"detached"});
   await page.locator('.bp-directory tbody tr:first-child .pop-more summary').click();
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),label+" row actions fit");
   if(screenshots)await page.screenshot({path:path.join(screenshots,"branch-pop-actions-"+label+".png"),animations:"disabled"});
   await open(page,'.bp-directory tbody tr:first-child .bp-icon-button:last-child');
   assert.equal(await matrix(page).count(),0,"Assign POP is not a permission editor");
   await close(page);
   await open(page,'.bp-directory tbody tr:nth-child(2) .bp-icon-button');
   assert.equal(await matrix(page).count(),1);assert.deepEqual(await checked(page),[],"Stored empty grants remain empty, never default all");
   assert.equal(await marker(page),0);await close(page);
   await page.locator(".bp-tabs button").nth(2).click();
   await page.locator(".bp-directory .bp-panel-title .bp-small").click();
   assert.equal(await matrix(page).count(),0,"Staff scope does not show hardware matrix");await close(page);
   console.log("PASS Branch/POP overview and create/edit permission placement, exact scope, submission, contrast and grouped Settings",label);
  }finally{await finish();}
 }
 for(const [query,expected] of [["&general=off",[1,0]],["&general=custom",[1,1]],["&settings=off",[0,0]]]){
  const {page,finish}=await fixture(browser,390,"light","en",query);
  try{assert.deepEqual([await link(page,"/modules/settings").count(),await link(page,"/settings").count()],expected,query);}finally{await finish();}
 }
 const {page,finish}=await fixture(browser,390,"dark","bn","&scoped=1");
 try{
  assert.equal(await page.locator(".hardware-matrix").count(),0);
  await open(page,'.bp-directory tbody tr:first-child button.bp-icon-button');assert.equal(await matrix(page).count(),0);await close(page);
  await open(page,'[data-erp-style="branch-pop-add"]');assert.equal(await matrix(page).count(),0);await close(page);
  await page.locator(".bp-tabs button").nth(1).click();assert.equal(await page.locator(".bp-directory tbody .bp-icon-button").count(),0);
  assert.equal(await link(page,"/modules/settings").count(),0);assert.equal(await link(page,"/settings").count(),0);
  console.log("PASS custom/OFF settings and scoped staff have no hardware permissions UI");
 }finally{await finish();}
}
module.exports=run;
if(require.main===module)(async()=>{const browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_BIN||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});try{await run(browser);}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
