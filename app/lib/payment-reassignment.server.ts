import type {PaymentPolicyEnv} from "./payment-tenant-policy.server";
import {actorGuard} from "./invoice-editor.server";
import {installationTenant} from "./installation-identity.server";
import {PAYMENT_REVIEW_SCOPE_SQL,PAYMENT_GLOBAL_REVIEW_SQL,paymentReviewScopeArgs} from "./payment-review-scope.server";

export const sendMove=(data:object,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
const deny=(status:number,error:string):never=>{throw sendMove({success:false,error},status)};
const stale="Payment, permission or invoice balance changed. Check the transfer history before retrying.";
const positive=(n:unknown):n is number=>Number.isSafeInteger(n)&&Number(n)>0;
const requestKey="payments.reassign.request",approvalKey="payments.reassign.approve";
const directGrant=`EXISTS(SELECT 1 FROM hrm_staff_permission_overrides o
  JOIN permissions k ON k.id=o.permission_id JOIN staff owner ON owner.id=o.changed_by
  WHERE o.staff_id=? AND k.permission_key='payments.reassign.direct' AND o.allowed=1
    AND owner.is_active=1 AND owner.role IN ('admin','super_admin') AND owner.id<>o.staff_id
    AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes sc WHERE sc.staff_id=owner.id)
    AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=owner.id)
    AND NOT EXISTS(SELECT 1 FROM staff_direct_pop_scopes sc WHERE sc.staff_id=owner.id))`;

type StaffSession=Parameters<typeof actorGuard>[0];
type StaffAccess={
  getStaffSession:(env:PaymentPolicyEnv,request:Request)=>Promise<StaffSession|null>;
  hasPermission:(actor:StaffSession,key:string)=>boolean;
};

// Session verification belongs to the existing HTTP routes. Only a server-
// supplied staff session and access policy can authorize this ledger operation.
export async function transferAccess(env:PaymentPolicyEnv,request:Request,review:boolean,{getStaffSession,hasPermission}:StaffAccess){
  const started=Date.now();
  if(request.method!=="GET"&&request.method!=="HEAD"){
    if(request.method!=="POST")return deny(405,"Method not allowed");
    if(request.headers.get("Origin")!==new URL(request.url).origin)return deny(403,"Same origin required");
    if(request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase()!=="application/json")
      return deny(415,"JSON required");
  }
  const actor=await getStaffSession(env,request);
  const permission=review?approvalKey:requestKey;
  if(!actor||![permission,"payments.view","billing.view","customers.view"].every(k=>hasPermission(actor,k)))
    return deny(403,"Client payment transfer permission required");
  const tenant=await installationTenant(env);
  const managed=env.PAYMENT_POLICY_MODE==="central_managed";
  const admin=actor.role==="admin"||actor.role==="super_admin";
  const explicit=admin?PAYMENT_GLOBAL_REVIEW_SQL:directGrant;
  const directArgs=admin?[actor.staffId,actor.role]:[actor.staffId];
  const direct=!review&&hasPermission(actor,"payments.reassign.direct")&&
    !!await env.DB.prepare("SELECT 1 WHERE "+explicit).bind(...directArgs).first();
  const tenantSql=managed?"(SELECT COUNT(*) FROM tenant_installation_state)=1 AND (SELECT tenant_id FROM tenant_installation_state)=?":"1";
  const tenantArgs=managed?[tenant]:[];
  return {db:env.DB,actor,tenant,tenantSql,tenantArgs,permission,direct,explicit,directArgs,started,canDiscount:hasPermission(actor,"payments.discount.apply")};
}
type Access=Awaited<ReturnType<typeof transferAccess>>;
type Move={id:number;request_number:string;payment_id:number;source_customer_id:number;source_invoice_id:number;
  target_customer_id:number;target_invoice_id:number;requested_by:number;amount:number;reason:string};
type Source={payment_id:number;source_customer_id:number;source_invoice_id:number;amount:number;discount_amount:number;
  account_id:number;payment_method:string;source_code:string;source_name:string;source_invoice:string};
type Destination={id:number;customer_id:number;client_code:string;name:string;invoice_number:string;remaining:number};

// Both invoice lookups use the same customer scope as payment review. No tenant
// identifier, staff ID or permission supplied by the form is authoritative.
const scopedInvoices=`SELECT p.id FROM invoices p JOIN customers c ON c.id=p.customer_id
  WHERE p.archived_at IS NULL AND c.archived_at IS NULL AND ${PAYMENT_REVIEW_SCOPE_SQL}`;
const headroom=`ROUND(i.amount*100)-ROUND(COALESCE(i.advance_applied,0)*100)-
  COALESCE((SELECT SUM(ROUND((COALESCE(x.applied_amount,x.amount)+x.discount_amount)*100))
    FROM payments x WHERE x.invoice_id=i.id AND x.payment_status IN ('completed','pending')),0)`;
const sourceSql=`SELECT p.id AS payment_id,p.invoice_id AS source_invoice_id,p.customer_id AS source_customer_id,
    p.amount,p.discount_amount,p.payment_method,l.account_id,c.client_code AS source_code,c.name AS source_name,i.invoice_number AS source_invoice
  FROM payments p JOIN invoices i ON i.id=p.invoice_id AND i.customer_id=p.customer_id
  JOIN customers c ON c.id=p.customer_id
  JOIN finance_ledger_entries l ON l.reference_type='payment' AND l.reference_id=CAST(p.id AS TEXT)
    AND l.direction='in' AND l.entry_type='customer_payment' AND l.amount=p.amount
  WHERE p.id=? AND p.payment_status='completed' AND p.approved_at IS NOT NULL AND p.approved_by IS NOT NULL
    AND p.amount>0 AND p.advance_amount=0 AND COALESCE(p.applied_amount,p.amount)=p.amount
    AND i.status IN ('paid','partial') AND i.archived_at IS NULL AND c.archived_at IS NULL
    AND ${PAYMENT_REVIEW_SCOPE_SQL}
    AND EXISTS(SELECT 1 FROM erp_audit_logs a WHERE a.actor_staff_id=p.entry_by AND a.action='payment.created'
      AND a.entity_type='payment' AND a.module='payments' AND a.entity_id=p.transaction_id)
    AND NOT EXISTS(SELECT 1 FROM payment_settlements s WHERE s.payment_id=p.id)
    AND NOT EXISTS(SELECT 1 FROM finance_ledger_entries e WHERE e.reference_type='payment' AND e.reference_id=CAST(p.id AS TEXT) AND e.direction='out')
    AND NOT EXISTS(SELECT 1 FROM accounting_vouchers v WHERE v.source_entry=l.id)
    AND NOT EXISTS(SELECT 1 FROM collector_cash_handovers h WHERE h.payment_id=p.id)
    AND NOT EXISTS(SELECT 1 FROM invoice_tariff_settlements t WHERE t.invoice_id=i.id OR t.payment_id=p.id)
    AND NOT EXISTS(SELECT 1 FROM branch_pop_ledger_entries b WHERE b.invoice_id=i.id)
    AND NOT EXISTS(SELECT 1 FROM wallet_unused_returns w WHERE w.invoice_id=i.id)`;
const targetSql=`SELECT i.id,i.customer_id,c.client_code,c.name,i.invoice_number,(${headroom})/100.0 AS remaining
  FROM invoices i JOIN customers c ON c.id=i.customer_id
  WHERE i.customer_id<>? AND i.status IN ('unpaid','partial','overdue') AND i.archived_at IS NULL AND c.archived_at IS NULL
    AND i.id IN (${scopedInvoices} AND p.id=i.id) AND (${headroom})>=?
    AND NOT EXISTS(SELECT 1 FROM invoice_tariff_settlements t WHERE t.invoice_id=i.id)
    AND NOT EXISTS(SELECT 1 FROM branch_pop_ledger_entries b WHERE b.invoice_id=i.id)
    AND NOT EXISTS(SELECT 1 FROM payment_checkout_attempts a WHERE a.invoice_id=i.id AND a.status NOT IN ('failed','expired','cancelled'))`;

async function source(ctx:Access,id:number){
  if(!positive(id))return deny(400,"Select a payment");
  const row=await ctx.db.prepare(sourceSql).bind(id,...paymentReviewScopeArgs(ctx.actor)).first<Source>();
  if(!row)return deny(409,"Select a posted manual payment in your scope without advances, handovers or prior settlement adjustments.");
  if(row.discount_amount>0&&!ctx.canDiscount)return deny(403,"Discount permission required");
  return row;
}
const targetArgs=(s:Source,actor:StaffSession)=>[s.source_customer_id,...paymentReviewScopeArgs(actor),Math.round((s.amount+s.discount_amount)*100)];
export async function previewMove(ctx:Access,query:URLSearchParams){
  const row=await source(ctx,Number(query.get("payment_id")));
  const code=query.get("client_code")?.trim();
  if(!code||code.length>80)return deny(400,"Enter the correct client ID");
  const {results}=await ctx.db.prepare(targetSql+" AND c.client_code=? COLLATE NOCASE ORDER BY i.due_date,i.id LIMIT 100")
    .bind(...targetArgs(row,ctx.actor),code).all<Destination>();
  if(!results.length||new Set(results.map(i=>i.customer_id)).size!==1)
    return deny(404,"No eligible invoice with enough due for that client ID in your scope.");
  return sendMove({success:true,payment:{...row,account_id:undefined},invoices:results,direct:ctx.direct});
}
const reviewWhere=`r.status='pending' AND r.source_invoice_id IN (${scopedInvoices} AND p.id=r.source_invoice_id AND p.customer_id=r.source_customer_id)
  AND r.target_invoice_id IN (${scopedInvoices} AND p.id=r.target_invoice_id AND p.customer_id=r.target_customer_id)`;
function reviewArgs(actor:StaffSession){const args=paymentReviewScopeArgs(actor);return [...args,...args]}
export async function pendingMoves(ctx:Access){
  const {results}=await ctx.db.prepare(`SELECT r.id,r.request_number,r.amount,r.reason,r.requested_by,r.payment_id,r.source_customer_id,r.target_customer_id,
    p.discount_amount,p.payment_method,p.payment_date,c1.name AS source_customer_name,c1.client_code AS source_code,
    c2.name AS target_customer_name,c2.client_code AS target_code,i1.invoice_number AS source_invoice_number,i2.invoice_number AS target_invoice_number
    FROM payment_reassignment_requests r JOIN payments p ON p.id=r.payment_id
    JOIN customers c1 ON c1.id=r.source_customer_id JOIN customers c2 ON c2.id=r.target_customer_id
    JOIN invoices i1 ON i1.id=r.source_invoice_id JOIN invoices i2 ON i2.id=r.target_invoice_id
    WHERE ${reviewWhere} AND r.requested_by<>? ORDER BY r.created_at ASC LIMIT 100`)
    .bind(...reviewArgs(ctx.actor),ctx.actor.staffId).all();
  return sendMove({success:true,data:results});
}

const assertChanged=(db:D1Database,n=1)=>db.prepare(`SELECT CASE WHEN changes()=? THEN 1 ELSE json_extract('transfer-conflict','$') END`).bind(n);
async function commit(db:D1Database,steps:D1PreparedStatement[]){
  try{await db.batch(steps)}catch{return deny(409,stale)}
}

export async function movePayment(ctx:Access,body:Record<string,unknown>,review:boolean){
  const {db,actor,tenant,tenantSql,tenantArgs}=ctx;
  const actorId=actor.staffId;
  const required=[ctx.permission,"payments.view","billing.view","customers.view"];
  const direct=!review&&ctx.direct;
  const decision=review?body.decision:direct?"direct":"request";
  if(review&&(!positive(body.request_id)||(decision!=="reject"&&decision!=="approve")))return deny(400,"Invalid decision");
  if(!review&&body.mode!==decision)return deny(409,"Transfer permission changed. Preview the two accounts again.");
  const request=review?await db.prepare(`SELECT r.* FROM payment_reassignment_requests r WHERE r.id=? AND ${reviewWhere}`)
    .bind(body.request_id,...reviewArgs(actor)).first<Move>():null;
  if(review&&!request)return deny(409,stale);
  if(request?.requested_by===actorId)return deny(403,"Another authorized staff member must review this request.");
  const reason=typeof body.reason==="string"?body.reason.trim():"";
  if((!review||decision==="reject")&&(reason.length<5||reason.length>500))return deny(400,"Give a reason in 5–500 characters.");
  const audit=(action:string,key:string,details:object)=>db.prepare(`INSERT INTO erp_audit_logs
    (actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'payments','payment_reassignment',?,?)`)
    .bind(actorId,action,key,JSON.stringify({tenant,role:actor.role,decision,...details}));
  if(request&&decision==="reject"){
    const guard=actorGuard(actor,ctx.started,required);
    await commit(db,[db.prepare(`UPDATE payment_reassignment_requests AS r SET status='rejected',reviewed_by=?,reviewed_at=datetime('now')
      WHERE r.id=? AND r.requested_by<>? AND ${reviewWhere} AND ${tenantSql}
        AND EXISTS (SELECT 1 FROM customers c WHERE c.id=r.source_customer_id AND ${guard.sql})`)
      .bind(actorId,request.id,actorId,...reviewArgs(actor),...tenantArgs,...guard.values),assertChanged(db),
      audit("payment.reassignment.rejected",String(request.id),{reason})]);
    return sendMove({success:true,message:"Reassignment rejected."});
  }
  const s=await source(ctx,request?.payment_id??Number(body.payment_id));
  const targetId=request?.target_invoice_id??body.target_invoice_id;
  if(!positive(targetId))return deny(400,"Select a target invoice.");
  const t=await db.prepare(targetSql+" AND i.id=?").bind(...targetArgs(s,actor),targetId).first<Destination>();
  if(!t||t.customer_id!==(request?.target_customer_id??body.target_customer_id)||s.source_customer_id!==(request?.source_customer_id??body.source_customer_id)
    ||s.source_invoice_id!==(request?.source_invoice_id??body.source_invoice_id)||s.amount!==(request?.amount??body.amount)
    ||(!review&&(s.discount_amount!==body.discount_amount||t.client_code!==body.client_code)))return deny(409,stale);
  const number=request?.request_number??"PRA-"+crypto.randomUUID();
  if(direct)required.push("payments.reassign.direct");
  if(s.discount_amount>0)required.push("payments.discount.apply");
  const guard=actorGuard(actor,ctx.started,required);
  const eligibility=`${tenantSql} AND EXISTS(${sourceSql} AND p.customer_id=? AND p.invoice_id=? AND p.amount=? AND p.discount_amount=?
      AND l.account_id=? AND p.payment_method=? AND ${guard.sql}) AND EXISTS(${targetSql} AND i.id=? AND i.customer_id=? AND c.client_code=?)
      ${direct?"AND "+ctx.explicit:""}`;
  const args=[...tenantArgs,s.payment_id,...paymentReviewScopeArgs(actor),s.source_customer_id,s.source_invoice_id,s.amount,
    s.discount_amount,s.account_id,s.payment_method,...guard.values,...targetArgs(s,actor),t.id,t.customer_id,t.client_code,...(direct?ctx.directArgs:[])];
  const details={payment_id:s.payment_id,source_invoice_id:s.source_invoice_id,source_customer_id:s.source_customer_id,
    target_invoice_id:t.id,target_customer_id:t.customer_id,amount:s.amount,discount:s.discount_amount,reason:request?.reason??reason};
  const start=request?db.prepare(`UPDATE payment_reassignment_requests SET status='approved',reviewed_by=?,reviewed_at=datetime('now'),completed_at=datetime('now')
      WHERE id=? AND status='pending' AND requested_by=? AND requested_by<>? AND payment_id=? AND source_invoice_id=? AND target_invoice_id=?
        AND source_customer_id=? AND target_customer_id=? AND amount=? AND ${eligibility}`)
    .bind(actorId,request.id,request.requested_by,actorId,s.payment_id,s.source_invoice_id,t.id,s.source_customer_id,t.customer_id,s.amount,...args):
    db.prepare(`INSERT INTO payment_reassignment_requests(request_number,payment_id,source_customer_id,source_invoice_id,
      target_customer_id,target_invoice_id,amount,reason,requested_by,status,completed_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,${direct?"datetime('now')":"NULL"} WHERE ${eligibility}
        AND NOT EXISTS (SELECT 1 FROM payment_reassignment_requests WHERE payment_id=? AND status IN ('pending','approved'))`)
      .bind(number,s.payment_id,s.source_customer_id,s.source_invoice_id,t.customer_id,t.id,s.amount,reason,actorId,direct?"approved":"pending",...args,s.payment_id);
  const steps=[start,assertChanged(db)];
  if(!request&&!direct){
    steps.push(audit("payment.reassignment.requested",number,details));
    await commit(db,steps);
    return sendMove({success:true,request_number:number,message:"Pending independent approval. Neither balance has changed."},201);
  }
  const transaction=crypto.randomUUID();
  // Reversal and replacement share one journal reference. Assertions roll the
  // entire D1 batch back on any missing transition, including stale retries.
  const book=(direction:"in"|"out",kind:string)=>db.prepare(`INSERT INTO finance_ledger_entries
    (account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by)
    VALUES(?,?,?,'BDT',?,'payment_reassignment',?,?,?)`)
    .bind(s.account_id,direction,s.amount,kind,number,"Client payment correction "+number,actorId);
  steps.push(db.prepare("UPDATE payments SET payment_status='reversed' WHERE id=? AND payment_status='completed'").bind(s.payment_id),
    assertChanged(db),book("out","payment_reassignment_reversal"),
    db.prepare(`INSERT INTO payments(invoice_id,customer_id,amount,advance_amount,discount_amount,payment_method,transaction_id,
      payment_date,notes,payment_status,entry_by,received_by,approved_by,approved_at,entered_customer_code)
      SELECT ?,?,amount,0,discount_amount,payment_method,?,payment_date,?,'completed',entry_by,received_by,approved_by,approved_at,?
        FROM payments WHERE id=? AND payment_status='reversed'`)
      .bind(t.id,t.customer_id,transaction,"Reassignment "+number,t.client_code,s.payment_id),
    assertChanged(db),book("in","payment_reassignment_settlement"),
    db.prepare(`WITH totals AS MATERIALIZED (
      SELECT i.id,ROUND(COALESCE(i.advance_applied,0)*100)+COALESCE(SUM(ROUND((COALESCE(p.applied_amount,p.amount)+p.discount_amount)*100)),0) AS paid
      FROM invoices i LEFT JOIN payments p ON p.invoice_id=i.id AND p.customer_id=i.customer_id AND p.payment_status='completed'
      WHERE i.id IN (?,?) GROUP BY i.id)
      UPDATE invoices SET paid_amount=totals.paid/100.0,due_amount=MAX(0,ROUND(invoices.amount*100)-totals.paid)/100.0,
        status=CASE WHEN totals.paid>=ROUND(invoices.amount*100) THEN 'paid' WHEN totals.paid>0 THEN 'partial'
          WHEN date(invoices.due_date)<date('now','+6 hours') THEN 'overdue' ELSE 'unpaid' END,
        paid_date=CASE WHEN totals.paid>=ROUND(invoices.amount*100) THEN COALESCE(invoices.paid_date,datetime('now')) ELSE NULL END
      FROM totals WHERE invoices.id=totals.id`).bind(s.source_invoice_id,t.id),assertChanged(db,2),
    audit("payment.reassignment.completed",request?String(request.id):number,{...details,new_payment_id:transaction,
      request_number:number,requested_by:request?.requested_by??actorId,ledger_account_id:s.account_id}));
  await commit(db,steps);
  return sendMove({success:true,request_number:number,message:"Transferred. Both invoices have been updated.",new_payment_id:transaction});
}
