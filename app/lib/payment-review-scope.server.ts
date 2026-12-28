import type {StaffSession} from "./auth.server";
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
