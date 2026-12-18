import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import {getPaymentSettlementScope,PaymentSettlementEngine,SettlementError} from "../lib/payment-settlement.server";
import {ensureInvoiceAccountingSchema,invoiceAccountingSql,readInvoiceAccounting} from "../lib/payment-invoice-accounting.server";

type ApprovalPayment={id:number;invoice_id:number;customer_id:number;entry_by:number|null;received_by:number|null;amount:number;advance_amount:number;discount_amount:number;payment_method:string;payment_status:string};
type AccountingCapabilities=Awaited<ReturnType<typeof ensureInvoiceAccountingSchema>>;
const isOwnCollection=(payment:{entry_by:number|null;received_by:number|null},actor:number)=>
  payment.entry_by!==null&&Number(payment.entry_by)===actor||payment.received_by!==null&&Number(payment.received_by)===actor;

function approvalStatements(db:D1Database,rows:ApprovalPayment[],decision:"completed"|"rejected",actor:number,reason:string,bulk:boolean,accounts:Map<string,number>,capabilities:AccountingCapabilities,selfReview:boolean){
  const operation=crypto.randomUUID(),count=rows.length;
  const snapshots=JSON.stringify(rows.map(p=>({...p,account_id:accounts.get(p.payment_method.toLowerCase())??null})));
  const advance=capabilities.advanceAmount?"COALESCE(p.advance_amount,0)":"0";
  const receiptCash="(CAST(ROUND(p.amount*100) AS INTEGER)+CAST(ROUND("+advance+"*100) AS INTEGER))/100.0";
  const invoice=invoiceAccountingSql("i",capabilities),projection=invoiceAccountingSql("invoices",capabilities);
  const snapshotKeys=["invoice_id","customer_id","amount","payment_method","entry_by","received_by"];
  const exact=snapshotKeys.map(key=>"p."+key+" IS json_extract(expected.value,'$."+key+"')").join(" AND ")+
    " AND "+advance+" IS json_extract(expected.value,'$.advance_amount') AND COALESCE(p.discount_amount,0) IS json_extract(expected.value,'$.discount_amount')";
  const financial=decision==="completed"?" AND EXISTS(SELECT 1 FROM invoices i WHERE i.id=p.invoice_id AND i.customer_id=p.customer_id AND i.archived_at IS NULL AND i.status<>'cancelled' AND ("+invoice.guard+"))"+
    " AND EXISTS(SELECT 1 FROM finance_accounts account WHERE account.id=json_extract(expected.value,'$.account_id') AND account.account_name=p.payment_method COLLATE NOCASE AND account.status='active')"+
    " AND NOT EXISTS(SELECT 1 FROM finance_ledger_entries old WHERE old.reference_type='payment' AND old.reference_id=CAST(p.id AS TEXT) AND old.entry_type='customer_payment')":"";
  // Materialize the whole selection before updating any status. A concurrent
  // financial edit or one inconsistent invoice refuses every selected payment.
  const statements=[
    db.prepare("WITH eligible AS MATERIALIZED (SELECT p.id FROM payments p JOIN json_each(?) expected ON p.id=json_extract(expected.value,'$.id') WHERE p.payment_status='pending' AND (?=1 OR ((p.entry_by IS NULL OR p.entry_by<>?) AND (p.received_by IS NULL OR p.received_by<>?))) AND "+exact+financial+") "+
      "UPDATE payments SET payment_status=?,approved_by=?,approved_at=datetime('now')"+(decision==="completed"&&capabilities.appliedAmount?",applied_amount=amount":"")+
      " WHERE id IN (SELECT id FROM eligible) AND (SELECT COUNT(*) FROM eligible)=?")
      .bind(snapshots,selfReview?1:0,actor,actor,decision,actor,count),
    // action is NOT NULL in the existing audit schema. A failed or partial
    // transition aborts the batch; a unique operation receipt fences later work.
    db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) "+
      "SELECT ?,CASE WHEN changes()=? THEN ? ELSE NULL END,'payments','payment',CAST(json_extract(expected.value,'$.id') AS TEXT),json_set(?,'$.finance_account_id',json_extract(expected.value,'$.account_id'),'$.self_approval',CASE WHEN json_extract(expected.value,'$.entry_by')=? OR json_extract(expected.value,'$.received_by')=? THEN 1 ELSE 0 END) FROM json_each(?) expected")
      .bind(actor,count,"payment."+decision,JSON.stringify({decision,batch:bulk,selected_count:count,reason:reason||null,approval_operation:operation}),actor,actor,snapshots)
  ];
  const admitted="EXISTS(SELECT 1 FROM erp_audit_logs receipt WHERE receipt.actor_staff_id=? AND receipt.action=? AND receipt.module='payments' AND receipt.entity_type='payment' AND receipt.entity_id=CAST(p.id AS TEXT) AND json_extract(receipt.after_json,'$.approval_operation')=?)";
  if(decision==="completed"){
    for(const invoiceId of [...new Set(rows.map(p=>p.invoice_id))]){
      statements.push(db.prepare("UPDATE invoices SET "+projection.assignments+",status="+projection.statusSql+",paid_date="+projection.paidDateSql+
        " WHERE id=? AND EXISTS(SELECT 1 FROM payments p WHERE p.invoice_id=invoices.id AND p.customer_id=invoices.customer_id AND p.payment_status='completed' AND p.approved_by=? AND "+admitted+")")
        .bind(invoiceId,actor,actor,"payment.completed",operation));
    }
    for(const p of rows){
      statements.push(db.prepare("INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by) "+
        "SELECT ?,'in',"+receiptCash+",'BDT','customer_payment','payment',CAST(p.id AS TEXT),?,? FROM payments p WHERE p.id=? AND p.payment_status='completed' AND p.approved_by=? AND "+admitted+
        " AND NOT EXISTS(SELECT 1 FROM finance_ledger_entries old WHERE old.reference_type='payment' AND old.reference_id=CAST(p.id AS TEXT) AND old.entry_type='customer_payment')")
        .bind(accounts.get(p.payment_method.toLowerCase()),"Approved customer payment via "+p.payment_method,actor,p.id,actor,actor,"payment.completed",operation));
    }
  }
  if(selfReview){
    // Exact selected IDs only, in the same all-or-nothing D1 batch. No persistent bypass.
    const reviewIds=JSON.stringify(rows.filter(p=>isOwnCollection(p,actor)).map(p=>p.id));
    statements.unshift(db.prepare("INSERT INTO daily_collection_review_context(singleton,reviewer_id,payment_ids) VALUES(1,?,?)").bind(actor,reviewIds));
    statements.push(db.prepare("DELETE FROM daily_collection_review_context WHERE singleton=1 AND reviewer_id=? AND payment_ids=?").bind(actor,reviewIds));
  }
  return statements;
}

export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session || !hasPermission(session,"payments.approve") || !hasPermission(session,"payment.approve_settlement")) return Response.json({success:false,error:"Payment approval permission required"},{status:403});
  const {results}=await env.DB.prepare(
    "SELECT p.id,p.invoice_id,p.customer_id,(p.amount+p.advance_amount) AS amount,p.advance_amount,p.payment_method,p.transaction_id,p.reference,p.payment_date,p.entry_by,p.received_by,"+
    "c.name AS customer_name,i.invoice_number FROM payments p "+
    "LEFT JOIN customers c ON c.id=p.customer_id LEFT JOIN invoices i ON i.id=p.invoice_id "+
    "WHERE p.payment_status='pending' ORDER BY p.payment_date ASC,p.id ASC LIMIT 100"
  ).all();
  // Historical approval endpoint remains active, but must not leak other branches.
  const scoped=[];
  for(const p of results){
    const scope=await getPaymentSettlementScope(env.DB,Number(p.customer_id),session);
    if(scope.allowed)scoped.push(p);
  }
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
  const rawIds=Array.isArray(input.payment_ids)?input.payment_ids:null;
  // Route assigned unmatched receipts through the canonical engine. Keep
  // ordinary legacy bulk approval atomic; do not partially approve a mixed batch.
  const candidateIds=rawIds?rawIds.map(Number):[Number(input.payment_id)];
  if(candidateIds.length>0&&candidateIds.length<=100&&candidateIds.every(id=>Number.isSafeInteger(id)&&id>0)){
    const assigned=await env.DB.prepare("SELECT DISTINCT p.id FROM payments p JOIN payment_reference_registry r ON r.source_type='payment' AND r.source_id=p.transaction_id JOIN unmatched_payments u ON lower(trim(u.transaction_reference))=r.normalized_reference WHERE p.id IN ("+candidateIds.map(()=>"?").join(",")+") AND u.status='assigned_pending' AND u.assigned_customer_id=p.customer_id AND u.assigned_invoice_id=p.invoice_id").bind(...candidateIds).all<{id:number}>();
    if(assigned.results.length){
      if(candidateIds.length!==1)return Response.json({success:false,error:"Approve assigned unmatched receipts individually; no payments changed."},{status:409});
      if(input.decision!=="approve")return Response.json({success:false,error:"Assigned unmatched receipt requires settlement review for rejection."},{status:409});
      try{
        const result=await PaymentSettlementEngine.executeFinalSettlement(env.DB,candidateIds[0],session);
        return Response.json({success:true,message:"Payment approved; router renewal requires authenticated ACK.",...result},{headers:{"Cache-Control":"no-store"}});
      }catch(error){
        if(error instanceof SettlementError)return Response.json({success:false,error:error.message},{status:error.status});
        return Response.json({success:false,error:"Settlement could not be confirmed; review payment state before retrying"},{status:503});
      }
    }
  }

  const ids=rawIds?rawIds.map(Number):[Number(input.payment_id)];
  const decision=input.decision==="approve"?"completed":input.decision==="reject"?"rejected":null;
  if(ids.length<1||ids.length>100||ids.some(id=>!Number.isSafeInteger(id)||id<=0)||new Set(ids).size!==ids.length)
    return Response.json({success:false,error:rawIds?"Select between 1 and 100 unique valid payments":"Valid payment_id and decision are required"},{status:400});
  if(!decision)return Response.json({success:false,error:"Valid decision is required"},{status:400});
  const reason=typeof input.reason==="string"?input.reason.trim().slice(0,500):"";
  try {
    // Authorize the selected existing identities before schema preparation.
    // This first read deliberately does not reference optional payment columns.
    const selected=await env.DB.prepare("SELECT id,invoice_id,customer_id,entry_by,received_by,amount,COALESCE(discount_amount,0) AS discount_amount,payment_method,payment_status FROM payments WHERE id IN ("+ids.map(()=>"?").join(",")+")")
      .bind(...ids).all<Omit<ApprovalPayment,"advance_amount">>();
    if(selected.results.length!==ids.length)return Response.json({success:false,error:rawIds?"One or more selected payments are unavailable":"Payment not found"},{status:rawIds?409:404});
    if(selected.results.some(p=>p.payment_status!=="pending"))
      return Response.json({success:false,error:"One or more selected payments are no longer pending. Refresh and select again."},{status:409});
    // Preserve Branch/POP and independent review except the owner-approved ordinary collection exception.
    for(const p of selected.results){
      if(!(await getPaymentSettlementScope(env.DB,p.customer_id,session)).allowed)
        return Response.json({success:false,error:"Payment outside assigned Branch / POP"},{status:403});
    }
    const selfReview=selected.results.some(p=>isOwnCollection(p,session.staffId));
    if(selfReview&&(decision!=="completed"||(session.role!=="admin"&&session.role!=="super_admin")))
      return Response.json({success:false,error:"Only Admin or Super Admin may approve their own ordinary bill collection; independent review is required for rejection."},{status:403});
    const capabilities=await ensureInvoiceAccountingSchema(env.DB);
    const advance=capabilities.advanceAmount?"COALESCE(advance_amount,0)":"0";
    const rows=await env.DB.prepare("SELECT id,invoice_id,customer_id,entry_by,received_by,amount,"+advance+" AS advance_amount,COALESCE(discount_amount,0) AS discount_amount,payment_method,payment_status FROM payments WHERE id IN ("+ids.map(()=>"?").join(",")+")")
      .bind(...ids).all<ApprovalPayment>();
    const authorized=new Map(selected.results.map(p=>[p.id,p]));
    const requiredSnapshot=["invoice_id","customer_id","entry_by","received_by","amount","discount_amount","payment_method","payment_status"] as const;
    if(rows.results.length!==selected.results.length||rows.results.some(p=>{
      const prior=authorized.get(p.id);
      return !prior||requiredSnapshot.some(key=>!Object.is(prior[key],p[key]));
    }))return Response.json({success:false,error:"Selected payments changed after authorization. Refresh and retry."},{status:409});
    const accountIds=new Map<string,number>();
    if(decision==="completed"){
      for(const p of rows.results){
        const snapshot=await readInvoiceAccounting(env.DB,p.invoice_id,p.customer_id,capabilities);
        if(!snapshot?.ready)return Response.json({success:false,error:"Invoice allocations require accounting review before approval; no payments changed."},{status:409});
      }
      for(const method of [...new Set(rows.results.map(p=>p.payment_method.toLowerCase()))]){
        const account=await env.DB.prepare("SELECT id FROM finance_accounts WHERE account_name=? COLLATE NOCASE AND status='active'").bind(method).first<{id:number}>();
        if(!account)return Response.json({success:false,error:"Create an active Finance Account for payment method: "+method},{status:409});
        accountIds.set(method,account.id);
      }
    }
    const statements=approvalStatements(env.DB,rows.results,decision,session.staffId,reason,Boolean(rawIds),accountIds,capabilities,selfReview);
    const results=await env.DB.batch(statements);
    if(Number(results[selfReview?1:0]?.meta?.changes||0)!==ids.length)
      return Response.json({success:false,error:"Selected payments changed before approval. Refresh and retry."},{status:409});
    return Response.json({success:true,message:rawIds?ids.length+" selected payment(s) "+(decision==="completed"?"approved":"rejected"):decision==="completed"?"Payment approved":"Payment rejected"},{headers:{"Cache-Control":"no-store"}});
  }catch(error){
    // The required audit action makes an unsuccessful transition abort its entire
    // D1 batch, rather than letting a previously completed row satisfy later work.
    if(/NOT NULL constraint failed: erp_audit_logs\.action/i.test(String(error)))
      return Response.json({success:false,error:"Payment or invoice changed before approval; no batch changes were committed. Refresh and retry."},{status:409});
    return Response.json({success:false,error:"Payment decision could not be saved; review the existing ledger before retrying."},{status:500});
  }
}
