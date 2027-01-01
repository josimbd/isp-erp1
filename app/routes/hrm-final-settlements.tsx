import {displayBdt} from "../lib/display-format";
import { StudioTable } from "../components/StudioTable";
import {useEffect,useState} from "react";
import {useUiLanguage} from "../lib/use-ui-language";
type Exit={exit_event_id:number;staff_id:number;staff_name:string;action:string;effective_date:string;reason:string;settlement_id:number|null;settlement_status:string|null};
type Settlement={id:number;exit_event_id:number;staff_id:number;staff_name:string;effective_date:string;exit_type:string;leave_encashment:number;severance_pay:number;other_additions:number;deductions:number;net_amount:number;notes:string|null;status:string;prepared_by:number;approved_by:number|null;payment_method:string|null;payment_reference:string|null;payment_date:string|null};
type Data={success:boolean;exits:Exit[];settlements:Settlement[];canPrepare:boolean;canApprove:boolean;canRecord:boolean;note:string};
const today=()=>new Date(Date.now()+21600000).toISOString().slice(0,10);
const input:React.CSSProperties={width:"100%",minWidth:0,border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:8,padding:"10px 11px",fontSize:13};
const button:React.CSSProperties={border:0,borderRadius:8,background:"var(--workspace-action-bg,var(--color-primary,var(--jos-action)))",color:"var(--workspace-action-text,var(--color-on-primary,#fff))",padding:"10px 14px",fontSize:13,fontWeight:700,cursor:"pointer"};
const card:React.CSSProperties={background:"var(--bg-surface,var(--jos-paper))",border:"1px solid #e0e7ee",padding:16,borderRadius:12};
const money=(n:number)=>displayBdt(n||0, {minimumFractionDigits:2,maximumFractionDigits:2});
export default function HrmFinalSettlements(){
 const {t}=useUiLanguage();
 const [data,setData]=useState<Data|null>(null),[error,setError]=useState(""),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false);
 const [form,setForm]=useState({id:null as number|null,exit_event_id:"",leave_encashment:"0",severance_pay:"0",other_additions:"0",deductions:"0",notes:""});
 const [payment,setPayment]=useState({id:0,payment_method:"bank_transfer",payment_reference:"",payment_date:today()});
 async function load(){const r=await fetch("/api/hrm/final-settlements",{credentials:"same-origin",cache:"no-store"});const j=await r.json() as any;if(!r.ok||!j.success)throw Error(j.error||"Final settlement records unavailable");setData(j);setError("");}
 useEffect(()=>{void load().catch(e=>setError(e.message||"Settlement records unavailable"));},[]);
 const net=[form.leave_encashment,form.severance_pay,form.other_additions].reduce((a,v)=>a+Number(v||0),0)-Number(form.deductions||0);
 const candidates=(data?.exits||[]).filter(e=>!e.settlement_id||form.id&&e.settlement_id===form.id);
 async function submit(body:Record<string,unknown>){
  setBusy(true);setError("");setNotice("");
  try{const r=await fetch("/api/hrm/final-settlements",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
   const j=await r.json() as any;if(!r.ok||!j.success)throw Error(j.error||"Could not update settlement");setNotice(j.message);
   await load();setForm({id:null,exit_event_id:"",leave_encashment:"0",severance_pay:"0",other_additions:"0",deductions:"0",notes:""});setPayment(v=>({...v,id:0,payment_reference:""}));
  }catch(e){setError(e instanceof Error?e.message:"Could not update settlement");}finally{setBusy(false);}
 }
 return <main className="erp-fluid-workspace" style={{display:"grid",gap:15,color:"var(--color-text-main,var(--jos-ink))"}}>
  <header><div style={{fontSize:12,color:"var(--jos-muted)"}}>{t("JupiterBD ERP / HR & Payroll")}</div><h1 style={{fontSize:25,margin:"6px 0"}}>{t("Employee Final Settlement")}</h1>
  <p style={{fontSize:13,color:"var(--jos-muted)",margin:0}}>{t("Resigned/Terminated employment periods · leave encashment, severance, final adjustments, independent approval and payment evidence.")}</p></header>
  {error?<p role="alert" style={{...card,color:"#ad2929",borderColor:"#f0b8b8"}}>{t(error)}</p>:null}
  {notice?<p role="status" style={{...card,color:"#087443",borderColor:"#a6d8bf"}}>{t(notice)}</p>:null}
  {data?.canPrepare?<section style={card}><h2 style={{fontSize:17,marginTop:0}}>{t(form.id?"Edit Pending Settlement":"Prepare Final Settlement")}</h2>
   <form onSubmit={e=>{e.preventDefault();void submit({...form,operation:"save",exit_event_id:Number(form.exit_event_id),leave_encashment:Number(form.leave_encashment),severance_pay:Number(form.severance_pay),other_additions:Number(form.other_additions),deductions:Number(form.deductions)});}}
    style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(185px,1fr))",gap:11}}>
    <label style={{fontSize:12,fontWeight:700}}>{t("Employment Exit")}<select required style={input} value={form.exit_event_id} onChange={e=>setForm(v=>({...v,exit_event_id:e.target.value,id:null}))}><option value="">{t("Select Resignation/Termination")}</option>{candidates.map(x=><option key={x.exit_event_id} value={x.exit_event_id}>{x.staff_name} — {x.action} · {x.effective_date}</option>)}</select></label>
    {(["leave_encashment","severance_pay","other_additions","deductions"] as const).map(k=><label key={k} style={{fontSize:12,fontWeight:700}}>{t(({leave_encashment:"Leave Encashment",severance_pay:"Severance Pay",other_additions:"Other Additions",deductions:"Deductions"} as Record<string,string>)[k])} ({t("BDT")})<input type="number" min="0" max="1000000000" step="0.01" required style={input} value={form[k]} onChange={e=>setForm(v=>({...v,[k]:e.target.value}))}/></label>)}
    <div style={{gridColumn:"1 / -1",fontSize:15,fontWeight:800}}>{t("Final Adjustment Net")}: {money(net)}</div>
    <label style={{gridColumn:"1 / -1",fontSize:12,fontWeight:700}}>{t("Settlement Explanation")}<textarea required rows={2} minLength={5} maxLength={2000} style={input} value={form.notes} onChange={e=>setForm(v=>({...v,notes:e.target.value}))}/></label>
    <div style={{display:"flex",gap:10}}><button disabled={busy||net<0||!form.exit_event_id} style={button}>{t("Save Draft")}</button>{form.id?<button type="button" style={{...button,background:"var(--workspace-soft-surface,color-mix(in srgb,var(--bg-surface,var(--jos-paper)) 94%,var(--color-text-main,var(--jos-ink))))",color:"var(--color-text-main,var(--jos-ink))"}} onClick={()=>setForm({id:null,exit_event_id:"",leave_encashment:"0",severance_pay:"0",other_additions:"0",deductions:"0",notes:""})}>{t("Cancel")}</button>:null}</div>
   </form><p style={{fontSize:11,color:"var(--jos-muted)",marginBottom:0}}>{data.note}</p></section>:null}
  <section style={card}><h2 style={{fontSize:17,margin:"0 0 12px"}}>{t("Final Settlement Register")} · {data?.settlements.length||0}</h2><div style={{overflowX:"auto"}}><StudioTable tableId="t1" style={{borderCollapse:"collapse",width:"100%",minWidth:920,fontSize:12}}><thead><tr style={{textAlign:"left",background:"var(--workspace-soft-surface,color-mix(in srgb,var(--bg-surface,var(--jos-paper)) 94%,var(--color-text-main,var(--jos-ink))))"}}>{["Staff / Exit","Leave","Severance","Additions","Deductions","Net","Status","Payment Evidence","Action"].map(x=><th key={x} style={{padding:10}}>{t(x)}</th>)}</tr></thead><tbody>
   {(data?.settlements||[]).map(x=><tr key={x.id} style={{borderBottom:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))"}}><td style={{padding:10,fontWeight:700}}>{x.staff_name}<div style={{fontSize:11,fontWeight:400,color:"var(--jos-muted)"}}>{t(x.exit_type)} · {x.effective_date}</div></td><td style={{padding:10}}>{money(x.leave_encashment)}</td><td style={{padding:10}}>{money(x.severance_pay)}</td><td style={{padding:10}}>{money(x.other_additions)}</td><td style={{padding:10}}>{money(x.deductions)}</td><td style={{padding:10,fontWeight:700}}>{money(x.net_amount)}</td><td style={{padding:10,color:x.status==="paid"?"#087443":"#805d12"}}>{t(x.status)}</td><td style={{padding:10}}>{x.payment_reference?x.payment_method+" / "+x.payment_reference+" / "+x.payment_date:"—"}</td><td style={{padding:10}}><div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
    {data?.canPrepare&&x.status==="draft"?<button disabled={busy} style={{...button,padding:"7px 9px"}} onClick={()=>setForm({id:x.id,exit_event_id:String(x.exit_event_id),leave_encashment:String(x.leave_encashment),severance_pay:String(x.severance_pay),other_additions:String(x.other_additions),deductions:String(x.deductions),notes:x.notes||""})}>{t("Edit")}</button>:null}
    {data?.canApprove&&x.status==="draft"?<button disabled={busy} style={{...button,padding:"7px 9px",background:"#08775f",color:"#fff"}} onClick={()=>void submit({operation:"approve",id:x.id})}>{t("Approve")}</button>:null}
    {data?.canRecord&&x.status==="approved"?<button disabled={busy} style={{...button,padding:"7px 9px",background:"#1e607e",color:"#fff"}} onClick={()=>setPayment(v=>({...v,id:x.id}))}>{t("Record Payment")}</button>:null}
   </div></td></tr>)}
   {!data?.settlements.length?<tr><td colSpan={9} style={{padding:17,color:"var(--jos-muted)"}}>{t("No Final Settlement recorded yet.")}</td></tr>:null}
  </tbody></StudioTable></div></section>
  {payment.id>0&&data?.canRecord?<section style={card}><h2 style={{fontSize:17,marginTop:0}}>{t("Record Verified External Settlement Payment")}</h2>
   <form onSubmit={e=>{e.preventDefault();void submit({operation:"paid",...payment});}} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:11}}>
    <label style={{fontSize:12,fontWeight:700}}>{t("Method")}<select style={input} value={payment.payment_method} onChange={e=>setPayment(v=>({...v,payment_method:e.target.value}))}>{["bank_transfer","cash","bkash","nagad","cheque","other"].map(x=><option key={x} value={x}>{t(({bank_transfer:"Bank transfer",cash:"Cash",bkash:"bKash",nagad:"Nagad",cheque:"Cheque",other:"Other"} as Record<string,string>)[x]||x.replace("_"," "))}</option>)}</select></label>
    <label style={{fontSize:12,fontWeight:700}}>{t("Reference")}<input required style={input} minLength={4} maxLength={120} value={payment.payment_reference} onChange={e=>setPayment(v=>({...v,payment_reference:e.target.value}))}/></label>
    <label style={{fontSize:12,fontWeight:700}}>{t("Date")}<input required type="date" max={today()} style={input} value={payment.payment_date} onChange={e=>setPayment(v=>({...v,payment_date:e.target.value}))}/></label>
    <div style={{display:"flex",gap:8,alignItems:"end"}}><button disabled={busy} style={button}>{t("Record Paid")}</button><button type="button" style={{...button,background:"var(--workspace-soft-surface,color-mix(in srgb,var(--bg-surface,var(--jos-paper)) 94%,var(--color-text-main,var(--jos-ink))))",color:"var(--color-text-main,var(--jos-ink))"}} onClick={()=>setPayment(v=>({...v,id:0}))}>{t("Cancel")}</button></div>
   </form><p style={{fontSize:11,color:"var(--jos-muted)"}}>{t("This only records an already completed external payment; no money is sent from the ERP.")}</p></section>:null}
 </main>;
}
