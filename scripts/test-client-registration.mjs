import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

registerHooks({resolve(id,ctx,next){return id==="cloudflare:sockets"?{url:"data:text/javascript,export function connect(){throw Error('Unexpected network call')}",shortCircuit:true}:next(id,ctx);}});
const {default:worker}=await import("../build/server/index.js");
const db=new DatabaseSync(":memory:");
db.exec("CREATE TABLE customers(id INTEGER PRIMARY KEY,client_code TEXT UNIQUE,phone TEXT,mobile_number TEXT,archived_at TEXT,status TEXT,package_id INTEGER)");
db.exec(readFileSync("migrations/0007_customer_operations.sql","utf8").split("CREATE TABLE IF NOT EXISTS customer_schedules")[0]);
db.exec("INSERT INTO customers VALUES(1,'DEMO','+880 1712-345678',NULL,NULL,'active',3),(2,'ARCHIVED','01712345678',NULL,'2026-01-01','active',3)");
const kv=new Map();
const env={CACHE:{get:async k=>kv.get(k)??null,put:async(k,v)=>kv.set(k,v)},DB:{prepare(sql){const statement=(values=[])=>({bind:(...v)=>statement(v),first:async()=>/erp_ui_publication|FROM settings/.test(sql)?null:db.prepare(sql).get(...values),run:async()=>({meta:db.prepare(sql).run(...values)}),all:async()=>({results:db.prepare(sql).all(...values)})});return statement();}}};
// An in-process master request with synthetic bindings. No network is used.
const origin=JSON.parse(readFileSync("app/config/license-authority.json","utf8")).authority;
Object.assign(env,{MASTER_INSTALLATION:"true",STAFF_WEBAUTHN_ORIGIN:origin});
const submit=(code,phone,source=origin)=>worker.fetch(new Request(origin+"/client/register.data",{method:"POST",headers:{Origin:source,"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({code,mobile:phone})}),env,{waitUntil(){}});
const count=()=>db.prepare("SELECT COUNT(*) n FROM customer_change_requests").get().n;
assert.ok([400,403].includes((await submit("DEMO","01712345678","https://another.test")).status));
assert.equal(count(),0);
for(const [code,phone,rows] of [["DEMO","0123",0],["ARCHIVED","01712345678",0],["DEMO","01812345678",0],["demo","01712345678",1],["DEMO","+8801712345678",1]]) {
  const response=await submit(code,phone);
  const result=await response.text();
  assert.equal(response.status,200,result.slice(0,160));
  assert.match(result,phone==="0123"?/invalid/:/received/);
  assert.equal(count(),rows);
}
assert.equal(db.prepare("SELECT status FROM customer_change_requests").get().status,"pending");
console.log("PASS signed-out portal requests, matching, duplicate suppression, archived customer and origin checks.");

