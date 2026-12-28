import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import worker from "./worker.mjs";
import {cacheStageDigest} from "./cache-licenses.mjs";
const sqlite=new DatabaseSync(":memory:");
sqlite.exec(readFileSync(new URL("./schema.sql",import.meta.url),"utf8"));
const migration=readFileSync(new URL("./migrations/2026-12-27-cache-licenses.sql",import.meta.url),"utf8");
sqlite.exec(migration);sqlite.exec(migration); // idempotent additive migration
class Statement{
 constructor(sql,args=[]){this.sql=sql;this.args=args}
 bind(...args){return new Statement(this.sql,args)}
 all(){return {results:sqlite.prepare(this.sql).all(...this.args)}}
 first(){return sqlite.prepare(this.sql).get(...this.args)||null}
 run(){return {meta:sqlite.prepare(this.sql).run(...this.args)}}
}
const db={prepare:sql=>new Statement(sql),batch:async statements=>{sqlite.exec("BEGIN");try{const r=statements.map(s=>/^SELECT\b/i.test(s.sql.trimStart())?s.all():s.run());sqlite.exec("COMMIT");return r}catch(e){sqlite.exec("ROLLBACK");throw e}}};
const origin="https://master.example.test",env={CONTROL_DB:db,MASTER_ORIGIN:origin,MASTER_ACCESS_AUD:"fixture-master",MASTER_EMAIL_ALLOWLIST:"master@example.test"};
const access={aud:"fixture-master",getIdentity:async()=>({email:"master@example.test"})},ctx={access};
const first="a1111111-1111-4111-8111-111111111111",second="b2222222-2222-4222-8222-222222222222",pending="c3333333-3333-4333-8333-333333333333",standalone="d4444444-4444-4444-8444-444444444444";
const now=Date.now(),future=new Date(now+86400000).toISOString(),further=new Date(now+172800000).toISOString();
const insert=(sql,...args)=>sqlite.prepare(sql).run(...args);
for(const [id,state] of [["isp-a","active"],["isp-b","active"],["isp-p","pending"],["isp-s","active"]]){
 insert("INSERT INTO saas_tenants(tenant_id,display_name,state) VALUES(?,?,?)",id,id,state);
 insert("INSERT INTO saas_enterprise_controls(tenant_id,control_key,policy,updated_by) VALUES(?,'feature.cache_server_module','allow','fixture')",id);
}
for(const [id,node] of [["isp-a",first],["isp-b",second],["isp-p",pending],["isp-s",standalone]])insert("INSERT INTO saas_resource_assignments(kind,resource_id,tenant_id) VALUES('credential_scope',?,?)","cache-node."+node,id);
for(const id of ["isp-a","isp-b","isp-p"]){
 insert("INSERT INTO saas_module_grants(tenant_id,module_key,enabled) VALUES(?,'mikrotik',1)",id);
 insert("INSERT INTO saas_licenses(tenant_id,term,starts_at_ms,expires_at_ms) VALUES(?,'monthly',?,?)",id,now-86400000,now+86400000*30);
}
const call=(id,options={},e=env,c=ctx)=>worker.fetch(new Request(origin+"/tenants/cache-licenses?tenant_id="+id,options),e,c);
const act=(id,body,headers={Origin:origin,"Content-Type":"application/x-www-form-urlencoded"},c=ctx)=>call(id,{method:"POST",headers,body:new URLSearchParams(body)},env,c);
const issue=(id,node,overrides={})=>({tenant_id:id,node_id:node,revision:"0",intent:"issue",license_mode:"erp_addon",expires_at:future,...overrides});
const count=()=>sqlite.prepare("SELECT count(*) n FROM saas_cache_licenses").get().n;
const record=(id,node)=>sqlite.prepare("SELECT * FROM saas_cache_licenses WHERE tenant_id=? AND node_id=?").get(id,node);
assert.equal((await call("isp-a",{},env,{})).status,403);
assert.equal((await call("isp-a",{headers:{"Cf-Access-Authenticated-User-Email":"master@example.test"}},env,{})).status,403);
assert.equal((await call("isp-a",{},env,{access:{...access,aud:"tenant-erp"}})).status,403);
assert.equal((await call("isp-a",{},env,{access:{...access,getIdentity:async()=>({email:"other@example.test"})}})).status,403);
assert.equal((await act("isp-a",issue("isp-a",first),{Origin:"https://other.example.test","Content-Type":"application/x-www-form-urlencoded"})).status,403);
assert.equal((await act("isp-a",issue("isp-a",first),undefined,{})).status,403);
assert.equal((await call("bad%20id")).status,400);
assert.equal((await call("isp-a&tenant_id=isp-b")).status,400);
assert.equal((await call("isp-unknown")).status,404);
assert.equal((await call("isp-a",{method:"PUT"})).status,405);
assert.equal((await act("isp-a",issue("isp-b",second))).status,400);
assert.equal((await act("isp-a",issue("isp-a",second))).status,403);
assert.equal((await act("isp-p",issue("isp-p",pending))).status,403);
assert.equal((await act("isp-a",issue("isp-a",first,{expires_at:new Date(now-1000).toISOString()}))).status,400);
assert.equal((await act("isp-a",issue("isp-a",first,{expires_at:"2028-02-31T00:00:00Z"}))).status,400);
assert.equal((await act("isp-a",issue("isp-a",first,{license_mode:"any"}))).status,400);
assert.equal((await act("isp-a",issue("isp-a",first,{stage_key:"forged"}))).status,400);
insert("UPDATE saas_enterprise_controls SET policy='default_on' WHERE tenant_id='isp-a'");
assert.equal((await act("isp-a",issue("isp-a",first))).status,403);
insert("UPDATE saas_enterprise_controls SET policy='allow' WHERE tenant_id='isp-a'");
insert("UPDATE saas_module_grants SET enabled=0 WHERE tenant_id='isp-a' AND module_key='mikrotik'");
assert.equal((await act("isp-a",issue("isp-a",first))).status,403);
insert("UPDATE saas_module_grants SET enabled=1 WHERE tenant_id='isp-a' AND module_key='mikrotik'");
insert("UPDATE saas_licenses SET starts_at_ms=?,expires_at_ms=? WHERE tenant_id='isp-a'",now-86400000*2,now-86400000);
assert.equal((await act("isp-a",issue("isp-a",first))).status,403);
insert("UPDATE saas_licenses SET starts_at_ms=?,expires_at_ms=? WHERE tenant_id='isp-a'",now-86400000,now+86400000*30);
assert.equal(count(),0);
const registry=await worker.fetch(new Request(origin+"/"),env,ctx);
assert.equal(registry.status,200);
assert.ok((await registry.text()).includes("/tenants/cache-licenses?tenant_id=isp-a"));
let response=await act("isp-a",issue("isp-a",first));assert.equal(response.status,201);
assert.equal(response.headers.get("Cache-Control"),"private, no-store");
let body=await response.text(),secret=body.match(/cache_[0-9a-f]{64}/)?.[0];
assert.ok(secret);let row=record("isp-a",first),digest=await cacheStageDigest(secret);
assert.equal(row.stage_key_hash,digest);assert.equal(row.revision,1);assert.equal(row.state,"active");
assert.ok(!JSON.stringify(row).includes(secret));assert.ok(!body.includes(digest));
body=await (await call("isp-a")).text();assert.ok(body.includes(first)&&!body.includes(secret)&&!body.includes(digest)&&!body.includes(second));
body=await (await call("isp-b")).text();assert.ok(body.includes(second)&&!body.includes(first)&&!body.includes(secret));
assert.equal((await act("isp-a",issue("isp-a",first))).status,409);
assert.equal((await act("isp-s",issue("isp-s",standalone))).status,403);
response=await act("isp-s",issue("isp-s",standalone,{license_mode:"standalone"}));assert.equal(response.status,201);
assert.equal(record("isp-s",standalone).license_mode,"standalone");
const change=(intent,revision,extra={})=>act("isp-a",{tenant_id:"isp-a",node_id:first,revision:String(revision),intent,...extra});
assert.equal((await change("suspend",1)).status,303);assert.equal(record("isp-a",first).state,"suspended");
assert.equal((await change("reactivate",1,{expires_at:further})).status,409);
insert("UPDATE saas_enterprise_controls SET policy='locked' WHERE tenant_id='isp-a'");
assert.equal((await change("reactivate",2,{expires_at:further})).status,403);
insert("UPDATE saas_enterprise_controls SET policy='allow' WHERE tenant_id='isp-a'");
assert.equal((await change("reactivate",2,{expires_at:further})).status,303);
assert.equal((await change("extend",3,{expires_at:future})).status,303);
response=await change("rotate",4,{expires_at:further,license_mode:"erp_addon"});assert.equal(response.status,201);
let rotated=(await response.text()).match(/cache_[0-9a-f]{64}/)?.[0];
assert.ok(rotated&&rotated!==secret);assert.equal(record("isp-a",first).stage_key_hash,await cacheStageDigest(rotated));
assert.equal(record("isp-a",first).revision,5);
const oldRow=record("isp-a",first);
sqlite.exec("CREATE TRIGGER fixture_audit_reject BEFORE INSERT ON saas_control_audit WHEN NEW.action LIKE 'cache.license.%' BEGIN SELECT RAISE(ABORT,'fixture'); END");
assert.equal((await change("suspend",5)).status,409);
assert.deepEqual(record("isp-a",first),oldRow);
sqlite.exec("DROP TRIGGER fixture_audit_reject");
assert.throws(()=>insert("DELETE FROM saas_cache_licenses WHERE tenant_id='isp-a'"));
assert.throws(()=>insert("UPDATE saas_cache_licenses SET tenant_id='isp-b' WHERE tenant_id='isp-a'"));
assert.throws(()=>insert("UPDATE saas_control_audit SET actor_subject='forged' WHERE action LIKE 'cache.license.%'"));
const history=sqlite.prepare("SELECT action,actor_subject,request_id FROM saas_control_audit WHERE tenant_id='isp-a' ORDER BY audit_id").all();
assert.equal(history.length,5);assert.ok(history.every(x=>x.actor_subject==="master@example.test"&&!JSON.stringify(x).includes(secret)));
assert.equal(new Set(history.map(x=>x.request_id)).size,5);
// Assignment revocation invalidates renewed/rotated authorization; safety suspension
// remains available even if the tenant itself loses the grant.
insert("DELETE FROM saas_resource_assignments WHERE tenant_id='isp-a' AND resource_id=?","cache-node."+first);
assert.equal((await change("rotate",5,{expires_at:further,license_mode:"erp_addon"})).status,403);
assert.equal((await change("suspend",5)).status,303);
assert.equal((await change("reactivate",6,{expires_at:further})).status,403);
// Synthetic naturally-expired license: pre-existing historic issue time, expired now.
const past=now-40000,expired=now-1000;
insert("INSERT INTO saas_cache_licenses(tenant_id,node_id,key_id,stage_key_hash,license_mode,state,issued_at_ms,expires_at_ms,revision,updated_at_ms,updated_by,change_id) VALUES(?,?,?,?,?,'active',?,?,1,?,?,?)","isp-b",second,crypto.randomUUID(),await cacheStageDigest("synthetic-expired"),"erp_addon",past,expired,past,"fixture",crypto.randomUUID());
let expiredHtml=await (await call("isp-b")).text();assert.ok(expiredHtml.includes("Expired"));
assert.equal((await act("isp-b",{tenant_id:"isp-b",node_id:second,revision:"1",intent:"extend",expires_at:new Date(expired).toISOString()})).status,400);
assert.equal((await act("isp-b",{tenant_id:"isp-b",node_id:second,revision:"1",intent:"extend",expires_at:future})).status,303);
console.log("PASS central cache licensing: verified Master Access, origin, tenant/node isolation, exact feature and ERP license grants, standalone metadata, one-time SHA-256 key, expiry, suspend/reactivate, rotation, revision and immutable atomic audit, no live calls.");
