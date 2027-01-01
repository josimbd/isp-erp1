import { StudioTable } from "../components/StudioTable";
import { useUiLanguage } from "../lib/use-ui-language";
import { useEffect, useState } from "react";
type LeaveRequest={id:number;staff_id:number;staff_name:string;leave_type:string;start_date:string;end_date:string;days:number;reason:string|null;status:string;created_at:string;approved_at:string|null};
type Policy={leave_type:string;annual_days:number|null;is_paid:number};
type Usage={leave_type:string;used:number};
type Data={success:boolean;error?:string;requests:LeaveRequest[];policies:Policy[];used:Usage[];canManage:boolean;ownStaffId:number;pendingCount:number;compOff?:{earned:number;used:number;pending:number}};
const input:React.CSSProperties={width:"100%",border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:9,padding:"11px",background:"var(--bg-surface,var(--jos-paper))",fontSize:13,color:"var(--color-text-main,var(--jos-ink))",minWidth:0};
const label:React.CSSProperties={display:"grid",gap:5,fontSize:12,fontWeight:750,color:"var(--color-text-main,var(--jos-ink))"};
const card:React.CSSProperties={background:"var(--bg-surface,var(--jos-paper))",border:"1px solid #dfe7f0",borderRadius:13,padding:17,minWidth:0};
const button:React.CSSProperties={border:0,borderRadius:8,padding:"10px 14px",background:"var(--workspace-action-bg,var(--color-primary,var(--jos-action)))",color:"var(--workspace-action-text,var(--color-on-primary,#fff))",fontWeight:700,cursor:"pointer"};
const today=()=>new Date(Date.now()+6*3600000).toISOString().slice(0,10);
const types=["annual","casual","sick","unpaid","comp_off","other"];
export default function LeaveManagement(){
  const { t } = useUiLanguage();
 const [year,setYear]=useState(Number(today().slice(0,4))),[scope,setScope]=useState("self");
 const [data,setData]=useState<Data|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[error,setError]=useState("");
 const [form,setForm]=useState({leave_type:"annual",start_date:today(),end_date:today(),reason:""});
 const [policyDraft,setPolicyDraft]=useState<Record<string,string>>({});
 async function load(){
  try{const r=await fetch("/api/hrm/leave?"+new URLSearchParams({year:String(year),scope}),{credentials:"same-origin",cache:"no-store"});
   const j=await r.json() as any;if(!r.ok||!j.success)throw Error(j.error||"Could not load leave requests");
   setData(j);setPolicyDraft(Object.fromEntries((j.policies||[]).map((p:Policy)=>[p.leave_type,p.annual_days===null?"":String(p.annual_days)])));setError("");
  }catch(e){setError(e instanceof Error?e.message:"Unable to load leave requests");setData(null);}
 }
 useEffect(()=>{void load();},[year,scope]);
 async function change(body:Record<string,unknown>){
  setBusy(true);setNotice("");setError("");
  try{const r=await fetch("/api/hrm/leave",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
   const j=await r.json() as any;if(!r.ok||!j.success)throw Error(j.error||"Request failed");setNotice(j.message||"Saved");
   await load();return true;
  }catch(e){setError(e instanceof Error?e.message:"Request failed");return false;}finally{setBusy(false);}
 }
 const usage=new Map((data?.used||[]).map(v=>[v.leave_type,Number(v.used)]));
 return <main className="erp-fluid-workspace" style={{display:"grid",gap:15,color:"var(--color-text-main,var(--jos-ink))"}}>
  <header><div style={{fontSize:12,color:"var(--jos-muted)"}}>JupiterBD ERP / HR &amp; Payroll</div><h1 style={{fontSize:25,margin:"5px 0"}}>{t("Leave Management")}</h1><p style={{fontSize:13,color:"var(--jos-muted)",margin:0}}>{t("Staff applications, approval workflow, yearly allowance and audit history. Dates are Bangladesh calendar dates.")}</p></header>
  {notice?<p role="status" style={{...card,borderColor:"#9cd4bb",color:"#116b4b"}}>{notice}</p>:null}
  {error?<p role="alert" style={{...card,borderColor:"#f0b4b4",color:"#9e2727"}}>{error}</p>:null}
  <section style={card}><h2 style={{fontSize:17,margin:"0 0 12px"}}>{t("Apply for leave")}</h2>
   {data?.compOff?<div style={{display:"flex",gap:12,flexWrap:"wrap",fontSize:13,marginBottom:14,padding:12,background:"#ecfdf5",borderRadius:9}}>
     <strong>Comp Off available: {Math.max(0,Number(data.compOff.earned||0)-Number(data.compOff.used||0)-Number(data.compOff.pending||0))} day(s)</strong>
     <span>Earned: {data.compOff.earned}</span><span>Used: {data.compOff.used}</span><span>Pending leave requests: {data.compOff.pending}</span>
     <a href="/modules/hrm-weekly-offs" style={{color:"#075985"}}>{t("Weekly-off ledger")}</a>
   </div>:null}
   <form onSubmit={async e=>{e.preventDefault();const ok=await change({operation:"create",...form});if(ok)setForm(v=>({...v,reason:""}));}} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10,alignItems:"end"}}>
    <label style={label}>{t("Leave type")}<select style={input} value={form.leave_type} onChange={e=>setForm(v=>({...v,leave_type:e.target.value}))}>{types.map(x=><option key={x} value={x}>{x.charAt(0).toUpperCase()+x.slice(1)}</option>)}</select></label>
    <label style={label}>{t("From")}<input required type="date" style={input} value={form.start_date} onChange={e=>setForm(v=>({...v,start_date:e.target.value}))}/></label>
    <label style={label}>{t("To")}<input required type="date" style={input} value={form.end_date} onChange={e=>setForm(v=>({...v,end_date:e.target.value}))}/></label>
    <label style={{...label,gridColumn:"1 / -1"}}>{t("Reason")}<textarea required rows={2} minLength={5} maxLength={1000} style={input} value={form.reason} onChange={e=>setForm(v=>({...v,reason:e.target.value}))} placeholder={t("Explain the leave request")}/></label>
    <button style={{...button,justifySelf:"start"}} disabled={busy}>{busy?"Saving…":"Submit Leave Request"}</button>
   </form><p style={{fontSize:11,color:"var(--jos-muted)",marginBottom:0}}>Comp Off requires an unused HR-approved worked weekly-off credit and may be requested for one normal workday at a time. All leave requests stay Pending until approved and never automatically change attendance or payroll.</p>
  </section>
  <section style={card}><div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:9,flexWrap:"wrap"}}><h2 style={{fontSize:17,margin:0}}>Leave balance · {year}</h2><input aria-label={t("Leave year")} type="number" min="2020" max="2100" style={{...input,width:105}} value={year} onChange={e=>setYear(Number(e.target.value)||Number(today().slice(0,4)))}/></div>
  <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(160px,1fr))",gap:10,marginTop:12}}>{(data?.policies||[]).map(p=><article key={p.leave_type} style={{border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:10,padding:12}}><strong style={{textTransform:"capitalize"}}>{p.leave_type}</strong><div style={{fontSize:21,fontWeight:800,margin:"7px 0"}}>{usage.get(p.leave_type)||0} <span style={{fontSize:12,color:"var(--jos-muted)"}}>{t("used days")}</span></div><small style={{color:"var(--jos-muted)"}}>{p.annual_days===null?"Entitlement not configured":p.annual_days+" days allowance · "+Math.max(0,p.annual_days-(usage.get(p.leave_type)||0))+" remaining"} · {p.is_paid?"Paid":"Unpaid"}</small></article>)}</div>
  </section>
  <section style={card}><div style={{display:"flex",justifyContent:"space-between",gap:8,alignItems:"center",flexWrap:"wrap"}}><h2 style={{fontSize:17,margin:"0 0 10px"}}>{t("Requests")}</h2>{data?.canManage?<div style={{display:"flex",gap:7}}><button style={{...button,background:scope==="self"?"#123b59":"#e6eef5",color:scope==="self"?"white":"#173047"}} onClick={()=>setScope("self")}>{t("My requests")}</button><button style={{...button,background:scope==="team"?"#123b59":"#e6eef5",color:scope==="team"?"white":"#173047"}} onClick={()=>setScope("team")}>Team · {data.pendingCount} pending</button></div>:null}</div>
   <div style={{overflowX:"auto"}}><StudioTable tableId="t1" style={{width:"100%",borderCollapse:"collapse",fontSize:12,minWidth:820}}><thead><tr style={{textAlign:"left",background:"var(--workspace-soft-surface,color-mix(in srgb,var(--bg-surface,var(--jos-paper)) 94%,var(--color-text-main,var(--jos-ink))))"}}>{["Employee","Type","From – To","Days","Reason","Status","Action"].map(x=><th style={{padding:10}} key={x}>{x}</th>)}</tr></thead><tbody>{(data?.requests||[]).map(r=><tr key={r.id} style={{borderBottom:"1px solid #ecf0f4"}}><td style={{padding:10,fontWeight:650}}>{r.staff_name}</td><td style={{padding:10,textTransform:"capitalize"}}>{r.leave_type}</td><td style={{padding:10}}>{r.start_date} – {r.end_date}</td><td style={{padding:10}}>{r.days}</td><td style={{padding:10,maxWidth:230,overflowWrap:"anywhere"}}>{r.reason||"—"}</td><td style={{padding:10,fontWeight:750,color:r.status==="approved"?"#087443":r.status==="pending"?"#a16207":"#64748b"}}>{r.status}</td><td style={{padding:10}}>{r.status==="pending"?<div style={{display:"flex",gap:6}}>
    {r.staff_id===data?.ownStaffId?<button disabled={busy} style={{...button,background:"var(--workspace-soft-surface,color-mix(in srgb,var(--bg-surface,var(--jos-paper)) 94%,var(--color-text-main,var(--jos-ink))))",color:"#b42318"}} onClick={()=>void change({operation:"cancel",id:r.id})}>{t("Cancel")}</button>:data?.canManage?<><button disabled={busy} style={{...button,background:"#0b7a5f",color:"#fff"}} onClick={()=>void change({operation:"decide",id:r.id,decision:"approved"})}>{t("Approve")}</button><button disabled={busy} style={{...button,background:"#a33b35",color:"#fff"}} onClick={()=>void change({operation:"decide",id:r.id,decision:"rejected"})}>{t("Reject")}</button></>:null}</div>:null}</td></tr>)}{!data?.requests.length?<tr><td colSpan={7} style={{padding:18,color:"var(--jos-muted)"}}>{t("No leave requests for this year and scope.")}</td></tr>:null}</tbody></StudioTable></div>
  </section>
  {data?.canManage?<section style={card}><h2 style={{fontSize:17,margin:"0 0 8px"}}>{t("HR leave policies")}</h2><p style={{fontSize:12,color:"var(--jos-muted)"}}>Enter authorized annual entitlements. Leave blank if the allowance is not configured; do not treat blank as unlimited. Only approved requests count as used.</p><div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(190px,1fr))",gap:10}}>{data.policies.filter(x=>x.leave_type!=="unpaid").map(p=><label key={p.leave_type} style={label}><span style={{textTransform:"capitalize"}}>{p.leave_type} · annual days</span><input type="number" min="0" max="366" step="0.5" style={input} value={policyDraft[p.leave_type]??""} onChange={e=>setPolicyDraft(v=>({...v,[p.leave_type]:e.target.value}))} placeholder={t("Not configured")}/><button disabled={busy} style={{...button,padding:"8px 10px"}} onClick={()=>void change({operation:"policy",leave_type:p.leave_type,annual_days:policyDraft[p.leave_type]??""})}>{t("Save allowance")}</button></label>)}</div></section>:null}
 </main>;
}
