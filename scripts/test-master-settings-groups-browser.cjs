const assert=require("node:assert/strict");
const fs=require("node:fs");
const {buildSync}=require("esbuild");
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||"playwright");
(async()=>{
 const js=buildSync({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
  import {createRoot} from "react-dom/client";
  import {createMemoryRouter,RouterProvider} from "react-router";
  import {MasterSettingsWorkspace} from "./app/components/MasterSettingsWorkspace";
  import {UiLanguageContext} from "./app/lib/ui-language-context";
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
  const data={platformOwner,paymentTabs:{payments:true,mfs:true,settlements:true},hiddenMenuPaths:["/modules/sms"],sessionPermissions:["*"],tenantStudioTools:true};
  const router=createMemoryRouter([{id:"root",path:"/settings/master",loader:()=>data,element:<UiLanguageContext.Provider value={location.search.includes("bn")?"bn":"en"}><MasterSettingsWorkspace menu={menu} enabled><p>Native page</p></MasterSettingsWorkspace></UiLanguageContext.Provider>}],{initialEntries:["/settings/master"]});
  createRoot(document.querySelector("#app")).render(<RouterProvider router={router}/>);
 `},bundle:true,write:false,jsx:"automatic",platform:"browser",loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"production"'}}).outputFiles[0].text;
 const css=fs.readFileSync("app/styles/master-settings-workspace.css","utf8");
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BINARY||undefined,headless:true,args:["--no-sandbox","--disable-dev-shm-usage"]});
 try{
  for(const [role,width,language] of [["tenant",390,"bn"],["owner",1440,"en"]]){
   const page=await browser.newPage({viewport:{width,height:800}});
   await page.route("https://settings.fixture/**",r=>r.fulfill({contentType:"text/html",body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="app"></div>'}));
   await page.goto("https://settings.fixture/?"+role+"-"+language);
   await page.addStyleTag({content:css});
   await page.addScriptTag({content:js});
   const headings=page.locator(".master-workspace-group h2");
   await headings.first().waitFor({state:"attached"});
   assert.equal(await headings.count(),6);
   assert.deepEqual((await headings.allTextContents()).map(s=>s.slice(0,2)),["1.","2.","3.","4.","5.","6."]);
   assert.equal(await page.locator('a[href="/settings/software-subscription"]').count(),role==="owner"?1:0);
   assert.equal(await page.locator('a[href="/settings/mobile-presentation"],a[href="/modules/sms"]').count(),0);
   assert.equal(await page.locator('a[href="/settings/payments/bkash-paybill-v14"]').count(),1);
   const search=page.locator('#master-settings-menu input[type="search"], #master-settings-menu input[type="text"]').first();
   await search.evaluate(input=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,"PayBill");
    input.dispatchEvent(new Event("input",{bubbles:true}));
    input.dispatchEvent(new Event("change",{bubbles:true}));
   });
   await page.locator("#master-settings-menu button").first().evaluate(button=>button.click());
   await page.waitForFunction(()=>document.querySelectorAll(".master-workspace-group h2").length===1);
   assert.equal(await headings.count(),1);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   await page.close();
  }
  console.log("PASS Chromium Master Settings EN/BN role views, ordered groups, no hidden controls, search and mobile width.");
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
