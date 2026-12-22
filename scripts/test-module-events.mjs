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
})
test("health endpoint rejects anonymous, unprivileged and scoped staff and redacts faults",async()=>{
  const statements=[]
  const env={PAYMENT_POLICY_MODE:"owner_standalone",CACHE:{get:async()=>null},
    DB:{prepare:q=>({first:async()=>{statements.push(q);if(q.includes("olt_connector"))throw Error("private detail")}})}}
  const get=()=>loader({context:{cloudflare:{env}},request:new Request("https://example.test/api/system/module-health?tenant_id=beta")})
  assert.equal((await get()).status,401)
  testEnv.actor={granted:false}
  assert.equal((await get()).status,403)
  testEnv.actor.granted=true
  assert.equal((await get()).status,403)
  assert.equal(statements.length,0)
  testEnv.owner=true
  const response=await get(),data=await response.json()
  assert.match(response.headers.get("Cache-Control"),/no-store/)
  assert.equal(response.status,200)
  assert.equal(data.modules.length,8)
  assert.equal(data.modules.find(m=>m.tag==="[OLT_SNMP]").status,"unavailable")
  assert.equal(data.modules.filter(m=>m.status==="readable").length,7)
  assert.ok(statements.every(q=>q.startsWith("SELECT ")))
  assert.ok(!JSON.stringify(data).includes("private"))
})
test("real SQLite settlement projection, no replay, sandbox, consent and Live veto",async()=>{
 const sql=new DatabaseSync(":memory:")
 sql.exec(fs.readFileSync("migrations/2026-12-22-worker-reliability.sql","utf8"))
 sql.exec(fs.readFileSync("migrations/2026-12-22-sms-receipt-logs.sql","utf8"))
 sql.exec(`
 CREATE TABLE system_logs(level,category,message,entity_type,entity_id);
 CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,entity_id TEXT,action,module,entity_type,after_json,actor_staff_id,created_at DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,status,archived_at,amount);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,customer_id INTEGER,invoice_id INTEGER,payment_status,amount,transaction_id,discount_amount,approved_by INTEGER,approved_at,advance_amount,reference);
 CREATE TABLE payment_settlements(payment_id,customer_id,invoice_id,status,verified_at,amount,transaction_id,gateway,approved_by,approved_at,verification_source);
 CREATE TABLE finance_ledger_entries(reference_type,reference_id,entry_type,direction,currency,created_by,amount,account_id);
 CREATE TABLE payment_checkout_attempts(id,customer_id,invoice_id,provider_transaction_id,gateway,amount_minor,environment,status,verified_at);
 CREATE TABLE customer_connection_control(customer_id,version,desired_state,requested_by_staff_id,sync_state,last_synced_state);
 CREATE TABLE mikrotik_agent_commands(customer_id,router_id,status,operation);
 CREATE TABLE settings(key,value);
 CREATE TABLE customers(id,name,client_code,phone,mobile_number,archived_at,billing_status);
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
 assert.equal(testEnv.sent.length,1)
 assert.equal(testEnv.sent[0][3],"Received 50")
 assert.deepEqual(errors,[])
 const logged=sql.prepare("SELECT status,recipient,payment_id FROM sms_logs").all().map(x=>({...x}))
 assert.deepEqual(logged,[{status:"accepted",recipient:"***0000",payment_id:5}])
 // Exercise the same existing committed staff approval and manual settlement
 // proofs, including overdue polling, spoofed audit/ledger and partial events.
 function staff(id,{manual=false,status="completed",invoice="paid",ledger=true,sandbox=false,actor=11}={}){
  const action=manual?"payment.settlement.manual_settled":"payment.completed"
  const json=manual?{status:"manual_settled"}:{decision:"completed",approver:11,approval_operation:"00000000-0000-4000-8000-000000000000",finance_account_id:2}
  sql.prepare("INSERT INTO invoices VALUES(?,1,?,NULL,50)").run(id,invoice)
  sql.prepare("INSERT INTO payments VALUES(?,1,?, ?,50,?,0,11,CURRENT_TIMESTAMP,0,?)").run(id,id,status,"staff"+id,"ref"+id)
  if(ledger)sql.prepare("INSERT INTO finance_ledger_entries VALUES('payment',?,'customer_payment','in','BDT',11,50,2)").run(String(id))
  if(manual)sql.prepare("INSERT INTO payment_settlements VALUES(?,1,?,'manual_settled',NULL,50,?,'test',11,CURRENT_TIMESTAMP,?)").run(id,id,"ref"+id,sandbox?"provider-server-verify:test-sandbox":null)
  sql.prepare("INSERT INTO erp_audit_logs(id,entity_id,action,module,entity_type,after_json,actor_staff_id,created_at) VALUES(?,?,?,'payments','payment',?,?,datetime('now','-2 hours'))").run(id,String(id),action,JSON.stringify(json),actor)
 }
 staff(6)
 staff(7,{manual:true})
 staff(8,{status:"pending"})
 staff(9,{ledger:false})
 staff(10,{manual:true,sandbox:true})
 staff(11,{actor:99})
 staff(12,{invoice:"partial"})
 sql.prepare("INSERT INTO erp_audit_logs(id,entity_id,action,module,entity_type,after_json,actor_staff_id) VALUES(13,'6','payment.completed','payments','payment','malformed',11)").run()
 const prior=sql.prepare("SELECT revision FROM erp_reliability_state WHERE event_key='dashboard'").get().revision
 await Promise.all([dispatchReceipts(env),dispatchReceipts(env)])
 await dispatchReceipts(env)
 assert.equal(testEnv.sent.length,3)
 assert.deepEqual(sql.prepare("SELECT payment_id FROM sms_logs ORDER BY id").all().map(row=>row.payment_id),[5,6,7])
 assert.notEqual(sql.prepare("SELECT revision FROM erp_reliability_state WHERE event_key='dashboard'").get().revision,prior)
 assert.equal(sql.prepare("SELECT count(*) n FROM system_logs WHERE entity_type='payment:12'").get().n,1)
 assert.equal(sql.prepare("SELECT count(*) n FROM failed_jobs WHERE payment_id IN (8,9,10,11,12)").get().n,0)
 assert.equal(sql.prepare("SELECT count(*) n FROM mikrotik_agent_commands").get().n,0)
 assert.equal(sql.prepare("SELECT count(*) n FROM mikrotik_agent_commands").get().n,0)
 const {followEnable}=load("src/modules/MikroTik_API/renewal.server.ts")
 const receipt={paymentId:5,invoiceId:5,customerId:1}
 assert.equal(await followEnable(env.DB,receipt),"ineligible-or-superseded")
 sql.exec(`INSERT INTO erp_audit_logs(id,entity_id,action,module,entity_type,after_json)
   VALUES(20,'tx5','payment.renewal.queued','payments','payment','{"router_id":3,"customer_id":1,"invoice_id":5,"version":7}');
   INSERT INTO customer_connection_control VALUES(1,7,'on',NULL,'pending','off');`)
 await assert.rejects(followEnable(env.DB,receipt),/Unconfirmed/)
 sql.exec("INSERT INTO mikrotik_agent_commands VALUES(1,3,'pending','sync')")
 assert.equal(await followEnable(env.DB,receipt),"queued")
 sql.exec("UPDATE customer_connection_control SET sync_state='synced',last_synced_state='on'")
 assert.equal(await followEnable(env.DB,receipt),"acknowledged")
 sql.exec("UPDATE customer_connection_control SET version=8,desired_state='off',requested_by_staff_id=9")
 assert.equal(await followEnable(env.DB,receipt),"ineligible-or-superseded")
 assert.equal(sql.prepare("SELECT count(*) n FROM mikrotik_agent_commands").get().n,1)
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
 const post=async(origin="https://example.test")=>(await action({context:{cloudflare:{env}},request:
   new Request("https://example.test/api/system/module-health",{method:"POST",headers:{"Content-Type":"application/json",Origin:origin},
     body:JSON.stringify({id,ticket,tenant_id:"other"})})})).status
 testEnv.actor=null
 assert.equal(await post(),401)
 testEnv.actor={staffId:5,granted:true,permissions:[]}
 testEnv.owner=false
 assert.equal(await post(),403)
 testEnv.owner=true
 assert.equal(await post(),403)
 testEnv.actor.permissions=["customers.view","billing.create_invoice"]
 assert.equal(await post("https://other.test"),403)
 testEnv.locked=true
 assert.equal(await post(),423)
 assert.equal(sql.prepare("SELECT status FROM failed_jobs").get().status,"failed")
 testEnv.locked=false
 assert.equal(await post(),202)
 assert.equal(await post(),409)
 assert.equal(sql.prepare("SELECT requested_by FROM failed_jobs WHERE status='queued'").get().requested_by,5)
})
