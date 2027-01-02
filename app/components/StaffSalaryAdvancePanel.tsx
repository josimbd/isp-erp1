import {useEffect,useRef,useState,type FormEvent} from "react";
import {useUiLanguage} from "../lib/use-ui-language";
import "../styles/hrm-salary-advances.css";
import {displayBdt,displayCalendarDate} from "../lib/display-format";

type Advance={id:string;staff_id:number;staff_name:string;amount_minor:number;reason:string;state:"pending"|"approved"|"rejected";created_by:number;created_at:string;reviewed_by:number|null;reviewed_at:string|null;review_note:string|null;disbursed:number;repaid_minor:number};
type Receipt={id:string;advance_id:string;kind:"disbursement"|"repayment";amount_minor:number;payment_method:string;payment_reference:string;payment_date:string;recorded_by:number};
type Data={success:boolean;staff:{id:number;name:string}[];advances:Advance[];receipts:Receipt[];actor_id:number;canCreate:boolean;canApprove:boolean;canRecord:boolean;more_advances?:boolean;more_receipts?:boolean};
type Operation="approve"|"reject"|"disbursement"|"repayment";
const endpoint="/api/hrm/payroll-advances";
const today=()=>new Date(Date.now()+21600000).toISOString().slice(0,10);
const money=(minor:number)=>displayBdt(minor/100,{minimumFractionDigits:2,maximumFractionDigits:2});
const minorAmount=(input:string)=>/^\d{1,10}(?:\.\d{1,2})?$/.test(input)&&Number(input)>0&&Number(input)<=1000000000?Math.round(Number(input)*100):null;
const section:React.CSSProperties={background:"var(--ws-card,var(--bg-surface))",color:"var(--ws-ink,var(--color-text-main))",border:"1px solid var(--ws-stroke,var(--surface-border))",borderRadius:"var(--radius-card,12px)",padding:14,display:"grid",gap:12,minWidth:0};
const grid:React.CSSProperties={display:"grid",gap:10,gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,180px),1fr))"};
const field:React.CSSProperties={display:"grid",gap:5,minWidth:0,fontSize:12,fontWeight:600};
const input:React.CSSProperties={width:"100%",minWidth:0,padding:"8px 10px",borderRadius:8,border:"1px solid var(--ws-stroke,var(--surface-border))",color:"inherit",background:"var(--ws-card,var(--bg-surface))"};
const button:React.CSSProperties={padding:"9px 12px",borderRadius:8,border:"1px solid var(--ws-stroke,var(--surface-border))",background:"var(--ws-accent,var(--color-primary))",color:"var(--erp-buttonText,var(--jos-action-text))",fontWeight:600,cursor:"pointer"};

export function StaffSalaryAdvancePanel(){
 const {t}=useUiLanguage();
 const [data,setData]=useState<Data|null>(null),[visible,setVisible]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[error,setError]=useState("");
 const [staff,setStaff]=useState(""),[amount,setAmount]=useState(""),[reason,setReason]=useState("");
 const [selection,setSelection]=useState<{id:string;operation:Operation}|null>(null),[reviewNote,setReviewNote]=useState(""),[method,setMethod]=useState("cash"),[reference,setReference]=useState(""),[date,setDate]=useState(today),[repayment,setRepayment]=useState("");
 const pending=useRef<{payload:string;id:string}|null>(null),loadSequence=useRef(0),active=useRef(false);
 async function load(){
  const revision=++loadSequence.current;
  try{
   const res=await fetch(endpoint,{credentials:"same-origin",cache:"no-store",headers:{Accept:"application/json"}});
   if(!active.current||revision!==loadSequence.current)return;
   if(res.status===401||res.status===403||res.status===404){setVisible(false);setData(null);setError("");return;}
   setVisible(true);
   const body=await res.json() as Data;
   if(!active.current||revision!==loadSequence.current)return;
   if(!res.ok||!body.success){setData(null);setError("Salary advance records unavailable.");return;}
   setData(body);setError("");
  }catch{if(active.current&&revision===loadSequence.current){setData(null);if(visible)setError("Salary advance records unavailable.");}}
 }
 useEffect(()=>{active.current=true;void load();return()=>{active.current=false;loadSequence.current++;};},[]);
 const row=data?.advances.find(a=>a.id===selection?.id);
 function clear(){setSelection(null);setReviewNote("");setReference("");setRepayment("");setDate(today());}
 async function send(payload:Record<string,unknown>){
  if(busy)return;
  const key=JSON.stringify(payload);
  if(!pending.current||pending.current.payload!==key)pending.current={payload:key,id:crypto.randomUUID()};
  const id=pending.current.id;
  const body=payload.operation==="create"?{...payload,id}:payload.operation==="disbursement"||payload.operation==="repayment"?{...payload,receipt_id:id}:payload;
  setBusy(true);setError("");setNotice("");
  try{
   const response=await fetch(endpoint,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify(body)});
   const result=await response.json() as {success:boolean;error?:string};
   if(!response.ok||!result.success){if(response.status===404){setData(null);setVisible(false);}else setError(result.error||"Salary advance records unavailable.");return;}
   pending.current=null;setNotice("Record saved.");setAmount("");setReason("");setStaff("");clear();await load();
  }catch{setError("The result is unconfirmed. Refresh before retrying.");}finally{setBusy(false);}
 }
 function request(e:FormEvent){e.preventDefault();const n=minorAmount(amount);if(n&&staff&&reason.trim())void send({operation:"create",staff_id:Number(staff),amount_minor:n,reason:reason.trim()});}
 function complete(e:FormEvent){
  e.preventDefault();if(!row||!selection)return;
  const operation=selection.operation;
  if(operation==="approve"||operation==="reject"){if(reviewNote.trim())void send({operation,id:row.id,note:reviewNote.trim()});return;}
  const n=operation==="disbursement"?row.amount_minor:minorAmount(repayment);
  if(!n||n>row.amount_minor-row.repaid_minor||!reference.trim())return;
  if(!window.confirm(t("Record external evidence only. ERP will not transfer funds or change payroll.")))return;
  void send({operation,id:row.id,amount_minor:n,payment_method:method,payment_reference:reference.trim(),payment_date:date});
 }
 if(!visible)return null;
 return <section className="hrm-advance-ledger" style={section} aria-label={t("Salary advance ledger")}>
  <div><h2 style={{fontSize:17,margin:0}}>{t("Salary advance ledger")}</h2><p style={{fontSize:12,margin:"5px 0 0"}}>{t("Request, independently approve, and record external advance and repayment evidence. Payroll drafts recover the outstanding balance; accounting postings are unchanged.")}</p></div>
  {data&&(data.more_advances||data.more_receipts)&&<p role="status">{t("Showing recent advance records only. Outstanding balances include all receipts.")}</p>}
  {error&&<p role="alert">{t(error)}</p>}{notice&&<p role="status">{t(notice)}</p>}
  {data?.canCreate&&<form style={grid} onSubmit={request}>
   <label style={field}>{t("Employee")}<select aria-label={t("Employee")} required style={input} value={staff} onChange={e=>setStaff(e.target.value)}><option value="">{t("Select employee")}</option>{data.staff.map(s=><option key={s.id} value={s.id}>{s.name} · #{s.id}</option>)}</select></label>
   <label style={field}>{t("Advance amount")}<input required inputMode="decimal" style={input} value={amount} onChange={e=>setAmount(e.target.value)}/></label>
   <label style={field}>{t("Reason")}<input required maxLength={500} style={input} value={reason} onChange={e=>setReason(e.target.value)}/></label>
   <button disabled={busy||!staff||!minorAmount(amount)||!reason.trim()} style={button}>{t("Request advance")}</button>
  </form>}
  {row&&selection&&<form style={section} onSubmit={complete}>
   <strong>{t(selection.operation)} · {row.staff_name} · {money(row.amount_minor)}</strong>
   {selection.operation==="approve"||selection.operation==="reject"?<label style={field}>{t("Review note")}<input required maxLength={500} style={input} value={reviewNote} onChange={e=>setReviewNote(e.target.value)}/></label>:<div style={grid}>
    {selection.operation==="repayment"&&<label style={field}>{t("Repayment amount")}<input required inputMode="decimal" style={input} value={repayment} onChange={e=>setRepayment(e.target.value)}/></label>}
    <label style={field}>{t("External Payment Method")}<select style={input} value={method} onChange={e=>setMethod(e.target.value)}>{["cash","bank_transfer","bkash","nagad","cheque","other"].map(m=><option key={m} value={m}>{t(m.replaceAll("_"," "))}</option>)}</select></label>
    <label style={field}>{t("Payment Reference")}<input required minLength={4} maxLength={120} style={input} value={reference} onChange={e=>setReference(e.target.value)}/></label>
    <label style={field}>{t("Payment Date")}<input required type="date" max={today()} style={input} value={date} onChange={e=>setDate(e.target.value)}/></label>
   </div>}
   <div style={{display:"flex",gap:8,flexWrap:"wrap"}}><button disabled={busy} type="submit" style={button}>{t("Save")}</button><button disabled={busy} type="button" onClick={clear} style={button}>{t("Cancel")}</button></div>
  </form>}
  {data&&<div className="hrm-advance-scroll"><table className="hrm-advance-table"><thead><tr>{["Employee","Advance amount","Status","Outstanding advance","Reason","Actions"].map(k=><th key={k}>{t(k)}</th>)}</tr></thead><tbody>{data.advances.map(a=>{
   const status=a.state==="approved"?(a.disbursed?(a.repaid_minor===a.amount_minor?"repaid":"disbursed"):"approved"):a.state;
   const eligibleReview=data.canApprove&&a.state==="pending"&&a.created_by!==data.actor_id&&a.staff_id!==data.actor_id;
   const eligibleRecord=data.canRecord&&a.state==="approved"&&a.reviewed_by!==data.actor_id&&a.staff_id!==data.actor_id;
   return <tr key={a.id}><td data-label={t("Employee")}>{a.staff_name}</td><td data-label={t("Advance amount")}>{money(a.amount_minor)}</td><td data-label={t("Status")}>{t(status)}</td><td data-label={t("Outstanding advance")}>{a.disbursed?money(a.amount_minor-a.repaid_minor):"—"}</td><td data-label={t("Reason")}>{a.reason}</td><td data-label={t("Actions")}>
    {eligibleReview&&<><button type="button" style={button} disabled={busy} onClick={()=>{clear();setSelection({id:a.id,operation:"approve"});}}>{t("Approve")}</button>{" "}<button type="button" style={button} disabled={busy} onClick={()=>{clear();setSelection({id:a.id,operation:"reject"});}}>{t("Reject")}</button></>}
    {eligibleRecord&&(!a.disbursed||a.repaid_minor<a.amount_minor)&&<button type="button" disabled={busy} style={button} onClick={()=>{clear();setSelection({id:a.id,operation:a.disbursed?"repayment":"disbursement"});}}>{t(a.disbursed?"Record repayment":"Record disbursement")}</button>}
    <details><summary>{t("Receipt history")}</summary>{data.receipts.filter(r=>r.advance_id===a.id).map(r=><div key={r.id}>{t(r.kind)} · {money(r.amount_minor)} · {displayCalendarDate(r.payment_date)} · {r.payment_reference}</div>)}</details>
   </td></tr>;
  })}</tbody></table>{!data.advances.length&&<p>{t("No salary advances recorded.")}</p>}</div>}
 </section>;
}
