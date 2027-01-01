import {displayBdt} from "../lib/display-format";
import { StudioTable } from "../components/StudioTable";
import { useEffect, useState } from "react";
import { publishCustomerUpdate } from "../lib/customer-updates";
import { useUiLanguage } from "../lib/use-ui-language";

type Payment = {id:number;can_review:boolean;can_reject:boolean;invoice_id:number;customer_id:number;amount:number;payment_method:string;transaction_id:string|null;reference:string|null;payment_date:string;received_by:number|null;customer_name:string|null;invoice_number:string|null};
type Transfer = {id:number;request_number:string;from_account:string;to_account:string;amount:number;currency:string;reference:string|null;reason:string;requested_by:number;created_at:string};
type ApiResult<T> = {success:boolean;data?:T;error?:string;message?:string};

export default function PaymentApprovalsPage(){
 const {t, language}=useUiLanguage();
 const [payments,setPayments]=useState<Payment[]>([]);
 const [transfers,setTransfers]=useState<Transfer[]>([]);
 const [loading,setLoading]=useState(true);
 const [busy,setBusy]=useState("");
 const [notice,setNotice]=useState("");
 const [error,setError]=useState("");
 const [reviewLink,setReviewLink]=useState("");
 const [paymentAccess,setPaymentAccess]=useState(true);
 const [transferAccess,setTransferAccess]=useState(true);
 async function load(){
  setLoading(true);setError("");
  try{
   const [p,t]=await Promise.all([
    fetch("/api/payments/approvals",{credentials:"same-origin",cache:"no-store"}),
    fetch("/api/payment-transfers/approvals",{credentials:"same-origin",cache:"no-store"})
   ]);
   const [pj,tj]=await Promise.all([p.json() as Promise<ApiResult<Payment[]>>,t.json() as Promise<ApiResult<Transfer[]>>]);
   if(!p.ok && p.status!==403) throw new Error(pj.error||"Payment approval list could not be loaded");
   if(!t.ok && t.status!==403) throw new Error(tj.error||"Transfer approval list could not be loaded");
   setPaymentAccess(p.ok&&pj.success);setTransferAccess(t.ok&&tj.success);
   setPayments(p.ok&&pj.success?pj.data||[]:[]);setTransfers(t.ok&&tj.success?tj.data||[]:[]);
  }catch{setError("Unable to load approvals. Refresh and try again.");}
  finally{setLoading(false);}
 }
 useEffect(()=>{void load();},[]);
 async function decide(kind:"payment"|"transfer",id:number,decision:"approve"|"reject"){
  const payment=kind==="payment"?payments.find(row=>row.id===id):null;
  if(kind==="payment"&&(!payment?.can_review||(decision==="reject"&&!payment.can_reject)))return;
  let reason="";
  if(payment&&decision==="reject"){
   const answer=window.prompt((language==="bn"?"বিল এন্ট্রি বাতিলের কারণ লিখুন":"Enter the reason for rejecting this payment")+" · "+payment.customer_name+" · "+money(payment.amount));
   if(answer===null)return;
   reason=answer.trim();
   if(!reason||reason.length>500){setError("Enter a rejection reason of 1 to 500 characters.");return;}
  }
  const key=kind+":"+id;setBusy(key);setError("");setNotice("");setReviewLink("");
  try{
   const url=kind==="payment"?"/api/payments/approvals":"/api/payment-transfers/approvals";
   const payload=kind==="payment"?{payment_id:id,decision,reason}:{request_id:id,decision};
   const r=await fetch(url,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
   const j=await r.json() as any;
   if(!r.ok||!j.success){
     if(payment&&Array.isArray(j.accounts))setReviewLink("/billing/collections?period=custom&filter_customer_id="+payment.customer_id+"&payment_id="+payment.id);
     setError(j.error||"Decision could not be saved");return;
   }
   if(payment)publishCustomerUpdate(Number(payment.customer_id),"payment");
   setNotice("Decision saved.");await load();
  }catch{setError("The decision could not be confirmed. Refresh the list before trying again.");}
  finally{setBusy("");}
 }
 const money=(v:number)=>displayBdt(v||0, {minimumFractionDigits:2,maximumFractionDigits:2});
 const panel:React.CSSProperties={background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:16,marginBottom:16};
 const btn=(bg:string):React.CSSProperties=>({border:0,borderRadius:7,padding:"8px 12px",background:bg,color:"#fff",fontWeight:700,cursor:"pointer",fontSize:12});
 return <main style={{maxWidth:1200,margin:"0 auto",color:"#1e293b"}}>
  <header style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap",marginBottom:18}}>
   <div><div style={{fontSize:12,color:"#64748b"}}>{t("Finance / Controls")}</div><h1 style={{fontSize:25,margin:"5px 0"}}>Payment & Transfer Approvals</h1><p style={{fontSize:12,color:"#64748b",margin:0}}>{language==="bn"?"শুধু অ্যাডমিন ও সুপার অ্যাডমিন নিজের বিল এন্ট্রি অনুমোদন করতে পারেন। এন্ট্রি বাতিল ও ট্রান্সফার অনুমোদনের জন্য অন্য অনুমোদনকারী লাগবে।":"Only Admin and Super Admin may approve a bill they entered and received. Rejections and transfers require another reviewer."}</p></div>
   <button onClick={()=>void load()} disabled={loading||!!busy} style={btn("#334155")}>↻ Refresh</button>
  </header>
  {notice&&<p role="status" style={{background:"#ecfdf5",color:"#047857",padding:11,borderRadius:8}}>{t(notice)}</p>}
  {error&&<p role="alert" style={{background:"#fef2f2",color:"#b91c1c",padding:11,borderRadius:8}}>{t(error)} {reviewLink&&<a href={reviewLink}>{language==="bn"?"আদায়ের হিসাব বাছুন":"Choose account in Daily Collection"}</a>}</p>}
  {paymentAccess&&<section style={panel}>
   <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:12}}><h2 style={{fontSize:17,margin:0}}>{t("Pending customer payments")}</h2><strong>{payments.length}</strong></div>
   {loading?<p style={{color:"#64748b"}}>Loading…</p>:payments.length===0?<p style={{color:"#64748b"}}>{t("No pending customer payments.")}</p>:
    <div style={{overflowX:"auto"}}><StudioTable tableId="t1" style={{width:"100%",borderCollapse:"collapse",fontSize:12,minWidth:760}}><thead><tr>{["Date","Invoice","Customer","Method / Reference","Amount","Decision"].map(x=><th key={x} style={{textAlign:"left",padding:10,background:"#f8fafc",borderBottom:"1px solid #e2e8f0"}}>{x}</th>)}</tr></thead><tbody>{payments.map(p=><tr key={p.id}>
     <td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{String(p.payment_date||"").slice(0,16)}</td>
     <td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{p.invoice_number||("Invoice #"+p.invoice_id)}</td>
     <td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{p.customer_name||("Customer #"+p.customer_id)}</td>
     <td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{p.payment_method}<div style={{color:"#64748b"}}>{p.reference||p.transaction_id||"—"}</div></td>
     <td style={{padding:10,borderBottom:"1px solid #f1f5f9",fontWeight:700}}>{money(p.amount)}</td>
     <td style={{padding:10,borderBottom:"1px solid #f1f5f9",whiteSpace:"nowrap"}}>{!p.can_review?<small>{language==="bn"?"অন্য অনুমোদনকারীর অপেক্ষায়":"Needs another approver"}</small>:<><button disabled={!!busy} onClick={()=>void decide("payment",p.id,"approve")} style={btn("#15803d")}>{busy==="payment:"+p.id?"…":"Approve"}</button> {p.can_reject&&<button disabled={!!busy} onClick={()=>void decide("payment",p.id,"reject")} style={btn("#b91c1c")}>{t("Reject")}</button>}</>}</td>
    </tr>)}</tbody></StudioTable></div>}
  </section>}
  {transferAccess&&<section style={panel}>
   <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:12}}><h2 style={{fontSize:17,margin:0}}>{t("Pending account transfers")}</h2><strong>{transfers.length}</strong></div>
   {loading?<p style={{color:"#64748b"}}>Loading…</p>:transfers.length===0?<p style={{color:"#64748b"}}>{t("No pending transfer requests.")}</p>:
    <div style={{overflowX:"auto"}}><StudioTable tableId="t2" style={{width:"100%",borderCollapse:"collapse",fontSize:12,minWidth:760}}><thead><tr>{["Request","From → To","Reason / Reference","Requested","Amount","Decision"].map(x=><th key={x} style={{textAlign:"left",padding:10,background:"#f8fafc",borderBottom:"1px solid #e2e8f0"}}>{x}</th>)}</tr></thead><tbody>{transfers.map(transfer=><tr key={transfer.id}>
     <td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{transfer.request_number}</td><td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{transfer.from_account} → {transfer.to_account}</td><td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{transfer.reason}<div style={{color:"#64748b"}}>{transfer.reference||"—"}</div></td><td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{String(transfer.created_at||"").slice(0,16)}</td><td style={{padding:10,borderBottom:"1px solid #f1f5f9",fontWeight:700}}>{money(transfer.amount)}</td>
     <td style={{padding:10,borderBottom:"1px solid #f1f5f9",whiteSpace:"nowrap"}}><button disabled={!!busy} onClick={()=>void decide("transfer",transfer.id,"approve")} style={btn("#15803d")}>{busy==="transfer:"+transfer.id?"…":"Approve"}</button> <button disabled={!!busy} onClick={()=>void decide("transfer",transfer.id,"reject")} style={btn("#b91c1c")}>{t("Reject")}</button></td>
    </tr>)}</tbody></StudioTable></div>}
  </section>}
  {!paymentAccess&&!transferAccess&&<p style={{color:"#64748b"}}>{t("Your account does not have approval permissions.")}</p>}
 </main>;
}
