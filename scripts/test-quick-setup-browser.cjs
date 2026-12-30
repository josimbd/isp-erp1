const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const evidence="artifacts/client-roster",manifestPath="artifacts/client-roster-sha256.txt";
assert.equal(process.env.ERP_BROWSER_EVIDENCE_DIR||evidence,evidence);
assert.equal(process.env.ERP_BROWSER_EVIDENCE_MANIFEST||manifestPath,manifestPath);
if(process.env.SCREENSHOT_DIR)assert.equal(path.resolve(process.env.SCREENSHOT_DIR),path.resolve(evidence));
fs.mkdirSync(evidence,{recursive:true});
assert.ok(!fs.lstatSync("artifacts").isSymbolicLink()&&!fs.lstatSync(evidence).isSymbolicLink());
assert.equal(fs.realpathSync(evidence),path.join(fs.realpathSync("."),evidence));
const metrics={captures:[],failures:[]};
const {buildSync}=require("esbuild");
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||"playwright");
const bundle=buildSync({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
 import React from "react";
 import {createRoot} from "react-dom/client";
 import {createMemoryRouter,RouterProvider,redirect} from "react-router";
 import {UiLanguageContext} from "./app/lib/ui-language-context";
 import QuickSetupWizard from "./app/components/QuickSetupWizard";
 const fixture={state:"pending",expected:null,brand:{companyName:"Fixture ISP",helpline:"",address:"",logoAsset:null,revision:1},canUpload:true,brandAllowed:true,routerAllowed:true,routerPresent:false,packageAllowed:true,paymentAllowed:true,relayAllowed:true,ready:{brand:false,router:false,package:false},step:1};
 let current={...fixture};
 const router=createMemoryRouter([{path:"/",element:<h1>Dashboard fixture</h1>},
 {path:"/settings/quick-setup",loader:()=>current,element:<QuickSetupWizard/>,action:async({request})=>{const f=await request.formData();window.lastWizardIntent=f.get("intent");return redirect("/");}},
 {path:"/configuration/package",action:async({request})=>{const f=await request.formData();window.lastPackage=[f.get("name"),f.get("speed_mbps"),f.get("price"),f.get("duration_days"),f.get("intent")];current={...current,step:4,ready:{brand:true,router:true,package:true}};return {ok:true}}}],{initialEntries:["/settings/quick-setup"]});
 window.stage=(step,patch={})=>{current={...fixture,step,ready:{brand:step>1,router:step>2,package:step>3},...patch};return router.navigate("/settings/quick-setup?step="+step)};
 createRoot(document.getElementById("app")).render(<UiLanguageContext.Provider value={new URL(location.href).searchParams.get("language")||"en"}><RouterProvider router={router}/></UiLanguageContext.Provider>);
`},bundle:true,platform:"browser",jsx:"automatic",write:false,loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"production"'}}).outputFiles[0].text;
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_BIN||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
 try{
  for(const theme of ["light","dark"])for(const width of [360,1280]){
   const dark=theme==="dark",page=await browser.newPage({viewport:{width,height:900}}),errors=[];
   const screenshot=`quick-setup-${width}-${theme}.png`,language=dark?"bn":"en";
   try{
   page.on("pageerror",err=>errors.push(err.message));
   let routerRequests=0;
   await page.route("**/*",async route=>{
    const req=route.request(),url=new URL(req.url());
    assert.equal(url.hostname,"fixture.invalid");
    if(url.pathname==="/api/mikrotik/routers"){
     routerRequests++;assert.equal(req.method(),"POST");
     assert.match(req.postData(),/name="op"\r\n\r\nsave-test/);assert.match(req.postData(),/name="quick_setup"\r\n\r\n1/);
     await route.fulfill({status:200,contentType:"application/json",body:'{"success":true}'});return;
    }
    assert.equal(url.pathname,"/fixture");
    await route.fulfill({contentType:"text/html",body:'<!doctype html><html data-theme="'+theme+'"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="app"></div></body></html>'});
   });
   await page.goto("https://fixture.invalid/fixture?language="+(dark?"bn":"en"));
   await page.addStyleTag({content:fs.readFileSync("app/styles/quick-setup.css","utf8")+"\nbody{margin:0;font-family:system-ui;color:"+(dark?"#e5edf7":"#182c40")+";background:"+(dark?"#101b2b":"#f3f6fa")+";--erp-text:currentColor;--erp-card:"+(dark?"#172639":"#fff")+";--erp-background:"+(dark?"#101b2b":"#f3f6fa")+";--erp-border:"+(dark?"#34475e":"#dce5ee")+";--erp-primary:#0088cc;--erp-buttonText:#fff}"});
   await page.evaluate(language=>localStorage.setItem("jupiter-ui-language",language),dark?"bn":"en");
   await page.addScriptTag({content:bundle});
   await page.locator(".quick-setup").waitFor();
   assert.equal(await page.locator(".quick-setup h1").innerText(),dark?"আইএসপি দ্রুত সেটআপ":"ISP Quick Setup Wizard");
   const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"no horizontal overflow");
   const stage=async(n,patch={})=>{await page.evaluate(({n,patch})=>window.stage(n,patch),{n,patch});await page.locator(`.quick-setup-steps li:nth-child(${n})[aria-current=step]`).waitFor();await fits();};
   await fits();
   assert.equal(await page.locator('input[name="companyName"]').inputValue(),"Fixture ISP");
   assert.equal(await page.locator('input[name="logo"]').count(),1);
   await page.screenshot({path:path.join(evidence,screenshot),fullPage:true});
   await stage(2);
   for(const f of ["host","port","password"])assert.equal(await page.locator(`input[name="${f}"]`).inputValue(),"");
   for(const [k,v] of Object.entries({name:"Fixture",host:"router.fixture.invalid",port:"12345",username:"fixture",password:crypto.randomUUID(),timeoutSeconds:"9"}))
    await page.locator(`input[name="${k}"]`).fill(v);
   await page.locator('form:has(input[name="op"]) button[type="submit"]').click();
   await page.waitForFunction(()=>document.querySelector('input[name="password"]')?.value==="");
   assert.equal(routerRequests,1);
   await stage(2,{routerPresent:true});assert.equal(await page.locator('input[name="password"]').count(),0,"no overwrite form for saved routers");
   await stage(2,{routerAllowed:false});assert.equal(await page.locator('a[href="/modules/mikrotik"]').count(),0);
   await stage(3);
   for(const [k,v] of Object.entries({name:"Fixture package",speed_mbps:"30",price:"500",duration_days:"30"}))await page.locator(`input[name="${k}"]`).fill(v);
   await page.locator('form:has(input[name="intent"][value="create"]) button[type="submit"]').click();
   await page.waitForFunction(()=>window.lastPackage?.length===5);
   assert.deepEqual(await page.evaluate(()=>window.lastPackage),["Fixture package","30","500","30","create"]);
   await stage(4,{paymentAllowed:false,relayAllowed:false});
   assert.equal(await page.locator('a[href="/settings/payments"],a[href="/settings/network-connectors"]').count(),0);
   await page.locator('button[value="skip-integrations"]').click();
   await page.getByText("Dashboard fixture").waitFor();
   assert.equal(await page.evaluate(()=>window.lastWizardIntent),"skip-integrations");
   assert.deepEqual(errors,[]);
   metrics.captures.push({width,theme,language,screenshot,status:"pass",routerProtected:true,packageCreated:true,optionalSkipped:true});
   }catch(error){metrics.failures.push({width,theme,message:String(error.message).slice(0,200)});await page.screenshot({path:path.join(evidence,`quick-setup-${width}-${theme}-failed.png`)}).catch(()=>{});throw error;}
   finally{await page.close();}
  }
  console.log("PASS Chromium quick setup: 360/1280 light/dark, blank endpoint inputs, native mock API path, password cleared, existing router and disabled links hidden, package and skip steps");
 }finally{await browser.close();fs.writeFileSync(path.join(evidence,"quick-setup-metrics.json"),JSON.stringify(metrics,null,2)+"\n");}
})().catch(e=>{console.error(e);process.exitCode=1;});
