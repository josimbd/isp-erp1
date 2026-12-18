import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { buildSync } from "esbuild";

const {outputFiles}=buildSync({
  stdin:{contents:'export {loader,action} from "./app/routes/settings.server-console"; export {consoleOrigin} from "./app/lib/server-console.server"; export {protectedPlatformRequest} from "./app/lib/master-settings-groups";',resolveDir:process.cwd()},
  bundle:true,write:false,platform:"node",format:"cjs",jsx:"automatic",loader:{".css":"empty"},external:["react","react/*","react-router"]
});
const module={exports:{}};
new Function("module","exports","require",outputFiles[0].text)(module,module.exports,createRequire(import.meta.url));
const {loader,action,consoleOrigin,protectedPlatformRequest}=module.exports;
const sql=new DatabaseSync(":memory:");
sql.exec(`
 CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,email TEXT,role TEXT,is_active INTEGER);
 CREATE TABLE hrm_staff_account_controls(staff_id INTEGER,login_enabled INTEGER,revoked_after_ms INTEGER);
 CREATE TABLE enterprise_staff_scopes(staff_id INTEGER);
 CREATE TABLE staff_branch_scopes(staff_id INTEGER);
 CREATE TABLE staff_direct_pop_scopes(staff_id INTEGER);
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,before_json TEXT,after_json TEXT);
 INSERT INTO staff VALUES (1,'Fixture','fixture invalid','super_admin',1),(2,'Fixture','fixture invalid','admin',1),
 (3,'Fixture','fixture invalid','super_admin',1),(4,'Fixture','fixture invalid','super_admin',1),
 (5,'Fixture','fixture invalid','super_admin',1),(6,'Fixture','fixture invalid','super_admin',1);
 INSERT INTO enterprise_staff_scopes VALUES (3);
 INSERT INTO staff_branch_scopes VALUES (4);
 INSERT INTO staff_direct_pop_scopes VALUES (5);
 INSERT INTO hrm_staff_account_controls VALUES (6,0,0);
`);
let disableAtWrite=false,denyAudit=false;
const DB={
  prepare:q=>({bind:(...params)=>({q,params,first:async()=>sql.prepare(q).get(...params)??null})}),
  batch:async statements=>{
    if(disableAtWrite)sql.exec("UPDATE staff SET is_active=0 WHERE id=1");
    sql.exec("BEGIN");
    try{
      const results=statements.map(({q,params},i)=>{
        if(i===1&&denyAudit)throw new Error("Audit unavailable");
        return {meta:{changes:sql.prepare(q).run(...params).changes}};
      });
      sql.exec("COMMIT");return results;
    }catch(error){sql.exec("ROLLBACK");throw error;}
  },
};
const CACHE={get:async key=>key.startsWith("auth:session:")?JSON.stringify({staffId:Number(key.at(-1)),createdAt:100}):null,delete:async()=>{}};
const primary="https://console.example.com",secondary="https://other.example.net";
const venue="https://erp.example.com";
let env={DB,CACHE,PAYMENT_POLICY_MODE:"owner_standalone",SERVER_CONSOLE_ALLOWED_ORIGINS:`${primary}, ${secondary}, ${primary}/, ${venue}, http://invalid.example.com`};
const args=(id=1,{body,origin=venue,method=body===undefined?"GET":"POST"}={})=>({
  context:{cloudflare:{env}},
  request:new Request(venue+"/settings/server-console",{
    method,
    headers:{...(id?{Authorization:"Bearer "+("0".repeat(63))+id}:{}),...(body!==undefined?{"Content-Type":"application/x-www-form-urlencoded",Origin:origin}:{})},body
  })
});
const post=(selection,revision,id=1,origin=venue)=>action(args(id,{body:new URLSearchParams({origin:selection,revision}),origin}));
const saved=()=>sql.prepare("SELECT value FROM settings WHERE key='platform.server_console'").get()?.value;
const audits=()=>sql.prepare("SELECT * FROM erp_audit_logs").all();
for(const bad of ["", "http://console.example.com", "https://console.example.com:443", "https://console.example.com:9090", "https://console.example.com/path", "https://console.example.com?", "https://console.example.com/#", "https://user:pass@console.example.com", "https://127.0.0.1", "https://[::1]", "https://localhost", "https://test.local", "https://-bad.test.com", "https://.", "https://console.example.com\n", "https://console.example.com\\", "https://console%2Eexample.com"]){
 assert.equal(consoleOrigin(bad),null,bad);
}
assert.equal(consoleOrigin("HTTPS://CONSOLE.EXAMPLE.COM/"),primary);
assert.equal(protectedPlatformRequest("/settings/server-console.data","POST",new URLSearchParams()),true);
assert.equal(protectedPlatformRequest("/settings/server-console/","GET",new URLSearchParams()),true);
await assert.rejects(loader(args(0)),e=>e.status===401);
for(const id of [2,3,4,5])await assert.rejects(loader(args(id)),e=>e.status===403);
await assert.rejects(loader(args(6)),e=>e.status===401);
await assert.rejects(post(primary,"0",2),e=>e.status===403);
env={...env,PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"fixture-isp",PAYMENT_POLICY_DB:{}};
await assert.rejects(loader(args()),e=>e.status===403);
env={DB,CACHE,PAYMENT_POLICY_MODE:"owner_standalone",SERVER_CONSOLE_ALLOWED_ORIGINS:env.SERVER_CONSOLE_ALLOWED_ORIGINS};
await assert.rejects(post(primary,"0",1,"https://unrelated.example.net"),e=>e.status===403);
assert.equal((await post("https://unknown.example.com","0")).init.status,400);
assert.equal((await post(primary,"")).init.status,400);
assert.equal((await action(args(1,{body:"x".repeat(1030)}))).init.status,413);
assert.equal((await action(args(1,{body:"origin=x&origin=y&revision=0"}))).init.status,400);
const blank=await loader(args());
assert.deepEqual(blank.data,{options:[primary,secondary],origin:null,revision:"0",withdrawn:false});
assert.equal(new Headers(blank.init.headers).get("Cache-Control"),"private, no-store");
assert.equal((await post(primary,"0")).data.changed,true);
const first=await loader(args());
assert.equal(first.data.origin,primary);
assert.notEqual(first.data.revision,"0");
assert.equal((await post(primary,first.data.revision)).data.changed,false);
assert.equal((await post(secondary,"0")).init.status,409);
assert.equal(audits().length,1);
assert.doesNotMatch(JSON.stringify(audits()),/https|example\.com/);
const prior=saved();
denyAudit=true;
assert.equal((await post(secondary,first.data.revision)).init.status,503);
assert.equal(saved(),prior);
denyAudit=false;
disableAtWrite=true;
assert.equal((await post(secondary,first.data.revision)).init.status,409);
assert.equal(saved(),prior);
disableAtWrite=false;sql.exec("UPDATE staff SET is_active=1 WHERE id=1");
env={...env,SERVER_CONSOLE_ALLOWED_ORIGINS:secondary};
assert.equal((await loader(args())).data.withdrawn,true);
assert.equal((await loader(args())).data.origin,null);
assert.equal((await post("",first.data.revision)).data.changed,true);
assert.equal((await loader(args())).data.origin,null);
assert.equal(audits().length,2);
console.log("PASS real console loader/action on SQLite: exact owner, tenant/scoped denial, origin/CSRF, allowlist loss, CAS, bounded fields and audit rollback.");
