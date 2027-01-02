// Actual POP route + additive migration in isolated SQLite. No production,
// payment, router, wallet, or authentication bypass outside this fixture.
import assert from "node:assert/strict";
import fs from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {build} from "esbuild";
import {createRequire} from "node:module";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {createMemoryRouter,RouterProvider} from "react-router";
const require=createRequire(import.meta.url);
const output=(await build({stdin:{resolveDir:process.cwd(),contents:`
 export {loader,action,default as Page} from "./app/routes/pop.$section";
 export {namedTariffAction} from "./app/lib/pop-named-tariff.server";
 export {tariffRechargeDuration,monthDays} from "./app/lib/pop-named-tariff";
 export {UiLanguageContext} from "./app/lib/ui-language-context";
`},bundle:true,write:false,platform:"node",format:"cjs",jsx:"automatic",loader:{".css":"empty"},external:["react","react/*","react-router"],
 plugins:[{name:"local-pop-tariff-auth",setup(build){
  build.onResolve({filter:/(?:auth|package-tariff|ui-fields)\.server$/},args=>({path:args.path.split("/").pop(),namespace:"fixture"}));
  build.onLoad({filter:/.*/,namespace:"fixture"},args=>({contents:args.path==="auth.server"?
   'export const getStaffSession=async env=>env.actor;export const isSameOrigin=(request)=>request.headers.get("Origin")===new URL(request.url).origin;export const hasPermission=(a,p)=>a.permissions.includes("*")||a.permissions.includes(p);':
   args.path==="package-tariff.server"?'export const packageAdministration=async(db,actor)=>actor.staffId===1?{tariffsReady:true,policy:null,branches:[],pops:[],rates:[],merchants:[]}:null;export const savePackageAdministration=()=>{throw Error("Unrelated matrix write")};':
   'export const captureFields=()=>{throw Error("Unrelated form call")};export const fieldInput=captureFields;export const fieldWrites=captureFields;export const formSections=captureFields;'}));
 }}]})).outputFiles[0].text;
const module={exports:{}};new Function("module","exports","require",output)(module,module.exports,require);
const {loader,action,Page,namedTariffAction,tariffRechargeDuration,monthDays,UiLanguageContext}=module.exports;
const sql=new DatabaseSync(":memory:");
sql.exec(`
 PRAGMA foreign_keys=ON;
 CREATE TABLE staff(id INTEGER PRIMARY KEY,name,role,is_active);
 CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled);
 CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id);
 CREATE TABLE staff_direct_pop_scopes(staff_id,pop_id);
 CREATE VIEW enterprise_staff_scopes AS SELECT staff_id,branch_id,pop_id FROM staff_branch_scopes UNION ALL SELECT staff_id,NULL,pop_id FROM staff_direct_pop_scopes;
 CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT UNIQUE);
 CREATE TABLE tenant_installation_state(tenant_id TEXT);
 CREATE TABLE branches(id INTEGER PRIMARY KEY,name,status);
 CREATE TABLE pops(id INTEGER PRIMARY KEY,name,branch_id,pop_mode,status,archived_at,pop_code,zone_id,sub_zone_id,box_id);
 CREATE TABLE config_options(id,name,category,status,parent_id);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,name,speed_mbps,price,duration_days,is_active,mikrotik_router_id,network_protocol,mikrotik_profile_name);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name,is_active,branch_id,pop_id);
 CREATE TABLE mikrotik_managed_routers(router_id INTEGER PRIMARY KEY,tenant_id);
 CREATE TABLE mikrotik_ppp_profiles(router_id,profile_name,UNIQUE(router_id,profile_name));
 CREATE TABLE package_tariff_rates(package_id INTEGER REFERENCES packages(id),scope TEXT,monthly_minor INTEGER,buy_minor INTEGER,sell_minor INTEGER,use_global INTEGER,PRIMARY KEY(package_id,scope));
 CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);
 CREATE TABLE pop_tariffs(id INTEGER PRIMARY KEY,pop_id,name,monthly_charge,created_at);
 CREATE TABLE invoice_tariff_settlements(payment_id INTEGER PRIMARY KEY,buy_minor,sell_minor,wholesale_minor);
 CREATE TABLE reseller_wallet_entries(id INTEGER PRIMARY KEY,delta_minor,ref);
 INSERT INTO staff VALUES(1,'Fixture Owner','super_admin',1),(2,'Scoped admin','admin',1),(3,'Staff','staff',1),(4,'Disabled','admin',0),(5,'Direct scope admin','admin',1),(6,'Login off','admin',1);
 INSERT INTO hrm_staff_account_controls VALUES(6,0);
 INSERT INTO staff_branch_scopes VALUES(2,10,1);
 INSERT INTO staff_direct_pop_scopes VALUES(5,3);
 INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');
 INSERT INTO tenant_installation_state VALUES('owner_standalone');
 INSERT INTO branches VALUES(10,'North','active'),(20,'South','active');
 INSERT INTO pops VALUES(1,'MAC POP',10,'mac_reseller','active',NULL,'MAC',NULL,NULL,NULL),(2,'ISP POP',20,'own','active',NULL,'ISP',NULL,NULL,NULL),
  (3,'Direct POP',NULL,'mac_reseller','active',NULL,'DIR',NULL,NULL,NULL),(4,'Archived POP',20,'own','active','2026-01-01','OLD',NULL,NULL,NULL);
 INSERT INTO packages VALUES(1,'Plan A',20,500,30,1,11,'pppoe','Residential'),(2,'Plan B',40,700,30,1,11,'static-ip',NULL),(3,'Disabled plan',10,250,30,0,11,'pppoe','Residential');
 INSERT INTO erp_mikrotik_routers VALUES(11,'Head server',1,NULL,NULL),(12,'North server',1,10,1),(13,'Foreign server',1,NULL,NULL),(14,'Disabled server',0,NULL,NULL);
 INSERT INTO mikrotik_managed_routers VALUES(11,'owner_standalone'),(12,'owner_standalone'),(13,'foreign');
 INSERT INTO mikrotik_ppp_profiles VALUES(11,'Residential'),(12,'North only'),(13,'Foreign');
 INSERT INTO package_tariff_rates VALUES(1,'global',50000,35000,50000,0),(1,'branch:10',51000,36000,51000,0),(1,'pop:1',52000,37000,52000,0),(1,'pop:3',53000,38000,53000,0),(2,'global',70000,50000,70000,0);
 INSERT INTO pop_tariffs VALUES(1,1,'Legacy register A',123,'2026-01-01'),(2,2,'Legacy register B',999,'2026-01-01');
 INSERT INTO invoice_tariff_settlements VALUES(1,37000,52000,37000); INSERT INTO reseller_wallet_entries VALUES(1,80000,'operator:preserved');
`);
let beforeInsert=null;
const queries=[];
const DB={prepare(query){let args=[];return{
 bind(...values){args=values;return this},
 first(){queries.push(query);return sql.prepare(query).get(...args)??null},
 all(){queries.push(query);return {results:sql.prepare(query).all(...args)}},
 run(){queries.push(query);if(beforeInsert&&query.includes("INSERT INTO pop_named_tariff_revisions")){const fn=beforeInsert;beforeInsert=null;fn();}
   const result=sql.prepare(query).run(...args);return {meta:{changes:result.changes,last_row_id:result.lastInsertRowid}};}
}}};
const admin={staffId:1,role:"super_admin",permissions:["*"]},staff={staffId:3,role:"staff",permissions:["branches.manage"]};
const env=(actor=admin,extra={})=>({DB,actor,PAYMENT_POLICY_MODE:"owner_standalone",...extra});
const url="https://fixture.invalid/pop/tariff-config";
const read=(suffix="",actor=admin,extra={})=>loader({context:{cloudflare:{env:env(actor,extra)}},params:{section:"tariff-config"},request:new Request(url+suffix)});
const form=(intent,draft,extra={})=>{const f=new FormData();f.set("intent",intent);if(draft)f.set("draft",JSON.stringify(draft));for(const [k,v]of Object.entries(extra))f.set(k,String(v));return f;};
const call=(f,actor=admin,extra={},origin="https://fixture.invalid")=>action({context:{cloudflare:{env:env(actor,extra)}},params:{section:"tariff-config"},request:new Request(url,{method:"POST",body:f,headers:{Origin:origin}})});
const data=()=>sql.prepare("SELECT * FROM package_tariff_rates ORDER BY scope,package_id").all();
const audits=()=>sql.prepare("SELECT * FROM erp_audit_logs").all();
const history=()=>sql.prepare("SELECT * FROM pop_named_tariff_revisions ORDER BY revision").all();
const oldReceipts=()=>JSON.stringify([sql.prepare("SELECT * FROM invoice_tariff_settlements").all(),sql.prepare("SELECT * FROM reseller_wallet_entries").all(),sql.prepare("SELECT * FROM pop_tariffs").all()]);
const initialReceipts=oldReceipts(),originalRates=data();
const render=async (loaderData,lang,suffix="")=>{
 const h=React.createElement,router=createMemoryRouter([{id:"pop",path:"/pop/tariff-config",element:h(UiLanguageContext.Provider,{value:lang},h(Page))}],{initialEntries:["/pop/tariff-config"+suffix],hydrationData:{loaderData:{pop:loaderData}}});
 try{return renderToStaticMarkup(h(RouterProvider,{router}));}finally{router.dispose();}
};
await assert.rejects(()=>read("",null),e=>e.status===403);
assert.equal((await read()).tariffs.tariffsReady,true);
const setup=await read("?view=tariffs");assert.equal(setup.namedTariffs.ready,false);
assert.match(await render(setup,"en"),/Named tariff setup is pending/);
assert.equal((await read("?view=matrix")).tariffs.tariffsReady,true);
assert.equal((await read("?scope=pop:1")).tariffs.tariffsReady,true);
assert.equal((await read("?view=register")).rows.length,2);
assert.deepEqual(data(),originalRates);
sql.exec(fs.readFileSync("migrations/2026-12-31-pop-named-tariffs-review.sql","utf8"));
const draft={id:null,revision:0,name:"Shared named POP tariff",type:"custom",applyMinimum:true,popIds:[1,2],packages:[
 {packageId:1,serverId:11,protocol:"pppoe",profile:"Residential",validityDays:30,minimumDays:7,monthlyMinor:55000,buyMinor:38000,sellMinor:56000},
 {packageId:2,serverId:11,protocol:"static-ip",profile:null,validityDays:20,minimumDays:5,monthlyMinor:75000,buyMinor:52000,sellMinor:76000}
]};
for(const actor of [staff,{...admin,staffId:2},{...admin,staffId:5},{...admin,staffId:4},{...admin,staffId:6}])
 await assert.rejects(()=>call(form("pop-tariff-preview",draft),actor),e=>e.status===403);
assert.equal((await call(form("pop-tariff-preview",draft),admin,{},"https://wrong.invalid")).status,403);
await assert.rejects(()=>call(form("pop-tariff-preview",draft),admin,{PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"foreign",PAYMENT_POLICY_DB:{}}),e=>e.status===403);
assert.deepEqual((await read("?view=tariffs",{...admin,staffId:2})).rows.map(x=>x.name),["Legacy register A"]);
const p=await call(form("pop-tariff-preview",draft));
assert.equal(p.preview.assignments.length,4);
assert.deepEqual(p.preview.assignments.find(x=>x.pop==="MAC POP"&&x.package==="Plan A").before,[52000,37000,52000,0]);
assert.deepEqual(data(),originalRates);assert.equal(audits().length,0);assert.equal(history().length,0);
await assert.rejects(()=>call(form("pop-tariff-save",draft,{preview_token:p.preview.token})),e=>e.status===409);
assert.deepEqual(data(),originalRates);
for(const bad of [
 {...draft,popIds:[4]}, {...draft,packages:[{...draft.packages[0],serverId:13,profile:"Foreign"}]},
 {...draft,packages:[{...draft.packages[0],serverId:12,profile:"North only"}]},
 {...draft,packages:[{...draft.packages[0],profile:"North only"}]},
 {...draft,packages:[{...draft.packages[0],validityDays:3,minimumDays:7}]},
 {...draft,packages:[{...draft.packages[0],protocol:"static-ip",profile:"Residential"}]},
 {...draft,packages:[{...draft.packages[0],sellMinor:1}]},
 {...draft,packages:[draft.packages[0],draft.packages[0]]}
]){
 const outcome=await call(form("pop-tariff-preview",bad));assert.ok(outcome.error,JSON.stringify(outcome));
}
assert.equal(history().length,0);assert.deepEqual(data(),originalRates);
// A changed canonical rate between Preview and Save, and specifically a race
// immediately before INSERT, cannot overwrite a newer rate or post a revision.
sql.exec("UPDATE package_tariff_rates SET buy_minor=37500 WHERE scope='pop:1' AND package_id=1");
await assert.rejects(()=>call(form("pop-tariff-save",draft,{preview_token:p.preview.token,confirm_rates:"on"})),e=>e.status===409);
assert.equal(history().length,0);
const race=await call(form("pop-tariff-preview",draft));
beforeInsert=()=>sql.exec("UPDATE package_tariff_rates SET buy_minor=35500 WHERE scope='global' AND package_id=1");
await assert.rejects(()=>call(form("pop-tariff-save",draft,{preview_token:race.preview.token,confirm_rates:"on"})),e=>e.status===409);
assert.equal(history().length,0);assert.equal(audits().length,0);
assert.equal(sql.prepare("SELECT buy_minor FROM package_tariff_rates WHERE scope='pop:1' AND package_id=1").get().buy_minor,37500);
const fresh=await call(form("pop-tariff-preview",draft));
assert.match((await call(form("pop-tariff-save",draft,{preview_token:fresh.preview.token,confirm_rates:"on"}))).message,/saved/i);
assert.equal(history().length,1);assert.equal(audits().length,1);
assert.deepEqual(data().filter(r=>r.scope==="pop:1"||r.scope==="pop:2").map(r=>[r.package_id,r.scope,r.buy_minor,r.sell_minor]),[[1,"pop:1",38000,56000],[2,"pop:1",52000,76000],[1,"pop:2",38000,56000],[2,"pop:2",52000,76000]]);
assert.equal(sql.prepare("SELECT buy_minor FROM package_tariff_rates WHERE scope='pop:3'").get().buy_minor,38000);
assert.equal(sql.prepare("SELECT buy_minor FROM package_tariff_rates WHERE scope='branch:10'").get().buy_minor,36000);
assert.equal(oldReceipts(),initialReceipts);
const created=history()[0],id=created.tariff_id;
const workspace=await read();assert.equal(workspace.namedTariffs.groups[0].name,draft.name);
assert.equal(workspace.namedTariffs.groups[0].pops.length,2);assert.equal(workspace.namedTariffs.groups[0].packages.length,2);
for(const lang of ["en","bn"]){
 const html=await render(workspace,lang);assert.match(html,/Shared named POP tariff/);assert.match(html,/MAC POP/);assert.match(html,/Residential/);
 assert.match(html,lang==="en"?/POP Tariffs/:/পপ ট্যারিফ/);
 const editor=await read("?view=tariffs&edit="+id);const editMarkup=await render(editor,lang,"?view=tariffs&edit="+id);
 assert.match(editMarkup,/Residential/);assert.match(editMarkup,/name="intent" value="pop-tariff-preview"/);
 assert.doesNotMatch(editMarkup,/Foreign server|Foreign<\/option>/);
}
const same={...draft,id,revision:1};
const samePreview=await call(form("pop-tariff-preview",same));
assert.match((await call(form("pop-tariff-save",same,{preview_token:samePreview.preview.token,confirm_rates:"on"}))).message,/No tariff/);
assert.equal(history().length,1);assert.equal(audits().length,1);
const overlapping={...draft,name:"Other overlapping tariff"};
await assert.rejects(()=>call(form("pop-tariff-preview",overlapping)),e=>e.status===409);
const quote=days=>call(form("pop-tariff-quote",null,{tariff_id:id,pop_id:1,package_id:1,days}));
assert.match((await quote(6)).error,/between 7 and 30/);
assert.deepEqual((await quote(7)).quote.fullTermRates,[55000,38000,56000,0]);
assert.equal((await quote(30)).quote.fullTerm,true);assert.match((await quote("0x10")).error,/whole service days/);assert.match((await quote("1e1")).error,/whole service days/);assert.match((await quote(31)).error,/between 7 and 30/);
assert.equal((await call(form("pop-tariff-quote",null,{tariff_id:id,pop_id:2,package_id:1,days:1}))).quote.minimum,1);
await assert.rejects(()=>call(form("pop-tariff-quote",null,{tariff_id:id,pop_id:3,package_id:1,days:7})),e=>e.status===404);
assert.equal(monthDays(new Date("2028-01-31T18:00:00Z")),29,"Dhaka February leap boundary");
assert.equal(monthDays(new Date("2027-01-31T17:59:59Z")),31);
assert.equal(monthDays(new Date("2027-01-31T18:00:00Z")),28);
assert.equal(tariffRechargeDuration("date_to_date",{validityDays:31,minimumDays:7},true,"mac_reseller",28,new Date("2027-02-01T00:00:00Z")).fullTerm,true);
assert.throws(()=>tariffRechargeDuration("date_to_date",{validityDays:31,minimumDays:30},true,"mac_reseller",28,new Date("2027-02-01T00:00:00Z")),/minimum exceeds/);
assert.equal(tariffRechargeDuration("custom",{validityDays:30,minimumDays:7},false,"mac_reseller",1).minimum,1);
// Edit and remove an assignment. Preserve the old POP/package rate and all
// historical receipts. Later history filters use whole revision timestamps.
const revised={...draft,id,revision:1,popIds:[1],packages:[{...draft.packages[0],buyMinor:39000}]};
const editPreview=await call(form("pop-tariff-preview",revised));
assert.match((await call(form("pop-tariff-save",revised,{preview_token:editPreview.preview.token,confirm_rates:"on"}))).message,/saved/i);
assert.equal(history().length,2);
assert.equal(sql.prepare("SELECT buy_minor FROM package_tariff_rates WHERE scope='pop:2' AND package_id=1").get().buy_minor,38000);
assert.equal(sql.prepare("SELECT buy_minor FROM package_tariff_rates WHERE scope='pop:1' AND package_id=2").get().buy_minor,52000);
assert.equal(oldReceipts(),initialReceipts);
const log=await read("?view=tariffs&history="+id+"&server=11&package=1");
assert.equal(log.namedTariffs.history.length,2);
assert.equal(log.namedTariffs.history[1].effectiveTo,log.namedTariffs.history[0].changedAt);
sql.exec("UPDATE staff SET name='Renamed Owner' WHERE id=1");
assert.equal((await read("?view=tariffs&history="+id)).namedTariffs.history[1].changedBy,"Fixture Owner","Immutable history retains recorded actor name");
assert.match(await render(log,"en","?view=tariffs&history="+id+"&server=11&package=1"),/Tariff change log/);
assert.equal((await read("?view=tariffs&history="+id+"&server=12")).namedTariffs.history.length,0);
await assert.rejects(()=>call(form("pop-tariff-preview",same)),e=>e.status===409);
assert.throws(()=>sql.exec("UPDATE pop_named_tariff_revisions SET name='tampered'"),/immutable/);
assert.throws(()=>sql.exec("DELETE FROM pop_named_tariff_revisions"),/immutable/);
sql.exec("UPDATE staff SET name='Fixture Owner' WHERE id=1");
assert.throws(()=>sql.exec("INSERT OR REPLACE INTO pop_named_tariff_revisions SELECT * FROM pop_named_tariff_revisions LIMIT 1"),/revision changed/);
assert.equal(history().length,2);assert.equal(oldReceipts(),initialReceipts);
const dt={...draft,name:"Date to date direct POP",type:"date_to_date",popIds:[3],packages:[{...draft.packages[0],minimumDays:7}]};
const feb=new Date("2028-02-03T00:00:00Z");
const dtPreview=await namedTariffAction(env(),admin,form("pop-tariff-preview",dt),feb);
assert.equal(dtPreview.preview.draft.packages[0].validityDays,29);
await namedTariffAction(env(),admin,form("pop-tariff-save",dt,{preview_token:dtPreview.preview.token,confirm_rates:"on"}),feb);
assert.equal(history().length,3);
assert.equal(oldReceipts(),initialReceipts);
sql.close();
console.log("PASS actual named POP tariff route: scoped access, readiness/legacy links, atomic preview/save, races, no-op, immutable revision history, catalog binding, canonical rates, verified receipt/wallet/history preservation, actual EN/BN SSR and MAC duration boundaries.");
