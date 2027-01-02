// Exercise the shipping dashboard component and its refresh boundary. All
// responses, customer counts and device observations are local fixtures.
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {chromium}=require("playwright"),{buildSync}=require("esbuild");
const css=fs.readFileSync("app/routes/_index.tsx","utf8").match(/<style>\{\x60(.*?)\x60\}<\/style>/s)[1];
const label={online:2,offline:1,stale:1,unknown:0};
const initial={canOpenCollector:true,asOf:Date.now(),customers:{total:153,active:140,expired:13},cash:{today:3600,month:24100},debt:{amount:9200},routers:label,olt:{...label,unknown:1},tunnels:label,collector:label,spikes:{total:1},paybill:{stamp:Date.now()},monthly:{stamp:null},preflight:{stamp:null}};
const js=buildSync({stdin:{contents:`
 import React from "react";import {createRoot} from "react-dom/client";import {createMemoryRouter,RouterProvider} from "react-router";
 import {BranchWorkspace} from "./app/components/BranchWorkspace";import {PackageAdministration} from "./app/components/PackageAdministration";import Punch from "./app/components/StaffAttendancePunch";
 import {CentralOverview} from "./app/components/CentralOverview";
 const pops=[{id:1,name:"Test reseller",pop_mode:"bw_reseller",status:"active"},{id:2,name:"Test retail POP",pop_mode:"own",status:"active"}];
 const rate={monthly_minor:1000,buy_minor:500,sell_minor:900,use_global:0,package_id:1};
 const screens={"/":<CentralOverview initial={${JSON.stringify(initial)}} bn={true}/>,"/pops":<BranchWorkspace canSeeType={true} policies={[]} branches={[]} staff={[]} scopes={[]} pops={pops} writableBranches={[]} headOffice={false} canSeePopClients={true} canSeeNetwork={true} popCounts={[{id:1,clients:7,online:3,enabled:4,disabled:1},{id:2,clients:4,online:1,enabled:2,disabled:0}]}/>,"/rates":<PackageAdministration tariffOnly data={{tariffsReady:true,rates:[{...rate,scope:"global"},{...rate,scope:"pop:1"}],branches:[],pops,merchants:[]}} packages={[{operational_id:1,name:"Fixture package",price:10}]}/>,"/kiosk":<Punch compact/>,"/personal":<Punch compact/>};
 const router=createMemoryRouter(Object.entries(screens).map(([path,element])=>({path,element})),{initialEntries:[location.pathname+location.search]});
 createRoot(document.getElementById("app")).render(<RouterProvider router={router}/>);
 `,resolveDir:process.cwd(),loader:"tsx"},bundle:true,write:false,jsx:"automatic",platform:"browser",loader:{".css":"text"},define:{"process.env.NODE_ENV":'"production"'}}).outputFiles[0].text;
(async()=>{
 const browser=await chromium.launch({headless:true});try{
 for(const width of [360,1440])for(const theme of ["light","dark"]){
  const page=await browser.newPage({viewport:{width,height:900},colorScheme:theme});let status=200;const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",r=>{let u=new URL(r.request().url());if(u.origin!=="https://erp.test")throw Error("Unexpected external request");
   if(u.pathname==="/api/dashboard")return r.fulfill({status,contentType:"application/json",body:JSON.stringify(status===200?{...initial,customers:{...initial.customers,total:154}}:null)});
   if(u.pathname==="/fixture.js")return r.fulfill({contentType:"text/javascript",body:js});
   return r.fulfill({contentType:"text/html",body:'<!doctype html><html lang="bn"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;font-family:system-ui,sans-serif}*{box-sizing:border-box}'+css+'</style><div class="jbd-dashboard jbd-overview" data-theme="'+theme+'" data-accent="blue" id="app"></div><script src="/fixture.js"></script></html>'})});
  await page.goto("https://erp.test");const section=page.locator('[data-erp-style="dashboard-central-overview"]');
  await section.waitFor();assert(await section.getByText("১৫৩",{exact:true}).isVisible());
  assert(await section.getByRole("link",{name:/কালেক্টরের হার্টবিট/}).isVisible());
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(process.env.OVERVIEW_PREVIEW_DIR){fs.mkdirSync(process.env.OVERVIEW_PREVIEW_DIR,{recursive:true});await section.screenshot({path:path.join(process.env.OVERVIEW_PREVIEW_DIR,`analyzer-${width}-${theme}.png`)});}
  await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));await section.getByText("১৫৪",{exact:true}).waitFor();
  status=404;await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));await section.waitFor({state:"detached"});
  assert.deepEqual(errors,[]);await page.close();console.log("PASS analyzer viewport, refresh and OFF removal",width,theme);
 }
 const page=await browser.newPage({viewport:{width:360,height:850}});const errors=[];page.on("pageerror",e=>errors.push(e.message));
 let kiosk=true,logout="";
 await page.addInitScript(()=>localStorage.setItem("jupiter-ui-language","en"));
 // Chromium follows native HTTP redirects outside a route interception. Serve
 // the handoff over a real loopback origin without contacting any ERP system.
 const server=require("node:http").createServer((req,res)=>{
  const u=new URL(req.url,"http://localhost");
  if(u.pathname==="/fixture.js"){res.setHeader("Content-Type","text/javascript");return res.end(js);}
  if(u.pathname==="/api/hrm/attendance"){res.setHeader("Content-Type","application/json");return res.end(JSON.stringify({success:true,attendance:[],punches:[],sharedKiosk:kiosk}));}
  if(u.pathname==="/api/logout"){logout=req.method;res.writeHead(303,{Location:"/login"});return res.end();}
  res.setHeader("Content-Type","text/html; charset=utf-8");
  if(u.pathname==="/login")return res.end("Fixture login");
  res.end('<meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div><script src="/fixture.js"></script>');
 });
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));const origin="http://127.0.0.1:"+server.address().port;
 try{
 await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
 await page.goto(origin+"/pops?tab=pops");await page.getByLabel("POP mode").selectOption("bw_reseller");
 const directory=page.locator('[data-erp-style="branch-directory"]');assert(await directory.getByText("Test reseller",{exact:true}).count()>0);assert.equal(await directory.getByText("Test retail POP",{exact:true}).count(),0);
 await directory.getByRole("button",{name:"View",exact:true}).click();const profile=page.locator('[data-erp-style="pop-profile"]');assert(await profile.getByText("Test reseller",{exact:false}).count()>0);assert.equal(await profile.getByRole("link",{name:"Client List",exact:true}).getAttribute("href"),"/customers?pop=1");assert.equal(await profile.getByRole("link",{name:"Online clients",exact:true}).getAttribute("href"),"/customers?pop=1&connection_status=online");
 await page.goto(origin+"/rates");const confirm=page.locator('[name="confirm_default_all"]');await confirm.waitFor();assert(!await confirm.evaluate(e=>e.form.checkValidity()));await confirm.check();assert(await confirm.evaluate(e=>e.form.checkValidity()));
 await page.locator('[data-erp-style="tariff-plan-add"]').click();await page.locator('select[name="scope"]').selectOption("pop:1");await confirm.waitFor({state:"detached"});
 await page.goto(origin+"/kiosk");await page.getByRole("button",{name:"Sign out for next employee"}).click();await page.waitForURL("**/login");assert.equal(logout,"POST");
 kiosk=false;await Promise.all([page.waitForResponse(r=>r.url().includes("/api/hrm/attendance")),page.goto(origin+"/personal")]);assert.equal(await page.locator('[data-erp-style="attendance-kiosk-handoff"]').count(),0);
 assert.deepEqual(errors,[]);await page.close();console.log("PASS POP mode filtering, package impact confirmation, kiosk logout handoff and personal-device exclusion");
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
