/* Branch/POP package tariff delete against the real tariff table, with synthetic rows.
 * Covers Head Office only access, the protected global default, the stale-rate guard,
 * the audit copy of the removed rate and the client price fallback. No live data. */
import assert from "node:assert/strict";
import fs from "node:fs";
import {createRequire} from "node:module";
import {DatabaseSync} from "node:sqlite";
import {build} from "esbuild";

const bundle=(await build({stdin:{resolveDir:process.cwd(),contents:`
 export {savePackageAdministration} from "./app/lib/package-tariff.server";
 export {retailPriceJoins,retailPriceSql} from "./app/lib/customer-package-price.server";
`},bundle:true,write:false,platform:"node",format:"cjs",jsx:"automatic",loader:{".css":"empty"},external:["react","react/*","react-router"]})).outputFiles[0].text;
const loaded={exports:{}};new Function("module","exports","require",bundle)(loaded,loaded.exports,createRequire(import.meta.url));
const {savePackageAdministration,retailPriceJoins,retailPriceSql}=loaded.exports;

const sql=new DatabaseSync(":memory:");
const migration=fs.readFileSync("migrations/2026-12-02-package-network-tariffs.sql","utf8");
const rateTable=/CREATE TABLE IF NOT EXISTS package_tariff_rates \([\s\S]*?\n\);/.exec(migration)?.[0];
assert.ok(rateTable,"Tariff table definition found in its migration");
sql.exec(`
CREATE TABLE packages(id INTEGER PRIMARY KEY,name TEXT,price REAL,is_active INTEGER DEFAULT 1,mikrotik_router_id INTEGER);
CREATE TABLE branches(id INTEGER PRIMARY KEY,name TEXT,status TEXT);
CREATE TABLE pops(id INTEGER PRIMARY KEY,name TEXT,branch_id INTEGER,status TEXT,pop_mode TEXT);
CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);
CREATE TABLE enterprise_staff_scopes(staff_id INTEGER);
CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY AUTOINCREMENT,actor_staff_id INTEGER,action TEXT NOT NULL,module TEXT NOT NULL,entity_type TEXT,entity_id TEXT,before_json TEXT,after_json TEXT,ip_hash TEXT,created_at TEXT);
${rateTable}
INSERT INTO packages(id,name,price,mikrotik_router_id) VALUES(1,'Home 20',100,7),(2,'Home 40',150,7);
INSERT INTO branches VALUES(10,'North','active');
INSERT INTO pops VALUES(5,'North POP',10,'active','retail');
INSERT INTO erp_mikrotik_routers VALUES(7,10,5,1);
INSERT INTO enterprise_staff_scopes VALUES(3);
INSERT INTO package_tariff_rates(package_id,scope,monthly_minor,buy_minor,sell_minor,use_global) VALUES
 (1,'global',10000,6000,9000,0),(1,'branch:10',9500,5500,8500,0),(1,'pop:5',9000,5000,8000,0),(2,'pop:5',15000,9000,12000,1);
`);
const DB={
 prepare(query){let args=[];const run=()=>sql.prepare(query);
  return {bind(...values){args=values;return this;},first:async key=>{const row=run().get(...args)??null;return row&&key?row[key]:row;},all:async()=>({results:run().all(...args)}),run:async()=>({success:true,meta:run().run(...args)})};},
 async batch(items){sql.exec("BEGIN");try{const out=[];for(const item of items)out.push(await item.run());sql.exec("COMMIT");return out;}catch(error){sql.exec("ROLLBACK");throw error;}}
};
const admin={staffId:1,role:"admin",permissions:["*"]};
const staff={staffId:2,role:"staff",permissions:["*"]};
const scopedAdmin={staffId:3,role:"admin",permissions:["*"]};
const form=(fields)=>{const f=new FormData();for(const [k,v] of Object.entries({intent:"tariff-delete",...fields}))f.set(k,String(v));return f;};
const rate=(pkg,scope)=>sql.prepare("SELECT monthly_minor,buy_minor,sell_minor,use_global FROM package_tariff_rates WHERE package_id=? AND scope=?").get(pkg,scope);
const audits=()=>sql.prepare("SELECT * FROM erp_audit_logs").all();
const price=()=>sql.prepare(`SELECT ${retailPriceSql} AS price FROM packages p LEFT JOIN erp_mikrotik_routers r ON r.id=p.mikrotik_router_id AND r.is_active=1 ${retailPriceJoins} WHERE p.id=1`).get().price;
const rejects=async(actor,fields,check)=>{await assert.rejects(savePackageAdministration(DB,actor,form(fields)),check);};

// Only Head Office admins may delete, and the rate stays when they may not.
for(const actor of [staff,scopedAdmin])await rejects(actor,{package_id:1,scope:"pop:5",seen_rate:"9000/5000/8000/0"},e=>e instanceof Response&&e.status===403);
assert.deepEqual({...rate(1,"pop:5")},{monthly_minor:9000,buy_minor:5000,sell_minor:8000,use_global:0});

// The global default is never deleted, because other scopes follow it.
await rejects(admin,{package_id:1,scope:"global",seen_rate:"10000/6000/9000/0"},/global default rate cannot be deleted/);
assert.ok(rate(1,"global"));

// A missing or stale copy of the rate blocks the delete.
await rejects(admin,{package_id:1,scope:"pop:5"},/Refresh the page/);
await rejects(admin,{package_id:1,scope:"pop:5",seen_rate:"9000/5000/7000/0"},/changed just now/);
assert.ok(rate(1,"pop:5"));assert.equal(audits().length,0,"No audit row without a delete");

// A reviewed delete removes only that rate and keeps a copy in the audit log.
assert.equal(price(),90,"POP rate bills first");
await savePackageAdministration(DB,admin,form({package_id:1,scope:"pop:5",seen_rate:"9000/5000/8000/0"}));
assert.equal(rate(1,"pop:5"),undefined);
assert.ok(rate(1,"branch:10")&&rate(1,"global")&&rate(2,"pop:5"),"Other rates stay");
const [log]=audits();
assert.equal(audits().length,1);
assert.equal(log.action,"tariff-delete");assert.equal(log.module,"packages");assert.equal(log.actor_staff_id,1);assert.equal(log.after_json,null);
assert.deepEqual(JSON.parse(log.before_json),{id:1,scope:"pop:5",monthly:9000,buy:5000,sell:8000,use_global:0});
assert.equal(price(),95,"Clients fall back to the branch rate");

// After the branch rate goes too, clients pay the package price.
await savePackageAdministration(DB,admin,form({package_id:1,scope:"branch:10",seen_rate:"9500/5500/8500/0"}));
assert.equal(price(),100,"Then to the package price");

// A row that follows the default can be deleted with its own saved amounts.
await savePackageAdministration(DB,admin,form({package_id:2,scope:"pop:5",seen_rate:"15000/9000/12000/1"}));
assert.equal(rate(2,"pop:5"),undefined);

// Deleting again says so and writes nothing.
await rejects(admin,{package_id:1,scope:"pop:5",seen_rate:"9000/5000/8000/0"},/already deleted/);
assert.equal(audits().length,3);

// The page sends the delete to the same Head Office action, and never offers it on the default.
const page=fs.readFileSync("app/components/PackageAdministration.tsx","utf8"),route=fs.readFileSync("app/routes/pop.$section.tsx","utf8");
assert.match(route,/"tariff-merchant","tariff-delete"\]\.includes\(intent\)/);
assert.match(page,/own&&view!=="global"&&dropRate\(own,plan\)/);
assert.match(page,/window\.confirm\(/);
assert.match(page,/data-erp-style="tariff-plan-add"/);
console.log("PASS package tariff delete: Head Office only, default kept, stale guard, audit copy and price fallback");
