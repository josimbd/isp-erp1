import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import {PaymentSettlementEngine,SettlementError} from "../lib/payment-settlement.server";
import {PAYMENT_REVIEW_SCOPE_SQL,paymentReviewScopeArgs,paymentReviewAllowed,scopedPendingPayment,guardStaffSettlement,manualReviewGuard,matchesPendingEntry,type ManualReviewGuard} from "../lib/payment-review-scope.server";

type PaymentIdentity = { entry_by: number | null; received_by: number | null };
type PendingPayment = PaymentIdentity & {
  id: number; invoice_id: number; customer_id: number; amount: number; advance_amount: number;
  discount_amount: number; payment_method: string; payment_status: string; transaction_id: string | null;
  settlement: number; payment_date:string|null;
};
type AccountChoice={id:number;account_name:string};
type Allocation={guard:ManualReviewGuard;account:AccountChoice};
const generalAccount="status='active' AND branch_id IS NULL AND pop_id IS NULL";
const conflict=(error:string)=>Response.json({success:false,error},{status:409});

// Withdrawing an unposted entry is not a reviewer's approval. Keep the author,
// receiver and original amount intact, with the actor and reason in the audit.
async function withdraw(db:D1Database,row:PendingPayment,actor:{staffId:number;role:string},
  guard:ManualReviewGuard,reason:string) {
  const audit=JSON.stringify({decision:"withdraw",reason,tenant:guard.tenant,role:actor.role,
    initiator:row.entry_by,received_by:row.received_by,invoice_id:row.invoice_id});
  const [change]=await db.batch([
    db.prepare(`UPDATE payments AS p SET payment_status='rejected'
      WHERE p.id=? AND p.invoice_id=? AND p.customer_id=? AND p.entry_by=? AND p.received_by IS ?
        AND p.transaction_id IS ? AND p.payment_date IS ? AND p.payment_method=?
        AND p.amount=? AND p.advance_amount=? AND p.discount_amount=? AND ${guard.sql}`)
      .bind(row.id,row.invoice_id,row.customer_id,actor.staffId,row.received_by,row.transaction_id,
        row.payment_date,row.payment_method,row.amount,row.advance_amount,row.discount_amount,...guard.args),
    db.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
      SELECT ?,'payment.withdrawn','payments','payment',?,? WHERE changes()=1`)
      .bind(actor.staffId,String(row.id),audit),
    db.prepare(`INSERT INTO payment_change_history(payment_id,field_name,old_value,new_value,changed_by)
      SELECT ?,'withdrawal_reason','pending',?,? WHERE changes()=1`).bind(row.id,reason,actor.staffId)
  ]);
  if(!change.meta.changes)return conflict("Pending entry changed or unavailable. Refresh before cancelling.");
  return Response.json({success:true,message:"Pending entry cancelled"},{headers:{"Cache-Control":"no-store"}});
}
const isOwn = (p: PaymentIdentity, id: number) => p.entry_by === id || p.received_by === id;
const canApproveOwn = (p: PaymentIdentity, actor: {role:string; staffId:number}) =>
  (actor.role === "admin" || actor.role === "super_admin") &&
  p.entry_by === actor.staffId && p.received_by === actor.staffId;

// The database exception covers an exact set of ordinary pending entries in
// this D1 transaction. Standard independent reviews never open a review context.
function reviewStatements(db:D1Database, rows:PendingPayment[], actor:{staffId:number;role:string},
  decision:"completed"|"rejected", bulk:boolean, reason:string, accounts:Map<string,number>, ownIds:number[], balances:boolean,
  allocation?:Allocation) {
  const reviewer=actor.staffId, count=rows.length, operation=crypto.randomUUID();
  const contextIds=JSON.stringify(ownIds);
  const expected=JSON.stringify(rows.map(p=>({
    ...p, account:accounts.get(p.payment_method.toLowerCase())??null,
    audit:{
      decision, batch:bulk, selected_count:count, reason:reason||null, approval_operation:operation,
      finance_account_id:accounts.get(p.payment_method.toLowerCase())??null,
      ...(allocation?{manual_account:true,tenant:allocation.guard.tenant,role:actor.role,
        payment_method:p.payment_method,account_name:allocation.account.account_name}:{}),
      selfApproval:isOwn(p,reviewer), initiator:p.entry_by, received_by:p.received_by, approver:reviewer
    }
  })));
  const statements:D1PreparedStatement[]=[];
  if(ownIds.length) {
    statements.push(db.prepare(`INSERT INTO daily_collection_review_context(singleton,reviewer_id,payment_ids)
      SELECT 1,id,? FROM staff WHERE id=? AND is_active=1 AND role IN ('admin','super_admin')`)
      .bind(contextIds,reviewer));
  }
  const financial=decision==="completed"?`
    AND EXISTS (SELECT 1 FROM invoices i JOIN customers c ON c.id=i.customer_id
      WHERE i.id=p.invoice_id AND i.customer_id=p.customer_id AND c.archived_at IS NULL
        AND i.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue','paid'))
    ${allocation?`AND ${allocation.guard.sql}
      AND NOT EXISTS(SELECT 1 FROM finance_accounts WHERE account_name=p.payment_method COLLATE NOCASE AND status='active')
      AND EXISTS(SELECT 1 FROM finance_accounts WHERE id=json_extract(e.value,'$.account')
        AND account_name=? COLLATE BINARY AND ${generalAccount})`:
      `AND EXISTS (SELECT 1 FROM finance_accounts a WHERE a.id=json_extract(e.value,'$.account')
        AND a.account_name=p.payment_method COLLATE NOCASE AND a.status='active')`}
    AND NOT EXISTS (SELECT 1 FROM finance_ledger_entries old WHERE old.reference_type='payment'
      AND old.reference_id=CAST(p.id AS TEXT) AND old.entry_type='customer_payment')`:"";
  // Recheck the active role and every selected identity and amount under the
  // write lock. A stale entry makes the whole selection ineligible.
  statements.push(db.prepare(`WITH eligible AS MATERIALIZED (
      SELECT p.id FROM payments p JOIN json_each(?) e ON p.id=json_extract(e.value,'$.id')
      JOIN staff s ON s.id=? AND s.is_active=1 AND s.role=?
      WHERE p.payment_status='pending' AND p.approved_by IS NULL AND p.approved_at IS NULL
        AND ${PAYMENT_REVIEW_SCOPE_SQL}
        AND p.customer_id IS json_extract(e.value,'$.customer_id')
        AND p.invoice_id IS json_extract(e.value,'$.invoice_id')
        AND p.transaction_id IS json_extract(e.value,'$.transaction_id')
        AND p.payment_date IS json_extract(e.value,'$.payment_date')
        AND p.entry_by IS json_extract(e.value,'$.entry_by')
        AND p.received_by IS json_extract(e.value,'$.received_by')
        AND p.amount IS json_extract(e.value,'$.amount')
        AND COALESCE(p.advance_amount,0) IS json_extract(e.value,'$.advance_amount')
        AND COALESCE(p.discount_amount,0) IS json_extract(e.value,'$.discount_amount')
        AND p.payment_method IS json_extract(e.value,'$.payment_method')
        AND ((p.entry_by IS NOT s.id AND p.received_by IS NOT s.id)
          OR (s.role IN ('admin','super_admin') AND p.entry_by=s.id AND p.received_by=s.id
              AND p.id IN (SELECT value FROM json_each(?))
              AND NOT EXISTS (SELECT 1 FROM payment_settlements ps WHERE ps.payment_id=p.id)))
        AND NOT EXISTS (SELECT 1 FROM payment_reference_registry r JOIN unmatched_payments u
          ON lower(trim(u.transaction_reference))=r.normalized_reference
          WHERE r.source_type='payment' AND r.source_id=p.transaction_id AND u.status='assigned_pending'
            AND u.assigned_customer_id=p.customer_id AND u.assigned_invoice_id=p.invoice_id)
        ${financial})
    UPDATE payments SET payment_status=?,approved_by=?,approved_at=datetime('now')
    WHERE id IN (SELECT id FROM eligible) AND (SELECT COUNT(*) FROM eligible)=?`)
    .bind(expected,reviewer,actor.role,...paymentReviewScopeArgs(actor),contextIds,
      ...(allocation?[...allocation.guard.args,allocation.account.account_name]:[]),decision,reviewer,count));
  // erp_audit_logs.action is NOT NULL. Any missed transition aborts the whole
  // batch. Only rows with a receipt from this operation can update the books.
  statements.push(db.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
    SELECT ?,CASE WHEN changes()=? THEN ? ELSE NULL END,'payments','payment',
      CAST(json_extract(e.value,'$.id') AS TEXT),json_extract(e.value,'$.audit') FROM json_each(?) e`)
    .bind(reviewer,count,"payment."+decision,expected));
  if(decision==="completed"){
    const approved=`FROM json_each(?) e JOIN payments p ON p.id=json_extract(e.value,'$.id')
      WHERE p.payment_status='completed' AND p.approved_by=? AND EXISTS(
        SELECT 1 FROM erp_audit_logs l WHERE l.actor_staff_id=p.approved_by AND l.action='payment.completed'
        AND l.module='payments' AND l.entity_type='payment' AND l.entity_id=CAST(p.id AS TEXT)
        AND json_extract(l.after_json,'$.approval_operation')=?)`;
    // Match Daily Collection reversals on installations with stored balances.
    // Sum invoice allocations in paisa. Surplus cash stays outside this invoice.
    const allocation=balances?"COALESCE(applied_amount,amount)":"amount";
    const applied=`(${balances?"ROUND(COALESCE(invoices.advance_applied,0)*100)+":""}
      (SELECT COALESCE(SUM(ROUND((${allocation}+COALESCE(discount_amount,0))*100)),0)
       FROM payments WHERE invoice_id=invoices.id AND customer_id=invoices.customer_id AND payment_status='completed'))`;
    statements.push(db.prepare(`WITH totals AS MATERIALIZED (
        SELECT id,${applied} AS settled FROM invoices WHERE id IN (SELECT p.invoice_id ${approved})
      ) UPDATE invoices SET
        ${balances?"paid_amount=totals.settled/100.0,due_amount=MAX(0,ROUND(invoices.amount*100)-totals.settled)/100.0,":""}
        status=CASE WHEN totals.settled>=ROUND(invoices.amount*100) THEN 'paid'
          WHEN totals.settled>0 THEN 'partial' ELSE 'unpaid' END,
        paid_date=CASE WHEN totals.settled>=ROUND(invoices.amount*100) THEN COALESCE(invoices.paid_date,datetime('now')) ELSE NULL END
      FROM totals WHERE totals.id=invoices.id`).bind(expected,reviewer,operation));
    statements.push(db.prepare(`INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,
        reference_type,reference_id,description,created_by)
      SELECT json_extract(e.value,'$.account'),'in',p.amount+COALESCE(p.advance_amount,0),'BDT',
        'customer_payment','payment',CAST(p.id AS TEXT),'Approved customer payment via '||p.payment_method,p.approved_by
      ${approved}`).bind(expected,reviewer,operation));
  }
  if(ownIds.length)statements.push(db.prepare(`DELETE FROM daily_collection_review_context
    WHERE singleton=1 AND reviewer_id=? AND payment_ids=?`).bind(reviewer,contextIds));
  return statements;
}

export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session || !hasPermission(session,"payments.approve") || !hasPermission(session,"payment.approve_settlement")) return Response.json({success:false,error:"Payment approval permission required"},{status:403});
  const {results}=await env.DB.prepare(
    "SELECT p.id,p.invoice_id,p.customer_id,(p.amount+p.advance_amount) AS amount,p.advance_amount,p.payment_method,p.transaction_id,p.reference,p.payment_date,p.entry_by,p.received_by,EXISTS(SELECT 1 FROM payment_settlements s WHERE s.payment_id=p.id) AS settlement,"+
    "c.name AS customer_name,i.invoice_number FROM payments p "+
    "LEFT JOIN customers c ON c.id=p.customer_id LEFT JOIN invoices i ON i.id=p.invoice_id "+
    "WHERE p.payment_status='pending' AND "+PAYMENT_REVIEW_SCOPE_SQL+" ORDER BY p.payment_date ASC,p.id ASC LIMIT 100"
  ).bind(...paymentReviewScopeArgs(session)).all<PendingPayment>();
  const scoped=results.map(p=>{
    const own=isOwn(p,session.staffId);
    return {...p,can_review:!own||(!p.settlement&&canApproveOwn(p,session)),can_reject:!own};
  });
  return Response.json({success:true,data:scoped},{headers:{"Cache-Control":"no-store"}});
}

export async function action({context,request}:ActionFunctionArgs) {
  if(request.method!=="POST") return Response.json({success:false,error:"Method not allowed"},{status:405});
  if(!isSameOrigin(request))return Response.json({success:false,error:"Same-origin request required"},{status:403});
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session || !hasPermission(session,"payments.approve")) return Response.json({success:false,error:"Payment approval permission required"},{status:403});
  if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json")) return Response.json({success:false,error:"JSON request body required"},{status:415});
  let body:unknown;
  try { body=await request.json(); } catch { return Response.json({success:false,error:"Malformed JSON"},{status:400}); }
  if(!body || typeof body!=="object" || Array.isArray(body)) return Response.json({success:false,error:"Invalid request body"},{status:400});
  const input=body as Record<string,unknown>;
  const reason=typeof input.reason==="string"?input.reason.trim():"";
  const withdrawing=input.decision==="withdraw";
  const choosing=input.finance_account_id!==undefined;
  if((input.decision==="reject"||withdrawing||choosing)&&(!reason||reason.length>500))
    return Response.json({success:false,error:"A rejection reason of 1 to 500 characters is required."},{status:400});
  const rawIds=Array.isArray(input.payment_ids)?input.payment_ids:null;
  // Route assigned unmatched receipts through the canonical engine. Keep
  // ordinary legacy bulk approval atomic; do not partially approve a mixed batch.
  const candidateIds=rawIds?rawIds.map(Number):[Number(input.payment_id)];
  if((withdrawing||choosing)&&(candidateIds.length!==1||!input.expected||
      (choosing&&(input.decision!=="approve"||!Number.isSafeInteger(input.finance_account_id)||Number(input.finance_account_id)<=0))))
    return Response.json({success:false,error:"Confirm one pending payment and its current details."},{status:400});
  if((withdrawing||choosing)&&(!hasPermission(session,"payments.view")||
      !hasPermission(session,withdrawing?"payments.refund":"payments.ledger.view")||
      !["admin","super_admin"].includes(session.role)))
    return Response.json({success:false,error:"ISP administrator permission required."},{status:403});
  if(candidateIds.length>0&&candidateIds.length<=100&&candidateIds.every(id=>Number.isSafeInteger(id)&&id>0)){
    const assigned=await env.DB.prepare("SELECT DISTINCT p.id FROM payments p JOIN payment_reference_registry r ON r.source_type='payment' AND r.source_id=p.transaction_id JOIN unmatched_payments u ON lower(trim(u.transaction_reference))=r.normalized_reference WHERE p.id IN ("+candidateIds.map(()=>"?").join(",")+") AND u.status='assigned_pending' AND u.assigned_customer_id=p.customer_id AND u.assigned_invoice_id=p.invoice_id").bind(...candidateIds).all<{id:number}>();
    if(assigned.results.length){
      if(choosing||withdrawing)return conflict("Use settlement review for an assigned payment.");
      if(candidateIds.length!==1)return Response.json({success:false,error:"Approve assigned unmatched receipts individually; no payments changed."},{status:409});
      if(input.decision!=="approve")return Response.json({success:false,error:"Assigned unmatched receipt requires settlement review for rejection."},{status:409});
      try{
        const pending=await scopedPendingPayment(env.DB,candidateIds[0],session);
        if(!pending)return Response.json({success:false,error:"Payment unavailable in assigned scope"},{status:403});
        const result=await PaymentSettlementEngine.executeFinalSettlement(guardStaffSettlement(env.DB,session,candidateIds[0],pending.customer_id),candidateIds[0],session);
        return Response.json({success:true,message:"Payment approved; router renewal requires authenticated ACK.",...result},{headers:{"Cache-Control":"no-store"}});
      }catch(error){
        if(error instanceof SettlementError)return Response.json({success:false,error:error.message},{status:error.status});
        return Response.json({success:false,error:"Settlement could not be confirmed; review payment state before retrying"},{status:503});
      }
    }
  }

  const ids=candidateIds;
  const decision=input.decision==="approve"?"completed":input.decision==="reject"||withdrawing?"rejected":null;
  if(!decision||ids.length<1||ids.length>100||ids.some(id=>!Number.isSafeInteger(id)||id<=0)||new Set(ids).size!==ids.length)
    return Response.json({success:false,error:"Select between 1 and 100 unique valid payments and a decision."},{status:400});
  try{
    const {results:rows}=await env.DB.prepare(`SELECT id,invoice_id,customer_id,entry_by,received_by,
      amount,COALESCE(advance_amount,0) AS advance_amount,COALESCE(discount_amount,0) AS discount_amount,
      payment_method,payment_status,transaction_id,payment_date,
      EXISTS(SELECT 1 FROM payment_settlements ps WHERE ps.payment_id=payments.id) AS settlement
      FROM payments WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)).all<PendingPayment>();
    if(rows.length!==ids.length)
      return Response.json({success:false,error:"Payment unavailable"},{status:rawIds?409:404});
    for(const customerId of new Set(rows.map(p=>p.customer_id))){
      if(!await paymentReviewAllowed(env.DB,customerId,session))
        return Response.json({success:false,error:"Payment outside assigned Branch / POP"},{status:403});
    }
    if(rows.some(p=>p.payment_status!=="pending"))
      return Response.json({success:false,error:"One or more selected payments are no longer pending. Refresh and select again."},{status:409});
    if(input.expected!==undefined&&(rows.length!==1||!matchesPendingEntry(rows[0],input.expected)))
      return conflict("Payment changed. Refresh and review the new details.");
    if(withdrawing){
      const guard=await manualReviewGuard(env,session);
      if(!guard||rows[0].settlement||rows[0].entry_by!==session.staffId)
        return Response.json({success:false,error:"Only your own pending manual bill can be withdrawn."},{status:403});
      return await withdraw(env.DB,rows[0],session,guard,reason);
    }
    const own=rows.filter(p=>isOwn(p,session.staffId));
    if(own.length&&(decision!=="completed"||own.some(p=>p.settlement||!canApproveOwn(p,session))))
      return Response.json({success:false,error:"Another approver must review this collection."},{status:403});
    const accounts=new Map<string,number>();
    let allocation:Allocation|undefined;
    if(decision==="completed"){
      for(const method of new Set(rows.map(p=>p.payment_method.toLowerCase()))){
        const account=await env.DB.prepare("SELECT id FROM finance_accounts WHERE account_name=? COLLATE NOCASE AND status='active'")
          .bind(method).first<{id:number}>();
        if(account&&choosing)return conflict("The payment method now has an active account. Refresh and review.");
        if(!account){
          const message="No active finance account for "+method+".";
          if(rows.length!==1)return conflict(message+" Review this payment separately.");
          if(rows[0].settlement||!hasPermission(session,"payments.view")||!hasPermission(session,"payments.ledger.view"))
            return conflict(message);
          const guard=await manualReviewGuard(env,session);
          if(!guard||!await env.DB.prepare(`SELECT 1 FROM payments p WHERE p.id=? AND ${guard.sql}`)
            .bind(rows[0].id,...guard.args).first())return conflict(message);
          const options=await env.DB.prepare(`SELECT id,account_name FROM finance_accounts
            WHERE ${generalAccount} ORDER BY account_name,id LIMIT 100`).all<AccountChoice>();
          const selected=options.results.find(a=>a.id===input.finance_account_id);
          if(!selected)return Response.json({success:false,error:message,accounts:options.results},
            {status:409,headers:{"Cache-Control":"private, no-store"}});
          allocation={guard,account:selected};
          accounts.set(method,selected.id);
          continue;
        }
        accounts.set(method,account.id);
      }
    }
    let balances=false;
    if(decision==="completed"){
      const [invoiceInfo,paymentInfo]=await Promise.all([
        env.DB.prepare("PRAGMA table_info(invoices)").all<{name:string}>(),
        env.DB.prepare("PRAGMA table_info(payments)").all<{name:string}>()
      ]);
      balances=["paid_amount","due_amount","advance_applied"].every(name=>invoiceInfo.results.some(c=>c.name===name)) &&
        paymentInfo.results.some(c=>c.name==="applied_amount");
    }
    const statements=reviewStatements(env.DB,rows,session,decision,!!rawIds,reason.slice(0,500),accounts,own.map(p=>p.id),balances,allocation);
    const results=await env.DB.batch(statements);
    if(Number(results[own.length?1:0]?.meta?.changes)!==ids.length)
      return Response.json({success:false,error:"Selected payments changed. Refresh and retry."},{status:409});
    return Response.json({success:true,message:(rawIds?ids.length+" selected payment(s) ":"Payment ")+(decision==="completed"?"approved":"rejected")},{headers:{"Cache-Control":"no-store"}});
  }catch(error){
    if(error instanceof Response)return error;
    if(/NOT NULL constraint failed: erp_audit_logs\.action|outside assigned Branch|cannot approve or reject their own payment/i.test(String(error)))
      return Response.json({success:false,error:"Payment details or review access changed. No changes were committed. Refresh and retry."},{status:409});
    return Response.json({success:false,error:"Payment decision could not be saved. Check the ledger before retrying."},{status:500});
  }
}
