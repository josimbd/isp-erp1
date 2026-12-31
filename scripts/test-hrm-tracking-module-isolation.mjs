import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import {pathToFileURL} from "node:url";
import {createRequire} from "node:module";
import {DatabaseSync} from "node:sqlite";
import {build} from "vite";
const {chromium}=createRequire(import.meta.url)("playwright");
const repo=process.cwd(),modulePath="src/modules/hrm-employee-tracking";
const today=new Date(Date.now()+21600000).toISOString().slice(0,10),month=today.slice(0,7);
const browserPath="/modules/hrm-attendance-report",trackPath="/api/hrm/employee-tracking",summaryPath="/api/hrm/attendance-report";
const modes=["present","absent","fault","missing-ui","missing-server"];
assert.ok(!process.env.HRM_TRACKING_MODE||process.env.HRM_TRACKING_MODE==="remaining"||modes.includes(process.env.HRM_TRACKING_MODE));
const fixtureAuth={
 name:"hrm-native-tracking-session-fixture",enforce:"pre",
 resolveId(source){if(/(?:^|\/)auth\.server$/.test(source))return "\0tracking-auth";if(/(?:^|\/)installation-identity\.server$/.test(source))return "\0tracking-tenant";},
 load(id){if(id==="\0tracking-auth")return `export const getStaffSession=async env=>env.actor;
 export const hasPermission=(actor,p)=>!!actor&&(actor.permissions.includes("*")||actor.permissions.includes(p));
 export const isSameOrigin=request=>request.headers.get("Origin")===new URL(request.url).origin;`;
 if(id==="\0tracking-tenant")return 'export const installationTenant=async env=>env.tenant;';}
};
const browserEntry=`
import React from "react";
import {createRoot} from "react-dom/client";
import {createMemoryRouter,RouterProvider,Outlet,Link} from "react-router";
import Report,{ErrorBoundary} from "./app/routes/hrm-attendance-report";
import "./app/styles/theme-tokens.css";
import "./app/styles/jupiter-brand.css";
import "./app/styles/erp-responsive.css";
function Shell(){return <><header>Fixture ERP shell</header><nav><Link to="/">Other ERP module</Link></nav><div className="j-content"><Outlet/></div></>;}
const routing=createMemoryRouter([{id:"root",path:"/",element:<Shell/>,children:[{index:true,element:<p>Other ERP module available</p>},{path:"modules/hrm-attendance-report",Component:Report,ErrorBoundary}]}],{initialEntries:[location.pathname+location.search]});
createRoot(document.getElementById("root")).render(<RouterProvider router={routing}/>);
`;
const serverEntry=`export {loader as track} from "./app/routes/api.hrm.employee-tracking";
export {loader as summary} from "./app/routes/api.hrm.attendance-report";
export {employeeTrackingAvailable} from "./app/lib/hrm-tracking-module.server";
export {moduleGate} from "./app/lib/module-access.server";`;
function createFixture(){
 const db=new DatabaseSync(":memory:"),registry=new DatabaseSync(":memory:"),queries=[];
 const roles=["Fixture viewer","Fixture colleague","Other branch staff","Direct POP manager","Direct POP colleague","Head office admin"];
 db.exec(`CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,email TEXT,department TEXT,hire_date TEXT,is_active INTEGER,role TEXT);
 CREATE TABLE staff_branch_scopes(id INTEGER PRIMARY KEY,staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE pops(id INTEGER PRIMARY KEY);
 INSERT INTO pops VALUES(1),(2),(3);
 CREATE TABLE employee_attendance(id INTEGER PRIMARY KEY,staff_id INTEGER,date TEXT,status TEXT,check_in TEXT,check_out TEXT,work_hours REAL,overtime_hours REAL,break_minutes INTEGER,notes TEXT);
 CREATE TABLE hrm_attendance_events(id INTEGER PRIMARY KEY,staff_id INTEGER,occurred_at TEXT,punch_type TEXT,source TEXT,processing_status TEXT,latitude REAL,longitude REAL,location_accuracy REAL,selfie_r2_key TEXT,raw_payload_json TEXT);
 CREATE TABLE hrm_weekly_off_roster(staff_id INTEGER,weekday INTEGER,effective_from TEXT);
 CREATE TABLE hrm_payroll_rules(id INTEGER,standard_work_hours REAL,is_default INTEGER,is_active INTEGER);
 INSERT INTO hrm_payroll_rules VALUES(1,8,1,1);
 CREATE TABLE leave_requests(staff_id INTEGER,start_date TEXT,end_date TEXT,leave_type TEXT,status TEXT);
 CREATE TABLE hrm_leave_policies(leave_type TEXT,is_paid INTEGER);
 CREATE TABLE hrm_calendar_events(branch_id INTEGER,start_date TEXT,end_date TEXT,event_type TEXT,is_active INTEGER);
 CREATE TABLE hrm_employment_periods(staff_id INTEGER,start_date TEXT,end_date TEXT);
 CREATE TABLE hrm_attendance_day_reviews(staff_id INTEGER,work_date TEXT,decision TEXT,reason TEXT,reviewed_by INTEGER,reviewed_at TEXT);
 INSERT INTO staff_branch_scopes VALUES(1,7,1,1),(2,8,1,1),(3,9,2,2);`);
 db.exec(fs.readFileSync(path.join(repo,"migrations/2026-12-02-direct-pop-scopes.sql"),"utf8"));
 for(const [i,name] of roles.entries()){
  const id=i+7;
  db.prepare("INSERT INTO staff VALUES(?,?,?,?,?,?,?)").run(id,name,"fixture-"+id+"@example.invalid","Fixture dept",month+"-01",1,id===12?"admin":"manager");
  db.prepare("INSERT INTO hrm_weekly_off_roster VALUES(?,?,?)").run(id,5,month+"-01");
  db.prepare("INSERT INTO employee_attendance VALUES(?,?,?,?,?,?,?,?,?,?)").run(id,id,today,"present",today+"T09:00:00+06:00",null,4,0,0,null);
 }
 db.exec("INSERT INTO staff_direct_pop_scopes(staff_id,pop_id) VALUES(10,3),(11,3)");
 const insert=db.prepare("INSERT INTO hrm_attendance_events VALUES(?,?,?,?,?,?,?,?,?,?,?)");
 insert.run(1,7,today+"T09:00:00+06:00","check_in","Mobile GPS","processed",23.5,90.5,12,"fixture-selfie",JSON.stringify({attendance_location:"Verified fixture site"}));
 insert.run(2,7,today+"T12:00:00+06:00","break_start","Mobile GPS","pending",24.5,91.5,5,"fixture-pending-selfie",JSON.stringify({attendance_location:"PRIVATE_PENDING_FIXTURE_LOCATION"}));
 insert.run(3,9,today+"T09:00:00+06:00","check_in","Mobile GPS","processed",25,92,8,null,"{}");
 insert.run(4,11,today+"T09:00:00+06:00","check_in","Mobile GPS","processed",26,93,8,"fixture-direct-selfie","{}");
 insert.run(5,8,today+"T09:00:00+06:00","check_in","Mobile GPS","processed",99,999,-1,"fixture-invalid-gps","{}");
 registry.exec(`CREATE TABLE saas_enterprise_controls(tenant_id TEXT,control_key TEXT,policy TEXT);
 CREATE TABLE saas_tenants(tenant_id TEXT,state TEXT);
 INSERT INTO saas_tenants VALUES('fixture-tenant','active');
 CREATE TABLE saas_licenses(tenant_id TEXT,starts_at_ms INTEGER,expires_at_ms INTEGER);
 INSERT INTO saas_licenses VALUES('fixture-tenant',1,NULL);
 CREATE TABLE saas_module_grants(tenant_id TEXT,module_key TEXT,enabled INTEGER);
 INSERT INTO saas_module_grants VALUES('fixture-tenant','hrm',1);
 CREATE TABLE saas_payment_grants(tenant_id TEXT,grant_key TEXT,enabled INTEGER);`);
 const flags={failTracking:false};
 const optionalRead=q=>q.startsWith("SELECT s.id,s.name,s.department,s.email FROM staff")||q.includes("e.selfie_r2_key,e.raw_payload_json FROM hrm_attendance_events")||q.startsWith("SELECT a.staff_id,a.check_in");
 function adapt(sql,track=false){return {prepare(query){
  if(track)queries.push(query);
  const bind=(...args)=>({async all(){if(track&&flags.failTracking&&optionalRead(query))throw Error("PRIVATE_TRACKING_READ_FIXTURE_FAILURE");return {results:sql.prepare(query).all(...args),success:true}},async first(){return sql.prepare(query).get(...args)??null},async run(){throw Error("Unexpected write by read-only fixture")}});
  return {...bind(),bind};
 }}}
 const actor={staffId:7,role:"manager",permissions:["hrm.attendance.report","hrm.attendance.tracking.view","hrm.attendance.self"]};
 const env={DB:adapt(db,true),PAYMENT_POLICY_DB:adapt(registry),PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"fixture-tenant",tenant:"fixture-tenant",actor};
 return {db,registry,queries,env,flags,optionalRead};
}
const roots=[],browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||process.env.BROWSER_BIN||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||process.env.CHROMIUM_EXECUTABLE_PATH||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
let summaryReference,selfReference;
try{
 for(const mode of process.env.HRM_TRACKING_MODE==="remaining"?modes.slice(1):process.env.HRM_TRACKING_MODE?[process.env.HRM_TRACKING_MODE]:modes){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"hrm-tracking-isolation-"));roots.push(root);
  for(const d of ["app","src","docs","packages"])fs.cpSync(path.join(repo,d),path.join(root,d),{recursive:true});
  fs.symlinkSync(path.join(repo,"node_modules"),path.join(root,"node_modules"),"dir");
  fs.writeFileSync(path.join(root,"package.json"),'{"type":"module"}');
  const folder=path.join(root,modulePath);
  if(mode==="absent")fs.rmSync(folder,{recursive:true});
  if(mode==="missing-ui")fs.rmSync(path.join(folder,"EmployeeTracking.tsx"));
  if(mode==="missing-server")fs.rmSync(path.join(folder,"reader.server.ts"));
  if(mode==="fault"){
   fs.renameSync(path.join(folder,"reader.server.ts"),path.join(folder,"actual-reader.server.ts"));
   fs.writeFileSync(path.join(folder,"reader.server.ts"),'import {createEmployeeTrackingReader as actual} from "./actual-reader.server";export function createEmployeeTrackingReader(...args){if(globalThis.fixtureTrackingFactoryFault)throw Error("PRIVATE_TRACKING_FACTORY_FAILURE");return actual(...args);}');
   fs.writeFileSync(path.join(folder,"EmployeeTracking.tsx"),'export default function EmployeeTracking(){throw Error("PRIVATE_TRACKING_RENDER_FAILURE")}');
  }
  fs.writeFileSync(path.join(root,"index.html"),'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="/entry.tsx"></script>');
  fs.writeFileSync(path.join(root,"entry.tsx"),browserEntry);fs.writeFileSync(path.join(root,"server.ts"),serverEntry);
  await build({root,configFile:false,logLevel:"error",plugins:[fixtureAuth],esbuild:{jsx:"automatic"},build:{ssr:"server.ts",outDir:"server-dist",minify:false,rollupOptions:{output:{entryFileNames:"server.mjs",chunkFileNames:"chunks/[name]-[hash].mjs"}}}});
  const runtime=await import(pathToFileURL(path.join(root,"server-dist/server.mjs")).href),{db,registry,queries,env,flags,optionalRead}=createFixture();
  const complete=mode==="present"||mode==="fault";
  const invoke=(handler=runtime.track,url=trackPath+"?date="+today,who=env)=>handler({context:{cloudflare:{env:who}},request:new Request("https://fixture.invalid"+url)});
  try{
   assert.equal(runtime.employeeTrackingAvailable(),complete);
   const sum=await (await invoke(runtime.summary,summaryPath+"?month="+month)).json(),self=await (await invoke(runtime.summary,summaryPath+"?scope=self&month="+month)).json();
   assert.equal(sum.success,true);assert.equal(sum.canTrack,complete);assert.equal(sum.summary.staff,2);assert.equal(sum.summary.present,2);assert.equal(sum.summary.hours,8);assert.equal(self.summary.staff,1);assert.equal(self.summary.present,1);
   const {canTrack,...normalSummary}=sum;
   if(!summaryReference)summaryReference=normalSummary;else assert.deepEqual(normalSummary,summaryReference,"Ordinary summary unchanged across package variants");
   if(!selfReference)selfReference=self;else assert.deepEqual(self,selfReference,"Self summary unchanged across package variants");
   for(const [who,status] of [[{...env,actor:null},401],[{...env,actor:{...env.actor,permissions:[]}},403],[{...env,actor:{...env.actor,role:"admin",permissions:[]}},403]]){
    const before=queries.length,response=await invoke(runtime.track,undefined,who);
    assert.equal(response.status,status);assert.ok(!queries.slice(before).some(optionalRead));
   }
   registry.exec("UPDATE saas_module_grants SET enabled=0");
   const before=queries.length;assert.equal((await invoke()).status,403);assert.ok(!queries.slice(before).some(optionalRead));
   registry.exec("UPDATE saas_module_grants SET enabled=1");
   if(mode==="fault")globalThis.fixtureTrackingFactoryFault=true;
   if(mode!=="present"){
    const n=queries.length,r=await invoke();assert.equal(r.status,mode==="fault"?503:404);assert.equal(r.headers.get("Cache-Control"),"private, no-store");assert.doesNotMatch(await r.text(),/PRIVATE_TRACKING_FACTORY_FAILURE/);assert.ok(!queries.slice(n).some(optionalRead));
   }
   if(mode==="fault")globalThis.fixtureTrackingFactoryFault=false;
   if(mode==="present"){
    const r=await invoke(),data=await r.json();assert.equal(r.headers.get("Cache-Control"),"private, no-store");assert.deepEqual(data.rows.map(row=>row.staff_id).sort(),[7,8]);assert.ok(data.note.includes("never continuous/live location tracking"));
    const viewer=data.rows.find(row=>row.staff_id===7),other=data.rows.find(row=>row.staff_id===8);
    assert.equal(viewer.last_gps.latitude,23.5);assert.equal(viewer.events[0].selfie_url,null);assert.equal(viewer.events[1].latitude,null);assert.equal(viewer.events[1].longitude,null);assert.equal(viewer.events[1].selfie_url,null);assert.doesNotMatch(JSON.stringify(data),/PRIVATE_PENDING_FIXTURE_LOCATION|fixture-selfie|Other branch staff/);assert.equal(other.last_gps,null);
    const scoped=await (await invoke(runtime.track,undefined,{...env,actor:{...env.actor,role:"admin",permissions:["*"]}})).json();assert.deepEqual(scoped.rows.map(row=>row.staff_id).sort(),[7,8]);assert.equal(scoped.rows.find(row=>row.staff_id===7).events[0].selfie_url,"/api/hrm/selfie/1");
    const pop=await (await invoke(runtime.track,undefined,{...env,actor:{staffId:10,role:"manager",permissions:["hrm.attendance.tracking.view"]}})).json();assert.deepEqual(pop.rows.map(row=>row.staff_id).sort(),[10,11]);assert.equal(pop.rows.find(row=>row.staff_id===11).events[0].selfie_url,null);
    assert.equal((await invoke(runtime.track,trackPath+"?date=2026-02-31")).status,400);
    const none=await (await invoke(runtime.summary,summaryPath+"?month="+month,{...env,actor:{...env.actor,permissions:["hrm.attendance.report"]}})).json();assert.equal(none.canTrack,false);assert.deepEqual(none.summary,sum.summary);
    const scopedNoTrack=await (await invoke(runtime.summary,summaryPath+"?month="+month,{...env,actor:{...env.actor,role:"admin",permissions:["hrm.attendance.report"]}})).json();assert.equal(scopedNoTrack.canTrack,false);
   }
   if(mode==="missing-ui"||mode==="missing-server"){console.log("PASS "+mode+": native tracking API denies, no optional reads, actual attendance/self summary unchanged");continue;}
   await build({root,configFile:false,logLevel:"error",esbuild:{jsx:"automatic"},build:{manifest:true,minify:false}});
   const dist=path.join(root,"dist"),manifest=JSON.parse(fs.readFileSync(path.join(dist,".vite/manifest.json"),"utf8"));
   assert.equal(Object.keys(manifest).filter(p=>p.includes("src/modules/hrm-employee-tracking/EmployeeTracking.tsx")).length,complete?1:0);
   assert.ok(!Object.keys(manifest).some(p=>p.includes("reader.server.ts")));
   const requested=[],served=[];let browserEnv=env;
   const server=http.createServer(async(req,res)=>{
    try{
     const url=new URL(req.url,"http://fixture.invalid");let response;
     if(url.pathname.startsWith("/api/")){
      requested.push(url.pathname);
      if(req.method!=="GET"){res.writeHead(405).end();return;}
      const args={context:{cloudflare:{env:browserEnv}},request:new Request("https://fixture.invalid"+url.pathname+url.search)};
      const deny=await runtime.moduleGate(browserEnv,url.pathname);
      if(deny)response=deny;
      else if(url.pathname===trackPath)response=await runtime.track(args);
      else if(url.pathname===summaryPath)response=await runtime.summary(args);
      else if(url.pathname==="/api/hrm/payroll-rules")response=Response.json({success:true,rule:null,canManage:false,canManageMixedSource:false});
      else response=new Response("Blocked",{status:404});
      res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));return;
     }
     if(url.pathname.startsWith("/fonts/appearance/")&&url.pathname.endsWith(".woff2")){const f=path.resolve(repo,"public"+url.pathname);if(f.startsWith(path.join(repo,"public/fonts/appearance/"))&&fs.existsSync(f)){res.writeHead(200,{"Content-Type":"font/woff2"});res.end(fs.readFileSync(f));return;}}
     const f=path.resolve(dist,"."+(url.pathname===browserPath||url.pathname==="/"?"/index.html":url.pathname));
     if(!f.startsWith(dist+"/")||!fs.existsSync(f)){res.writeHead(404).end();return;}
     served.push(url.pathname);res.writeHead(200,{"Content-Type":f.endsWith(".js")?"application/javascript":f.endsWith(".css")?"text/css":"text/html"});res.end(fs.readFileSync(f));
    }catch(error){const r=error instanceof Response?error:new Response("Fixture error",{status:503});res.writeHead(r.status,Object.fromEntries(r.headers));res.end(await r.text());}
   });
   await new Promise(ok=>server.listen(0,"127.0.0.1",ok));
   const origin="http://127.0.0.1:"+server.address().port,page=await browser.newPage({viewport:{width:390,height:850}});
   const trackingRequests=()=>requested.filter(p=>p===trackPath).length;
   try{
    await page.addInitScript(()=>localStorage.setItem("jupiter-ui-language","en"));
    await page.clock.install();
    await page.route("**/*",r=>{assert.equal(new URL(r.request().url()).origin,origin,"No GPS/map/provider request");return r.continue();});
    await page.goto(origin+browserPath);
    await page.getByText("Fixture colleague",{exact:true}).first().waitFor();
    const tab=page.getByRole("button",{name:"Employee Tracking",exact:true});
    assert.equal(await tab.count(),complete?1:0);assert.equal(trackingRequests(),0);assert.ok(!served.some(p=>p.includes("EmployeeTracking-")));
    if(complete)await tab.click();
    if(mode==="present"){
     await page.getByRole("heading",{name:"Employee Tracking",exact:true}).waitFor();
     await page.getByText("Fixture viewer",{exact:true}).first().waitFor();
     assert.ok(!(await page.locator("body").innerText()).includes("Other branch staff"));
     assert.ok(!(await page.locator("body").innerText()).includes("PRIVATE_PENDING_FIXTURE_LOCATION"));
     assert.ok(await page.locator('a[href*="google.com/maps"]').count()>=1,"Existing map link retained only; never followed");
     assert.equal(await page.locator('img[src*="/api/hrm/selfie/"]').count(),0);
     assert.ok(served.some(p=>p.includes("EmployeeTracking-")));
     flags.failTracking=true;
     await page.getByRole("button",{name:"Refresh",exact:true}).click();
     await page.getByText("Employee tracking temporarily unavailable",{exact:true}).waitFor();
     const faultReads=trackingRequests();await page.clock.fastForward(31_000);assert.equal(trackingRequests(),faultReads,"Server fault stops automatic polling");
     flags.failTracking=false;await page.getByRole("button",{name:"Refresh",exact:true}).click();await page.getByText("Fixture viewer",{exact:true}).first().waitFor();
     browserEnv={...env,actor:{...env.actor,permissions:["hrm.attendance.report","hrm.attendance.self"]}};
     await page.getByRole("button",{name:"Refresh",exact:true}).click();await tab.waitFor({state:"detached"});
     await page.getByText("Fixture colleague",{exact:true}).first().waitFor();
     const deniedReads=trackingRequests();await page.clock.fastForward(31_000);assert.equal(trackingRequests(),deniedReads,"Revoked tab unmounts polling");
    }else if(mode==="fault"){
     await page.getByText("Employee tracking is temporarily unavailable. Other attendance reports remain available.").waitFor();
     assert.equal(trackingRequests(),0);assert.doesNotMatch(await page.locator("body").innerText(),/PRIVATE_TRACKING_RENDER_FAILURE/);await page.clock.fastForward(31_000);assert.equal(trackingRequests(),0);
     await page.getByRole("button",{name:"Attendance Report",exact:true}).click();await page.getByText("Fixture colleague",{exact:true}).first().waitFor();
    }else{
     await page.goto(origin+browserPath+"?tab=tracking");await page.getByText("Fixture colleague",{exact:true}).first().waitFor();
     assert.equal(await tab.count(),0);assert.equal(trackingRequests(),0);await page.clock.fastForward(31_000);assert.equal(trackingRequests(),0);
    }
    assert.equal(await page.getByText("Fixture ERP shell").count(),1);
    await page.getByRole("link",{name:"Other ERP module"}).click();await page.getByText("Other ERP module available").waitFor();
    console.log("PASS "+mode+": native Attendance Report/real tracking API, scoped verified records, OFF/absence/fault polling isolation, summary/sibling intact");
   }finally{await page.close();await new Promise(ok=>server.close(ok));}
  }finally{delete globalThis.fixtureTrackingFactoryFault;db.close();registry.close();fs.rmSync(root,{recursive:true,force:true});roots.splice(roots.indexOf(root),1);}
 }
}finally{await browser.close();for(const root of roots)fs.rmSync(root,{recursive:true,force:true});}
