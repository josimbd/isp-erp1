import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { build } from "esbuild";
const { chromium }=createRequire(import.meta.url)("playwright");
const {outputFiles}=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
 import React from "react";
 import {createRoot} from "react-dom/client";
 import {createMemoryRouter,RouterProvider} from "react-router";
 import Panel from "./app/components/StorageProviderRoutingPanel";
 import {UiLanguageContext} from "./app/lib/ui-language-context";
 localStorage.setItem("jupiter-ui-language","en");
 const state={ready:true,queue:{pending:0,dispatching:0,review:0,verified:1},rules:[],providers:[
  {id:"enabled",kind:"cloudflare_r2",label:"Archive primary",enabled:true,configured:true,revision:"v1",families:["backup"]},
  {id:"disabled",kind:"cloudflare_r2",label:"Disabled reserve",enabled:false,configured:true,revision:"v2",families:["backup"]},
 ]};
 const tree=<UiLanguageContext.Provider value="en"><Panel initial={state}/></UiLanguageContext.Provider>;
 const router=createMemoryRouter([{path:"/storage-governance",element:tree}],{initialEntries:["/storage-governance"]});
 createRoot(document.querySelector("#app")).render(<RouterProvider router={router}/>);
`},bundle:true,write:false,platform:"browser",jsx:"automatic",loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"production"'}});
const css=readFileSync("app/styles/management-workspace.css","utf8");
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BINARY||process.env.BROWSER_BIN||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
try{
 for(const width of [390,1440])for(const theme of ["light","dark"]){
  const page=await browser.newPage({viewport:{width,height:850}});
  const errors=[], api=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.route("**/*",async route=>{
   const path=new URL(route.request().url());
   if(path.origin!=="https://storage.example.test")return route.abort();
   if(route.request().method()==="POST"){
    assert.equal(path.pathname,"/storage-governance");
    assert.equal(path.searchParams.get("dynamicStorage"),"1");
    const wire=route.request().postDataJSON();api.push(wire);
    if(wire.op==="save_provider"){
     assert.deepEqual(wire,{op:"save_provider",id:null,revision:null,kind:"supabase_storage",label:"Mirror fixture",
      profile:{accountRef:"fixture-ref",resourceRef:"mirror-fixture"},
      credentials:{token:"fixture-scoped-user-token",apiKey:"sb_publishable_fixture_test"},
      usageProfile:{endpoint:"https://usage.example.test/",token:"fixture-meter-token"},
      password:"fixture-admin-password",freeTierConfirmed:true});
     return route.fulfill({json:{ok:true}});
    }
    assert.deepEqual(wire,{op:"probe",id:"enabled",revision:"v1"});
    return route.fulfill({json:{ok:true,usedBytes:85,limitBytes:100,checkedAtMs:Date.now(),source:"Verified quota feed",eligible:false}});
   }
   return route.fulfill({contentType:"text/html",body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="app"></div>'});
  });
  await page.goto("https://storage.example.test/storage-governance");
  await page.addStyleTag({content:css+(theme==="dark"?":root{--erp-card:#1e293b;--erp-text:#fff;color-scheme:dark}":"")});
  await page.addScriptTag({content:outputFiles[0].text});
  const nav=page.locator('[data-section-key="management-directory"]');
  const panel=page.locator('[data-section-key="management-detail"]');
  async function choose(name){
    if(width<600&&await panel.isVisible())await page.getByRole("button",{name:"Back to storage providers"}).click();
    await nav.getByRole("link",{name,exact:false}).click();
    await panel.waitFor({state:"visible"});
  }
  await panel.waitFor();
  assert.equal(await page.getByText("Disabled reserve",{exact:true}).count(),0,"OFF account not shown in normal workspace");
  await choose("Archive primary");
  await panel.getByRole("button",{name:"Test Connection / Live Usage"}).click();
  await panel.locator('[data-quota-pressure="85"]').waitFor();
  await panel.getByRole("button",{name:"Edit",exact:true}).click();
  assert.equal(await panel.getByLabel("Access token",{exact:true}).inputValue(),"","saved credential must never populate typed fields");
  await panel.getByRole("button",{name:"Use advanced JSON"}).click();
  await panel.getByLabel("Credentials (JSON object)").waitFor();
  assert.equal(await panel.getByLabel("Credentials (JSON object)").inputValue(),"","saved credential must never populate the browser");
  await choose("Routing priorities");
  await panel.getByRole("heading",{name:"Routing priorities"}).waitFor();
  const candidates=await panel.getByRole("combobox").first().locator("option").allTextContents();
  assert.ok(candidates.includes("Archive primary"));
  assert.ok(!candidates.includes("Disabled reserve"),"disabled account never becomes a routing candidate");
  await choose("Manage disabled providers");
  await panel.getByText("Disabled reserve",{exact:true}).waitFor();
  await panel.getByRole("button",{name:"Enable",exact:true}).waitFor();
  assert.deepEqual(api,[{op:"probe",id:"enabled",revision:"v1"}],"No write on navigation or read-only probe");
  if(width===1440&&theme==="light"){
   await panel.getByRole("button",{name:"Add storage provider"}).click();
   await panel.getByLabel("Access token",{exact:true}).fill("fixture-old-provider-secret");
   await panel.getByLabel("Provider type").selectOption("supabase_storage");
   assert.equal(await panel.getByLabel("Scoped user access token",{exact:true}).inputValue(),"","changing provider clears old credentials");
   await panel.getByLabel("Provider label").fill("Mirror fixture");
   await panel.getByLabel("Account / project reference").fill("fixture-ref");
   await panel.getByLabel("Resource reference / storage endpoint").fill("mirror-fixture");
   await panel.getByLabel("Scoped user access token",{exact:true}).fill("fixture-scoped-user-token");
   await panel.getByLabel("Project publishable key").fill("sb_publishable_fixture_test");
   await panel.getByLabel("Quota endpoint (HTTPS)").fill("https://usage.example.test/");
   await panel.getByLabel("Quota endpoint token").fill("fixture-meter-token");
   await panel.getByLabel("Current administrator password").fill("fixture-admin-password");
   await panel.getByRole("checkbox",{name:/approved for free-tier use/}).check();
   await panel.getByRole("button",{name:"Save provider"}).click();
   await panel.getByText("Provider settings saved.",{exact:true}).waitFor();
   assert.deepEqual(api.map(x=>x.op),["probe","save_provider"]);
   assert.equal(await panel.getByLabel("Scoped user access token",{exact:true}).count(),0);
  }
  assert.deepEqual(errors,[]);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  await page.close();
 }
 console.log("PASS provider master/detail in two viewports and both themes: separate disabled workspace, no disabled routes, authorized probe/threshold and blank credential form.");
}finally{await browser.close();}
