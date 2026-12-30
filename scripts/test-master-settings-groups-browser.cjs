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
    const router=createMemoryRouter([{id:"root",path:"/",loader:()=>shell,element:<UiLanguageContext.Provider value="en"><MasterSettingsWorkspace menu={menu} enabled><Outlet/></MasterSettingsWorkspace></UiLanguageContext.Provider>,children:[{path:"*",element:<Panel/>}]}],{initialEntries:["/configuration/package"]});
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
    assert.equal(await rail.locator('a[href="/configuration/box"],a[href="/settings/customizer?tab=menu"]').count(),0);
    assert.equal(await rail.locator('a[href="/configuration/package"]').getAttribute("aria-current"),"page");
    if(width>=1101){
      assert.equal(await rail.isVisible(),true);assert.equal(await toggle.isVisible(),false);
      const geometry=await rail.evaluate(el=>{const a=el.getBoundingClientRect(),b=el.parentElement.querySelector(".settings-rail-panel").getBoundingClientRect();return [getComputedStyle(el).position,a.right,b.left]});
      assert.equal(geometry[0],"sticky");assert.ok(geometry[1]<=geometry[2],geometry.join(","));
    }else{
      assert.equal(await rail.isVisible(),false);assert.equal(await toggle.isVisible(),true);
      await toggle.click();await rail.waitFor({state:"visible"});
      assert.equal(await toggle.getAttribute("aria-expanded"),"true");
      await rail.locator('a[href="/configuration/package"]').focus();await page.keyboard.press("Escape");
      await rail.waitFor({state:"hidden"});assert.equal(await toggle.evaluate(el=>el===document.activeElement),true);
      await toggle.click();
    }
    await rail.locator('a[href="/configuration/zone"]').click();
    await page.waitForFunction(()=>document.querySelector("[data-test-native-panel]")?.textContent==="/configuration/zone");
    assert.equal(await rail.locator('a[href="/configuration/zone"]').getAttribute("aria-current"),"page");
    assert.equal(await rail.isVisible(),width>=1101);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"No horizontal overflow");
    await page.close();
  }
  console.log("PASS native settings rail desktop/mobile, themes, module isolation, active route, collapse and keyboard focus");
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
  await checkSettingsRail(browser);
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
   assert.equal(await page.locator('a[href="/settings/mobile-presentation"],a[href="/modules/sms"]').count(),0);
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
