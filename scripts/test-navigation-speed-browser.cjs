const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const evidence="artifacts/client-roster",manifestPath="artifacts/client-roster-sha256.txt";
assert.equal(process.env.ERP_BROWSER_EVIDENCE_DIR||evidence,evidence);
assert.equal(process.env.ERP_BROWSER_EVIDENCE_MANIFEST||manifestPath,manifestPath);
fs.mkdirSync(evidence,{recursive:true});
assert.ok(!fs.lstatSync("artifacts").isSymbolicLink()&&!fs.lstatSync(evidence).isSymbolicLink());
assert.equal(fs.realpathSync(evidence),path.join(fs.realpathSync("."),evidence));
const metrics={captures:[],failures:[],saveDataDenied:false};
const {buildSync}=require("esbuild");
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||"playwright");
const bundle=buildSync({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
import React from "react";
import {createRoot} from "react-dom/client";
import {createMemoryRouter,Link,Outlet,RouterProvider,UNSAFE_FrameworkContext} from "react-router";
import {NavigationIntentWarmup} from "./app/components/NavigationIntentWarmup";
window.routeLoadCalls=0;
const manifest={routes:{
  clients:{module:"/assets/clients-abcdef12.js",imports:["/assets/shared-abcdef12.js","/api/customers"]},
  billing:{module:"/assets/billing-abcdef12.js",imports:["/assets/shared-abcdef12.js"]},
  api:{module:"/api/billing"},hidden:{module:"/assets/hidden-abcdef12.js"},
}};
function Shell(){return <>
  <UNSAFE_FrameworkContext.Provider value={{manifest}}><NavigationIntentWarmup enabled={true}/></UNSAFE_FrameworkContext.Provider>
  <aside id="staff-sidebar"><nav>
    <Link id="clients" to="/customers">Clients</Link>
    <Link id="billing" to="/billing/list">Billing</Link>
    <a id="api" href="/api/billing">API</a>
    <a id="outside" href="https://external.invalid/customers">External</a>
    <a id="newtab" target="_blank" href="/billing/list">Open new tab</a>
    <Link id="hidden" to="/hidden" style={{visibility:"hidden"}}>Hidden menu</Link>
  </nav></aside><Outlet/>
</>}
const router=createMemoryRouter([{id:"root",path:"/",element:<Shell/>,children:[
  {index:true,element:<div id="home">Dashboard</div>},
  {id:"clients",path:"customers",loader:()=>{window.routeLoadCalls++;return null;},element:<div id="destination">Clients fresh</div>},
  {id:"billing",path:"billing/list",loader:()=>{window.routeLoadCalls++;return null;},element:<div>Billing fresh</div>},
  {id:"api",path:"api/billing",loader:()=>{window.routeLoadCalls++;return null;},element:<div>API</div>},
  {id:"hidden",path:"hidden",loader:()=>{window.routeLoadCalls++;return null;},element:<div>Hidden</div>}
]}],{initialEntries:["/"]});
createRoot(document.getElementById("app")).render(<RouterProvider router={router}/>);
`},bundle:true,write:false,platform:"browser",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'}}).outputFiles[0].text;
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_BIN||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
 try{
  for(const options of [{viewport:{width:1440,height:900},colorScheme:"light"},{viewport:{width:360,height:800},colorScheme:"dark"}]){
   const page=await browser.newPage(options),requests=[],errors=[];
   const name=options.viewport.width===1440?"desktop-light":"mobile-dark",screenshot=`navigation-review-${name}.png`;
   try{
   page.on("pageerror",error=>errors.push(error.message));
   await page.route("**/*",route=>{
    const url=new URL(route.request().url());requests.push(url.pathname);
    if(url.origin!=="https://fixture.invalid")throw Error("Unexpected external request");
    return url.pathname.startsWith("/assets/")?route.fulfill({contentType:"application/javascript",body:"window.executedPreload=true"}):
      route.fulfill({contentType:"text/html",body:"<!doctype html><html><body><div id='app'></div></body></html>"});
   });
   await page.goto("https://fixture.invalid/");await page.addScriptTag({content:bundle});await page.locator("#home").waitFor();
   await page.locator("#clients").hover();
   await page.locator('link[rel=modulepreload][href$="clients-abcdef12.js"]').waitFor({state:"attached"});
   assert.equal(await page.locator('link[rel=modulepreload][href$="shared-abcdef12.js"]').count(),1);
   assert.equal(await page.evaluate(()=>window.routeLoadCalls),0,"Hover must never execute a protected loader");
   await page.locator("#billing").focus();
   await page.locator('link[rel=modulepreload][href$="billing-abcdef12.js"]').waitFor({state:"attached"});
   assert.equal(await page.locator('link[rel=modulepreload][href$="shared-abcdef12.js"]').count(),1);
   await page.locator("#api").hover();await page.waitForTimeout(140);
   await page.locator("#outside").hover();await page.waitForTimeout(140);
   await page.locator("#newtab").hover();await page.waitForTimeout(140);
   await page.locator("#hidden").dispatchEvent("focusin");await page.waitForTimeout(140);
   assert.equal(await page.locator('link[href$="hidden-abcdef12.js"]').count(),0,"Hidden menu must not prewarm");
   assert.ok(requests.every(url=>url==="/"||url.startsWith("/assets/")),"No API/data or external prefetch");
   assert.equal(await page.evaluate(()=>Boolean(window.executedPreload)),false,"Modulepreload does not execute module code");
   await page.locator("#clients").click();await page.locator("#destination").waitFor();
   assert.equal(await page.evaluate(()=>window.routeLoadCalls),1,"Navigation fetches the current data once at click time");
   assert.deepEqual(errors,[]);
   await page.screenshot({path:path.join(evidence,screenshot)});
   metrics.captures.push({name,width:options.viewport.width,theme:options.colorScheme,status:"pass",codeOnly:true,freshClick:true,deduplicated:true,hiddenDenied:true,screenshot});
   }catch(error){metrics.failures.push({name,message:String(error.message).slice(0,200)});await page.screenshot({path:path.join(evidence,`navigation-review-${name}-failed.png`)}).catch(()=>{});throw error;}finally{await page.close();}
  }
  const page=await browser.newPage();
  await page.addInitScript(()=>Object.defineProperty(navigator,"connection",{value:{saveData:true,effectiveType:"4g"},configurable:true}));
  await page.route("**/*",route=>route.fulfill({contentType:"text/html",body:"<!doctype html><html><body><div id='app'></div></body></html>"}));
  await page.goto("https://fixture.invalid/");await page.addScriptTag({content:bundle});await page.locator("#home").waitFor();
  await page.locator("#clients").hover();await page.waitForTimeout(160);
  assert.equal(await page.locator("link[rel=modulepreload]").count(),0,"Save-Data forbids intent preloading");metrics.saveDataDenied=true;
  await page.close();
  console.log("PASS Navigation intent: PC/mobile, no data prefetch, deduplication, fresh click loader and Save-Data");
 }finally{await browser.close();fs.writeFileSync(path.join(evidence,"navigation-review-metrics.json"),JSON.stringify(metrics,null,2)+"\n");}
})().catch(error=>{console.error(error);process.exitCode=1;});
