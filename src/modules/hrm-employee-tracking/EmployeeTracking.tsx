import type {EmployeeTrackingProps} from "../../../app/lib/hrm-tracking-contract";
import {useEffect,useMemo,useRef,useState} from "react";
type DutyStatus="no_punch"|"on_duty"|"on_lunch"|"checked_out"|"incomplete"|"review_pending";
type Punch={id:number;punch_type:string;occurred_at:string;source:string;processing_status:string;latitude:number|null;longitude:number|null;location_accuracy:number|null;location_name:string|null;selfie_url:string|null};
type StaffTracking={staff_id:number;staff_name:string;department:string|null;staff_username:string|null;status:DutyStatus;last_verified_at:string|null;last_source:string|null;last_gps:{latitude:number;longitude:number;accuracy_m:number|null;at:string;location_name:string|null}|null;verified_events:number;review_events:number;check_in:string|null;check_out:string|null;break_minutes:number;work_hours:number;events:Punch[]};
type Summary={total:number;on_duty:number;on_lunch:number;checked_out:number;incomplete:number;no_punch:number;review_pending:number};
type TrackingResponse={success:boolean;error?:string;date:string;rows:StaffTracking[];summary:Summary;note:string;truncated_staff:boolean;truncated_events:boolean};
const dhakaDate=()=>new Date(Date.now()+21600000).toISOString().slice(0,10);
const card:React.CSSProperties={border:"1px solid #dce6ef",borderRadius:12,background:"#fff",padding:13,minWidth:0};
const input:React.CSSProperties={padding:"10px 12px",fontSize:13,borderRadius:9,border:"1px solid #cad8e4",minWidth:0,width:"100%",boxSizing:"border-box",background:"#fff",color:"#1c4059"};
const statusStyle:Record<DutyStatus,{label:string,bg:string,fg:string}>={
 on_duty:{label:"On Duty",bg:"#dcfce7",fg:"#166534"},on_lunch:{label:"On Lunch",bg:"#fef3c7",fg:"#92400e"},
 checked_out:{label:"Checked Out",bg:"#e0e7ff",fg:"#3730a3"},incomplete:{label:"Incomplete Shift",bg:"#ffedd5",fg:"#9a3412"},
 no_punch:{label:"No Punch",bg:"#e2e8f0",fg:"#334155"},review_pending:{label:"HR Review",bg:"#fce7f3",fg:"#9d174d"}
};
const stamp=(v:string|null)=>v?String(v).replace("T"," ").replace("+06:00","").slice(0,19):"—";
const mapUrl=(lat:number,lon:number)=>"https://www.google.com/maps?q="+encodeURIComponent(String(lat)+","+String(lon));
const eventName=(x:string)=>({check_in:"Check In",check_out:"Check Out",break_start:"Lunch Out",break_end:"Lunch In"} as Record<string,string>)[x]||x;
export default function EmployeeTracking({Search:UnifiedSearchBar,onUnavailable}:EmployeeTrackingProps){
 const [date,setDate]=useState(dhakaDate),[data,setData]=useState<TrackingResponse|null>(null);
 const [search,setSearch]=useState(""),[filter,setFilter]=useState<DutyStatus|"all">("all"),[openStaff,setOpenStaff]=useState<number|null>(null);
 const [loading,setLoading]=useState(false),[error,setError]=useState(""),[checkedAt,setCheckedAt]=useState("");
 const current=useRef<{date:string;abort:AbortController;pending:boolean;denied:boolean;halted:boolean}|null>(null);
 async function refresh(){
  const lease=current.current;
  if(!lease||lease.date!==date||lease.pending||lease.denied)return;
  lease.pending=true;setLoading(true);
  try{
   const r=await fetch("/api/hrm/employee-tracking?date="+encodeURIComponent(date),{credentials:"same-origin",cache:"no-store",signal:lease.abort.signal});
   if(current.current!==lease)return;
   if([401,403,404].includes(r.status)){lease.denied=true;setData(null);onUnavailable();return;}
   const j=await r.json().catch(()=>null) as TrackingResponse|null;
   if(current.current!==lease)return;
   if(!r.ok||!j?.success)throw Error("Employee tracking temporarily unavailable");
   lease.halted=false;setData(j);setError("");setCheckedAt(new Date().toLocaleTimeString("en-GB",{timeZone:"Asia/Dhaka"}));
  }catch{if(current.current===lease){lease.halted=true;setError("Employee tracking temporarily unavailable");setData(null);setCheckedAt("");setOpenStaff(null);}}
  finally{lease.pending=false;if(current.current===lease)setLoading(false);}
 }
 useEffect(()=>{
  const lease={date,abort:new AbortController(),pending:false,denied:false,halted:false};current.current=lease;setData(null);setCheckedAt("");setOpenStaff(null);
  void refresh();
  const interval=window.setInterval(()=>{if(date===dhakaDate()&&!lease.denied&&!lease.halted)void refresh();},30000);
  return()=>{window.clearInterval(interval);lease.abort.abort();if(current.current===lease)current.current=null;};
 },[date]);
 const rows=useMemo(()=>(data?.rows||[]).filter(r=>(filter==="all"||r.status===filter)&&(r.staff_name+" "+(r.department||"")+" "+(r.staff_username||"")).toLowerCase().includes(search.trim().toLowerCase())),[data,filter,search]);
 return <section style={{display:"grid",gap:12,minWidth:0}}>
  <style>{`@media(max-width:730px){.hrm-tracking-head{display:grid!important;grid-template-columns:1fr!important}.hrm-tracking-stats{grid-template-columns:repeat(2,minmax(0,1fr))!important}.hrm-tracking-filters{display:grid!important;grid-template-columns:repeat(2,minmax(0,1fr))!important}}`}</style>
  <div style={{...card,padding:16}}>
   <div className="hrm-tracking-head" style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,flexWrap:"wrap"}}>
    <div><h2 style={{fontSize:18,margin:"0 0 4px"}}>Employee Tracking</h2>
     <p style={{fontSize:12,color:"#64748b",margin:0}}>Attendance-based duty status and last verified punch location. Auto-refresh every 30 seconds for today; no continuous GPS collection.</p>
    </div>
    <div style={{display:"flex",alignItems:"end",gap:8,flexWrap:"wrap"}}>
     <label style={{fontSize:12,fontWeight:750,display:"grid",gap:4}}>Work date
      <input type="date" aria-label="Tracking work date" max={dhakaDate()} value={date} onChange={e=>setDate(e.target.value)} style={{...input,maxWidth:190}}/>
     </label>
     <button type="button" disabled={loading} onClick={()=>void refresh()} style={{border:0,borderRadius:9,padding:"10px 13px",background:"#183c5b",color:"#fff",fontWeight:800,cursor:"pointer",fontSize:13}}>{loading?"Updating…":"Refresh"}</button>
    </div>
   </div>
   {checkedAt?<p style={{margin:"9px 0 0",fontSize:11,color:"#64748b"}}>Last checked {checkedAt} (Bangladesh time). Status is from received attendance records, not a real-time moving location.</p>:null}
  </div>
  {error?<p role="alert" style={{...card,color:"#a12626"}}>{error}</p>:null}
  {data?<div className="hrm-tracking-stats" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(130px,1fr))",gap:9}}>
   {([
    ["On Duty","on_duty"],["On Lunch","on_lunch"],["Checked Out","checked_out"],["No Punch","no_punch"],["HR Review","review_pending"],["Incomplete Shift","incomplete"]
   ] as const).map(([title,key])=><button type="button" key={key} onClick={()=>setFilter(v=>v===key?"all":key)}
    aria-pressed={filter===key} style={{...card,textAlign:"left",padding:12,background:statusStyle[key].bg,borderColor:filter===key?statusStyle[key].fg:"#dce6ef",color:statusStyle[key].fg,cursor:"pointer"}}>
    <span style={{fontSize:12,fontWeight:700}}>{title}</span><strong style={{fontSize:25,display:"block",marginTop:3}}>{data.summary[key]||0}</strong>
   </button>)}
  </div>:null}
  <div style={{...card,display:"grid",gap:10}}>
   <div className="hrm-tracking-filters" style={{display:"flex",gap:10,alignItems:"end",flexWrap:"wrap"}}>
    <label style={{display:"grid",gap:5,fontSize:12,fontWeight:700,flex:"1 1 235px",minWidth:0}}>Find employee
     <UnifiedSearchBar value={search} onQuery={value => setSearch(value)} placeholder="Staff name, department or username" />
    </label>
    <label style={{display:"grid",gap:5,fontSize:12,fontWeight:700,minWidth:130}}>Duty status
     <select value={filter} onChange={e=>setFilter(e.target.value as DutyStatus|"all")} style={input}>
      <option value="all">All statuses</option>{(Object.keys(statusStyle) as DutyStatus[]).map(k=><option value={k} key={k}>{statusStyle[k].label}</option>)}
     </select>
    </label>
   </div>
   {data?.truncated_staff||data?.truncated_events?<p role="alert" style={{fontSize:12,color:"#92400e",margin:0}}>Large team: the tracking response reached a safety result limit. Use a narrower date or review attendance source records before treating totals as exhaustive.</p>:null}
   {data&&!data.rows.length?<p style={{fontSize:13,color:"#64748b"}}>No active staff visible within your authorized Branch/POP.</p>:null}
   {rows.map(r=><article key={r.staff_id} style={{border:"1px solid #dce6ef",borderRadius:10,padding:12,display:"grid",gap:8,minWidth:0}}>
    <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}>
     <div><strong style={{fontSize:15}}>{r.staff_name}</strong><div style={{fontSize:12,color:"#64748b"}}>{r.department||"Staff"} · {r.staff_username||"—"}</div></div>
     <span style={{padding:"6px 10px",borderRadius:99,background:statusStyle[r.status].bg,color:statusStyle[r.status].fg,fontSize:12,fontWeight:800}}>{statusStyle[r.status].label}</span>
    </div>
    <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(135px,1fr))",gap:8,fontSize:12}}>
     <div><span style={{color:"#64748b"}}>Check In</span><div style={{fontWeight:700}}>{stamp(r.check_in)}</div></div>
     <div><span style={{color:"#64748b"}}>Check Out</span><div style={{fontWeight:700}}>{stamp(r.check_out)}</div></div>
     <div><span style={{color:"#64748b"}}>Net Work</span><div style={{fontWeight:700}}>{r.work_hours.toFixed(2)} hours</div></div>
     <div><span style={{color:"#64748b"}}>Lunch</span><div style={{fontWeight:700}}>{r.break_minutes} min</div></div>
     <div><span style={{color:"#64748b"}}>Last source</span><div style={{fontWeight:700}}>{r.last_source||"No verified punch"}</div></div>
    </div>
    {r.last_gps?<div style={{fontSize:12,color:"#486176",display:"flex",alignItems:"center",gap:7,flexWrap:"wrap"}}>
     <span>Last verified punch GPS: {Number(r.last_gps.latitude).toFixed(5)}, {Number(r.last_gps.longitude).toFixed(5)} · {stamp(r.last_gps.at)}</span>
     <a href={mapUrl(r.last_gps.latitude,r.last_gps.longitude)} target="_blank" rel="noopener noreferrer" style={{color:"#075985",fontWeight:800}}>View GPS Map</a>
    </div>:<p style={{margin:0,fontSize:12,color:"#64748b"}}>No verified GPS coordinates for the selected date.</p>}
    <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,flexWrap:"wrap"}}>
     <span style={{fontSize:12,color:r.review_events?"#92400e":"#64748b"}}>{r.verified_events} verified punch(es) · {r.review_events} under review</span>
     <button type="button" onClick={()=>setOpenStaff(v=>v===r.staff_id?null:r.staff_id)}
      style={{background:"#eaf1f8",border:"1px solid #cfdde9",borderRadius:8,padding:"8px 12px",color:"#174968",fontSize:12,fontWeight:750,cursor:"pointer"}}>
      {openStaff===r.staff_id?"Hide timeline":"View timeline"}
     </button>
    </div>
    {openStaff===r.staff_id?<div style={{display:"grid",gap:7,background:"#f8fafc",borderRadius:8,padding:10}}>
     {r.events.map(e=><div key={e.id} style={{display:"flex",gap:10,flexWrap:"wrap",alignItems:"center",fontSize:12,borderBottom:"1px solid #e4eaf1",paddingBottom:7}}>
      <strong>{eventName(e.punch_type)}</strong><span>{stamp(e.occurred_at)}</span><span>{e.source}</span>
      <span style={{color:e.processing_status==="processed"?"#087443":"#92400e"}}>{e.processing_status}</span>
      {e.processing_status==="processed"&&e.latitude!==null&&e.longitude!==null?<a href={mapUrl(e.latitude,e.longitude)} target="_blank" rel="noopener noreferrer">GPS</a>:null}
      {e.selfie_url?<a href={e.selfie_url} target="_blank" rel="noopener noreferrer">Selfie</a>:null}
     </div>)}
     {!r.events.length?<span style={{fontSize:12,color:"#64748b"}}>No recorded events for this day.</span>:null}
    </div>:null}
   </article>)}
   {data?<p style={{fontSize:12,color:"#64748b",margin:0}}>No Punch does not automatically mean Absent; use the Attendance Report and verified weekly-off roster for payroll decisions. Location means the last verified attendance event, not continuous position tracking.</p>:null}
  </div>
 </section>;
}
