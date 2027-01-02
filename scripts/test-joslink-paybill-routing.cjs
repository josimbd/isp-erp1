const assert=require("node:assert/strict");
const fs=require("node:fs");
const ts=require("typescript");
const {DatabaseSync}=require("node:sqlite");

// JOSLink PayBill routing, end to end with synthetic data only: bKash calls the
// owner's biller, the owner checks it and passes it on, signed, to the ISP's
// real v1.4 receiver, which posts the bill by client code. No provider call.
const cache=new Map();
class HostError extends Error{constructor(code,status=400){super(code);this.code=code;this.status=status;}}
const hostEnabled=e=>e.JOSLINK_SMS_HOST==="on"&&e.PAYMENT_POLICY_MODE==="owner_standalone"&&!e.PAYMENT_POLICY_TENANT_ID&&!e.PAYMENT_POLICY_DB;
const stubs={"./joslink-sms-host.server":{hostEnabled,HostError},"./auth.server":{digestHex:require("./fixtures/cascade-route-fixture.cjs").auth.digestHex},"./customer-connection.server":{linkedCustomerRouter:async()=>({router_id:1,branch_id:1,pop_id:2})}};
function load(name){
 if(name.endsWith("?raw"))return {default:fs.readFileSync("app/lib/"+name.slice(0,-4),"utf8")};
 const key=name.replace(/^\.\//,"").replace(/\.ts$/,"");
 if(stubs["./"+key])return stubs["./"+key];
 if(cache.has(key))return cache.get(key);
 const source=fs.readFileSync("app/lib/"+key+".ts","utf8");
 const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const exports={};cache.set(key,exports);
 Function("exports","require",code)(exports,path=>load(path.replace(/^\.\//,"")));
 return exports;
}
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
CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
CREATE TABLE staff(id INTEGER PRIMARY KEY);
CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id,status,archived_at); INSERT INTO pops VALUES(2,1,'active',NULL),(7,NULL,'active',NULL);
CREATE TABLE bw_resellers(id INTEGER PRIMARY KEY,status);
CREATE TABLE packages(id INTEGER PRIMARY KEY,duration_days,mikrotik_router_id);INSERT INTO packages VALUES(1,30,1);
CREATE TABLE customers(id INTEGER PRIMARY KEY,package_id,mikrotik_router_id,archived_at,is_vip,expire_date,updated_at); INSERT INTO customers VALUES(1,1,1,NULL,0,date('now','+6 hours'),NULL);
CREATE TABLE customer_network_devices(customer_id,router_id,status);
CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id,pop_id,is_active);INSERT INTO erp_mikrotik_routers VALUES(1,1,2,1);
CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id,package_id,amount,status,paid_date,archived_at);INSERT INTO invoices VALUES(1,1,1,100,'unpaid',NULL,NULL),(2,1,1,100,'unpaid',NULL,NULL),(3,1,1,100,'unpaid',NULL,NULL);
CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id,customer_id,amount,discount_amount,payment_method,transaction_id UNIQUE,reference,payment_status,approved_at);
CREATE TABLE payment_reference_registry(normalized_reference PRIMARY KEY,source_type,source_id);
CREATE TABLE payment_settlements(id INTEGER PRIMARY KEY,payment_id INTEGER NOT NULL UNIQUE,invoice_id INTEGER NOT NULL,customer_id INTEGER NOT NULL,branch_id INTEGER,pop_id INTEGER,gateway,settlement_mode,status,amount,currency,transaction_id,verification_source,verified_at,approved_at);

CREATE TABLE payment_merchant_accounts(id INTEGER PRIMARY KEY,provider,branch_id,pop_id,environment,status,activation_at_ms,expiry_at_ms);
INSERT INTO payment_merchant_accounts VALUES(1,'BKASH_PAYBILL',1,NULL,'live','verified',0,NULL),(2,'NAGAD_PAYBILL',1,2,'live','verified',0,NULL);
CREATE TABLE payment_gateway_scopes(provider,branch_id,portal,pop_id,enabled);INSERT INTO payment_gateway_scopes VALUES('BKASH_PAYBILL',1,'customer',NULL,1),('NAGAD_PAYBILL',1,'customer',2,1);
CREATE TABLE payment_gateway_extended_scopes(merchant_account_id,tenant_id,portal_type,pop_id,reseller_id,is_enabled);
CREATE TABLE payment_gateway_settlement_modes(gateway,settlement_mode);INSERT INTO payment_gateway_settlement_modes VALUES('bkash','auto'),('nagad','auto');
CREATE TABLE finance_accounts(id INTEGER PRIMARY KEY,account_name,status);INSERT INTO finance_accounts VALUES(1,'bkash','active'),(2,'nagad','active');
CREATE TABLE finance_ledger_entries(id INTEGER PRIMARY KEY,account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by);
CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);
CREATE TABLE expired_portal_reseller_customers(tenant_id,customer_id,reseller_id);
CREATE TABLE customer_connection_control(customer_id,version,requested_pppoe_username,desired_state,sync_state,last_synced_state,requested_by_staff_id,requested_at,last_error,retry_count,next_retry_at);
CREATE TABLE customer_connection_control_audit(customer_id,version,action,actor_staff_id,desired_state);
CREATE TABLE customer_mikrotik_service_desired(customer_id,manual_override,desired_enabled,requested_by_staff_id);
CREATE TABLE customer_mikrotik_service_state(customer_id,service_enabled,router_id,pppoe_username);
CREATE TABLE mikrotik_router_agent_tokens(router_id,is_active);
CREATE TABLE mikrotik_agent_commands(router_id,customer_id,operation,force_password,status);
ALTER TABLE erp_mikrotik_routers ADD COLUMN connection_mode TEXT DEFAULT 'router_agent';
ALTER TABLE customers ADD COLUMN name TEXT DEFAULT 'Fixture Customer';
ALTER TABLE customers ADD COLUMN client_code TEXT DEFAULT 'FIXTURE-1';
ALTER TABLE customers ADD COLUMN username TEXT DEFAULT 'fixture-pppoe';
ALTER TABLE customers ADD COLUMN status TEXT DEFAULT 'active';
ALTER TABLE customers ADD COLUMN billing_status TEXT DEFAULT 'active';
ALTER TABLE customers ADD COLUMN protocol_type TEXT DEFAULT 'pppoe';
ALTER TABLE invoices ADD COLUMN invoice_number TEXT DEFAULT 'fixture-invoice';
ALTER TABLE invoices ADD COLUMN billing_period TEXT;
ALTER TABLE invoices ADD COLUMN due_date TEXT;
UPDATE invoices SET due_date=date('now','+6 hours','+1 day'),billing_period=CASE id WHEN 1 THEN '2026-12' WHEN 2 THEN '2027-01' ELSE '2027-02' END;
INSERT INTO customer_connection_control VALUES(1,1,'fixture-pppoe','off','synced','off',NULL,NULL,NULL,0,NULL);
INSERT INTO customer_connection_control_audit VALUES(1,1,'requested',NULL,'off');
INSERT INTO customer_mikrotik_service_desired VALUES(1,0,1,NULL);
INSERT INTO customer_mikrotik_service_state VALUES(1,0,1,'fixture-pppoe');
INSERT INTO mikrotik_router_agent_tokens VALUES(1,1);

`);
for(const name of ["2026-11-30-reseller-wallets","2026-12-02-package-network-tariffs","0140_payment_checkout_attempts","2026-12-17-bkash-paybill-v14","2026-12-17-bkash-paybill-v14-review","2026-11-28-paybill-legacy-client-codes"])sql.exec(fs.readFileSync("migrations/"+name+".sql","utf8"));
sql.exec(`INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');
 INSERT INTO reseller_wallets(id,tenant_id,scope,mode,rate_bps,credit_limit_minor,enabled) VALUES(1,'owner_standalone','pop:2','prepaid',1000,0,1),(2,'owner_standalone','pop:7','prepaid',1000,0,1);
 INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor) VALUES(1,'deposit','funding',10000);
 INSERT INTO package_tariff_rates(package_id,scope,monthly_minor,buy_minor,sell_minor) VALUES(1,'global',10000,6000,10000);
 INSERT INTO tariff_merchant_owners VALUES(1,'main'),(2,'local');`);

const isp=load("bkash-paybill-v14.server"),fwd=load("joslink-paybill-forward.server");
// The owner's installation: its own database, never the ISP's.
const owner=new DatabaseSync(":memory:");
function ostmt(query,bindings=[]){const p=()=>owner.prepare(query);return {bind:(...a)=>ostmt(query,a),first:async()=>p().get(...bindings)??null,all:async()=>({results:p().all(...bindings)}),run:async()=>({meta:p().run(...bindings)})};}
const odb={prepare:ostmt,batch:async items=>{owner.exec("BEGIN");try{const out=[];for(const s of items)out.push(await s.run());owner.exec("COMMIT");return out;}catch(e){owner.exec("ROLLBACK");throw e;}}};
owner.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT)");
for(const f of ["2027-01-01-joslink-sms-wallet","2027-01-02-joslink-shared-channels","2027-01-02-joslink-paybill-routing"]){const m=fs.readFileSync("migrations/"+f+".sql","utf8");owner.exec(m);owner.exec(m);}
for(const id of ["isp-alpha","isp-beta"])owner.prepare("INSERT INTO joslink_sms_accounts(account_id,label,parent_account_id,token_digest,created_at_ms,updated_at_ms) VALUES(?,?,NULL,?,1,1)").run(id,id,id.padEnd(64,"0").slice(0,64));
const shared=load("joslink-shared-channels.server"),host=load("joslink-paybill-host.server");
const b64url=b=>Buffer.from(b).toString("base64url");
const BKASH_IP="198.51.100.7",OTHER_IP="203.0.113.9";
const count=table=>sql.prepare("SELECT count(*) n FROM "+table).get().n;
(async()=>{
 const keys=await crypto.subtle.generateKey("Ed25519",true,["sign","verify"]);
 const priv=b64url(await crypto.subtle.exportKey("pkcs8",keys.privateKey)),pub=b64url(await crypto.subtle.exportKey("raw",keys.publicKey));
 const other=await crypto.subtle.generateKey("Ed25519",true,["sign","verify"]);
 const otherPriv=b64url(await crypto.subtle.exportKey("pkcs8",other.privateKey));

 // 1. The signature: this account, this path, this body, fresh, owner's key only.
 const ve={JOSLINK_OWNER_FORWARD_PUBLIC_KEY:pub,JOSLINK_ACCOUNT_ID:"isp-alpha"};
 const h=new Headers(await fwd.signForward({JOSLINK_PAYBILL_FORWARD_KEY:priv},"isp-alpha","/api/payBill","{}"));
 assert.equal(await fwd.verifiedForward(ve,h,"/api/payBill","{}"),true);
 assert.equal(await fwd.verifiedForward(ve,h,"/api/payBill","{ }"),false,"body changed");
 assert.equal(await fwd.verifiedForward(ve,h,"/api/queryBill","{}"),false,"path changed");
 assert.equal(await fwd.verifiedForward({...ve,JOSLINK_ACCOUNT_ID:"isp-beta"},h,"/api/payBill","{}"),false,"another ISP");
 assert.equal(await fwd.verifiedForward(ve,h,"/api/payBill","{}",Date.now()+301000),false,"too old");
 assert.equal(await fwd.verifiedForward({JOSLINK_ACCOUNT_ID:"isp-alpha"},h,"/api/payBill","{}"),false,"no owner key set");
 const forged=new Headers(await fwd.signForward({JOSLINK_PAYBILL_FORWARD_KEY:otherPriv},"isp-alpha","/api/payBill","{}"));
 assert.equal(await fwd.verifiedForward(ve,forged,"/api/payBill","{}"),false,"not the owner's key");
 await assert.rejects(fwd.signForward({},"isp-alpha","/api/payBill","{}"),/FORWARD_KEY_UNAVAILABLE/);

 // 2. The ISP: its real v1.4 receiver, bKash's address listed, owner's key set.
 const ispEnv={DB:db,PAYMENT_POLICY_MODE:"owner_standalone",BKASH_V14_INGRESS:"explicit-v1",BKASH_V14_ENVIRONMENT:"live",
  BKASH_V14_MERCHANT_ACCOUNT_ID:"1",BKASH_V14_ORIGINS:'["https://alpha.example"]',BKASH_V14_VAULT_KEY:"34".repeat(32),...ve};
 const ispLogin={username:"fixture",password:["fixture","pass"].join("-"),keyValue:"fixture-key"};
 await isp.saveBkashV14Profile(ispEnv,"owner_standalone",1,ispLogin);
 sql.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run(isp.paybillSourceKey("owner_standalone"),JSON.stringify([BKASH_IP]));
 const ispAuth={UserName:ispLogin.username,Password:ispLogin.password,keyValue:ispLogin.keyValue};
 const direct=(op,body,ip)=>isp.handleBkashPaybillV14(ispEnv,new Request("https://alpha.example/api/"+op,{method:"POST",headers:{"Content-Type":"application/json",...(ip?{"CF-Connecting-IP":ip}:{})},body:JSON.stringify(body)}));
 assert.equal((await direct("queryBill",{...ispAuth,CustomerNo:"FIXTURE-1"},OTHER_IP)).status,403,"unlisted caller, no signature");
 const badSig=await isp.handleBkashPaybillV14(ispEnv,new Request("https://alpha.example/api/queryBill",{method:"POST",headers:{"Content-Type":"application/json",...Object.fromEntries(forged)},body:JSON.stringify({...ispAuth,CustomerNo:"FIXTURE-1"})}));
 assert.equal(badSig.status,403,"forged forward");

 // The owner's side passes calls to alpha's real receiver; beta is scripted.
 let beta=async()=>Response.json({ErrorCode:"404",ErrorMsg:"Customer not found"}),alphaDown=false,seen=[];
 const fetcher=async r=>{
  const u=new URL(r.url),body=await r.text();seen.push([u.origin,u.pathname]);
  assert.ok(r.headers.get("X-JOSLink-Forward-Signature"),"every forward is signed");
  assert.equal(JSON.parse(body).UserName,u.origin==="https://alpha.example"?ispLogin.username:"beta-user","ISP's own login, never the owner's");
  if(u.origin==="https://alpha.example"){if(alphaDown)throw Error("network");return isp.handleBkashPaybillV14(ispEnv,new Request(r.url,{method:"POST",headers:r.headers,body}));}
  return beta(JSON.parse(body),u.pathname);
 };
 const env={DB:odb,JOSLINK_SMS_HOST:"on",JOSLINK_SHARED_CHANNELS:"on",PAYMENT_POLICY_MODE:"owner_standalone",JOSLINK_PAYBILL_VAULT_KEY:"56".repeat(32),JOSLINK_PAYBILL_FORWARD_KEY:priv};
 const hub=(body)=>host.paybillChange(env,body,7,"https://owner.example");
 const call=(biller,op,body,ip=BKASH_IP,e=env)=>host.handlePaybillHost(e,new Request("https://owner.example/api/joslink-paybill/"+biller+"/"+op,{method:"POST",headers:{"Content-Type":"application/json","CF-Connecting-IP":ip},body:JSON.stringify(body)}),biller,op,fetcher);
 const json=async r=>({status:r.status,...await r.json()});

 // 3. Setup from System Hub. Logins are shown once and stored encrypted.
 assert.equal((await call("shared","queryBill",{})).status,403,"no biller yet");
 await assert.rejects(hub({op:"paybill-isp-link",account_id:"isp-alpha",origin:"http://alpha.example",login:ispLogin}),/INVALID_ORIGIN/);
 await assert.rejects(hub({op:"paybill-isp-link",account_id:"isp-alpha",origin:"https://alpha.example/api",login:ispLogin}),/INVALID_ORIGIN/);
 await assert.rejects(hub({op:"paybill-isp-link",account_id:"isp-alpha",origin:"https://alpha.example",login:{username:"x"}}),/INVALID_LOGIN/);
 await assert.rejects(hub({op:"paybill-isp-link",account_id:"nobody",origin:"https://alpha.example",login:ispLogin}),/ACCOUNT_NOT_FOUND/);
 await hub({op:"paybill-isp-link",account_id:"isp-alpha",origin:"https://alpha.example",login:ispLogin});
 await hub({op:"paybill-isp-link",account_id:"isp-beta",origin:"https://beta.example",login:{username:"beta-user",password:["beta","password"].join("-"),keyValue:"beta-key-value"}});
 await assert.rejects(hub({op:"paybill-sources",sources:["999.1.1.1"]}),/INVALID_SOURCES/);
 await hub({op:"paybill-sources",sources:[BKASH_IP]});
 const sep=await hub({op:"paybill-biller-create",biller_id:"isp-alpha"}),one=await hub({op:"paybill-biller-create",biller_id:"shared"});
 await assert.rejects(hub({op:"paybill-biller-create",biller_id:"shared"}),/BILLER_EXISTS/);
 await assert.rejects(hub({op:"paybill-biller-create",biller_id:"nobody"}),/ACCOUNT_NOT_FOUND/);
 assert.equal(sep.endpoints.payBill,"https://owner.example/api/joslink-paybill/isp-alpha/payBill");
 assert.ok(sep.shown_once&&sep.credentials.password.length>=16);
 const stored=owner.prepare("SELECT encrypted_credentials,encryption_iv FROM joslink_paybill_billers UNION ALL SELECT encrypted_credentials,encryption_iv FROM joslink_paybill_isps").all();
 for(const r of stored)for(const secret of [sep.credentials.password,one.credentials.password,ispLogin.password,"beta-password"])assert.ok(!r.encrypted_credentials.includes(secret),"logins never in plain text");
 const view=JSON.stringify(await host.paybillOverview(env));
 for(const secret of [sep.credentials.password,ispLogin.password,"beta-password",sep.credentials.keyValue])assert.ok(!view.includes(secret),"overview shows no login");
 const sepAuth={UserName:sep.credentials.username,Password:sep.credentials.password,keyValue:sep.credentials.keyValue};
 const oneAuth={UserName:one.credentials.username,Password:one.credentials.password,keyValue:one.credentials.keyValue};

 // 4. Separate biller: refused until the ISP is on "ours, separate".
 assert.equal((await call("isp-alpha","queryBill",{...sepAuth,CustomerNo:"FIXTURE-1"})).status,404);
 await shared.sharedChange(env,{op:"option",channel:"bkash_paybill",option:"separate",enabled:true},7);
 await shared.sharedChange(env,{op:"mode",account_id:"isp-alpha",channel:"bkash_paybill",mode:"separate"},7);
 await shared.sharedChange(env,{op:"charge",account_id:"isp-alpha",channel:"bkash_paybill",percent_bp:100,fixed_paisa:0,fee_bearer:"isp"},7);
 assert.equal((await call("isp-alpha","queryBill",{...sepAuth,CustomerNo:"FIXTURE-1"},OTHER_IP)).status,403,"only bKash's address");
 assert.equal((await call("isp-alpha","queryBill",{...sepAuth,Password:["wrong","password","x"].join("-"),CustomerNo:"FIXTURE-1"})).status,403,"wrong login");
 assert.equal((await call("isp-alpha","queryBill",{...oneAuth,CustomerNo:"FIXTURE-1"})).status,403,"another biller's login");
 assert.equal((await call("isp-beta","queryBill",{...sepAuth,CustomerNo:"FIXTURE-1"})).status,403,"beta has no biller");
 const q=await json(await call("isp-alpha","queryBill",{...sepAuth,CustomerNo:"FIXTURE-1"}));
 assert.deepEqual([q.ErrorCode,q.ConsumerName,q.BillAmount],["200","Fixture Customer","300.00"],"same client code as in the ERP");
 // A payment: posted to every open bill by the ISP, money recorded once for it.
 const pay={...sepAuth,CustomerNo:"FIXTURE-1",BillMonth:"122026",Amount:"300.00",TrxId:"FIXTURE-OWN-1"};
 const p=await json(await call("isp-alpha","payBill",pay));
 assert.deepEqual([p.ErrorCode,p.TrxId,p.TotalAmount],["200","FIXTURE-OWN-1","300.00"]);
 assert.equal(count("payments"),3);
 assert.equal(sql.prepare("SELECT count(*) n FROM invoices WHERE customer_id=1 AND status='paid'").get().n,3);
 const ledger=()=>owner.prepare("SELECT account_id,kind,amount_paisa FROM joslink_collection_ledger ORDER BY entry_id").all().map(x=>({...x}));
 assert.deepEqual(ledger(),[{account_id:"isp-alpha",kind:"collection",amount_paisa:30000},{account_id:"isp-alpha",kind:"charge",amount_paisa:-300}]);
 assert.equal(owner.prepare("SELECT state FROM joslink_paybill_routes WHERE trx_ref='fixture-own-1'").get().state,"completed");
 // bKash retries: nothing posts twice, nothing recorded twice.
 assert.equal((await json(await call("isp-alpha","payBill",pay))).ErrorCode,"200");
 assert.equal(count("payments"),3);assert.equal(ledger().length,2);
 assert.equal((await json(await call("isp-alpha","searchTransaction",{...sepAuth,TrxId:"FIXTURE-OWN-1"}))).ErrorCode,"200");
 assert.equal((await json(await call("shared","searchTransaction",{...oneAuth,TrxId:"FIXTURE-OWN-1"}))).ErrorCode,"404","another biller cannot look it up");
 // Same TrxId with another amount is refused before anything is sent.
 seen=[];assert.equal((await call("isp-alpha","payBill",{...pay,Amount:"100.00"})).status,409);assert.equal(seen.length,0);

 // 5. One shared biller: the ISP is found by its own client code.
 sql.exec("INSERT INTO invoices(id,customer_id,package_id,amount,status,billing_period,due_date) VALUES(5,1,1,100,'unpaid','2027-03',date('now','+6 hours','+1 day'))");
 assert.equal((await json(await call("shared","queryBill",{...oneAuth,CustomerNo:"FIXTURE-1"}))).ErrorMsg,"Customer not found","no ISP on one shared yet");
 await shared.sharedChange(env,{op:"option",channel:"bkash_paybill",option:"single",enabled:true},7);
 for(const id of ["isp-alpha","isp-beta"])await shared.sharedChange(env,{op:"mode",account_id:id,channel:"bkash_paybill",mode:"single"},7);
 assert.equal((await call("isp-alpha","queryBill",{...sepAuth,CustomerNo:"FIXTURE-1"})).status,404,"separate biller off once alpha is on one shared");
 const sq=await json(await call("shared","queryBill",{...oneAuth,CustomerNo:"FIXTURE-1"}));
 assert.deepEqual([sq.ErrorCode,sq.BillAmount],["200","100.00"]);
 assert.equal((await json(await call("shared","queryBill",{...oneAuth,CustomerNo:"NO-SUCH-CODE"}))).ErrorMsg,"Customer not found");
 // Two ISPs with the same code: refused, never guessed.
 beta=async b=>b.CustomerNo==="FIXTURE-1"?Response.json({ErrorCode:"200",ErrorMsg:"Successful",BillAmount:"50.00"}):Response.json({ErrorCode:"404",ErrorMsg:"Customer not found"});
 assert.equal((await json(await call("shared","queryBill",{...oneAuth,CustomerNo:"FIXTURE-1"}))).ErrorMsg,"Customer code is not unique");
 // An ISP that does not answer might have the code: try again later.
 beta=async()=>{throw Error("down");};
 assert.equal((await call("shared","payBill",{...oneAuth,CustomerNo:"FIXTURE-1",Amount:"100.00",TrxId:"FIXTURE-ONE-0"})).status,503);
 assert.equal(owner.prepare("SELECT count(*) n FROM joslink_paybill_routes WHERE trx_ref='fixture-one-0'").get().n,0,"nothing reserved");
 beta=async()=>Response.json({ErrorCode:"404",ErrorMsg:"Customer not found"});
 const sp=await json(await call("shared","payBill",{...oneAuth,CustomerNo:"FIXTURE-1",Amount:"100.00",TrxId:"FIXTURE-ONE-1"}));
 assert.deepEqual([sp.ErrorCode,sp.TotalAmount],["200","100.00"]);
 assert.equal(sql.prepare("SELECT reference FROM payments WHERE invoice_id=5").get().reference,"FIXTURE-ONE-1");
 assert.deepEqual(ledger().slice(2),[{account_id:"isp-alpha",kind:"collection",amount_paisa:10000},{account_id:"isp-alpha",kind:"charge",amount_paisa:-100}]);
 // A retry goes straight to the ISP it went to before.
 seen=[];assert.equal((await json(await call("shared","payBill",{...oneAuth,CustomerNo:"FIXTURE-1",Amount:"100.00",TrxId:"FIXTURE-ONE-1"}))).ErrorCode,"200");
 assert.deepEqual(seen,[["https://alpha.example","/api/payBill"]]);assert.equal(ledger().length,4);

 // 6. No answer from the ISP: bKash is told to try again, then search settles it.
 sql.exec("INSERT INTO invoices(id,customer_id,package_id,amount,status,billing_period,due_date) VALUES(6,1,1,100,'unpaid','2027-04',date('now','+6 hours','+1 day'))");
 const lost={...oneAuth,CustomerNo:"FIXTURE-1",Amount:"100.00",TrxId:"FIXTURE-ONE-2"};
 const reserved=await call("shared","queryBill",{...oneAuth,CustomerNo:"FIXTURE-1"});assert.equal(reserved.status,200);
 owner.prepare("INSERT INTO joslink_paybill_routes(trx_ref,biller_id,account_id,amount_minor,state,created_at_ms,updated_at_ms) VALUES('fixture-one-2','shared','isp-alpha',10000,'sent',1,1)").run();
 alphaDown=true;
 assert.equal((await call("shared","payBill",lost)).status,503);
 assert.equal(owner.prepare("SELECT state FROM joslink_paybill_routes WHERE trx_ref='fixture-one-2'").get().state,"unknown");
 assert.equal(ledger().length,4,"nothing recorded without the ISP's answer");
 alphaDown=false;
 assert.equal((await json(await call("shared","payBill",lost))).ErrorCode,"200");
 assert.equal((await json(await call("shared","searchTransaction",{...oneAuth,TrxId:"FIXTURE-ONE-2"}))).ErrorCode,"200");
 assert.equal(owner.prepare("SELECT state FROM joslink_paybill_routes WHERE trx_ref='fixture-one-2'").get().state,"completed");
 assert.equal(ledger().filter(x=>x.kind==="collection").length,3);

 // 7. Off switches: biller off, shared channels off, keys missing.
 await hub({op:"paybill-biller-enabled",biller_id:"shared",enabled:false});
 assert.equal((await call("shared","queryBill",{...oneAuth,CustomerNo:"FIXTURE-1"})).status,403);
 assert.equal((await call("shared","queryBill",{...oneAuth,CustomerNo:"FIXTURE-1"},BKASH_IP,{...env,JOSLINK_SHARED_CHANNELS:undefined})).status,404);
 assert.equal((await call("shared","queryBill",{...oneAuth,CustomerNo:"FIXTURE-1"},BKASH_IP,{...env,JOSLINK_PAYBILL_FORWARD_KEY:undefined})).status,503);
 await hub({op:"paybill-sources",sources:[]});
 await hub({op:"paybill-biller-enabled",biller_id:"shared",enabled:true});
 assert.equal((await call("shared","queryBill",{...oneAuth,CustomerNo:"FIXTURE-1"})).status,403,"empty list lets no one in");
 console.log("PASS JOSLink PayBill routing: signed forward (body/path/account/age/key), owner biller login and bKash address, separate biller, one shared biller by client code (unique, none, two ISPs, ISP down), real ISP receiver posts the bill, ledger once with charge, retry and search, off switches, logins never shown (synthetic data only)");
})().catch(e=>{console.error(e);process.exitCode=1;});
