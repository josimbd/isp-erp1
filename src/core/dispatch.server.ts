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
  bus.on("PPPOE_EXPIRED","UI_PORTAL",()=>invalidateSummary(env.DB,tenant))
  bus.on("CLIENT_EXPIRED","MIKROTIK_API",({customerId})=>enqueue(env.DB,routerId,customerId))
  const observation=bus.publish(tenant,"PPPOE_EXPIRED",{phase:"off_requested"})
  const results=await bus.publish(tenant,"CLIENT_EXPIRED",{customerId,routerId})
  await observation
  if (!results.find(r=>r.module==="MIKROTIK_API")?.ok) throw Error("PPPoE enqueue failed")
}

// No historical replay. Start at the current audit high-water mark when first installed.
// Commit the original claim with both durable job records before attempting delivery.
export async function dispatchReceipts(env:Context) {
  const tenant=await installationTenant(env)
  const db=env.DB, observe=recorder(env,tenant)
  const category="receipt-events:"+tenant
  // Existing installations already claim verified fully paid provider receipts.
  // The expansion checkpoint prevents re-sending older staff/partial receipts
  // when this new coverage is introduced, without skipping the old auto lane.
  const expansion=category+":expanded"
  async function checkpoint(key:string) {
    const read=()=>db.prepare("SELECT max(entity_id) AS id FROM system_logs WHERE category=?")
      .bind(key).first<{id:number|null}>()
    let cursor=await read()
    if(cursor?.id==null) {
      await db.prepare(`INSERT INTO system_logs(level,category,message,entity_type,entity_id)
        SELECT 'info',?,'Initial checkpoint','audit',coalesce((SELECT max(id) FROM erp_audit_logs),0)
        WHERE NOT EXISTS (SELECT 1 FROM system_logs WHERE category=?)`).bind(key,key).run()
      cursor=await read()
    }
    if(cursor?.id==null)throw Error("Receipt checkpoint unavailable")
    return cursor.id
  }
  const cursor=await checkpoint(category)
  const expansionCursor=await checkpoint(expansion)
  const events=await db.prepare(`
    SELECT a.id,p.id AS paymentId,p.customer_id AS customerId,p.invoice_id AS invoiceId,i.status AS invoiceStatus
    FROM erp_audit_logs a JOIN payments p ON a.entity_id=CAST(p.id AS TEXT)
    JOIN invoices i ON i.id=p.invoice_id AND i.customer_id=p.customer_id
    WHERE a.id>? AND a.module='payments' AND a.entity_type='payment'
      AND a.created_at>=datetime('now','-15 minutes')
      AND p.payment_status='completed' AND i.status IN ('paid','partial') AND i.archived_at IS NULL
      AND (
        (a.action='payment.settlement.auto_settled' AND (i.status='paid' OR a.id>?)
          AND EXISTS(SELECT 1 FROM payment_settlements s
            JOIN payment_checkout_attempts o ON o.id=json_extract(CASE WHEN json_valid(a.after_json) THEN a.after_json END,'$.order_id')
              AND o.customer_id=p.customer_id AND o.invoice_id=i.id AND o.provider_transaction_id=s.transaction_id
              AND o.gateway=s.gateway AND o.amount_minor=round(p.amount*100) AND o.environment='live'
              AND o.status IN ('verified','settled') AND o.verified_at IS NOT NULL
            WHERE s.payment_id=p.id AND s.customer_id=i.customer_id AND s.invoice_id=i.id
              AND s.status='auto_settled' AND s.verified_at IS NOT NULL AND s.amount=p.amount))
        OR
        (a.id>? AND a.actor_staff_id IS NOT NULL AND a.actor_staff_id=p.approved_by
          AND p.approved_at IS NOT NULL
          AND (
            (a.action='payment.completed'
              AND json_extract(CASE WHEN json_valid(a.after_json) THEN a.after_json END,'$.decision')='completed'
              AND json_type(CASE WHEN json_valid(a.after_json) THEN a.after_json END,'$.approval_operation')='text'
              AND length(json_extract(CASE WHEN json_valid(a.after_json) THEN a.after_json END,'$.approval_operation'))=36
              AND json_extract(CASE WHEN json_valid(a.after_json) THEN a.after_json END,'$.approver')=p.approved_by
              AND EXISTS(SELECT 1 FROM finance_ledger_entries l WHERE l.reference_type='payment'
                AND l.reference_id=CAST(p.id AS TEXT) AND l.entry_type='customer_payment' AND l.direction='in'
                AND l.currency='BDT' AND l.created_by=p.approved_by
                AND l.account_id=json_extract(CASE WHEN json_valid(a.after_json) THEN a.after_json END,'$.finance_account_id')
                AND round(l.amount*100)=round((p.amount+coalesce(p.advance_amount,0))*100)))
            OR (a.action='payment.settlement.manual_settled'
              AND json_extract(CASE WHEN json_valid(a.after_json) THEN a.after_json END,'$.status')='manual_settled'
              AND coalesce(p.advance_amount,0)=0
              AND EXISTS(SELECT 1 FROM payment_settlements s WHERE s.payment_id=p.id
                AND s.invoice_id=i.id AND s.customer_id=p.customer_id AND s.status='manual_settled'
                AND s.approved_by=p.approved_by AND s.approved_at IS NOT NULL AND s.amount=p.amount)
              AND EXISTS(SELECT 1 FROM finance_ledger_entries l WHERE l.reference_type='payment'
                AND l.reference_id=CAST(p.id AS TEXT) AND l.entry_type='customer_payment' AND l.direction='in'
                AND l.currency='BDT' AND l.created_by=p.approved_by AND round(l.amount*100)=round(p.amount*100)))
          )
          AND NOT EXISTS(SELECT 1 FROM payment_settlements s
            WHERE s.payment_id=p.id AND s.customer_id=p.customer_id AND s.invoice_id=i.id AND
              (s.verification_source IN ('provider-server-verify:bkash-v2-erp-test','provider-server-verify:bkash-v2-preview','provider-server-verify:upay-sandbox')
                OR EXISTS(SELECT 1 FROM payment_checkout_attempts o WHERE o.customer_id=p.customer_id
                  AND o.invoice_id=i.id AND o.gateway=s.gateway AND o.provider_transaction_id=s.transaction_id AND o.environment='sandbox')))
          AND NOT EXISTS(SELECT 1 FROM payment_checkout_attempts o WHERE o.customer_id=p.customer_id
            AND o.invoice_id=i.id AND o.environment='sandbox' AND trim(coalesce(o.provider_transaction_id,''))<>''
            AND lower(trim(o.provider_transaction_id)) IN (lower(trim(p.transaction_id)),lower(trim(p.reference))))
          AND NOT EXISTS(SELECT 1 FROM erp_audit_logs sandbox WHERE sandbox.module='payments'
            AND sandbox.entity_type='payment' AND sandbox.entity_id=CAST(p.id AS TEXT)
            AND sandbox.action='payment.upay_sandbox.auto_settled')
        )
      )
    ORDER BY a.id LIMIT 25`).bind(cursor,expansionCursor,expansionCursor).all<Entry>()
  const bus=createEventBus(tenant,observe)
  bus.on("BILLING_PAYMENT_SUCCESS","UI_PORTAL",()=>invalidateSummary(db,tenant))
  bus.on("BILL_PAID","UI_PORTAL",()=>invalidateSummary(db,tenant))
  const observations:Promise<unknown>[]=[]
  for (const row of events.results) {
    const claim=db.prepare(`INSERT INTO system_logs(level,category,message,entity_type,entity_id)
      SELECT 'info',?,'Payment event claimed',?,? WHERE NOT EXISTS
        (SELECT 1 FROM system_logs WHERE category=? AND (entity_id>=? OR entity_type=?))`)
      .bind(category,"payment:"+row.paymentId,row.id,category,row.id,"payment:"+row.paymentId)
    // One bounded latest receipt revision, not an unbounded per-payment log.
    const receipt=db.prepare(`INSERT INTO erp_reliability_state(tenant_id,kind,event_key,revision)
      SELECT ?,'receipt','billing-payment-success',? WHERE changes()=2
      ON CONFLICT(tenant_id,kind,event_key) DO UPDATE SET revision=excluded.revision`)
      .bind(tenant,crypto.randomUUID())
    const [result]=await db.batch([claim,receiptJobs(db,tenant,row),receipt])
    if (result.meta.changes===1) {
      // Add-on email is isolated from the verified payment/SMS/renewal jobs.
      // No historic payment is replayed and an email failure never blocks them.
      if ((env as {BILLING_EMAIL_ENABLED?:string}).BILLING_EMAIL_ENABLED==="true")
        observations.push(import("../../app/lib/billing-email.server").then(m=>m.sendVerifiedBillPaidEmail(env,row)).catch(()=>{}))
      const {paymentId,customerId,invoiceId}=row
      if(row.invoiceStatus==="paid")observations.push(bus.publish(tenant,"BILL_PAID",{phase:"invoice_paid"}))
      else await bus.publish(tenant,"BILLING_PAYMENT_SUCCESS",{paymentId,customerId,invoiceId})
    }
  }
  const delivery=createEventBus(tenant,observe)
  delivery.on("BILLING_PAYMENT_SUCCESS","MIKROTIK_API",p=>
    runJob(db,tenant,"renewal",p,(attempt,manual)=>retryEnable(db,p,attempt>1||manual)))
  delivery.on("BILLING_PAYMENT_SUCCESS","SMS_SWITCH",p=>
    runJob(db,tenant,"receipt_sms",p,()=>confirmPayment(env,tenant,p)))
  for(const p of await dueReceipts(db,tenant))await delivery.publish(tenant,"BILLING_PAYMENT_SUCCESS",p)
  await Promise.all(observations)
}

export async function pollPayments(env:Context) {
  try { await dispatchReceipts(env) }
  catch {
    const issue=failure("BILLING")
    try { await recorder(env,await installationTenant(env))(issue) } catch { report(issue) }
  }
}
