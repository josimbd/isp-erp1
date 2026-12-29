// Run in the patched project root with Node 22.18+ (no npm packages or Worker bindings).
import {test, after} from "node:test"
import assert from "node:assert/strict"
import {DatabaseSync} from "node:sqlite"
import {registerHooks,stripTypeScriptTypes} from "node:module"
import {readFileSync,existsSync} from "node:fs"
import {resolve} from "node:path"
import {pathToFileURL} from "node:url"

const read=file=>readFileSync(file,"utf8")
const uri=file=>pathToFileURL(resolve(file)).href
const transform=src=>stripTypeScriptTypes(src,{mode:"transform"})
let network=0, calls=[], outcome={success:true}
globalThis.fetch=async()=>{network++;throw Error("Network forbidden")}
globalThis.__fakeVault=async(...args)=>{calls.push(args);return typeof outcome==="function"?outcome(...args):outcome}
const hooks=registerHooks({
  resolve(name,ctx,next){
    if(name.endsWith("/sms-vault.server")) return {url:"fixture:vault",shortCircuit:true}
    if(name.endsWith("/support-assistant.server"))return {url:"fixture:support",shortCircuit:true}
    if(name.startsWith(".")&&ctx.parentURL){
      const path=new URL(name+".ts",ctx.parentURL)
      if(existsSync(path))return {url:path.href,shortCircuit:true}
    }
    return next(name,ctx)
  },
  load(url,ctx,next){
    if(url==="fixture:vault")return {format:"module",shortCircuit:true,source:"export const sendSmsViaVault=globalThis.__fakeVault"}
    if(url==="fixture:support")return {format:"module",shortCircuit:true,source:
      'export {installationTenant as supportTenant} from "'+uri("app/lib/installation-identity.server.ts")+'";export const assistantConfig=async(db,t)=>db.prepare("SELECT * FROM support_assistant_settings WHERE tenant_id=?").bind(t).first()'}
    if(url.endsWith(".ts"))return {format:"module",shortCircuit:true,source:transform(read(new URL(url)))}
    return next(url,ctx)
  }
})
const mod=p=>import(uri(p))
const {pollNotices,queuedBody}=await mod("src/core/noticeDispatch.server.ts")
const {deliverSupportNotifications}=await mod("app/lib/support-delivery.server.ts")
const {dispatchReceipts}=await mod("src/core/dispatch.server.ts")
const {createEventBus}=await mod("src/core/eventBus.ts")
const {installationTenant}=await mod("app/lib/installation-identity.server.ts")
const {smsVaultLiveLocked,isSmsModuleEnabled}=await mod("app/lib/sms.ts")
const {invoiceOutcome,smsFailure}=await mod("src/core/retryQueue.ts")
const worker=read("workers/app.ts")
const slice=worker.slice(worker.indexOf("type InvoiceNoticeRow"),worker.indexOf("export default {",worker.indexOf("type InvoiceNoticeRow")))
const queue=new Function("installationTenant","smsVaultLiveLocked","isSmsModuleEnabled","invoiceOutcome","smsFailure","sendSms","notice","sendMonthlyBillingEmail",
  transform(slice.replace('import("../src/core/noticeDispatch.server")','Promise.resolve(notice)'))+'; return dispatchInvoiceNotificationQueue')(
  installationTenant,smsVaultLiveLocked,isSmsModuleEnabled,invoiceOutcome,smsFailure,
  async(...args)=>{calls.push(args);return outcome},{queuedBody},async()=>({success:true}))
after(()=>{assert.equal(network,0);hooks.deregister();delete globalThis.__fakeVault})
const tenant="owner_standalone", phone="01"+"3".repeat(9)
const sms="sms_event_template:"
function setup(t) {
  calls=[];outcome={success:true}
  const s=new DatabaseSync(":memory:",{allowExtension:false})
  t.after(()=>s.close())
  s.exec("CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY);CREATE TABLE nms_olt_onus(id INTEGER PRIMARY KEY,status,last_seen_at)")
  for(const file of ["schema.sql","migrations/0025_whatsapp_support_offline_notifications.sql",
    "migrations/2026-11-13_customer_connection_queue.sql","migrations/2026-11-30_smart_noc_support_assistant.sql",
    "migrations/2026-12-22-worker-reliability.sql","migrations/2026-12-22-sms-logs.sql"])s.exec(read(file))
  s.exec(`
    ALTER TABLE customers ADD COLUMN mobile_number TEXT;
    ALTER TABLE customers ADD COLUMN client_code TEXT;
    ALTER TABLE customers ADD COLUMN billing_status TEXT DEFAULT 'active';
    ALTER TABLE customers ADD COLUMN archived_at TEXT;
    ALTER TABLE customers ADD COLUMN client_type TEXT;
    ALTER TABLE customers ADD COLUMN protocol_type TEXT DEFAULT 'pppoe';
    ALTER TABLE customers ADD COLUMN username TEXT DEFAULT 'fixture';
    ALTER TABLE customers ADD COLUMN is_vip INTEGER DEFAULT 0;
    ALTER TABLE customers ADD COLUMN expire_date TEXT;
    ALTER TABLE invoices ADD COLUMN archived_at TEXT;
    ALTER TABLE payments ADD COLUMN discount_amount REAL;
    ALTER TABLE payments ADD COLUMN payment_status TEXT;
    ALTER TABLE payments ADD COLUMN advance_amount REAL DEFAULT 0;
    ALTER TABLE payments ADD COLUMN approved_by INTEGER;
    ALTER TABLE payments ADD COLUMN approved_at TEXT;
    ALTER TABLE payments ADD COLUMN reference TEXT;
    CREATE TABLE IF NOT EXISTS invoice_notifications(invoice_id,channel,recipient,status,detail);
    CREATE TABLE erp_ui_publication(singleton,revision_id);
    CREATE TABLE erp_ui_revisions(id,config_json);
    INSERT INTO erp_ui_publication VALUES(1,1);
    INSERT INTO erp_ui_revisions VALUES(1,'{"branding":{"companyName":"Lab","helpline":"Fixture"}}');
    INSERT INTO packages(id,name,speed_mbps,price) VALUES(1,'Lite',1,50);
    UPDATE monthly_billing_settings SET enabled=1,notify_sms=1,billing_hour=0,billing_minute=0;
    INSERT INTO support_assistant_settings(tenant_id,notify_sms,notify_whatsapp) VALUES('owner_standalone',1,1);
  `)
  const db={prepare(q){
    const stmt=s.prepare(q);let args=[]
    return {bind(...a){args=a;return this},async all(){return {results:stmt.all(...args)}},
      async first(){return stmt.get(...args)??null},run(){const result=stmt.run(...args);return {meta:{...result,last_row_id:Number(result.lastInsertRowid)}}}}
  },async batch(items){
    s.exec("BEGIN")
    try{const result=items.map(i=>i.run());s.exec("COMMIT");return result}
    catch(e){s.exec("ROLLBACK");throw e}
  }}
  const env={DB:db,CACHE:{put:async()=>{}},PAYMENT_POLICY_MODE:tenant,SMS_VAULT_ROOT_KEY:crypto.randomUUID(),
    SMS_VAULT_LIVE_ENABLED:"1",SMS_APPROVED_ENDPOINTS_JSON:JSON.stringify({android_sim_gateway:"fixture",whatsapp_qr_api:"fixture"})}
  const setting=(key,value)=>s.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key,value)
  const tpl=(id,en,enabled=true,language="en")=>setting(sms+id,JSON.stringify({enabled,language,en,bn:"প্রিয় {CustomerName} {{ClientID}} {Package}"}))
  for(const key of ["sms_module_enabled","sms_vault_live_enabled","sms_vault:"+tenant+":android_sim_gateway:enabled"])setting(key,"1")
  setting("auto_off_enabled","true")
  function customer(id=1){
    s.prepare(`INSERT INTO customers(id,name,phone,client_code,package_id,expire_date) VALUES(?,'Test',?,'X',1,date('now','-2 days'))`).run(id,phone)
    s.prepare("INSERT INTO customer_notification_consent(customer_id,sms_opt_in) VALUES(?,1)").run(id)
  }
  function bill(){
    customer()
    s.exec(`INSERT INTO invoices(id,invoice_number,customer_id,amount,due_date,status,billing_run_id)
      VALUES(1,'test',1,50,date('now','+6 hours'),'partial','run');
      INSERT INTO payments(id,customer_id,invoice_id,amount,discount_amount,payment_status) VALUES(1,1,1,10,5,'completed')`)
  }
  function monthly(configure=true){
    bill();if(configure)tpl("monthly_bill","{CustomerName} {{TotalAmount}} {CompanyName}")
    s.exec("INSERT INTO invoice_notification_queue(invoice_id,channel) VALUES(1,'sms')")
  }
  function ticket(stage="created",who="customer",channel="sms",scope=tenant){
    s.exec("INSERT OR IGNORE INTO tickets(id,ticket_number,customer_id,subject) VALUES(1,'T05',1,'synthetic')")
    s.prepare(`INSERT INTO notification_outbox(event_type,entity_type,entity_id,recipient_type,recipient_ref,
     recipient_phone,channel,message_text,idempotency_key,support_tenant,support_stage)
     VALUES('ticket_created','ticket',1,?,'1',?,?,'original',?,?,?)`).run(who,phone,channel,crypto.randomUUID(),scope,stage)
  }
  return {s,env,tpl,setting,customer,bill,monthly,ticket}
}
test("worker wiring and bus isolation",async()=>{
  const begin=worker.indexOf("await runScheduledMonthlyBilling(")
  assert.ok(begin>0)
  const part=worker.slice(begin,worker.indexOf("} catch (error)",begin))
  const tick=new Function("env","ctx","event","runScheduledMonthlyBilling","smsVaultLiveLocked","fixture",
    "return "+transform("(async()=>{"+part.replace('import("../src/core/noticeDispatch.server")','fixture()')+"})()"))
  const pending=[],seen=[]
  const ready={PAYMENT_POLICY_MODE:tenant,SMS_VAULT_ROOT_KEY:crypto.randomUUID()}
  for(const env of [{},{PAYMENT_POLICY_MODE:tenant},{...ready,PAYMENT_POLICY_MODE:"central_managed"},
      {...ready,SMS_VAULT_LIVE_ENABLED:"0"},ready]){
    await tick(env,{waitUntil:p=>pending.push(p)},{scheduledTime:Date.now()},async()=>{},smsVaultLiveLocked,
      async()=>({pollNotices:async current=>seen.push(current)}))
  }
  await Promise.all(pending)
  assert.equal(pending.length,1)
  assert.deepEqual(seen,[ready])
  const bus=createEventBus(tenant,()=>{});let count=0
  bus.on("CLIENT_EXPIRED","SMS_SWITCH",()=>{throw Error("isolated")})
  bus.on("CLIENT_EXPIRED","MIKROTIK_API",()=>{count++})
  await assert.rejects(bus.publish("wrong","CLIENT_EXPIRED",{customerId:1}))
  assert.deepEqual((await bus.publish(tenant,"CLIENT_EXPIRED",{customerId:1})).map(r=>r.ok),[false,true])
  assert.equal(count,1)
})
test("Welcome starts at high water, uses BN, one claim across overlapping ticks",async t=>{
  const {env,customer,tpl}=setup(t)
  tpl("new_connection","",true,"bn");customer();await pollNotices(env);customer(2)
  await Promise.all([pollNotices(env),pollNotices(env)]);await pollNotices(env)
  assert.equal(calls.length,1);assert.equal(calls[0][3],"প্রিয় Test X Lite")
  assert.match(calls[0][4],/CLIENT_CONNECTED:2$/)
})
test("Due uses completed money plus discount and prevents concurrent repeat",async t=>{
  const {env,bill,tpl}=setup(t);bill();tpl("due_reminder","Due {Due}")
  await Promise.all([pollNotices(env),pollNotices(env)]);await pollNotices(env)
  assert.deepEqual(calls.map(a=>a[3]),["Due 35"])
})
for(const [label,sql] of Object.entries({
  paid:"UPDATE payments SET amount=45",archived:"UPDATE invoices SET archived_at=CURRENT_TIMESTAMP",
  historic:"UPDATE invoices SET due_date=date('now','-1 day')",vip:"UPDATE customers SET is_vip=1",
  free:"UPDATE customers SET client_type='free'",left:"UPDATE customers SET billing_status='left'",
  grace:"INSERT INTO settings(key,value) VALUES('billing.customer_grace_until.1',date('now','+1 day'))",
  noConsent:"UPDATE customer_notification_consent SET sms_opt_in=0",revoked:"UPDATE customer_notification_consent SET opted_out_at=CURRENT_TIMESTAMP",
  master:"UPDATE settings SET value='0' WHERE key='sms_module_enabled'",live:"UPDATE settings SET value='0' WHERE key='sms_vault_live_enabled'",
  templateOff:"UPDATE settings SET value=json_set(value,'$.enabled',json('false')) WHERE key='sms_event_template:due_reminder'",
  scheduler:"UPDATE monthly_billing_settings SET notify_sms=0",
  queued:"INSERT INTO invoice_notification_queue(invoice_id,channel) VALUES(1,'sms')",
  ambiguous:"INSERT INTO settings(key,value) VALUES('sms_vault:owner_standalone:alpha_sms:enabled','1')"
}))test("Due veto "+label,async t=>{
  const {env,bill,tpl,s}=setup(t);bill();tpl("due_reminder","Due {Due}");s.exec(sql)
  await pollNotices(env);assert.equal(calls.length,0)
})
test("kill switch, invalid installation and managed DB mismatch fail closed",async t=>{
  const {env,bill,tpl,s}=setup(t);bill();tpl("due_reminder","due")
  await pollNotices({...env,SMS_VAULT_LIVE_ENABLED:"0"})
  await assert.rejects(pollNotices({...env,PAYMENT_POLICY_TENANT_ID:"other"}))
  s.exec("CREATE TABLE tenant_installation_state(tenant_id);INSERT INTO tenant_installation_state VALUES('other')")
  await assert.rejects(pollNotices({...env,PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"managed",PAYMENT_POLICY_DB:{}}))
  assert.equal(calls.length,0)
})
test("unknown response stays claimed, unknown payment variable never interpolated",async t=>{
  const {env,bill,tpl}=setup(t);bill();tpl("due_reminder","{BkashNumber}")
  await pollNotices(env);assert.equal(calls.length,0)
  tpl("due_reminder","Due {Due}");outcome={success:false,error:"Gateway acceptance unconfirmed"}
  await pollNotices(env);await pollNotices(env);assert.equal(calls.length,1)
})
test("Expiry waits for matched automatic OFF ACK, never re-enqueues a router",async t=>{
  const {s,env,bill,tpl}=setup(t);bill();tpl("auto_expire","OFF {Due} {CompanyMobile}")
  s.exec(`UPDATE invoices SET due_date=date('now','-1 day');
    INSERT INTO customer_connection_control(customer_id,desired_state,requested_pppoe_username)
      VALUES(1,'off','fixture')`)
  await pollNotices(env);await pollNotices(env);assert.equal(calls.length,0)
  s.exec("UPDATE customer_connection_control SET sync_state='synced',last_synced_state='off',last_attempt_router_id=1")
  await pollNotices(env);await pollNotices(env)
  assert.deepEqual(calls.map(a=>a[3]),["OFF 35 Fixture"])
  assert.equal(s.prepare("SELECT count(*) n FROM customer_connection_control_audit").get().n,2)
})
test("Monthly uses original sender/key and concurrent claim; no second send",async t=>{
  const {env,monthly,s}=setup(t);monthly()
  await Promise.all([queue(env),queue(env)]);await queue(env)
  assert.equal(calls.length,1);assert.equal(calls[0][2],"Test 50 Lab")
  assert.equal(calls[0][3],"invoice:1");assert.equal(calls[0][4].vaultPresent,true)
  assert.equal(s.prepare("SELECT status FROM invoice_notification_queue").get().status,"sent")
})
test("monthly retry retains 1/6/24h and terminal marker",async t=>{
  const {env,monthly,s}=setup(t);monthly()
  outcome={success:false,error:"Gateway HTTP 429"}
  for(const hours of [1,6,24,null]){
    await queue(env)
    const row=s.prepare("SELECT attempts,next_attempt_at FROM invoice_notification_queue").get()
    if(hours)assert.ok(Math.abs(Date.parse(row.next_attempt_at+"Z")-Date.now()-hours*3600000)<5000)
    else assert.equal(row.next_attempt_at,null)
    s.exec("UPDATE invoice_notification_queue SET next_attempt_at=NULL")
  }
  await queue(env);assert.equal(calls.length,4)
  assert.equal(s.prepare("SELECT status FROM failed_jobs WHERE kind='invoice_sms'").get().status,"failed")
})
test("abandoned invoice claim goes to review without a transport call",async t=>{
  const {s,env,monthly}=setup(t);monthly()
  s.exec("UPDATE invoice_notification_queue SET status='sending',attempts=1,updated_at=datetime('now','-1 hour')")
  await queue(env);assert.equal(calls.length,0)
  assert.equal(s.prepare("SELECT status FROM failed_jobs").get().status,"review")
})
test("monthly OFF, invalid body, Live OFF, consent revoked never fall back or spend an attempt",async t=>{
  const {s,env,monthly,tpl,setting}=setup(t);monthly()
  async function tick(){
    s.exec("UPDATE invoice_notification_queue SET next_attempt_at=NULL")
    await queue(env)
    assert.ok(s.prepare("SELECT next_attempt_at>datetime('now') AS delayed FROM invoice_notification_queue").get().delayed)
  }
  tpl("monthly_bill","Off",false);await tick()
  tpl("monthly_bill","{Password}");await tick()
  tpl("monthly_bill","OK");setting("sms_vault_live_enabled","0");await tick()
  setting("sms_vault_live_enabled","1");s.exec("UPDATE customer_notification_consent SET opted_out_at=CURRENT_TIMESTAMP");await tick()
  assert.equal(calls.length,0);assert.equal(s.prepare("SELECT attempts FROM invoice_notification_queue").get().attempts,0)
})
test("no saved monthly setting leaves existing transactional copy and policy intact",async t=>{
  const {env,monthly}=setup(t);monthly(false)
  await queue(env);assert.equal(calls.length,1);assert.match(calls[0][2],/^Monthly invoice /)
  assert.deepEqual(calls[0][4],{deploymentLiveSetting:"1"})
})
test("ticket stages reuse customer outbox, unchanged staff and WhatsApp, foreign tenant ignored",async t=>{
  const {env,customer,tpl,ticket,s}=setup(t);customer();tpl("ticket_update","{TicketNo} {TicketStatus}")
  for(const stage of ["created","claimed","closed"])ticket(stage)
  ticket("created","staff");s.exec("UPDATE customer_notification_consent SET whatsapp_opt_in=1");ticket("created","customer","whatsapp");ticket("created","customer","sms","other")
  await deliverSupportNotifications(env);await deliverSupportNotifications(env)
  assert.deepEqual(calls.map(c=>c[3]),["T05 created","T05 claimed","T05 closed","original","original"])
  assert.deepEqual(calls.map(c=>c[4]),["support:1","support:2","support:3","support:4","support:5"])
  assert.equal(s.prepare("SELECT status FROM notification_outbox WHERE support_tenant='other'").get().status,"pending")
})
test("unconfigured templates cannot bypass consent; WhatsApp group and revoked customer never dispatch",async t=>{
  const {s,env,customer,ticket}=setup(t);customer();
  ticket("created","customer","whatsapp");ticket("created","group","whatsapp");ticket("created","customer","sms");
  s.exec("UPDATE customer_notification_consent SET sms_opt_in=0");
  await deliverSupportNotifications(env);assert.equal(calls.length,0);
  assert.equal(s.prepare("SELECT count(*) n FROM notification_outbox WHERE status='skipped'").get().n,3);
  assert.match(s.prepare("SELECT error_message FROM notification_outbox WHERE recipient_type='group'").get().error_message,/Verified group adapter required/);
  s.exec("UPDATE customer_notification_consent SET whatsapp_opt_in=1, opted_out_at=NULL");
  ticket("created","customer","whatsapp");await deliverSupportNotifications(env);assert.equal(calls.length,1);
  ticket("created","customer","whatsapp");s.exec("UPDATE customer_notification_consent SET opted_out_at=CURRENT_TIMESTAMP");await deliverSupportNotifications(env);
  assert.equal(calls.length,1);
  s.exec("UPDATE customer_notification_consent SET opted_out_at=NULL");
  ticket("created","customer","whatsapp");s.exec("UPDATE notification_outbox SET recipient_phone='changed' WHERE status='pending'");await deliverSupportNotifications(env);
  assert.equal(calls.length,1);
})
test("creation-only ticket copy is never used for a close",async t=>{
  const {env,customer,tpl,ticket}=setup(t);customer();tpl("ticket_update","Received {TicketNo}");ticket("closed")
  await deliverSupportNotifications(env);assert.deepEqual(calls.map(c=>c[3]),["original"])
})
test("ticket recipient changes and opt-outs are suppressed",async t=>{
  const {s,env,customer,tpl,ticket}=setup(t);customer();tpl("ticket_update","{TicketNo}");ticket()
  s.exec("UPDATE notification_outbox SET recipient_phone='stale'");await deliverSupportNotifications(env)
  ticket();s.exec("UPDATE customer_notification_consent SET sms_opt_in=0");await deliverSupportNotifications(env)
  assert.equal(calls.length,0)
})
test("verified receipt path still skips initial history, sandbox, Live OFF, opt-out and repeated delivery",async t=>{
  const {s,env,customer,tpl,setting}=setup(t);customer();tpl("payment_confirmation","Receipt {ReceiptNo}")
  s.exec(`CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,entity_id TEXT,action,module,entity_type,after_json,created_at DEFAULT CURRENT_TIMESTAMP,actor_staff_id);
    CREATE TABLE payment_settlements(payment_id,customer_id,invoice_id,status,verified_at,amount,transaction_id,gateway,approved_by,verification_source,approved_at);
    CREATE TABLE finance_ledger_entries(reference_type,reference_id,entry_type,direction,created_by,amount,account_id,currency);
    CREATE TABLE payment_checkout_attempts(id,customer_id,invoice_id,provider_transaction_id,gateway,amount_minor,environment,status,verified_at);
    CREATE TABLE mikrotik_agent_commands(customer_id,router_id,status,operation);`)
  function seed(i,mode="live"){
    s.exec(`INSERT INTO invoices(id,invoice_number,customer_id,amount,status) VALUES(${i},'i${i}',1,50,'paid');
      INSERT INTO payments(id,invoice_id,customer_id,amount,payment_status,transaction_id) VALUES(${i},${i},1,50,'completed','tx${i}');
      INSERT INTO payment_settlements VALUES(${i},1,${i},'auto_settled',CURRENT_TIMESTAMP,50,'tx${i}','test',NULL,'provider-server-verify:fixture',NULL);
      INSERT INTO payment_checkout_attempts VALUES(${i},1,${i},'tx${i}','test',5000,'${mode}','settled',CURRENT_TIMESTAMP);
      INSERT INTO erp_audit_logs(id,entity_id,action,module,entity_type,after_json)
        VALUES(${i},'${i}','payment.settlement.auto_settled','payments','payment','{"order_id":${i}}')`)
  }
  seed(1);await dispatchReceipts(env)
  seed(2,"sandbox");await dispatchReceipts(env)
  setting("sms_vault_live_enabled","0");seed(3);await dispatchReceipts(env)
  setting("sms_vault_live_enabled","1");s.exec("UPDATE customer_notification_consent SET sms_opt_in=0");seed(4);await dispatchReceipts(env)
  s.exec("UPDATE customer_notification_consent SET sms_opt_in=1");seed(5)
  await Promise.all([dispatchReceipts(env),dispatchReceipts(env)]);await pollNotices(env);await dispatchReceipts(env)
  assert.deepEqual(calls.map(c=>c[3]),["Receipt 5"])
  assert.equal(calls[0][4],"receipt:"+tenant+":5")
  assert.equal(s.prepare("SELECT count(*) n FROM failed_jobs WHERE payment_id=5 AND status='done'").get().n,2)
  const logs=s.prepare("SELECT message FROM system_logs WHERE category='sms-auto-diagnostic'").all().map(r=>JSON.parse(r.message));
  assert.equal(logs.length,1);assert.equal(logs[0].payment_id,5);assert.equal(logs[0].status,"accepted");
  assert.ok(!JSON.stringify(logs).includes("receipt:"+tenant+":")&&!JSON.stringify(logs).includes(phone));

})
test("approved receipt events include ordinary partial/advance and manual settlement, never pending, sandbox, duplicate or old",async t=>{
  const {s,env,customer,tpl}=setup(t);customer();tpl("payment_confirmation","Receipt {ReceiptNo}: {PaidAmount}")
  s.exec(`CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,entity_id TEXT,action,module,entity_type,after_json,created_at DEFAULT CURRENT_TIMESTAMP,actor_staff_id);
    CREATE TABLE payment_settlements(payment_id,customer_id,invoice_id,status,verified_at,amount,transaction_id,gateway,approved_by,verification_source,approved_at);
    CREATE TABLE payment_checkout_attempts(id,customer_id,invoice_id,provider_transaction_id,gateway,amount_minor,environment,status,verified_at);
    CREATE TABLE finance_ledger_entries(reference_type,reference_id,entry_type,direction,created_by,amount,account_id,currency);
    CREATE TABLE mikrotik_agent_commands(customer_id,router_id,status,operation);`)
  function seed(i,{status="completed",audit="payment.completed",invoice="partial",amount=30,advance=0,ledger=true,proof=null,actor=9,currency="BDT",account=4,auditAccount=4,approval=crypto.randomUUID(),manualApproved=true,manualStatus="manual_settled",reference=null,sandbox=false}={}){
    s.prepare("INSERT INTO invoices(id,invoice_number,customer_id,amount,status) VALUES(?,?,1,50,?)").run(i,"i"+i,invoice)
    s.prepare("INSERT INTO payments(id,invoice_id,customer_id,amount,payment_status,transaction_id,advance_amount,approved_by,approved_at,reference) VALUES(?,?,1,?,?,?, ?,?,CURRENT_TIMESTAMP,?)").run(i,i,amount,status,"tx"+i,advance,actor,reference)
    s.prepare("INSERT INTO erp_audit_logs(id,entity_id,action,module,entity_type,after_json,actor_staff_id) VALUES(?,?,?,'payments','payment',?,?)")
      .run(i,String(i),audit,JSON.stringify({decision:"completed",approval_operation:approval,approver:actor,finance_account_id:auditAccount,status:manualStatus}),actor)
    if(ledger)s.prepare("INSERT INTO finance_ledger_entries VALUES('payment',?,'customer_payment','in',?,?,?,?)").run(String(i),actor,amount+advance,account,currency)
    if(proof||audit==="payment.settlement.manual_settled")s.prepare("INSERT INTO payment_settlements VALUES(?,?,?,'manual_settled',CURRENT_TIMESTAMP,?,'tx'||?,'bkash',?,?,CASE WHEN ? THEN CURRENT_TIMESTAMP END)").run(i,1,i,amount,i,actor,proof,manualApproved?1:0)
    if(sandbox)s.prepare("INSERT INTO payment_checkout_attempts VALUES(?,?,?,?,'bkash',?,'sandbox','settled',CURRENT_TIMESTAMP)").run(i,1,i,reference||"tx"+i,amount*100)
  }
  // Old manual audit exists before the expansion is installed. Do not backfill.
  seed(1);await dispatchReceipts(env)
  seed(2,{status:"pending",audit:"payment.created"});seed(3,{ledger:false})
  seed(4,{proof:"provider-server-verify:bkash-v2-erp-test"})
  seed(5,{audit:"payment.settlement.manual_settled",amount:50,invoice:"paid"})
  seed(6,{amount:30,advance:15});seed(7,{status:"rejected"})
  seed(8,{currency:"USD"});seed(9,{account:5});seed(10,{approval:"invalid"});
  seed(11,{audit:"payment.settlement.manual_settled",manualApproved:false});
  seed(12,{audit:"payment.settlement.manual_settled",manualStatus:"wrong"});
  seed(13,{sandbox:true,reference:"sandbox-ref"});
  seed(14,{audit:"payment.settlement.manual_settled",advance:10});
  seed(15,{amount:50,invoice:"paid"})
  await Promise.all([dispatchReceipts(env),dispatchReceipts(env)]);await dispatchReceipts(env)
  assert.deepEqual(calls.map(c=>c[3]).sort(),["Receipt 15: 50","Receipt 5: 50","Receipt 6: 45"])
  for(const i of [1,2,3,4,7,8,9,10,11,12,13,14])assert.equal(s.prepare("SELECT count(*) n FROM failed_jobs WHERE payment_id=?").get(i).n,0)
  for(const i of [5,6,15])assert.equal(s.prepare("SELECT count(*) n FROM failed_jobs WHERE payment_id=? AND status='done'").get(i).n,2)
  assert.equal(s.prepare("SELECT count(*) n FROM erp_reliability_state WHERE tenant_id=? AND kind='receipt'").get(tenant).n,1)
  assert.equal(s.prepare("SELECT count(*) n FROM erp_reliability_state WHERE tenant_id=? AND kind='summary'").get(tenant).n,1)
  assert.equal(s.prepare("SELECT count(*) n FROM mikrotik_agent_commands").get().n,0)
})
test("a suppressed SMS does not starve email behind a full page",async t=>{
  const {env,monthly,s}=setup(t);monthly()
  s.exec(`UPDATE customer_notification_consent SET sms_opt_in=0;
    UPDATE customers SET email='fixture';
    INSERT INTO invoice_notification_queue(invoice_id,channel) VALUES(1,'email')`)
  await queue(env,1);await queue(env,1)
  assert.equal(s.prepare("SELECT status FROM invoice_notification_queue WHERE channel='email'").get().status,"sent")
  assert.equal(s.prepare("SELECT attempts FROM invoice_notification_queue WHERE channel='sms'").get().attempts,0)
  assert.equal(calls.length,0)
})
test("same-date debt is summarized once even if one bill is then paid",async t=>{
  const {env,bill,tpl,s}=setup(t);bill();tpl("due_reminder","Due {Due}")
  s.exec("INSERT INTO invoices(id,invoice_number,customer_id,amount,due_date) VALUES(2,'second',1,20,date('now','+6 hours')),(3,'future',1,60,date('now','+2 days'))")
  await pollNotices(env);s.exec("UPDATE invoices SET status='paid' WHERE id=1");await pollNotices(env)
  assert.deepEqual(calls.map(c=>c[3]),["Due 55"])
})
test("no automatic expiry SMS for an operator OFF",async t=>{
  const {env,bill,tpl,s}=setup(t);bill();tpl("auto_expire","OFF");await pollNotices(env)
  s.exec(`UPDATE invoices SET due_date=date('now','-1 day');
    INSERT INTO customer_connection_control(customer_id,desired_state,requested_pppoe_username,requested_by_staff_id)
    VALUES(1,'off','fixture',1);
    UPDATE customer_connection_control SET sync_state='synced',last_synced_state='off',last_attempt_router_id=1`)
  await pollNotices(env);assert.equal(calls.length,0)
})
test("revocation between projection and claim cancels the submit",async t=>{
  const {env,bill,tpl,s}=setup(t);bill();tpl("due_reminder","Due {Due}")
  const prepare=env.DB.prepare;let raced=false
  env.DB.prepare=q=>{
    if(q.includes("Notification claimed")){
      raced=true;s.exec("UPDATE customer_notification_consent SET opted_out_at=CURRENT_TIMESTAMP")
    }
    return prepare(q)
  }
  await pollNotices(env);assert.equal(raced,true);assert.equal(calls.length,0)
})
test("negative control for disabled, stale and cross-tenant notice lookups",async t=>{
  const {env,monthly,s}=setup(t);monthly()
  assert.equal(await queuedBody(env,"MONTHLY_BILL_QUEUED",1,phone),null)
  s.exec("UPDATE invoice_notification_queue SET status='sending'")
  assert.equal(await queuedBody(env,"MONTHLY_BILL_QUEUED",1,"stale"),null)
  assert.equal(await queuedBody({...env,PAYMENT_POLICY_TENANT_ID:"invalid"},"MONTHLY_BILL_QUEUED",1,phone),null)
  assert.equal(await queuedBody({...env,SMS_VAULT_LIVE_ENABLED:"0"},"MONTHLY_BILL_QUEUED",1,phone),null)
})

test("custom priority and failover only after explicit rejection; OFF/ambiguous/accepted never repeat",async(t)=>{
 const {env,setting,s}=setup(t);
 const {activeSmsRoutes,submitSmsRoutes}=await mod("src/modules/SMS_Gateway/routing.server.ts");
 const first="custom_00000000-0000-4000-8000-000000000001",second="custom_00000000-0000-4000-8000-000000000002";
 const prefix="sms_vault:"+tenant+":";
 setting(prefix+"android_sim_gateway:enabled","0");
 setting(prefix+first+":enabled","1");setting(prefix+first+":priority","1");
 setting(prefix+second+":enabled","1");setting(prefix+second+":priority","2");
 const routes=await activeSmsRoutes(env.DB,tenant);
 assert.deepEqual(routes,[first,second]);
 const ctx={db:env.DB,tenantId:tenant,rootSecret:env.SMS_VAULT_ROOT_KEY,approvedEndpoints:{}};
 outcome=(_ctx,provider)=>provider===first?{success:false,error:"Gateway rejected message",definiteRejection:true}:{success:true};
 assert.equal((await submitSmsRoutes(ctx,routes,phone,"fixture","fixture")).success,true);
 assert.deepEqual(calls.map(c=>c[1]),[first,second]);
 assert.deepEqual(s.prepare("SELECT provider,status,counted FROM sms_logs ORDER BY source_system_log_id").all().map(r=>[r.provider,r.status,r.counted]),[[first,"rejected",0],[second,"accepted",0]]);
 assert.equal(s.prepare("SELECT count(*) n FROM system_logs WHERE category='sms-auto-diagnostic' AND json_extract(message,'$.payment_id') IS NOT NULL").get().n,0);
 calls=[];await submitSmsRoutes(ctx,routes,phone,"fixture","receipt:"+tenant+":29");
 assert.deepEqual(s.prepare("SELECT json_extract(message,'$.payment_id') id FROM system_logs WHERE category='sms-auto-diagnostic' AND json_extract(message,'$.payment_id') IS NOT NULL").all().map(r=>r.id),[29,29]);
 for(const id of ["receipt:other:30","receipt:"+tenant+":01","receipt:"+tenant+":9999999999999999","receipt:"+tenant+":29:secret"]){
   await submitSmsRoutes(ctx,[second],phone,"fixture",id);
 }
 assert.equal(s.prepare("SELECT count(*) n FROM system_logs WHERE category='sms-auto-diagnostic' AND json_extract(message,'$.payment_id') IS NOT NULL").get().n,2);

 for(const result of [{success:false,error:"Gateway acceptance unconfirmed"},{success:false,skipped:true},{success:true}]){
   calls=[];outcome=result;await submitSmsRoutes(ctx,routes,phone,"fixture","fixture");assert.equal(calls.length,1);
 }
 setting(prefix+second+":priority","1");
 await assert.rejects(activeSmsRoutes(env.DB,tenant),/ambiguous/);
 setting(prefix+second+":enabled","0");assert.deepEqual(await activeSmsRoutes(env.DB,tenant),[first]);
})
