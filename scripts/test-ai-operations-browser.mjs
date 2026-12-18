import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {build} from "esbuild";
const {chromium}=createRequire(import.meta.url)("playwright");
const {outputFiles}=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
 import React from "react";
 import {createRoot} from "react-dom/client";
 import {createMemoryRouter,RouterProvider,Outlet} from "react-router";
 import {MasterSettingsWorkspace} from "./app/components/MasterSettingsWorkspace";
 import {UiLanguageContext} from "./app/lib/ui-language-context";
 import Policy from "./app/routes/settings.ai-operations";
 const params=new URLSearchParams(location.search);
 const lang=params.get("lang")==="bn"?"bn":"en";
 localStorage.setItem("jupiter-ui-language",lang);
 let cfg={tenant:"fixture-tenant",revision:"0",emergencyStopped:true,gatewayConnected:false,clients:[],reportVaultReady:true};
 const tree=<UiLanguageContext.Provider value={lang}><MasterSettingsWorkspace enabled menu={[]}><Outlet/></MasterSettingsWorkspace></UiLanguageContext.Provider>;
 const path="settings/ai-operations";
 const router=createMemoryRouter([{id:"root",path:"/",loader:()=>({platformOwner:params.has("owner"),hiddenMenuPaths:params.has("hidden")?["/"+path]:[]}),element:tree,children:[
  {path:"settings/master",element:<p>Settings fixture</p>},
  {path,loader:({request})=>({...cfg,audit:new URL(request.url).searchParams.get("view")==="activity"&&cfg.clients.length?[
     {id:1,operatorId:1,subject:"fixture-client",action:"register",at:"2026-12-18 00:00:00",previous:[],current:[]},
   ]:null}),action:async({request})=>{
     const b=await request.json();
     if(b.revision!==cfg.revision)throw Response.json({}, {status:409});
     if(b.op==="register"){
       if(b.credentialHash!=="f".repeat(64)||b.hours!==24||b.kind!=="codex"||b.password!=="synthetic-fixture-password")throw Error("Registration payload mismatch");
       cfg={...cfg,revision:"1",clients:[{id:"fixture-client",label:b.label,kind:b.kind,active:true,expired:false,
       expiresAt:1999999999999,grants:[]}]};
     }else if(b.op==="report_credential"){
       if(b.installation!=="fixture-oracle"||b.readToken!=="x".repeat(48)||b.password!=="synthetic-fixture-password")throw Error("Read credential payload mismatch");
       cfg={...cfg,revision:"2",reportCredentialSaved:true};
     }else throw Error("Unexpected UI operation");
     return {ok:true,changed:true};
   },element:<Policy/>}
 ]}],{initialEntries:["/settings/master"]});
 createRoot(document.querySelector("#app")).render(<RouterProvider router={router}/>);
`},bundle:true,write:false,platform:"browser",jsx:"automatic",loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"production"'}});
const css=readFileSync("app/styles/master-settings-workspace.css","utf8")+readFileSync("app/styles/management-workspace.css","utf8");
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BINARY||process.env.BROWSER_BIN||undefined,
 args:["--no-sandbox","--disable-dev-shm-usage"]});
const href='a[href="/settings/ai-operations"]';
async function pageFor(width,theme,flags){
 const page=await browser.newPage({viewport:{width,height:900}}),errors=[];
 page.on("pageerror",e=>errors.push(e.message));
 await page.route("**/*",route=>route.request().url().startsWith("https://erp.example.net/")?
  route.fulfill({contentType:"text/html",body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="app"></div>'}):
  route.abort());
 await page.goto("https://erp.example.net/?"+flags);
 await page.addStyleTag({content:css+(theme==="dark"?":root{color-scheme:dark;--erp-card:#1e293b;--erp-text:#fff;--erp-border:#bbb}body{background:#0f172a;color:white}":"")});
 await page.addScriptTag({content:outputFiles[0].text});
 await page.locator("#master-settings-menu").waitFor();
 return {page,errors};
}
try{
 for(const width of [390,980,1440])for(const theme of ["light","dark"]){
  const {page,errors}=await pageFor(width,theme,"owner");
  const link=page.locator(href);
  assert.equal(await link.count(),1);
  await link.click();
  await page.getByRole("heading",{name:"AI & Access Management"}).waitFor();
  const registration=page.getByRole("group",{name:"Register AI client"});
  await registration.getByLabel("Client name").fill("Fixture Codex");
  await registration.getByLabel("AI client type").selectOption("codex");
  await registration.getByLabel("Client credential SHA-256 (not the raw token)").fill("f".repeat(64));
  await registration.getByLabel("Current administrator password").fill("synthetic-fixture-password");
  await page.getByRole("button",{name:"Register client"}).click();
  await page.getByText("AI access policy saved.",{exact:true}).waitFor();
  await page.getByText("Fixture Codex",{exact:false}).waitFor();
  assert.equal(await registration.getByLabel("Client credential SHA-256 (not the raw token)").inputValue(),"");
  if(width<600)await page.getByRole("button",{name:"Back to AI settings"}).click();
  await page.getByRole("link",{name:/Activity, Tasks & Audit/}).click();
  await page.getByRole("heading",{name:"ERP permission change history"}).waitFor();
  await page.getByText(/Gateway task feed.*Unknown/).waitFor();
  if(width===390&&theme==="light"){
    await page.getByText("Oracle task report connection",{exact:true}).click();
    const report=page.getByRole("group",{name:"Save read-only task report credential"});
    await report.getByLabel("Oracle receiver installation ID").fill("fixture-oracle");
    await report.getByLabel("Dedicated read-only token").fill("x".repeat(48));
    await report.getByLabel("Current administrator password").fill("synthetic-fixture-password");
    await report.getByRole("button",{name:"Save read credential"}).click();
    await page.getByText("Read credential saved. Refresh to verify the connection.",{exact:true}).waitFor();
    assert.equal(await report.getByLabel("Dedicated read-only token").inputValue(),"");
    await page.getByText(/Gateway task feed.*Unknown/).waitFor();
  }
  assert.equal(await page.locator("iframe").count(),0);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  assert.deepEqual(errors,[]);
  await page.close();
 }
 for(const [flags,count] of [["",0],["owner&hidden",0],["owner&lang=bn",1]]){
  const {page,errors}=await pageFor(390,"dark",flags);
  assert.equal(await page.locator(href).count(),count);
  if(count)await page.getByRole("link",{name:"AI ও অ্যাক্সেস ব্যবস্থাপনা"}).waitFor();
  assert.deepEqual(errors,[]);
  await page.close();
 }
 console.log("PASS AI Master Settings browser: six responsive/theme layouts, owner/OFF concealment and Bangla menu, write-only registration UI and honest Unknown telemetry.");
}finally{await browser.close();}
