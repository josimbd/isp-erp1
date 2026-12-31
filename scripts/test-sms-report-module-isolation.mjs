import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import {pathToFileURL} from "node:url";
import {createRequire} from "node:module";
import {DatabaseSync} from "node:sqlite";
import {build} from "vite";
import ts from "typescript";
const {chromium}=createRequire(import.meta.url)("playwright");
const repo=process.cwd(),leaf="src/modules/SMS_Gateway/delivery-report";
const noHardware={name:"fixture-no-hardware",resolveId(s){if(s==="cloudflare:sockets")return "\0fixture-no-hardware";},load(id){if(id==="\0fixture-no-hardware")return 'export const connect=()=>{throw Error("Fixture prohibits device connections")};';}};
const fixtureAuth={name:"synthetic-session-boundary",enforce:"pre",transform(code,id){if(!id.endsWith("/app/lib/auth.server.ts"))return;const sf=ts.createSourceFile(id,code,ts.ScriptTarget.Latest,true),fn=sf.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==="getStaffSession");assert.ok(fn?.body);return code.slice(0,fn.body.getStart(sf))+"{ return (env as AuthEnv & {actor?:StaffSession}).actor??null; }"+code.slice(fn.body.end);}};
const browserRoute={name:"browser-native-route-server-export-strip",enforce:"pre",transform(code,id){
 if(!id.endsWith("/app/routes/module-placeholder.tsx"))return;
 const sf=ts.createSourceFile(id,code,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);const server=sf.statements.filter(n=>ts.isFunctionDeclaration(n)&&["loader","action"].includes(n.name?.text));assert.equal(server.length,2);
 // Match React Router's client separation; the actual native module component,
 // hooks, settings sibling and lazy report remain unmodified.
 for(const n of server.reverse())code=code.slice(0,n.getStart(sf))+code.slice(n.end);
 return code;
 }};
const entry='import React from "react";import {createRoot} from "react-dom/client";import {createMemoryRouter,RouterProvider} from "react-router";import Workspace from "./app/routes/module-placeholder";async function data(){const r=await fetch("/fixture/workspace");if(!r.ok)throw new Response(await r.text(),{status:r.status});return r.json();}const router=createMemoryRouter([{path:"/modules/:module",loader:data,Component:Workspace}],{initialEntries:["/modules/sms"]});createRoot(document.getElementById("root")).render(<div className="j-content"><RouterProvider router={router}/></div>);';
const serverEntry='export {loader as report} from "./app/routes/api.sms-logs";export {loader as workspace} from "./app/routes/module-placeholder";export {smsReportAvailable} from "./app/lib/sms-report-module.server";';
function fixture(){
 const db=new DatabaseSync(":memory:"),reads=[];const fixturePhone="01"+7+String(crypto.getRandomValues(new Uint32Array(1))[0]%100000000).padStart(8,"0");
 db.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);
 INSERT INTO settings VALUES('sms_module_enabled','1',datetime('now')),('sms_balance:owner_standalone:khudebarta_v2','{"amount":123,"unit":"sms","source":"manual"}',datetime('now')),('sms_balance:other:foreign_gateway','{"amount":999,"unit":"sms"}',datetime('now'));
 CREATE TABLE enterprise_staff_scopes(staff_id);CREATE TABLE staff_branch_scopes(staff_id);CREATE TABLE staff_direct_pop_scopes(staff_id);
 CREATE TABLE system_logs(id INTEGER,category TEXT,message TEXT,staff_id INTEGER,created_at TEXT);
 CREATE TABLE invoice_notifications(id INTEGER,channel TEXT,status TEXT,detail TEXT,created_at TEXT);
 CREATE TABLE invoice_notification_queue(id INTEGER,channel TEXT,status TEXT,created_at TEXT);
 CREATE TABLE notification_outbox(id INTEGER,channel TEXT,status TEXT,support_tenant TEXT,support_stage TEXT,created_at TEXT,sent_at TEXT);
 INSERT INTO system_logs VALUES(1,'sms','{"status":"accepted","transport":"vault","provider":"khudebarta_v2","phone":"***1234","request_preview":"fixture-diagnostic","provider_message_id":"fixture","provider_profile_id":"fixture","delivery_status":"delivered"}',1,datetime('now')),(3,'sms-auto-diagnostic','{"tenant":"foreign","status":"accepted","phone":"***9999","request_preview":"foreign-diagnostic"}',1,datetime('now'));
 `);
 db.prepare("INSERT INTO system_logs VALUES(2,'sms',?,1,datetime('now'))").run(JSON.stringify({status:"unknown",transport:"vault",phone:fixturePhone,retry_envelope:"private-opaque-key"}));
 const adapter={prepare(s){reads.push(s);const bind=(...v)=>({async all(){return{results:db.prepare(s).all(...v)}},async first(){return db.prepare(s).get(...v)??null},async run(){throw Error("No SQL mutation allowed")}});return {...bind(),bind};}};
 return {db,reads,fixturePhone,env:{DB:adapter,PAYMENT_POLICY_MODE:"owner_standalone",actor:{staffId:1,name:"Fixture owner",email:"fixture@example.invalid",role:"admin",permissions:["roles.manage"]}}};
}
const modes=["present","absent","fault","missing-ui","missing-server"],roots=[];
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||process.env.BROWSER_BIN||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
try{for(const mode of process.env.SMS_REPORT_MODE==="remaining"?modes.slice(1):process.env.SMS_REPORT_MODE?[process.env.SMS_REPORT_MODE]:modes){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),"sms-report-isolation-"));roots.push(root);
 for(const dir of ["app","src","docs","packages","workers"])fs.cpSync(path.join(repo,dir),path.join(root,dir),{recursive:true});fs.symlinkSync(path.join(repo,"node_modules"),path.join(root,"node_modules"),"dir");fs.writeFileSync(path.join(root,"package.json"),'{"type":"module"}');
 const f=path.join(root,leaf);if(mode==="absent")fs.rmSync(f,{recursive:true});if(mode==="missing-ui")fs.rmSync(path.join(f,"SmsDeliveryReport.tsx"));if(mode==="missing-server")fs.rmSync(path.join(f,"report.server.ts"));
 if(mode==="fault"){fs.renameSync(path.join(f,"report.server.ts"),path.join(f,"original.server.ts"));fs.writeFileSync(path.join(f,"report.server.ts"),'import {createSmsReportReader as actual} from "./original.server";export function createSmsReportReader(...args){if(globalThis.smsReportFault)throw Error("PRIVATE_REPORT_FAULT");return actual(...args)}');fs.writeFileSync(path.join(f,"SmsDeliveryReport.tsx"),'export default function Fault(){throw Error("PRIVATE_RENDER_FAULT")}');}
 fs.writeFileSync(path.join(root,"index.html"),'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="/entry.tsx"></script>');fs.writeFileSync(path.join(root,"entry.tsx"),entry);fs.writeFileSync(path.join(root,"server.ts"),serverEntry);
 await build({root,configFile:false,logLevel:"error",plugins:[noHardware,fixtureAuth],esbuild:{jsx:"automatic"},build:{ssr:"server.ts",outDir:"server-dist",minify:false,rollupOptions:{output:{entryFileNames:"server.mjs"}}}});
 const runtime=await import(pathToFileURL(path.join(root,"server-dist/server.mjs")).href),{db,reads,fixturePhone,env}=fixture(),full=mode==="present"||mode==="fault";
 const call=(q="",actor=env.actor,extra={})=>runtime.report({request:new Request("https://fixture.invalid/api/sms-logs"+q),context:{cloudflare:{env:{...env,actor,...extra}}}});
 const workspace=()=>runtime.workspace({request:new Request("https://fixture.invalid/modules/sms"),params:{module:"sms"},context:{cloudflare:{env}}});
 const optional=s=>/system_logs|invoice_notifications|notification_outbox|invoice_notification_queue|sms_delivery_projection|FROM sms_logs/.test(s);
 const noRead=async(fn,status)=>{const n=reads.length;const r=await fn();assert.equal(r.status,status,await r.clone().text());assert.ok(!reads.slice(n).some(optional));return r;};
 assert.equal(runtime.smsReportAvailable(),full);assert.equal((await workspace()).smsReportAvailable,full);
 for(const query of ["","?scope=balances"]){
  await noRead(()=>call(query,null),401);await noRead(()=>call(query,{...env.actor,role:"staff"}),403);await noRead(()=>call(query,{...env.actor,permissions:[]}),403);
  await noRead(()=>call(query,env.actor,{PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"other",PAYMENT_POLICY_DB:{}}),403);
  for(const table of ["enterprise_staff_scopes","staff_branch_scopes","staff_direct_pop_scopes"]){db.exec("INSERT INTO "+table+" VALUES(1)");await noRead(()=>call(query),403);db.exec("DELETE FROM "+table);}
 }
 db.exec("UPDATE settings SET value='0' WHERE key='sms_module_enabled'");await noRead(()=>call(),403);assert.equal((await workspace()).smsReportAvailable,false);
 const balances=await (await noRead(()=>call("?scope=balances"),200)).json();assert.deepEqual(Object.keys(balances.balances),["khudebarta_v2"]);assert.equal(balances.balances.khudebarta_v2.amount,123);assert.equal(balances.data,undefined);db.exec("UPDATE settings SET value='1' WHERE key='sms_module_enabled'");
 if(mode==="fault")globalThis.smsReportFault=true;
 if(mode!=="present"){const r=await noRead(()=>call(),mode==="fault"?503:404);assert.doesNotMatch(await r.text(),/PRIVATE_REPORT_FAULT/);}
 if(mode==="fault")globalThis.smsReportFault=false;
 if(full){const r=await call("?q=1234");assert.equal(r.status,200);const data=await r.json();assert.equal(data.data.length,1);assert.equal(data.data[0].recipient,"***1234");assert.equal(data.data[0].delivery_status,"delivered");assert.equal(data.kpi.today,1);
 const raw=await (await call()).text();assert.ok(!raw.includes(fixturePhone));assert.doesNotMatch(raw,/private-opaque-key|foreign-diagnostic|foreign_gateway/);}
 await noRead(()=>call("?scope=balances"),200);
 if(mode.startsWith("missing-")){db.close();console.log("PASS "+mode+": native report denies, balance-only configuration remains scoped");continue;}
 await build({root,configFile:false,logLevel:"error",plugins:[noHardware,browserRoute],esbuild:{jsx:"automatic"},build:{outDir:"dist"}});
 let reportHits=0,balanceHits=0;const host=http.createServer(async(req,res)=>{try{
  const u=new URL(req.url,"http://local");if(req.method!=="GET"){res.statusCode=405;res.end("Fixture forbids mutation");return;}
  if(u.pathname==="/fixture/workspace"){res.setHeader("Content-Type","application/json");res.end(JSON.stringify(await workspace()));return;}
  if(u.pathname==="/api/sms-logs"){if(u.searchParams.get("scope")==="balances")balanceHits++;else reportHits++;const r=await call(u.search);res.statusCode=r.status;res.setHeader("Content-Type","application/json");res.end(await r.text());return;}
  const file=path.join(root,"dist",u.pathname.startsWith("/assets/")?u.pathname:"index.html");res.setHeader("Content-Type",file.endsWith(".js")?"text/javascript":file.endsWith(".css")?"text/css":"text/html");res.end(fs.readFileSync(file));
 }catch(e){res.statusCode=e instanceof Response?e.status:500;res.end("Fixture failure");}});await new Promise(r=>host.listen(0,"127.0.0.1",r));
 const page=await browser.newPage({viewport:{width:390,height:844}});const external=[];await page.addInitScript(()=>localStorage.setItem("jupiter-ui-language","en"));try{const base="http://127.0.0.1:"+host.address().port;await page.route("**/*",r=>{if(!r.request().url().startsWith(base)||r.request().method()!=="GET"){external.push(r.request().url());return r.abort();}return r.continue();});await page.goto(base+"/modules/sms");await page.getByText("SMS Gateways & API Configuration",{exact:true}).waitFor();await page.getByText("123 SMS",{exact:true}).waitFor();
 const rail=page.getByRole("button",{name:"SMS sections"});if(await rail.isVisible())await rail.click();
 const logTab=page.getByRole("button",{name:"Live SMS API & Delivery Logs"});assert.equal(await logTab.count(),full?1:0);
 if(full){await logTab.click();if(mode==="present"){await page.getByText("***1234",{exact:true}).waitFor();db.exec("UPDATE settings SET value='0' WHERE key='sms_module_enabled'");await page.getByRole("button",{name:"Apply filters"}).click();await page.getByText("SMS Gateways & API Configuration",{exact:true}).waitFor();}else await page.getByText("SMS Gateways & API Configuration",{exact:true}).waitFor();}
 assert.equal(await logTab.count(),0);await page.getByText("123 SMS",{exact:true}).waitFor();await page.clock.install();const n=reportHits;await page.clock.fastForward(121000);assert.equal(reportHits,n);assert.equal(external.length,0);assert.ok(balanceHits>0);if(!full)assert.equal(reportHits,0);
 }catch(error){console.error("Synthetic UI state:",(await page.locator("body").innerText()).slice(0,500));throw error;}finally{await page.close();await new Promise(r=>host.close(r));db.close();}
 console.log("PASS "+mode+": actual native SMS workspace/report, scoped masked logs, OFF/absence/fault polling and unchanged cached balance/configuration");
}}finally{await browser.close();for(const r of roots)fs.rmSync(r,{recursive:true,force:true});}
