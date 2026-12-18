import assert from "node:assert/strict";
import fs from "node:fs";
import { build } from "esbuild";
import { createRequire } from "node:module";
// Some approved runners stage Playwright in a separate tool directory and
// provide NODE_PATH. Resolve it like the repository's CommonJS browser tests.
const { chromium } = createRequire(import.meta.url)("playwright");

const asset=(await build({stdin:{loader:"tsx",resolveDir:process.cwd(),contents:`
  import React from "react";
  import {createRoot} from "react-dom/client";
  import {createMemoryRouter,Outlet,RouterProvider,data} from "react-router";
  import {MasterSettingsWorkspace} from "./app/components/MasterSettingsWorkspace";
  import {UiLanguageContext} from "./app/lib/ui-language-context";
  import Console from "./app/routes/settings.server-console";
  const params=new URLSearchParams(location.search),owner=params.has("owner");
  const lang=params.get("lang")==="bn"?"bn":"en";
  localStorage.setItem("jupiter-ui-language",lang);
  const node=(routeKey,en,bn)=>({key:routeKey,routeKey,label:{en,bn},visible:true,children:[],icon:"link"});
  const menu=[node("network-collector-ubuntu","Collector & Nodes","কালেক্টর"),node("storage-governance","Storage & Compliance","স্টোরেজ")];
  const path="/settings/server-console",origin="https://console.example.com";
  let saved=params.has("unconfigured")?null:origin,revision="0";
  const tree=<UiLanguageContext.Provider value={lang}><MasterSettingsWorkspace enabled menu={menu}><Outlet/></MasterSettingsWorkspace></UiLanguageContext.Provider>;
  const router=createMemoryRouter([{id:"root",path:"/",loader:()=>({platformOwner:owner,hiddenMenuPaths:params.has("hidden")?[path]:[]}),element:tree,children:[
    {path:"settings/master",element:<p>Real route mount fixture</p>},
    {path:"settings/server-console",loader:()=>({origin:saved,options:[origin],withdrawn:false,revision}),action:async({request})=>{
      const config=await request.formData();
      if(config.get("revision")!==revision)return data({ok:false,status:409},{status:409});
      saved=config.get("origin")||null;revision="updated";return {ok:true,changed:true};
    },element:<Console/>}
  ]}],{initialEntries:["/settings/master"]});
  createRoot(document.querySelector("#app")).render(<RouterProvider router={router}/>);
`},bundle:true,write:false,platform:"browser",jsx:"automatic",loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"production"'}})).outputFiles[0].text;
const css=fs.readFileSync("app/styles/master-settings-workspace.css","utf8")+fs.readFileSync("app/styles/management-workspace.css","utf8");
const output=process.env.COCKPIT_SCREENSHOTS;
if(output)fs.mkdirSync(output,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BINARY||process.env.BROWSER_BIN||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
const selector="#master-group-server";
async function view(width,theme,flags) {
  const page=await browser.newPage({viewport:{width,height:850}});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",r=>{
    if(new URL(r.request().url()).hostname!=="app.example.net")return r.abort();
    return r.fulfill({contentType:"text/html",body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="app"></div>'});
  });
  await page.goto("https://app.example.net/?"+flags);
  const modes=theme==="dark"?
    ":root{color-scheme:dark;--erp-card:#1e293b;--erp-border:#cbd5e1;--erp-text:#fff;--erp-primary:#93c5fd}body{background:#0f172a;color:#fff}" :
    ":root{color-scheme:light;--erp-card:#fff;--erp-border:#475569;--erp-text:#0f172a;--erp-primary:#0369a1}";
  await page.addStyleTag({content:modes+css});
  await page.addScriptTag({content:asset});
  await page.locator("#master-settings-menu").waitFor();
  return {page,errors};
}
try{
 for(const width of [360,390,412,1280,1440,1536])for(const theme of ["light","dark"]){
  const mobile=width<760;
  const {page,errors}=await view(width,theme,"owner&unconfigured");
  const link=page.locator('a[href="/settings/server-console"]');
  assert.equal(await link.count(),1);
  assert.equal(await link.locator("xpath=ancestor::section[@aria-labelledby][1]").getAttribute("aria-labelledby"),selector.slice(1));
  await link.click();
  await page.getByText("No console destination is configured.",{exact:true}).waitFor();
  const back=page.getByRole("button",{name:"Back to sections"});
  if(mobile){
    assert.equal(await page.getByRole("link",{name:"Configuration",exact:true}).isVisible(),false);
    await back.click();
    await page.waitForFunction(()=>document.activeElement?.getAttribute("aria-current")==="page");
  }
  await page.getByRole("link",{name:"Configuration",exact:true}).click();
  const approved=page.getByLabel("Approved HTTPS destination");
  await approved.waitFor();
  await page.waitForFunction(()=>document.activeElement?.getAttribute("data-section-key")==="management-detail");
  await approved.selectOption("https://console.example.com");
  await page.getByRole("button",{name:"Save destination"}).click();
  await page.getByText("Destination saved.",{exact:true}).waitFor();
  if(mobile)await back.click();
  await page.getByRole("link",{name:/^Overview/}).click();
  const launch=page.getByRole("link",{name:"Open Cockpit in new tab"});
  await launch.waitFor();
  assert.equal(await launch.getAttribute("href"),"https://console.example.com");
  assert.equal(await launch.getAttribute("target"),"_blank");
  assert.equal(await launch.getAttribute("rel"),"noopener noreferrer");
  assert.equal(await page.locator("iframe").count(),0);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.deepEqual(errors,[]);
  if(output)await page.screenshot({path:output+"/console-"+width+"-"+theme+".png"});
  await page.close();
 }
 for(const [flags,expected] of [["",0],["owner&hidden",0],["owner&lang=bn",1]]){
  const {page,errors}=await view(390,"dark",flags);
  assert.equal(await page.locator('a[href="/settings/server-console"]').count(),expected);
  if(expected)await page.getByRole("link",{name:"সার্ভার ওয়েব কনসোল (Cockpit)"}).waitFor();
  assert.deepEqual(errors,[]);await page.close();
 }
 console.log("PASS Chromium Master Settings → actual Cockpit page; 12 responsive/theme views, mobile focus/back, persistence UI, safe launch link, tenant/OFF concealment and Bangla menu.");
}finally{await browser.close();}
