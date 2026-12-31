import assert from "node:assert/strict";
import {buildSync} from "esbuild";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {chromium}=require("playwright");
const js=buildSync({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
import React from "react";
import {createRoot} from "react-dom/client";
import {createMemoryRouter,RouterProvider,Outlet,Link} from "react-router";
import {OptionalModuleBoundary} from "./app/components/OptionalModuleBoundary";
import {UiLanguageContext} from "./app/lib/ui-language-context";
window.fixtureReads=0;window.fixtureFail=true;
const Shell=()=> <main style={{width:"100%",minWidth:0,display:"grid",gridTemplateColumns:"minmax(0,1fr)",boxSizing:"border-box",padding:8}}><header data-testid="shell">Fixture ERP shell</header><nav><Link to="/healthy">Healthy</Link> <Link to="/bad">Fault</Link> <Link to="/off">Disabled</Link></nav><Outlet/></main>;
const router=createMemoryRouter([{path:"/",element:<Shell/>,children:[
 {index:true,element:<p>Dashboard fixture</p>},{path:"healthy",element:<p>Healthy module is available</p>},
 {path:"bad",loader:()=>{window.fixtureReads++;if(window.fixtureFail)throw new Error("NEVER_RENDER_FIXTURE_SECRET");return null;},element:<p>Recovered module read</p>,ErrorBoundary:OptionalModuleBoundary},
 {path:"off",loader:()=>{throw new Response("NEVER_RENDER_OFF_DATA",{status:403});},element:<p>Restricted content</p>,ErrorBoundary:OptionalModuleBoundary}
]}],{initialEntries:["/healthy"]});
createRoot(document.getElementById("app")).render(<UiLanguageContext.Provider value="en"><RouterProvider router={router}/></UiLanguageContext.Provider>);
`},bundle:true,platform:"browser",format:"iife",define:{"process.env.NODE_ENV":'"production"'},write:false}).outputFiles[0].text;
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined,args:["--no-sandbox"]});
let checks=0;
try{
 for(const [width,dark,language] of [[360,true,"bn"],[1440,false,"en"],[360,false,"en"],[1440,true,"bn"]]){
  const page=await browser.newPage({viewport:{width,height:800}});
  let network=0;
  await page.route("**/*",async route=>{network++;await route.fulfill({status:200,contentType:"text/html",body:'<style>body{margin:0;font:14px sans-serif;--jos-paper:'+ (dark?"#253348":"#ffffff")+';--jos-ink:'+(dark?"#fff":"#123")+';--jos-line:#789}*{box-sizing:border-box}</style><div id="app"></div>'})});
  await page.goto("https://fixture.invalid/");
  await page.evaluate(lang=>localStorage.setItem("jupiter-ui-language",lang),language);
  await page.addScriptTag({content:js});
  await page.getByText("Healthy module is available").waitFor();checks++;
  await page.getByRole("link",{name:"Fault"}).click();
  await page.getByRole("alert").waitFor();checks++;
  assert.equal(await page.getByTestId("shell").count(),1);checks++;
  assert.ok(!(await page.locator("body").innerText()).includes("NEVER_RENDER_FIXTURE_SECRET"));checks++;
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));checks++;
  assert.equal(await page.getByRole("alert").evaluate(el=>getComputedStyle(el).backgroundColor),dark?"rgb(37, 51, 72)":"rgb(255, 255, 255)");checks++;
  await page.evaluate(()=>{window.fixtureFail=false});
  await page.getByRole("button",{name:language==="bn"?"আবার তথ্য দেখুন":"Reload data"}).click();
  await page.getByText("Recovered module read").waitFor();checks++;
  assert.equal(await page.evaluate(()=>window.fixtureReads),2);checks++;
  await page.getByRole("link",{name:"Disabled"}).click();
  await page.getByRole("alert").waitFor();checks++;
  assert.equal(await page.getByText("Restricted content").count(),0);checks++;
  assert.equal(await page.getByRole("button",{name:language==="bn"?"আবার তথ্য দেখুন":"Reload data"}).count(),0);checks++;
  assert.ok(!(await page.locator("body").innerText()).includes("NEVER_RENDER_OFF_DATA"));checks++;
  await page.getByRole("link",{name:"Healthy"}).click();
  await page.getByText("Healthy module is available").waitFor();checks++;
  assert.equal(await page.getByTestId("shell").count(),1);checks++;
  assert.equal(network,1);checks++; // intercepted document only, no provider calls
  await page.close();
 }
 console.log("PASS "+checks+" actual React Router/Chromium synthetic module fault assertions at 360/1440 light/dark BN/EN; no real service calls.");
}finally{await browser.close()}
