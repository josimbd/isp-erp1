import type {StaffSession} from "./auth.server";
import type {PaymentPolicyEnv} from "./payment-tenant-policy.server";
import {installationTenant} from "./installation-identity.server";
import {STAFF_CUSTOMER_SCOPE_SQL} from "./customer-branch-scope.server";

// The caller's row alias is p. Never let a scoped administrator inherit the
// installation-wide exemption from their role alone.
const GLOBAL_REVIEW = `review_actor.role IN ('admin','super_admin')
  AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=review_actor.id)
  AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes WHERE staff_id=review_actor.id)
  AND NOT EXISTS(SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=review_actor.id)`;
export const PAYMENT_GLOBAL_REVIEW_SQL=`EXISTS(SELECT 1 FROM staff review_actor
 WHERE review_actor.id=? AND review_actor.role=? AND review_actor.is_active=1 AND ${GLOBAL_REVIEW})`;
export const PAYMENT_REVIEW_SCOPE_SQL = `EXISTS(
  SELECT 1 FROM staff review_actor
  WHERE review_actor.id=? AND review_actor.role=? AND review_actor.is_active=1
    AND (
      (${GLOBAL_REVIEW})
      OR EXISTS(SELECT 1 FROM customers c WHERE c.id=p.customer_id AND ${STAFF_CUSTOMER_SCOPE_SQL})
    )
)`;

type Reviewer=Pick<StaffSession,"staffId"|"role">;
export const paymentReviewScopeArgs=(actor:Reviewer)=>[actor.staffId,actor.role,actor.staffId];

type PendingEntry = {
  id:number; customer_id:number; invoice_id:number; entry_by:number|null; received_by:number|null;
  amount:number; advance_amount:number; discount_amount:number; payment_method:string; payment_date:string|null;
};

export function matchesPendingEntry(row:PendingEntry,expected:unknown) {
  if(!expected || typeof expected!=="object" || Array.isArray(expected))return false;
  const snapshot=expected as Record<string,unknown>;
  return (["id","customer_id","invoice_id","entry_by","received_by","amount","advance_amount",
    "discount_amount","payment_method","payment_date"] as const).every(key=>row[key]===snapshot[key]);
}

// The bound installation owns these legacy tables. Recheck its identity and the
// original manual entry inside the write transaction. Only editing can
// use the existing scoped staff grant. Withdrawal and account allocation
// always require installation-wide administrator access.
export async function manualReviewGuard(env:PaymentPolicyEnv,actor:Reviewer,editStartedAt?:number) {
  const staffEdit=!["admin","super_admin"].includes(actor.role);
  if(staffEdit&&editStartedAt===undefined)return null;
  const access=staffEdit?`${PAYMENT_REVIEW_SCOPE_SQL}
    AND NOT EXISTS(SELECT 1 FROM hrm_staff_account_controls h WHERE h.staff_id=?
      AND (h.login_enabled=0 OR h.revoked_after_ms>=?))
    AND NOT EXISTS(SELECT 1 FROM hrm_staff_permission_overrides o JOIN permissions k ON k.id=o.permission_id
      WHERE o.staff_id=? AND o.allowed=0 AND k.permission_key IN ('payments.entry.edit','payments.view','payments.create'))`:PAYMENT_GLOBAL_REVIEW_SQL;
  const args=staffEdit?[...paymentReviewScopeArgs(actor),actor.staffId,editStartedAt,actor.staffId]:[actor.staffId,actor.role];
  const tenant=await installationTenant(env);
  const managed=env.PAYMENT_POLICY_MODE==="central_managed";
  const sql=`${access}
    ${managed?"AND (SELECT COUNT(*) FROM tenant_installation_state)=1 AND (SELECT tenant_id FROM tenant_installation_state)=?":""}
    AND p.payment_status='pending' AND p.approved_by IS NULL AND p.approved_at IS NULL
    AND EXISTS (SELECT 1 FROM erp_audit_logs a WHERE a.module='payments' AND a.entity_type='payment'
      AND a.action='payment.created' AND a.actor_staff_id=p.entry_by AND a.entity_id=p.transaction_id)
    AND EXISTS (SELECT 1 FROM invoices i JOIN customers c ON c.id=i.customer_id
      WHERE i.id=p.invoice_id AND i.customer_id=p.customer_id AND i.archived_at IS NULL
        AND c.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue','paid'))
    AND NOT EXISTS (SELECT 1 FROM payment_settlements ps WHERE ps.payment_id=p.id)
    AND NOT EXISTS (SELECT 1 FROM finance_ledger_entries le WHERE le.reference_type='payment'
      AND le.reference_id=CAST(p.id AS TEXT))
    AND NOT EXISTS (SELECT 1 FROM payment_reference_registry r JOIN unmatched_payments u
      ON lower(trim(u.transaction_reference))=r.normalized_reference
      WHERE r.source_type='payment' AND r.source_id=p.transaction_id AND u.status='assigned_pending')`;
  return {tenant,sql,args:[...args,...(managed?[tenant]:[])]};
}

export type ManualReviewGuard=NonNullable<Awaited<ReturnType<typeof manualReviewGuard>>>;

export async function paymentReviewAllowed(db:D1Database,customerId:number,actor:Reviewer){
  try{return Boolean(await db.prepare(`SELECT 1 FROM (SELECT ? AS customer_id) p WHERE ${PAYMENT_REVIEW_SCOPE_SQL}`)
    .bind(customerId,...paymentReviewScopeArgs(actor)).first());}catch{return false;}
}

export async function scopedPendingPayment(db:D1Database,paymentId:number,actor:Reviewer){
  try{return await db.prepare(`SELECT p.customer_id FROM payments p
    WHERE p.id=? AND p.payment_status='pending' AND ${PAYMENT_REVIEW_SCOPE_SQL}`)
    .bind(paymentId,...paymentReviewScopeArgs(actor)).first<{customer_id:number}>();}catch{return null;}
}

// Keep the protected settlement engine unchanged. Its first D1 batch must
// still be authorized at the transaction's write boundary. D1 rolls back the
// whole batch when this assertion fails; no placeholder/audit row is written.
export function guardStaffSettlement(db:D1Database,actor:Reviewer,paymentId:number,customerId:number):D1Database {
  let guarded=false,failed=false;
  return new Proxy(db,{
    get(target,key){
      if(key==="batch")return async(statements:D1PreparedStatement[])=>{
        if(failed)throw Error("Payment review transaction unavailable");
        if(guarded)return target.batch(statements);
        const gate=target.prepare(`SELECT CASE WHEN EXISTS(SELECT 1 FROM payments p
          WHERE p.id=? AND p.customer_id=? AND p.payment_status='pending' AND ${PAYMENT_REVIEW_SCOPE_SQL})
          THEN 1 ELSE json_extract('payment-review-denied','$') END AS authorized`)
          .bind(paymentId,customerId,...paymentReviewScopeArgs(actor));
        try{
          const result=await target.batch([gate,...statements]);
          guarded=true;
          return result.slice(1);
        }catch(error){failed=true;throw error;}
      };
      const value=Reflect.get(target,key,target);
      return typeof value==="function"?value.bind(target):value;
    }
  });
}
