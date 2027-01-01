import { paymentReceipt } from "../../src/core/idempotency";
import { requireLicensedAction } from "../lib/commercial-license.server";
import { normalizeReferencedMonths } from "../lib/payment-referenced-months";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { manualReviewGuard, matchesPendingEntry } from "../lib/payment-review-scope.server";
import { paymentStaffDirectorySql, PAYMENT_STAFF_SCOPE_SQL } from "../lib/payment-staff.server";

const PAGE_SIZE = 25;
const METHODS = new Set(["cash", "bank", "bank_transfer", "bkash", "nagad", "rocket", "sslcommerz", "manual_send_money", "other"]);

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session || !hasPermission(session, "payments.view")) return Response.json({success:false,error:"Payment view permission required"},{status:session ? 403 : 401});
  const db = env.DB;
  const url = new URL(request.url);
  const rawPage = url.searchParams.get("page") || "1";
  const page = Math.max(1, Number.parseInt(rawPage, 10) || 1);
  const from = (url.searchParams.get("from") || "").slice(0, 10);
  const to = (url.searchParams.get("to") || "").slice(0, 10);
  const method = (url.searchParams.get("method") || "").toLowerCase();
  const q = (url.searchParams.get("q") || "").trim().slice(0, 80);
  const adminScope = session.role === "admin" || session.role === "super_admin";
  const scopeSql = adminScope ? "" : " AND " + STAFF_CUSTOMER_SCOPE_SQL;
  const scopeArgs = adminScope ? [] : [session.staffId];
 // Collection search deliberately avoids loading the full client roster, network,
 // payment counts, styling settings, and unrelated dashboard data.
 if(url.searchParams.get("view")==="collection-customers"){
   if(!hasPermission(session,"customers.view")||(!hasPermission(session,"payments.create")&&!hasPermission(session,"payments.unmatched.assign")))throw new Response("Customer lookup permission required",{status:403});
   const term=(url.searchParams.get("q")||"").trim().slice(0,80);
   if(term.length<2)return Response.json({success:true,data:[]},{headers:{"Cache-Control":"private, no-store"}});
   const pattern="%"+term+"%";
   const {results}=await db.prepare(`SELECT c.id,c.client_code,c.name,c.username,c.phone,c.mobile_number,c.expire_date,p.name AS package_name
     FROM customers c LEFT JOIN packages p ON p.id=c.package_id WHERE c.archived_at IS NULL
     AND (c.client_code LIKE ? OR c.username LIKE ? OR c.name LIKE ? OR c.phone LIKE ? OR c.mobile_number LIKE ?) ${adminScope?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL}
     ORDER BY CASE WHEN lower(c.client_code)=lower(?) OR lower(c.username)=lower(?) THEN 0 ELSE 1 END,c.name,c.id LIMIT 12`).bind(pattern,pattern,pattern,pattern,pattern,...scopeArgs,term,term).all();
   return Response.json({success:true,data:results},{headers:{"Cache-Control":"private, no-store"}});
 }
 if(url.searchParams.get("view")==="transfer-invoices"){
   const initialCustomerId=Number(url.searchParams.get("customer_id"));
   if(!Number.isSafeInteger(initialCustomerId)||initialCustomerId<1)throw new Response("Customer unavailable",{status:404});
   if(!hasPermission(session,"payments.unmatched.assign")||!adminScope)throw new Response("Transfer permission required",{status:403});
   const {results:invoices}=await db.prepare(`SELECT i.id,i.customer_id,i.invoice_number,i.amount,i.status,COALESCE(i.billing_period,substr(i.issue_date,1,7)) AS billing_period,
    COALESCE((SELECT SUM(p.amount+p.discount_amount) FROM payments p WHERE p.invoice_id=i.id AND p.payment_status IN ('completed','pending')),0) AS received
    FROM invoices i JOIN customers c ON c.id=i.customer_id AND c.archived_at IS NULL WHERE i.customer_id=? AND i.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue') ORDER BY i.due_date,i.id LIMIT 100`).bind(initialCustomerId).all();
   return Response.json({customer_id:initialCustomerId,invoices},{headers:{"Cache-Control":"private, no-store"}});
 }
  const where: string[] = adminScope ? [] : [STAFF_CUSTOMER_SCOPE_SQL];
  const args: (string | number)[] = [...scopeArgs];
  if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) { where.push("date(p.payment_date) >= date(?)"); args.push(from); }
  if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) { where.push("date(p.payment_date) <= date(?)"); args.push(to); }
  if (METHODS.has(method)) { where.push("lower(p.payment_method) = ?"); args.push(method); }
  if (q) {
    where.push("(c.name LIKE ? OR c.phone LIKE ? OR i.invoice_number LIKE ? OR p.reference LIKE ? OR p.transaction_id LIKE ?)");
    args.push(...Array(5).fill("%" + q + "%"));
  }
  const clause = where.length ? "WHERE " + where.join(" AND ") : "";
  const count = await db.prepare(`SELECT COUNT(*) AS total FROM payments p LEFT JOIN customers c ON c.id=p.customer_id LEFT JOIN invoices i ON i.id=p.invoice_id ${clause}`).bind(...args).first<{total:number}>();
  const total = Number(count?.total || 0);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const current = Math.min(page, pages);
  const { results } = await db.prepare(`
    SELECT p.id,p.invoice_id,p.customer_id,(p.amount+p.advance_amount) AS amount,p.advance_amount,p.payment_method,p.transaction_id,p.reference,
      p.payment_date,p.payment_status,p.notes,p.discount_amount,p.created_at,
      c.name AS customer_name,c.phone AS customer_phone,i.invoice_number,
      eb.name AS entry_by_name,rb.name AS received_by_name,ab.name AS approved_by_name
    FROM payments p
    LEFT JOIN customers c ON c.id=p.customer_id
    LEFT JOIN invoices i ON i.id=p.invoice_id
    LEFT JOIN staff eb ON eb.id=p.entry_by
    LEFT JOIN staff rb ON rb.id=p.received_by
    LEFT JOIN staff ab ON ab.id=p.approved_by
    ${clause}
    ORDER BY p.payment_date DESC,p.id DESC LIMIT ? OFFSET ?
  `).bind(...args, PAGE_SIZE, (current - 1) * PAGE_SIZE).all();
  const summary = await db.prepare(`
    SELECT COUNT(*) AS transactions, COALESCE(SUM(p.amount+p.advance_amount),0) AS collected
    FROM payments p LEFT JOIN customers c ON c.id=p.customer_id
    WHERE p.payment_status='completed' AND date(p.payment_date)=date('now','+6 hours') ${scopeSql}
  `).bind(...scopeArgs).first();
  const { results: invoices } = await db.prepare(`
    SELECT i.id,i.invoice_number,i.amount,i.status,c.name AS customer_name,c.phone AS customer_phone,
      COALESCE((SELECT SUM(p.amount+p.discount_amount) FROM payments p WHERE p.invoice_id=i.id AND p.payment_status IN ('completed','pending')),0) AS received
    FROM invoices i JOIN customers c ON c.id=i.customer_id
    WHERE i.archived_at IS NULL AND c.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue') ${scopeSql}
    ORDER BY i.due_date ASC,i.id DESC LIMIT 500
  `).bind(...scopeArgs).all();
  const staffStatement = db.prepare(paymentStaffDirectorySql(adminScope));
  const {results:staff} = await staffStatement.bind(...scopeArgs).all();
  return Response.json({ payments: results, invoices, staff, summary, total, page: current, pages, from, to, method, q }, {headers:{"Cache-Control":"no-store"}});
}

export async function action({ context, request }: ActionFunctionArgs) {
  const editStartedAt=Date.now();
  const licenseBlock = await requireLicensedAction(context.cloudflare.env,request);
  if (licenseBlock) return licenseBlock;
  if (request.method !== "POST") return Response.json({ success:false,error:"Method not allowed" }, { status:405 });
  if (!isSameOrigin(request)) return Response.json({success:false,error:"Same-origin request required"},{status:403});
  // The Worker has already checked the page/action ceiling, but license
  // and route-specific authorization must succeed before an "authorized"
  // audit record or any payment mutation. Never authorize from request data.
  const trusted=context as {verificationRequest?:Request;paymentAuthorizationAudit?:(staffId:number)=>Promise<void>};
  const auditAuthorization=async(staffId:number)=>{
    if(trusted.paymentAuthorizationAudit)await trusted.paymentAuthorizationAudit(staffId);
    else if(trusted.verificationRequest)throw new Response("Payment authorization audit unavailable",{status:503});
  };
  if(request.url.includes("?")&&new URL(request.url).searchParams.get("view")==="webhook-transfer"){
 const env=context.cloudflare.env as AuthEnv;
 const a=await getStaffSession(env,request);
 if(!a||a.role!=="super_admin"||!hasPermission(a,"payments.view")||!hasPermission(a,"payments.unmatched.view")||!hasPermission(a,"payments.unmatched.assign")||!hasPermission(a,"payment.approve_settlement"))return Response.json({ok:false,note:"Transfer permission required"},{status:403});
 const form=await request.clone().formData().catch(()=>null);
 if(form?.get("intent")!=="webhook_approve")return Response.json({ok:false,note:"Invalid transfer"},{status:400});
 await auditAuthorization(a.staffId);
 try{const {mutateSuite}=await import("../lib/payments-suite-control.server");return Response.json(await mutateSuite(env,request),{headers:{"Cache-Control":"no-store"}});}
 catch(e){return Response.json({ok:false,note:e instanceof Response?await e.text():"Verification unavailable; no bill posting confirmed"},{status:e instanceof Response?e.status:503});}
  }
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) {
    return Response.json({ success:false,error:"JSON request body required" }, { status:415 });
  }
  let body: unknown;
  try { body = await request.json(); } catch { return Response.json({success:false,error:"Malformed JSON"},{status:400}); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({success:false,error:"Invalid request body"},{status:400});
  const input = body as Record<string,unknown>;
  const env = context.cloudflare.env as AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) return Response.json({success:false,error:"Staff login required"},{status:401});
  const adminScope = session.role === "admin" || session.role === "super_admin";
  const scopeSql = adminScope ? "" : " AND " + STAFF_CUSTOMER_SCOPE_SQL;
  const scopeArgs = adminScope ? [] : [session.staffId];
  const receiverAllowed = async (staffId: number) => Boolean(await env.DB.prepare(`
    SELECT s.id FROM staff s WHERE s.id=? AND s.is_active=1 ${adminScope ? "" : "AND "+PAYMENT_STAFF_SCOPE_SQL}
  `).bind(staffId, ...scopeArgs).first());
  if(input.intent==="update"){
    const paymentId=Number(input.payment_id);
    if(!Number.isSafeInteger(paymentId)||paymentId<=0)return Response.json({success:false,error:"Invalid payment"},{status:400});
    const financial=["amount","discount_amount","payment_method","payment_date","advance_amount"].some(key=>input[key]!==undefined);
    if(financial&&(!hasPermission(session,"payments.create")||!hasPermission(session,"payments.entry.edit")||!hasPermission(session,"payments.view")))
      return Response.json({success:false,error:"Payment edit permission required"},{status:403});
    const extra=financial?",p.customer_id,p.entry_by,p.advance_amount,p.applied_amount,p.transaction_id":"";
    const old=await env.DB.prepare("SELECT p.id,p.invoice_id,p.amount,p.discount_amount,p.payment_method,p.reference,p.notes,p.payment_date,p.received_by,p.payment_status"+extra+" FROM payments p LEFT JOIN customers c ON c.id=p.customer_id WHERE p.id=?" + scopeSql).bind(paymentId, ...scopeArgs).first<any>();
    if(!old)return Response.json({success:false,error:"Payment not found"},{status:404});
    const stale=()=>Response.json({success:false,error:"Pending payment changed or unavailable. Refresh before editing."},{status:409});
    let guardSql="",guardArgs:unknown[]=[];
    const updates:Array<[string,unknown,unknown]>=[];
    if(typeof input.notes==="string"&&input.notes.trim().slice(0,500)!==(old.notes||"")){if(!hasPermission(session,"payments.remarks.edit"))return Response.json({success:false,error:"Remarks edit permission required"},{status:403});updates.push(["notes",old.notes||null,input.notes.trim().slice(0,500)||null]);}
    if(input.received_by!==undefined){
      if(!hasPermission(session,"payments.assign_receiver"))return Response.json({success:false,error:"Receiver edit permission required"},{status:403});
      const raw=input.received_by;
      const next=raw===""||raw===null?null:Number(raw);
      if(next!==null&&((typeof raw!=="number"&&typeof raw!=="string")||!/^[1-9]\d*$/.test(String(raw))||!Number.isSafeInteger(next)))
        return Response.json({success:false,error:"Invalid receiver"},{status:400});
      if(next!==old.received_by){
        if(next!==null&&!await receiverAllowed(next))return Response.json({success:false,error:"Receiving staff member not found in assigned scope"},{status:404});
        updates.push(["received_by",old.received_by,next]);
      }
    }
    if(input.reference!==undefined){
      if(!hasPermission(session,"payments.entry.edit"))return Response.json({success:false,error:"Payment edit permission required"},{status:403});
      const reference=String(input.reference||"").trim().slice(0,100)||null;
      if(reference!==(old.reference||null))updates.push(["reference",old.reference??null,reference]);
    }
    if(financial){
      if(old.payment_status!=="pending")return stale();
      const guard=await manualReviewGuard(env,session,editStartedAt);
      if(!guard)return Response.json({success:false,error:"Payment edit permission required"},{status:403});
      if(!matchesPendingEntry(old,input.expected))return stale();
      if(input.received_by!==undefined||input.reference!==undefined)
        return Response.json({success:false,error:"Edit the receiver or reference separately."},{status:400});
      const amount=input.amount===undefined?old.amount:input.amount;
      const advance=input.advance_amount===undefined?old.advance_amount:input.advance_amount;
      const discount=input.discount_amount===undefined?old.discount_amount:input.discount_amount;
      const money=(n:unknown):n is number=>typeof n==="number"&&Number.isFinite(n)&&n>=0&&n<=100000000&&Math.abs(Math.round(n*100)-n*100)<0.00001;
      if(!money(amount)||!money(advance)||!money(discount)||amount+advance<=0||amount+advance>100000000)
        return Response.json({success:false,error:"Use a positive receipt amount and up to two decimal places."},{status:400});
      if(discount!==old.discount_amount&&!hasPermission(session,"payments.discount.apply"))
        return Response.json({success:false,error:"Discount permission required"},{status:403});
      const method=input.payment_method===undefined?old.payment_method:input.payment_method;
      if(typeof method!=="string"||!METHODS.has(method))
        return Response.json({success:false,error:"Invalid payment method"},{status:400});
      const day=input.payment_date===undefined?old.payment_date:input.payment_date;
      if(day!==old.payment_date){
        const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka"}).format(new Date());
        if(typeof day!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(Date.parse(day))||
           new Date(day).toISOString().slice(0,10)!==day||day>today)
          return Response.json({success:false,error:"Choose a valid payment date no later than today."},{status:400});
        if(day<today&&!hasPermission(session,"payments.date.backdate"))
          return Response.json({success:false,error:"Backdated payments require special permission"},{status:403});
      }
      const next={amount,advance_amount:advance,discount_amount:discount,payment_method:method,payment_date:day};
      for(const [key,value] of Object.entries(next))if(old[key]!==value)updates.push([key,old[key],value]);
      if(old.applied_amount!=null&&old.applied_amount!==amount)updates.push(["applied_amount",old.applied_amount,amount]);
      // Reserve only the invoice portion. Never silently turn a correction into new credit.
      const applied=Math.round(amount*100)+Math.round(discount*100);
      guardSql=` AND EXISTS(SELECT 1 FROM payments p JOIN invoices i ON i.id=p.invoice_id
        WHERE p.id=payments.id AND p.transaction_id IS ? AND p.customer_id=? AND p.entry_by IS ? AND p.received_by IS ?
          AND p.amount=? AND p.advance_amount=? AND p.applied_amount IS ? AND p.discount_amount=?
          AND p.payment_method=? AND p.payment_date IS ? AND ${guard.sql}
          AND (ROUND(i.amount*100)-ROUND(COALESCE(i.advance_applied,0)*100)-
            COALESCE((SELECT SUM(ROUND((COALESCE(x.applied_amount,x.amount)+x.discount_amount)*100))
              FROM payments x WHERE x.invoice_id=i.id AND x.id<>p.id AND x.payment_status IN ('pending','completed')),0))
              ${advance>0?"=":">="} ?)`;
      guardArgs=[old.transaction_id,old.customer_id,old.entry_by,old.received_by,old.amount,old.advance_amount,
        old.applied_amount,old.discount_amount,old.payment_method,old.payment_date,...guard.args,applied];
    }
    if(!updates.length)return Response.json({success:true,message:"No changes to save"});
    // If another employee approved, reassigned or edited this payment, require a fresh read.
    const predicates=updates.map(([key])=>key+" IS ?").join(" AND ");
    const change=env.DB.prepare("UPDATE payments SET "+updates.map(([key])=>key+"=?").join(",")+
      " WHERE id=? AND invoice_id IS ? AND payment_status=? AND "+predicates+guardSql+
      (adminScope?"":" AND EXISTS(SELECT 1 FROM customers c WHERE c.id=payments.customer_id"+scopeSql+")"))
      .bind(...updates.map(([, ,value])=>value),paymentId,old.invoice_id,old.payment_status,...updates.map(([,value])=>value),...guardArgs,...scopeArgs);
    const history=updates.map(([key,previous,next])=>env.DB.prepare(
      "INSERT INTO payment_change_history(payment_id,field_name,old_value,new_value,changed_by) SELECT ?,?,?,?,? WHERE changes()=1"
    ).bind(paymentId,key,previous===null?null:String(previous),next===null?null:String(next),session.staffId));
    const audit=env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) SELECT ?,?,?,?,?,?,? WHERE changes()=1")
      .bind(session.staffId,"payment.updated","payments","payment",String(paymentId),JSON.stringify(Object.fromEntries(updates.map(([k,v])=>[k,v]))),JSON.stringify(Object.fromEntries(updates.map(([k,,v])=>[k,v]))));
    await auditAuthorization(session.staffId);
    try{
      const [saved]=await env.DB.batch([change,...history,audit]);
      if(!saved.meta.changes)return Response.json({success:false,error:"Check the invoice balance and refresh before editing this pending payment."},{status:409});
      return Response.json({success:true,message:"Payment details updated"},{headers:{"Cache-Control":"no-store"}});
    }catch{return Response.json({success:false,error:"Payment update or audit history could not be saved"},{status:500});}
  }
  const invoiceId = Number(input.invoice_id);
  const amount = Number(input.amount);
  const method = typeof input.payment_method === "string" ? input.payment_method.trim().toLowerCase() : "";
  const reference = typeof input.reference === "string" ? input.reference.trim().slice(0,100) : "";
  const notes = typeof input.notes === "string" ? input.notes.trim().slice(0,500) : "";
  const customerCode = typeof input.customer_code === "string" ? input.customer_code.trim().slice(0,80) : "";
  const payerName = typeof input.payer_name === "string" ? input.payer_name.trim().slice(0,120) : "";
  const payerPhone = typeof input.payer_phone === "string" ? input.payer_phone.trim().slice(0,30) : "";
  const paymentDate=typeof input.payment_date==="string"?input.payment_date.trim():new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka"}).format(new Date());
  const receiverRaw=input.received_by;
  const receiverId=receiverRaw==null||receiverRaw===""?null:Number(receiverRaw);
  const discount=Number(input.discount_amount||0);
  if (!customerCode) return Response.json({success:false,error:"Customer Code is required. PPPoE Username is not accepted as a substitute."},{status:400});
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) return Response.json({success:false,error:"Enter a valid payment amount"},{status:400});
  if (!METHODS.has(method)) return Response.json({success:false,error:"Select a valid payment method"},{status:400});
  if(!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)||Number.isNaN(Date.parse(paymentDate+"T00:00:00Z"))||new Date(paymentDate+"T00:00:00Z").toISOString().slice(0,10)!==paymentDate)return Response.json({success:false,error:"Enter a valid payment date"},{status:400});
  const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka"}).format(new Date());
  if(paymentDate>today)return Response.json({success:false,error:"Future payment dates are not allowed"},{status:400});
  if(paymentDate<today&&!hasPermission(session,"payments.date.backdate"))return Response.json({success:false,error:"Backdated payments require special permission"},{status:403});
  if(!Number.isFinite(discount)||discount<0||discount>100000000)return Response.json({success:false,error:"Enter a valid discount"},{status:400});
  if (reference && !/^[A-Za-z0-9._/-]{3,100}$/.test(reference)) return Response.json({success:false,error:"Reference must be 3-100 letters, numbers or . _ / -"},{status:400});

  if (!hasPermission(session, "payments.create")) return Response.json({success:false,error:"Payment entry permission required"},{status:403});
  const db = env.DB;
  const referencedMonths=input.referenced_months===undefined?[]:normalizeReferencedMonths(input.referenced_months);
  if(!referencedMonths)return Response.json({success:false,error:"Choose up to 12 valid referenced months."},{status:400});
  if(referencedMonths.length&&!Number.isSafeInteger(input.linked_customer_id))
    return Response.json({success:false,error:"Select the exact customer and invoice before adding referenced months."},{status:400});

  if(receiverId!==null&&(!Number.isSafeInteger(receiverId)||receiverId<=0))return Response.json({success:false,error:"Select a valid receiving staff member"},{status:400});
  if(receiverId!==null&&Number(receiverId)!==session.staffId&&!hasPermission(session,"payments.assign_receiver"))return Response.json({success:false,error:"You do not have permission to assign another receiver"},{status:403});
  if(discount>0&&!hasPermission(session,"payments.discount.apply"))return Response.json({success:false,error:"Discount permission required"},{status:403});
  if(receiverId!==null&&!await receiverAllowed(receiverId))return Response.json({success:false,error:"Receiving staff member not found in assigned scope"},{status:404});
  const customer = await db.prepare("SELECT id,client_code FROM customers WHERE lower(trim(client_code))=lower(trim(?)) AND archived_at IS NULL LIMIT 1").bind(customerCode)
    .first<{id:number;client_code:string}>();
  if (input.linked_customer_id !== undefined && (!Number.isSafeInteger(input.linked_customer_id) || !customer || Number(customer.id)!==input.linked_customer_id)) {
    return Response.json({success:false,error:"Selected customer and payment account do not match."},{status:409});
  }
  const explicitKey = request.headers.get("Idempotency-Key") ?? input.event_id ?? input.request_id ?? input.trx_id;
  const provided = explicitKey ?? (reference ? "legacy-reference:"+reference.toLowerCase() : null);
  const receiptFor=async (owner:number|null)=>{
    if(provided==null)return null;
    return paymentReceipt(env,session.staffId,owner,typeof provided==="string"?provided:"",input);
  };
  if (!customer) {
    if(input.intent==="collect_months")return Response.json({success:false,error:"Customer unavailable"},{status:404});
    const guard=await receiptFor(null);
    const replay=await guard?.replay();
    if(replay)return explicitKey==null?Response.json({success:false,error:"This transaction reference has already been recorded"},{status:409}):replay;
    if (reference) {
      const exists = await db.prepare("SELECT id FROM payment_reference_registry WHERE normalized_reference=lower(trim(?))").bind(reference).first();
      if (exists) return Response.json({success:false,error:"This transaction reference has already been recorded"},{status:409});
    }
    const receipt = "UNM-"+crypto.randomUUID().slice(0,12).toUpperCase();
    const submitted={success:true as const,unmatched:true,message:"Customer Code not found. Payment safely saved as Unmatched; no invoice was settled.",receipt_id:receipt,remaining:null};
    await auditAuthorization(session.staffId);
    try {
      await db.batch([
        ...(guard?[guard.stamp(submitted)]:[]),
        db.prepare("INSERT INTO unmatched_payments(receipt_number,entered_customer_code,payer_name,payer_phone,amount,payment_method,transaction_reference,notes,created_by) VALUES(?,?,?,?,?,?,?,?,?)")
          .bind(receipt,customerCode,payerName||null,payerPhone||null,amount,method,reference||null,notes||null,session.staffId),
        ...(reference?[db.prepare("INSERT INTO payment_reference_registry(normalized_reference,source_type,source_id) VALUES(lower(trim(?)),'unmatched_payment',?)").bind(reference,receipt)]:[]),
        db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
          .bind(session.staffId,"payment.unmatched.created","payments","unmatched_payment",receipt,JSON.stringify({customer_code:customerCode,amount,method,reference,payer_name:payerName,payer_phone:payerPhone}))
      ]);
    } catch(error) {
      const committed=await guard?.replay();if(committed)return committed;

      const message=error instanceof Error?error.message:"";
      return Response.json({success:false,error:/unique|constraint/i.test(message)?"This transaction reference has already been recorded":"Unmatched payment could not be saved"},{status:/unique|constraint/i.test(message)?409:500});
    }
    return Response.json(submitted,{status:201,headers:{"Cache-Control":"no-store"}});
  }

  if (!adminScope) {
    const allowed = await db.prepare("SELECT c.id FROM customers c WHERE c.id=? AND " + STAFF_CUSTOMER_SCOPE_SQL).bind(customer.id, session.staffId).first();
    if (!allowed) return Response.json({success:false,error:"Customer not found"},{status:404});
  }

  const guard=await receiptFor(customer.id);
  const replay=await guard?.replay();
  if(replay)return explicitKey==null?Response.json({success:false,error:"This transaction reference has already been recorded"},{status:409}):replay;
  // Explicit multi-invoice cash collection: one atomic D1 batch, existing
  // pending-payment/approval workflow, no provider settlement or renewal bypass.
  if(input.intent==="collect_months"){
    const reject=(error:string,status=400)=>Response.json({success:false,error},{status,headers:{"Cache-Control":"no-store"}});
    if(method!=="cash"||discount!==0||referencedMonths.length||input.linked_customer_id!==customer.id)
      return reject("Multi-month collection requires the exact customer, cash and no discount");
    const raw=input.invoice_allocations;
    if(!Array.isArray(raw)||raw.length<2||raw.length>12)return reject("Select 2–12 payable invoices");
    const allocations=raw.map(x=>({id:Number(x?.invoice_id),cents:Number(x?.expected_remaining_paisa)}));
    if(allocations.some(x=>!Number.isSafeInteger(x.id)||x.id<1||!Number.isSafeInteger(x.cents)||x.cents<1)||new Set(allocations.map(x=>x.id)).size!==allocations.length)
      return reject("Invalid or duplicate invoice selection");
    const total=allocations.reduce((sum,x)=>sum+x.cents,0);
    if(!Number.isSafeInteger(total)||Math.abs(amount*100-total)>0.00001)return reject("Received amount must equal the selected invoice balances");
    const rows=(await db.prepare(`SELECT i.id,i.amount,i.status,COALESCE(i.billing_period,substr(i.issue_date,1,7)) AS period,
      COALESCE((SELECT SUM(p.amount+p.discount_amount) FROM payments p WHERE p.invoice_id=i.id AND p.payment_status IN ('completed','pending')),0) AS reserved
      FROM invoices i WHERE i.customer_id=? AND i.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue') AND i.id IN (SELECT value FROM json_each(?))`)
      .bind(customer.id,JSON.stringify(allocations.map(x=>x.id))).all<{id:number;amount:number;status:string;period:string;reserved:number}>()).results;
    if(rows.length!==allocations.length||new Set(rows.map(x=>x.period)).size!==rows.length)return reject("Select one eligible invoice per month",409);
    const byId=new Map(rows.map(x=>[x.id,x]));
    if(allocations.some(x=>Math.round((Number(byId.get(x.id)?.amount)-Number(byId.get(x.id)?.reserved))*100)!==x.cents))return reject("Invoice balance changed. Reload and review the collection.",409);
    if(rows.some(x=>Math.round(Number(x.amount)*100)!==allocations.find(a=>a.id===x.id)?.cents)&&!notes)return reject("Enter a remark for previously partially paid invoices");
    const group=crypto.randomUUID(),receiptIds:string[]=[],statements:D1PreparedStatement[]=[];
    for(const [index,item] of allocations.entries()){
      const row=byId.get(item.id)!,id=crypto.randomUUID(),receipt=index===0?reference:"";
      receiptIds.push(id);
      statements.push(db.prepare(`INSERT INTO payments(invoice_id,customer_id,amount,advance_amount,discount_amount,payment_method,transaction_id,reference,notes,payment_status,payment_date,entry_by,received_by,entered_customer_code,payer_name,payer_phone)
        VALUES ((SELECT id FROM invoices WHERE id=? AND customer_id=? AND archived_at IS NULL AND status IN ('unpaid','partial','overdue') AND amount=? AND COALESCE((SELECT SUM(amount+discount_amount) FROM payments WHERE invoice_id=invoices.id AND payment_status IN ('completed','pending')),0)=?),?,?,0,0,'cash',?,?,?,'pending',?,?,?,?,?,?)`)
        .bind(item.id,customer.id,row.amount,row.reserved,customer.id,item.cents/100,id,receipt||null,notes||null,paymentDate,session.staffId,receiverId,customerCode,payerName||null,payerPhone||null));
      if(receipt)statements.push(db.prepare("INSERT INTO payment_reference_registry(normalized_reference,source_type,source_id) VALUES(lower(trim(?)),'payment',?)").bind(receipt,id));
      statements.push(db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
        .bind(session.staffId,"payment.created","payments","payment",id,JSON.stringify({collection_group:group,customer_id:customer.id,invoice_id:item.id,billing_period:row.period,amount:item.cents/100,method:"cash",reference:receipt,entry_by:session.staffId,received_by:receiverId,payment_date:paymentDate})));
    }
    const submitted={success:true as const,message:"All selected invoices submitted for approval",receipt_id:receiptIds[0],receipt_ids:receiptIds,applied:total/100,advance:0,due:0};
    if(guard)statements.unshift(guard.stamp(submitted));
    await auditAuthorization(session.staffId);
    try{await db.batch(statements);}
    catch(error){
      const committed=await guard?.replay();if(committed)return committed;
      return reject(/constraint|unique/i.test(String(error))?"Invoice balance or receipt reference changed. No collection saved.":"Collection could not be confirmed. Check collection history before retrying.",/constraint|unique/i.test(String(error))?409:500);}
    return Response.json(submitted,{status:201,headers:{"Cache-Control":"no-store"}});
  }

  if (!Number.isSafeInteger(invoiceId) || invoiceId <= 0) return Response.json({success:false,error:"Select an invoice belonging to the Customer Code"},{status:400});
  const invoice = await db.prepare("SELECT id,customer_id,amount,status FROM invoices WHERE id=? AND archived_at IS NULL").bind(invoiceId)
    .first<{id:number;customer_id:number;amount:number;status:string}>();
  if (!invoice) return Response.json({success:false,error:"Invoice not found"},{status:404});
  if (Number(invoice.customer_id)!==Number(customer.id)) return Response.json({success:false,error:"Selected invoice does not belong to the entered Customer Code"},{status:409});
  if (invoice.status === "cancelled") return Response.json({success:false,error:"Cancelled invoices cannot receive payments"},{status:409});
  if (reference) {
    const exists = await db.prepare("SELECT id FROM payment_reference_registry WHERE normalized_reference=lower(trim(?))").bind(reference).first();
    if (exists) return Response.json({success:false,error:"This transaction reference has already been recorded"},{status:409});
  }
  const paid = await db.prepare("SELECT COALESCE(SUM(amount+discount_amount),0) AS total FROM payments WHERE invoice_id=? AND payment_status IN ('completed','pending')").bind(invoiceId).first<{total:number}>();
  const remaining = Math.max(0, Number(invoice.amount) - Number(paid?.total || 0));
  const paisa=(value:number)=>Math.round(value*100);
  // Optional confirmation snapshot for collection clients. The existing atomic INSERT below
  // still guards against concurrent ledger changes between this read and write.
  if (input.expected_remaining_paisa !== undefined
    && (!Number.isSafeInteger(input.expected_remaining_paisa) || input.expected_remaining_paisa !== paisa(remaining))) {
    return Response.json({success:false,error:"Invoice balance changed. Reload and review the payment."},{status:409,headers:{"Cache-Control":"no-store"}});
  }
  if(Math.abs(amount*100-paisa(amount))>0.00001 || Math.abs(discount*100-paisa(discount))>0.00001){
    return Response.json({success:false,error:"Use at most two decimal places."},{status:400});
  }
  if(paisa(discount)>paisa(remaining))return Response.json({success:false,error:"Discount exceeds invoice due."},{status:409});
  const invoiceCash=Math.min(paisa(amount),Math.max(0,paisa(remaining)-paisa(discount)));
  // The row form opts in explicitly. Daily Collection, mobile and older API callers are unchanged.
  const needsRemark=paisa(amount)!==paisa(Number(invoice.amount))||paisa(discount)>0;
  if (input.collection_entry_context === "web_row_receive_bill" && needsRemark && !notes) {
    return Response.json({success:false,error:"Enter a remark for a different amount or a discount."},{status:400,headers:{"Cache-Control":"no-store"}});
  }
  const allocation={applied:invoiceCash/100,advance:(paisa(amount)-invoiceCash)/100,due:(paisa(remaining)-invoiceCash-paisa(discount))/100};

  if(referencedMonths.length&&!(await db.prepare("PRAGMA table_info(payments)").all<{name:string}>()).results.some(column=>column.name==="referenced_months_json"))
    return Response.json({success:false,error:"Referenced months are unavailable for this collection."},{status:409,headers:{"Cache-Control":"no-store"}});
  const paymentId = crypto.randomUUID();
  const submitted={success:true as const,message:"Payment submitted for approval",receipt_id:paymentId,remaining:allocation.due,...allocation};
  await auditAuthorization(session.staffId);
  try {
    await db.batch([
      ...(guard?[guard.stamp(submitted)]:[]),
      db.prepare("INSERT INTO payments (invoice_id,customer_id,amount,advance_amount,discount_amount,payment_method,transaction_id,reference,notes,payment_status,payment_date,entry_by,received_by,entered_customer_code,payer_name,payer_phone) VALUES ((SELECT id FROM invoices WHERE id=? AND customer_id=? AND archived_at IS NULL AND status<>'cancelled' AND amount=? AND COALESCE((SELECT SUM(amount+discount_amount) FROM payments WHERE invoice_id=invoices.id AND payment_status IN ('completed','pending')),0)=?),?,?,?,?,?,?,?,?,'pending',?,?,?,?,?,?)")
        .bind(invoiceId,customer.id,invoice.amount,paid?.total||0,customer.id,allocation.applied,allocation.advance,discount,method,paymentId,reference||null,notes||null,paymentDate,session.staffId,receiverId,customerCode,payerName||null,payerPhone||null),
      ...(referencedMonths.length?[db.prepare("UPDATE payments SET referenced_months_json=? WHERE transaction_id=? AND customer_id=? AND invoice_id=?")
        .bind(JSON.stringify(referencedMonths),paymentId,customer.id,invoiceId)]:[]),
      ...(reference?[db.prepare("INSERT INTO payment_reference_registry(normalized_reference,source_type,source_id) VALUES(lower(trim(?)),'payment',?)").bind(reference,paymentId)]:[]),
      db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
        .bind(session.staffId,"payment.created","payments","payment",paymentId,JSON.stringify({customer_id:customer.id,customer_code:customerCode,invoice_id:invoiceId,amount,...allocation,discount_amount:discount,method,reference,payment_date:paymentDate,entry_by:session.staffId,received_by:receiverId,payer_name:payerName,payer_phone:payerPhone}))
    ]);
  } catch (error) {
    const committed=await guard?.replay();if(committed)return committed;

    const message = error instanceof Error ? error.message : "Payment could not be recorded";
    if(/not null constraint failed: payments.invoice_id/i.test(message))return Response.json({success:false,error:"Invoice balance changed. Reload and review the payment."},{status:409});
    const duplicate = /unique/i.test(message);
    return Response.json({success:false,error:duplicate ? "This payment reference has already been recorded" : "Payment could not be recorded"},{status:duplicate?409:500});
  }
  return Response.json(submitted,{status:201,headers:{"Cache-Control":"no-store"}});
}
