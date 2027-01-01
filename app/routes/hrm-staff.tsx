import { StudioTable } from "../components/StudioTable";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import {useEffect,useMemo,useRef,useState} from "react";
import {useStaffListRefresh} from "../components/use-staff-list-refresh";
import {useUiLanguage} from "../lib/use-ui-language";
import LegacyEmployeeImport from "../components/LegacyEmployeeImport";
import StaffOnboardingForm from "../components/StaffOnboardingForm";
import AppUserLauncher from "../components/AppUserLauncher";
import StaffProfileWorkspace from "../components/StaffProfileWorkspace";
import StaffDocumentsPanel from "../components/StaffDocumentsPanel";
import StaffEmployeeSecurityPanel from "../components/StaffEmployeeSecurityPanel";
type Staff={id:number;name:string;email:string;phone:string|null;role:string;department:string|null;salary:number|null;hire_date:string|null;is_active:number;branches:string;employment_status:string;employee_code?:string|null;position_name?:string|null;designation?:string|null;office_phone?:string|null};
type Data={success:boolean;staff:Staff[];canManage:boolean;canSalaryManage:boolean;canSalaryView:boolean;canLifecycleView:boolean;canLifecycleManage:boolean;canRejoin:boolean;canDocuments:boolean;canSecurityManage:boolean;ownStaffId:number};
type Lifecycle={success:boolean;staff:{id:number;name:string;current_status:string;original_hire_date:string|null};canManage:boolean;canRejoin:boolean;canChangeSalary:boolean;events:{id:number;action:string;effective_date:string;reason:string;previous_status:string;new_status:string;created_at:string}[];periods:{id:number;start_date:string;end_date:string|null;end_type:string|null;exit_reason:string|null}[]};
const panel:React.CSSProperties={background:"#fff",border:"1px solid #e1e7ee",borderRadius:13,padding:16};
const input:React.CSSProperties={width:"100%",minWidth:0,padding:"10px 11px",border:"1px solid var(--jos-line,#cbd5e1)",borderRadius:8,fontSize:13};
const label:React.CSSProperties={display:"grid",gap:5,fontSize:12,color:"#405d73",fontWeight:700};
const btn:React.CSSProperties={border:0,background:"#123b59",color:"white",borderRadius:8,fontSize:13,fontWeight:700,padding:"10px 14px",cursor:"pointer"};
export default function HrmStaffDirectory(){
 const {t}=useUiLanguage();
 const [data,setData]=useState<Data|null>(null),[search,setSearch]=useState(""),[pick,setPick]=useState({branch:"",role:"",designation:""}),[edit,setEdit]=useState<Staff|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const [lifecycle,setLifecycle]=useState<Lifecycle|null>(null),[lifecycleStaff,setLifecycleStaff]=useState<Staff|null>(null);
 const [selectedStaff,setSelectedStaff]=useState<Staff|null>(null);
 const [documentsStaff,setDocumentsStaff]=useState<Staff|null>(null),[securityStaff,setSecurityStaff]=useState<Staff|null>(null);
 const [transition,setTransition]=useState({operation:"resign",effective_date:new Date(Date.now()+21600000).toISOString().slice(0,10),reason:"",salary:""});
 async function openLifecycle(st:Staff){
  setError("");setLifecycle(null);setLifecycleStaff(st);
  try{const r=await fetch("/api/hrm/staff-lifecycle?staff_id="+encodeURIComponent(String(st.id)),{credentials:"same-origin",cache:"no-store"});
   const j=await r.json() as any;if(!r.ok||!j.success)throw Error(j.error||"Employment history unavailable");
   setLifecycle(j);setTransition({operation:j.staff.current_status==="suspended"?"resume":j.staff.current_status==="active"?"resign":"rejoin",effective_date:new Date(Date.now()+21600000).toISOString().slice(0,10),reason:"",salary:""});
  }catch(e){setError(e instanceof Error?e.message:"Employment history unavailable");}
 }
 async function submitLifecycle(e:React.FormEvent<HTMLFormElement>){
  e.preventDefault();if(!lifecycleStaff)return;setBusy(true);setError("");setNotice("");
  try{const payload:Record<string,unknown>={staff_id:lifecycleStaff.id,...transition};
   if(transition.operation!=="rejoin"||transition.salary.trim()==="")delete payload.salary;else payload.salary=Number(transition.salary);
   const r=await fetch("/api/hrm/staff-lifecycle",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
   const j=await r.json() as any;if(!r.ok||!j.success)throw Error(j.error||"Lifecycle change failed");
   setNotice(j.message);setLifecycleStaff(null);setLifecycle(null);await load();
  }catch(e){setError(e instanceof Error?e.message:"Lifecycle change failed");}finally{setBusy(false);}
 }

 const pendingRead=useRef<Promise<void>|null>(null);
 async function load(quiet=false){
  while(pendingRead.current){if(quiet)return;try{await pendingRead.current;}catch{}}
  const task=(async()=>{
   try{
    const r=await fetch("/api/hrm/staff",{credentials:"same-origin",cache:"no-store"});
    if(r.status===401||r.status===403)setData(null);
    const j=await r.json() as Data&{error?:string};
    if(!r.ok||!j.success)throw Error(j.error||"Staff directory unavailable");
    setData(j);if(!quiet)setError("");
   }catch(error){if(quiet)throw error;setError(error instanceof Error?error.message:"Unable to load staff");setData(null);}
  })();
  pendingRead.current=task;
  try{await task;}finally{if(pendingRead.current===task)pendingRead.current=null;}
 }
 useEffect(()=>{void load();},[]);
 useStaffListRefresh({revalidator:{state:"idle",revalidate:()=>load(true)},navigation:{state:"idle"},root:".j-content",revision:data,defaultInterval:120_000,
  busy:!!(busy||edit||lifecycleStaff||selectedStaff||documentsStaff||securityStaff),guard:()=>!pendingRead.current});

 const places=(st:Staff)=>(st.branches||"").split(",").map(v=>v.trim()).filter(Boolean),post=(st:Staff)=>st.position_name||st.designation||"";
 const options=useMemo(()=>{const list=(values:string[])=>[...new Set(values.filter(Boolean))].sort((a,b)=>a.localeCompare(b)),rows=data?.staff||[];return {branch:list(rows.flatMap(places)),role:list(rows.map(st=>st.role)),designation:list(rows.map(post))};},[data]);
 const filtered=useMemo(()=>(data?.staff||[]).filter(x=>(!pick.branch||places(x).includes(pick.branch))&&(!pick.role||x.role===pick.role)&&(!pick.designation||post(x)===pick.designation)&&[x.name,x.email,x.employee_code||"",x.phone||"",x.department||"",x.position_name||"",x.role||"",x.branches||""].join(" ").toLowerCase().includes(search.toLowerCase())),[data,search,pick]);
 async function save(e:React.FormEvent<HTMLFormElement>){e.preventDefault();if(!edit)return;setBusy(true);setError("");setNotice("");
  try{const payload:Record<string,unknown>={staff_id:edit.id,name:edit.name,phone:edit.phone||"",department:edit.department||"operations",hire_date:(edit.hire_date||"").slice(0,10)};
   if(data?.canSalaryManage&&edit.salary!==null)payload.salary=edit.salary;
   const r=await fetch("/api/hrm/staff",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});const j=await r.json() as any;if(!r.ok||!j.success)throw Error(j.error||"Unable to save HR profile");setEdit(null);setNotice(j.message);await load();
  }catch(e){setError(e instanceof Error?e.message:"Unable to save profile");}finally{setBusy(false);}
 }
 return <main style={{maxWidth:1230,margin:"0 auto",display:"grid",gap:15,color:"#173047"}}>
 <header><div style={{fontSize:12,color:"#718096"}}>{t("JupiterBD ERP / HR & Payroll")}</div><h1 style={{fontSize:25,margin:"5px 0"}}>{t("Staff Directory & HR Profiles")}</h1><p style={{fontSize:13,color:"#64748b"}}>{t("Employee contact, salary, joining history, resignation, termination, suspension and rejoining. Existing attendance and payroll histories are retained; account roles remain under Security administration.")}</p><p style={{margin:"10px 0 0"}}><a href="/modules/hrm-my-attendance" style={{display:"inline-block",background:"#107e89",color:"#fff",fontSize:13,fontWeight:700,padding:"10px 14px",borderRadius:8}}>{t("My Mobile GPS + Selfie Attendance")}</a></p></header>
 <StaffOnboardingForm onCreated={()=>void load()}/>
 {notice?<p role="status" style={{...panel,color:"#087443"}}>{t(notice)}</p>:null}{error?<p role="alert" style={{...panel,borderColor:"#f1b6b6",color:"#a33b35"}}>{t(error)}</p>:null}
 <section style={panel}><div style={{display:"flex",gap:10,alignItems:"center",justifyContent:"space-between",flexWrap:"wrap"}}><strong style={{fontSize:17}}>{t("Employees in your scope")} · {data?.staff.length||0}</strong><UnifiedSearchBar placeholder={t("Search name, email, department or branch")} aria-label={t("Search staff")} value={search} onQuery={value => setSearch(value)} /></div>
 <div className="staff-filters" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10,marginTop:12}}>{([["branch","Branch / POP"],["role","Role"],["designation","Designation"]] as const).map(([key,name])=><label key={key} style={label}>{t(name)}<select name={"staff-"+key} style={input} value={pick[key]} onChange={e=>setPick(v=>({...v,[key]:e.target.value}))}><option value="">{t("All")}</option>{options[key].map(v=><option key={v} value={v}>{key==="role"?t(v.replaceAll("_"," ")):v}</option>)}</select></label>)}</div>
 <div style={{overflowX:"auto",marginTop:12}}><table style={{width:"100%",minWidth:850,borderCollapse:"collapse",fontSize:12}}><thead><tr style={{background:"#f2f6fa",textAlign:"left"}}>{["Employee","Role & Designation","Branch / POP","Hire Date","Status",...(data?.canSalaryView?["Basic Salary"]:[]),"Action"].map(x=><th key={x} style={{padding:10}}>{t(x)}</th>)}</tr></thead><tbody>{filtered.map(st=><tr key={st.id} style={{borderBottom:"1px solid #eaf0f6"}}><td style={{padding:10}}><strong>{st.name}</strong><div style={{fontSize:11,color:"#64748b"}}>{st.employee_code?st.employee_code+" · ":""}{st.email} {st.phone?"· "+st.phone:""}</div></td><td style={{padding:10}}><strong>{post(st)||st.department||"—"}</strong><div style={{fontSize:11,color:"#64748b"}}>{t((st.role||"staff").replaceAll("_"," "))}{post(st)&&st.department?" · "+st.department:""}</div></td><td style={{padding:10}}>{st.branches||t("Unassigned")}</td><td style={{padding:10}}>{(st.hire_date||"").slice(0,10)||"—"}</td><td style={{padding:10,color:st.is_active?"#087443":"#a33b35"}}>{t((st.employment_status|| (st.is_active?"active":"inactive")).replace("_"," "))}</td>{data?.canSalaryView?<td style={{padding:10}}>৳{Number(st.salary||0).toLocaleString("en-BD",{maximumFractionDigits:2})}</td>:null}<td style={{padding:10}}><div style={{display:"flex",gap:6,flexWrap:"wrap"}}><button disabled={busy} style={{...btn,background:"#226b86"}} onClick={()=>setSelectedStaff(st)}>{t("Details / Access")}</button>{data?.canManage?<button disabled={busy} style={btn} onClick={()=>setEdit({...st})}>{t("Edit Profile")}</button>:null}{data?.canLifecycleView?<button disabled={busy} style={{...btn,background:"#0f6c72"}} onClick={()=>void openLifecycle(st)}>{t("Employment / Rejoin")}</button>:null}{data?.canDocuments?<button type="button" disabled={busy} style={{...btn,background:"#285e87"}} onClick={()=>{setDocumentsStaff(st);setSecurityStaff(null)}}>{t("Photo / Documents")}</button>:null}{data?.canSecurityManage?<button type="button" disabled={busy} style={{...btn,background:"#52448b"}} onClick={()=>{setSecurityStaff(st);setDocumentsStaff(null)}}>{t("Access & Security")}</button>:null}</div></td></tr>)}{!filtered.length?<tr><td colSpan={data?.canSalaryView?7:6} style={{padding:17,color:"#64748b"}}>{t("No matching staff in permitted Branch/POP scope.")}</td></tr>:null}</tbody></table></div></section>
 {lifecycleStaff&&data?.canLifecycleView?<section style={panel}>
  <div style={{display:"flex",justifyContent:"space-between",gap:9,flexWrap:"wrap",alignItems:"center"}}>
   <div><h2 style={{fontSize:18,margin:"0 0 6px"}}>{t("Employment History")} · {lifecycleStaff.name}</h2>
   <p style={{fontSize:12,color:"#64748b",margin:0}}>{t("Staff #")}{lifecycleStaff.id} · {t("Current Status:")} <strong style={{textTransform:"capitalize"}}>{t(lifecycle?.staff.current_status||"Loading")}</strong></p></div>
   <button style={{...btn,background:"#e9f0f6",color:"#234"}} onClick={()=>{setLifecycleStaff(null);setLifecycle(null);}}>{t("Close History")}</button>
  </div>
  {lifecycle?<div style={{display:"grid",gap:12,marginTop:14}}>
   {(lifecycle.canManage||lifecycle.canRejoin)&&lifecycleStaff.id!==data?.ownStaffId?<form onSubmit={submitLifecycle} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(165px,1fr))",gap:10,alignItems:"end",padding:13,background:"#f5f9fc",borderRadius:10}}>
    <label style={label}>{t("HR Action")}<select style={input} value={transition.operation} onChange={e=>setTransition(x=>({...x,operation:e.target.value}))}>
     {lifecycle.staff.current_status==="active"&&lifecycle.canManage?<><option value="resign">{t("Resigned — employee leaves")}</option><option value="terminate">{t("Terminated — company ends job")}</option><option value="suspend">{t("Suspended — temporary hold")}</option></>:null}
     {lifecycle.staff.current_status==="suspended"&&lifecycle.canManage?<><option value="resume">{t("Resume from suspension")}</option><option value="resign">{t("Resigned — employee leaves")}</option><option value="terminate">{t("Terminated — company ends job")}</option></>:null}
     {["resigned","terminated","inactive"].includes(lifecycle.staff.current_status)&&lifecycle.canRejoin?<option value="rejoin">{t("Rejoin — restore employment")}</option>:null}
    </select></label>
    <label style={label}>{t("Effective Date")}<input type="date" required max={new Date(Date.now()+21600000).toISOString().slice(0,10)} style={input} value={transition.effective_date} onChange={e=>setTransition(x=>({...x,effective_date:e.target.value}))}/></label>
    {transition.operation==="rejoin"&&lifecycle.canChangeSalary?<label style={label}>{t("New Monthly Salary (optional)")}<input style={input} type="number" min="0" max="1000000000" step="0.01" placeholder={t("Keep previous salary")} value={transition.salary} onChange={e=>setTransition(x=>({...x,salary:e.target.value}))}/></label>:null}
    <label style={{...label,gridColumn:"1 / -1"}}>{t("Reason / HR note")}<textarea required minLength={5} maxLength={1000} rows={2} style={input} value={transition.reason} onChange={e=>setTransition(x=>({...x,reason:e.target.value}))} placeholder={t("Resignation received, exit reason, suspension details or rejoining approval")}/></label>
    <button disabled={busy} style={{...btn,justifySelf:"start",background:transition.operation==="rejoin"?"#087443":"#123b59"}}>{busy?t("Saving…"):t("Save Employment Action")}</button>
    <p style={{gridColumn:"1 / -1",fontSize:11,color:"#64748b",margin:0}}>{t("Resign/Terminate/Suspend immediately disable Staff Login and new Attendance. Rejoin restores the existing account and previous permissions: administrator authorization is required. Previous payroll and attendance are not deleted; final settlement is a separate HR review.")}</p>
   </form>:null}
   <h3 style={{fontSize:15,margin:0}}>{t("Employment periods")}</h3>
   <div style={{overflowX:"auto"}}><StudioTable tableId="t2" style={{minWidth:560,width:"100%",borderCollapse:"collapse",fontSize:12}}><thead><tr style={{background:"#f0f5fa",textAlign:"left"}}>{["Period","Start","End","Exit type","Note"].map(v=><th key={v} style={{padding:9}}>{t(v)}</th>)}</tr></thead><tbody>{lifecycle.periods.map((p,i)=><tr key={p.id} style={{borderBottom:"1px solid #e5ebf2"}}><td style={{padding:9}}>#{lifecycle.periods.length-i}</td><td style={{padding:9}}>{p.start_date}</td><td style={{padding:9}}>{p.end_date||"Current"}</td><td style={{padding:9}}>{p.end_type||"—"}</td><td style={{padding:9}}>{p.exit_reason||"—"}</td></tr>)}{!lifecycle.periods.length?<tr><td colSpan={5} style={{padding:10}}>No prior employment change was recorded; original hire date: {lifecycle.staff.original_hire_date||"Unknown"}.</td></tr>:null}</tbody></StudioTable></div>
   <h3 style={{fontSize:15,margin:0}}>{t("Status changes / HR audit")}</h3>
   <div style={{overflowX:"auto"}}><StudioTable tableId="t3" style={{minWidth:650,width:"100%",borderCollapse:"collapse",fontSize:12}}><thead><tr style={{textAlign:"left",background:"#f0f5fa"}}>{["Date","Action","Previous","New","Reason"].map(v=><th key={v} style={{padding:9}}>{t(v)}</th>)}</tr></thead><tbody>{lifecycle.events.map(ev=><tr key={ev.id} style={{borderBottom:"1px solid #e5ebf2"}}><td style={{padding:9}}>{ev.effective_date}</td><td style={{padding:9,textTransform:"capitalize"}}>{ev.action}</td><td style={{padding:9}}>{ev.previous_status}</td><td style={{padding:9}}>{ev.new_status}</td><td style={{padding:9,overflowWrap:"anywhere"}}>{ev.reason}</td></tr>)}{!lifecycle.events.length?<tr><td colSpan={5} style={{padding:10}}>{t("No recorded lifecycle actions yet.")}</td></tr>:null}</tbody></StudioTable></div>
  </div>:<p style={{fontSize:12,color:"#64748b"}}>{t("Loading employment records…")}</p>}
 </section>:null}
  {edit&&data?.canManage?<section style={panel}><h2 style={{fontSize:17,margin:"0 0 12px"}}>{t("Edit HR Profile")} · {edit.name}</h2><form onSubmit={save} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(190px,1fr))",gap:12}}>
  <label style={label}>{t("Employee name")}<input style={input} required maxLength={150} value={edit.name} onChange={e=>setEdit(v=>v?{...v,name:e.target.value}:v)}/></label>
  <label style={label}>{t("Phone")}<input style={input} maxLength={30} value={edit.phone||""} onChange={e=>setEdit(v=>v?{...v,phone:e.target.value}:v)}/></label>
  <label style={label}>{t("Department")}<input style={input} required maxLength={100} value={edit.department||""} onChange={e=>setEdit(v=>v?{...v,department:e.target.value}:v)}/></label>
  <label style={label}>{t("Hire date")}<input style={input} type="date" value={(edit.hire_date||"").slice(0,10)} onChange={e=>setEdit(v=>v?{...v,hire_date:e.target.value}:v)}/></label>
  {data.canSalaryManage&&edit.salary!==null?<label style={label}>{t("Monthly salary (BDT)")}<input style={input} type="number" step="0.01" min="0" max="1000000000" value={edit.salary} onChange={e=>setEdit(v=>v?{...v,salary:Number(e.target.value)}:v)}/><span style={{fontSize:11,fontWeight:400,color:"#64748b"}}>{edit.id===data.ownStaffId?"Own salary changes are blocked by the server.":"Salary changes are audited."}</span></label>:null}
  <div style={{display:"flex",gap:8,alignItems:"end"}}><button disabled={busy} style={btn}>{busy?t("Saving…"):t("Save Profile")}</button><button type="button" style={{...btn,background:"#eff3f7",color:"#173047"}} onClick={()=>setEdit(null)}>{t("Close")}</button>{data.canSecurityManage&&edit.id!==data.ownStaffId?<AppUserLauncher key={edit.id} staffId={edit.id} onSaved={()=>void load()}/>:null}</div>
 </form><p style={{fontSize:11,color:"#64748b"}}>{t("Changing an HR profile does not reset credentials, activate a disabled account or change Security roles. Previous payroll rows are preserved.")}</p></section>:null}
  {documentsStaff&&data?.canDocuments?<div style={{display:"grid",gap:9}}><div style={{display:"flex",justifyContent:"flex-end"}}><button type="button" style={{...btn,background:"#eaf1f7",color:"#17445e"}} onClick={()=>setDocumentsStaff(null)}>{t("Close Documents")}</button></div><StaffDocumentsPanel staffId={documentsStaff.id} staffName={documentsStaff.name}/></div>:null}
  {securityStaff&&data?.canSecurityManage?<div style={{display:"grid",gap:9}}><div style={{display:"flex",justifyContent:"flex-end"}}><button type="button" style={{...btn,background:"#eaf1f7",color:"#17445e"}} onClick={()=>setSecurityStaff(null)}>{t("Close Access & Security")}</button></div><StaffEmployeeSecurityPanel staffId={securityStaff.id} staffName={securityStaff.name}/></div>:null}
  {selectedStaff?<StaffProfileWorkspace staff={selectedStaff} onClose={()=>setSelectedStaff(null)} onChanged={()=>void load()}/>:null}
  <LegacyEmployeeImport/>
 </main>;
}
