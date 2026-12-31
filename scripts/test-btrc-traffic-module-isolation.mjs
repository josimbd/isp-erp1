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
const repo=process.cwd(),route="/reports/btrc-traffic-graph";
const native="app/routes/btrc-traffic-graph.tsx",modulePath="src/modules/btrc-traffic";
const browserOnly={
 name:"btrc-browser-server-boundary-fixture",enforce:"pre",
 resolveId(source,importer){
  if(!importer?.endsWith("/"+native))return;
  const map={"../lib/auth.server":"auth","../lib/btrc-reporting.server":"report","../lib/module-access.server":"gate","../lib/btrc-traffic-module.server":"module"};
  if(map[source])return "\0btrc-client-fixture:"+map[source];
 },
 load(id){if(id.startsWith("\0btrc-client-fixture:")){
  const key=id.split(":").at(-1),names={auth:["getStaffSession","hasPermission"],report:["requireBtrcTenant"],gate:["moduleGate"],module:["btrcTrafficReader"]}[key];
  return names.map(n=>'export function '+n+'(){throw Error("Server-only dependency called by browser fixture")}').join("\n")+(key==="report"?'export const reportHeaders={};':"");
 }}
};
const authStubs={
 name:"btrc-native-authority-fixture",enforce:"pre",
 resolveId(source){if(/(?:^|\/)auth\.server$/.test(source))return "\0fixture-auth";if(/(?:^|\/)installation-identity\.server$/.test(source))return "\0fixture-identity";},
 load(id){
  if(id==="\0fixture-auth")return `export const getStaffSession=async env=>env.actor;
   export const getAdminSession=getStaffSession;
   export const hasPermission=(actor,p)=>actor.permissions.includes(p);
   export const isSameOrigin=request=>request.headers.get("Origin")===new URL(request.url).origin;
   export const digestHex=async value=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value)))).map(n=>n.toString(16).padStart(2,"0")).join("");`;
  if(id==="\0fixture-identity")return 'export const installationTenant=async env=>env.tenant;';
 }
};
const entry=`
import React from "react";
import {createRoot} from "react-dom/client";
import {createMemoryRouter,RouterProvider,Outlet,Link,useLoaderData} from "react-router";
import Graph,{ErrorBoundary} from "./app/routes/btrc-traffic-graph";
import "./app/styles/theme-tokens.css";
import "./app/styles/jupiter-brand.css";
import "./app/styles/erp-responsive.css";
async function json(url){const response=await fetch(url);if(!response.ok)throw new Response(await response.text(),{status:response.status});return response.json();}
const Shell=()=>{const {available}=useLoaderData();return <><header>Fixture ERP shell</header><nav><Link to="/">Other BTRC report</Link>{available&&<Link to="/reports/btrc-traffic-graph?router_id=1&interface=wan&from=2026-10-01&to=2026-10-02">Traffic Graph</Link>}</nav><div className="j-content"><Outlet/></div></>};
const graph={path:"reports/btrc-traffic-graph",loader:({request})=>json("/fixture/native-loader"+new URL(request.url).search),Component:Graph,ErrorBoundary};
const router=createMemoryRouter([{path:"/",loader:()=>json("/fixture/native-navigation"),Component:Shell,children:[{index:true,element:<p>Existing sibling BTRC report remains usable</p>},graph]}],{initialEntries:[location.pathname+location.search]});
createRoot(document.getElementById("root")).render(<RouterProvider router={router}/>);
`;
const serverEntry=`export {loader as graph} from "./app/routes/btrc-traffic-graph";
export {loader as exportReport} from "./app/routes/btrc-export";
export {btrcTrafficAvailable} from "./app/lib/btrc-traffic-module.server";
export {moduleGate} from "./app/lib/module-access.server";`;
function fixture(){
 const sql=new DatabaseSync(":memory:"),registry=new DatabaseSync(":memory:");
 sql.exec(fs.readFileSync(path.join(repo,"migrations/0054_btrc_monthly_dis_snapshots.sql"),"utf8"));
 sql.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
 INSERT INTO settings VALUES('organization_name','Fixture White Label');
 CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
 INSERT INTO reseller_wallet_installation VALUES(1,'fixture-tenant');
 CREATE TABLE enterprise_staff_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 INSERT INTO enterprise_staff_scopes VALUES(7,1,1);
 CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,before_json TEXT,after_json TEXT);
 CREATE TABLE network_ingest_routers(id INTEGER,name TEXT,mikrotik_router_id INTEGER);
 INSERT INTO network_ingest_routers VALUES(1,'Fixture authorized router',11),(2,'Other POP router',12),(3,'Other branch router',13);
 CREATE TABLE erp_mikrotik_routers(id INTEGER,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);
 INSERT INTO erp_mikrotik_routers VALUES(11,1,1,1),(12,1,2,1),(13,2,1,1);
 CREATE TABLE network_graph_definitions(id INTEGER,device_type TEXT,device_id INTEGER,interface_name TEXT,enabled INTEGER);
 INSERT INTO network_graph_definitions VALUES(1,'mikrotik',1,'wan',1),(2,'mikrotik',1,'unshared',1),(3,'mikrotik',2,'wan',1),(4,'mikrotik',3,'wan',1),(5,'mikrotik',1,'disabled',0);
 CREATE TABLE network_graph_btrc_shares(graph_id INTEGER);
 INSERT INTO network_graph_btrc_shares VALUES(1),(3),(4),(5);
 CREATE TABLE network_traffic_samples(router_id INTEGER,interface_name TEXT,source_timestamp TEXT,rx_bps REAL,tx_bps REAL);
 INSERT INTO network_traffic_samples VALUES(1,'wan','2026-09-30T18:10:00Z',10000000,2000000),(1,'wan','2026-10-01T17:10:00Z',30000000,6000000),(1,'wan','2026-10-01T18:10:00Z',5000000,1000000),(1,'unshared','2026-10-01T00:00:00Z',999000000,999000000),(2,'wan','2026-10-01T00:00:00Z',888000000,888000000);
 CREATE TABLE erp_ui_publication(singleton INTEGER PRIMARY KEY,revision_id INTEGER);
 CREATE TABLE erp_ui_revisions(id INTEGER PRIMARY KEY,config_json TEXT);
 INSERT INTO erp_ui_publication VALUES(1,1);
 INSERT INTO erp_ui_revisions VALUES(1,'{"branding":{"companyName":"Fixture White Label","address":"Fixture Address","helpline":""}}');`);
 const snapshot=JSON.stringify({rows:[{client_username:"fixture-dis-subscriber",client_type:"ISP",client_mobile:"",client_address:"Synthetic",bandwidth_allocation_mbps:30,allocated_ip:"",activation_date:"2026-01-01",selling_price_bdt_excluding_vat:20}]});
 sql.prepare("INSERT INTO btrc_dis_monthly_reports(report_month,period_start_utc,period_end_utc,subscriber_count,session_count,report_json) VALUES(?,?,?,?,?,?)").run("2026-10","2026-09-30T18:00:00Z","2026-10-31T18:00:00Z",1,1,snapshot);
 registry.exec(`CREATE TABLE saas_enterprise_controls(tenant_id TEXT,control_key TEXT,policy TEXT);
 CREATE TABLE saas_tenants(tenant_id TEXT,state TEXT);
 INSERT INTO saas_tenants VALUES('fixture-tenant','active');
 CREATE TABLE saas_licenses(tenant_id TEXT,starts_at_ms INTEGER,expires_at_ms INTEGER);
 INSERT INTO saas_licenses VALUES('fixture-tenant',1,NULL);
 CREATE TABLE saas_module_grants(tenant_id TEXT,module_key TEXT,enabled INTEGER);
 INSERT INTO saas_module_grants VALUES('fixture-tenant','btrc_logs',1);
 CREATE TABLE saas_payment_grants(tenant_id TEXT,grant_key TEXT,enabled INTEGER);`);
 const queries=[];
 function dbAdapter(db,track=false){return {prepare(query){if(track)queries.push(query);const bind=(...values)=>({async all(){return {results:db.prepare(query).all(...values),success:true}},async first(){return db.prepare(query).get(...values)??null},async run(){return {success:true,meta:{changes:Number(db.prepare(query).run(...values).changes)}}}});return {...bind(),bind}}}}
 const env={DB:dbAdapter(sql,true),PAYMENT_POLICY_DB:dbAdapter(registry),PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"fixture-tenant",
 tenant:"fixture-tenant",actor:{staffId:7,role:"admin",permissions:["btrc.traffic_graph.view","btrc.traffic_graph.export"]}};
 return {sql,registry,queries,env};
}
const roots=[],browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||process.env.BROWSER_BIN||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||process.env.CHROMIUM_EXECUTABLE_PATH||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
const modes=["present","absent","fault","missing-ui","missing-server"];
assert.ok(!process.env.BTRC_TRAFFIC_MODE||modes.includes(process.env.BTRC_TRAFFIC_MODE));
const reportQuery="router_id=1&interface=wan&from=2026-10-01&to=2026-10-02";
try{
 for(const mode of process.env.BTRC_TRAFFIC_MODE?[process.env.BTRC_TRAFFIC_MODE]:modes){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"btrc-traffic-isolation-"));roots.push(root);
  for(const dir of ["app","src","workers","packages","docs"])fs.cpSync(path.join(repo,dir),path.join(root,dir),{recursive:true});
  fs.symlinkSync(path.join(repo,"node_modules"),path.join(root,"node_modules"),"dir");
  fs.writeFileSync(path.join(root,"package.json"),'{"type":"module"}');
  const folder=path.join(root,modulePath);
  if(mode==="absent")fs.rmSync(folder,{recursive:true});
  if(mode==="missing-ui")fs.rmSync(path.join(folder,"TrafficGraph.tsx"));
  if(mode==="missing-server")fs.rmSync(path.join(folder,"report.server.ts"));
  if(mode==="fault"){
   fs.renameSync(path.join(folder,"report.server.ts"),path.join(folder,"original-report.server.ts"));
   fs.writeFileSync(path.join(folder,"report.server.ts"),'import {createBtrcTrafficReport as actual} from "./original-report.server";export function createBtrcTrafficReport(...args){if(globalThis.fixtureTrafficServerFault)throw Error("PRIVATE_TRAFFIC_FIXTURE_FAULT");return actual(...args)}');
   fs.writeFileSync(path.join(folder,"TrafficGraph.tsx"),'export default function TrafficGraph(){throw Error("PRIVATE_TRAFFIC_RENDER_FAULT")}');
  }
  fs.writeFileSync(path.join(root,"index.html"),'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="/entry.tsx"></script>');
  fs.writeFileSync(path.join(root,"entry.tsx"),entry);fs.writeFileSync(path.join(root,"server.ts"),serverEntry);
  await build({root,configFile:false,logLevel:"error",plugins:[authStubs],esbuild:{jsx:"automatic"},build:{ssr:"server.ts",outDir:"server-dist",minify:false,manifest:true,rollupOptions:{output:{entryFileNames:"server.mjs",chunkFileNames:"chunks/[name]-[hash].mjs"}}}});
  const runtime=await import(pathToFileURL(path.join(root,"server-dist/server.mjs")).href),{sql,registry,queries,env}=fixture();
  const complete=mode==="present"||mode==="fault";
  const optionalRead=q=>/network_ingest_routers|network_graph_definitions|network_traffic_samples/.test(q);
  const auditCount=()=>sql.prepare("SELECT count(*) n FROM erp_audit_logs").get().n;
  const call=(handler=runtime.graph,requestPath=route+"?"+reportQuery,who=env)=>handler({context:{cloudflare:{env:who}},request:new Request("https://fixture.invalid"+requestPath)});
  const denied=async(p,status)=>{let caught;try{await p;}catch(error){caught=error;}assert.ok(caught instanceof Response);assert.equal(caught.status,status);return caught;};
  try{
   assert.equal(runtime.btrcTrafficAvailable(),complete);
   for(const [who,status] of [[{...env,actor:null},401],[{...env,actor:{...env.actor,permissions:[]}},403],[{...env,tenant:"wrong-tenant",PAYMENT_POLICY_MODE:"owner_standalone"},403]]){
    const n=queries.length;await denied(call(runtime.graph,route+"?"+reportQuery,who),status);await denied(call(runtime.exportReport,"/reports/btrc-export?report=traffic&format=csv&"+reportQuery,who),status);assert.ok(!queries.slice(n).some(optionalRead));assert.equal(auditCount(),0);
   }
   registry.exec("UPDATE saas_module_grants SET enabled=0");
   const offStart=queries.length;const gate=await runtime.moduleGate(env,route);assert.equal(gate.status,403);
   await denied(call(),403);await denied(call(runtime.exportReport,"/reports/btrc-export?report=traffic&format=csv&"+reportQuery),403);
   assert.ok(!queries.slice(offStart).some(optionalRead));assert.equal(auditCount(),0);registry.exec("UPDATE saas_module_grants SET enabled=1");
   if(mode==="fault")globalThis.fixtureTrafficServerFault=true;
   if(mode!=="present"){
    const n=queries.length,error=await denied(call(),mode==="fault"?503:404);assert.equal(error.headers.get("Cache-Control"),"private, no-store");assert.doesNotMatch(await error.text(),/PRIVATE_TRAFFIC_FIXTURE_FAULT/);
    await denied(call(runtime.exportReport,"/reports/btrc-export?report=traffic&format=pdf&"+reportQuery),mode==="fault"?503:404);
    assert.ok(!queries.slice(n).some(optionalRead));assert.equal(auditCount(),0);
   }
   if(mode==="fault")globalThis.fixtureTrafficServerFault=false;
   if(mode==="present"){
    const result=await call();assert.deepEqual(result.routers.map(r=>r.id),[1]);assert.deepEqual(result.interfaces.map(x=>x.name),["wan"]);
    assert.deepEqual(result.samples.map(r=>[r.period,r.samples,r.average_rx_bps,r.average_tx_bps]),[["2026-10-01",2,20000000,4000000],["2026-10-02",1,5000000,1000000]]);
    await denied(call(runtime.graph,route+"?router_id=2&interface=wan&from=2026-10-01&to=2026-10-02"),403);
    await denied(call(runtime.graph,route+"?router_id=1&interface=unshared&from=2026-10-01&to=2026-10-02"),403);
    await denied(call(runtime.graph,route+"?router_id=1&interface=disabled&from=2026-10-01&to=2026-10-02"),403);
    await denied(call(runtime.graph,route+"?router_id=1&interface=wan&from=2026-02-31&to=2026-10-01"),400);
    await denied(call(runtime.exportReport,"/reports/btrc-export?report=traffic&format=csv&"+reportQuery,{...env,actor:{...env.actor,permissions:["btrc.traffic_graph.view"]}}),403);
    assert.equal(auditCount(),0);
    const csv=await call(runtime.exportReport,"/reports/btrc-export?report=traffic&format=csv&"+reportQuery);assert.match(csv.headers.get("Content-Type"),/text\/csv/);const text=await csv.text();assert.match(text,/Period \(Asia\/Dhaka\),Router,Interface,Sample count,Average RX Mbps/);assert.match(text,/"2026-10-01","Fixture authorized router","wan","2","20.00","4.00"/);assert.doesNotMatch(text,/Other POP|unshared|888|999/);
    const pdf=await call(runtime.exportReport,"/reports/btrc-export?report=traffic&format=pdf&"+reportQuery);assert.equal(pdf.headers.get("Content-Type"),"application/pdf");const pdfBody=new TextDecoder().decode(await pdf.arrayBuffer());assert.match(pdfBody,/^%PDF/);assert.match(pdfBody,/Fixture White Label/);assert.match(pdfBody,/Recorded daily average throughput/);
    assert.equal(auditCount(),2);assert.ok(sql.prepare("SELECT action FROM erp_audit_logs").all().every(r=>r.action==="btrc.traffic_graph.export"));
   }
   // A real sibling report remains usable with the optional traffic module absent or faulting.
   const dis=await call(runtime.exportReport,"/reports/btrc-export?report=dis&format=csv&month=2026-10",{...env,actor:{staffId:9,role:"admin",permissions:["btrc.dis.view","btrc.dis.export"]}});
   assert.match(await dis.text(),/fixture-dis-subscriber/);
   if(mode==="missing-ui"||mode==="missing-server"){console.log("PASS "+mode+": partial physical removal denies native graph and shared export, no optional reads, DIS export remains");continue;}
   await build({root,configFile:false,logLevel:"error",plugins:[browserOnly],esbuild:{jsx:"automatic"},build:{manifest:true,minify:false}});
   const dist=path.join(root,"dist"),manifest=JSON.parse(fs.readFileSync(path.join(dist,".vite/manifest.json"),"utf8"));
   assert.equal(Object.keys(manifest).filter(p=>p.includes("TrafficGraph.tsx")).length,complete?1:0);
   assert.ok(!Object.keys(manifest).some(p=>p.includes("report.server.ts")));
   const served=[],requests=[];const server=http.createServer(async(req,res)=>{
    try{
     const url=new URL(req.url,"http://fixture.invalid");let response;
     if(url.pathname==="/fixture/native-navigation")response=Response.json({available:!(await runtime.moduleGate(env,route))&&runtime.btrcTrafficAvailable()});
     else if(url.pathname==="/fixture/native-loader"){requests.push("loader");const result=await call(runtime.graph,route+url.search);response=result instanceof Response?result:Response.json(result);}
     else if(url.pathname==="/reports/btrc-export")response=await call(runtime.exportReport,url.pathname+url.search);
     if(response){res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));return;}
     const filename=path.resolve(dist,"."+(url.pathname==="/"||url.pathname===route?"/index.html":url.pathname));
     if(!filename.startsWith(dist+"/")||!fs.existsSync(filename)){res.writeHead(404).end();return;}
     served.push(url.pathname);res.writeHead(200,{"Content-Type":filename.endsWith(".js")?"application/javascript":filename.endsWith(".css")?"text/css":"text/html"});res.end(fs.readFileSync(filename));
    }catch(error){const r=error instanceof Response?error:new Response("Fixture error",{status:503});res.writeHead(r.status,Object.fromEntries(r.headers));res.end(await r.text());}
   });
   await new Promise(ok=>server.listen(0,"127.0.0.1",ok));
   const origin="http://127.0.0.1:"+server.address().port,page=await browser.newPage({viewport:{width:390,height:850}});
   try{
    await page.addInitScript(()=>localStorage.setItem("jupiter-ui-language","en"));
    await page.route("**/*",r=>{assert.equal(new URL(r.request().url()).origin,origin,"No collector/provider requests");return r.continue();});
    await page.goto(origin);await page.getByText("Existing sibling BTRC report remains usable").waitFor();
    const nav=page.getByRole("link",{name:"Traffic Graph"});
    assert.equal(await nav.count(),complete?1:0);assert.ok(!served.some(p=>p.includes("TrafficGraph")));assert.equal(requests.length,0);
    if(complete)await nav.click();else await page.goto(origin+route+"?"+reportQuery);
    if(mode==="present"){
     await page.getByRole("heading",{name:"BTRC Network Traffic Graph"}).waitFor();
     assert.match(await page.locator("main").innerText(),/Fixture authorized router/);
     assert.ok(await page.getByRole("img",{name:"Read-only average network throughput by day"}).isVisible());
     assert.ok(await page.getByRole("link",{name:"Download CSV"}).isVisible());
     assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    }else{
     await page.getByRole("alert").waitFor();assert.doesNotMatch(await page.locator("body").innerText(),/PRIVATE_TRAFFIC_RENDER_FAULT|PRIVATE_TRAFFIC_FIXTURE_FAULT/);
     assert.equal(await page.getByRole("link",{name:"Download CSV"}).count(),0);
    }
    await page.getByRole("link",{name:"Other BTRC report",exact:true}).click();await page.getByText("Existing sibling BTRC report remains usable").waitFor();
    if(mode==="present"){
     registry.exec("UPDATE saas_module_grants SET enabled=0");await page.goto(origin);await page.getByText("Existing sibling BTRC report remains usable").waitFor();assert.equal(await nav.count(),0);await page.goto(origin+route+"?"+reportQuery);await page.getByRole("alert").waitFor();assert.equal(await page.getByRole("link",{name:"Download CSV"}).count(),0);
    }
    assert.equal(await page.getByText("Fixture ERP shell").count(),1);
    console.log("PASS "+mode+": real Vite client/SSR, native graph and export scope, OFF/absence/fault, sibling BTRC remains, no external requests");
   }finally{await page.close();await new Promise(ok=>server.close(ok));}
  }finally{delete globalThis.fixtureTrafficServerFault;sql.close();registry.close();fs.rmSync(root,{recursive:true,force:true});roots.splice(roots.indexOf(root),1);}
 }
}finally{await browser.close();for(const root of roots)fs.rmSync(root,{recursive:true,force:true});}
