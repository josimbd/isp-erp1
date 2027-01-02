import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {build} from "esbuild";
import {createRequire} from "node:module";
import * as XLSX from "xlsx";
import React from "react";
import {createMemoryRouter,RouterProvider} from "react-router";
import {renderToStaticMarkup} from "react-dom/server";

const dir=fs.mkdtempSync(path.join(os.tmpdir(),"fixture-monthly-audit-"));
fs.symlinkSync(path.resolve("node_modules"),path.join(dir,"node_modules"),"dir");
const actor={staffId:1,role:"admin",permissions:["*"]};
globalThis.auditFixture={actor,deniedPath:"",exports:true,tenant:"owner_standalone"};
await build({entryPoints:["app/routes/monthly-compliance-audit.tsx","app/routes/monthly-compliance-audit-export.ts","app/lib/monthly-compliance-audit.server.ts"],outdir:dir,outbase:".",bundle:true,platform:"node",format:"cjs",packages:"external",plugins:[{name:"staff and cascade fixture",setup(b){
 b.onResolve({filter:/auth\.server$|cascade\.server$|installation-identity\.server$|ui-settings\.server$|use-ui-language$/},args=>({path:args.path.split("/").at(-1),namespace:"fixture"}));
 b.onLoad({filter:/.*/,namespace:"fixture"},args=>({loader:"js",contents:({
  "auth.server":"export const getStaffSession=async()=>globalThis.auditFixture.actor;export const hasPermission=(s,p)=>s.permissions.includes('*')||s.permissions.includes(p);",
  "cascade.server":"export const cascade=async()=>({pathLevel:p=>p===globalThis.auditFixture.deniedPath?0:3,allowed:new Set(globalThis.auditFixture.exports?['billing.export','payments.export']:[])});",
  "installation-identity.server":"export const installationTenant=async()=>globalThis.auditFixture.tenant;",
  "ui-settings.server":"export const published=async()=>({revision:1,config:{branding:{companyName:'Fixture ISP',address:'Fixture address',helpline:''}}});",
  "use-ui-language":"export const useUiLanguage=()=>({t:x=>x});"
 })[args.path]}));
}}]});
const require=createRequire(import.meta.url),load=p=>require(path.join(dir,p));
const R=load("app/routes/monthly-compliance-audit.js"),E=load("app/routes/monthly-compliance-audit-export.js"),S=load("app/lib/monthly-compliance-audit.server.js");
const db=new DatabaseSync(":memory:");
db.exec(`
 CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE enterprise_staff_scopes(staff_id INTEGER);CREATE TABLE staff_branch_scopes(staff_id INTEGER);CREATE TABLE staff_direct_pop_scopes(staff_id INTEGER);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,package_id INTEGER,status TEXT,connection_date TEXT,client_code TEXT,box_id INTEGER,archived_at TEXT);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,name TEXT,speed_mbps REAL);
 CREATE TABLE config_options(id INTEGER PRIMARY KEY,parent_id INTEGER,category TEXT,name TEXT);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,amount REAL,status TEXT,issue_date TEXT,archived_at TEXT);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER,customer_id INTEGER,amount REAL,advance_amount REAL,discount_amount REAL,payment_status TEXT,payment_date TEXT);
 CREATE TABLE payment_settlements(id INTEGER PRIMARY KEY,payment_id INTEGER,invoice_id INTEGER,customer_id INTEGER,verified_at TEXT,verification_source TEXT);
 CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
 CREATE TABLE reseller_wallets(id INTEGER PRIMARY KEY,tenant_id TEXT,scope TEXT);
 CREATE TABLE reseller_wallet_entries(id INTEGER PRIMARY KEY,wallet_id INTEGER,ref TEXT,kind TEXT,delta_minor INTEGER,noted_at TEXT);
 CREATE TABLE invoice_tariff_settlements(payment_id INTEGER,invoice_id INTEGER,wallet_id INTEGER);
 CREATE TABLE accounting_vouchers(id INTEGER PRIMARY KEY,tenant_id TEXT,posted_on TEXT);CREATE TABLE accounting_postings(voucher_id INTEGER,account TEXT,amount_minor INTEGER);
 CREATE TABLE pop_funding(entry_type TEXT,amount REAL,entry_date TEXT);
 CREATE TABLE btrc_upstream_records(id INTEGER PRIMARY KEY,from_date TEXT,to_date TEXT,bandwidth_allocation REAL,source_file TEXT);
 CREATE TABLE btrc_dis_monthly_reports(report_month TEXT PRIMARY KEY,subscriber_count INTEGER,status TEXT,report_json TEXT);
 INSERT INTO packages VALUES(1,'=FORMULA',20),(2,'Unmeasured',NULL);
 INSERT INTO config_options VALUES(10,NULL,'zone','Zone A'),(11,10,'sub-zone','Sub'),(12,11,'box','Box');
 INSERT INTO customers VALUES(1,1,'active','2026-09-01','real',12,NULL),(2,1,'active','2026-09-01','synthetic',12,NULL),(3,2,'active','2026-09-01','real-2',NULL,NULL),(4,1,'inactive','2026-09-01','old',12,NULL),(5,1,'active','2026-09-01','archived',12,'2026-10-01');
 INSERT INTO settings VALUES('btrc.confirmed-synthetic.v1.owner_standalone','[{"customer_id":2,"client_code":"synthetic"}]');
 INSERT INTO invoices VALUES(1,1,100.10,'partial','2026-10-01',NULL),(2,3,200.55,'paid','2026-10-31T18:00:00Z',NULL),(3,5,500,'unpaid','2026-10-01','2026-10-15'),(4,1,100,'paid','2026-10-30',NULL);
 INSERT INTO payments VALUES(1,1,1,40.05,1.01,2.05,'completed','2026-10-02T00:00:00Z'),(2,4,1,100,0,0,'completed','2026-10-30'),(3,1,1,3,0,0,'pending','2026-10-03'),(4,2,3,200.55,0,0,'completed','2026-10-31T18:00:00Z');
 INSERT INTO payment_settlements VALUES(1,1,1,1,'2026-10-02','real-verified'),(2,2,4,1,'2026-10-30','provider-server-verify:bkash-v2-erp-test');
 INSERT INTO reseller_wallets VALUES(1,'owner_standalone','pop:1'),(2,'other','pop:2');
 INSERT INTO reseller_wallet_entries VALUES(1,1,'settlement:1','commission',400,'2026-10-02'),(2,1,'settlement:2','commission',1000,'2026-10-30'),(3,2,'settlement:1','commission',9000,'2026-10-02'),(4,1,'operator:fund','funding',50000,'2026-10-02'),(5,1,'tariff-payment:1','commission',100,'2026-10-02');
 INSERT INTO invoice_tariff_settlements VALUES(1,1,1);
 INSERT INTO accounting_vouchers VALUES(1,'owner_standalone','2026-10-01'),(2,'owner_standalone','2026-10-20'),(3,'other','2026-10-01');
 INSERT INTO accounting_postings VALUES(1,'expense',10000),(2,'expense',-1234),(3,'expense',999999);
 INSERT INTO pop_funding VALUES('expense',15.12,'2026-10-10'),('funding',30,'2026-10-10');
 INSERT INTO btrc_upstream_records VALUES(1,'2026-10-01','2026-10-31',50,NULL),(2,'2026-10-01','2026-10-31',500,'erp:btrc:inactive:v1:fixture'),(3,'2026-11-01','2026-11-30',200,NULL);
`);
db.prepare("INSERT INTO btrc_dis_monthly_reports VALUES(?,?,?,?)").run("2026-10",2,"generated",JSON.stringify({rows:[{client_username:"secret-subscriber",bandwidth_allocation_mbps:20},{client_username:"other-private",bandwidth_allocation_mbps:""}]}));
let reads=0;
function wrap(sql,args=[]){return {bind(...v){return wrap(sql,v)},async first(){reads++;return db.prepare(sql).get(...args)||null},async all(){reads++;return {success:true,results:db.prepare(sql).all(...args)}},async run(){const r=db.prepare(sql).run(...args);return {success:true,meta:{changes:Number(r.changes)}}}}}
const DB={prepare:sql=>wrap(sql),batch:async stmts=>Promise.all(stmts.map(s=>s.all()))};
const env={DB,PAYMENT_POLICY_MODE:"owner_standalone"},context={cloudflare:{env}};
const base="https://fixture.example.invalid/modules/reports/monthly-audit";
const call=q=>new URLSearchParams(q).has("format")?E.loader({request:new Request(base+"/export?"+q),context}):R.loader({request:new Request(base+"?"+q),context});
const enable=()=>db.exec("INSERT INTO settings VALUES('enterprise.owner_standalone.monthly_audit_reports','on')");
const value=(rows,k)=>rows.find(x=>x.metric===k)?.value;
try{
 assert.equal(await S.auditLinkVisible(env,new Request(base)),false);
 await assert.rejects(call("period=monthly&month=2026-10"),e=>e.status===404);
 enable();assert.equal(await S.auditLinkVisible(env,new Request(base)),true);
 for(const table of ["enterprise_staff_scopes","staff_branch_scopes","staff_direct_pop_scopes"]){
  db.exec("INSERT INTO "+table+" VALUES(1)");
  assert.equal(await S.auditLinkVisible(env,new Request(base)),false);await assert.rejects(call("format=csv&month=2026-10"),e=>e.status===403);
  db.exec("DELETE FROM "+table);
 }
 globalThis.auditFixture.actor=null;await assert.rejects(call("month=2026-10"),e=>e.status===401);globalThis.auditFixture.actor=actor;
 globalThis.auditFixture.actor={...actor,permissions:["billing.view"]};await assert.rejects(call("month=2026-10"),e=>e.status===403);globalThis.auditFixture.actor=actor;
 globalThis.auditFixture.deniedPath="/finance/journal";await assert.rejects(call("month=2026-10"),e=>e.status===403);globalThis.auditFixture.deniedPath="";
 globalThis.auditFixture.tenant="wrong";await assert.rejects(call("month=2026-10"),e=>e.status===403);globalThis.auditFixture.tenant="owner_standalone";
 await assert.rejects(call("period=custom&from=2026-02-30&to=2026-10-31"),e=>e.status===400);
 await assert.rejects(call("month=2026-10&month=2026-09"),e=>e.status===400);
 const P=S.auditPeriod(new URLSearchParams("month=2026-10"),new Date("2026-12-29T10:00:00Z"));
 assert.deepEqual(S.completeMonths(P),["2026-10"]);
 assert.deepEqual(S.completeMonths({...P,from:"2026-10-02"}),[]);
 const rows=await S.buildAudit(env,"owner_standalone",P);
 assert.equal(value(rows,"Issued bill total"),200.1);
 assert.equal(value(rows,"Completed collection"),41.06);
 assert.equal(value(rows,"Current due on selected issued bills"),158);
 assert.equal(value(rows,"Verified POP and reseller commission"),0); // Ambiguous duplicate receipt provenance excluded.
 db.exec("DELETE FROM reseller_wallet_entries WHERE id=5");
 assert.equal(value(await S.buildAudit(env,"owner_standalone",P),"Verified POP and reseller commission"),4);
 assert.equal(value(rows,"Excluded commission entries"),3);
 assert.equal(value(rows,"Recognized journal expense"),87.66);
 assert.equal(value(rows,"Recorded POP expense"),15.12);
 assert.equal(value(rows,"Recorded upstream line allocation"),50);
 assert.equal(value(rows,"Recorded qualifying subscribers"),2);
 assert.equal(value(rows,"Recorded subscriber allocation"),null);
 assert.equal(value(rows,"Historical active roster / zone / package"),null);
 assert.doesNotMatch(JSON.stringify(rows),/secret-subscriber|other-private/);
 const current=S.auditPeriod(new URLSearchParams("period=custom&from=2026-10-01&to=2026-12-29"),new Date("2026-12-29T10:00:00Z"));
 const roster=await S.buildAudit(env,"owner_standalone",current);
 assert.equal(value(roster,"Current active subscribers"),2);assert.equal(value(roster,"Zone A / =FORMULA"),1);
 const missing=await S.buildAudit(env,"owner_standalone",{...P,from:"2026-11-01",to:"2026-11-30"});
 assert.equal(value(missing,"Recorded qualifying subscribers"),null);
 globalThis.auditFixture.exports=false;await assert.rejects(call("month=2026-10&format=csv"),e=>e.status===403);globalThis.auditFixture.exports=true;
 const v=await call("month=2026-10");
 assert.equal(v.data.canExport,true);assert.equal(v.init.headers["Cache-Control"],"private, no-store");
 const router=createMemoryRouter([{path:"/",Component:R.default,loader:()=>v.data}],{initialEntries:["/"],hydrationData:{loaderData:{"0":v.data}}});
 const html=renderToStaticMarkup(React.createElement(RouterProvider,{router}));
 assert.match(html,/Monthly Compliance &amp; Finance Audit/);assert.match(html,/Download Excel/);assert.match(html,/Unavailable/);
 if(process.env.AUDIT_BROWSER_MODULE){
  const {chromium}=require(process.env.AUDIT_BROWSER_MODULE);
  const browser=await chromium.launch({headless:true,executablePath:process.env.AUDIT_BROWSER_BIN,args:["--no-sandbox","--disable-dev-shm-usage"]});
  try{
   for(const width of [360,1440]){
    const page=await browser.newPage({viewport:{width,height:900}});
    await page.route("**/*",route=>route.abort());
    await page.setContent('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;font:16px system-ui;color:#222;--color-primary:#0b6487;--color-text-main:#222;--bg-surface:white;--surface-border:#ccd5dc}</style></head><body>'+html+'</body></html>');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,"No horizontal overflow at "+width);
    for(const name of ["Download CSV","Download Excel","Download PDF"]){
     const target=page.getByRole("link",{name});assert.equal(await target.isVisible(),true);
     assert.match(await target.getAttribute("href"),/monthly-audit\/export\?.*month=2026-10/);
    }
    await page.close();
   }
   console.log("PASS actual Chromium 360px and 1440px report layout and three export links, synthetic SSR only");
  }finally{await browser.close()}
 }

 for(const format of ["csv","xlsx","pdf"]){
  const out=await call("month=2026-10&format="+format);
  assert.equal(out.headers.get("Cache-Control"),"private, no-store");
  assert.match(out.headers.get("Content-Disposition"),new RegExp("\\."+format+'"'));
  if(format==="csv"){
   const csv=await out.text();assert.match(csv,/Issued bill total/);assert.match(csv,/200.1/);assert.doesNotMatch(csv,/secret-subscriber/);
  }else if(format==="xlsx"){
   const wb=XLSX.read(await out.arrayBuffer(),{type:"array"});assert.deepEqual(wb.SheetNames,["Monthly audit"]);
   assert.equal(wb.Sheets["Monthly audit"].D2.v,200.1);
  }else{
   const body=new TextDecoder().decode(await out.arrayBuffer());assert.match(body,/^%PDF-1.4/);assert.match(body,/Fixture ISP/);
  }
 }
 assert.equal(db.prepare("SELECT count(*) n FROM erp_audit_logs WHERE action='report.export'").get().n,3);
 db.exec("UPDATE settings SET value='off' WHERE key='enterprise.owner_standalone.monthly_audit_reports'");
 assert.equal(await S.auditLinkVisible(env,new Request(base)),false);await assert.rejects(call("format=pdf&month=2026-10"),e=>e.status===404);
 assert.equal(db.prepare("SELECT count(*) n FROM invoices").get().n,4);
 console.log("PASS monthly audit real SQLite aggregates, authorization/feature fences, current roster, date boundaries, CSV/XLSX/PDF, SSR and audit-only writes");
}finally{db.close();fs.rmSync(dir,{recursive:true,force:true})}
