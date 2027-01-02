import { StudioTable } from "../components/StudioTable";
import {useEffect,useState} from "react";
import {useUiLanguage} from "../lib/use-ui-language";
import {AttendanceKioskAdmin,type KioskPins} from "../components/AttendanceKioskAdmin";
import "../components/attendance-kiosk.css";
type Device={id:number;device_name:string;vendor:string;vendor_label?:string|null;device_uid:string;status:string;ingest_enabled:number;last_sync_at:string|null;token_registered:number};
type Kiosk={enabled:number;expires_at_ms:number};
const isKiosk=(device:Device|null)=>device?.vendor==="Other"&&device.vendor_label==="Shared Kiosk";
type Staff={id:number;name:string;department:string};
type Mapping={external_employee_id:string;staff_id:number;staff_name:string};
const control:React.CSSProperties={width:"100%",minWidth:0,padding:"10px 11px",border:"1px solid #cddbe6",borderRadius:9,background:"#fff",fontSize:13};
const button:React.CSSProperties={padding:"10px 13px",border:0,borderRadius:9,color:"#fff",background:"#123b59",fontSize:13,fontWeight:700,cursor:"pointer"};
const card:React.CSSProperties={border:"1px solid #dde6ed",background:"#fff",padding:18,borderRadius:12};
export default function HrmDeviceEnrollment(){
 const {t}=useUiLanguage();
 const [devices,setDevices]=useState<Device[]>([]),[selected,setSelected]=useState(0),[details,setDetails]=useState<Device|null>(null),[staff,setStaff]=useState<Staff[]>([]),[mappings,setMappings]=useState<Mapping[]>([]);
 const [kiosk,setKiosk]=useState<Kiosk|null>(null),[pins,setPins]=useState<KioskPins|null>(null);
 const [externalId,setExternalId]=useState(""),[staffId,setStaffId]=useState(0),[token,setToken]=useState(""),[busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[error,setError]=useState("");
 async function list(){const r=await fetch("/api/hrm/devices",{credentials:"same-origin",cache:"no-store"});const j=await r.json() as any;if(!r.ok||!j.success)throw Error(j.error||"Unable to load device registry");setDevices((j.devices||[]).filter((d:Device)=>(["ZKTeco","Hikvision"].includes(d.vendor)||isKiosk(d))));}
 async function detail(id:number){const r=await fetch("/api/hrm/device-enrollment?device_id="+id,{credentials:"same-origin",cache:"no-store"});const j=await r.json() as any;if(!r.ok||!j.success)throw Error(j.error||"Unable to load device enrollment");setDetails(j.device);setStaff(j.staff||[]);setMappings(j.mappings||[]);setKiosk(j.kiosk||null);setPins(j.pins||null);}
 useEffect(()=>{void list().catch(e=>setError(String(e.message||e)));},[]);
 useEffect(()=>{setToken("");setDetails(null);setKiosk(null);setPins(null);if(selected)void detail(selected).catch(e=>setError(String(e.message||e)));},[selected]);
 async function act(body:Record<string,unknown>){
  setBusy(true);setError("");setNotice("");
  try{const r=await fetch("/api/hrm/device-enrollment",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({device_id:selected,...body})});const j=await r.json() as any;if(!r.ok||!j.success)throw Error(j.error||"Enrollment update failed");setNotice(j.message||"Saved");
   if(j.token)setToken(String(j.token));else if(body.operation==="rotate_token")setToken("");await detail(selected);await list();
  }catch(e){setError(String(e instanceof Error?e.message:e));}finally{setBusy(false);}
 }
 return <main style={{maxWidth:1100,margin:"0 auto",display:"grid",gap:16,color:"#18364d"}}>
  <header><div style={{fontSize:12,color:"#718096"}}>{t("JupiterBD ERP / HR & Payroll")}</div><h1 style={{fontSize:24,margin:"7px 0"}}>{t("Device Attendance Enrollment")}</h1><p style={{fontSize:13,color:"#64748b",margin:0}}>{t("Map employee IDs from real ZKTeco or Hikvision devices, generate a one-time outbound connector token and monitor verified sync. Private LAN devices require a supported on-premises connector; this page does not connect to them automatically.")}</p></header>
  {error?<p role="alert" style={{...card,color:"#ad2929"}}>{t(error)}</p>:null}{notice?<p role="status" style={{...card,color:"#087443"}}>{t(notice)}</p>:null}
  <section style={card}><label style={{display:"grid",gap:6,fontSize:12,fontWeight:750}}>{t("Registered device")}<select style={{...control,maxWidth:430}} value={selected} onChange={e=>setSelected(Number(e.target.value))}><option value={0}>{t("Select registered device or shared kiosk")}</option>{devices.map(d=><option key={d.id} value={d.id}>{d.device_name} · {d.vendor} · {d.device_uid}</option>)}</select></label>{!devices.length?<p style={{fontSize:12,color:"#64748b"}}>{t("Register a ZKTeco or Hikvision attendance terminal in HR & Payroll first.")}</p>:null}</section>
  {details&&isKiosk(details)?<AttendanceKioskAdmin name={details.device_name} uid={details.device_uid} staff={staff} members={mappings} registration={kiosk} pins={pins} busy={busy} act={act}/>:details?<><section style={card}><h2 style={{fontSize:17,marginTop:0}}>{t("Verified connection status")}</h2><p style={{fontSize:13}}><strong>{details.device_name}</strong> · {details.vendor} · {details.device_uid}</p>
   <p style={{fontSize:13}}>{t("Device")}: <strong>{t(details.status)}</strong> · {t("Ingestion")}: <strong>{t(details.ingest_enabled?"Enabled":"Disabled")}</strong> · {t("Last Verified Sync")}: <strong>{details.last_sync_at||t("Not yet synced")}</strong></p>
   <div style={{display:"flex",flexWrap:"wrap",gap:10}}>
    <button style={button} disabled={busy} onClick={()=>void act({operation:"rotate_token"})}>{t("Rotate / Generate Secret Token")}</button>
    <button style={{...button,background:"#08775b"}} disabled={busy||!details.token_registered||Boolean(details.ingest_enabled)} onClick={()=>void act({operation:"set_ingest",enabled:true})}>{t("Enable Verified Ingest")}</button>
    <button style={{...button,background:"#ac3131"}} disabled={busy||!details.ingest_enabled} onClick={()=>void act({operation:"set_ingest",enabled:false})}>{t("Disable Ingest")}</button>
   </div>
   {token?<div style={{marginTop:16,padding:12,background:"#fff5df",border:"1px solid #eacb82",borderRadius:9}}><strong style={{fontSize:13}}>{t("One-time secret: copy and store now")}</strong><input aria-label={t("One-time device connector secret")} readOnly style={{...control,fontFamily:"monospace",marginTop:8}} value={token}/><button style={{...button,marginTop:8}} onClick={()=>void navigator.clipboard?.writeText(token)}>{t("Copy token")}</button><p style={{fontSize:11}}>{t("Secret is not stored in the browser or returned again. Rotating a token immediately revokes the previous token and disables ingestion until re-enabled.")}</p></div>:null}
  </section>
  <section style={card}><h2 style={{fontSize:17,marginTop:0}}>{t("Link biometric IDs to staff")}</h2><form onSubmit={e=>{e.preventDefault();void act({operation:"map",external_employee_id:externalId,staff_id:staffId});}} style={{display:"flex",alignItems:"end",gap:10,flexWrap:"wrap"}}>
   <label style={{display:"grid",gap:5,fontSize:12,fontWeight:700,flex:"1 1 180px"}}>{t("Employee ID on device")}<input required maxLength={80} style={control} value={externalId} onChange={e=>setExternalId(e.target.value)} placeholder="Example: 1001"/></label>
   <label style={{display:"grid",gap:5,fontSize:12,fontWeight:700,flex:"1 1 250px"}}>{t("ERP staff")}<select required value={staffId} style={control} onChange={e=>setStaffId(Number(e.target.value))}><option value={0}>{t("Select authorized staff")}</option>{staff.map(s=><option key={s.id} value={s.id}>{s.name} · Staff #{s.id} · {s.department}</option>)}</select></label>
   <button type="submit" disabled={busy||!staffId} style={button}>{t("Save Mapping")}</button>
  </form>
  <div style={{overflowX:"auto",marginTop:13}}><StudioTable tableId="t1" style={{borderCollapse:"collapse",width:"100%",fontSize:12}}><thead><tr style={{background:"#edf4f9",textAlign:"left"}}><th style={{padding:10}}>{t("Device Employee ID")}</th><th style={{padding:10}}>{t("ERP Staff")}</th></tr></thead><tbody>{mappings.map(m=><tr key={m.external_employee_id} style={{borderBottom:"1px solid #e4edf4"}}><td style={{padding:10}}>{m.external_employee_id}</td><td style={{padding:10}}>{m.staff_name} (#{m.staff_id})</td></tr>)}{!mappings.length?<tr><td colSpan={2} style={{padding:14,color:"#64748b"}}>{t("No employee mappings. Add mappings before enabling ingestion.")}</td></tr>:null}</tbody></StudioTable></div></section>
  <section style={card}><h2 style={{fontSize:16,margin:"0 0 8px"}}>{t("Connector event contract")}</h2><p style={{fontSize:12,color:"#64748b"}}>{t("Approved on-premises collector sends HTTPS POST to")} <code>/api/hrm/device-ingest</code> {t("with a Bearer token, the registered")} <code>X-HRM-Device-Uid</code> {t("header and JSON:")} <code>external_event_id</code>, <code>external_employee_id</code>, <code>punch_type</code> (check_in / check_out), <code>occurred_at</code> (ISO timestamp with timezone). {t("Device metadata, origin, local attendance day, review status and source event are stored on the server. The endpoint never receives fingerprints or biometric templates.")}</p></section>
 </>:null}
 </main>;
}
