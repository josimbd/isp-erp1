import {installationTenant} from "../../app/lib/installation-identity.server"
import type {AuthEnv} from "../../app/lib/auth.server"
import {confirmPayment} from "../modules/SMS_Gateway/confirmation.server"
import {invalidateSummary} from "./cacheLayer"
import {receiptJobs,runJob,dueReceipts} from "./retryQueue"
import {retryEnable} from "../modules/MikroTik_API/renewal.server"
import {createEventBus, failure, report} from "./eventBus"
import {recorder} from "./health.server"

type Context = AuthEnv & Parameters<typeof confirmPayment>[0]
type Entry = {id:number, paymentId:number, customerId:number, invoiceId:number, invoiceStatus:string}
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

// Preserve the previous verified-auto cursor at an exact rollout boundary.
// The v2 stream begins at the initial audit high-water and handles both staff
// approval and verified-live auto-settlement. No historic backfill and no
// 15-minute expiration for events created AFTER that checkpoint.
async function checkpoint(db:D1Database,category:string) {
  await db.prepare(`INSERT INTO system_logs(level,category,message,entity_type,entity_id)
    SELECT 'info',?,'Initial checkpoint','audit',coalesce((SELECT max(id) FROM erp_audit_logs),0)
    WHERE NOT EXISTS (SELECT 1 FROM system_logs WHERE category=?)`).bind(category,category).run()
  return db.prepare(`SELECT max(entity_id) AS id,
    min(CASE WHEN entity_type='audit' THEN entity_id END) AS initial
    FROM system_logs WHERE category=?`).bind(category).first<{id:number|null,initial:number|null}>()
}
const autoProof=`a.action='payment.settlement.auto_settled' AND EXISTS(
  SELECT 1 FROM payment_settlements s JOIN payment_checkout_attempts o
    ON o.id=json_extract(CASE WHEN json_valid(a.after_json) THEN a.after_json ELSE '{}' END,'$.order_id')
    AND o.customer_id=p.customer_id AND o.invoice_id=i.id AND o.provider_transaction_id=s.transaction_id
    AND o.gateway=s.gateway AND o.amount_minor=round(p.amount*100) AND o.environment='live'
    AND o.status IN ('verified','settled') AND o.verified_at IS NOT NULL
  WHERE s.payment_id=p.id AND s.customer_id=i.customer_id AND s.invoice_id=i.id
    AND s.status='auto_settled' AND s.verified_at IS NOT NULL AND s.amount=p.amount)`
// Only exact, committed maker/checker audit and matching ledger entries count.
// The pending Receive Bill operation is not a receipt. Test/preview checkout
// evidence cannot become eligible by passing through an ordinary staff action.
const staffProof=`p.approved_by=a.actor_staff_id AND p.approved_at IS NOT NULL AND json_valid(a.after_json)
  AND NOT EXISTS(SELECT 1 FROM payment_settlements s WHERE s.payment_id=p.id
    AND (lower(coalesce(s.verification_source,'')) LIKE '%sandbox%' OR lower(coalesce(s.verification_source,'')) LIKE '%preview%'))
  AND NOT EXISTS(SELECT 1 FROM payment_checkout_attempts o WHERE o.customer_id=p.customer_id
    AND o.invoice_id=p.invoice_id AND o.environment<>'live'
    AND (lower(trim(o.provider_transaction_id))=lower(trim(p.reference))
      OR EXISTS(SELECT 1 FROM payment_settlements s WHERE s.payment_id=p.id AND s.transaction_id=o.provider_transaction_id)))
  AND EXISTS(SELECT 1 FROM finance_ledger_entries l WHERE l.reference_type='payment'
    AND l.reference_id=CAST(p.id AS TEXT) AND l.entry_type='customer_payment'
    AND l.direction='in' AND l.currency='BDT' AND l.created_by=p.approved_by
    AND ( (a.action='payment.completed'
          AND json_extract(CASE WHEN json_valid(a.after_json) THEN a.after_json ELSE '{}' END,'$.decision')='completed'
          AND json_extract(CASE WHEN json_valid(a.after_json) THEN a.after_json ELSE '{}' END,'$.approver')=p.approved_by
          AND typeof(json_extract(CASE WHEN json_valid(a.after_json) THEN a.after_json ELSE '{}' END,'$.approval_operation'))='text'
          AND length(json_extract(CASE WHEN json_valid(a.after_json) THEN a.after_json ELSE '{}' END,'$.approval_operation'))=36
          AND l.account_id=json_extract(CASE WHEN json_valid(a.after_json) THEN a.after_json ELSE '{}' END,'$.finance_account_id')
          AND round(l.amount*100)=round((p.amount+coalesce(p.advance_amount,0))*100))
       OR (a.action='payment.settlement.manual_settled'
          AND json_extract(CASE WHEN json_valid(a.after_json) THEN a.after_json ELSE '{}' END,'$.status')='manual_settled'
          AND round(l.amount*100)=round(p.amount*100)
          AND EXISTS(SELECT 1 FROM payment_settlements s WHERE s.payment_id=p.id
            AND s.customer_id=p.customer_id AND s.invoice_id=i.id AND s.status='manual_settled'
            AND s.approved_by=p.approved_by AND s.approved_at IS NOT NULL AND s.amount=p.amount))))`

export async function dispatchReceipts(env:Context) {
  const tenant=await installationTenant(env)
  const db=env.DB, observe=recorder(env,tenant)
  const previous="receipt-events:"+tenant
  const category="receipt-events-v2:"+tenant
  const cursor=await checkpoint(db,category)
  const legacy=await checkpoint(db,previous)
  if(cursor?.id==null||cursor.initial==null||legacy?.id==null)throw Error("Receipt checkpoint unavailable")
  const select=`
    SELECT a.id,p.id AS paymentId,p.customer_id AS customerId,p.invoice_id AS invoiceId,
      i.status AS invoiceStatus
    FROM erp_audit_logs a JOIN payments p ON a.entity_id=CAST(p.id AS TEXT)
    JOIN invoices i ON i.id=p.invoice_id AND i.customer_id=p.customer_id
    JOIN customers c ON c.id=p.customer_id
    WHERE a.id>? AND a.module='payments' AND a.entity_type='payment'
      AND p.payment_status='completed' AND i.archived_at IS NULL AND c.archived_at IS NULL
      AND i.status IN ('paid','partial','unpaid','overdue')
      AND NOT EXISTS(SELECT 1 FROM system_logs seen WHERE seen.category IN (?,?)
        AND seen.entity_type='payment:'||p.id)`
  // Only the bounded historical verified-auto lane may consume pre-cutover IDs.
  // It retains the original paid-only and recent-receipt protections.
  const old=await db.prepare(select+` AND a.id<=? AND i.status='paid'
      AND a.created_at>=datetime('now','-15 minutes') AND (${autoProof})
      ORDER BY a.id LIMIT 25`).bind(legacy.id,previous,category,cursor.initial).all<Entry>()
  const recent=await db.prepare(select+` AND ((${autoProof}) OR (${staffProof}))
      ORDER BY a.id LIMIT 25`).bind(cursor.id,previous,category).all<Entry>()
  const bus=createEventBus(tenant,observe)
  bus.on("BILLING_PAYMENT_SUCCESS","UI_PORTAL",()=>invalidateSummary(db,tenant))
  for(const [stream,rows] of [[previous,old.results],[category,recent.results]] as const) {
    for(const row of rows) {
      const claim=db.prepare(`INSERT INTO system_logs(level,category,message,entity_type,entity_id)
        SELECT 'info',?,'Payment event claimed',?,? WHERE NOT EXISTS
          (SELECT 1 FROM system_logs WHERE (category=? AND entity_id>=?)
            OR (category IN (?,?) AND entity_type=?))`)
        .bind(stream,"payment:"+row.paymentId,row.id,stream,row.id,previous,category,"payment:"+row.paymentId)
      // Partial allocations invalidate dashboard totals. SMS confirmation and
      // the existing renewal follower remain restricted to fully paid invoices.
      const [result]=await db.batch(row.invoiceStatus==="paid"?[claim,receiptJobs(db,tenant,row)]:[claim])
      if (result.meta.changes===1) {
        const {paymentId,customerId,invoiceId}=row
        await bus.publish(tenant,"BILLING_PAYMENT_SUCCESS",{paymentId,customerId,invoiceId})
      }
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
