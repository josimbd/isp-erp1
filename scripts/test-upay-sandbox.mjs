import {spawnSync} from "node:child_process";
if(!process.execArgv.includes("--experimental-transform-types"))process.exit(spawnSync(process.execPath,["--experimental-transform-types",...process.execArgv,...process.argv.slice(1)],{stdio:"inherit"}).status??1);
import assert from "node:assert/strict";
import fs from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {registerHooks} from "node:module";
const stubs={
 "./auth.server":'export const getStaffSession=async(e,r)=>r.headers.get("x-user")==="none"?null:{staffId:1,role:"super_admin"};export const hasPermission=()=>true;export const isSameOrigin=r=>r.headers.get("origin")===new URL(r.url).origin;',
 "./commercial-license.server":'export const requireLicensedAction=async()=>null;',
 "./payment-gateway-relay.server":'export const gatewayRelayFetch=async(e,t,p,m,url,init)=>{if(p!=="upay"||m!=="sandbox")throw Error("unexpected relay");return fetch(url,init)};'
};
registerHooks({resolve(spec,ctx,next){if(stubs[spec])return {url:"data:text/javascript,"+encodeURIComponent(stubs[spec]),shortCircuit:true};if(spec.startsWith("./")&&!/\.(ts|js|mjs)$/.test(spec))return next(spec+".ts",ctx);return next(spec,ctx)}});
const {upayAction}=await import("../app/lib/upay-sandbox.server.ts");
const {upayBaseUrl,upayProfileCredentials}=await import("../app/lib/upay-provider.server.ts");
const {loadGlobalProfile}=await import("../app/lib/payment-global-profile.server.ts");
assert.equal(upayBaseUrl("  https://uat-pg.upay.systems////  ","sandbox"),"https://uat-pg.upay.systems");
assert.equal(upayBaseUrl(undefined,"sandbox"),"https://uat-pg.upay.systems");
assert.throws(()=>upayBaseUrl("https://uat-pg.upay.systems.evil.test/","sandbox"),/UPAY_UNAPPROVED_SANDBOX_URL/);
for(const url of ["http://uat-pg.upay.systems","https://uat-pg.upay.systems:443","https://uat-pg.upay.systems/payment","https://uat-pg.upay.systems?secret=value","https://someuser@uat-pg.upay.systems"])assert.throws(()=>upayBaseUrl(url,"sandbox"),/UPAY_INVALID_BASE_URL/);
const {processUpaySandboxPayment}=await import("../app/lib/payment-settlement.server.ts");
const {upayRunKey,upayControlKey}=await import("../app/lib/upay-sandbox-model.server.ts");
const sql=new DatabaseSync(":memory:");
function statement(query,bindings=[]){
 const prepared=()=>sql.prepare(query);
 return {bind:(...args)=>statement(query,args),first:async()=>prepared().get(...bindings)??null,
  all:async()=>({results:prepared().all(...bindings)}),
  run:async()=>({meta:prepared().run(...bindings)})};
}
const db={prepare:statement,batch:async statements=>{
 sql.exec("BEGIN");try{const results=[];for(const item of statements)results.push(await item.run());sql.exec("COMMIT");return results;}
 catch(error){sql.exec("ROLLBACK");console.error("Fixture transaction rolled back",error.message);throw error;}
}};
sql.exec(`
CREATE TABLE staff(id INTEGER PRIMARY KEY);
CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id,status,archived_at); INSERT INTO pops VALUES(2,1,'active',NULL),(7,NULL,'active',NULL);
CREATE TABLE bw_resellers(id INTEGER PRIMARY KEY,status);
CREATE TABLE branches(id INTEGER PRIMARY KEY); INSERT INTO branches VALUES(1); CREATE TABLE packages(id INTEGER PRIMARY KEY,duration_days,mikrotik_router_id);INSERT INTO packages VALUES(1,30,1);
CREATE TABLE customers(id INTEGER PRIMARY KEY,package_id,mikrotik_router_id,archived_at,is_vip,expire_date,updated_at,client_code TEXT,branch_id INTEGER); 
CREATE TABLE customer_network_devices(customer_id,router_id,status);
CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id,pop_id,is_active);INSERT INTO erp_mikrotik_routers VALUES(1,1,2,1);
CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id,package_id,amount,status,paid_date,archived_at,invoice_number);
CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id,customer_id,amount,discount_amount,payment_method,transaction_id UNIQUE,reference,payment_status,approved_at);
CREATE TABLE payment_reference_registry(normalized_reference PRIMARY KEY,source_type,source_id);
CREATE TABLE payment_settlements(id INTEGER PRIMARY KEY,payment_id INTEGER NOT NULL UNIQUE,invoice_id INTEGER NOT NULL,customer_id INTEGER NOT NULL,branch_id INTEGER,pop_id INTEGER,gateway,settlement_mode,status,amount,currency,transaction_id,verification_source,verified_at,approved_at);
CREATE TABLE payment_checkout_attempts(id INTEGER PRIMARY KEY,internal_order_id,merchant_account_id,gateway,invoice_id,customer_id,amount_minor INTEGER,currency,environment,provider_transaction_id,status,verified_at,updated_at);
CREATE TABLE payment_merchant_accounts(id INTEGER PRIMARY KEY,provider,branch_id,pop_id,environment,status,activation_at_ms,expiry_at_ms);

CREATE TABLE payment_gateway_scopes(provider,branch_id,portal,pop_id,enabled);INSERT INTO payment_gateway_scopes VALUES('BKASH_PAYBILL',1,'customer',NULL,1),('NAGAD_PAYBILL',1,'customer',2,1);
CREATE TABLE payment_gateway_extended_scopes(merchant_account_id,tenant_id,portal_type,pop_id,reseller_id,is_enabled);
CREATE TABLE payment_gateway_settlement_modes(gateway,settlement_mode);INSERT INTO payment_gateway_settlement_modes VALUES('bkash','auto'),('nagad','auto');
CREATE TABLE finance_accounts(id INTEGER PRIMARY KEY,account_name,status,account_type,created_by);INSERT INTO finance_accounts(id,account_name,status) VALUES(1,'bkash','active'),(2,'nagad','active');
CREATE TABLE finance_ledger_entries(id INTEGER PRIMARY KEY,account_id,direction,amount,currency,entry_type,reference_type,reference_id TEXT NOT NULL,description,created_by);
CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);
CREATE TABLE expired_portal_reseller_customers(tenant_id,customer_id,reseller_id);
CREATE TABLE customer_connection_control(customer_id,version,requested_pppoe_username,desired_state,sync_state,last_synced_state,requested_by_staff_id);
`);
for(const name of ["2026-11-30-reseller-wallets","2026-12-02-package-network-tariffs"])sql.exec(fs.readFileSync("migrations/"+name+".sql","utf8"));

sql.exec(fs.readFileSync("migrations/2026-12-20-bkash-tokenized-v2.sql","utf8"));
sql.exec(fs.readFileSync("migrations/2026-12-20-bkash-v2-credential-controls.sql","utf8"));

sql.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at TEXT DEFAULT (datetime('now')));
INSERT INTO customers VALUES(1,1,NULL,NULL,0,date('now','+6 hours'),NULL,'TEST-A',NULL),(2,1,NULL,NULL,0,NULL,NULL,'NEW-LIVE',NULL),(3,1,NULL,NULL,0,NULL,NULL,'TEST-B',NULL);
INSERT INTO invoices VALUES(1,1,1,10,'unpaid',NULL,NULL,'INV-A'),(2,2,1,20,'unpaid',NULL,NULL,'INV-B'),(3,3,1,15,'unpaid',NULL,NULL,'INV-C');
INSERT INTO bkash_v2_erp_test_control VALUES('owner_standalone',1,1,0);
INSERT INTO bkash_v2_erp_test_customers VALUES('owner_standalone',1,'TEST-A'),('owner_standalone',3,'TEST-B');`);
const e={DB:db,CACHE:{list:async()=>({keys:[]}),getWithMetadata:async()=>({value:null,metadata:null})},PAYMENT_POLICY_MODE:"owner_standalone",PAYMENT_CREDENTIAL_ENCRYPTION_KEY:"a".repeat(64)};
let offset=0;
const real=Date.now;Date.now=()=>real()+offset;
const advance=()=>{offset+=121000};
const values={merchantId:"1234567",apiKey:"fixture-PRIVATE-merchant-key",merchantCode:"UPAY",merchantName:"Synthetic merchant",merchantMobile:"01700000000",merchantCity:"Dhaka",merchantCategory:"Merchant"};
const calls=[],orders=new Map;let responseFault="";
globalThis.fetch=async(url,init)=>{
 const u=new URL(url);assert.equal(u.origin,"https://uat-pg.upay.systems");assert.ok(!u.pathname.includes("//"));assert.equal(init.redirect,"manual");assert.ok(init.signal);
 calls.push(u.pathname);
 if(u.pathname==="/payment/merchant-auth/"){
  assert.deepEqual(JSON.parse(init.body),{merchant_id:values.merchantId,merchant_key:values.apiKey});
  if(responseFault==="data")return Response.json({code:"DVE4001",message:"Data Validation Error"},{status:400});
  if(responseFault==="malformed")return new Response('<html>'+values.apiKey+'</html>');
  return Response.json({code:"MAS2001",data:{merchant_id:values.merchantId,token:"fixture-SECRET-token"}});
 }
 assert.equal(init.headers.Authorization,"UPAY fixture-SECRET-token");
 if(u.pathname==="/payment/merchant-payment-init/"){
  const b=JSON.parse(init.body);assert.equal(b.transaction_currency_code,"BDT");assert.equal(b.merchant_name,values.merchantName);assert.equal(b.merchant_mobile,values.merchantMobile);assert.equal(b.redirect_url,"https://erp.example.test/payments?provider=UPAY_CHECKOUT");
  const d={merchant_id:values.merchantId,txn_id:b.txn_id,invoice_id:b.invoice_id,session_id:"SESSION-"+b.txn_id,gateway_url:"https://uat-pg.upay.systems/checkout/private-"+b.txn_id};
  orders.set(b.txn_id,{...d,amount:b.amount});return Response.json({code:"MPIS2002",data:d});
 }
 const order=orders.get(u.pathname.split("/").at(-2));assert.ok(order);
 return Response.json({code:"PS2005",data:{txn_id:order.txn_id,invoice_id:order.invoice_id,session_id:order.session_id,merchant_name:values.merchantName,amount:order.amount+(responseFault==="amount"?1:0),status:responseFault==="pending"?"pending":responseFault==="control"?"success\n":"success"}});
};
async function call(op,body={},headers={}){
 const r=await upayAction(e,new Request("https://erp.example.test/api/payments/provider-profile/"+op,{method:"POST",headers:{"Content-Type":"application/json",Origin:"https://erp.example.test",...headers},body:JSON.stringify(body)}),op);return {status:r.status,...await r.json()};
}
assert.equal((await call("upay-state",{},{"x-user":"none"})).status,403);
assert.equal((await call("upay-state",{},{Origin:"https://evil.example.test"})).status,403);
const padded=Object.fromEntries(Object.entries(values).map(([k,v])=>[k," \t"+v+"\u00a0\n"]));
const bad=await call("upay-profile-save",{environment:"sandbox",apiBaseUrl:"https://example.invalid",...padded});assert.equal(bad.status,409);assert.equal(calls.length,0);
let s=await call("upay-profile-save",{environment:"sandbox",apiBaseUrl:"  https://uat-pg.upay.systems////  ",...padded});assert.equal(s.status,200,JSON.stringify(s));const profile=s.savedProfileId;
assert.equal(profile,s.profiles[0].id);assert.equal(s.profiles[0].apiBaseUrl,"https://uat-pg.upay.systems");assert.equal(s.profiles[0].configured,true);assert.equal(s.profiles[0].checkoutReady,true);assert.equal(Object.values(s.profiles[0].fieldConfigured).filter(Boolean).length,7);
const stored=await loadGlobalProfile(e,"owner_standalone",profile,"UPAY_CHECKOUT","sandbox");assert.deepEqual(stored.values,{...values,apiBaseUrl:"https://uat-pg.upay.systems"});
assert.ok(!JSON.stringify(s).includes(values.apiKey));assert.ok(!JSON.stringify(sql.prepare("SELECT * FROM settings").all()).includes(values.apiKey));
assert.equal(s.control.profileId,"");assert.equal((await call("upay-master",{enabled:true})).status,409);
responseFault="data";s=await call("upay-test",{environment:"sandbox",profileId:profile});assert.equal(s.profiles[0].connection.status,"not_connected");assert.equal(s.control.profileId,"");assert.match(s.message,/DVE4001/);
advance();responseFault="";s=await call("upay-test",{environment:"sandbox",profileId:profile});assert.equal(s.profiles[0].connection.status,"connected",JSON.stringify(s));assert.equal(s.control.profileId,profile);assert.equal(s.control.environment,"sandbox");assert.equal(s.control.enabled,false);assert.equal(s.control.revision,s.profiles[0].updatedAt);
assert.equal((await call("upay-master",{enabled:true,environment:"live",profileId:profile})).status,409);
s=await call("upay-master",{enabled:true,environment:"sandbox",profileId:profile});assert.equal(s.control.enabled,true,JSON.stringify(s));
s=await call("upay-mode",{environment:"sandbox",profileId:profile});assert.equal(s.control.enabled,true);
assert.equal((await call("upay-profile-save",{environment:"sandbox",profileId:profile,...values})).status,409);
const synthetic=(await call("upay-start",{kind:"synthetic"})).run;assert.ok(synthetic.checkoutUrl);assert.equal(synthetic.amount,"10.00");assert.equal(sql.prepare("SELECT count(*) n FROM payments").get().n,0);
assert.equal((await call("upay-start",{kind:"synthetic"})).status,409);
responseFault="amount";let verified=(await call("upay-verify",{txnId:synthetic.txnId})).run;assert.equal(verified.status,"review");assert.equal(verified.error,"UPAY_STATUS_ORDER_MISMATCH");
advance();responseFault="control";verified=(await call("upay-verify",{txnId:synthetic.txnId})).run;assert.equal(verified.status,"review");
advance();responseFault="";verified=(await call("upay-verify",{txnId:synthetic.txnId})).run;assert.equal(verified.status,"verified");assert.equal(sql.prepare("SELECT count(*) n FROM payments").get().n,0);
assert.equal((await call("upay-erp-control",{enabled:true,confirmation:"invalid"})).status,409);
s=await call("upay-erp-control",{enabled:true,confirmation:"APPROVE EXISTING TEST CLIENTS"});assert.equal(s.control.erpEnabled,true,JSON.stringify(s));assert.equal(s.cohortCount,2);
assert.equal((await call("upay-test-invoices",{customerCode:"NEW-LIVE"})).status,409);
assert.equal((await call("upay-start",{kind:"erp",customerCode:"TEST-A",invoiceId:2})).status,409);
const found=await call("upay-test-invoices",{customerCode:"TEST-A"});assert.equal(found.invoices[0].id,1);
advance();
const erp=(await call("upay-start",{kind:"erp",customerCode:"TEST-A",invoiceId:1})).run;assert.ok(erp.checkoutUrl,JSON.stringify(erp));assert.equal(erp.kind,"erp");
let paid=(await call("upay-verify",{txnId:erp.txnId})).run;assert.equal(paid.status,"settled",JSON.stringify(paid));assert.ok(paid.receiptId);
assert.equal(sql.prepare("SELECT status FROM invoices WHERE id=1").get().status,"paid");
assert.equal(sql.prepare("SELECT status FROM invoices WHERE id=2").get().status,"unpaid");
assert.equal(sql.prepare("SELECT payment_method FROM payments").get().payment_method,"upay");
assert.match(sql.prepare("SELECT description FROM finance_ledger_entries").get().description,/UPAY SANDBOX/);
assert.equal(sql.prepare("SELECT expire_date FROM customers WHERE id=1").get().expire_date,sql.prepare("SELECT date('now','+6 hours','+30 days') d").get().d);
assert.equal(sql.prepare("SELECT count(*) n FROM payment_settlements").get().n,0);
assert.equal((await call("upay-verify",{txnId:erp.txnId})).run.status,"settled");assert.equal(sql.prepare("SELECT count(*) n FROM payments").get().n,1);
advance();const second=(await call("upay-start",{kind:"erp",customerCode:"TEST-B",invoiceId:3})).run;assert.ok(second.checkoutUrl);
await call("upay-master",{enabled:false});const n=calls.length;assert.equal((await call("upay-verify",{txnId:second.txnId})).status,409);assert.equal(calls.length,n);
assert.equal(sql.prepare("SELECT status FROM invoices WHERE id=3").get().status,"unpaid");
const live=await call("upay-profile-save",{environment:"live",apiBaseUrl:"https://production.example.invalid////",...values,apiKey:"fixture-live-key"});assert.equal(live.profiles.find(x=>x.environment==="live").apiBaseUrl,"https://production.example.invalid");const liveId=live.profiles.find(x=>x.environment==="live").id;
await call("upay-mode",{environment:"live",profileId:liveId});
const liveTest=await call("upay-test",{environment:"live",profileId:liveId});assert.equal(liveTest.profiles.find(p=>p.id===liveId).connection.status,"not_connected");assert.equal(calls.length,n);
assert.equal((await call("upay-master",{enabled:true})).status,409);assert.equal((await call("upay-start",{kind:"synthetic"})).status,409);
const hist=await call("upay-history");assert.equal(hist.runs.length,3);
for(const row of hist.runs){const {checkoutUrl,...report}=row;for(const secret of [values.apiKey,"fixture-SECRET-token",values.merchantMobile,"/checkout/private-"])assert.ok(!JSON.stringify(report).includes(secret),secret);}
const raw=JSON.stringify(sql.prepare("SELECT * FROM settings").all());assert.ok(!raw.includes(values.apiKey)&&!raw.includes("fixture-SECRET-token")&&!raw.includes("/checkout/private-"));
assert.equal(sql.prepare("SELECT count(*) n FROM customer_connection_control").get().n,0);
console.log("PASS normalized editable HTTPS base, exact saved ID, trim + seven field flags, DVE4001 rejection, MAS2001 auto-select and idempotent mode, encrypted separate environment profiles, real mock merchant-auth/init/status, strict response checks, synthetic isolation, approved cohort, exact payment, receipt, isolated ledger, expiry, replay/disabled/Live denial, sanitized recoverable history; no real provider calls or production data");
