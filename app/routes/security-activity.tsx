import { StudioTable } from "../components/StudioTable";
import { useUiLanguage } from "../lib/use-ui-language";
import { useEffect, useState } from "react";
type EventRow={id:number;actor_type:string;actor_label:string;actor_identifier:string;event_type:string;ip_address:string;user_agent:string|null;latitude:number|null;longitude:number|null;location_accuracy:number|null;created_at:string};
type AuditRow={source:string;id:number;actor_staff_id:number|null;actor_label:string;action:string;module:string;entity_type:string|null;entity_id:string|null;created_at:string};
function isAuditRow(value:unknown):value is AuditRow{
 if(typeof value!=="object"||value===null||Array.isArray(value))return false;
 const row=value as Record<string,unknown>;
 const nullableString=(v:unknown)=>v===null||typeof v==="string";
 return (row.source==="erp"||row.source==="customer")&&typeof row.id==="number"&&Number.isSafeInteger(row.id)&&row.id>0
  &&(row.actor_staff_id===null||typeof row.actor_staff_id==="number"&&Number.isSafeInteger(row.actor_staff_id)&&row.actor_staff_id>0)
  &&typeof row.actor_label==="string"&&typeof row.action==="string"&&typeof row.module==="string"
  &&nullableString(row.entity_type)&&nullableString(row.entity_id)&&typeof row.created_at==="string";
}
function readAuditEvents(body:unknown):AuditRow[]{
 if(typeof body!=="object"||body===null||Array.isArray(body))throw Error("Audit records unavailable");
 const data=body as Record<string,unknown>;
 if(data.success!==true||!Array.isArray(data.events)||data.events.length>200||!data.events.every(isAuditRow))throw Error("Audit records unavailable");
 return data.events;
}
export default function SecurityActivityPage(){
   const { t } = useUiLanguage();
const [rows,setRows]=useState<EventRow[]>([]);const [canAudit,setCanAudit]=useState(false);const [audit,setAudit]=useState(false);const [auditRows,setAuditRows]=useState<AuditRow[]>([]);const [auditLoading,setAuditLoading]=useState(false);const [auditError,setAuditError]=useState("");const [error,setError]=useState("");const [loading,setLoading]=useState(true);
 useEffect(()=>{let live=true;fetch("/api/security-activity",{credentials:"same-origin"}).then(async r=>{const d=await r.json() as any;if(!r.ok||!d.success)throw new Error(d.error||"Unable to load activity");if(live){setRows(d.events||[]);setCanAudit(d.canAudit===true);}}).catch(e=>{if(live)setError(e.message);}).finally(()=>{if(live)setLoading(false);});return()=>{live=false;};},[]);
 useEffect(()=>{
  if(!audit||!canAudit)return;
  let live=true;setAuditLoading(true);setAuditRows([]);setAuditError("");
  fetch("/api/security-activity?view=audit",{credentials:"same-origin"}).then(async response=>{
   if(!response.ok)throw Error("Audit records unavailable");
   const rows=readAuditEvents(await response.json());
   if(live)setAuditRows(rows);
  }).catch(()=>{if(live)setAuditError("Audit records unavailable");}).finally(()=>{if(live)setAuditLoading(false);});
  return()=>{live=false;};
 },[audit,canAudit]);
 const label=(e:string)=>({login:t("Successful login"),login_failed:t("Failed login"),logout:t("Manual logout"),idle_timeout:t("Idle auto logout"),password_reset:t("Password reset")}[e]||e);
 return <main style={{padding:22,maxWidth:1500,margin:"0 auto"}}><div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap"}}><div><h1 style={{margin:"0 0 5px",color:"#173047"}}>{t("Security & Login Activity")}</h1><p style={{margin:0,color:"#718096",fontSize:13}}>{t("Recent staff and customer login events, IP addresses and browser GPS records (latest 200)")}</p></div><button onClick={()=>window.location.reload()} style={{padding:"10px 15px",border:"1px solid #d6e0e8",borderRadius:8,background:"#fff",fontWeight:700}}>{t("Refresh")}</button></div>
 {canAudit&&<nav aria-label={t("Security & Audit")} style={{display:"flex",gap:8,flexWrap:"wrap",marginTop:16}}>
  <button type="button" aria-pressed={!audit} onClick={()=>setAudit(false)}>{t("Login Activity")}</button>
  <button type="button" aria-pressed={audit} onClick={()=>setAudit(true)}>{t("Audit Logs")}</button>
 </nav>}
 {error&&<p role="alert" style={{padding:12,background:"#fff0ef",color:"#a33b35",borderRadius:8}}>{error}</p>}
 {audit&&canAudit?<section aria-label={t("Audit Logs")} style={{marginTop:18}}>
  <h2>{t("Audit Logs")}</h2><p>{t("Read-only customer, billing, storage and license activity")}</p>
  {auditError&&<p role="alert">{t(auditError)}</p>}
  <div style={{overflowX:"auto"}}><StudioTable tableId="t2" style={{width:"100%",minWidth:700,borderCollapse:"collapse",fontSize:13}}>
   <thead><tr style={{textAlign:"left"}}>{["Time","Actor","Module","Action","Record type","Record ID"].map(x=><th key={x} style={{padding:10,whiteSpace:"nowrap"}}>{t(x)}</th>)}</tr></thead>
   <tbody>{auditLoading?<tr><td colSpan={6}>{t("Loading activity…")}</td></tr>:auditRows.length?auditRows.map(row=><tr key={row.source+":"+row.id}>
    <td style={{padding:10,whiteSpace:"nowrap"}}>{row.created_at}</td><td style={{padding:10}}>{row.actor_label}{row.actor_staff_id!==null?" #"+row.actor_staff_id:""}</td>
    <td style={{padding:10}}>{row.module}</td><td style={{padding:10,overflowWrap:"anywhere"}}>{row.action}</td>
    <td style={{padding:10}}>{row.entity_type||"—"}</td><td style={{padding:10}}>{row.entity_id||"—"}</td>
   </tr>):!auditError?<tr><td colSpan={6}>{t("No audit activity recorded yet.")}</td></tr>:null}</tbody>
  </StudioTable></div>
 </section>:<>
 <div style={{marginTop:18,overflowX:"auto",background:"#fff",border:"1px solid #e2e8f0",borderRadius:12}}><StudioTable tableId="t1" style={{width:"100%",minWidth:1100,borderCollapse:"collapse",fontSize:12}}><thead><tr style={{background:"#1e415c",color:"#fff",textAlign:"left"}}>{["Time","Account type","Name / Customer","Identifier","Event","IP Address","GPS Location","Accuracy","Device / Browser"].map(x=><th key={x} style={{padding:12,whiteSpace:"nowrap"}}>{x}</th>)}</tr></thead><tbody>{loading?<tr><td colSpan={9} style={{padding:24,textAlign:"center"}}>{t("Loading activity…")}</td></tr>:rows.length?rows.map(x=><tr key={x.id} style={{borderTop:"1px solid #edf1f5"}}><td style={{padding:11,whiteSpace:"nowrap"}}>{x.created_at}</td><td style={{padding:11}}>{x.actor_type==="customer"?t("Customer"):t("Staff / Admin")}</td><td style={{padding:11}}><strong>{x.actor_label}</strong></td><td style={{padding:11}}>{x.actor_identifier||"—"}</td><td style={{padding:11,whiteSpace:"nowrap",fontWeight:700,color:x.event_type==="login"?"#087443":x.event_type==="login_failed"?"#b42318":"#526477"}}>{label(x.event_type)}</td><td style={{padding:11,fontFamily:"monospace"}}>{x.ip_address}</td><td style={{padding:11}}>{x.latitude!=null&&x.longitude!=null?<a target="_blank" rel="noreferrer" href={`https://www.google.com/maps?q=${x.latitude},${x.longitude}`} style={{color:"#087f83"}}>{x.latitude.toFixed(5)}, {x.longitude.toFixed(5)} ↗</a>:t("Not available")}</td><td style={{padding:11}}>{x.location_accuracy!=null?Math.round(x.location_accuracy)+" m":"—"}</td><td style={{padding:11,maxWidth:250,overflowWrap:"anywhere"}}>{x.user_agent||"—"}</td></tr>):<tr><td colSpan={9} style={{padding:24,textAlign:"center",color:"#718096"}}>{t("No security activity recorded yet.")}</td></tr>}</tbody></StudioTable></div><p style={{fontSize:11,color:"#718096",marginTop:10}}>Login GPS is an access audit record, not staff attendance. Device punches and mobile attendance are stored separately in HRM. Location is device-provided and may be approximate.</p></>}</main>;
}
