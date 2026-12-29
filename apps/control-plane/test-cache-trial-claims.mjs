import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import worker from "./worker.mjs";
import {TRIAL_MS} from "./cache-trial-claims.mjs";
const sqlite=new DatabaseSync(":memory:");
for(const file of ["schema.sql","migrations/2026-12-27-cache-licenses.sql","migrations/2026-12-27-cache-trial-claims.sql","migrations/2026-12-27-cache-trial-claims.sql"])sqlite.exec(readFileSync(new URL("./"+file,import.meta.url),"utf8"));
class Statement{
 constructor(sql,args=[]){this.sql=sql;this.args=args}
 bind(...args){return new Statement(this.sql,args)}
 all(){return {results:sqlite.prepare(this.sql).all(...this.args)}}
 first(){return sqlite.prepare(this.sql).get(...this.args)||null}
 run(){return {meta:sqlite.prepare(this.sql).run(...this.args)}}
}
const db={prepare:sql=>new Statement(sql)};
const m="https://master.example.test",c="https://client.example.test",env={CONTROL_DB:db,MASTER_ORIGIN:m,MASTER_ACCESS_AUD:"master",MASTER_EMAIL_ALLOWLIST:"master@example.test",SAAS_CLIENT_ORIGIN:c,SAAS_CLIENT_ACCESS_AUD:"client",CACHE_TRIAL_HMAC_KEY:"9a".repeat(32)};
const master={access:{aud:"master",getIdentity:async()=>({email:"master@example.test"})}};
const user=email=>({access:{aud:"client",getIdentity:async()=>({email})}}),a=user("a@example.test"),b=user("b@example.test"),same=user("other@example.test");
const node="a1111111-1111-4111-8111-111111111111",node2="b2222222-2222-4222-8222-222222222222",node3="c3333333-3333-4333-8333-333333333333",node4="d4444444-4444-4444-8444-444444444444";
const write=(sql,...args)=>sqlite.prepare(sql).run(...args);
for(const t of ["isp-a","isp-b"]){
 write("INSERT INTO saas_tenants(tenant_id,display_name,state) VALUES(?,?,'active')",t,t);
 write("INSERT INTO saas_enterprise_controls(tenant_id,control_key,policy,updated_by) VALUES(?,'feature.cache_server_module','allow','fixture')",t);
}
for(const [t,email] of [["isp-a","a@example.test"],["isp-a","other@example.test"],["isp-b","b@example.test"]])write("INSERT INTO saas_client_memberships(tenant_id,email,enabled) VALUES(?,?,1)",t,email);
for(const [t,id] of [["isp-a",node],["isp-a",node2],["isp-b",node3],["isp-a",node4]])write("INSERT INTO saas_resource_assignments(kind,resource_id,tenant_id) VALUES('credential_scope',?,?)","cache-node."+id,t);
const call=(origin,path,ctx,body,E=env,headers={Origin:origin,"Content-Type":"application/x-www-form-urlencoded"})=>worker.fetch(new Request(origin+path,body?{method:"POST",headers,body:new URLSearchParams(body)}:{}),E,ctx);
const client=(ctx,body,E=env,headers=undefined)=>call(c,"/client/cache-trial",ctx,body,E,headers);
const admin=(t,body,ctx=master)=>call(m,"/tenants/cache-trials?tenant_id="+t,ctx,body);
const request=(n=node,fp="a".repeat(64))=>({intent:"request",node_id:n,fingerprint_digest:fp});
assert.equal((await client({},request())).status,403);
assert.equal((await client(master,request())).status,403);
assert.equal((await client(user("no-member@example.test"),request())).status,403);
assert.equal((await client(a,request(),{...env,CACHE_TRIAL_HMAC_KEY:undefined})).status,503);
assert.equal((await client(a,request(),env,{Origin:m,"Content-Type":"application/x-www-form-urlencoded"})).status,403);
assert.equal((await client(a,request(node3))).status,409);
assert.equal((await client(a,request(node,"raw-hardware-uuid"))).status,409);
let res=await client(a,request());assert.equal(res.status,201);assert.equal(res.headers.get("Cache-Control"),"private, no-store");
const claim=await res.json(),id=claim.claim_id,token=claim.claim_token;
assert.ok(/^trial_[a-f0-9]{64}$/.test(token));assert.equal(claim.provisioning,false);
let row=sqlite.prepare("SELECT * FROM saas_cache_trial_claims WHERE claim_id=?").get(id);
assert.notEqual(row.fingerprint_digest,"a".repeat(64));assert.ok(!JSON.stringify(row).includes(token));assert.ok(!JSON.stringify(row).includes("a@example.test"));
assert.equal((await client(a,request(node2))).status,409);
assert.equal((await client(same,request(node))).status,409);
assert.equal((await admin("isp-b",{intent:"approve",claim_id:id,revision:"1"})).status,409);
assert.equal((await admin("isp-a",{intent:"approve",claim_id:id,revision:"1"},a)).status,403);
const redeem=(rev="2",tok=token)=>({intent:"redeem",claim_id:id,revision:rev,claim_token:tok});
assert.equal((await client(a,redeem("1"))).status,409);
assert.equal((await admin("isp-a",{intent:"approve",claim_id:id,revision:"1"})).status,200);
assert.equal((await admin("isp-a",{intent:"approve",claim_id:id,revision:"1"})).status,409);
assert.equal((await client(b,redeem())).status,409);
assert.equal((await client(same,redeem())).status,409);
assert.equal((await client(a,redeem("1"))).status,409);
assert.equal((await client(a,redeem("2","trial_"+"f".repeat(64)))).status,409);
write("UPDATE saas_client_memberships SET enabled=0 WHERE email='a@example.test'");
assert.equal((await client(a,redeem())).status,403);
write("UPDATE saas_client_memberships SET enabled=1 WHERE email='a@example.test'");
write("UPDATE saas_enterprise_controls SET policy='locked' WHERE tenant_id='isp-a'");
assert.equal((await client(a,redeem())).status,409);
write("UPDATE saas_enterprise_controls SET policy='allow' WHERE tenant_id='isp-a'");
sqlite.exec("CREATE TRIGGER reject_fixture_audit BEFORE INSERT ON saas_control_audit WHEN NEW.action='cache.trial.redeemed' BEGIN SELECT RAISE(ABORT,'fixture'); END");
assert.equal((await client(a,redeem())).status,409);
assert.equal(sqlite.prepare("SELECT state FROM saas_cache_trial_claims WHERE claim_id=?").get(id).state,"approved");
sqlite.exec("DROP TRIGGER reject_fixture_audit");
assert.equal((await client(a,redeem())).status,200);
row=sqlite.prepare("SELECT * FROM saas_cache_trial_claims WHERE claim_id=?").get(id);
assert.equal(row.trial_expires_at_ms-row.trial_started_at_ms,TRIAL_MS);
assert.equal(TRIAL_MS,2592000000);
assert.equal((await client(a,redeem())).status,409);
assert.equal((await client(a,request(node2))).status,409);
assert.equal((await client(a,{intent:"cancel",claim_id:id,revision:"3"})).status,409);
assert.equal((await (await client(same)).json()).claims.length,0);
const own=await (await client(a)).text(),list=await (await admin("isp-a")).text();
for(const output of [own,list]){assert.ok(output.includes(id));assert.ok(!output.includes(token)&&!output.includes(row.claim_digest)&&!output.includes(row.account_digest)&&!output.includes(row.fingerprint_digest));}
assert.throws(()=>write("DELETE FROM saas_cache_trial_claims WHERE claim_id=?",id));
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_cache_licenses").get().n,0);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_control_audit WHERE action LIKE 'cache.trial.%'").get().n,3);
const second=await (await client(a,request(node2,"b".repeat(64)))).json();
const realNow=Date.now;
Date.now=()=>second.claim_expires_at_ms;
assert.equal((await admin("isp-a",{intent:"approve",claim_id:second.claim_id,revision:"1"})).status,409);
assert.equal((await client(a,{intent:"cancel",claim_id:second.claim_id,revision:"1"})).status,200);
Date.now=realNow;
assert.equal((await client(a,request(node2,"b".repeat(64)))).status,201);
const third=await (await client(same,request(node4,"a".repeat(64)))).json();
assert.ok(third.claim_id); // scoped account, no cross-account hardware tracking
console.log("PASS: standalone cache trial claim metadata, verified Access account, target scope, 30-day single-use proof, expiry, replay, pseudonym, immutable audit and no provisioning");
