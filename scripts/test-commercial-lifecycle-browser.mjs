/** Actual SystemHubWorkspace/CommercialLifecycleWorkspace rendered against
 * synthetic same-origin fixture data. No remote ERP, payment or message I/O. */
import assert from "node:assert/strict";
import {readFileSync,mkdirSync,mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {createRequire} from "node:module";
import {createServer} from "node:http";
import {resolve,join} from "node:path";
import {pathToFileURL} from "node:url";
import {build} from "esbuild";
const playwright=process.env.PLAYWRIGHT_MODULE_PATH?await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href):createRequire(import.meta.url)("playwright");
const dir=process.env.COMMERCIAL_LIFECYCLE_EVIDENCE_DIR?resolve(process.env.COMMERCIAL_LIFECYCLE_EVIDENCE_DIR):mkdtempSync(join(tmpdir(),"commercial-lifecycle-"));mkdirSync(dir,{recursive:true});
const bundle=await build({stdin:{contents:`
 import React from "react";import {createRoot} from "react-dom/client";
 import {createMemoryRouter,RouterProvider,Outlet,useLoaderData} from "react-router";
 import {SystemHubWorkspace} from "./app/components/SystemHubWorkspace.tsx";
 const params=new URLSearchParams(location.search),locked=params.get("locked")==="1",theme=params.get("theme")??"light";
 localStorage.setItem("jupiter-ui-language","en");
 const root=()=>React.createElement("div",{className:"j-shell appearance-shell", "data-jupiter-brand":"true","data-theme":theme,"data-workspace-surface":"default",style:{minHeight:"100vh"}},React.createElement(Outlet));
 const Page=()=>React.createElement(SystemHubWorkspace,{data:useLoaderData()});
 const router=createMemoryRouter([{id:"root",path:"/",loader:()=>({platformOwner:true,hiddenMenuPaths:[]}),Component:root,children:[{index:true,loader:()=>({status:{ready:true,pinConfigured:true,passkeyReady:true,unlocked:!(locked||window.__fixtureLocked===true),expiresAt:locked||window.__fixtureLocked===true?null:Date.now()+600000},section:"overview",projection:{section:"overview",metrics:[{label:"Owner-only session",value:"Verified"},{label:"Backup and storage",value:"Native modules"},{label:"Credential values",value:"Never shown"}]}}),Component:Page}]}]);
 createRoot(document.getElementById("root")).render(React.createElement(RouterProvider,{router}));
`,resolveDir:process.cwd(),sourcefile:"commercial-lifecycle-browser-fixture.tsx",loader:"tsx"},bundle:true,write:false,platform:"browser",format:"iife",jsx:"automatic"});
const js=bundle.outputFiles[0].text;
const css=["theme-tokens.css","jupiter-brand.css","workspace-theme.css","system-hub.css","commercial-lifecycle.css"].map(n=>readFileSync("app/styles/"+n,"utf8")).join("\n");
const html=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}
 *{box-sizing:border-box}body{margin:0;font-family:var(--font-family-base);background:var(--bg-app);font-size:14px}button,input,select{font:inherit}.j-shell{background:var(--bg-app);color:var(--color-text-main)}.j-shell[data-theme=dark]{color-scheme:dark}
 </style><div id="root"></div><script src="/fixture.js"></script></html>`;
const server=createServer((req,res)=>{const pathname=new URL(req.url,"http://localhost").pathname;
 if(pathname==="/fixture.js"){res.writeHead(200,{"Content-Type":"text/javascript"});return res.end(js);}
 if(pathname.startsWith("/fonts/appearance/")&&/^\/fonts\/appearance\/[a-z0-9.-]+\.woff2$/i.test(pathname)){try{const data=readFileSync("public"+pathname);res.writeHead(200,{"Content-Type":"font/woff2"});return res.end(data);}catch{}}
 if(pathname==="/"){res.writeHead(200,{"Content-Type":"text/html"});return res.end(html);}
 res.writeHead(404);res.end("fixture only");
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));const origin="http://127.0.0.1:"+server.address().port;
const browser=await playwright.chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:["--no-sandbox"]});
const stepKeys=["BRANDING","PACKAGE","MIKROTIK","PPPOE","PAYMENT","SMS","CREDENTIAL_HANDOVER","SETUP_ACCESS"];
const fixture=(enabled,revision=0)=>{
 const steps=stepKeys.map(key=>({key,status:key==="BRANDING"?"OWNER_REPORTED":key==="SMS"?"FAILED":"PENDING",reference:key==="BRANDING"?"BRAND-QA-01":key==="SMS"?"QA-SMS-02":null,observedAt:key==="BRANDING"||key==="SMS"?"2026-12-27T20:10:00Z":null,revision:key==="BRANDING"||key==="SMS"?1:0,nativeVerified:false,nativeEvidence:key==="PACKAGE"?"CENTRAL_PLAN_MAPPING_ONLY":null}));
 const row={domain:"fixture-isp.example.test",customerName:"Synthetic ISP A",expiryDate:"2027-01-03",licenseStatus:"active",accessStatus:"ACTIVE",setupUrl:"https://fixture-isp.example.test",setupReachability:"UNKNOWN",tracker:{revision:1,graceDays:3,reminderOffsets:[7,0],planReference:"starter",reviewGraceUntil:"2027-01-06",graceReviewOnly:true},steps,
 plan:{nameEn:"Starter",nameBn:"স্টার্টার",priceMinor:150000,currency:"BDT",billingCycle:"monthly"},renewalEvidence:{receiptId:"00000000-0000-4000-8000-000000000001",evidenceKind:"live_verified",paidAt:"2026-12-25T10:00:00Z",validUntil:"2027-01-25T10:00:00Z",amountMinor:150000,currency:"BDT",accessEffect:"NOT_APPLIED_BY_REVIEW"},
 reminderDrafts:[{daysBeforeExpiry:7,status:"DRAFT_NOT_SENT",textEn:"Review renewal for fixture-isp.example.test.",textBn:"নবায়ন যাচাই করুন।"}],centralLicenseTerms:"https://central.example.test/saas/license-terms?tenant_id=fixture",networkHealth:null,storageHealth:null};
 return {ok:true,installed:true,enabled,settings:{enabled:enabled?1:0,revision,expiringWithinDays:7},summary:enabled?{registered:2,active:1,expiring:1,expired:1,suspended:0,networkHealth:null,storageHealth:null}:null,
 tenants:enabled?[row,{...row,domain:"other-isp.example.test",customerName:"Synthetic ISP B",expiryDate:"2026-12-20",accessStatus:"EXPIRED",setupUrl:"https://other-isp.example.test",plan:null,renewalEvidence:null,reminderDrafts:[],centralLicenseTerms:null}]:[],
 events:enabled?[{eventType:"PREFERENCES_REVIEW",domain:row.domain,step:null,createdAt:"2026-12-27T20:00:00Z",revision:1}]:[],next:null,links:{nativeLicenseManager:"/settings/software-subscription#license-manager",centralCatalog:"https://central.example.test/saas"}};
};
let cases=0;
try{
 for(const variant of [{name:"desktop-light",width:1440,height:1000,theme:"light"},{name:"desktop-dark",width:1440,height:1000,theme:"dark"},{name:"mobile-light",width:390,height:844,theme:"light"},{name:"mobile-dark",width:390,height:844,theme:"dark"}]){
  const page=await browser.newPage({viewport:{width:variant.width,height:variant.height},deviceScaleFactor:1});
  let data=fixture(false),calls=0,mutations=[];
  await page.route("**/api/system-hub/commercial-lifecycle*",async route=>{
   calls++;if(route.request().method()==="POST"){const b=route.request().postDataJSON();mutations.push(b);if(b.op==="settings"){data=fixture(b.enabled,data.settings.revision+1);}else if(b.op==="evidence"){const row=data.tenants.find(x=>x.domain===b.domain),st=row?.steps.find(x=>x.key===b.step);if(st){Object.assign(st,{status:b.status,reference:b.reference,observedAt:b.observedAt,revision:st.revision+1});}}}
   await route.fulfill({status:200,contentType:"application/json",body:JSON.stringify(data)});
  });
  await page.route("**/api/system-hub",async route=>{await page.evaluate(()=>window.__fixtureLocked=true);await route.fulfill({status:200,contentType:"application/json",body:'{"ok":true}'});});
  await page.goto(origin+"/?theme="+variant.theme+"&locked=1");
  await page.getByText("Unlock required",{exact:true}).waitFor();assert.equal(await page.locator(".life-workspace").count(),0);assert.equal(calls,0);
  await page.goto(origin+"/?theme="+variant.theme);
  await page.getByRole("checkbox",{name:"Enable owner review"}).waitFor();assert.equal(await page.locator(".life-tenant").count(),0);
  const colors=await page.getByRole("button",{name:"Save review setting"}).evaluate(el=>({bg:getComputedStyle(el).backgroundColor,fg:getComputedStyle(el).color}));assert.notEqual(colors.bg,"rgba(0, 0, 0, 0)");assert.notEqual(colors.bg,colors.fg);
  if(variant.name==="desktop-light")await page.screenshot({path:join(dir,"commercial-lifecycle-off-desktop.png"),fullPage:true});
  await page.getByRole("checkbox",{name:"Enable owner review"}).check();await page.getByRole("button",{name:"Save review setting"}).click();
  await page.locator(".life-tenant").first().waitFor();
  assert.equal(await page.locator(".life-tenant").count(),2);assert.equal(mutations[0].op,"settings");
  assert((await page.locator(".life-kpis").innerText()).includes("Unknown"));
  await page.locator(".life-tenant > summary").first().click();
  await page.locator(".life-tenant").first().getByText("Reminder draft, not sent",{exact:true}).waitFor();
  assert((await page.locator(".life-tenant").first().innerText()).includes("Not applied by this review"));
  assert((await page.locator(".life-tenant").first().innerText()).includes("Owner reported, not verified"));
  const display=await page.locator(".life-tenant").first().innerText();assert(display.includes("৳ 1,500.00"));assert(display.includes("03-01-2027"));
  await page.locator(".life-tenant").first().locator(".life-evidence > summary").nth(2).click();
  const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);assert.equal(overflow,false,variant.name+" horizontal overflow");
  await page.screenshot({path:join(dir,"commercial-lifecycle-"+variant.name+".png"),fullPage:true});
  await page.getByRole("button",{name:"Lock",exact:true}).click();await page.getByText("Unlock required",{exact:true}).waitFor();assert.equal(await page.locator(".life-workspace").count(),0);
  assert(mutations.every(x=>["settings","evidence","preferences"].includes(x.op)));
  await page.close();cases++;console.log("PASS "+variant.name+" PIN visibility, OFF/ON, review labels, geometry and lock");
 }
 console.log(cases+"/4 actual rendered synthetic browser variants PASS; screenshots in "+dir);
}finally{await browser.close();await new Promise(r=>server.close(r));}
