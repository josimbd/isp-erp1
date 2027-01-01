const assert=require("node:assert/strict");
const fs=require("node:fs");
const {build,buildSync}=require("esbuild");
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||"playwright");
// This fixture exercises the shared native settings rail with real navigation,
// not a copy of its controls. It never loads live tenant data.
async function checkExpiryDesigner(browser){
 const bundle=buildSync({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
   import {createRoot} from "react-dom/client";
   import {createMemoryRouter,RouterProvider} from "react-router";
   import {defaultTemplate} from "./app/lib/expired-portal";
   import {ExpiredPortalEditor} from "./app/components/ExpiredPortalEditor";
   const data={template:defaultTemplate(),revision:0,scope:"tenant",choices:[],requests:[],lookup:true};
   const router=createMemoryRouter([{path:"/",element:<ExpiredPortalEditor data={data}/> }]);
   createRoot(document.getElementById("app")).render(<RouterProvider router={router}/>);
 `},bundle:true,write:false,platform:"browser",jsx:"automatic",loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"production"'}}).outputFiles[0].text;
 const css=fs.readFileSync("app/styles/theme-tokens.css","utf8")+fs.readFileSync("app/components/expired-portal.css","utf8");
 for(const width of [360,390,412,1280,1440,1536])for(const mode of ["light","dark"]){
  const page=await browser.newPage({viewport:{width,height:850}});
  try{
   await page.route("**/*",r=>r.request().resourceType()==="document"?r.fulfill({contentType:"text/html",body:'<div class="j-shell" data-theme="'+mode+'"><main class="ep-work" id="app"></main></div>'}):r.abort());
   await page.goto("https://fixture.invalid/expiry");
   await page.addStyleTag({content:css});await page.addScriptTag({content:bundle});
   const preview=page.locator(".ep-sample"),title=page.locator('textarea[name="title"]');
   await title.waitFor({timeout:5000});
   await title.fill("Bill ");
   await page.locator('button[title="{due}"]').click();
   assert.equal(await title.inputValue(),"Bill {due}");
   assert.equal(await preview.locator("h1").textContent(),"Bill 500");
   await page.getByRole("button",{name:"Dark",exact:true}).click();
   assert.equal(await preview.locator(".expired-card").getAttribute("data-ep-theme"),"Dark");
   assert.equal(await preview.locator("a[href],form").count(),0);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"Expiry designer overflow "+width+" "+mode);
   await page.getByRole("button",{name:"Desktop",exact:true}).click();
   await page.getByRole("button",{name:"না চেনা গেলে",exact:true}).click();
   assert.equal(await preview.locator(".ep-lookup").count(),1);
   assert.doesNotMatch(await preview.innerText(),/DEMO-01|Bill 500/);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"Expiry preview overflow "+width+" "+mode);
  }finally{await page.close()}
 }
 console.log("PASS Expiry Portal insert, themes, responsive preview, disabled payment and unidentified customer (12 layouts)");
}

async function checkSettingsRail(browser) {
  const bundle=buildSync({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
    import React from "react";
    import {createRoot} from "react-dom/client";
    import {createMemoryRouter,RouterProvider,Outlet,useLocation} from "react-router";
    import {MasterSettingsWorkspace} from "./app/components/MasterSettingsWorkspace";
    import {UiLanguageContext} from "./app/lib/ui-language-context";
    const node=(key,routeKey,en,children=[],visible=true)=>({key,routeKey,label:{en,bn:en},children,visible,icon:"link"});
    const menu=[
      node("package","configuration-package","Package"),
      node("zone","configuration-zone","Zone"),
      node("off",null,"Hidden",[node("box","configuration-box","Box")],false),
      node("owner","settings-customizer","Customize")
    ];
    const shell={platformOwner:true,groupedSidebar:true};
    function Panel(){return <article data-test-native-panel>{useLocation().pathname}</article>}
    const router=createMemoryRouter([{id:"root",path:"/",loader:()=>shell,element:<UiLanguageContext.Provider value="en"><MasterSettingsWorkspace menu={menu} enabled><Outlet/></MasterSettingsWorkspace></UiLanguageContext.Provider>,children:[{path:"*",element:<Panel/>}]}],{initialEntries:["/configuration/package?workspace=master"]});
    createRoot(document.getElementById("app")).render(<RouterProvider router={router}/>);
  `},bundle:true,write:false,platform:"browser",jsx:"automatic",loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"production"'}}).outputFiles[0].text;
  const css=["theme-tokens","settings-workspace","master-settings-workspace","unified-search"].map(name=>fs.readFileSync("app/styles/"+name+".css","utf8")).join("\n");
  for(const [width,mode] of [[1440,"light"],[1280,"dark"],[390,"light"],[360,"dark"]]){
    const page=await browser.newPage({viewport:{width,height:850}});
    await page.route("**/*",r=>r.fulfill({contentType:"text/html",body:'<div class="j-shell" data-theme="'+mode+'"><div id="app"></div></div>'}));
    await page.goto("https://fixture.invalid/settings-rail");
    await page.addStyleTag({content:css});await page.addScriptTag({content:bundle});
    const panel=page.locator('[data-test-native-panel]'),rail=page.locator("#master-settings-menu"),toggle=page.locator(".settings-rail-toggle");
    await panel.waitFor();
    assert.equal(await panel.textContent(),"/configuration/package");
    assert.equal(await rail.locator('a[href="/configuration/box?workspace=master"],a[href="/settings/customizer?tab=menu&workspace=master"]').count(),0);
    assert.equal(await rail.locator('a[href="/configuration/package?workspace=master"]').getAttribute("aria-current"),"page");
    if(width>=1101){
      assert.equal(await rail.isVisible(),true);assert.equal(await toggle.isVisible(),false);
      const geometry=await rail.evaluate(el=>{const a=el.getBoundingClientRect(),b=el.parentElement.querySelector(".settings-rail-panel").getBoundingClientRect();return [getComputedStyle(el).position,a.right,b.left]});
      assert.equal(geometry[0],"sticky");assert.ok(geometry[1]<=geometry[2],geometry.join(","));
    }else{
      assert.equal(await rail.isVisible(),false);assert.equal(await toggle.isVisible(),true);
      await toggle.click();await rail.waitFor({state:"visible"});
      assert.equal(await toggle.getAttribute("aria-expanded"),"true");
      await rail.locator('a[href="/configuration/package?workspace=master"]').focus();await page.keyboard.press("Escape");
      await rail.waitFor({state:"hidden"});assert.equal(await toggle.evaluate(el=>el===document.activeElement),true);
      await toggle.click();
    }
    await rail.locator('a[href="/configuration/zone?workspace=master"]').click();
    await page.waitForFunction(()=>document.querySelector("[data-test-native-panel]")?.textContent==="/configuration/zone");
    assert.equal(await rail.locator('a[href="/configuration/zone?workspace=master"]').getAttribute("aria-current"),"page");
    assert.equal(await rail.isVisible(),width>=1101);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"No horizontal overflow");
    await page.close();
  }
  console.log("PASS native settings rail desktop/mobile, themes, module isolation, active route, collapse and keyboard focus");
}


async function checkPackageWorkspace(browser) {
  const os=require("node:os"),path=require("node:path"),{buildPreview}=require("./client-roster-preview.cjs");
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"package-workspace-"));
  try {
    await buildPreview(dir,{brandPages:true});
    const base="https://package.fixture/?page=configuration&category=package&menu=published&package-fixture=admin";
    for(const [width,theme] of [[1440,"light"],[390,"dark"]]){
      const page=await browser.newPage({viewport:{width,height:850}});
      const errors=[];page.on("pageerror",e=>errors.push(e.message));
      await page.route("**/*",r=>{
        const url=new URL(r.request().url());
        if(url.hostname!=="package.fixture")return r.abort();
        if(url.pathname==="/app.js")return r.fulfill({contentType:"text/javascript",body:fs.readFileSync(path.join(dir,"app.js"))});
        if(url.pathname==="/")return r.fulfill({contentType:"text/html",body:fs.readFileSync(path.join(dir,"index.html"))});
        return r.abort();
      });
      await page.goto(base+"&theme="+theme);
      const panel=page.locator('[data-erp-style="item:configuration-package"]');
      await panel.locator("table tbody tr").first().waitFor();
      assert.equal(await page.locator('[data-master-settings-workspace],.package-admin').count(),0);
      assert.equal(await panel.locator("tbody tr").count(),10);
      assert.equal(await page.locator('.j-sidebar a[href="/configuration/package"][aria-current="page"]').count(),1,"Standalone Package Manager remains its own selected sidebar route");
      if(process.env.JUPITER_MASTER_PREVIEW_DIR)await page.screenshot({path:path.join(process.env.JUPITER_MASTER_PREVIEW_DIR,"package-standalone-"+width+".png")});
      const settings=panel.getByRole("link",{name:"Client network settings & package tariffs"});
      assert.equal(await settings.getAttribute("href"),"/configuration/package?view=administration");
      await panel.getByLabel("Rows per page").selectOption("25");
      assert.equal(await panel.locator("tbody tr").count(),25);
      const box=panel.getByRole("searchbox");await box.fill("Fixture package 44");
      await panel.locator(".erp-search-button").click();
      assert.equal(await panel.locator("tbody tr").count(),1);
      assert.match(await panel.locator("tbody tr").innerText(),/Fixture package 44/);
      await panel.getByRole("button",{name:"Add Package"}).click();
      await panel.getByRole("dialog",{name:"Add Package"}).waitFor();
      await panel.getByRole("dialog",{name:"Add Package"}).getByRole("button",{name:"Close"}).click();
      assert.equal(await panel.getByRole("dialog").count(),0);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"Package table must scroll internally");
      await panel.getByRole("button",{name:"Edit",exact:true}).click();
      await panel.getByRole("dialog",{name:"Edit Package: Fixture package 44"}).waitFor();
      await panel.getByRole("dialog").getByRole("button",{name:"Close",exact:true}).click();
      assert.equal(await panel.getByRole("dialog").count(),0);
      await page.goto(base+"&theme="+theme+"&view=administration&workspace=master");
      await panel.locator(".package-admin").waitFor();
      assert.equal(await panel.getByRole("button",{name:"Save network policy"}).count(),1);
      assert.equal(await panel.getByRole("button",{name:"Save merchant flow"}).count(),1);
      assert.equal(await panel.getByRole("button",{name:"Add Package"}).count(),0);
      assert.equal(await panel.getByRole("link",{name:"Back to packages"}).getAttribute("href"),"/configuration/package?workspace=master");
      await page.goto(base.replace("package-fixture=admin","package-fixture=scoped")+"&theme="+theme);
      await panel.locator("table tbody tr").first().waitFor();
      assert.equal(await panel.getByRole("link",{name:"Client network settings & package tariffs"}).count(),0);
      assert.equal(await page.locator('[data-master-settings-workspace],.package-admin').count(),0);
      assert.deepEqual(errors,[]);
      await page.close();
    }
    console.log("PASS real Package Manager shell desktop/mobile, standalone list search/pagination and add modal; authorized network/tariff/merchant settings remain separately reachable; scoped staff no settings link.");
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
}

async function checkStudioOrdinaryPages(browser) {
  const bundle=buildSync({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
    import React from "react";
    import {createRoot} from "react-dom/client";
    import {createMemoryRouter,RouterProvider,Outlet,useLocation} from "react-router";
    import {StudioWorkspace,useLocalSettingsControls} from "./app/components/StudioWorkspace";
    import {StudioShell} from "./app/components/StudioShell";
    import {UiLanguageContext} from "./app/lib/ui-language-context";
    const search=new URLSearchParams(location.search),role=search.get("role")||"owner",language=search.get("language")||"en";
    const paths=["/configuration/package","/configuration/zone","/configuration/box","/customers","/billing/list","/network/devices","/modules/mikrotik"];
    const data={platformOwner:role==="owner",delegatedStudio:false,sessionRole:role==="owner"?"super_admin":role==="tenant"?"admin":"staff",
      sessionPermissions:role==="owner"?["*"]:role==="tenant"?["roles.manage","settings.appearance.manage"]:["customers.view","billing.view","network.view"],
      studioPages:role==="owner"?Array.from({length:120},(_,i)=>({id:"/fixture-catalog/"+i,en:"Fixture route "+i,bn:"পরীক্ষা পাতা "+i})):[],
      studioTools:paths.map((href,i)=>({id:"tool-"+i,href,en:"Native tool "+i,bn:"স্থানীয় টুল "+i,groups:[href],preview:!href.startsWith("/configuration/"),permission:null}))};
    const labels={"/configuration/package":"Package Manager","/configuration/zone":"Zone","/configuration/box":"Box","/customers":"Client List","/billing/list":"Billing List","/network/devices":"Network Devices","/modules/mikrotik":"MikroTik"};
    function NativePage(){const {pathname}=useLocation(),configured=useLocalSettingsControls();return <article data-test-native-page={pathname} data-configuring={String(configured)}><h1>{labels[pathname]}</h1><p>Existing native data and controls</p><table><thead><tr><th>Code</th><th>Name</th></tr></thead><tbody><tr><td>1</td><td>Fixture record</td></tr></tbody></table><input aria-label="Unsaved form" defaultValue="Keep native value"/></article>}
    function ExplicitStudio(){return data.platformOwner?<StudioShell active="field"><section data-explicit-studio><h2>Inspector tools</h2><select aria-label="Select a page"><option value="/customers">Clients</option><option value="/billing/list">Billing</option></select></section></StudioShell>:<p role="alert" data-studio-denied>Not authorized</p>}
    const router=createMemoryRouter([{id:"root",path:"/",loader:()=>data,element:<UiLanguageContext.Provider value={language}><StudioWorkspace tools={data.studioTools} canAppearance={role!=="staff"}><Outlet/></StudioWorkspace></UiLanguageContext.Provider>,children:[{path:"settings/nocode-studio",element:<ExplicitStudio/>},{path:"*",element:<NativePage/>}]}],{initialEntries:[search.get("path")||"/configuration/package"]});
    createRoot(document.getElementById("app")).render(<RouterProvider router={router}/>);
  `},bundle:true,write:false,platform:"browser",jsx:"automatic",loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"production"'}}).outputFiles[0].text;
  const css=fs.readFileSync("app/styles/studio-shell.css","utf8");
  const oldHeaderCSS=".studio-native-nav{display:flex;flex-wrap:wrap;align-items:center;gap:.75rem;padding:.75rem;margin-block-end:.75rem;border:1px solid #ccd5dc;border-radius:12px}.studio-native-nav nav{display:flex;flex-wrap:wrap;gap:.65rem}.studio-native-nav label,.studio-native-nav select{min-width:0;max-width:100%}.studio-native-nav label{display:grid;gap:.25rem}";
  const routes=["/configuration/package","/configuration/zone","/configuration/box","/customers","/billing/list","/network/devices","/modules/mikrotik"];
  for(const [role,width,language,theme] of [["owner",1440,"en","light"],["owner",360,"bn","dark"],["tenant",1440,"bn","dark"],["staff",360,"en","light"]]){
    const page=await browser.newPage({viewport:{width,height:850}}),errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.route("**/*",r=>new URL(r.request().url()).hostname==="studio.fixture"?r.fulfill({contentType:"text/html",body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="app"></div>'}):r.abort());
    const go=async target=>{
      await page.goto("https://studio.fixture/?"+new URLSearchParams({path:target,role,language}));
      await page.addStyleTag({content:css+oldHeaderCSS+"body{font:16px Arial,sans-serif;margin:16px;background:"+(theme==="dark"?"#172235;color:#f2f5f8":"#f3f6fb;color:#172235")+";--bg-surface:white;--surface-border:#ccd5dc;--color-text-main:#172235;--radius-card:12px}table{border-collapse:collapse}td,th{border:1px solid #ccd5dc;padding:9px}article{padding:16px;border:1px solid #ccd5dc;border-radius:12px}"});
      await page.addScriptTag({content:bundle});
    };
    for(const target of routes){
      if(role==="staff"&&target.startsWith("/configuration/"))continue;
      await go(target);
      const native=page.locator("[data-test-native-page]");
      await native.waitFor();
      if(role==="owner"&&target==="/configuration/package"&&process.env.JUPITER_STUDIO_PREVIEW_DIR)
        await page.screenshot({path:require("node:path").join(process.env.JUPITER_STUDIO_PREVIEW_DIR,"studio-package-"+width+".png")});
      assert.equal(await native.getAttribute("data-test-native-page"),target);
      assert.equal(await native.getAttribute("data-configuring"),"false");
      assert.equal(await native.getByLabel("Unsaved form").inputValue(),"Keep native value");
      assert.equal(await page.locator('.studio-native-nav,[data-erp-style="studio-page-settings"],[data-studio-workspace="native"]').count(),0,role+" "+target+" native Studio chrome");
      assert.equal(await page.locator('option[value^="/fixture-catalog/"]').count(),0,role+" "+target+" route catalog leakage");
      assert.equal(await page.locator('a[href^="/settings/nocode-studio?tab=inspect&surface="]').count(),0);
    }
    if(role==="owner"){
      await go("/billing/list?studio=configure&surface=%2Fbilling%2Flist");
      await page.locator("[data-test-native-page]").waitFor();
      assert.equal(await page.locator("[data-configuring]").getAttribute("data-configuring"),"true","Native explicit configuration workflow remains available");
      assert.equal(await page.locator(".studio-native-nav").count(),0);
      await go("/settings/nocode-studio");
      await page.locator("[data-explicit-studio]").waitFor();
      assert.equal(await page.locator(".studio-shell").count(),1);
      assert.equal(await page.getByLabel("Select a page").count(),1);
    }else{
      await go("/settings/nocode-studio");
      await page.locator("[data-studio-denied]").waitFor();
      assert.equal(await page.locator(".studio-shell,select").count(),0);
    }
    assert.deepEqual(errors,[]);await page.close();
  }
  console.log("PASS real StudioWorkspace owner/tenant/staff path routing, native controls, EN/BN desktop/mobile without global Studio bar or route catalog; explicit Studio retained.");
}

(async()=>{
 const js=(await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
  import {createRoot} from "react-dom/client";
  import {createMemoryRouter,RouterProvider,Link} from "react-router";
  import {MasterSettingsWorkspace} from "./app/components/MasterSettingsWorkspace";
  import {UiLanguageContext} from "./app/lib/ui-language-context";
  import PayBillSetup from "./app/routes/settings.payments.bkash-paybill-v14";
  const node=(routeKey,en,bn)=>({key:routeKey,routeKey,label:{en,bn},visible:true,children:[],icon:"link"});
  const menu=[
   node("security-activity","Security Activity","নিরাপত্তা"),
   node("configuration-zone","Zone","জোন"),node("settings-payments","Payment Gateways","পেমেন্ট গেটওয়ে"),node("settings-invoice-brand","Invoice Branding","ইনভয়েস"),
   node("settings-software-subscription","Software Subscription","সাবস্ক্রিপশন"),
   node("settings","General Settings","সাধারণ সেটিংস"),node("settings-network-connectors","Network & Connectors","নেটওয়ার্ক"),
   node("settings-mobile-presentation","Mobile app settings","মোবাইল অ্যাপ"),
   node("modules-sms","SMS Service","এসএমএস"),node("settings-customizer","Menu Organizer","মেনু"),
   node("settings-list-layout-clients","Client List Settings","গ্রাহক তালিকার সেটিংস"),
  ];
  const platformOwner=location.search.includes("owner");
  const data={platformOwner,paymentTabs:{payments:true,mfs:!location.search.includes("off"),settlements:true},hiddenMenuPaths:["/modules/sms"],sessionPermissions:["*"],tenantStudioTools:true};
  const wrap=child=><UiLanguageContext.Provider value={location.search.includes("bn")?"bn":"en"}><MasterSettingsWorkspace menu={menu} enabled>{child}</MasterSettingsWorkspace></UiLanguageContext.Provider>;
  const router=createMemoryRouter([{id:"root",path:"/settings/master",loader:()=>data,element:wrap(<p>Native page <Link to="/payments/bkash-paybill-v14">Open Payments fixture</Link></p>)},{id:"paybill-setup",path:"/payments/bkash-paybill-v14",loader:()=>({}),element:<UiLanguageContext.Provider value="en"><PayBillSetup/></UiLanguageContext.Provider>}],{initialEntries:["/settings/master"]});
  createRoot(document.querySelector("#app")).render(<RouterProvider router={router}/>);
 `},bundle:true,write:false,jsx:"automatic",platform:"browser",loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"production"'},plugins:[{
  name:"fixture-server-imports",setup(build){
    const stubs={"auth.server":"getStaffSession","payment-settings-access.server":"settingsTabAccess","installation-identity.server":"installationTenant","bkash-paybill-v14.server":"bkashV14ReviewQueue"};
    build.onResolve({filter:/\.server$/},args=>({path:args.path.split("/").pop(),namespace:"fixture-server"}));
    build.onLoad({filter:/.*/,namespace:"fixture-server"},args=>({contents:`export const ${stubs[args.path]}=()=>{throw new Error("Server code called by view fixture")}`}));
  }
 }]})).outputFiles[0].text;
 const css=["settings-workspace","master-settings-workspace"].map(name=>fs.readFileSync("app/styles/"+name+".css","utf8")).join("\n");
 const font=(file)=>fs.readFileSync("public/fonts/appearance/"+file).toString("base64");
 const fixtureFonts=`@font-face{font-family:FixtureLatin;src:url(data:font/woff2;base64,${font("plus-jakarta-sans-latin-wght-normal.woff2")})}
 @font-face{font-family:FixtureBangla;src:url(data:font/woff2;base64,${font("noto-sans-bengali-bengali-wght-normal.woff2")})}
 html,button,input{font-family:FixtureLatin,FixtureBangla,sans-serif;line-height:1.4}`;
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BINARY||undefined,headless:true,args:["--no-sandbox","--disable-dev-shm-usage"]});
 try{
  await checkStudioOrdinaryPages(browser);
  if(process.argv.includes("--studio-navigation-only"))return;
  await checkSettingsRail(browser);
  await checkPackageWorkspace(browser);
  await checkExpiryDesigner(browser);
  for(const [role,width,language] of [["tenant-off",390,"bn"],["tenant",390,"bn"],["owner",1440,"en"]]){
   const page=await browser.newPage({viewport:{width,height:800}});
   page.setDefaultTimeout(5000);
   page.on("pageerror",error=>{console.error("Browser fixture:",error.message);});
   await page.route("https://settings.fixture/**",r=>r.fulfill({contentType:"text/html",body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="app"></div>'}));
   await page.route("https://settings.fixture/api/bkash-paybill-v14/settings",r=>r.fulfill({json:{success:true,configured:false,ready:true,enabled:false,ingress:false}}));
   await page.goto("https://settings.fixture/?"+role+"-"+language);
   await page.addStyleTag({content:css+fixtureFonts});
   await page.addScriptTag({content:js});
   const headings=page.locator(".master-workspace-group h2");
   await headings.first().waitFor({state:"attached"});
   await page.evaluate(()=>document.fonts.ready);
   assert.equal(await headings.count(),6);
   assert.deepEqual((await headings.allTextContents()).map(s=>s.slice(0,2)),["1.","2.","3.","4.","5.","6."]);
   assert.equal(await page.locator('a[href="/settings/software-subscription"]').count(),role==="owner"?1:0);
   assert.equal(await page.locator('a[href="/settings/mobile-presentation?workspace=master"],a[href="/modules/sms?workspace=master"]').count(),0);
   assert.equal(await page.locator('#master-settings-menu a[href^="/settings/payments"], #master-settings-menu a[href^="/payments"]').count(),0);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   if(role!=="tenant-off"){
    await page.getByRole("link",{name:"Open Payments fixture"}).click();
    await page.getByRole("heading",{name:"bKash PayBill Outbound API"}).waitFor({state:"attached"});
    for(const field of ["UserName","Password","keyValue"])await page.getByLabel(field,{exact:true}).waitFor({state:"visible"});
    assert.equal(await page.getByRole("button",{name:"Reveal Keys",exact:true}).count(),0);
    assert.equal(await page.locator("#master-settings-menu").count(),0);
   }
   await page.close();
  }
  console.log("PASS Chromium Master Settings EN/BN groups, standalone Payments navigation and correct v1.4 setup form.");
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
