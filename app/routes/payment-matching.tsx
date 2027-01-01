import {useEffect,useState,useRef} from "react";
import {useLoaderData,type LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";
import {useUiLanguage} from "../lib/use-ui-language";
import {publishCustomerUpdate} from "../lib/customer-updates";
import {displayBdt} from "../lib/display-format";
import "../styles/daily-collection.css";

export async function loader({context,request}:LoaderFunctionArgs){
 const session=await getStaffSession(context.cloudflare.env as AuthEnv,request);
 if(!session||!hasPermission(session,"billing.view"))throw new Response("Billing permission required",{status:403});
 const lookup=hasPermission(session,"payments.view")&&hasPermission(session,"customers.view");
 const canRequest=lookup&&hasPermission(session,"payments.reassign.request");
 const canReview=lookup&&hasPermission(session,"payments.reassign.approve");
 const canMatch=hasPermission(session,"payments.unmatched.view")&&["admin","super_admin"].includes(session.role);
 if(!canRequest&&!canReview&&!canMatch)throw new Response("Permission required",{status:403});
 const payment=new URL(request.url).searchParams.get("payment_id")||"";
 return {canRequest,canReview,canMatch,canAssign:canMatch&&hasPermission(session,"payments.unmatched.assign"),
   initial:canRequest&&/^[1-9]\d*$/.test(payment)?payment:""};
}

type Preview={
 direct:boolean;
 payment:{payment_id:number;source_customer_id:number;source_invoice_id:number;source_code:string;source_name:string;
   source_invoice:string;amount:number;discount_amount:number;payment_method:string};
 invoices:{id:number;customer_id:number;name:string;client_code:string;invoice_number:string;remaining:number}[];
};
const money=(amount:number)=>displayBdt(amount,{minimumFractionDigits:2,maximumFractionDigits:2});
export default function PaymentMatching(){
 const {t,language}=useUiLanguage(),bn=language==="bn";
 const {initial,canRequest,canReview,canMatch,canAssign}=useLoaderData<typeof loader>();
 const [code,setCode]=useState("");
 const [preview,setPreview]=useState<Preview|null>(null);
 const [confirmed,setConfirmed]=useState(false);
 const [reasonForReject,setReasonForReject]=useState("");
 const [decline,setDecline]=useState<number|null>(null);
 const lock=useRef(false);
 const [rows,setRows]=useState<any[]>([]);const [reviews,setReviews]=useState<any[]>([]);const [status,setStatus]=useState("unmatched");const [invoiceIds,setInvoiceIds]=useState<Record<number,string>>({});const [paymentId,setPaymentId]=useState(initial);const [targetInvoiceId,setTargetInvoiceId]=useState("");const [reason,setReason]=useState("");const [notice,setNotice]=useState("");const [busy,setBusy]=useState(false);
 const load=async()=>{try{const r=await fetch("/api/unmatched-payments?status="+status,{credentials:"same-origin",cache:"no-store"});const j=await r.json() as {success?:boolean;error?:string;message?:string;data?:any[];request_number?:string};if(!r.ok||!j.success)throw new Error(j.error||"Could not load unmatched payments");setRows(j.data||[])}catch(e){setNotice(e instanceof Error?e.message:"Could not load")}};
 const loadReviews=async()=>{try{const r=await fetch("/api/payment-reassignment-approvals",{credentials:"same-origin",cache:"no-store"});const j=await r.json() as {success?:boolean;error?:string;message?:string;data?:any[];request_number?:string};if(!r.ok||!j.success)throw Error(j.error||"Review unavailable");setReviews(j.data||[])}catch{setReviews([]);setNotice("Could not load pending transfers.")}};
 const clearPreview=()=>{setPreview(null);setTargetInvoiceId("");setConfirmed(false)};
 useEffect(()=>{if(canMatch)void load();else setRows([])},[status,canMatch]);
 useEffect(()=>{if(canReview)void loadReviews();else setReviews([])},[canReview]);
 useEffect(()=>{setPaymentId(initial);setCode("");setReason("");clearPreview()},[initial]);
 const assign=async(id:number)=>{setBusy(true);setNotice("");try{const r=await fetch("/api/unmatched-payments",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({unmatched_payment_id:id,invoice_id:Number(invoiceIds[id])})});const j=await r.json() as {success?:boolean;error?:string;message?:string;data?:any[];request_number?:string};if(!r.ok||!j.success)throw new Error(j.error||"Assignment failed");setNotice(j.message||"");await load()}catch(e){setNotice(e instanceof Error?e.message:"Assignment failed")}finally{setBusy(false)}};
 const target=preview?.invoices.find(i=>String(i.id)===targetInvoiceId);
 const submit=async(path:string,payload?:object)=>{
   if(lock.current)return;
   lock.current=true;setBusy(true);setNotice("");
   try{
     const response=await fetch(path,{credentials:"same-origin",cache:"no-store",...(payload?{
       method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)}:{})});
     const result=await response.json() as Preview&{success?:boolean;message?:string;error?:string;request_number?:string};
     if(!response.ok||!result.success)throw Error(result.error||"Check the current transfer status.");
     return result;
   }catch(e){setNotice(e instanceof Error?e.message:"Review the payment history before retrying.");}
   finally{lock.current=false;setBusy(false)}
 };
 const find=async()=>{
   clearPreview();
   const query=new URLSearchParams({payment_id:paymentId,client_code:code.trim()});
   const result=await submit("/api/payment-reassignments?"+query);
   if(result)setPreview(result);
 };
 const request=async()=>{
   if(!preview||!target||!confirmed||reason.trim().length<5)return;
   const row=preview.payment;
   const result=await submit("/api/payment-reassignments",{payment_id:row.payment_id,source_customer_id:row.source_customer_id,
     source_invoice_id:row.source_invoice_id,target_invoice_id:target.id,target_customer_id:target.customer_id,
     amount:row.amount,discount_amount:row.discount_amount,client_code:target.client_code,
     reason:reason.trim(),mode:preview.direct?"direct":"request"});
   if(result){
     if(preview.direct){
       publishCustomerUpdate(row.source_customer_id,"payment");publishCustomerUpdate(target.customer_id,"payment");
     }
     setNotice((bn?(preview.direct?"টাকা সরানো হয়েছে। দুই বিলের হিসাব আপডেট হয়েছে।":"অনুমোদনের অপেক্ষায় আছে। এখনো টাকা সরেনি।"):result.message)+" · "+result.request_number);
     setPaymentId("");setCode("");setReason("");
   }
   clearPreview();
 };
 const decide=async(r:any,decision:"approve"|"reject")=>{
   const result=await submit("/api/payment-reassignment-approvals",{request_id:r.id,decision,reason:decision==="reject"?reasonForReject:undefined});
   if(result){
     if(decision==="approve"){
       publishCustomerUpdate(r.source_customer_id,"payment");publishCustomerUpdate(r.target_customer_id,"payment");
     }
     setNotice(result.message||"");setDecline(null);setReasonForReject("");await loadReviews();
   }
 };
 return <main className="payment-matching">
 <header><h1>{bn?"বিল ট্রান্সফার ও মিলকরণ":t("Customer Payment Matching")}</h1><a href="/billing/collections">← {t("Daily Bill Collection")}</a></header>
 {notice&&<p role="status">{notice}</p>}
 {canRequest&&<section id="transfer" data-menu-key="client-payment-transfer">
  <h2>{bn?"অন্য ক্লায়েন্টের বিলে ট্রান্সফার":"Transfer an approved payment"}</h2>
  <form onSubmit={e=>{e.preventDefault();void find()}}>
   <label>{bn?"মূল পেমেন্ট আইডি":"Original payment ID"}<input inputMode="numeric" required pattern="[1-9][0-9]*" value={paymentId} disabled={busy}
      onChange={e=>{setPaymentId(e.target.value);clearPreview()}}/></label>
   <label>{bn?"সঠিক ক্লায়েন্ট আইডি":"Correct client ID"}<input required maxLength={80} value={code} disabled={busy}
      onChange={e=>{setCode(e.target.value);clearPreview()}}/></label>
   <button type="submit" disabled={busy}>{bn?"বিল দেখুন":"Find invoices"}</button>
  </form>
  {preview&&<article>
   <strong>{bn?"যার বিল থেকে সরবে":"From"} · {preview.payment.source_code} · {preview.payment.source_name} · {preview.payment.source_invoice}</strong>
   <p>{money(preview.payment.amount)} · {preview.payment.payment_method} · {t("Discount")} {money(preview.payment.discount_amount)}</p>
   <label>{bn?"যার বিলে জমা হবে":"Move to invoice"}
    <select value={targetInvoiceId} disabled={busy} onChange={e=>{setTargetInvoiceId(e.target.value);setConfirmed(false)}}>
     <option value="">{bn?"ইনভয়েস বাছুন":"Select invoice"}</option>
     {preview.invoices.map(i=><option value={i.id} key={i.id}>{i.client_code} · {i.name} · {i.invoice_number} · {t("Due")} {money(i.remaining)}</option>)}
    </select></label>
   {target&&<>
    <p>{target.client_code} · {target.name} · {target.invoice_number} · {bn?"ট্রান্সফারের পর অবশিষ্ট":"Remaining after transfer"} {money(Math.max(0,target.remaining-preview.payment.amount-preview.payment.discount_amount))}</p>
    <label>{bn?"ট্রান্সফারের কারণ":"Reason for transfer"}<textarea rows={2} minLength={5} maxLength={500} value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/></label>
    <label className="verify"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/>
     {preview.direct?(bn?"দুই ক্লায়েন্ট যাচাই করেছি। এখনই টাকা সরবে।":"I checked both clients. Transfer immediately."):
       (bn?"দুই ক্লায়েন্ট যাচাই করেছি। অনুমোদনের পর টাকা সরবে।":"I checked both clients. Move only after independent approval.")}</label>
    <button type="button" data-menu-key="confirm-client-transfer" disabled={busy||!confirmed||reason.trim().length<5} onClick={()=>void request()}>
      {preview.direct?(bn?"এখনই ট্রান্সফার":"Transfer now"):(bn?"অনুমোদনের জন্য পাঠান":"Submit for approval")}</button>
   </>}
  </article>}
 </section>}
 {canReview&&<section id="reviews" data-menu-key="review-client-transfer">
  <h2>{bn?"অপেক্ষমাণ ট্রান্সফার":"Pending transfer reviews"}</h2>
  {reviews.length===0&&<p>{t("No reassignment requests awaiting review.")}</p>}
  {reviews.map(r=><article key={r.id}><strong>{r.request_number} · {money(r.amount)} · {t("Discount")} {money(r.discount_amount)}</strong>
   <p>{r.source_code} · {r.source_customer_name} / {r.source_invoice_number} → {r.target_code} · {r.target_customer_name} / {r.target_invoice_number}</p>
   <p>{r.reason}</p>
   {decline===r.id?<><label>{t("Reason")}<textarea maxLength={500} value={reasonForReject} onChange={e=>setReasonForReject(e.target.value)}/></label>
     <button disabled={busy||reasonForReject.trim().length<5} onClick={()=>void decide(r,"reject")}>{t("Confirm rejection")}</button>
     <button disabled={busy} onClick={()=>setDecline(null)}>{t("Cancel")}</button></>:<>
     <button disabled={busy} onClick={()=>void decide(r,"approve")}>{t("Approve")}</button>
     <button disabled={busy} onClick={()=>{setDecline(r.id);setReasonForReject("")}}>{t("Reject")}</button></>}
  </article>)}
 </section>}
 {canMatch&&<>
 <nav style={{display:"flex",gap:8,margin:"16px 0"}}><button onClick={()=>setStatus("unmatched")}>{t("Unmatched")}</button><button onClick={()=>setStatus("assigned_pending")}>{t("Assigned · Pending Approval")}</button></nav>
 <section style={{border:"1px solid #8885",borderRadius:12,padding:14,marginBottom:20}}><h2>{t("Unmatched Receipts")}</h2><p>Customer Code না মেলায় রাখা payment এখানে দেখা যাবে। Invoice-এ settlement হবে না যতক্ষণ না match করে Pending Approval-এ পাঠানো হয় এবং অনুমোদন হয়।</p>
 {rows.length===0?<p>{t("No records in this queue.")}</p>:rows.map(x=><article key={x.id} style={{padding:12,borderTop:"1px solid #8885",display:"grid",gap:8}}>
 <b>{x.receipt_number} · Customer Code: {x.entered_customer_code}</b><span>{x.payer_name||"Payer not provided"} · {x.payer_phone||"No payer mobile"} · {x.payment_method} · ৳{Number(x.amount).toLocaleString("en-BD")}</span><span>Reference: {x.transaction_reference||"—"} · Date: {x.payment_date}</span>
 {canAssign&&status==="unmatched"&&<div style={{display:"flex",gap:8,flexWrap:"wrap"}}><input aria-label="Target invoice ID" placeholder="Verified customer's Invoice ID" value={invoiceIds[x.id]||""} onChange={e=>setInvoiceIds(v=>({...v,[x.id]:e.target.value}))}/><button disabled={busy||!invoiceIds[x.id]} onClick={()=>assign(x.id)}>{t("Match → Pending Approval")}</button></div>}
 {status==="assigned_pending"&&<span>Assigned to customer #{x.assigned_customer_id}, invoice #{x.assigned_invoice_id}. Waiting for independent payment approval.</span>}
 </article>)}</section>
 </>}
 </main>;
}
