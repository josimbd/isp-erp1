import { StudioTable } from "../components/StudioTable";
import { useUiLanguage } from "../lib/use-ui-language";
import {useEffect,useRef,useState} from "react";
import {useStaffListRefresh} from "../components/use-staff-list-refresh";
type EventItem={id:number;staff_id:number;staff_name:string;occurred_at:string;punch_type:string;source:string;processing_status:string;latitude:number|null;longitude:number|null;accuracy_m:number|null;device_name:string|null;device_uid:string|null;branch_name:string|null;location_name:string|null;attendance_site:string|null;external_employee_id:string|null;selfie_url:string|null;location_verification?:string|null;gps_review_reason?:string|null};
type Payload={success:boolean;error?:string;scope:"self"|"team";canManage:boolean;canReview:boolean;canExport:boolean;records:EventItem[];summary:{totalEvents:number;mobileEvents:number;deviceEvents:number;processedEvents:number;pendingReview:number;uniqueStaffDays:number;uniqueStaff:number};note:string};
const thisMonth=()=>new Date(Date.now()+6*3600000).toISOString().slice(0,7);
const surface:React.CSSProperties={border:"1px solid #dbe5ed",borderRadius:12,background:"#fff",padding:16};
const control:React.CSSProperties={border:"1px solid #cddbe6",borderRadius:8,padding:"9px 12px",background:"#fff",color:"#173047",fontSize:13};
export default function HrmAttendanceHistory({embedded=false,reportMonth}:{embedded?:boolean;reportMonth?:string}={}){
  const { t: tr } = useUiLanguage();
 const [month,setMonth]=useState(()=>reportMonth||thisMonth()),[scope,setScope]=useState(embedded?"team":"self"),[source,setSource]=useState("all");
 useEffect(()=>{if(reportMonth)setMonth(reportMonth);},[reportMonth]);
 const [data,setData]=useState<Payload|null>(null),[error,setError]=useState(""),[notice,setNotice]=useState(""),[reviewing,setReviewing]=useState<number|null>(null),[loading,setLoading]=useState(false);
 const params=new URLSearchParams({month,scope,source}),filterKey=params.toString();
 const pending=useRef<Promise<void>|null>(null),latestFilter=useRef(filterKey),mounted=useRef(false);
 latestFilter.current=filterKey;
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 async function load(quiet=false){
  const key=filterKey;
  while(pending.current){if(quiet)return;try{await pending.current;}catch{}if(!mounted.current||latestFilter.current!==key)return;}
  if(!quiet)setLoading(true);
  const task=(async()=>{
   try{
    const response=await fetch("/api/hrm/events?"+key,{credentials:"same-origin",cache:"no-store"});
    if(!mounted.current||latestFilter.current!==key)return;
    if(response.status===401||response.status===403)setData(null);
    const result=await response.json() as Payload;
    if(!mounted.current||latestFilter.current!==key)return;
    if(!response.ok||!result.success)throw Error(result.error||"Attendance history unavailable");
    setData(result);if(!quiet)setError("");
   }catch(error){
    if(quiet)throw error;
    if(mounted.current&&latestFilter.current===key){setData(null);setError(error instanceof Error?error.message:"Attendance history unavailable");}
   }finally{if(!quiet&&mounted.current&&latestFilter.current===key)setLoading(false);}
  })();
  pending.current=task;
  try{await task;}finally{if(pending.current===task)pending.current=null;}
 }
 useEffect(()=>{void load();},[month,scope,source]);
 useStaffListRefresh({revalidator:{state:"idle",revalidate:()=>load(true)},navigation:{state:"idle"},root:".j-content",revision:data,defaultInterval:120_000,refreshKey:filterKey,active:!embedded,
  busy:loading||reviewing!==null,guard:()=>!pending.current});
 const t=data?.summary;
 const mapLink=(e:EventItem)=>e.latitude===null||e.longitude===null?null:
  "https://www.google.com/maps?q="+encodeURIComponent(String(e.latitude)+","+String(e.longitude));
 const reviewPunch=async(e:EventItem,decision:"approve"|"reject")=>{
  const note=window.prompt(tr("Enter a review note"),decision==="approve"?tr("GPS and selfie checked"):"");
  if(note===null)return;
  if(!note.trim()){setError(tr("A review note is required."));return;}
  setReviewing(e.id);setError("");setNotice("");
  try{
   if(pending.current)await pending.current.catch(()=>{});
   const response=await fetch("/api/hrm/events",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({event_id:e.id,decision,note:note.trim()})});
   const result=await response.json() as any;
   if(!response.ok||!result.success)throw new Error(result.error||tr("Attendance review failed."));
   setNotice(tr(result.message||"Attendance review saved."));
   setData(previous=>previous?{...previous,records:previous.records.map(row=>row.id===e.id?{...row,processing_status:result.processing_status}:row),summary:{...previous.summary,pendingReview:Math.max(0,previous.summary.pendingReview-1),processedEvents:previous.summary.processedEvents+(decision==="approve"?1:0)}}:previous);
  }catch(error){setError(error instanceof Error?tr(error.message):tr("Attendance review failed."));}
  finally{setReviewing(null);}
 };
 return <div style={{maxWidth:1250,width:"100%",minWidth:0,display:"grid",gap:embedded?12:16,color:"#18364d",margin:"0 auto"}}>
  <style>{`@media(max-width:720px){.hrm-history-desktop{display:none!important}.hrm-history-mobile{display:grid!important;gap:10px}}`}</style>
  {!embedded?<header><div style={{fontSize:12,color:"#718096"}}>JupiterBD ERP / HR &amp; Payroll</div><h1 style={{fontSize:25,margin:"7px 0"}}>{tr("Attendance Source History")}</h1><p style={{fontSize:13,color:"#64748b",margin:0}}>{tr("Mobile GPS and biometric device punches stay separate in the audit history. Daily payroll attendance is deduplicated per employee and date.")}</p></header>:null}

  <section style={surface}><div style={{display:"flex",alignItems:"end",gap:10,flexWrap:"wrap"}}>
   <label style={{fontSize:12,fontWeight:700,display:"grid",gap:5}}>{tr("Month (BDT)")}<input type="month" style={control} value={month} onChange={e=>setMonth(e.target.value)}/></label>
   <label style={{fontSize:12,fontWeight:700,display:"grid",gap:5}}>{tr("Source")}<select value={source} style={control} onChange={e=>setSource(e.target.value)}><option value="all">{tr("All sources")}</option><option value="Mobile GPS">{tr("Mobile GPS")}</option><option value="ZKTeco">{tr("ZKTeco")}</option><option value="Hikvision">{tr("Hikvision")}</option></select></label>
   {data?.canManage?<label style={{fontSize:12,fontWeight:700,display:"grid",gap:5}}>{tr("View")}<select style={control} value={scope} onChange={e=>setScope(e.target.value)}><option value="self">{tr("My attendance")}</option><option value="team">{tr("My authorized team")}</option></select></label>:null}
   {data?.canExport?<a href={"/api/hrm/events?"+params+"&format=csv"} style={{background:"#123b59",padding:"10px 14px",borderRadius:8,fontSize:13,color:"white",fontWeight:700}}>{tr("Export CSV")}</a>:null}
  </div></section>
  {error?<p role="alert" style={{...surface,color:"#b42318"}}>{error}</p>:null}
  {notice?<p role="status" style={{...surface,color:"#087443"}}>{notice}</p>:null}
  {loading?<p style={{fontSize:13,color:"#64748b"}}>Loading verified attendance events…</p>:null}
  {t?<div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(135px,1fr))",gap:10}}>{[["Total Punches",t.totalEvents],["Mobile GPS",t.mobileEvents],["Device",t.deviceEvents],["Processed",t.processedEvents],["Review Pending",t.pendingReview],["Distinct Staff/Days",t.uniqueStaffDays]].map(([name,value])=><section key={String(name)} style={surface}><div style={{fontSize:12,color:"#64748b"}}>{name}</div><strong style={{fontSize:23}}>{value}</strong></section>)}</div>:null}
  <section style={{...surface,minWidth:0}}><h2 style={{fontSize:17,margin:"0 0 12px"}}>Detailed source ledger · Selfie &amp; GPS</h2>
   <div className="hrm-history-mobile" style={{display:"none"}}>
    {(data?.records||[]).map(e=><article key={e.id} style={{padding:12,border:"1px solid #dce6ed",borderRadius:10,display:"grid",gap:8}}>
     <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:7,flexWrap:"wrap"}}>
      <strong>{e.staff_name}</strong>
      <span style={{fontSize:12,color:"#496278"}}>{e.punch_type.replace("_"," ").toUpperCase()}</span>
     </div>
     <div style={{fontSize:12,color:"#64748b"}}>{e.occurred_at.replace("T"," ").replace("+06:00","")} · {e.source}</div>
     <div style={{fontSize:12}}>Site: {e.attendance_site||e.location_name||e.branch_name||tr("Not reported")}</div>
     <div style={{fontSize:12}}>{tr("Location verification")}: {tr(e.location_verification||"unknown")} · {tr("GPS accuracy")}: {e.accuracy_m===null?"—":Number(e.accuracy_m)+" m"}</div>
     <div style={{fontSize:12}}>GPS: {e.latitude!==null&&e.longitude!==null?Number(e.latitude).toFixed(5)+", "+Number(e.longitude).toFixed(5):tr("Not supplied")}</div>
     <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
      {e.selfie_url?<a href={e.selfie_url} target="_blank" rel="noopener noreferrer" style={{display:"inline-block",padding:"8px 12px",borderRadius:8,background:"#e2edfb",color:"#175e98",fontSize:13,fontWeight:800}}>{tr("View Selfie")}</a>:null}
      {mapLink(e)?<a href={mapLink(e)!} target="_blank" rel="noopener noreferrer" style={{display:"inline-block",padding:"8px 12px",borderRadius:8,background:"#e2f9ed",color:"#075c43",fontSize:13,fontWeight:800}}>{tr("View GPS Map")}</a>:null}
      {!e.selfie_url&&!mapLink(e)?<span style={{fontSize:12,color:"#64748b"}}>{tr("Selfie/GPS evidence not available for this source")}</span>:null}
     </div>
     <div style={{fontSize:11,color:e.processing_status==="processed"?"#087443":"#a16207"}}>{tr(e.processing_status)}</div>
     {data?.canReview&&e.processing_status==="pending"?<div style={{display:"flex",gap:8,flexWrap:"wrap"}}><button type="button" disabled={reviewing!==null} onClick={()=>void reviewPunch(e,"approve")} style={{...control,background:"#e9f8ef",color:"#087443",fontWeight:800}}>{reviewing===e.id?tr("Saving…"):tr("Approve punch")}</button><button type="button" disabled={reviewing!==null} onClick={()=>void reviewPunch(e,"reject")} style={{...control,background:"#fff1f1",color:"#ad2727",fontWeight:800}}>{tr("Reject punch")}</button></div>:null}
    </article>)}
    {!data?.records?.length?<p>{tr("No records for selected month/source.")}</p>:null}
   </div>
   <div className="hrm-history-desktop" style={{overflowX:"auto",maxWidth:"100%"}}>
   <StudioTable tableId="t1" style={{borderCollapse:"collapse",width:"100%",minWidth:1050,fontSize:12}}><thead><tr style={{background:"#edf4f9",textAlign:"left"}}>{["Employee","Bangladesh Time","Punch","Source / Method","Location / Branch","Coordinates / Accuracy","Selfie Evidence","Device ID","Review"].map(n=><th key={n} style={{padding:10}}>{n}</th>)}</tr></thead>
   <tbody>{(data?.records||[]).map(e=><tr key={e.id} style={{borderBottom:"1px solid #e6edf3"}}>
    <td style={{padding:10,fontWeight:700}}>{e.staff_name}<div style={{fontSize:11,color:"#64748b"}}>Staff #{e.staff_id}</div></td>
    <td style={{padding:10}}>{e.occurred_at.replace("T"," ").replace("+06:00","")} <small>{tr("BDT")}</small></td>
    <td style={{padding:10}}>{e.punch_type==="check_in"?"Check-in":e.punch_type==="check_out"?"Check-out":e.punch_type}</td>
    <td style={{padding:10}}><strong>{e.source}</strong><div style={{fontSize:11}}>{e.source==="Mobile GPS"?"Phone GPS":e.device_name||"Physical device"}</div></td>
    <td style={{padding:10}}>{[e.attendance_site||e.location_name,e.branch_name].filter(Boolean).join(" / ")||"Not reported"}</td>
    <td style={{padding:10}}>{e.latitude!==null&&e.longitude!==null?<>{Number(e.latitude).toFixed(5)}, {Number(e.longitude).toFixed(5)}<div style={{fontSize:11,color:"#64748b"}}>±{e.accuracy_m}m · {tr(e.location_verification||"unknown")}</div>{mapLink(e)?<a href={mapLink(e)!} target="_blank" rel="noopener noreferrer" style={{color:"#087443",fontWeight:700}}>{tr("Open GPS Map")}</a>:null}</>:<span>{tr("Device registered location only")}</span>}</td>
    <td style={{padding:10}}>{e.selfie_url?<a href={e.selfie_url} target="_blank" rel="noopener noreferrer" style={{color:"#195c97",fontWeight:700}}>{tr("View Selfie")}</a>:e.source==="Mobile GPS"?"No legacy photo":"Not applicable"}</td><td style={{padding:10}}>{e.device_uid||"—"}<div style={{fontSize:11,color:"#64748b"}}>{e.external_employee_id?"Employee ID: "+e.external_employee_id:""}</div></td>
    <td style={{padding:10,color:e.processing_status==="processed"?"#087443":"#ad6500",fontWeight:700}}>{tr(e.processing_status)}{data?.canReview&&e.processing_status==="pending"?<div style={{display:"flex",gap:6,flexWrap:"wrap",marginTop:7}}><button type="button" disabled={reviewing!==null} onClick={()=>void reviewPunch(e,"approve")} style={{...control,padding:"6px 8px",background:"#e9f8ef",color:"#087443",fontWeight:800}}>{reviewing===e.id?tr("Saving…"):tr("Approve")}</button><button type="button" disabled={reviewing!==null} onClick={()=>void reviewPunch(e,"reject")} style={{...control,padding:"6px 8px",background:"#fff1f1",color:"#ad2727",fontWeight:800}}>{tr("Reject")}</button></div>:null}</td>
   </tr>)}{!data?.records.length?<tr><td colSpan={9} style={{padding:17,color:"#64748b"}}>{tr("No recorded punches for this selection. No demo attendance is shown.")}</td></tr>:null}</tbody></StudioTable>
   <p style={{fontSize:11,color:"#64748b",marginBottom:0}}>{data?.note}</p>
   </div>
  </section>
 </div>;
}

export { OptionalModuleBoundary as ErrorBoundary } from "../components/OptionalModuleBoundary";
