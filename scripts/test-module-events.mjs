import assert from "node:assert/strict"
import {test} from "node:test"
import {DatabaseSync} from "node:sqlite"
import fs from "node:fs"
import path from "node:path"
import ts from "typescript"
import {domain,checkBoundaries} from "./module-boundaries.mjs"

// Load application modules in memory. The vault seam has no network implementation.
const testEnv = {actor:null, owner:false, sent:[]}
const overrides = {
  "app/lib/auth.server.ts": {getStaffSession:async()=>testEnv.actor,
    isSameOrigin:req=>req.headers.get("Origin")===new URL(req.url).origin,
    hasPermission:(actor,p)=>p==="roles.manage"?actor.granted:actor.permissions?.includes(p)},
  "app/lib/commercial-license.server.ts":{requireLicensedAction:async()=>testEnv.locked?new Response(null,{status:423}):null},
  "app/lib/master-settings-access.server.ts":{platformSettingsOwner:async()=>testEnv.owner},
  "app/lib/system-hub-access.server.ts":{hubHeaders:{"Cache-Control":"private, no-store","Vary":"Cookie"},hubStatus:async env=>{
    if(!testEnv.actor)throw new Response(null,{status:401});
    if(!testEnv.owner)throw new Response(null,{status:403});
    return {c:{env,actor:testEnv.actor,tenant:"owner_standalone"},status:{unlocked:testEnv.hubUnlocked===true}};
  },verifyHubActionPin:async(_c,request,pin)=>{if(!testEnv.hubUnlocked||pin!=="87654321"||request.headers.get("Origin")!==new URL(request.url).origin)throw new Response(null,{status:403});}},
  "app/lib/commercial-license-config.server.ts":{readLicenseJSON:request=>request.json()},
  "app/lib/module-health-review.server.ts":{moduleHealthAllowed:c=>testEnv.owner===true&&c.actor.granted===true&&testEnv.primary===true,moduleHealthReview:async()=>{testEnv.reviewReads=(testEnv.reviewReads||0)+1;return {modules:[],features:[],mutations:false,rollback:"HOLD"};}},
  "app/lib/sms-vault.server.ts":{sendSmsViaVault:async(...args)=>{testEnv.sent.push(args);return {success:true}}},
}
function load(file){
  if(overrides[file])return overrides[file]
  const code=ts.transpileModule(fs.readFileSync(file,"utf8"),{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
  }).outputText
  const exports=overrides[file]={}
  new Function("require","exports",code)(id=>{
    assert.ok(id.startsWith("."),id)
    return load(path.join(path.dirname(file),id+".ts"))
  },exports)
  return exports
}
const {createEventBus,liveState}=load("src/core/eventBus.ts")
const {restrictExpired,dispatchReceipts}=load("src/core/dispatch.server.ts")
const {loader,action}=load("app/routes/api.system.module-health.ts")
const payment={customerId:1,invoiceId:3,paymentId:5}

test("subscriber isolation, once-only registration, unsubscribe and tenant guard",async()=>{
  const issues=[],ok=[]
  const bus=createEventBus("alpha",e=>{issues.push(e)})
  const key="BILLING_PAYMENT_SUCCESS"
  bus.on(key,"MIKROTIK_API",()=>{throw Error("sensitive payload")})
  const off=bus.on(key,"SMS_SWITCH",async p=>{ok.push(p.paymentId)})
  assert.throws(()=>bus.on(key,"SMS_SWITCH",()=>{}))
  await assert.rejects(bus.publish("beta",key,payment))
  assert.equal(issues.length,0)
  assert.deepEqual((await bus.publish("alpha",key,payment)).map(r=>r.ok),[false,true])
  off()
  await bus.publish("alpha",key,payment)
  assert.deepEqual(ok,[5])
  assert.equal(issues[0].tag,"[MIKROTIK_API]")
  assert.equal(new Date(issues[0].timestamp).toISOString(),issues[0].timestamp)
  assert.ok(!JSON.stringify(issues).includes("sensitive"))
})
test("committed observations are redacted, scoped, bounded and not financial or router dispatch",async()=>{
 const seen=[],issues=[]
 const bus=createEventBus("tenant-a",e=>{issues.push(e);return new Promise(()=>{})})
 assert.throws(()=>bus.on("BILL_PAID","BILLING",()=>{}),/restricted/)
 assert.throws(()=>bus.on("PPPOE_EXPIRED","MIKROTIK_API",()=>{}),/restricted/)
 assert.throws(()=>bus.on("CLIENT_CREATED","SMS_SWITCH",()=>{}),/restricted/)
 const off=bus.on("BILL_PAID","UI_PORTAL",p=>{seen.push(p);assert.ok(Object.isFrozen(p));throw Error("private data")})
 await assert.rejects(bus.publish("tenant-b","BILL_PAID",{phase:"invoice_paid"}),/scope/)
 await assert.rejects(bus.publish("tenant-a","BILL_PAID",{phase:"invoice_paid",paymentId:44,popId:2}),/observation/)
 await assert.rejects(bus.publish("tenant-a","PPPOE_EXPIRED",{phase:"acknowledged"}),/observation/)
 assert.deepEqual(seen,[])
 assert.deepEqual(await bus.publish("tenant-a","BILL_PAID",{phase:"invoice_paid"}),[{module:"UI_PORTAL",ok:false}])
 assert.deepEqual(seen,[{phase:"invoice_paid"}]);off()
 let aborted=false
 bus.on("CLIENT_CREATED","UI_PORTAL",(_phase,signal)=>new Promise((_,reject)=>{
   signal.addEventListener("abort",()=>{aborted=true;reject(Error("late failure"))},{once:true})
 }))
 const start=performance.now()
 assert.deepEqual(await bus.publish("tenant-a","CLIENT_CREATED",{phase:"record_committed"}),[{module:"UI_PORTAL",ok:false}])
 const elapsed=performance.now()-start
 assert.ok(elapsed>=2900&&elapsed<4000,"bounded observer deadline "+elapsed)
 assert.equal(aborted,true)
 assert.equal(issues.length,2)
 assert.ok(!JSON.stringify(issues).includes("private data")&&!JSON.stringify(issues).includes("tenant-a"))
})

test("unknown receipt outcome remains in review; no automatic or manual replay and no foreign tenant claim",async t=>{
 const sql=new DatabaseSync(":memory:")
 t.after(()=>sql.close())
 sql.exec(fs.readFileSync("migrations/2026-12-22-worker-reliability.sql","utf8"))
 const db={prepare(q){let args=[];const stmt=sql.prepare(q);return {bind(...a){args=a;return this},first:async()=>stmt.get(...args)??null,all:async()=>({results:stmt.all(...args)}),run:async()=>({meta:stmt.run(...args)})}}}
 const p={paymentId:7,customerId:8,invoiceId:9},tenant="tenant-a"
 sql.prepare("INSERT INTO failed_jobs(tenant_id,job_id,kind,payment_id,customer_id,invoice_id,status,due_ms,ticket) VALUES(?,?,'receipt_sms',?,?,?,'queued',0,?)")
  .run(tenant,"receipt_sms:7",7,8,9,crypto.randomUUID())
 const {runJob,dueReceipts,retryOnce}=load("src/core/retryQueue.ts")
 let calls=0
 await runJob(db,"tenant-b","receipt_sms",p,async()=>{calls++},1)
 await runJob(db,tenant,"receipt_sms",{...p,customerId:99},async()=>{calls++},1)
 assert.equal(calls,0)
 await assert.rejects(runJob(db,tenant,"receipt_sms",p,async()=>{calls++;throw Error("lost reply")},1),/verify_delivery/)
 const row=sql.prepare("SELECT status,ticket FROM failed_jobs").get()
 assert.equal(row.status,"review")
 assert.deepEqual(await dueReceipts(db,tenant,600000),[])
 assert.equal(await retryOnce(db,tenant,5,"receipt_sms:7",row.ticket),false)
 await runJob(db,tenant,"receipt_sms",p,async()=>{calls++},600000)
 assert.equal(calls,1)
 sql.prepare("UPDATE failed_jobs SET status='running',due_ms=0").run()
 assert.deepEqual(await dueReceipts(db,tenant,600001),[])
 assert.equal(sql.prepare("SELECT status FROM failed_jobs").get().status,"review")
})
test("RX, TX, ONU state, traffic and ping are local to the authorized view",async()=>{
  const a=liveState(), b=liveState()
  const samples=[{rx_power_dbm:-21,tx_power_dbm:2,status:"online"}]
  await a.optics(samples)
  await a.metrics(8,{pings:[3],traffic:{rx:7,tx:5}})
  assert.deepEqual(a.snapshot().optics,samples)
  assert.deepEqual(a.snapshot().router,{routerId:8,readings:{pings:[3],traffic:{rx:7,tx:5}}})
  assert.equal(b.snapshot().router,undefined)
  assert.equal(b.snapshot().optics,undefined)
  await a.metrics(8,null)
  assert.equal(a.snapshot().router.readings,null)
})
test("approved OFF enqueue runs once, failure stays visible, mixed installations fail closed",async()=>{
  const errors=[],env={PAYMENT_POLICY_MODE:"owner_standalone",DB:{prepare:()=>({bind:()=>({run:async()=>({meta:{changes:1}})})})},CACHE:{put:async k=>errors.push(k)}}
  const calls=[]
  await restrictExpired(env,async(...args)=>{calls.push(args)},12,9)
  assert.deepEqual(calls,[[env.DB,12,9]])
  await assert.rejects(restrictExpired(env,async()=>{throw Error()},12,9))
  assert.equal(errors.length,1)
  await assert.rejects(restrictExpired({...env,PAYMENT_POLICY_TENANT_ID:"foreign"},async()=>{calls.push(0)},12,9))
  assert.equal(calls.length,1)
 const {committedSummaryChange}=load("src/core/cacheLayer.ts")
 const broken={...env,DB:{prepare:()=>({bind:()=>({run:async()=>{throw Error("fixture cache unavailable")}})})}}
 await committedSummaryChange(broken,"CLIENT_CREATED")
 await restrictExpired(broken,async(...args)=>{calls.push(args)},12,9)
 assert.equal(calls.length,2,"cache projection cannot block durable authorized OFF enqueue")
})
test("health endpoint rejects anonymous, unprivileged, locked and unverified authority",async()=>{
 const env={PAYMENT_POLICY_MODE:"owner_standalone"};
 const get=()=>loader({context:{cloudflare:{env}},request:new Request("https://example.test/api/system/module-health?tenant_id=beta")});
 testEnv.reviewReads=0;testEnv.actor=null;testEnv.owner=false;testEnv.hubUnlocked=false;testEnv.primary=false;
 assert.equal((await get()).status,401);
 testEnv.actor={granted:false};assert.equal((await get()).status,403);
 testEnv.owner=true;assert.equal((await get()).status,403);
 testEnv.actor.granted=true;assert.equal((await get()).status,403);
 testEnv.primary=true;assert.equal((await get()).status,403);
 assert.equal(testEnv.reviewReads,0);
 testEnv.hubUnlocked=true;const response=await get(),data=await response.json();
 assert.match(response.headers.get("Cache-Control"),/no-store/);assert.equal(response.status,200);
 assert.equal(data.mutations,false);assert.equal(data.rollback,"HOLD");assert.equal(testEnv.reviewReads,1);
 assert.ok(!JSON.stringify(data).includes("ticket"));
});
test("real SQLite settlement projection, no replay, sandbox, consent and Live veto",async()=>{
 const sql=new DatabaseSync(":memory:")
 sql.exec(fs.readFileSync("migrations/2026-12-22-worker-reliability.sql","utf8"))
 sql.exec(`
 CREATE TABLE system_logs(level,category,message,entity_type,entity_id);
 CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,entity_id,action,module,entity_type,after_json,created_at DEFAULT CURRENT_TIMESTAMP,actor_staff_id INTEGER);
 CREATE TABLE invoices(id,customer_id,status,archived_at,amount);
 CREATE TABLE payments(id,customer_id,invoice_id,payment_status,amount,transaction_id,discount_amount,advance_amount DEFAULT 0,approved_by,approved_at,reference);
 CREATE TABLE payment_settlements(payment_id,customer_id,invoice_id,status,verified_at,amount,transaction_id,gateway,verification_source,approved_by,approved_at);
 CREATE TABLE finance_ledger_entries(reference_type,reference_id,entry_type,direction,created_by,amount,account_id,currency);
 CREATE TABLE payment_checkout_attempts(id,customer_id,invoice_id,provider_transaction_id,gateway,amount_minor,environment,status,verified_at);
 CREATE TABLE customer_connection_control(customer_id,version,desired_state,requested_by_staff_id,sync_state,last_synced_state,next_retry_at);
 CREATE TABLE mikrotik_agent_commands(customer_id,router_id,status,operation);
 CREATE TABLE settings(key,value);
 CREATE TABLE customers(id,name,client_code,phone,mobile_number,archived_at,billing_status);
 CREATE TABLE reseller_wallet_entries(wallet_id,delta_minor,kind,ref UNIQUE);
 INSERT INTO reseller_wallet_entries VALUES(41,1250,'payment_commission','fixture-existing-posting');
 CREATE TABLE customer_notification_consent(customer_id,sms_opt_in,opted_out_at);
 CREATE TABLE erp_ui_publication(singleton,revision_id);
 CREATE TABLE erp_ui_revisions(id,config_json);
 INSERT INTO customers VALUES(1,'Test','id','01300000000',NULL,NULL,'active');
 INSERT INTO customer_notification_consent VALUES(1,1,NULL);
 INSERT INTO settings VALUES('sms_module_enabled','1'),('sms_vault_live_enabled','1'),
 ('sms_vault:owner_standalone:alpha_sms:enabled','1'),
 ('sms_event_template:payment_confirmation','{"enabled":true,"bn":"","en":"Received {PaidAmount}","language":"en"}');
 `)
 const errors=[]
 const env={PAYMENT_POLICY_MODE:"owner_standalone",SMS_VAULT_ROOT_KEY:"0".repeat(64),
   CACHE:{put:async k=>errors.push(k)},DB:{async batch(items){
    sql.exec("BEGIN")
    try{const rows=items.map(i=>i.run());sql.exec("COMMIT");return rows}
    catch(e){sql.exec("ROLLBACK");throw e}
   },prepare(q){let args=[];const stmt=sql.prepare(q)
   return {bind(...a){args=a;return this},first:async()=>stmt.get(...args)??null,
     all:async()=>({results:stmt.all(...args)}),run:()=>({meta:stmt.run(...args)})}}}}
 function seed(id,environment="live"){
   sql.exec(`
    INSERT INTO invoices VALUES(${id},1,'paid',NULL,50);
    INSERT INTO payments(id,customer_id,invoice_id,payment_status,amount,transaction_id,discount_amount) VALUES(${id},1,${id},'completed',50,'tx${id}',0);
    INSERT INTO payment_settlements(payment_id,customer_id,invoice_id,status,verified_at,amount,transaction_id,gateway) VALUES(${id},1,${id},'auto_settled',CURRENT_TIMESTAMP,50,'tx${id}','test');
    INSERT INTO payment_checkout_attempts VALUES(${id},1,${id},'tx${id}','test',5000,'${environment}','settled',CURRENT_TIMESTAMP);
    INSERT INTO erp_audit_logs(id,entity_id,action,module,entity_type,after_json)
    VALUES(${id},'${id}','payment.settlement.auto_settled','payments','payment','{"order_id":${id}}');`)
 }
 seed(1)
 await dispatchReceipts(env)
 seed(2,"sandbox")
 await dispatchReceipts(env)
 seed(3)
 await dispatchReceipts({...env,SMS_VAULT_LIVE_ENABLED:"0"})
 seed(4)
 sql.exec("UPDATE customer_notification_consent SET sms_opt_in=0")
 await dispatchReceipts(env)
 assert.equal(testEnv.sent.length,0)
 sql.exec("UPDATE customer_notification_consent SET sms_opt_in=1")
 seed(5)
 await Promise.all([dispatchReceipts(env),dispatchReceipts(env)])
 await dispatchReceipts(env)
 sql.exec(`INSERT INTO erp_audit_logs(id,entity_id,action,module,entity_type,after_json) VALUES(6,'5','payment.settlement.auto_settled','payments','payment','{"order_id":5}')`)
 await dispatchReceipts(env)
 assert.equal(testEnv.sent.length,1)
 assert.deepEqual({...sql.prepare("SELECT count(*) n,sum(delta_minor) total FROM reseller_wallet_entries").get()},{n:1,total:1250})
 assert.equal(testEnv.sent[0][3],"Received 50")
 assert.deepEqual(errors,[])
 seed(7)
 const originalPrepare=env.DB.prepare
 const blockedSummary={...env.DB,prepare(q){
  if(q.includes("VALUES(?,'summary','dashboard',?)"))return {bind:()=>({run:async()=>{throw Error("fixture projection unavailable")}})}
  return originalPrepare(q)
 }}
 await dispatchReceipts({...env,DB:blockedSummary})
 assert.equal(testEnv.sent.length,2,"verified receipt delivery unaffected by failed projection")
 assert.equal(errors.length,1)
 assert.equal(sql.prepare("SELECT count(*) n FROM reseller_wallet_entries").get().n,1)
 await assert.rejects(dispatchReceipts({...env,PAYMENT_POLICY_TENANT_ID:"foreign"}))
 assert.equal(testEnv.sent.length,2)
 assert.equal(sql.prepare("SELECT count(*) n FROM mikrotik_agent_commands").get().n,0)
 const {followEnable,retryEnable}=load("src/modules/MikroTik_API/renewal.server.ts")
 const receipt={paymentId:5,invoiceId:5,customerId:1}
 assert.equal(await followEnable(env.DB,receipt),"ineligible-or-superseded")
 sql.exec(`INSERT INTO erp_audit_logs(id,entity_id,action,module,entity_type,after_json)
   VALUES(20,'tx5','payment.renewal.queued','payments','payment','{"router_id":3,"customer_id":1,"invoice_id":5,"version":7}');
   INSERT INTO customer_connection_control VALUES(1,7,'on',NULL,'pending','off',NULL);
   INSERT INTO erp_audit_logs(id,entity_id,action,module,entity_type,after_json) VALUES(21,'tx5','payment.renewal.queued','payments','payment','{malformed');`)
 await assert.rejects(followEnable(env.DB,receipt),/Unconfirmed/)
 sql.exec("INSERT INTO mikrotik_agent_commands VALUES(1,3,'pending','sync')")
 assert.equal(await followEnable(env.DB,receipt),"queued")
 sql.exec("UPDATE customer_connection_control SET sync_state='synced',last_synced_state='on'")
 assert.equal(await followEnable(env.DB,receipt),"acknowledged")
 sql.exec("UPDATE customer_connection_control SET version=8,desired_state='off',requested_by_staff_id=9")
 assert.equal(await followEnable(env.DB,receipt),"ineligible-or-superseded")
 await retryEnable(env.DB,receipt,true)
 assert.equal(sql.prepare("SELECT count(*) n FROM mikrotik_agent_commands").get().n,1)
 sql.exec("DELETE FROM mikrotik_agent_commands; UPDATE customer_connection_control SET version=7,desired_state='on',requested_by_staff_id=NULL,sync_state='failed'")
 await assert.rejects(retryEnable(env.DB,receipt,true),/Unconfirmed/)
 assert.ok(sql.prepare("SELECT next_retry_at FROM customer_connection_control").get().next_retry_at)
 sql.close()
})
test("module boundaries detect unreviewed edges",()=>{
 assert.equal(domain("src/modules/OLT_SNMP/api.ts"),"OLT_SNMP")
 assert.equal(domain("app/routes/api.sms-send.tsx"),"SMS_Gateway")
 assert.throws(()=>checkBoundaries({syntax:[],edges:["Billing -> Auth"]},[]),/Cross-module/)
})

test("health retry rejects CSRF, scoped, locked, stale or unauthorized requests",async t=>{
 const sql=new DatabaseSync(":memory:")
 t.after(()=>sql.close())
 sql.exec(fs.readFileSync("migrations/2026-12-22-worker-reliability.sql","utf8"))
 const id="receipt_sms:7",ticket=crypto.randomUUID()
 sql.prepare("INSERT INTO failed_jobs(tenant_id,job_id,kind,invoice_id,status,due_ms,ticket) VALUES(?,?,'receipt_sms',8,'failed',0,?)")
   .run("owner_standalone",id,ticket)
 const env={PAYMENT_POLICY_MODE:"owner_standalone",DB:{prepare:q=>({bind:(...a)=>({run:()=>({meta:sql.prepare(q).run(...a)})})})}}
 const post=async(origin="https://example.test",pin="87654321",extra={})=>(await action({context:{cloudflare:{env}},request:
   new Request("https://example.test/api/system/module-health",{method:"POST",headers:{"Content-Type":"application/json",Origin:origin},
     body:JSON.stringify({id,ticket,pin,...extra})})})).status
 testEnv.actor=null;testEnv.hubUnlocked=false;testEnv.primary=true
 assert.equal(await post(),401)
 testEnv.actor={staffId:5,granted:true,permissions:[]}
 testEnv.owner=false
 assert.equal(await post(),403)
 testEnv.owner=true
 assert.equal(await post(),403)
 testEnv.hubUnlocked=true
 assert.equal(await post(),403)
 testEnv.actor.permissions=["customers.view","billing.create_invoice"]
 assert.equal(await post("https://other.test"),403)
 testEnv.locked=true
 assert.equal(await post(),423)
 assert.equal(sql.prepare("SELECT status FROM failed_jobs").get().status,"failed")
 testEnv.locked=false
 assert.equal(await post("https://example.test","31415926"),403)
 assert.equal(await post("https://example.test","87654321",{tenant_id:"other"}),400)
 assert.equal(await post(),202)
 assert.equal(await post(),409)
 assert.equal(sql.prepare("SELECT requested_by FROM failed_jobs WHERE status='queued'").get().requested_by,5)
})
