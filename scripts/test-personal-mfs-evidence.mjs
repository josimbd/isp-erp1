import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import {DatabaseSync} from "node:sqlite";
import {webcrypto,createHash,timingSafeEqual} from "node:crypto";
import {MFS_PROVIDERS,normalizeMfsMobile,officialMfsSender,parseMfsReceipt} from "../app/lib/mfs-personal-parser.mjs";

globalThis.crypto??=webcrypto;
// This evidence fixture must never contact payment providers or other external services.
globalThis.fetch=async()=>{throw Error("Unexpected external fetch in isolated Personal MFS evidence fixture")};
const read=p=>fs.readFileSync(new URL("../"+p,import.meta.url),"utf8");
const compile=(path,imports={})=>{
 const code=ts.transpileModule(read(path),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const exports={};new Function("exports","require",code)(exports,key=>{if(!Object.hasOwn(imports,key))throw Error("Unexpected import "+key);return imports[key]});
 return exports;
};
const parser={MFS_PROVIDERS,normalizeMfsMobile,officialMfsSender,parseMfsReceipt};
const auth={
 digestHex:async s=>createHash("sha256").update(s).digest("hex"),
 safeSecretEqual:(a,b)=>a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b)),
 getStaffSession:async env=>env.session,
 hasPermission:(s,key)=>s.permissions.includes("*")||s.permissions.includes(key),
 isSameOrigin:req=>req.headers.get("Origin")===new URL(req.url).origin
};
const policy=compile("app/lib/payment-tenant-policy.server.ts");
const vault=compile("app/lib/payment-merchant-vault.server.ts");
// Load the real settlement policy dependencies without opening network or router access.
const transport=compile("app/lib/payment-provider-transport.server.ts");
const token=compile("app/lib/bkash-v2-token.server.ts",{"./payment-provider-transport.server.ts":transport});
const erpTestPolicy=compile("app/lib/bkash-v2-erp-test-policy.server.ts",{"./bkash-v2-token.server":token,"./payment-tenant-policy.server":policy});
const stagePolicy=compile("app/lib/bkash-v2-stage-policy.server.ts",{"./bkash-v2-token.server":token});
const settlementConstants=compile("app/lib/payment-settlement.constants.ts");
const settlement=compile("app/lib/payment-settlement.server.ts",{"./auth.server":auth,"./customer-connection.server":{linkedCustomerRouter:()=>{throw Error("Unexpected router access in isolated Personal MFS evidence fixture")}},"./payment-settlement.constants":settlementConstants,"./payment-tenant-policy.server":policy,"./bkash-v2-erp-test-policy.server":erpTestPolicy,"./bkash-v2-stage-policy.server":stagePolicy});
const {ingestMfsPersonal,manageMfs,loadMfsManagement,classifyMfsEvidence}=compile("app/lib/mfs-personal-evidence.server.ts",{"./auth.server":auth,"./payment-tenant-policy.server":policy,"./payment-merchant-vault.server":vault,"./payment-settlement.server":settlement,"./mfs-personal-parser.mjs":parser});

let checks=0;const eq=(a,b)=>{assert.deepEqual(a,b);checks++};
const fixtures=[
 ["Received Tk 500.00 from 01712345678. TrxID ABCD1234 Reference: JOS-1; Balance Tk 1000",50000,"ABCD1234","01712345678","JOS-1",false],
 ["Payment received BDT 1,250.25 from +8801812345678 TrxID NAGAD1234 Ref: C-100",125025,"NAGAD1234","01812345678","C-100",false],
 ["৳ ৫০০ পেয়েছেন ০১৭১২৩৪৫৬৭৮ থেকে ট্রানজেকশন আইডি TEST1234 রেফারেন্স: JOS-1",50000,"TEST1234","01712345678","JOS-1",false],
 ["Cash In received Tk 50 from 01912345678 TrxID ROCKET01",5000,"ROCKET01","01912345678","",false],
 ["Received Tk 100 from 01712345678 TrxID UPAY1000 Reference: @bad",10000,"UPAY1000","01712345678","@bad",true],
 ["Received Tk 100 from 01712345678 TrxID UPAY1001 Reference",10000,"UPAY1001",null,"",true],
 ["Received Tk 100 TrxID ABCD1234 from 01712345678 Ref:",10000,"ABCD1234","01712345678","",false]
];
for(const [raw,amountMinor,trxId,senderMobile,reference,invalidReference] of fixtures)eq(parseMfsReceipt(raw),{amountMinor,trxId,senderMobile,reference,invalidReference});
for(const raw of ["You sent Tk 500 to 01712345678 TrxID ABCD1234","OTP 123456 Received Tk 500 TrxID ABCD1234","Refund received Tk 10 TrxID ABCD1234","Received Tk 500 without transaction identifier","Balance Tk 50 TrxID TEST1234","Received from 01712345678 Balance Tk 50 TrxID TEST1234","Received Tk 500 TrxID TEST1234 TrxID OTHER1234"])eq(parseMfsReceipt(raw),null);
eq(officialMfsSender("bkash_personal","bKash"),true);eq(officialMfsSender("bkash_personal","01712345678"),false);eq(officialMfsSender("nagad_personal","bKash"),false);eq(normalizeMfsMobile("+8801712345678"),"01712345678");
const sqlite=new DatabaseSync(":memory:");sqlite.exec(`
 PRAGMA foreign_keys=ON;
 CREATE TABLE staff(id INTEGER PRIMARY KEY,role TEXT,is_active INTEGER);
 INSERT INTO staff VALUES(1,'admin',1),(2,'staff',1),(3,'super_admin',1);
 CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled INTEGER,revoked_after_ms INTEGER);
 CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,client_code TEXT,username TEXT,phone TEXT,archived_at TEXT);
 INSERT INTO customers VALUES(1,'JOS-1','ppp-1','01712345678',NULL),(2,'JOS-2','ppp-2','01712345678',NULL),(3,'JOS-3','ppp-3','01812345678',NULL),(4,'OLD','ppp-old','01912345678','2026-01-01');
 CREATE TABLE legacy_client_codes(client_code TEXT PRIMARY KEY,customer_id INTEGER);
 INSERT INTO legacy_client_codes VALUES('LEGACY-1',1),('ARCHIVED-1',4);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,amount REAL,status TEXT,archived_at TEXT);
 INSERT INTO invoices VALUES(1,1,500,'unpaid',NULL),(2,2,500,'unpaid',NULL),(3,3,100,'unpaid',NULL);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER,customer_id INTEGER,amount REAL,discount_amount REAL DEFAULT 0,payment_status TEXT,transaction_id TEXT,reference TEXT);
 CREATE TABLE payment_reference_registry(normalized_reference TEXT PRIMARY KEY);
 INSERT INTO payment_reference_registry VALUES('already-posted');
 CREATE TABLE payment_checkout_attempts(provider_transaction_id TEXT,environment TEXT,status TEXT);
 INSERT INTO payment_checkout_attempts VALUES('VERIFIED-ORDER','live','verified');
`);
const migration=read("migrations/2026-11-29-personal-mfs-sms-webhook.sql");
const before=sqlite.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' ORDER BY name").all();
sqlite.exec(migration);sqlite.exec(migration);
eq(sqlite.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'mfs_%' AND name<>'sqlite_sequence' ORDER BY name").all(),before);
const db={prepare(sql){const bind=(args=[])=>({first:async()=>sqlite.prepare(sql).get(...args)??null,all:async()=>({results:sqlite.prepare(sql).all(...args)}),run:async()=>({meta:sqlite.prepare(sql).run(...args)})});return {...bind(),bind:(...args)=>bind(args)}},batch:async statements=>{sqlite.exec("BEGIN");try{const out=[];for(const stmt of statements)out.push(await stmt.run());sqlite.exec("COMMIT");return out;}catch(e){sqlite.exec("ROLLBACK");throw e;}}};
const env={DB:db,PAYMENT_POLICY_MODE:"owner_standalone",PAYMENT_CREDENTIAL_ENCRYPTION_KEY:"ab".repeat(32),MFS_SMS_INGEST_MODE:"review-only",session:{staffId:1,role:"admin",permissions:["*"]}};
const req=(payload,origin="https://fixture.invalid")=>new Request("https://fixture.invalid/api/mfs-listener-management",{method:"POST",headers:{Origin:origin,"Content-Type":"application/json"},body:JSON.stringify(payload)});
const adminCall=async (payload,e=env,origin)=>manageMfs(e,req(payload,origin));
let resp=await adminCall({intent:"create_config",provider:"bkash_personal",receiver_number:"01700000001"},{...env,session:{staffId:2,role:"staff",permissions:["*"]}});
eq(resp.status,403);
eq((await adminCall({intent:"create_config",provider:"bkash_personal",receiver_number:"01700000001"},env,"https://other.invalid")).status,403);
resp=await adminCall({intent:"create_config",provider:"bkash_personal",receiver_number:"01700000001"});
eq(resp.status,201);const {webhookSecret}=await resp.json();eq(/^[a-f0-9]{64}$/.test(webhookSecret),true);
const config=sqlite.prepare("SELECT * FROM mfs_personal_webhook_configs").get();eq(config.is_enabled,0);eq(config.environment,"sandbox");eq(config.auto_renew_enabled,0);eq(config.webhook_secret_hash,await auth.digestHex(webhookSecret));
eq((await adminCall({intent:"configure",id:config.id,enabled:true,autoRenew:true},{...env,MFS_SMS_INGEST_MODE:undefined})).status,409);
eq((await adminCall({intent:"configure",id:config.id,enabled:true,autoRenew:true})).status,200);
eq((await adminCall({intent:"enroll",device_name:"Fixture",providers:["bkash_personal"],consent:false})).status,400);
resp=await adminCall({intent:"enroll",device_name:"Fixture",providers:["bkash_personal"],consent:true});
eq(resp.status,201);const {deviceUuid,deviceToken}=await resp.json();
eq(sqlite.prepare("SELECT is_active FROM mfs_authorized_listener_devices").get().is_active,0);
const now=Date.now(), event=n=>String(n).padStart(8,"0")+"-1111-4111-8111-111111111111";
const call=(n,raw,options={})=>ingestMfsPersonal(new Request("https://fixture.invalid/api/mfs-personal-webhook",{method:"POST",headers:{"Content-Type":"application/json","X-Webhook-Secret":options.webhookSecret??webhookSecret,"X-Device-Token":options.deviceToken??deviceToken,"X-Device-UUID":options.deviceUuid??deviceUuid,"X-MFS-Config-ID":String(config.id)},body:JSON.stringify({captured_at:options.captured_at??now,event_id:event(n),raw_message:raw,sender_id:options.sender??"bKash"})}),options.env??env,now);
const msg=(trx,reference="JOS-1",phone="01712345678",amount=500)=>"Received Tk "+amount+" from "+phone+" TrxID "+trx+(reference!==null?" Ref: "+reference:"");
eq((await call(1,msg("PENDING1"))).status,403);
eq((await adminCall({intent:"approve",device_uuid:deviceUuid})).status,200);
eq((await call(1,msg("BADTOKEN1"),{deviceToken:"00".repeat(32)})).status,403);
eq((await call(1,msg("BADSECRET"),{webhookSecret:"00".repeat(32)})).status,403);
eq((await call(1,msg("STALE123"),{captured_at:now-600000})).status,400);
eq((await call(1,msg("OFF12345"),{env:{...env,MFS_SMS_INGEST_MODE:undefined}})).status,503);
eq((await call(2,msg("SPOOF123"),{sender:"01712345678"})).status,403);
eq({...sqlite.prepare("SELECT raw_message,parsed_trx_id,status FROM mfs_personal_sms_logs WHERE event_id=?").get(event(2))},{raw_message:null,parsed_trx_id:null,status:"REJECTED_SPOOF"});
let v=await call(3,msg("VALID123"));eq(v.status,201);eq((await v.json()).status,"UNMATCHED_REVIEW");
const row=sqlite.prepare("SELECT * FROM mfs_personal_sms_logs WHERE event_id=?").get(event(3));eq(row.matched_customer_id,1);eq(row.match_method,"REFERENCE");eq(row.parsed_amount,50000);eq(row.parsed_sender_mobile,"01712345678");assert.ok(!row.raw_message.includes("Received"));checks++;
v=await call(3,msg("VALID123"));eq(v.status,200);eq((await v.json()).duplicate,true);
eq((await call(3,msg("CONFLICT1"))).status,409);
eq((await call(4,msg("valid123"))).status,409);
for(const [i,raw,status] of [
 [5,msg("INVALID1","UNKNOWN"),"INVALID_REF_REVIEW"],
 [6,msg("AMBIG123",null),"AMBIGUOUS_MULTIPLE_MATCH"],
 [7,msg("MOBILE01",null,"01812345678",100),"UNMATCHED_REVIEW"],
 [8,msg("MISMATCH","JOS-1","01712345678",499),"AMOUNT_MISMATCH"],
 [9,msg("ALREADY-POSTED"),"DUPLICATE_TRX"],
 [10,msg("VERIFIED-ORDER"),"DUPLICATE_TRX"],
 [11,msg("LEGACY01","LEGACY-1"),"UNMATCHED_REVIEW"],
 [12,msg("ARCHIVE01","ARCHIVED-1"),"INVALID_REF_REVIEW"]
]){
 v=await call(i,raw);eq(v.status,201);eq((await v.json()).status,status);
}
sqlite.exec("INSERT INTO customers VALUES(5,'JOS-X','JOS-1','01900000001',NULL)");
eq((await classifyMfsEvidence(db,parseMfsReceipt(msg("AMBIGREF")))).status,"AMBIGUOUS_MULTIPLE_MATCH");
// The evidence log itself cannot create or modify a financial posting.
eq(sqlite.prepare("SELECT count(*) AS n FROM payments").get().n,0);
eq(sqlite.prepare("SELECT status FROM invoices ORDER BY id").all().map(x=>x.status),["unpaid","unpaid","unpaid"]);
eq(sqlite.prepare("SELECT count(*) AS n FROM payment_reference_registry").get().n,1);
const registry={prepare:()=>({bind:()=>({all:async()=>({results:["gateway.bkash","feature.configure_credentials","feature.auto_settlement_renewal"].map(grant_key=>({grant_key}))})})})};
const other={...env,PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"fixture-b",PAYMENT_POLICY_DB:registry,session:{staffId:3,role:"super_admin",permissions:["*"]}};
eq((await call(13,msg("CROSS123"),{env:other})).status,403);
let snapshot=await loadMfsManagement(other,new Request("https://fixture.invalid/api/mfs-listener-management"));eq(snapshot.status,200);
const otherData=await snapshot.json();eq(otherData.configs,[]);eq(otherData.devices,[]);eq(otherData.logs,[]);
snapshot=await loadMfsManagement(env,new Request("https://fixture.invalid/api/mfs-listener-management"));const publicData=await snapshot.text();assert.doesNotMatch(publicData,/webhook_secret_hash|device_token_hash|raw_message/);assert.ok(!publicData.includes(webhookSecret)&&!publicData.includes(deviceToken));checks+=2;
eq((await adminCall({intent:"revoke",device_uuid:deviceUuid})).status,200);
eq((await call(14,msg("REVOKED1"))).status,403);
eq((await adminCall({intent:"approve",device_uuid:deviceUuid})).status,403);
eq(sqlite.prepare("SELECT is_active FROM mfs_authorized_listener_devices WHERE device_uuid=?").get(deviceUuid).is_active,0);
const mobile=read("apps/mobile/src/lib/api.ts");
assert.match(mobile,/EXPO_PUBLIC_ENABLE_MFS_SMS_LISTENER === 'true'/);assert.match(mobile,/Platform.OS==='android'/);assert.match(mobile,/SecureStore.setItemAsync\(MFS_ENROLLMENT_KEY/);checks+=3;
assert.doesNotMatch(read("apps/mobile/app.json"),/READ_SMS|RECEIVE_SMS|BIND_NOTIFICATION_LISTENER_SERVICE/);checks++;
const ui=read("app/routes/settings-payments.tsx");assert.match(ui,/grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);assert.match(ui,/PersonalMfsPanel/);assert.match(ui,/Provider visibility \(required\)/);checks+=3;
console.log("PASS personal MFS receipt evidence: "+checks+" assertions; sandbox default, tenant/device revocation, spoof/replay/duplicate, strict matching and no financial writes");
