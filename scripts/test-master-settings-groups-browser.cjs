const assert=require("node:assert/strict");
const fs=require("node:fs");
const {build}=require("esbuild");
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||"playwright");
(async()=>{
 const js=(await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
  import {createRoot} from "react-dom/client";
  import {createMemoryRouter,RouterProvider} from "react-router";
  import {MasterSettingsWorkspace} from "./app/components/MasterSettingsWorkspace";
  import {UiLanguageContext} from "./app/lib/ui-language-context";
  import PayBillSetup from "./app/routes/settings.payments.bkash-paybill-v14";
  const node=(routeKey,en,bn)=>({key:routeKey,routeKey,label:{en,bn},visible:true,children:[],icon:"link"});
  const menu=[
   node("security-activity","Security Activity","নিরাপত্তা"),
   node("configuration-zone","Zone","জোন"),node("settings-payments","Payment Gateways","পেমেন্ট গেটওয়ে"),
   node("settings-software-subscription","Software Subscription","সাবস্ক্রিপশন"),
   node("settings","General Settings","সাধারণ সেটিংস"),node("settings-network-connectors","Network & Connectors","নেটওয়ার্ক"),
   node("settings-mobile-presentation","Mobile app settings","মোবাইল অ্যাপ"),
   node("modules-sms","SMS Service","এসএমএস"),node("settings-customizer","Menu Organizer","মেনু"),
   node("settings-list-layout-clients","Client List Settings","গ্রাহক তালিকার সেটিংস"),
  ];
  const platformOwner=location.search.includes("owner");
  const data={platformOwner,paymentTabs:{payments:true,mfs:!location.search.includes("off"),settlements:true},hiddenMenuPaths:["/modules/sms"],sessionPermissions:["*"],tenantStudioTools:true};
  const wrap=child=><UiLanguageContext.Provider value={location.search.includes("bn")?"bn":"en"}><MasterSettingsWorkspace menu={menu} enabled>{child}</MasterSettingsWorkspace></UiLanguageContext.Provider>;
  const router=createMemoryRouter([{id:"root",path:"/settings/master",loader:()=>data,element:wrap(<p>Native page</p>)},{id:"paybill-setup",path:"/settings/payments/bkash-paybill-v14",loader:()=>({}),element:wrap(<PayBillSetup/>)}],{initialEntries:["/settings/master"]});
  createRoot(document.querySelector("#app")).render(<RouterProvider router={router}/>);
 `},bundle:true,write:false,jsx:"automatic",platform:"browser",loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"production"'},plugins:[{
  name:"fixture-server-imports",setup(build){
    const stubs={"auth.server":"getStaffSession","payment-settings-access.server":"settingsTabAccess","installation-identity.server":"installationTenant","bkash-paybill-v14.server":"bkashV14ReviewQueue"};
    build.onResolve({filter:/\.server$/},args=>({path:args.path.split("/").pop(),namespace:"fixture-server"}));
    build.onLoad({filter:/.*/,namespace:"fixture-server"},args=>({contents:`export const ${stubs[args.path]}=()=>{throw new Error("Server code called by view fixture")}`}));
  }
 }]})).outputFiles[0].text;
 const css=fs.readFileSync("app/styles/master-settings-workspace.css","utf8");
 const font=(file)=>fs.readFileSync("public/fonts/appearance/"+file).toString("base64");
 const fixtureFonts=`@font-face{font-family:FixtureLatin;src:url(data:font/woff2;base64,${font("plus-jakarta-sans-latin-wght-normal.woff2")})}
 @font-face{font-family:FixtureBangla;src:url(data:font/woff2;base64,${font("noto-sans-bengali-bengali-wght-normal.woff2")})}
 html,button,input{font-family:FixtureLatin,FixtureBangla,sans-serif;line-height:1.4}`;
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BINARY||undefined,headless:true,args:["--no-sandbox","--disable-dev-shm-usage"]});
 try{
  for(const [role,width,language] of [["tenant-off",390,"bn"],["tenant",390,"bn"],["owner",1440,"en"]]){
   const page=await browser.newPage({viewport:{width,height:800}});
   page.setDefaultTimeout(5000);
   page.on("pageerror",error=>{console.error("Browser fixture:",error.message);});
   await page.route("https://settings.fixture/**",r=>r.fulfill({contentType:"text/html",body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="app"></div>'}));
   await page.route("https://settings.fixture/api/bkash-paybill-v14/settings",r=>r.fulfill({json:{success:true,configured:false,ready:true}}));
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
   assert.equal(await page.locator('a[href="/network/collector/ubuntu?view=inspector&controls=qa-receipt"]').count(),role==="owner"?1:0,"QA entry is owner-only");
   const setup=page.locator('a[href="/settings/payments/bkash-paybill-v14"]');
   assert.equal(await setup.count(),role==="tenant-off"?0:1);
   const search=page.locator('#master-settings-menu input[type="search"], #master-settings-menu input[type="text"]').first();
   for(const term of ["Outbound API","Pay Bill","বিকাশ পে বিল"]){
    await search.evaluate((input,value)=>{
     Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,value);
     input.dispatchEvent(new Event("input",{bubbles:true}));
     input.dispatchEvent(new Event("change",{bubbles:true}));
    },term);
    await page.locator("#master-settings-menu button").first().evaluate(button=>button.click());
    if(role==="tenant-off"){
     await page.locator("#master-settings-menu [role=status]").waitFor({state:"attached"});
     assert.equal(await setup.count(),0);
    }else{
     await page.waitForFunction(()=>document.querySelectorAll(".master-workspace-group h2").length===1,null,{timeout:5000});
     assert.equal(await setup.count(),1);
    }
   }
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   if(role!=="tenant-off"){
    await setup.click();
    await page.getByRole("heading",{name:"bKash PayBill Outbound API"}).waitFor({state:"attached"});
    for(const field of ["UserName","Password","keyValue"])await page.getByLabel(field,{exact:true}).waitFor({state:"visible"});
    assert.equal(await page.getByRole("button",{name:"Reveal Keys",exact:true}).count(),0);
   }
   await page.close();
  }
  console.log("PASS Chromium Master Settings EN/BN groups, OFF isolation, search aliases and correct v1.4 setup form.");
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
