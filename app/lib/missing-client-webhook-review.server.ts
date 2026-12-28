import { hasPermission, type StaffSession } from "./auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "./customer-branch-scope.server";

const reviewEntity = "unmatched_payment";
export const VERIFIED_WEBHOOK_RECEIPT = "payment.unmatched.webhook_verified";
const proposed = "payment.unmatched.review.proposed";
const reviewed = "payment.unmatched.review.decided";
const legalId = (n: number) => Number.isSafeInteger(n) && n > 0;
const validTenant = (s: string) => s === "owner_standalone" || /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s);
const textNote = (s: string) => typeof s === "string" ? s.trim() : "";

type Target = {receiptId:number;customerId:number;invoiceId:number};
type Result = {reviewId:number;status:"pending_review"|"review_approved"|"review_rejected";posted:false};

/**
 * Draft review design only: the authenticated tenant is supplied by the
 * installation, never by the browser or the callback. Nothing in this
 * module creates a payment, credits an invoice, renews service or enables a
 * gateway. No route calls it until a verified receipt producer is integrated.
 *
 * A future provider adapter must first create the unmatched receipt, reserve
 * its provider reference, and write the system-only attestation atomically,
 * after independent verification. There is no adapter or write API here that
 * can manufacture that attestation.
 */
function eligible(dbTenant: string, actor: StaffSession, target: Target){
 const admin=actor.role==="admin"||actor.role==="super_admin";
 const sql=`WITH receipt AS (
  SELECT u.id receipt_id,e.id proof_id,u.receipt_number, trim(u.transaction_reference) reference,
    lower(trim(u.payment_method)) gateway, CAST(round(u.amount*100) AS INTEGER) amount_minor,
    m.id merchant_account_id,m.branch_id,m.pop_id
  FROM unmatched_payments u
  JOIN payment_reference_registry rr ON rr.source_type='unmatched_payment' AND rr.source_id=u.receipt_number
   AND rr.normalized_reference=lower(trim(u.transaction_reference))
  JOIN erp_audit_logs e ON e.actor_staff_id IS NULL AND e.module='payments'
   AND e.action='${VERIFIED_WEBHOOK_RECEIPT}' AND e.entity_type='unmatched_payment' AND e.entity_id=u.receipt_number
  CROSS JOIN payment_merchant_accounts m
  WHERE u.id=? AND u.status='unmatched' AND trim(u.entered_customer_code)=''
   AND length(trim(u.transaction_reference)) BETWEEN 4 AND 100
   AND round(u.amount*100) BETWEEN 1 AND 10000000000
   AND abs(u.amount*100-round(u.amount*100))<0.00001
   AND m.environment='live' AND m.status='verified' AND m.branch_id IS NOT NULL
   AND CASE WHEN json_valid(e.after_json) THEN
    json_extract(e.after_json,'$.tenantId')=?
    AND json_type(e.after_json,'$.independentlyVerified')='true'
    AND json_extract(e.after_json,'$.currency')='BDT'
    AND json_extract(e.after_json,'$.reference')=trim(u.transaction_reference)
    AND json_extract(e.after_json,'$.gateway')=lower(trim(u.payment_method))
    AND json_extract(e.after_json,'$.amountMinor')=round(u.amount*100)
    AND json_extract(e.after_json,'$.merchantAccountId')=m.id
    AND json_extract(e.after_json,'$.provider')=m.provider
   ELSE 0 END
 ), candidate AS (
  SELECT r.*,c.id customer_id,i.id invoice_id
  FROM receipt r JOIN invoices i ON i.id=? AND i.customer_id=? AND i.archived_at IS NULL
  JOIN customers c ON c.id=i.customer_id AND c.archived_at IS NULL
  LEFT JOIN packages p ON p.id=c.package_id
  JOIN erp_mikrotik_routers rr ON rr.id=COALESCE(NULLIF(c.mikrotik_router_id,0),NULLIF(p.mikrotik_router_id,0),
    (SELECT d.router_id FROM customer_network_devices d WHERE d.customer_id=c.id AND d.router_id IS NOT NULL AND d.status!='retired' LIMIT 1))
  WHERE (SELECT count(*) FROM receipt)=1 AND rr.is_active=1
   AND rr.branch_id=r.branch_id AND (r.pop_id IS NULL OR rr.pop_id=r.pop_id)
   AND NOT EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.customer_id=c.id AND d.router_id IS NOT NULL AND d.status!='retired' AND d.router_id<>rr.id)
   AND i.status IN ('unpaid','partial','overdue')
   AND round((i.amount-COALESCE((SELECT SUM(q.amount+COALESCE(q.discount_amount,0)) FROM payments q
    WHERE q.invoice_id=i.id AND q.customer_id=c.id AND q.payment_status IN ('pending','completed')),0))*100)>=r.amount_minor
   ${admin?"":"AND "+STAFF_CUSTOMER_SCOPE_SQL}
 )`;
 return {sql,params:[target.receiptId,dbTenant,target.invoiceId,target.customerId,...(admin?[]:[actor.staffId])]};
}

export async function proposeMissingClientReview(db:D1Database,tenant:string,actor:StaffSession,target:Target,reason:string):Promise<Result>{
 if(!hasPermission(actor,"payments.unmatched.assign")||!hasPermission(actor,"payments.unmatched.view"))
  throw new Response("Review assignment permission required",{status:403});
 const note=textNote(reason);
 if(!validTenant(tenant)||!legalId(actor.staffId)||![target.receiptId,target.customerId,target.invoiceId].every(legalId)||note.length<5||note.length>500)
  throw new Response("Select a receipt, customer and invoice, and enter a reason",{status:400});
 const base=eligible(tenant,actor,target);
 // A single SQLite write elects one proposal, including concurrent attempts.
 // Do not re-open a previously accepted review; rejection permits a new proposal.
 const row=await db.prepare(base.sql+`
  INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
  SELECT ?,'${proposed}','payments','${reviewEntity}',CAST(c.receipt_id AS TEXT),
   json_object('tenantId',?,'proofId',c.proof_id,'customerId',c.customer_id,'invoiceId',c.invoice_id,
    'amountMinor',c.amount_minor,'reference',c.reference,'merchantAccountId',c.merchant_account_id,'reason',?)
  FROM candidate c WHERE NOT EXISTS (
   SELECT 1 FROM erp_audit_logs p WHERE p.entity_type='${reviewEntity}' AND p.entity_id=CAST(c.receipt_id AS TEXT)
    AND p.action='${proposed}'
    AND NOT EXISTS(SELECT 1 FROM erp_audit_logs d WHERE d.action='${reviewed}' AND d.entity_type=p.entity_type
     AND d.entity_id=p.entity_id AND json_extract(d.after_json,'$.proposalId')=p.id
     AND json_extract(d.after_json,'$.decision')='reject')
  ) RETURNING id`).bind(...base.params,actor.staffId,tenant,note).first<{id:number}>();
 if(!row)throw new Response("Receipt unavailable, unverified, outside scope, or already in review",{status:409});
 return {reviewId:row.id,status:"pending_review",posted:false};
}

export async function decideMissingClientReview(db:D1Database,tenant:string,actor:StaffSession,reviewId:number,decision:"approve"|"reject",reason:string):Promise<Result>{
 if(!hasPermission(actor,"billing.collect")||!hasPermission(actor,"payments.unmatched.view"))
  throw new Response("Independent review permission required",{status:403});
 const note=textNote(reason);
 if(!validTenant(tenant)||!legalId(actor.staffId)||!legalId(reviewId)||(decision!=="approve"&&decision!=="reject")||note.length<5||note.length>500)
  throw new Response("Select a review decision and enter a reason",{status:400});
 const request=await db.prepare(`SELECT CAST(entity_id AS INTEGER) receipt_id,actor_staff_id,
    json_extract(after_json,'$.customerId') customer_id,json_extract(after_json,'$.invoiceId') invoice_id
   FROM erp_audit_logs WHERE id=? AND action='${proposed}' AND entity_type='${reviewEntity}'
    AND json_extract(after_json,'$.tenantId')=?`).bind(reviewId,tenant)
    .first<{receipt_id:number;actor_staff_id:number;customer_id:number;invoice_id:number}>();
 if(!request||![request.receipt_id,request.customer_id,request.invoice_id].every(legalId))
  throw new Response("Review unavailable",{status:404});
 if(request.actor_staff_id===actor.staffId)throw new Response("Another staff member must review this proposal",{status:403});
 const base=eligible(tenant,actor,{receiptId:request.receipt_id,customerId:request.customer_id,invoiceId:request.invoice_id});
 const written=await db.prepare(base.sql+`
  INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
  SELECT ?,'${reviewed}','payments','${reviewEntity}',CAST(c.receipt_id AS TEXT),
   json_object('tenantId',?,'proposalId',p.id,'decision',?,'reason',?,'posted',json('false'))
  FROM candidate c JOIN erp_audit_logs p
    ON p.id=? AND p.action='${proposed}' AND p.entity_type='${reviewEntity}' AND p.entity_id=CAST(c.receipt_id AS TEXT)
   AND p.actor_staff_id IS NOT NULL AND p.actor_staff_id<>?
   AND json_extract(p.after_json,'$.tenantId')=? AND json_extract(p.after_json,'$.proofId')=c.proof_id
   AND json_extract(p.after_json,'$.reference')=c.reference AND json_extract(p.after_json,'$.amountMinor')=c.amount_minor
   AND json_extract(p.after_json,'$.merchantAccountId')=c.merchant_account_id
   AND json_extract(p.after_json,'$.customerId')=c.customer_id AND json_extract(p.after_json,'$.invoiceId')=c.invoice_id
  WHERE NOT EXISTS(SELECT 1 FROM erp_audit_logs d WHERE d.action='${reviewed}' AND d.entity_type=p.entity_type
   AND d.entity_id=p.entity_id AND json_extract(d.after_json,'$.proposalId')=p.id)
  RETURNING id`).bind(...base.params,actor.staffId,tenant,decision,note,reviewId,actor.staffId,tenant).first<{id:number}>();
 if(!written)throw new Response("Review already decided or receipt, invoice or scope changed",{status:409});
 return {reviewId,status:decision==="approve"?"review_approved":"review_rejected",posted:false};
}
