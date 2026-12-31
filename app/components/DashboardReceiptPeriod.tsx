import {useEffect,useState} from "react";
import {useSearchParams} from "react-router";
import {addUtcCalendarDays} from "../lib/daily-billing-preflight";
import type {DashboardReceiptPeriod as Period} from "../lib/dashboard-history-filter.server";

export function DashboardReceiptPeriod({period,tr,money,count,busy,repeatsToday}:{period:NonNullable<Period>;tr:(s:string)=>string;money:(n:number)=>string;count:(n:number)=>string;busy:boolean;repeatsToday:boolean}){
 const [params,setParams]=useSearchParams();
 const today=period.today,ready=period.status==="ready"?period:null;
 const [from,setFrom]=useState(ready?.from??today),[to,setTo]=useState(ready?.to??today),[branch,setBranch]=useState(ready?.branchId?.toString()??"");
 const [month,setMonth]=useState(today.slice(0,7));
 useEffect(()=>{setFrom(ready?.from??today);setTo(ready?.to??today);setBranch(ready?.branchId?.toString()??"");setMonth((ready?.from??today).slice(0,7));},[ready?.from,ready?.to,ready?.branchId,today]);
 const apply=(a:string,b:string,selected=branch)=>{
  const next=new URLSearchParams(params);next.set("from",a);next.set("to",b);
  if(selected)next.set("branch",selected);else next.delete("branch");
  setParams(next,{preventScrollReset:true});
 };
 const monthStart=today.slice(0,7)+"-01",lastEnd=addUtcCalendarDays(monthStart,-1);
 const weekStart=addUtcCalendarDays(today,-((new Date(today+"T00:00:00Z").getUTCDay()+6)%7));
 const chooseMonth=()=>{
  if(!/^\d{4}-\d{2}$/.test(month)||month>today.slice(0,7))return;
  const first=month+"-01",next=new Date(first+"T00:00:00Z");if(!Number.isFinite(next.getTime()))return;
  next.setUTCMonth(next.getUTCMonth()+1);const last=addUtcCalendarDays(next.toISOString().slice(0,10),-1);
  apply(first,last>today?today:last);
 };
 const options=[["Today",today,today],["This Week",weekStart,today],["This Month",monthStart,today],["Last Month",lastEnd.slice(0,7)+"-01",lastEnd]];
 return <section className="jbd-panel jbd-period-panel" aria-label={tr("Selected receipt reporting period")}>
  <div className="jbd-period-identity"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18"/></svg><span><strong>{tr("Filtered receipts")}</strong><small>{ready?(ready.from===ready.to?ready.from:ready.from+" — "+ready.to):tr("Dhaka calendar")}</small></span></div>
  <div className="jbd-period-presets">{ready&&<select className="jbd-period-branch" aria-label={tr("Branch")} value={branch} disabled={busy} onChange={event=>{const selected=event.currentTarget.value;setBranch(selected);apply(ready.from,ready.to,selected);}}><option value="">{tr("All mapped branches")}</option>{ready.branches.map(b=><option value={b.id} key={b.id}>{b.name}</option>)}</select>}{options.map(([label,a,b])=><button className="jbd-pill" type="button" key={label} disabled={busy} aria-pressed={ready?.from===a&&ready?.to===b} onClick={()=>apply(a,b)}>{tr(label)}</button>)}<details className="jbd-period-custom"><summary className="jbd-pill">{tr("Choose month / dates")}</summary>
  <form className="jbd-period-inputs" onSubmit={event=>{event.preventDefault();if(!busy)apply(from,to);}}>
   <label>{tr("Choose month")}<input type="month" max={today.slice(0,7)} value={month} onChange={e=>setMonth(e.currentTarget.value)}/></label>
   <button className="jbd-pill" type="button" disabled={busy||!month} onClick={chooseMonth}>{tr("Apply month")}</button>
   <label>{tr("From date")}<input type="date" required max={today} value={from} onChange={e=>setFrom(e.currentTarget.value)}/></label>
   <label>{tr("To date")}<input type="date" required max={today} value={to} onChange={e=>setTo(e.currentTarget.value)}/></label>
   <button className="jbd-pill" type="submit" disabled={busy}>{tr("Apply dates")}</button>
   <small>{tr("All includes current verified assignments only (up to 31 days). Not historical branch attribution; other dashboard cards are unchanged.")}</small>
  </form></details></div>
  <div className="jbd-period-meta">{ready?!repeatsToday&&<div className="jbd-period-result"><span>{ready.branchId===null?tr("All mapped branches"):ready.branches.find(b=>b.id===ready.branchId)?.name??tr("Branch")}</span><strong>{money(ready.total)}</strong><span>{count(ready.transactions)} {tr("Completed receipts")}</span></div>:<small role="status">{tr(period.status==="invalid"?"Invalid dates or branch scope. Choose valid filters.":"Selected receipt data unavailable")}</small>}
  <small>{tr("Dhaka calendar · current mapped clients only")} · {tr("Receipt filter only")}</small></div>
 </section>;
}
