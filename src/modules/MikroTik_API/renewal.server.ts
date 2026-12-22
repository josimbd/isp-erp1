import type {Events} from "../../core/eventBus"

/** Settlement owns eligibility, desired state and the atomic enable enqueue.
 * Follow that exact enable request without creating a second writer or forging an ACK. */
export async function followEnable(db:D1Database, payment:Events["BILLING_PAYMENT_SUCCESS"]) {
  const row = await db.prepare(`
    SELECT ctrl.sync_state,ctrl.last_synced_state, EXISTS(
      SELECT 1 FROM mikrotik_agent_commands cmd
      WHERE cmd.customer_id=p.customer_id AND cmd.router_id=json_extract(a.after_json,'$.router_id')
        AND cmd.status IN ('pending','claimed') AND cmd.operation='sync') AS queued
    FROM payments p JOIN erp_audit_logs a ON a.entity_id=p.transaction_id
      AND a.action='payment.renewal.queued' AND a.entity_type='payment' AND a.module='payments'
    JOIN customer_connection_control ctrl ON ctrl.customer_id=p.customer_id
      AND ctrl.version=json_extract(a.after_json,'$.version') AND ctrl.desired_state='on'
      AND ctrl.requested_by_staff_id IS NULL
    WHERE p.payment_status='completed' AND p.id=? AND p.customer_id=? AND p.invoice_id=?
      AND json_extract(a.after_json,'$.customer_id')=p.customer_id
      AND json_extract(a.after_json,'$.invoice_id')=p.invoice_id
  `).bind(payment.paymentId,payment.customerId,payment.invoiceId)
    .first<{sync_state:string,last_synced_state:string,queued:number}>()
  if (!row) return "ineligible-or-superseded"
  if (row.sync_state==="synced" && row.last_synced_state==="on") return "acknowledged"
  if (row.sync_state==="pending" && row.queued===1) return "queued"
  throw Error("Unconfirmed PPPoE renewal")
}
