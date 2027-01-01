import {StaffSalaryAdvancePanel} from "../components/StaffSalaryAdvancePanel";
import { StudioTable } from "../components/StudioTable";
import {useEffect,useState} from "react";
import {useUiLanguage} from "../lib/use-ui-language";
type Approved={id:number;staff_id:number;staff_name:string;month:string;net_salary:number;status:string;approved_at:string};
type Paid={id:number;payroll_id:number;staff_name:string;month:string;amount:number;payment_method:string;payment_reference:string;payment_date:string;recorded_by:number};
type Data={success:boolean;error?:string;approved:Approved[];payments:Paid[];canRecord:boolean;note:string};
const monthBd=()=>new Date(Date.now()+21600000).toISOString().slice(0,7);
const dayBd=()=>new Date(Date.now()+21600000).toISOString().slice(0,10);
const input:React.CSSProperties={width:"100%",minWidth:0,border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:8,padding:"10px 12px",fontSize:13,background:"var(--bg-surface,var(--jos-paper))"};
const button:React.CSSProperties={background:"var(--workspace-action-bg,var(--color-primary,var(--jos-action)))",border:0,borderRadius:8,padding:"11px 14px",color:"var(--workspace-action-text,var(--color-on-primary,#fff))",fontSize:13,fontWeight:700,cursor:"pointer"};
const card:React.CSSProperties={background:"var(--bg-surface,var(--jos-paper))",border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:13,padding:16};
export default function PayrollPayments(){
 const {t}=useUiLanguage();
 const [month,setMonth]=useState(monthBd),[data,setData]=useState<Data|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const [selected,setSelected]=useState(""),[method,setMethod]=useState("bank_transfer"),[reference,setReference]=useState(""),[date,setDate]=useState(dayBd),[note,setNote]=useState("");
 async function load(){const r=await fetch("/api/hrm/payroll-payments?month="+encodeURIComponent(month),{credentials:"same-origin",cache:"no-store"});const j=await r.json() as any;if(!r.ok||!j.success)throw Error(j.error||"Salary payments unavailable");setData(j);setError("");}
 useEffect(()=>{let current=true;void load().catch(e=>{if(current){setData(null);setError(e.message||"Unable to load salary payments");}});return()=>{current=false;};},[month]);
 const row=data?.approved.find(x=>String(x.id)===selected);
 async function record(e:React.FormEvent<HTMLFormElement>){
  e.preventDefault();if(!row)return;setBusy(true);setError("");setNotice("");
  try{const r=await fetch("/api/hrm/payroll-payments",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation:"record",payroll_id:row.id,amount:Number(row.net_salary),payment_method:method,payment_reference:reference,payment_date:date,note})});
   const j=await r.json() as any;if(!r.ok||!j.success)throw Error(j.error||"Could not record salary payment");
   setNotice(j.message);setSelected("");setReference("");setNote("");await load();
  }catch(e){setError(e instanceof Error?e.message:"Could not save salary payment");}finally{setBusy(false);}
 }
 return <main className="erp-fluid-workspace" style={{display:"grid",gap:15,color:"var(--color-text-main,var(--jos-ink))"}}>
  <header><div style={{fontSize:12,color:"var(--jos-muted)"}}>{t("JupiterBD ERP / HR & Payroll")}</div><h1 style={{fontSize:25,margin:"6px 0"}}>{t("Salary Payment Ledger")}</h1><p style={{fontSize:13,color:"var(--jos-muted)",margin:0}}>{t("Record salary paid outside ERP against an independently approved payroll; review duplicate-protected references and payslip history.")}</p></header>
  {error?<p role="alert" style={{...card,borderColor:"#edb7b7",color:"#b32929"}}>{t(error)}</p>:null}
  {notice?<p role="status" style={{...card,borderColor:"#a6d9bf",color:"#087443"}}>{t(notice)}</p>:null}
  <section style={card}><label style={{display:"grid",gap:6,fontSize:12,fontWeight:700,maxWidth:210}}>{t("Payroll Month")}<input style={input} type="month" value={month} onChange={e=>{setMonth(e.target.value);setSelected("");}}/></label></section>
  {data?.canRecord?<section style={card}><h2 style={{fontSize:17,margin:"0 0 12px"}}>{t("Record Verified External Salary Payment")}</h2><form onSubmit={e=>void record(e)} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(190px,1fr))",gap:11}}>
   <label style={{fontSize:12,fontWeight:700}}>{t("Approved Payroll")}<select style={input} required value={selected} onChange={e=>setSelected(e.target.value)}><option value="">{t("Select approved Staff salary")}</option>{data.approved.map(p=><option key={p.id} value={p.id}>{p.staff_name} — {p.month} — ৳{Number(p.net_salary).toFixed(2)}</option>)}</select></label>
   <label style={{fontSize:12,fontWeight:700}}>{t("External Payment Method")}<select style={input} value={method} onChange={e=>setMethod(e.target.value)}>{["bank_transfer","cash","bkash","nagad","cheque","other"].map(x=><option key={x} value={x}>{t(x.replaceAll("_"," "))}</option>)}</select></label>
   <label style={{fontSize:12,fontWeight:700}}>{t("Payment Reference")}<input required minLength={4} maxLength={120} style={input} value={reference} onChange={e=>setReference(e.target.value)} placeholder={t("Verified transaction/reference ID")}/></label>
   <label style={{fontSize:12,fontWeight:700}}>{t("Payment Date")}<input type="date" required style={input} max={dayBd()} value={date} onChange={e=>setDate(e.target.value)}/></label>
   <label style={{fontSize:12,fontWeight:700}}>{t("Amount (locked to approved net)")}<input style={input} value={row?"৳"+Number(row.net_salary||0).toFixed(2):""} readOnly placeholder={t("Select an approved payroll")}/></label>
   <label style={{gridColumn:"1/-1",fontSize:12,fontWeight:700}}>{t("Evidence / Note")}<textarea rows={2} maxLength={1000} style={input} value={note} onChange={e=>setNote(e.target.value)}/></label>
   <button style={{...button,justifySelf:"start"}} disabled={busy||!row}>{t(busy?"Saving…":"Mark Salary Paid (record only)")}</button>
  </form><p style={{fontSize:11,color:"var(--jos-muted)",marginBottom:0}}>{t(data.note)} {t("The recorder cannot pay their own salary or an approval they issued.")}</p></section>:null}
  <section style={card}><h2 style={{fontSize:17,margin:"0 0 12px"}}>{t("Approved, awaiting payment")} · {data?.approved.length||0}</h2><div style={{overflowX:"auto"}}><StudioTable tableId="t1" style={{borderCollapse:"collapse",width:"100%",minWidth:560,fontSize:12}}><thead><tr style={{background:"var(--workspace-soft-surface,color-mix(in srgb,var(--bg-surface,var(--jos-paper)) 94%,var(--color-text-main,var(--jos-ink))))",textAlign:"left"}}>{["Employee","Month","Net Salary","Approved At","Payslip"].map(x=><th style={{padding:10}} key={x}>{t(x)}</th>)}</tr></thead><tbody>{(data?.approved||[]).map(p=><tr key={p.id} style={{borderBottom:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))"}}><td style={{padding:10}}>{p.staff_name}</td><td style={{padding:10}}>{p.month}</td><td style={{padding:10}}>৳{p.net_salary.toFixed(2)}</td><td style={{padding:10}}>{p.approved_at||"—"}</td><td style={{padding:10}}><a href={"/modules/hrm-payslip/"+p.id} style={{color:"#176789"}}>{t("Print Payslip")}</a></td></tr>)}{!data?.approved.length?<tr><td colSpan={5} style={{padding:14,color:"var(--jos-muted)"}}>{t("No approved salary awaiting payment in this month.")}</td></tr>:null}</tbody></StudioTable></div></section>
  <section style={card}><h2 style={{fontSize:17,margin:"0 0 12px"}}>{t("Recorded Salary Payments")} · {data?.payments.length||0}</h2><div style={{overflowX:"auto"}}><StudioTable tableId="t2" style={{borderCollapse:"collapse",width:"100%",minWidth:750,fontSize:12}}><thead><tr style={{background:"var(--workspace-soft-surface,color-mix(in srgb,var(--bg-surface,var(--jos-paper)) 94%,var(--color-text-main,var(--jos-ink))))",textAlign:"left"}}>{["Employee","Month","Amount","Method","Payment Reference","Paid Date","Payslip"].map(x=><th key={x} style={{padding:10}}>{t(x)}</th>)}</tr></thead><tbody>{(data?.payments||[]).map(p=><tr key={p.id} style={{borderBottom:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))"}}><td style={{padding:10}}>{p.staff_name}</td><td style={{padding:10}}>{p.month}</td><td style={{padding:10}}>৳{p.amount.toFixed(2)}</td><td style={{padding:10}}>{t(p.payment_method.replaceAll("_"," "))}</td><td style={{padding:10}}>{p.payment_reference}</td><td style={{padding:10}}>{p.payment_date}</td><td style={{padding:10}}><a href={"/modules/hrm-payslip/"+p.payroll_id} style={{color:"#176789"}}>{t("Payslip")}</a></td></tr>)}{!data?.payments.length?<tr><td colSpan={7} style={{padding:14,color:"var(--jos-muted)"}}>{t("No external salary payments recorded for this month.")}</td></tr>:null}</tbody></StudioTable></div></section>
  <StaffSalaryAdvancePanel/>
 </main>;
}
