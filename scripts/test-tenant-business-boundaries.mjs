// Exercise actual business authentication, read-only payment matching and router
// authentication with two completely independent synthetic D1/KV environments.
// No network requests, real accounts, customer records or live deployments.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {webcrypto} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";
import {validateInstallationManifest} from "./tenant-installation-preflight.mjs";

function loadTs(path,imports={}){
 const source=readFileSync(new URL("../"+path,import.meta.url),"utf8");
 const js=ts.transpileModule(source,{fileName:path,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const exports={};
 runInNewContext(js,{exports,module:{exports},crypto:webcrypto,TextEncoder,TextDecoder,Request,Response,URL,Headers,Date,Intl,console,setTimeout,require(name){
  if(!Object.hasOwn(imports,name))throw Error("Unexpected dependency: "+name);
  return imports[name];
 }},{filename:path,timeout:5000});
 return exports;
}
const {auth}=createRequire(import.meta.url)("./fixtures/cascade-route-fixture.cjs");
const clients=loadTs("app/lib/client-auth.server.ts",{"./auth.server":auth});
const policy=loadTs("app/lib/payment-tenant-policy.server.ts");
// Load the real settlement policies in the same network-free fixture context.
const transport=loadTs("app/lib/payment-provider-transport.server.ts");
const token=loadTs("app/lib/bkash-v2-token.server.ts",{"./payment-provider-transport.server.ts":transport});
const erpTestPolicy=loadTs("app/lib/bkash-v2-erp-test-policy.server.ts",{"./bkash-v2-token.server":token,"./payment-tenant-policy.server":policy});
const stagePolicy=loadTs("app/lib/bkash-v2-stage-policy.server.ts",{"./bkash-v2-token.server":token});
const payment=loadTs("app/lib/payment-settlement.server.ts",{
 "./bkash-v2-erp-test-policy.server":erpTestPolicy,
 "./bkash-v2-stage-policy.server":stagePolicy,
 "./auth.server":auth,
 "./payment-tenant-policy.server":policy,
 "./customer-connection.server":{linkedCustomerRouter:()=>{throw Error("No settlement/router actions in this test")}},
 "./payment-settlement.constants":loadTs("app/lib/payment-settlement.constants.ts")
});
const installation=loadTs("app/lib/installation-identity.server.ts",{"./payment-tenant-policy.server":policy});
const routerCredentials=loadTs("app/lib/mikrotik-credentials.server.ts",{"./installation-identity.server":installation});
const deny=()=>{throw Error("Unexpected device write or transport")};
const agents=loadTs("workers/lib/mikrotik-agent.ts",{
 "../../app/lib/turbo-boost.server":{turboDeliveryProfile:deny,acknowledgeTurboBoost:deny},
 "../../app/lib/mikrotik-workspace":loadTs("app/lib/mikrotik-workspace.ts"),
 "../../app/lib/payment-tenant-policy.server":policy,
 "../../app/lib/ipam-router-binding.server":{claimAddressBinding:deny,acknowledgeAddressBinding:deny},
 "../../app/lib/mikrotik-collection.server":loadTs("app/lib/mikrotik-collection.server.ts",{"./mikrotik-collection":loadTs("app/lib/mikrotik-collection.ts"),"./collector-policy.server":loadTs("app/lib/collector-policy.server.ts")}),
 "../../app/lib/router-maintenance.server":{routerMaintenance:deny},
 "../../app/lib/mikrotik-cascade.server":{modesFor:deny},
 "../../app/lib/onu-bridge.server":{recordBridgeObservations:deny},
 "../../app/lib/customer-grace":loadTs("app/lib/customer-grace.ts"),
 "../../app/lib/pppoe-secret.server":{decryptPppoeSecret:deny},
 "../../app/lib/olt-router-discovery.server":{recordRouterOltNeighbors:deny},
 "../../app/lib/network-discovery.server":{recordNetworkDiscovery:deny},
 "../../app/lib/mikrotik-agent-operations-schema.server":loadTs("app/lib/mikrotik-agent-operations-schema.server.ts")
});
const code="CLIENT1001",pppoe="user1001",privateIp="192.168.1.10",sharedHost="198.51.100.10";
function assignment(tag,digit){
 return {tenantId:"isp-"+tag,workerName:"erp-"+tag,domains:["erp."+tag+".example.test"],databaseId:digit.repeat(8)+"-"+digit.repeat(4)+"-"+digit.repeat(4)+"-"+digit.repeat(4)+"-"+digit.repeat(12),cacheNamespaceId:digit.repeat(32),credentialScope:"secrets-"+tag,buckets:{CUSTOMER_DOCUMENTS:tag+"-docs",BRAND_ASSETS:tag+"-brand",BACKUPS:tag+"-backups",MOBILE_APP_DOWNLOADS:tag+"-mobile"},whiteLabelAppId:"test.example."+tag};
}
const manifest={schemaVersion:1,tenants:[assignment("a","1"),assignment("b","2")]};
assert.equal(validateInstallationManifest(manifest).ok,true);
for(const key of ["databaseId","cacheNamespaceId","credentialScope"]){
 const bad=structuredClone(manifest);bad.tenants[1][key]=bad.tenants[0][key];
 assert.equal(validateInstallationManifest(bad).ok,false,"shared "+key+" must fail preflight");
}
async function fixture(tag,amount,port,digit){
 const sqlite=new DatabaseSync(":memory:");
 sqlite.exec("PRAGMA foreign_keys=ON");
 sqlite.exec(readFileSync(new URL("../migrations/0024_mikrotik_routers.sql",import.meta.url),"utf8"));
 sqlite.exec([
 "ALTER TABLE erp_mikrotik_routers ADD COLUMN connection_mode TEXT;",
 "CREATE TABLE staff(id INTEGER PRIMARY KEY,name,email,role,is_active);",
 "CREATE TABLE enterprise_staff_scopes(staff_id,branch_id,pop_id);",
 "CREATE TABLE permissions(permission_key TEXT);",
 "CREATE TABLE tenant_installation_state(tenant_id TEXT);",

 "CREATE TABLE hrm_staff_account_controls(staff_id PRIMARY KEY,login_enabled,revoked_after_ms);",
 "CREATE TABLE staff_geo_active_sessions(session_digest PRIMARY KEY,staff_id,last_verified_ms);",
 "CREATE TABLE customers(id INTEGER PRIMARY KEY,name,client_code,username,ip_address,status,archived_at);",
 "CREATE TABLE customer_portal_auth(customer_id PRIMARY KEY,password_hash,password_salt,iterations,is_enabled);",
 "CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id,invoice_number,amount,status,archived_at);",
 "CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id,customer_id,amount,discount_amount,payment_status);",
 "CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);",
 "CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id);",
 "CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER PRIMARY KEY,token_hash TEXT UNIQUE,is_active,profiles_synced_at,pending_token_hash);"
 ].join("\n"));
 sqlite.prepare("INSERT INTO tenant_installation_state VALUES(?)").run("isp-"+tag);
 const name="ISP "+tag.toUpperCase(),password="synthetic-"+tag+"-password";
 const hashed=await auth.hashPassword(password);
 sqlite.prepare("INSERT INTO staff VALUES(1,?,?,'admin',1)").run(name+" Staff","same@example.test");
 sqlite.prepare("INSERT INTO customers VALUES(1,?,?,?,?,'active',NULL)").run(name+" Customer",code,pppoe,privateIp);
 sqlite.prepare("INSERT INTO customer_portal_auth VALUES(1,?,?,?,1)").run(hashed.passwordHash,hashed.passwordSalt,hashed.iterations);
 sqlite.prepare("INSERT INTO invoices VALUES(1,1,'INV-1001',?,'unpaid',NULL)").run(amount);
 const key=digit.repeat(64),routerPassword="synthetic-router-"+tag,encrypted=await routerCredentials.encryptRouterPassword(routerPassword,key);
 sqlite.prepare("INSERT INTO erp_mikrotik_routers(id,name,host,port,username,password_ciphertext,connection_mode) VALUES(1,?,?,?,?,?,'router_agent')").run(name+" Router",sharedHost,port,"same-user",encrypted);
 const agentToken="josmt_"+digit.repeat(64);
 sqlite.prepare("INSERT INTO mikrotik_router_agent_tokens VALUES(1,?,1,NULL,NULL)").run(await agents.hashMikrotikToken(agentToken));
 const cache=new Map();
 function statement(sql,args=[]){return {
  bind(...values){return statement(sql,values)},
  async first(){return sqlite.prepare(sql).get(...args)??null},
  async all(){return {results:sqlite.prepare(sql).all(...args)}},
  async run(){const result=sqlite.prepare(sql).run(...args);return {success:true,meta:{changes:Number(result.changes)}}}
 }}
 const env={DB:{prepare:statement},CACHE:{async get(k){return cache.get(k)??null},async put(k,v){cache.set(k,v)},async delete(k){cache.delete(k)}}};
 sqlite.exec(readFileSync(new URL("../migrations/2026-11-29-staff-session-d1-authority.sql",import.meta.url),"utf8"));
 env.DB.batch=async statements=>{sqlite.exec("BEGIN");try{const results=[];for(const s of statements)results.push(await s.run());sqlite.exec("COMMIT");return results}catch(error){sqlite.exec("ROLLBACK");throw error}};
 const staffToken=await auth.createAdminSession(env,1);
 const clientToken=await clients.createClientSession(env,1);
 return {env,sqlite,cache,staffToken,clientToken,agentToken,key,encrypted,routerPassword,password,name,amount,port,origin:"https://erp."+tag+".example.test"};
}
const a=await fixture("a",500,8729,"1"),b=await fixture("b",900,18729,"2");
const bearer=(tenant,token,path="/api/mobile/session")=>new Request(tenant.origin+path,{headers:{Authorization:"Bearer "+token}});
const cookie=(tenant,name,token)=>new Request(tenant.origin+"/portal",{headers:{Cookie:name+"="+token}});
try{
 for(const [own,other] of [[a,b],[b,a]]){
  assert.equal((await auth.getStaffSession(own.env,bearer(own,own.staffToken)))?.name,own.name+" Staff");
  assert.equal(await auth.getStaffSession(own.env,bearer(own,other.staffToken)),null);
  assert.equal(await auth.getStaffSession(own.env,cookie(own,"jupiter_session",other.staffToken)),null);
  assert.equal((await clients.getClientSession(own.env,bearer(own,own.clientToken)))?.name,own.name+" Customer");
  assert.equal(await clients.getClientSession(own.env,bearer(own,other.clientToken)),null);
  assert.equal(await clients.getClientSession(own.env,cookie(own,"jupiter_client_session",other.clientToken)),null);
  assert.equal(await clients.getClientSession(own.env,bearer(own,own.staffToken)),null);
  assert.equal(await auth.getStaffSession(own.env,bearer(own,own.clientToken)),null);
  assert.equal(await clients.verifyClientCredentials(own.env,code,own.password),1);
  assert.equal(await clients.verifyClientCredentials(own.env,code,other.password),null);
  const match=await payment.resolvePaybillOutstandingInvoices(own.env.DB,code);
  assert.equal(match.matched,true);assert.equal(match.customerId,1);
  assert.equal(match.invoices.length,1);assert.equal(match.invoices[0].invoiceNumber,"INV-1001");
  assert.equal(match.invoices[0].outstandingAmount,own.amount);
  assert.equal(own.sqlite.prepare("SELECT count(*) n FROM payments").get().n,0);
  assert.equal(own.sqlite.prepare("SELECT username FROM customers WHERE id=1").get().username,pppoe);
  assert.equal(own.sqlite.prepare("SELECT ip_address FROM customers WHERE id=1").get().ip_address,privateIp);
  assert.equal(own.sqlite.prepare("SELECT port FROM erp_mikrotik_routers WHERE id=1").get().port,own.port);
  const identity=await agents.authenticateMikrotikAgentRequest(bearer(own,own.agentToken,"/api/mikrotik/agent/poll"),own.env);
  assert.equal(identity?.routerId,1);assert.equal(identity?.name,own.name+" Router");
  assert.equal(await agents.authenticateMikrotikAgentRequest(bearer(own,other.agentToken,"/api/mikrotik/agent/poll"),own.env),null);
  assert.equal(await routerCredentials.decryptRouterPassword(own.encrypted,own.key),own.routerPassword);
  await assert.rejects(routerCredentials.decryptRouterPassword(other.encrypted,own.key));
 }

 // Transient KV read failure must recover, but a permanently unavailable
 // revocation read or an explicit revocation must never authorize a staff token.
 const realGet=b.env.CACHE.get;
 let failures=0;
 b.env.CACHE.get=async k=>{if(k==="auth:session:"+b.staffToken&&failures++<1)throw Error("KV temporary timeout");return realGet(k)};
 assert.equal((await auth.getStaffSession(b.env,bearer(b,b.staffToken),false,{throwOnError:true}))?.staffId,1);
 assert.equal(failures,2);
 let revokedReads=0;
 b.env.CACHE.get=async k=>{if(k==="auth:revoked:"+b.staffToken){revokedReads++;throw Error("KV temporary timeout")}return realGet(k)};
 await assert.rejects(auth.getStaffSession(b.env,bearer(b,b.staffToken),false,{throwOnError:true}),/timeout/);
 assert.equal(revokedReads,3);
 b.env.CACHE.get=async k=>k==="auth:revoked:"+b.staffToken?"1":realGet(k);
 assert.equal(await auth.getStaffSession(b.env,bearer(b,b.staffToken),false,{throwOnError:true}),null);
 b.env.CACHE.get=realGet;


 // D1 session authority is opt-in, tenant-bound, revocable, and independent
 // of KV availability. Legacy tokens are never promoted on a storage outage.
 const registry=new DatabaseSync(":memory:");
 registry.exec(readFileSync(new URL("../apps/control-plane/schema.sql",import.meta.url),"utf8"));
 const registryDb={prepare(sql){return {bind(...args){return {async all(){return {results:registry.prepare(sql).all(...args)}}}}}}};
 const d1a={...a.env,STAFF_SESSION_D1_MODE:"authoritative",PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"isp-a",PAYMENT_POLICY_DB:registryDb};
 const d1b={...b.env,STAFF_SESSION_D1_MODE:"authoritative",PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"isp-b",PAYMENT_POLICY_DB:registryDb};
 const down=async()=>{throw Error("KV temporary timeout")};
 d1a.CACHE={get:down,put:down,delete:down};
 d1b.CACHE={get:down,put:down,delete:down};
 const aToken=await auth.createAdminSession(d1a,1,true,true),bToken=await auth.createAdminSession(d1b,1);
 assert.equal((await auth.getStaffSession(d1a,bearer(a,aToken),false,{throwOnError:true}))?.staffId,1);
 assert.equal((await auth.getStaffSession(d1b,bearer(b,bToken),false,{throwOnError:true}))?.staffId,1);
 assert.equal(await auth.isStaffGeoEnforced(d1a,bearer(a,aToken)),true);
 assert.equal(await auth.refreshStaffGeoVerification(d1a,bearer(a,aToken)),true);
 assert.equal(await auth.getStaffSession(d1a,bearer(a,a.staffToken),false,{throwOnError:true}),null);
 assert.equal(await auth.getStaffSession(d1a,bearer(a,bToken),false,{throwOnError:true}),null);
 assert.equal(await auth.getStaffSession(d1b,bearer(b,aToken),false,{throwOnError:true}),null);
 assert.equal(await auth.getStaffSession({...d1a,PAYMENT_POLICY_TENANT_ID:"isp-b"},bearer(a,aToken),false,{throwOnError:true}),null);
 await assert.rejects(auth.getStaffSession({...d1a,PAYMENT_POLICY_TENANT_ID:undefined},bearer(a,aToken),false,{throwOnError:true}),/tenant identity/);
 assert.equal(await auth.getStaffSession(a.env,bearer(a,aToken),false,{throwOnError:true}),null);
 const aDigest=await auth.digestHex(aToken);
 const record=a.sqlite.prepare("SELECT created_at_ms FROM staff_auth_session_records WHERE session_digest=?").get(aDigest);
 a.sqlite.prepare("UPDATE staff_auth_session_records SET created_at_ms=?,last_activity_at_ms=?,expires_at_ms=? WHERE session_digest=?").run(record.created_at_ms-300000,record.created_at_ms-300000,record.created_at_ms+86400000,aDigest);
 assert.equal((await auth.getStaffSession(d1a,bearer(a,aToken),true,{throwOnError:true}))?.staffId,1);
 assert.ok(a.sqlite.prepare("SELECT last_activity_at_ms FROM staff_auth_session_records WHERE session_digest=?").get(aDigest).last_activity_at_ms>=record.created_at_ms);
 await auth.destroyAdminSession(d1a,bearer(a,aToken));
 assert.equal(await auth.getStaffSession(d1a,bearer(a,aToken),false,{throwOnError:true}),null);
 assert.equal(await auth.refreshStaffGeoVerification(d1a,bearer(a,aToken)),false);
 assert.ok(a.sqlite.prepare("SELECT revoked_at_ms FROM staff_auth_session_records WHERE session_digest=?").get(aDigest).revoked_at_ms);
 const bDigest=await auth.digestHex(bToken);
 const bRecord=b.sqlite.prepare("SELECT created_at_ms FROM staff_auth_session_records WHERE session_digest=?").get(bDigest);
 b.sqlite.prepare("UPDATE staff_auth_session_records SET created_at_ms=?,last_activity_at_ms=?,expires_at_ms=? WHERE session_digest=?").run(bRecord.created_at_ms-300000,bRecord.created_at_ms-300000,bRecord.created_at_ms-100000,bDigest);
 assert.equal(await auth.getStaffSession(d1b,bearer(b,bToken),false,{throwOnError:true}),null);
 console.log("PASS D1-authoritative staff session: KV outage, isolated tenants, legacy deny, heartbeat, expiry, geo and revocation");

 // Reused codes across installations are valid, but ambiguous local codes fail closed.
 a.sqlite.prepare("INSERT INTO customers VALUES(2,'Ambiguous fixture',?,?,?,'active',NULL)").run(code,"other-user","192.168.1.11");
 assert.equal((await payment.resolvePaybillCustomerCode(a.env.DB,code)).reason,"ambiguous_code");
 assert.equal((await payment.resolvePaybillCustomerCode(b.env.DB,code)).matched,true);
 // Revocation in one tenant does not revoke the other tenant's account.
 await auth.destroyAdminSession(a.env,bearer(a,a.staffToken));
 await clients.destroyClientSession(a.env,bearer(a,a.clientToken));
 assert.equal(await auth.getStaffSession(a.env,bearer(a,a.staffToken)),null);
 assert.equal(await clients.getClientSession(a.env,bearer(a,a.clientToken)),null);
 assert.equal((await auth.getStaffSession(b.env,bearer(b,b.staffToken)))?.staffId,1);
 assert.equal((await clients.getClientSession(b.env,bearer(b,b.clientToken)))?.customerId,1);
 console.log("PASS synthetic A/B: duplicate customer/PPPoE/IP/record IDs, separate sessions, PayBill lookup, agent auth, encrypted credentials, custom ports and revocation");
}finally{a.sqlite.close();b.sqlite.close()}

const standalone=await policy.readPaymentPolicy({PAYMENT_POLICY_MODE:"owner_standalone"});
assert.equal(policy.permitsGateway(standalone,"NAGAD_PAYBILL"),true);
assert.equal(policy.permitsGateway(await policy.readPaymentPolicy({PAYMENT_POLICY_MODE:"central_managed"}),"NAGAD_PAYBILL"),false);
assert.equal(policy.permitsGateway(await policy.readPaymentPolicy({PAYMENT_POLICY_MODE:"owner_standalone",PAYMENT_POLICY_TENANT_ID:"external"}),"bkash"),false);
assert.equal(policy.permitsGateway(new Set(["gateway.nagad_paybill"]),"NAGAD_PAYBILL"),false);
assert.equal(policy.merchantWithinValidity({activation_at_ms:100,expiry_at_ms:200},199),true);
assert.equal(policy.merchantWithinValidity({activation_at_ms:100,expiry_at_ms:200},200),false);
assert.equal(policy.merchantWithinValidity({activation_at_ms:null,expiry_at_ms:null},200),false);
assert.equal(policy.merchantWithinValidity({activation_at_ms:201,expiry_at_ms:null},200),false);
console.log("PASS payment policy fallback, managed deny, PayBill feature and validity boundaries");
