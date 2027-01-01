// Synthetic endpoint regression: no provider network, no production database.
import {spawnSync} from "node:child_process";
if(!process.execArgv.includes("--experimental-transform-types"))process.exit(spawnSync(process.execPath,["--experimental-transform-types",...process.execArgv,...process.argv.slice(1)],{stdio:"inherit"}).status??1);
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {registerHooks} from "node:module";
import {readFileSync} from "node:fs";
const stub={
 "auth.server":'export const getStaffSession=async(e,r)=>r.headers.get("x-test-user")==="none"?null:{staffId:1,role:r.headers.get("x-test-user")==="staff"?"staff":"admin",permissions:r.headers.get("x-test-user")==="owner"?["payment.reveal_secret"]:[]}; export const isSameOrigin=r=>r.headers.get("Origin")===new URL(r.url).origin; export const hasPermission=(s,p)=>s.permissions.includes(p); export const verifyPassword=async(p)=>p==="fixture-owner-password";',
 "client-auth.server":'export const getClientSession=async()=>null;',
 "payment-settings-access.server":'export const settingsTabAccess=async()=>({mfs:true});',
 "payment-tenant-policy.server":'export const paymentPortalTenant=()=>"fixture"; export const readPaymentPolicy=async()=>new Set(); export const permitsFeature=()=>true; export const permitsGateway=()=>true; export const permitsMerchantPortal=async()=>false;',
 "payment-settlement.server":'export const getPaymentSettlementScope=async()=>{throw Error("unexpected settlement")}; export const merchantReceivesCustomer=async()=>false; export const permitsV2OrdinaryInvoice=async()=>false; export const processIncomingPayment=async()=>{throw Error("unexpected settlement")};'
};
registerHooks({resolve(s,c,n){const m=/^\.\/(.+)$/.exec(s);if(m&&stub[m[1]])return {url:"data:text/javascript,"+encodeURIComponent(stub[m[1]]),shortCircuit:true};if(m&&["bkash-v2-token.server","bkash-v2-stage-policy.server","bkash-v2-erp-test-policy.server","bkash-v2-vault.server","payments-suite-policy.server","payment-merchant-vault.server"].includes(m[1]))return n(s+".ts",c);return n(s,c);}});
const {v2ConnectionObservations}=await import("../app/lib/bkash-v2-vault.server.ts");
const {handleBkashV2Request}=await import("../app/lib/bkash-v2.server.ts");
const db=new DatabaseSync(":memory:");
db.exec("CREATE TABLE payment_gateway_extended_scopes(merchant_account_id INTEGER,tenant_id TEXT); CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT); CREATE TABLE customers(id INTEGER PRIMARY KEY); CREATE TABLE invoices(id INTEGER PRIMARY KEY); CREATE TABLE payment_merchant_accounts(id INTEGER PRIMARY KEY,provider,account_name,branch_id,pop_id,environment,status,activation_at_ms,expiry_at_ms,encrypted_credentials,encryption_iv,updated_by,updated_at); CREATE TABLE staff(id INTEGER PRIMARY KEY,is_active); INSERT INTO staff VALUES(1,1); CREATE TABLE staff_auth(staff_id,password_hash,password_salt,iterations); INSERT INTO staff_auth VALUES(1,'fixture-hash','fixture-salt',1); CREATE TABLE hrm_staff_account_controls(staff_id,login_enabled); CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY AUTOINCREMENT,actor_staff_id,action,module,entity_type,entity_id,after_json);");
for(const f of ["2026-12-20-bkash-tokenized-v2.sql","2026-12-20-bkash-v2-credential-controls.sql"])db.exec(readFileSync(new URL("../migrations/"+f,import.meta.url),"utf8"));
const DB={prepare(sql){return {bind(...args){return {async first(){return db.prepare(sql).get(...args)??null;},async all(){return {results:db.prepare(sql).all(...args)};},async run(){return {success:true,meta:db.prepare(sql).run(...args)};}};}};},async batch(stmts){db.exec("BEGIN");try{const x=[];for(const s of stmts)x.push(await s.run());db.exec("COMMIT");return x;}catch(e){db.exec("ROLLBACK");throw e;}}};
const kv=new Map(),e={DB,CACHE:{get:async k=>kv.get(k)??null,put:async(k,v)=>kv.set(k,v),delete:async k=>kv.delete(k)},BKASH_V2_ENVIRONMENT:"sandbox",BKASH_V2_ENABLED:"true",BKASH_V2_CREDENTIAL_VAULT_KEY:"a".repeat(64),BKASH_V2_TOKEN_ENCRYPTION_KEY:"b".repeat(64),PAYMENT_CREDENTIAL_ENCRYPTION_KEY:"c".repeat(64),BKASH_V2_CALLBACK_ORIGIN:"https://erp.example.test"};
globalThis.fetch=async()=>{throw Error("unexpected provider network call");};
async function api(op,body,user="owner",origin="https://erp.example.test"){const r=await handleBkashV2Request(e,new Request("https://erp.example.test/api/payments/bkash-v2/"+op,{method:"POST",headers:{Origin:origin,"x-test-user":user,"Content-Type":"application/json"},body:JSON.stringify(body)}));return {status:r.status,headers:r.headers,data:await r.json()};}
const values={appKey:"fixture-app-key",appSecret:"fixture-app-secret",username:"fixture-user",password:"fixture-password"};
assert.equal((await api("profile-save",{environment:"sandbox",...values},"none")).status,403);
assert.equal((await api("profile-save",{environment:"sandbox",...values},"owner","https://foreign.example.test")).status,403);
assert.equal(db.prepare("SELECT count(*) n FROM bkash_v2_credential_vault").get().n,0);
const save=await api("profile-save",{environment:"sandbox",...values});
assert.equal(save.status,200);assert.equal(save.data.configured,true);
assert.equal((await api("credentials",{environment:"sandbox",...values})).data.unchanged,true); // existing caller compatibility
assert.equal(db.prepare("SELECT count(*) n FROM bkash_v2_credential_vault").get().n,1);
assert.equal((await api("profile-save",{environment:"live",...values})).data.configured,true);
assert.equal((await api("profile-reveal",{environment:"sandbox",adminPassword:"fixture-owner-password"},"none")).status,403);
assert.equal((await api("profile-reveal",{environment:"sandbox",adminPassword:"fixture-owner-password"},"staff")).status,403);
assert.equal((await api("profile-reveal",{environment:"sandbox",adminPassword:"fixture-owner-password"},"owner","https://foreign.example.test")).status,403);
assert.equal((await api("profile-reveal",{environment:"sandbox",adminPassword:"incorrect"})).status,401);
const reveal=await api("profile-reveal",{environment:"sandbox",adminPassword:"fixture-owner-password"});
assert.equal(reveal.status,200); assert.deepEqual(reveal.data.credentials,values);assert.equal(reveal.headers.get("Cache-Control"),"no-store");
assert.equal(JSON.stringify(db.prepare("SELECT * FROM bkash_v2_credential_vault").all()).includes(values.appSecret),false);
assert.equal(JSON.stringify(db.prepare("SELECT * FROM erp_audit_logs").all()).includes(values.appSecret),false);
assert.equal(JSON.stringify(db.prepare("SELECT * FROM erp_audit_logs").all()).includes("fixture-owner-password"),false);
assert.equal(db.prepare("SELECT count(*) n FROM bkash_v2_mode_control").get().n,0);
console.log("PASS encrypted save before endpoint configuration, separate profiles, exact readback, unauthorized/cross-origin/wrong-password reveal rejection, authorized no-store reveal and secret-free audit; no activation or provider calls.");

db.exec("ALTER TABLE customers ADD COLUMN client_code TEXT; ALTER TABLE customers ADD COLUMN archived_at TEXT; ALTER TABLE invoices ADD COLUMN customer_id INTEGER; ALTER TABLE invoices ADD COLUMN amount REAL; ALTER TABLE invoices ADD COLUMN status TEXT; ALTER TABLE invoices ADD COLUMN archived_at TEXT; CREATE TABLE payments(invoice_id INTEGER,amount REAL,discount_amount REAL,payment_status TEXT); INSERT INTO customers VALUES(1,'SYNTHETIC-UAT',NULL); INSERT INTO invoices VALUES(11,1,100,'unpaid',NULL),(12,1,100,'unpaid',NULL),(13,1,500,'unpaid',NULL)");
const retired={enabled:true};
assert.equal((await api("uat-control",retired,"none")).status,403);
assert.equal((await api("uat-control",retired,"staff")).status,410);
assert.equal((await api("uat-control",retired,"owner","https://foreign.example.test")).status,403);
assert.equal((await api("uat-control",retired)).status,410);
assert.equal(db.prepare("SELECT count(*) n FROM bkash_v2_mode_control").get().n,0);
// Live verification is explicitly owner-driven, with matching encrypted merchant
// scope. A wrong branch merchant context cannot be activated by another valid token.
const {encryptMerchant}=await import("../app/lib/payment-merchant-vault.server.ts");
const provider="BKASH_TOKENIZED_CHECKOUT",name="Fixture account",scope=[provider,1,null,"live",name];
const merchantValues={apiKey:values.appKey,apiSecret:values.appSecret,apiUsername:values.username,apiPassword:values.password};
const mismatch=await encryptMerchant({...merchantValues,apiKey:"other-merchant"},e.PAYMENT_CREDENTIAL_ENCRYPTION_KEY,scope);
const exact=await encryptMerchant(merchantValues,e.PAYMENT_CREDENTIAL_ENCRYPTION_KEY,scope);
for(const [id,record] of [[1,mismatch],[2,exact]])db.prepare("INSERT INTO payment_merchant_accounts(id,provider,account_name,branch_id,pop_id,environment,status,activation_at_ms,expiry_at_ms,encrypted_credentials,encryption_iv) VALUES(?,?,?,1,NULL,'live','draft',0,NULL,?,?)").run(id,provider,name,record.encrypted_credentials,record.encryption_iv);
let calls=0;globalThis.fetch=async(url)=>{calls++;assert.equal(new URL(url).hostname,"tokenized.pay.bka.sh");return Response.json({statusCode:"0000",id_token:"fixture-live-token",refresh_token:"fixture-refresh",expires_in:3600});};
assert.equal((await api("verify-live-merchant",{merchantAccountId:1})).status,409);assert.equal(calls,0);
assert.equal((await api("verify-live-merchant",{merchantAccountId:2})).data.status,"verified");assert.equal(calls,1);
const fullExpiry=db.prepare("SELECT expires_at_ms FROM bkash_v2_token").get().expires_at_ms;
const shortExpiry=Date.now()+60000;
db.prepare("UPDATE bkash_v2_token SET expires_at_ms=?").run(shortExpiry);
for(let i=0;i<25;i++){const test=await api("connection",{environment:"live"});assert.equal(test.status,200,JSON.stringify(test));assert.equal(test.data.source,"cached");assert.equal(test.data.expiresAtMs,shortExpiry);}
assert.equal(calls,1);
const cached=(await v2ConnectionObservations(e,"fixture")).live;
assert.equal(cached.status,"connected");assert.equal(cached.source,"cached");assert.equal(cached.expiresAtMs,shortExpiry);
assert.match(cached.detail,/no new provider request/);
db.prepare("UPDATE bkash_v2_token SET expires_at_ms=0").run();
assert.equal((await v2ConnectionObservations(e,"fixture")).live.status,"not_connected");
db.prepare("UPDATE bkash_v2_token SET expires_at_ms=?").run(fullExpiry);
console.log("PASS 25 Test Connection clicks on a valid near-expiry cache, green cached status, expiry clears status, no repeated Grant or Refresh.");
assert.equal(db.prepare("SELECT status FROM payment_merchant_accounts WHERE id=1").get().status,"draft");
assert.equal(db.prepare("SELECT status FROM payment_merchant_accounts WHERE id=2").get().status,"verified");
assert.equal(db.prepare("SELECT count(*) n FROM bkash_v2_mode_control").get().n,0);
assert.equal((await api("mode",{environment:"live"})).data.enabled,false);
assert.equal((await api("settings",{enabled:true,environment:"live",merchantAccountId:1})).status,403);
assert.equal((await api("settings",{enabled:true,environment:"live",merchantAccountId:2})).data.enabled,true);assert.equal(calls,1);

const unchanged=await api("profile-save",{environment:"live",...values,formPause:true});assert.equal(unchanged.status,200);assert.equal(unchanged.data.paused,false);
assert.equal(db.prepare("SELECT enabled FROM bkash_v2_mode_control WHERE tenant_id='fixture'").get().enabled,1);
assert.equal((await api("profile-save",{environment:"live",...values,password:"",formPause:true})).status,400);
assert.equal(db.prepare("SELECT enabled FROM bkash_v2_mode_control WHERE tenant_id='fixture'").get().enabled,1);
db.exec("INSERT INTO bkash_v2_transactions(merchant_invoice_number,tenant_id,environment,sandbox_invoice,merchant_account_id,customer_id,invoice_id,payer_reference,amount_minor,callback_key,status,created_at_ms,updated_at_ms) VALUES('PENDING-FIXTURE','fixture','live',NULL,2,1,11,'fixture',100,'fixture-pending-key','initiated',0,0)");
const blocked=await api("profile-save",{environment:"live",...values,password:"changed-fixture",formPause:true});assert.equal(blocked.status,409);assert.equal(blocked.data.error,"PENDING_PAYMENT_CREDENTIAL_CHANGE_BLOCKED");
assert.equal(db.prepare("SELECT enabled FROM bkash_v2_mode_control WHERE tenant_id='fixture'").get().enabled,1);
assert.equal((await api("production-endpoint",{baseUrl:"https://other.pay.bka.sh/v2/",formPause:true})).status,409);
assert.equal(db.prepare("SELECT enabled FROM bkash_v2_mode_control WHERE tenant_id='fixture'").get().enabled,1);
db.exec("DELETE FROM bkash_v2_transactions WHERE merchant_invoice_number='PENDING-FIXTURE'");
// A token request running right now: wait a minute, nothing changes.
const tokenRows=()=>db.prepare("SELECT scope,call_newer_ms,call_older_ms,lease_until_ms FROM bkash_v2_token ORDER BY scope").all().map(r=>({...r}));
const beforeRows=tokenRows();assert.ok(beforeRows.some(r=>r.call_newer_ms>Date.now()-3600000),"fixture made a recent token request");
db.exec("UPDATE bkash_v2_token SET lease_until_ms="+(Date.now()+60000));
assert.equal((await api("production-endpoint",{baseUrl:"https://other.pay.bka.sh/v2/",formPause:true})).data.error,"TOKEN_BUSY_OR_RATE_LIMIT");
assert.equal(db.prepare("SELECT enabled FROM bkash_v2_mode_control WHERE tenant_id='fixture'").get().enabled,1);
db.exec("UPDATE bkash_v2_token SET lease_until_ms=0");
// Within the hour the save now works, and the new endpoint inherits the recent
// request times, so bKash's two-per-hour limit still holds.
const saved=await api("production-endpoint",{baseUrl:"https://other.pay.bka.sh/v2/",formPause:true});
assert.equal(saved.status,200);assert.equal(saved.data.baseUrl,"https://other.pay.bka.sh/v2/tokenized-checkout");assert.equal(saved.data.unchanged,false);
const afterRows=tokenRows();assert.equal(afterRows.length,beforeRows.length+1);
const recent=beforeRows.filter(r=>r.call_newer_ms>Date.now()-3600000).sort((a,b)=>b.call_newer_ms-a.call_newer_ms)[0];
const added=afterRows.find(r=>!beforeRows.some(b=>b.scope===r.scope));
assert.deepEqual([added.call_newer_ms,added.call_older_ms],[recent.call_newer_ms,recent.call_older_ms]);
// The short and the full form of the same address are the same endpoint.
const same=await api("production-endpoint",{baseUrl:" https://other.pay.bka.sh/v2 ",formPause:true});assert.equal(same.data.unchanged,true);
for(const [baseUrl,code] of [["https://sandbox.tokenized.pay.bka.sh/v2","UNAPPROVED_PRODUCTION_ENDPOINT"],["https://pay.example.com/v2","UNAPPROVED_PRODUCTION_ENDPOINT"],["http://tokenized.pay.bka.sh/v2","UNAPPROVED_PRODUCTION_ENDPOINT"],["https://tokenized.pay.bka.sh/v1","V2_API_PATH_REQUIRED"],["not a url","INVALID_PRODUCTION_ENDPOINT"]])
 assert.equal((await api("production-endpoint",{baseUrl,formPause:true})).data.error,code);
assert.equal((await api("production-endpoint",{baseUrl:"https://tokenized.pay.bka.sh/v2",formPause:true})).status,200);
db.exec("UPDATE bkash_v2_mode_control SET enabled=1 WHERE tenant_id='fixture'");
const dateBody={environment:"live",activationDate:"2024-01-01",expiryDate:"2099-01-01"};
assert.equal((await api("profile-validity",dateBody)).status,200);
assert.equal((await api("profile-validity",{...dateBody,expiryDate:"2023-01-01"})).status,400);
db.exec("ALTER TABLE erp_audit_logs ADD COLUMN before_json TEXT; CREATE TABLE payment_checkout_attempts(merchant_account_id INTEGER,status TEXT)");
assert.equal((await api("merchant-validity",{merchantAccountId:1,...dateBody})).status,200);
assert.equal(db.prepare("SELECT status FROM payment_merchant_accounts WHERE id=1").get().status,"draft");
assert.equal((await api("merchant-validity",{merchantAccountId:2,...dateBody})).status,200);
assert.equal(db.prepare("SELECT status FROM payment_merchant_accounts WHERE id=2").get().status,"verified");
assert.equal(db.prepare("SELECT enabled FROM bkash_v2_mode_control WHERE tenant_id='fixture'").get().enabled,1);
db.exec("INSERT INTO payment_gateway_extended_scopes VALUES(2,'other-tenant')");
assert.equal((await api("merchant-validity",{merchantAccountId:2,...dateBody})).status,409);
db.exec("DELETE FROM payment_gateway_extended_scopes; INSERT INTO payment_checkout_attempts VALUES(2,'pending')");
assert.equal((await api("merchant-validity",{merchantAccountId:2,...dateBody})).status,409);
db.exec("DELETE FROM payment_checkout_attempts");
assert.equal(calls,1);
console.log("PASS form saves preserve active mode on unchanged/invalid/pending/running-token requests, endpoint saves inside the hour carry the token budget, global and draft/verified branch validity editing, cross-tenant and pending merchant denial; no provider calls.");

assert.equal((await api("production-endpoint",{baseUrl:"https://other.pay.bka.sh/v2/"})).status,409);
assert.equal((await api("settings",{enabled:false})).data.enabled,false);
assert.equal((await api("production-endpoint",{baseUrl:"https://other.pay.bka.sh/v2/"})).status,200); // saved, and the token-rate window moves with it
assert.ok(db.prepare("SELECT count(*) n FROM bkash_v2_token WHERE call_newer_ms>?").get(Date.now()-3600000).n>=2,"both endpoints keep the recent request times");
// Back to the official endpoint; drop only the fixture rows this check added.
assert.equal((await api("production-endpoint",{baseUrl:"https://tokenized.pay.bka.sh/v2"})).status,200);
db.prepare("DELETE FROM bkash_v2_token WHERE scope NOT IN ("+beforeRows.map(()=>"?").join(",")+")").run(...beforeRows.map(r=>r.scope));
assert.equal((await api("mode",{environment:"sandbox"})).data.enabled,false);
console.log("PASS owner-selected Live mode, matching encrypted merchant verification, actual mock token check, no implicit activation, safe endpoint change and token budget.");

// Same-scope credential edits invalidate the cached token but preserve budget.
const budget=db.prepare("SELECT call_newer_ms,call_older_ms FROM bkash_v2_token").get();
assert.equal((await api("mode",{environment:"live"})).data.enabled,false);
assert.equal((await api("settings",{enabled:true,environment:"live",merchantAccountId:2})).data.enabled,true);
assert.equal((await api("profile-save",{environment:"live",...values,password:"changed-fixture-password"})).status,409,"legacy explicit backend OFF gate preserved");
const changed=await api("profile-save",{environment:"live",...values,password:"changed-fixture-password",formPause:true});
assert.equal(changed.status,200,JSON.stringify(changed.data));assert.equal(changed.data.paused,true);
assert.equal(db.prepare("SELECT enabled FROM bkash_v2_mode_control WHERE tenant_id='fixture'").get().enabled,0);
assert.equal(db.prepare("SELECT expires_at_ms FROM bkash_v2_token").get().expires_at_ms,0);
assert.deepEqual(db.prepare("SELECT call_newer_ms,call_older_ms FROM bkash_v2_token").get(),budget);
assert.notEqual((await v2ConnectionObservations(e,"fixture")).live?.status,"connected");
assert.equal(calls,1);
console.log("PASS changed credentials invalidate cache and connection status without resetting the rate budget.");

assert.equal((await api("profile-validity",{environment:"live",activationDate:"2024-02-30",expiryDate:"2099-01-01"})).status,400);
db.exec("UPDATE bkash_v2_token SET call_newer_ms=0,lease_until_ms=0; UPDATE bkash_v2_mode_control SET enabled=1 WHERE tenant_id='fixture'");
const endpoint=await api("production-endpoint",{baseUrl:"https://other.pay.bka.sh/v2/",formPause:true});
assert.equal(endpoint.status,200,JSON.stringify(endpoint.data));assert.equal(endpoint.data.paused,true);assert.equal(db.prepare("SELECT enabled FROM bkash_v2_mode_control WHERE tenant_id='fixture'").get().enabled,0);assert.equal(calls,1);
console.log("PASS direct one-click credential and endpoint edits automatically pause only after safety checks; no manual toggle or automatic re-enable.");

// A live rejection keeps bKash's own words (never credentials, tokens or phone
// numbers) in the audit trail and on the page, so the reason is visible.
db.exec("UPDATE bkash_v2_token SET ciphertext=NULL,iv=NULL,expires_at_ms=0,call_newer_ms=0,call_older_ms=0,lease_until_ms=0");
globalThis.fetch=async()=>Response.json({statusCode:"9999",statusMessage:"Invalid credential for "+values.username+" token "+"a".repeat(40)+" call "+["017","12345678"].join("")});
const rejected=await api("connection",{environment:"live"});assert.notEqual(rejected.status,200);
const call=JSON.parse(db.prepare("SELECT after_json FROM erp_audit_logs WHERE action='payments.bkash_v2.api_call' ORDER BY rowid DESC LIMIT 1").get().after_json);
assert.equal(call.providerCode,"9999");
assert.equal(call.providerMessage,"Invalid credential for [REDACTED] token [REDACTED] call [REDACTED]");
const shown=(await v2ConnectionObservations(e,"fixture")).live;
assert.equal(shown.status,"not_connected");
assert.equal(shown.detail,"TOKEN_REJECTED · bKash 9999: Invalid credential for [REDACTED] token [REDACTED] call [REDACTED]");
for(const secret of Object.values(values))assert.ok(!JSON.stringify(call).includes(secret)&&!shown.detail.includes(secret));
console.log("PASS live rejection keeps bKash's code and redacted message in the audit and on the page.");
