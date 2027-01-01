import { StudioTable } from "../components/StudioTable";
import { useUiLanguage } from "../lib/use-ui-language";
import {useEffect,useState} from "react";

type WeeklyRow={
 staff_id:number;staff_name:string;weekday:number|null;effective_from:string|null;
 off_dates:string[];worked_dates:string[];partial_dates:string[];pending_dates:string[];
 approved_dates:string[];earned:number;used:number;balance:number;
 absent_days:number;needs_roster_days:number;present_dates:number;full_month_roster:boolean;can_self_punch:boolean;
};
type Data={success:boolean;month:string;standardHours:number;canManage:boolean;rows:WeeklyRow[];needsReview:number;note:string;error?:string};
const localDate=()=>new Date(Date.now()+6*3600000).toISOString().slice(0,10);
const monthNow=()=>localDate().slice(0,7);
const currentMonthStart=()=>monthNow()+"-01";
const weekdays=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
const input:React.CSSProperties={padding:"10px 9px",border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:9,background:"var(--bg-surface,var(--jos-paper))",color:"var(--color-text-main,var(--jos-ink))",fontSize:14,minWidth:0};
const button:React.CSSProperties={padding:"10px 12px",background:"var(--workspace-action-bg,var(--color-primary,var(--jos-action)))",color:"var(--workspace-action-text,var(--color-on-primary,#fff))",fontSize:13,fontWeight:700,border:0,borderRadius:9,cursor:"pointer"};
const section:React.CSSProperties={padding:16,background:"var(--bg-surface,var(--jos-paper))",border:"1px solid #e1e7ee",borderRadius:13};
const stat:React.CSSProperties={border:"1px solid #dce8f0",borderRadius:9,padding:10,background:"#f6faff"};

export default function HrmWeeklyOffs(){
  const { t } = useUiLanguage();
 const [month,setMonth]=useState(monthNow),[effective,setEffective]=useState(currentMonthStart);
 const [draftDays,setDraftDays]=useState<Record<number,string>>({});
 const [data,setData]=useState<Data|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const selected=(r:WeeklyRow)=>draftDays[r.staff_id]??(r.weekday===null?"":String(r.weekday));
 async function load(){
  try{
   const response=await fetch("/api/hrm/weekly-offs?month="+encodeURIComponent(month),{credentials:"same-origin",cache:"no-store"});
   const next=await response.json() as Data;
   if(!response.ok||!next.success)throw Error(next.error||"Could not load weekly-off roster");
   setData(next);setError("");
  }catch(e){setData(null);setError(e instanceof Error?e.message:"Could not load weekly-off roster");}
 }
 useEffect(()=>{void load();},[month]);
 const changeMonth=(newMonth:string)=>{
  setMonth(newMonth);
  setEffective(newMonth===monthNow()?newMonth+"-01":localDate());
  setDraftDays({});
 };
 async function change(payload:Record<string,unknown>){
  setBusy(true);setError("");setNotice("");
  try{
   const r=await fetch("/api/hrm/weekly-offs",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
   const j=await r.json() as any;
   if(!r.ok||!j.success)throw Error(j.error||"Unable to save");
   setNotice(j.message||"Saved");setDraftDays({});await load();
  }catch(e){setError(e instanceof Error?e.message:"Unable to save");}finally{setBusy(false);}
 }
 const saveRoster=(r:WeeklyRow)=>{
  const day=selected(r);
  if(day===""){setError("Choose the scheduled weekly-off weekday for "+r.staff_name);return;}
  void change({operation:"set_roster",staff_id:r.staff_id,weekday:Number(day),effective_from:effective});
 };
 const daySelect=(r:WeeklyRow)=><select aria-label={"Weekly off weekday for "+r.staff_name} disabled={busy||!data?.canManage}
  value={selected(r)} onChange={e=>setDraftDays(v=>({...v,[r.staff_id]:e.target.value}))} style={{...input,width:"100%"}}>
   <option value="">{t("Choose weekday")}</option>{weekdays.map((w,i)=><option key={w} value={String(i)}>{w}</option>)}
  </select>;
 const approve=(r:WeeklyRow)=><>{data?.canManage?r.pending_dates.map(date=><button key={date} type="button" disabled={busy}
  style={{...button,padding:"7px 10px",background:"#087443",color:"#fff"}} onClick={()=>void change({operation:"approve_comp_off",staff_id:r.staff_id,work_date:date})}>Approve Comp Off · {date}</button>):null}</>;
 const configured=(data?.rows||[]).filter(r=>r.full_month_roster).length;
 const pending=Number(data?.needsReview||0);
 return <main className="erp-fluid-workspace" style={{display:"grid",gap:13,color:"var(--color-text-main,var(--jos-ink))",minWidth:0}}>
  <style>{`@media(max-width:760px){
    .hrm-weekly-off-desktop{display:none!important}
    .hrm-weekly-off-mobile{display:grid!important;grid-template-columns:minmax(0,1fr);gap:12px}
    .hrm-weekly-off-month-row{align-items:stretch!important}
    .hrm-weekly-off-month-row label{flex:1;min-width:0}
    .hrm-weekly-off-month-row input{width:100%!important;box-sizing:border-box}
  }`}</style>
  <header>
   <div style={{fontSize:12,color:"var(--jos-muted)"}}>JupiterBD ERP / HR &amp; Payroll</div>
   <h1 style={{fontSize:23,margin:"5px 0"}}>Weekly Off &amp; Compensatory Leave</h1>
   <p style={{fontSize:13,color:"var(--jos-muted)"}}>ISP policy: four scheduled weekly offs each month. Every employee's actual weekly-off day must be assigned by HR. Unassigned dates are not automatically treated as absence or deducted from salary.</p>
  </header>
  {error?<div role="alert" style={{...section,color:"#a32626",borderColor:"#edb7b7"}}>{error}</div>:null}
  {notice?<div role="status" style={{...section,color:"#087443",borderColor:"#aedfca"}}>{notice}</div>:null}
  <section style={{...section,display:"grid",gap:13}}>
   <div className="hrm-weekly-off-month-row" style={{display:"flex",alignItems:"end",gap:12,flexWrap:"wrap"}}>
    <label style={{display:"grid",gap:5,fontSize:12,fontWeight:700}}>{t("Reporting month")}
     <input aria-label={t("Reporting month")} type="month" value={month} onChange={e=>changeMonth(e.target.value)} style={input}/>
    </label>
    {data?.canManage?<label style={{display:"grid",gap:5,fontSize:12,fontWeight:700}}>{t("Roster effective date")}
     <input aria-label={t("Roster effective date")} type="date" min={currentMonthStart()} value={effective}
      onChange={e=>setEffective(e.target.value)} style={input}/>
    </label>:null}
   </div>
   {data?.canManage?<p style={{margin:0,fontSize:12,color:"#8a5314"}}>
    Historical correction: choose an employee's actual weekly-off weekday, then Save Roster. This can classify earlier missing days as Absent; do not backdate without checking their previous duty schedule. Payroll months already generated are protected.
   </p>:null}
   <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(140px,1fr))",gap:9}}>
    <div style={stat}><div style={{fontSize:12}}>{t("Staff")}</div><strong style={{fontSize:22}}>{data?.rows.length??"—"}</strong></div>
    <div style={stat}><div style={{fontSize:12}}>{t("Full-month rosters")}</div><strong style={{fontSize:22}}>{configured}</strong></div>
    <div style={{...stat,background:pending?"var(--brand-warning-bg)":"var(--brand-positive-bg)",color:pending?"var(--brand-warning-ink)":"var(--brand-positive-ink)"}}><div style={{fontSize:12}}>{t("Needs Roster days")}</div><strong style={{fontSize:22}}>{pending}</strong><div style={{fontSize:11,color:"inherit"}}>{t("Not confirmed Absent")}</div></div>
   </div>
   {pending>0?<p style={{fontSize:13,color:"#92400e",margin:0}}>
     {pending} past date(s) need roster review. Assign each staff member's real weekly-off day and effective date below to resolve them.
   </p>:null}
   <div className="hrm-weekly-off-mobile" style={{display:"none"}}>
    {(data?.rows||[]).map(r=><article key={r.staff_id} style={{...stat,background:"var(--bg-surface,var(--jos-paper))",display:"grid",gap:11}}>
     <div style={{display:"flex",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}>
      <strong style={{fontSize:16}}>{r.staff_name}</strong>
      <span style={{fontSize:12,color:r.needs_roster_days?"#92400e":"#087443"}}>{r.needs_roster_days?String(r.needs_roster_days)+" days need roster":"Roster review clear"}</span>
     </div>
     <div style={{display:"grid",gridTemplateColumns:"repeat(3,minmax(0,1fr))",gap:7}}>
      {([["Present",r.present_dates],["Absent",r.absent_days],["Weekly Off",r.off_dates.length]] as const).map(([name,value])=>
       <div key={name} style={{padding:8,borderRadius:8,background:"#eaf3fa"}}>
        <div style={{fontSize:11,color:"#43576d"}}>{name}</div><strong style={{fontSize:20}}>{value}</strong>
       </div>)}
     </div>
     {data?.canManage?<div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) auto",gap:8,alignItems:"center"}}>
      {daySelect(r)}<button type="button" disabled={busy||!selected(r)} onClick={()=>saveRoster(r)} style={button}>{t("Save Roster")}</button>
     </div>:<p>{r.weekday===null?"Not configured":weekdays[r.weekday]}</p>}
     <div style={{fontSize:12,color:"var(--jos-muted)"}}>
      Effective: {r.effective_from||"Not set"} · Scheduled off: {r.off_dates.join(", ")||"—"}
     </div>
     <div style={{fontSize:12,color:r.can_self_punch?"#087443":"#a32626"}}>
       {t("Dashboard GPS attendance:")} <strong>{r.can_self_punch?"Permission enabled":"Permission not granted"}</strong>
       {!r.can_self_punch?<span> · <a href="/staff-permissions">Staff &amp; Permissions</a></span>:null}
     </div>
     {r.worked_dates.length>0?<div style={{fontSize:12}}>{t("Worked on weekly off:")} <b>{r.worked_dates.length}</b></div>:null}
     {r.partial_dates.length>0?<div style={{fontSize:12,color:"#92400e"}}>Partial off-day shifts pending review: {r.partial_dates.length}</div>:null}
     <div style={{fontSize:12}}>Comp Off: Earned {r.earned} · Used {r.used} · Available <strong>{r.balance}</strong></div>
     {r.pending_dates.length?<div style={{display:"flex",gap:8,flexWrap:"wrap"}}>{approve(r)}</div>:null}
    </article>)}
   </div>
   <div className="hrm-weekly-off-desktop" style={{overflowX:"auto"}}>
    <StudioTable tableId="t1" style={{width:"100%",minWidth:980,borderCollapse:"collapse",fontSize:12}}>
     <thead><tr style={{textAlign:"left",background:"var(--workspace-soft-surface,color-mix(in srgb,var(--bg-surface,var(--jos-paper)) 94%,var(--color-text-main,var(--jos-ink))))"}}>
      {["Staff","Weekly off day","Effective / Scheduled off","Present","Absent","Needs Roster","Dashboard Punch","Off Worked","Comp Off balance","Action"].map(t=><th key={t} style={{padding:10}}>{t}</th>)}
     </tr></thead>
     <tbody>{(data?.rows||[]).map(r=><tr key={r.staff_id} style={{borderBottom:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))"}}>
      <td style={{padding:10,fontWeight:700}}>{r.staff_name}</td>
      <td style={{padding:10,minWidth:125}}>{data?.canManage?daySelect(r):(r.weekday===null?"Not configured":weekdays[r.weekday])}</td>
      <td style={{padding:10}}>{r.effective_from||"Not set"}<div style={{fontSize:11,color:"var(--jos-muted)"}}>{r.off_dates.join(", ")||"—"}</div></td>
      <td style={{padding:10}}>{r.present_dates}</td><td style={{padding:10}}>{r.absent_days}</td>
      <td style={{padding:10,color:r.needs_roster_days?"#92400e":"#087443",fontWeight:800}}>{r.needs_roster_days}</td>
      <td style={{padding:10,color:r.can_self_punch?"#087443":"#a32626",fontWeight:700}}>{r.can_self_punch?"Enabled":<a href="/staff-permissions">{t("Grant access")}</a>}</td>
      <td style={{padding:10}}>{r.worked_dates.length}</td><td style={{padding:10}}>{r.balance}</td>
      <td style={{padding:10,minWidth:135,display:"grid",gap:7}}>
       {data?.canManage?<button type="button" disabled={busy||!selected(r)} onClick={()=>saveRoster(r)} style={button}>{t("Save Roster")}</button>:null}
       {approve(r)}
      </td>
     </tr>)}</tbody>
    </StudioTable>
   </div>
   {data&&!data.rows.length?<p style={{fontSize:13,color:"var(--jos-muted)"}}>{t("No employees in your authorized Branch / POP scope.")}</p>:null}
   <p style={{fontSize:12,color:"var(--jos-muted)",margin:0}}>{data?.note}</p>
  </section>
  <section style={section}>
   <strong>{t("Attendance and compensatory leave")}</strong>
   <p style={{fontSize:13}}>{t("Only verified full-day work on a scheduled off can earn Comp Off after HR approval. For attendance calculations, see")} <a href="/modules/hrm-attendance-report">{t("Attendance Report")}</a>. Staff can request earned Comp Off from <a href="/modules/leave">{t("Leave Management")}</a>. No automatic cash payout or payroll history rewrite.</p>
  </section>
 </main>;
}
