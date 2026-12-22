import {installationTenant} from "../../app/lib/installation-identity.server"
import type {AuthEnv} from "../../app/lib/auth.server"
import {confirmPayment} from "../modules/SMS_Gateway/confirmation.server"
import {invalidateSummary} from "./cacheLayer"
import {receiptJobs,runJob,dueReceipts} from "./retryQueue"
import {retryEnable} from "../modules/MikroTik_API/renewal.server"
import {createEventBus, failure, report} from "./eventBus"
import {recorder} from "./health.server"

type Context = AuthEnv & Parameters<typeof confirmPayment>[0]
type Entry = {id:number, paymentId:number, customerId:number, invoiceId:number}
type Enqueue = (db:D1Database,router:number,customer:number)=>Promise<void>

// Called exclusively after runScheduledAutoOff has committed the guarded OFF request.
export async function restrictExpired(env:Context, enqueue:Enqueue, routerId:number, customerId:number) {
  const tenant=await installationTenant(env)
  const bus=createEventBus(tenant,recorder(env,tenant))
  bus.on("CLIENT_EXPIRED","UI_PORTAL",()=>invalidateSummary(env.DB,tenant))
  bus.on("CLIENT_EXPIRED","MIKROTIK_API",({customerId})=>enqueue(env.DB,routerId,customerId))
  const results=await bus.publish(tenant,"CLIENT_EXPIRED",{customerId,routerId})
  if (!results.find(r=>r.module==="MIKROTIK_API")?.ok) throw Error("PPPoE enqueue failed")
}

// No historical replay. Start at the current audit high-water mark when first installed.
// Commit the original claim with both durable job records before attempting delivery.
export async function dispatchReceipts(env:Context) {
  const tenant=await installationTenant(env)
  const db=env.DB, observe=recorder(env,tenant)
  const category="receipt-events:"+tenant
  const cursor=await db.prepare("SELECT max(entity_id) AS id FROM system_logs WHERE category=?")
    .bind(category).first<{id:number|null}>()
  if (cursor?.id==null) {
    await db.prepare(`INSERT INTO system_logs(level,category,message,entity_type,entity_id)
      SELECT 'info',?,'Initial checkpoint','audit',coalesce((SELECT max(id) FROM erp_audit_logs),0)
      WHERE NOT EXISTS (SELECT 1 FROM system_logs WHERE category=?)`).bind(category,category).run()
    return
  }
  const events=await db.prepare(`
    SELECT a.id,p.id AS paymentId,p.customer_id AS customerId,p.invoice_id AS invoiceId
    FROM erp_audit_logs a JOIN payments p ON p.id=CAST(a.entity_id AS INTEGER)
    JOIN invoices i ON i.id=p.invoice_id AND i.customer_id=p.customer_id
    JOIN payment_settlements s ON s.payment_id=p.id AND s.customer_id=i.customer_id AND s.invoice_id=i.id
    JOIN payment_checkout_attempts o ON o.id=json_extract(a.after_json,'$.order_id')
      AND o.customer_id=p.customer_id AND o.invoice_id=i.id AND o.provider_transaction_id=s.transaction_id
      AND o.gateway=s.gateway AND o.amount_minor=round(p.amount*100) AND o.environment='live'
      AND o.status IN ('verified','settled') AND o.verified_at IS NOT NULL
    WHERE a.id>? AND a.module='payments' AND a.entity_type='payment'
      AND a.action='payment.settlement.auto_settled' AND a.created_at>=datetime('now','-15 minutes')
      AND p.payment_status='completed' AND i.status='paid' AND i.archived_at IS NULL
      AND s.status='auto_settled' AND s.verified_at IS NOT NULL AND s.amount=p.amount
    ORDER BY a.id LIMIT 25`).bind(cursor.id).all<Entry>()
  const bus=createEventBus(tenant,observe)
  bus.on("BILLING_PAYMENT_SUCCESS","UI_PORTAL",()=>invalidateSummary(db,tenant))
  for (const row of events.results) {
    const claim=db.prepare(`INSERT INTO system_logs(level,category,message,entity_type,entity_id)
      SELECT 'info',?,'Payment event claimed',?,? WHERE NOT EXISTS
        (SELECT 1 FROM system_logs WHERE category=? AND (entity_id>=? OR entity_type=?))`)
      .bind(category,"payment:"+row.paymentId,row.id,category,row.id,"payment:"+row.paymentId)
    const [result]=await db.batch([claim,receiptJobs(db,tenant,row)])
    if (result.meta.changes===1) {
      const {paymentId,customerId,invoiceId}=row
      await bus.publish(tenant,"BILLING_PAYMENT_SUCCESS",{paymentId,customerId,invoiceId})
    }
  }
  const delivery=createEventBus(tenant,observe)
  delivery.on("BILLING_PAYMENT_SUCCESS","MIKROTIK_API",p=>
    runJob(db,tenant,"renewal",p,(attempt,manual)=>retryEnable(db,p,attempt>1||manual)))
  delivery.on("BILLING_PAYMENT_SUCCESS","SMS_SWITCH",p=>
    runJob(db,tenant,"receipt_sms",p,()=>confirmPayment(env,tenant,p)))
  for(const p of await dueReceipts(db,tenant))await delivery.publish(tenant,"BILLING_PAYMENT_SUCCESS",p)
}

export async function pollPayments(env:Context) {
  try { await dispatchReceipts(env) }
  catch {
    const issue=failure("BILLING")
    try { await recorder(env,await installationTenant(env))(issue) } catch { report(issue) }
  }
}
