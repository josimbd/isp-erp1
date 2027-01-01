import { StudioTable } from "../components/StudioTable";
import {useEffect,useMemo,useState} from "react";
import {useUiLanguage} from "../lib/use-ui-language";
type Item={id:number;title:string;event_type:string;start_date:string;end_date:string;branch_id:number|null;branch_name:string|null;paid_holiday:number;description:string|null;is_active:number};
type Data={success:boolean;error?:string;events:Item[];branches:{id:number;name:string}[];canManage:boolean;month:string;note:string};
const bdMonth=()=>new Date(Date.now()+21600000).toISOString().slice(0,7);
const blank=()=>({title:"",event_type:"holiday",start_date:bdMonth()+"-01",end_date:bdMonth()+"-01",branch_id:"",description:"",paid_holiday:false});
const input:React.CSSProperties={border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:9,padding:"10px 11px",width:"100%",minWidth:0,background:"var(--bg-surface,var(--jos-paper))",fontSize:13,color:"var(--color-text-main,var(--jos-ink))"};
const button:React.CSSProperties={background:"var(--workspace-action-bg,var(--color-primary,var(--jos-action)))",border:0,borderRadius:8,color:"var(--workspace-action-text,var(--color-on-primary,#fff))",padding:"10px 14px",fontSize:13,fontWeight:700,cursor:"pointer"};
const card:React.CSSProperties={background:"var(--bg-surface,var(--jos-paper))",border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:13,padding:17};
export default function HrmCalendar(){
 const {t}=useUiLanguage();
 const [month,setMonth]=useState(bdMonth),[data,setData]=useState<Data|null>(null),[error,setError]=useState(""),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false);
 const [editId,setEditId]=useState<number|null>(null),[form,setForm]=useState(blank);
 async function load(){
  const r=await fetch("/api/hrm/calendar?month="+encodeURIComponent(month),{credentials:"same-origin",cache:"no-store"});
  const d=await r.json() as any;if(!r.ok||!d.success)throw Error(d.error||"Unable to load events");setData(d);setError("");
 }
 useEffect(()=>{let active=true;void load().catch(e=>{if(active){setData(null);setError(e.message||"Calendar not available");}});return()=>{active=false;};},[month]);
 const events=data?.events||[];
 const counts=useMemo(()=>({holidays:events.filter(x=>x.event_type==="holiday"&&x.is_active).length,events:events.filter(x=>x.event_type!=="holiday"&&x.is_active).length}),[data]);
 const days=useMemo(()=>{const [year,mon]=month.split("-").map(Number),start=new Date(Date.UTC(year,mon-1,1)).getUTCDay(),total=new Date(Date.UTC(year,mon,0)).getUTCDate();return [...Array(start).fill(0),...Array.from({length:total},(_,i)=>i+1)];},[month]);
 async function action(body:Record<string,unknown>){
  setBusy(true);setError("");setNotice("");
  try{const r=await fetch("/api/hrm/calendar",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});const j=await r.json() as any;
  if(!r.ok||!j.success)throw Error(j.error||"Calendar update failed");setNotice(j.message);setEditId(null);setForm(blank());await load();}
  catch(e){setError(e instanceof Error?e.message:"Calendar update failed");}finally{setBusy(false);}
 }
 function edit(item:Item){
  setEditId(item.id);setForm({title:item.title,event_type:item.event_type,start_date:item.start_date,end_date:item.end_date,branch_id:item.branch_id===null?"":String(item.branch_id),description:item.description||"",paid_holiday:item.paid_holiday===1});
 }
 return <main className="erp-fluid-workspace" style={{display:"grid",gap:15,color:"var(--color-text-main,var(--jos-ink))"}}>
  <header><div style={{fontSize:12,color:"var(--jos-muted)"}}>{t("JupiterBD ERP / HR & Payroll")}</div><h1 style={{fontSize:25,margin:"6px 0"}}>{t("Events & Holidays")}</h1><p style={{fontSize:13,color:"var(--jos-muted)",margin:0}}>{t("Company and Branch calendar, holidays, training and HR notices. Only authorized HR managers can change entries.")}</p></header>
  {error?<div role="alert" style={{...card,borderColor:"#edb6b6",color:"#a32929"}}>{t(error)}</div>:null}
  {notice?<div role="status" style={{...card,borderColor:"#addfc8",color:"#087443"}}>{t(notice)}</div>:null}
  <section style={{...card,display:"flex",justifyContent:"space-between",flexWrap:"wrap",gap:12,alignItems:"center"}}>
   <div><strong style={{fontSize:16}}>{month}</strong><div style={{fontSize:12,color:"var(--jos-muted)"}}>{counts.holidays} {t("holidays")} · {counts.events} {t("events")}</div></div>
   <label style={{fontSize:12,fontWeight:700,display:"grid",gap:5}}>{t("Calendar Month")}<input type="month" value={month} style={input} onChange={e=>setMonth(e.target.value)}/></label>
  </section>
  <section style={card}><div style={{display:"grid",gridTemplateColumns:"repeat(7,minmax(0,1fr))",gap:5}}>
   {["Sun","Mon","Tue","Wed","Thu","Fri","Sat"].map(d=><strong key={d} style={{fontSize:11,padding:7,textAlign:"center",color:"var(--jos-muted)"}}>{t(d)}</strong>)}
   {days.map((d,i)=>{const day=d?month+"-"+String(d).padStart(2,"0"):"",matches=events.filter(x=>x.is_active&&day&&x.start_date<=day&&x.end_date>=day);return <div key={i} style={{minHeight:77,background:d?"var(--workspace-soft-surface,color-mix(in srgb,var(--bg-surface,var(--jos-paper)) 94%,var(--color-text-main,var(--jos-ink))))":"transparent",border:d?"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))":"none",borderRadius:7,padding:6,overflow:"hidden"}}>
    {d?<><strong style={{fontSize:12}}>{d}</strong>{matches.slice(0,2).map(x=><div key={x.id} title={x.title} style={{fontSize:10,marginTop:4,padding:4,borderRadius:5,background:x.event_type==="holiday"?"#d8f3e7":"#e1edfb",color:"#234",overflowWrap:"anywhere"}}>{x.title}</div>)}{matches.length>2?<small>+{matches.length-2} {t("more")}</small>:null}</>:null}
   </div>;})}
  </div></section>
  {data?.canManage?<section style={card}><h2 style={{fontSize:17,margin:"0 0 12px"}}>{t(editId?"Edit Calendar Entry":"Add Holiday / Event")}</h2>
   <form onSubmit={e=>{e.preventDefault();void action({...form,operation:editId?"update":"create",id:editId,branch_id:form.branch_id?Number(form.branch_id):null});}} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(190px,1fr))",gap:11}}>
    <label style={{fontSize:12,fontWeight:700}}>{t("Title")}<input style={input} required minLength={2} maxLength={160} value={form.title} onChange={e=>setForm(v=>({...v,title:e.target.value}))}/></label>
    <label style={{fontSize:12,fontWeight:700}}>{t("Type")}<select style={input} value={form.event_type} onChange={e=>setForm(v=>({...v,event_type:e.target.value,paid_holiday:e.target.value==="holiday"&&v.paid_holiday}))}><option value="holiday">{t("Holiday")}</option><option value="company_event">{t("Company Event")}</option><option value="training">{t("Training")}</option><option value="notice">{t("HR Notice")}</option></select></label>
    <label style={{fontSize:12,fontWeight:700}}>{t("Start Date")}<input style={input} type="date" required value={form.start_date} onChange={e=>setForm(v=>({...v,start_date:e.target.value}))}/></label>
    <label style={{fontSize:12,fontWeight:700}}>{t("End Date")}<input style={input} type="date" required value={form.end_date} onChange={e=>setForm(v=>({...v,end_date:e.target.value}))}/></label>
    <label style={{fontSize:12,fontWeight:700}}>{t("Branch")}<select style={input} value={form.branch_id} onChange={e=>setForm(v=>({...v,branch_id:e.target.value}))}><option value="">{t("Company-wide (Admin only)")}</option>{data.branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
    <label style={{fontSize:12,fontWeight:700,display:"flex",alignItems:"center",gap:8,alignSelf:"end"}}><input type="checkbox" checked={form.paid_holiday} disabled={form.event_type!=="holiday"} onChange={e=>setForm(v=>({...v,paid_holiday:e.target.checked}))}/>{t("Mark as paid holiday (reference only)")}</label>
    <label style={{gridColumn:"1 / -1",fontSize:12,fontWeight:700}}>{t("Description")}<textarea style={input} rows={2} maxLength={2000} value={form.description} onChange={e=>setForm(v=>({...v,description:e.target.value}))}/></label>
    <div style={{display:"flex",gap:8}}><button style={button} disabled={busy}>{t(busy?"Saving…":editId?"Save Changes":"Add Event")}</button>{editId?<button type="button" style={{...button,background:"var(--workspace-soft-surface,color-mix(in srgb,var(--bg-surface,var(--jos-paper)) 94%,var(--color-text-main,var(--jos-ink))))",color:"var(--color-text-main,var(--jos-ink))"}} onClick={()=>{setEditId(null);setForm(blank());}}>{t("Cancel Edit")}</button>:null}</div>
   </form><p style={{fontSize:11,color:"var(--jos-muted)",marginBottom:0}}>{t(data.note)}</p></section>:null}
  <section style={card}><h2 style={{fontSize:17,margin:"0 0 12px"}}>{t("Month Events / Holiday List")}</h2><div style={{overflowX:"auto"}}><StudioTable tableId="t1" style={{width:"100%",borderCollapse:"collapse",minWidth:790,fontSize:12}}><thead><tr style={{background:"var(--workspace-soft-surface,color-mix(in srgb,var(--bg-surface,var(--jos-paper)) 94%,var(--color-text-main,var(--jos-ink))))",textAlign:"left"}}>{["Date","Title","Type","Branch","Paid","Status","Actions"].map(x=><th key={x} style={{padding:10}}>{t(x)}</th>)}</tr></thead><tbody>
   {events.map(e=><tr key={e.id} style={{borderBottom:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))"}}><td style={{padding:10}}>{e.start_date}{e.end_date!==e.start_date?" → "+e.end_date:""}</td><td style={{padding:10,fontWeight:700}}>{e.title}<div style={{fontWeight:400,color:"var(--jos-muted)",maxWidth:310,overflowWrap:"anywhere"}}>{e.description||""}</div></td><td style={{padding:10}}>{t(({holiday:"Holiday",company_event:"Company Event",training:"Training",notice:"HR Notice"} as Record<string,string>)[e.event_type]||e.event_type.replace("_"," "))}</td><td style={{padding:10}}>{e.branch_name||t("All Branches")}</td><td style={{padding:10}}>{t(e.paid_holiday?"Yes":"No")}</td><td style={{padding:10}}>{t(e.is_active?"Active":"Inactive")}</td><td style={{padding:10}}>{data?.canManage?<div style={{display:"flex",gap:7}}><button disabled={busy} style={{...button,padding:7}} onClick={()=>edit(e)}>{t("Edit")}</button><button disabled={busy} style={{...button,padding:7,background:"#64748b",color:"#fff"}} onClick={()=>void action({operation:e.is_active?"deactivate":"activate",id:e.id})}>{t(e.is_active?"Disable":"Enable")}</button></div>:null}</td></tr>)}
   {!events.length?<tr><td colSpan={7} style={{padding:20,color:"var(--jos-muted)"}}>{t("No Holiday/Event records for this month. No fabricated holiday records are shown.")}</td></tr>:null}
  </tbody></StudioTable></div></section>
 </main>;
}
