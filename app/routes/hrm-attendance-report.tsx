import { StudioTable } from "../components/StudioTable";
import { useUiLanguage } from "../lib/use-ui-language";
import {MAX_MIXED_ATTENDANCE_SECONDS} from "../lib/hrm-mixed-attendance";
import {useEffect,useRef,useState} from "react";
import {useStaffListRefresh} from "../components/use-staff-list-refresh";
import HrmAttendanceHistory from "./hrm-attendance-history";
import EmployeeTracking,{trackingUiAvailable} from "../components/EmployeeTracking";
type ReportRow={staff_id:number;staff_name:string;staff_username:string;department:string;recorded_days:number;present_days:number;absent_days:number;late_days:number;work_hours:number;overtime_hours:number;weekly_off_days:number;weekly_off_worked:number;unconfigured_days:number;unverified_days:number;paid_leave_days:number;unpaid_leave_days:number;scheduled_workdays:number;lunch_minutes:number;lunch_days:number};
type Summary={staff:number;present:number;absent:number;unconfigured:number;unverified:number;paidLeave:number;unpaidLeave:number;scheduledWorkdays:number;weeklyOff:number;late:number;hours:number;overtime:number;lunchMinutes:number;lunchDays:number};
type Rule={id:number;rule_name:string;monthly_working_days:number;standard_work_hours:number;overtime_multiplier:number;absent_deduction_enabled:number;late_grace_minutes:number};
const panel:React.CSSProperties={background:"var(--bg-surface,var(--jos-paper))",border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:13,padding:17};
const input:React.CSSProperties={width:"100%",padding:10,border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:8,color:"var(--color-text-main,var(--jos-ink))"};
const label:React.CSSProperties={display:"grid",gap:6,fontSize:12,fontWeight:700,color:"var(--color-text-main,var(--jos-ink))"};
const button:React.CSSProperties={border:0,borderRadius:8,padding:"10px 14px",background:"var(--workspace-action-bg,var(--color-primary,var(--jos-action)))",color:"var(--workspace-action-text,var(--color-on-primary,#fff))",fontWeight:700,cursor:"pointer"};
const monthNow=()=>new Date(Date.now()+6*3600000).toISOString().slice(0,7);
export default function HrmAttendanceReport(){
  const { t } = useUiLanguage();
 const [month,setMonth]=useState(monthNow()),[rows,setRows]=useState<ReportRow[]>([]),[summary,setSummary]=useState<Summary|null>(null),[canExport,setCanExport]=useState(false),[canTrack,setCanTrack]=useState(false),[rule,setRule]=useState<Rule|null>(null);
 const [reportTab,setReportTab]=useState<"summary"|"sources"|"tracking">(()=>{
  if(typeof window==="undefined")return "summary";
  const tab=new URLSearchParams(window.location.search).get("tab");
  return tab==="sources"?"sources":tab==="tracking"?"tracking":"summary";
 });
 const [trackingDenied,setTrackingDenied]=useState(false);
 const trackingVisible=canTrack&&trackingUiAvailable&&!trackingDenied;
 const activeTab=reportTab==="tracking"&&!trackingVisible?"summary":reportTab;
 const [activeCard,setActiveCard]=useState<keyof Summary|null>(()=>{const metric=new URLSearchParams(typeof window==="undefined"?"":window.location.search).get("metric");return (["staff","present","absent","unconfigured","unverified","paidLeave","unpaidLeave","scheduledWorkdays","weeklyOff","late","hours","overtime","lunchMinutes","lunchDays"] as string[]).includes(metric||"")?metric as keyof Summary:null;});
 const [canManageMixedSource,setCanManageMixedSource]=useState(false),[tolerance,setTolerance]=useState("0");
 const [canManage,setCanManage]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(""),[message,setMessage]=useState("");
 const [detailDate,setDetailDate]=useState(""),[selected,setSelected]=useState<{id:number;name:string;username:string}|null>(null),[details,setDetails]=useState<{date:string;status:string;check_in:string|null;check_out:string|null;check_in_source:string|null;check_out_source:string|null;work_hours:number;overtime_hours:number;break_minutes:number|null;lunch_out:string|null;lunch_in:string|null;notes:string|null;reviewable?:boolean;review_decision?:string|null;review_reason?:string|null;reviewed_by_name?:string|null;reviewed_at?:string|null}[]>([]),[detailBusy,setDetailBusy]=useState(false),[detailError,setDetailError]=useState(""),[canReviewDetail,setCanReviewDetail]=useState(false),[reviewBusy,setReviewBusy]=useState(false),[reviewDrafts,setReviewDrafts]=useState<Record<string,{decision:string;reason:string}>>({});
 async function openDetails(id:number,name:string,username:string){
  setSelected({id,name,username});setDetailDate("");setDetails([]);setDetailError("");setReviewDrafts({});setCanReviewDetail(false);setDetailBusy(true);
  try{
   const response=await fetch("/api/hrm/attendance-report?"+new URLSearchParams({month,staff_id:String(id)}),{credentials:"same-origin",cache:"no-store"});
   const data=await response.json() as any;
   if(!response.ok||!data.success)throw Error(data.error||"Attendance details unavailable");
   setDetails(data.records||[]);setCanReviewDetail(!!data.canReview);if(data.unconfigured_dates?.length){setMessage(data.unconfigured_dates.length+" past day(s) need a documented weekly-off roster before absence can be finalized.");}
  }catch(e){setDetailError(e instanceof Error?e.message:"Could not load attendance details");}
  finally{setDetailBusy(false);}
 }
 async function saveDayReview(row:{date:string}){
  if(!selected||reviewBusy)return;
  const draft=reviewDrafts[row.date],current=details.find(d=>d.date===row.date),decision=draft?.decision||current?.review_decision||"",reason=(draft?.reason??current?.review_reason??"").trim();
  if(!decision||reason.length<3){setDetailError("Choose Present or Absent and enter a review reason of at least 3 characters.");return;}
  setReviewBusy(true);setDetailError("");
  try{
   const response=await fetch("/api/hrm/attendance-report",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({intent:"review_day",staff_id:selected.id,work_date:row.date,decision,reason})});
   const result=await response.json() as any;if(!response.ok||!result.success)throw Error(result.error||"Attendance review failed");
   setMessage(result.message||"Attendance review saved with audit history.");await openDetails(selected.id,selected.name,selected.username);
  }catch(e){setDetailError(e instanceof Error?e.message:"Attendance review failed");}finally{setReviewBusy(false);}
 }

 const pendingReport=useRef<Promise<void>|null>(null),latestMonth=useRef(month);
 latestMonth.current=month;
 async function load(quiet=false){
  const selectedMonth=month;
  while(pendingReport.current){if(quiet)return;try{await pendingReport.current;}catch{}if(latestMonth.current!==selectedMonth)return;}
  const task=(async()=>{
   try{
    const report=fetch("/api/hrm/attendance-report?month="+encodeURIComponent(selectedMonth),{credentials:"same-origin",cache:"no-store"});
    const payroll=quiet?Promise.resolve(null):fetch("/api/hrm/payroll-rules",{credentials:"same-origin",cache:"no-store"});
    const [a,b]=await Promise.all([report,payroll]);
    if(latestMonth.current!==selectedMonth)return;
    if(a.status===401||a.status===403){setRows([]);setSummary(null);setCanTrack(false);setCanExport(false);}
    const ra=await a.json() as {success?:boolean;error?:string;records?:ReportRow[];summary:Summary;canExport?:boolean;canTrack?:boolean};
    if(latestMonth.current!==selectedMonth)return;
    if(!a.ok||!ra.success)throw Error(ra.error||"HR attendance report unavailable");
    setRows(ra.records||[]);setSummary(ra.summary);setCanExport(!!ra.canExport);setCanTrack(!!ra.canTrack);
    if(!quiet&&b){
     const rb=await b.json() as {success?:boolean;rule?:Rule;canManage?:boolean;canManageMixedSource?:boolean;mixedSourceToleranceSeconds?:number};
     if(latestMonth.current!==selectedMonth)return;
     setError("");
     if(b.ok&&rb.success){setRule(rb.rule||null);setCanManage(!!rb.canManage);setCanManageMixedSource(!!rb.canManageMixedSource);setTolerance(String(rb.mixedSourceToleranceSeconds??0));}
     else{setRule(null);setCanManage(false);setCanManageMixedSource(false);}
    }
   }catch(error){if(quiet)throw error;if(latestMonth.current===selectedMonth){setError(error instanceof Error?error.message:"Report unavailable");setRows([]);setSummary(null);setCanTrack(false);}}
  })();
  pendingReport.current=task;
  try{await task;}finally{if(pendingReport.current===task)pendingReport.current=null;}
 }
 useEffect(()=>{setSelected(null);setDetails([]);void load();},[month]);
 useStaffListRefresh({revalidator:{state:"idle",revalidate:()=>load(true)},navigation:{state:"idle"},root:".j-content",revision:rows,
  refreshKey:month,defaultInterval:120_000,active:activeTab==="summary",busy:!!(busy||selected||detailBusy||reviewBusy),guard:()=>!pendingReport.current});
 async function saveRule(e:React.FormEvent<HTMLFormElement>){
  e.preventDefault();if(!rule)return;setBusy(true);setError("");setMessage("");
  try{const r=await fetch("/api/hrm/payroll-rules",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({...rule,absent_deduction_enabled:Boolean(Number(rule.absent_deduction_enabled))})});
   const j=await r.json() as any;if(!r.ok||!j.success)throw Error(j.error||"Could not update payroll rules");
   setMessage(j.message||"Saved");await load();
  }catch(e){setError(e instanceof Error?e.message:"Unable to save settings");}finally{setBusy(false);}
 }
 async function saveTolerance(e:React.FormEvent<HTMLFormElement>){
  e.preventDefault();const seconds=Number(tolerance);if(!canManageMixedSource||!/^\d+$/.test(tolerance)||!Number.isSafeInteger(seconds)||seconds>MAX_MIXED_ATTENDANCE_SECONDS)return;
  setBusy(true);setError("");setMessage("");
  try{const r=await fetch("/api/hrm/payroll-rules",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation:"mixed_source_tolerance",seconds})});
   const j=await r.json() as {success:boolean;error?:string;message?:string};if(!r.ok||!j.success)throw Error(j.error||t("Settings unavailable"));setMessage(t(j.message||"Saved"));await load();
  }catch(e){setError(e instanceof Error?e.message:t("Settings unavailable"));}finally{setBusy(false);}
 }
 const timeFirst=(v:string|null)=>{if(!v)return "—";const match=v.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(.*)$/);return match?match[2]+" · "+match[1]+(match[3]?" "+match[3]:""):v;};
 const fmt=(v:unknown)=>Number(v||0).toLocaleString("en-BD",{maximumFractionDigits:2});
 const rowMetric=(r:ReportRow,key:keyof Summary)=>key==="staff"?1:key==="present"?r.present_days:key==="absent"?r.absent_days:key==="unconfigured"?r.unconfigured_days:key==="unverified"?r.unverified_days:key==="paidLeave"?r.paid_leave_days:key==="unpaidLeave"?r.unpaid_leave_days:key==="scheduledWorkdays"?r.scheduled_workdays:key==="weeklyOff"?r.weekly_off_days:key==="late"?r.late_days:key==="hours"?r.work_hours:key==="overtime"?r.overtime_hours:key==="lunchMinutes"?r.lunch_minutes:r.lunch_days;
 return <main className="erp-fluid-workspace" style={{display:"grid",gap:15,color:"var(--color-text-main,var(--jos-ink))"}}>
  <style>{`@media(max-width:700px){
 .attendance-desktop-table{display:none!important}
 .attendance-mobile-list{display:grid!important;grid-template-columns:1fr;gap:10px}
 .attendance-summary-cards{grid-template-columns:repeat(2,minmax(0,1fr))!important}
 .attendance-report-toolbar{display:grid!important;grid-template-columns:minmax(0,1fr);width:100%}
 .attendance-report-controls{display:grid!important;grid-template-columns:minmax(0,1fr) minmax(0,1fr);width:100%;gap:8px}
 .attendance-report-controls input,.attendance-report-controls button{min-width:0!important;width:100%!important;box-sizing:border-box!important}
 .attendance-report-controls button{white-space:nowrap!important;padding:10px 8px!important}
}
@media print{
 .attendance-desktop-table{display:block!important}
 .attendance-mobile-list{display:none!important}
 .attendance-report-toolbar{display:block!important}
}
   @media print { @page { size: A4 landscape; margin: 12mm; } body { background: white !important; } header, nav, aside, button, input, form, .attendance-card-details { display: none !important; } .attendance-summary-cards button { display: block !important; border: 1px solid #ddd !important; print-color-adjust: exact; -webkit-print-color-adjust: exact; } main { max-width: 100% !important; } section { break-inside: avoid; } table { min-width: 0 !important; font-size: 10px !important; } }`}</style>
  <header><div style={{fontSize:12,color:"var(--jos-muted)"}}>JupiterBD ERP / HR &amp; Payroll</div><h1 style={{fontSize:25,margin:"6px 0"}}>Attendance Reports &amp; Payroll Rules</h1><p style={{fontSize:13,margin:"8px 0"}}><a href="/modules/hrm-weekly-offs" style={{color:"#075985",fontWeight:700}}>Manage Weekly Off &amp; Comp Off →</a></p><p style={{fontSize:13,color:"var(--jos-muted)"}}>{t("Real recorded staff attendance only. Scope is enforced by HR permissions and staff Branch/POP assignments.")}</p></header>
  <nav aria-label={t("Attendance report sections")} style={{display:"flex",flexWrap:"wrap",gap:8,margin:"0 0 2px"}}>
   {([["summary","Attendance Report"],["sources","Source History · Selfie & GPS"],...(trackingVisible?[["tracking","Employee Tracking"]] as const:[])] as const).map(([key,title])=>
    <button key={key} type="button" aria-current={activeTab===key?"page":undefined} onClick={()=>setReportTab(key)}
     style={{...button,background:activeTab===key?"#12425f":"#eaf2f8",color:activeTab===key?"#fff":"#20516b",border:activeTab===key?"2px solid #12425f":"2px solid #d6e5f0",padding:"9px 12px",fontSize:13}}>
     {title}
    </button>)}
  </nav>
  {activeTab==="sources"?<HrmAttendanceHistory embedded reportMonth={month}/>:activeTab==="tracking"&&trackingVisible?<EmployeeTracking onUnavailable={()=>{setTrackingDenied(true);setReportTab("summary");}}/>:<>
  {message?<p role="status" style={{...panel,color:"#087443"}}>{message}</p>:null}
  {error?<p role="alert" style={{...panel,color:"#a33b35",borderColor:"#e5b5b5"}}>{error}</p>:null}
  <section style={{...panel,minWidth:0,boxSizing:"border-box"}}><div className="attendance-report-toolbar" style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,flexWrap:"wrap",minWidth:0}}><h2 style={{fontSize:17,margin:0}}>{t("Monthly Attendance")}</h2><div className="attendance-report-controls" style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",minWidth:0,maxWidth:"100%"}}><input aria-label={t("Attendance month")} type="month" style={{...input,width:155,minWidth:0,boxSizing:"border-box"}} value={month} onChange={e=>setMonth(e.target.value)}/>{canExport?<button type="button" aria-label={t("Export attendance report as PDF")} onClick={()=>window.print()} style={{...button,whiteSpace:"nowrap",flexShrink:0}}>{t("Export PDF")}</button>:null}</div></div>
  {summary?<div className="attendance-summary-cards" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(145px,1fr))",gap:10,margin:"15px 0"}}>{([
   {key:"staff",title:"Staff",value:summary.staff,bg:"#e0f2fe",fg:"#075985"},
   {key:"present",title:"Present",value:summary.present,bg:"#dcfce7",fg:"#166534"},
   {key:"absent",title:"Absent",value:summary.absent,bg:"#fee2e2",fg:"#991b1b"},
   {key:"unconfigured",title:"Needs Roster",value:summary.unconfigured,bg:"#fef3c7",fg:"#854d0e"},
   {key:"unverified",title:"Missing / Unverified",value:summary.unverified,bg:"#ffedd5",fg:"#9a3412"},
   {key:"paidLeave",title:"Paid Leave",value:summary.paidLeave,bg:"#dcfce7",fg:"#166534"},
   {key:"unpaidLeave",title:"Unpaid Leave",value:summary.unpaidLeave,bg:"#fee2e2",fg:"#991b1b"},
   {key:"scheduledWorkdays",title:"Scheduled Workdays",value:summary.scheduledWorkdays,bg:"#e0f2fe",fg:"#075985"},
   {key:"weeklyOff",title:"Weekly Off",value:summary.weeklyOff,bg:"#ede9fe",fg:"#5b21b6"},
   {key:"late",title:"Late",value:summary.late,bg:"#fef3c7",fg:"#92400e"},
   {key:"hours",title:"Work Hours",value:summary.hours,bg:"#ede9fe",fg:"#5b21b6"},
   {key:"overtime",title:"Overtime Hours",value:summary.overtime,bg:"#fce7f3",fg:"#9d174d"},
   {key:"lunchMinutes",title:"Lunch Minutes",value:summary.lunchMinutes,bg:"#f1f5f9",fg:"#334155"},
   {key:"lunchDays",title:"Lunch Days",value:summary.lunchDays,bg:"#f1f5f9",fg:"#334155"}
  ] as const).map(c=><button key={c.key} type="button" aria-pressed={activeCard===c.key} onClick={()=>{setActiveCard(activeCard===c.key?null:c.key);setSelected(null);}} style={{border:activeCard===c.key?"2px solid "+c.fg:"2px solid transparent",background:c.bg,color:c.fg,padding:14,borderRadius:10,textAlign:"left",cursor:"pointer",minHeight:86}}><span style={{display:"block",fontSize:13,fontWeight:700}}>{c.title}</span><strong style={{display:"block",fontSize:25,marginTop:5}}>{fmt(c.value)}</strong><span style={{fontSize:11}}>{t("View details")}</span></button>)}</div>:null}
  {activeCard?<div className="attendance-card-details" style={{border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:10,padding:12,marginBottom:12,background:"var(--workspace-soft-surface,color-mix(in srgb,var(--bg-surface,var(--jos-paper)) 94%,var(--color-text-main,var(--jos-ink))))"}}><div style={{display:"flex",justifyContent:"space-between",gap:8,alignItems:"center"}}><h3 style={{margin:0,fontSize:16}}>{({staff:"Staff",present:"Present",absent:"Absent",unconfigured:"Needs Roster",unverified:"Missing / Unverified",paidLeave:"Paid Leave",unpaidLeave:"Unpaid Leave",scheduledWorkdays:"Scheduled Workdays",weeklyOff:"Weekly Off",late:"Late",hours:"Work Hours",overtime:"Overtime Hours",lunchMinutes:"Lunch Minutes",lunchDays:"Lunch Days"} as Record<keyof Summary,string>)[activeCard]} — {month}</h3><button type="button" onClick={()=>setActiveCard(null)} style={{...button,padding:"6px 10px"}}>{t("Close")}</button></div>
   <p style={{fontSize:12,color:"var(--color-text-main,var(--jos-ink))",margin:"8px 0"}}>{activeCard==="staff"?"All staff in your authorized scope.":activeCard==="hours"||activeCard==="overtime"?"Staff with recorded hours in this category.":"Staff with recorded attendance in this category."}</p>
   <div style={{overflowX:"auto"}}><StudioTable tableId="t1" style={{width:"100%",minWidth:350,borderCollapse:"collapse",fontSize:13}}><thead><tr><th style={{textAlign:"left",padding:8}}>{t("Staff")}</th><th style={{textAlign:"left",padding:8}}>{t("Username")}</th><th style={{textAlign:"left",padding:8}}>{t("Department")}</th><th style={{textAlign:"right",padding:8}}>{t("Value")}</th><th style={{padding:8}}>{t("Daily details")}</th></tr></thead><tbody>{rows.filter(r=>activeCard==="staff"||rowMetric(r,activeCard)>0).map(r=><tr key={r.staff_id} style={{borderTop:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))"}}><td style={{padding:8}}>{r.staff_name}</td><td style={{padding:8}}>{r.staff_username||"—"}</td><td style={{padding:8}}>{r.department||"—"}</td><td style={{padding:8,textAlign:"right"}}>{fmt(rowMetric(r,activeCard))}</td><td style={{padding:8,textAlign:"center"}}><button type="button" disabled={!r.recorded_days&&!r.absent_days&&!r.unconfigured_days&&!r.unverified_days} onClick={()=>void openDetails(r.staff_id,r.staff_name,r.staff_username)} style={{border:0,background:"transparent",color:"#075985",textDecoration:"underline",cursor:"pointer"}}>{t("View")}</button></td></tr>)}{!rows.some(r=>activeCard==="staff"||rowMetric(r,activeCard)>0)?<tr><td colSpan={5} style={{padding:12}}>{t("No matching attendance records for this month.")}</td></tr>:null}</tbody></StudioTable></div>
  </div>:null}
  <div className="attendance-mobile-list" style={{display:"none"}}>{rows.map(r=><article key={r.staff_id} style={{padding:13,border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:12,background:"var(--workspace-soft-surface,color-mix(in srgb,var(--bg-surface,var(--jos-paper)) 94%,var(--color-text-main,var(--jos-ink))))"}}>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8}}>
      <div><strong style={{fontSize:15}}>{r.staff_name}</strong><div style={{fontSize:12,color:"var(--jos-muted)"}}>{r.staff_username||"—"} · {r.department||"—"}</div></div>
      <button type="button" style={{...button,padding:"8px 10px"}} onClick={()=>void openDetails(r.staff_id,r.staff_name,r.staff_username)}>{t("Daily details")}</button>
    </div>
    <div style={{display:"grid",gridTemplateColumns:"repeat(3,minmax(0,1fr))",gap:8,marginTop:12}}>
      {([["Present",r.present_days],["Absent",r.absent_days],["Needs Roster",r.unconfigured_days],["Missing / Unverified",r.unverified_days],["Weekly Off",r.weekly_off_days],["Off Worked",r.weekly_off_worked],["Late",r.late_days]] as const).map(([label,value])=><div key={label} style={{borderRadius:8,padding:"8px 6px",background:"#eaf2f8"}}><div style={{fontSize:11,color:"#496378"}}>{label}</div><strong style={{fontSize:18}}>{value||0}</strong></div>)}
    </div>
  </article>)}</div>
  <div className="attendance-desktop-table" style={{overflowX:"auto"}}><StudioTable tableId="t2" style={{width:"100%",minWidth:970,borderCollapse:"collapse",fontSize:12}}><thead><tr style={{background:"var(--workspace-soft-surface,color-mix(in srgb,var(--bg-surface,var(--jos-paper)) 94%,var(--color-text-main,var(--jos-ink))))",textAlign:"left"}}>{["Staff name","Staff username","Department","Recorded","Present","Absent","Needs Roster","Missing / Unverified","Late","Weekly Off","Off Worked","Work hours","OT hours"].map(x=><th key={x} style={{padding:10}}>{x}</th>)}</tr></thead><tbody>{rows.map(r=><tr key={r.staff_id} style={{borderBottom:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))"}}><td style={{padding:10,fontWeight:700}}>{r.staff_name}</td><td style={{padding:10}}>{r.staff_username||"—"}</td><td style={{padding:10}}>{r.department||"—"}</td><td style={{padding:10}}>{r.recorded_days}</td><td style={{padding:10}}><button type="button" disabled={!r.recorded_days&&!r.absent_days&&!r.unconfigured_days&&!r.unverified_days} onClick={()=>void openDetails(r.staff_id,r.staff_name,r.staff_username)} aria-label={"View attendance details for "+r.staff_name} style={{border:0,background:"transparent",color:"#075985",textDecoration:r.recorded_days||r.absent_days||r.unconfigured_days||r.unverified_days?"underline":"none",fontWeight:700,cursor:r.recorded_days||r.absent_days||r.unconfigured_days||r.unverified_days?"pointer":"default",padding:4}}>{r.present_days}</button></td><td style={{padding:10}}>{r.absent_days}</td><td style={{padding:10,color:r.unconfigured_days?"#ae6110":"inherit",fontWeight:r.unconfigured_days?750:400}}>{r.unconfigured_days||0}</td><td style={{padding:10,color:r.unverified_days?"#9a3412":"inherit",fontWeight:r.unverified_days?750:400}}>{r.unverified_days||0}</td><td style={{padding:10}}>{r.late_days}</td><td style={{padding:10}}>{r.weekly_off_days}</td><td style={{padding:10}}>{r.weekly_off_worked}</td><td style={{padding:10}}>{fmt(r.work_hours)}</td><td style={{padding:10}}>{fmt(r.overtime_hours)}</td></tr>)}{!rows.length?<tr><td colSpan={13} style={{padding:16,color:"var(--jos-muted)"}}>{t("No recorded attendance in your authorized scope for this month.")}</td></tr>:null}</tbody></StudioTable></div><p style={{fontSize:11,color:"var(--jos-muted)"}}>Past scheduled workdays without attendance count as Absent only after an effective roster is assigned. Earlier days appear in Needs Roster. Paid leave, unpaid leave, holidays, weekly off, and missing/unverified records are classified separately; only authorized HR review can resolve an unverified record. <a href="/modules/hrm-weekly-offs">{t("Manage weekly offs")}</a>. GPS punches and biometric punches must be verified separately before combining payroll totals.</p></section>
  {selected?<section style={{...panel,borderColor:"#93c5fd"}} aria-label={t("Staff attendance details")}><div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8}}><h3 style={{margin:0,fontSize:16}}>{selected.name} ({selected.username}) — Attendance Details ({month})</h3><button type="button" onClick={()=>setSelected(null)} style={button}>{t("Close")}</button></div>
   {!detailBusy&&!detailError?<div style={{display:"flex",gap:12,flexWrap:"wrap",padding:"10px 0",fontSize:13}}><strong>Staff: {selected.name}</strong><span>Username: {selected.username}</span><span>Recorded: {details.length} days</span><span>In: {details.filter(d=>d.check_in).length}</span><span>Out: {details.filter(d=>d.check_out).length}</span><span>Total work: {fmt(details.reduce((n,d)=>n+Number(d.work_hours||0),0))} h</span><span>Total OT: {fmt(details.reduce((n,d)=>n+Number(d.overtime_hours||0),0))} h</span></div>:null}
   <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",margin:"8px 0"}}><label style={{...label,display:"flex",alignItems:"center",gap:8}}>{t("Daily date")} <input aria-label={t("Filter daily attendance date")} type="date" min={month+"-01"} max={month+"-31"} value={detailDate} onChange={e=>setDetailDate(e.target.value)} style={{...input,width:175}} /></label>{detailDate?<button type="button" onClick={()=>setDetailDate("")} style={{...button,padding:"7px 10px"}}>{t("All dates")}</button>:null}</div>
   {detailBusy?<p role="status">Loading attendance records…</p>:detailError?<p role="alert">{detailError}</p>:details.length?<div style={{overflowX:"auto",marginTop:12}}><table style={{width:"100%",minWidth:900,borderCollapse:"collapse",fontSize:12}}><thead><tr>{["Date","Status","In time","In via","Lunch status","Lunch out","Lunch in","Break (min)","Out time","Out via","Total hours","OT hours","Notes",...(canReviewDetail?["HR review"]:[])].map(x=><th key={x} style={{padding:8,textAlign:"left",background:"var(--workspace-soft-surface,color-mix(in srgb,var(--bg-surface,var(--jos-paper)) 94%,var(--color-text-main,var(--jos-ink))))"}}>{x}</th>)}</tr></thead><tbody>{details.filter(d=>!detailDate||d.date===detailDate).map(d=><tr key={d.date} style={{borderBottom:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))"}}>{[d.date,d.status,timeFirst(d.check_in),d.check_in_source||"Not recorded",d.lunch_out&&!d.lunch_in?"Incomplete Lunch Break":d.lunch_out&&d.lunch_in?"Completed":"No Lunch Break",timeFirst(d.lunch_out),timeFirst(d.lunch_in),d.lunch_out&&!d.lunch_in?"Pending review":Number(d.break_minutes||0),timeFirst(d.check_out),d.check_out_source||"Not recorded",fmt(d.work_hours),fmt(d.overtime_hours),d.notes||"—"].map((v,i)=><td key={i} style={{padding:8}}>{v}</td>)}{canReviewDetail?<td style={{padding:8,minWidth:220}}>{d.reviewable?<div style={{display:"grid",gap:6}}><select aria-label={"HR review decision for "+d.date} disabled={reviewBusy} value={reviewDrafts[d.date]?.decision??d.review_decision??""} onChange={e=>setReviewDrafts(v=>({...v,[d.date]:{decision:e.target.value,reason:v[d.date]?.reason??d.review_reason??""}}))} style={input}><option value="">Choose Present / Absent</option><option value="present">Present</option><option value="absent">Absent</option></select><textarea aria-label={"HR review reason for "+d.date} rows={2} maxLength={500} disabled={reviewBusy} value={reviewDrafts[d.date]?.reason??d.review_reason??""} onChange={e=>setReviewDrafts(v=>({...v,[d.date]:{decision:v[d.date]?.decision??d.review_decision??"",reason:e.target.value}}))} placeholder="Document the evidence checked" style={input}/><button type="button" disabled={reviewBusy||!(reviewDrafts[d.date]?.decision??d.review_decision)||String(reviewDrafts[d.date]?.reason??d.review_reason??"").trim().length<3} onClick={()=>void saveDayReview(d)} style={{...button,padding:"7px 9px"}}>{reviewBusy?"Saving…":d.review_decision?"Update HR Review":"Save HR Review"}</button>{d.review_decision?<small>Last reviewed by {d.reviewed_by_name||"HR"} · {d.reviewed_at||"time not recorded"}</small>:null}</div>:null}</td>:null}</tr>)}</tbody></table>{detailDate&&!details.some(d=>d.date===detailDate)?<p>{t("No attendance record for selected date.")}</p>:null}</div>:<p>{t("No attendance records for this month.")}</p>}
  </section>:null}
  {canManage&&rule?<section style={panel}><h2 style={{fontSize:17,margin:"0 0 8px"}}>{t("Payroll Calculation Settings")}</h2>
   <p style={{fontSize:13,fontWeight:700,color:"#0a5c66"}}>Monthly working days (automatic): {new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).getUTCDate()-4} · Weekly off: 4 days · {month}</p><p style={{fontSize:12,color:"var(--jos-muted)"}}>Payroll working days are calendar days minus four scheduled weekly offs. The legacy working-days field is retained for compatibility but is not the denominator for new drafts. Existing payroll is not recalculated.</p>
   <form onSubmit={saveRule} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:12}}>
    {([["monthly_working_days","Legacy working days (reference)",1,31,0.5],["standard_work_hours","Daily standard hours",0.5,24,0.5],["overtime_multiplier","Overtime multiplier",1,5,0.1],["late_grace_minutes","Late grace minutes",0,240,1]] as const).filter(([key])=>key!=="monthly_working_days").map(([key,name,min,max,step])=><label key={key} style={label}>{name}<input type="number" required min={min} max={max} step={step} style={input} value={rule[key]} onChange={e=>setRule(v=>v?{...v,[key]:Number(e.target.value)}:v)}/></label>)}
    <label style={label}>{t("Absent deduction")}<select style={input} value={String(rule.absent_deduction_enabled)} onChange={e=>setRule(v=>v?{...v,absent_deduction_enabled:Number(e.target.value)}:v)}><option value="1">{t("Enabled")}</option><option value="0">{t("Disabled")}</option></select></label>
    <button disabled={busy} style={{...button,alignSelf:"end"}}>{busy?"Saving…":"Save Payroll Rules"}</button>
   </form></section>:null}
  {canManageMixedSource&&<section style={panel}><h2 style={{fontSize:17,margin:"0 0 8px"}}>{t("Mixed-source attendance evidence")}</h2><p style={{fontSize:12}}>{t("Optional GPS and device corroboration for a single shift. Zero keeps the existing strict review behavior. Approved payroll and old attendance are not recalculated.")}</p>
   <form onSubmit={saveTolerance} style={{display:"flex",gap:12,alignItems:"end",flexWrap:"wrap"}}><label style={label}>{t("Evidence tolerance (seconds)")}<input style={input} type="number" min={0} max={MAX_MIXED_ATTENDANCE_SECONDS} step={1} required value={tolerance} onChange={e=>setTolerance(e.target.value)}/></label><button style={button} disabled={busy}>{t("Save evidence tolerance")}</button></form></section>}
  </>}
 </main>;
}

export { OptionalModuleBoundary as ErrorBoundary } from "../components/OptionalModuleBoundary";
