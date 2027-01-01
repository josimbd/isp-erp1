import { StudioTable } from "../components/StudioTable";
import {CollectorPresetSelect} from "../components/CollectorPresetSelect";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import {useEffect,useState} from "react";
import {useUiLanguage} from "../lib/use-ui-language";
type Device={
 id:number;device_name:string;vendor:string;vendor_label:string;model:string|null;firmware_version:string|null;
 adapter_code:string|null;device_uid:string;serial_number:string|null;branch_name:string|null;
 location_name:string|null;status:string;connection_status:string;status_label:string;reason:string;
 ingest_enabled:number;last_sync_at:string|null;last_heartbeat_at:string|null;last_probe_at:string|null;
 last_probe_online:number|null;heartbeat_age_seconds:number|null;last_error:string|null;adapter_status:string|null;
};
type DeviceResponse={success:boolean;devices:Device[];counts:{online:number;offline:number;pending:number;disabled:number;not_applicable:number};note:string;error?:string};
const fields={
 device_name:"",vendor:"ZKTeco",other_vendor:"",model:"",firmware_version:"",serial_number:"",
 device_uid:"",branch_name:"",location_name:"",adapter_code:""
};
const card:React.CSSProperties={border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",background:"var(--bg-surface,var(--jos-paper))",borderRadius:13,padding:15,minWidth:0};
const input:React.CSSProperties={width:"100%",boxSizing:"border-box",border:"1px solid #cddae6",borderRadius:9,padding:"11px 10px",fontSize:14,color:"var(--color-text-main,var(--jos-ink))",background:"var(--bg-surface,var(--jos-paper))"};
const button:React.CSSProperties={border:0,borderRadius:9,background:"var(--workspace-action-bg,var(--color-primary,var(--jos-action)))",color:"var(--workspace-action-text,var(--color-on-primary,#fff))",padding:"11px 15px",fontSize:13,fontWeight:750,cursor:"pointer"};
const tz=(date:string|null)=>{if(!date)return "Not yet";const ms=date.length===19&&date[10]===" "?Date.parse(date.replace(" ","T")+"Z"):Date.parse(date);return Number.isFinite(ms)?new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Dhaka",dateStyle:"medium",timeStyle:"short"}).format(new Date(ms)):"Not yet";};
const badgeColors:Record<string,{bg:string,fg:string}>={
 online:{bg:"#d9fbe8",fg:"#086542"},offline:{bg:"#ffebeb",fg:"#a52424"},
 pending:{bg:"#fff4d6",fg:"#885500"},disabled:{bg:"#eceef2",fg:"#536171"},
 not_applicable:{bg:"#e9f2fc",fg:"#305e80"}
};
export default function HrmAttendanceDevices(){
 const {t}=useUiLanguage();
 const [devices,setDevices]=useState<Device[]>([]),[counts,setCounts]=useState<DeviceResponse["counts"]|null>(null);
 const [form,setForm]=useState(fields),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState(""),[search,setSearch]=useState("");
 const [showAdd,setShowAdd]=useState(false),[synced,setSynced]=useState("");
 async function load(){
  try{
   const r=await fetch("/api/hrm/devices",{credentials:"same-origin",cache:"no-store"});
   const j=await r.json() as DeviceResponse;
   if(!r.ok||!j.success)throw Error(j.error||"Unable to load attendance devices");
   setDevices(j.devices||[]);setCounts(j.counts);setSynced(new Date().toLocaleTimeString("en-GB",{timeZone:"Asia/Dhaka"}));setError("");
  }catch(e){setError(e instanceof Error?e.message:"Unable to load devices");}
 }
 useEffect(()=>{void load();const timer=window.setInterval(()=>{void load();},30000);return()=>window.clearInterval(timer);},[]);
 async function add(e:React.FormEvent<HTMLFormElement>){
  e.preventDefault();setBusy(true);setError("");setNotice("");
  try{
   const vendor=form.vendor==="Other"?form.other_vendor.trim():form.vendor;
   if(!vendor)throw Error("Enter the other vendor/brand name");
   const body={...form,vendor};
   const r=await fetch("/api/hrm/devices",{method:"POST",headers:{"Content-Type":"application/json"},credentials:"same-origin",body:JSON.stringify(body)});
   const j=await r.json() as any;
   if(!r.ok||!j.success)throw Error(j.error||"Device registration failed");
   setNotice(j.message||"Device registered");setForm(fields);setShowAdd(false);await load();
  }catch(e){setError(e instanceof Error?e.message:"Could not register device");}finally{setBusy(false);}
 }
 const filtered=devices.filter(d=>(d.device_name+" "+d.vendor_label+" "+d.device_uid+" "+(d.branch_name||"")+" "+d.connection_status).toLowerCase().includes(search.toLowerCase()));
 const label=(name:string,key:keyof typeof fields,required=false,placeholder="")=><label style={{display:"grid",gap:5,fontSize:12,fontWeight:750}}>
  {t(name)}<input style={input} value={form[key]} placeholder={t(placeholder)} maxLength={key==="location_name"?150:120} required={required} onChange={e=>setForm(v=>({...v,[key]:e.target.value}))}/>
 </label>;
 return <main className="erp-fluid-workspace" style={{display:"grid",gap:13,minWidth:0,color:"var(--color-text-main,var(--jos-ink))"}}>
  <style>{`
   .hrm-device-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(126px,1fr));gap:9px}
   .hrm-device-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(185px,1fr));gap:12px}
   .hrm-device-table{overflow-x:auto;max-width:100%;min-width:0}
   @media(max-width:720px){.hrm-device-stats{grid-template-columns:repeat(3,minmax(0,1fr))}
   .hrm-device-desktop{display:none!important}.hrm-device-mobile{display:grid!important;grid-template-columns:minmax(0,1fr);gap:10px}
   .hrm-device-toolbar{display:grid!important;grid-template-columns:minmax(0,1fr);width:100%}
   .hrm-device-toolbar button{width:100%}}
  `}</style>
  <header>
   <div style={{fontSize:12,color:"var(--jos-muted)"}}>{t("JupiterBD ERP / HR & Payroll")}</div>
   <h1 style={{margin:"5px 0",fontSize:24}}>{t("Attendance Device Management")}</h1>
   <p style={{fontSize:13,color:"var(--jos-muted)"}}>{t("Register ZKTeco / Hikvision attendance terminals and additional hardware vendors. Monitor")} <strong>{t("Verified Online / Offline")}</strong> {t("status without opening private LAN ports. Last attendance sync and last heartbeat are separate.")}</p>
  </header>
  {error?<p role="alert" style={{...card,borderColor:"#feb2b2",color:"#a12626"}}>{t(error)}</p>:null}
  {notice?<p role="status" style={{...card,borderColor:"#9be8be",color:"#0e7154"}}>{t(notice)}</p>:null}
  <section style={card}>
   <div className="hrm-device-stats">
    {(["online","offline","pending","disabled","not_applicable"] as const).map(k=><div key={k} style={{padding:11,borderRadius:10,background:badgeColors[k].bg,color:badgeColors[k].fg}}>
     <div style={{fontSize:12,fontWeight:750}}>{t(k==="not_applicable"?"Mobile GPS":k[0].toUpperCase()+k.slice(1))}</div>
     <strong style={{fontSize:25}}>{counts?.[k]??"—"}</strong>
    </div>)}
   </div>
   <p style={{fontSize:12,color:"var(--jos-muted)",marginBottom:0}}>{t("Auto-refresh every 30 seconds · Last checked:")} {synced||t("Not checked")} · {t("Online requires fresh successful physical-device probe; Offline follows a failed probe or a gap of more than 180 seconds. Pending means no verified reachability evidence.")}</p>
  </section>
  <section style={card}>
   <div className="hrm-device-toolbar" style={{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:10}}>
    <div><h2 style={{fontSize:17,margin:0}}>{t("Registered Attendance Devices")}</h2><p style={{fontSize:12,color:"var(--jos-muted)",margin:"4px 0"}}>{devices.length} {t("device(s) visible in your authorized branch scope")}</p></div>
    <div style={{display:"flex",flexWrap:"wrap",gap:8}}>
     <button type="button" style={button} onClick={()=>setShowAdd(v=>!v)}>{t(showAdd?"Close Add Device":"Add Attendance Device")}</button>
     <button type="button" style={{...button,background:"#e8f0f9",color:"#153f61"}} onClick={()=>void load()}>{t("Refresh Status")}</button>
    </div>
   </div>
   {showAdd?<form onSubmit={e=>void add(e)} style={{display:"grid",gap:12,padding:13,background:"#f6f9fc",borderRadius:11,marginTop:13}}>
    <h3 style={{fontSize:16,margin:0}}>{t("Register hardware")}</h3>
    <div className="hrm-device-form">
     <CollectorPresetSelect driver="attendance" apply={p=>setForm(v=>({...v,vendor:"Other",other_vendor:p.vendor,model:p.model,adapter_code:p.adapter}))}/>
     {label("Device name","device_name",true,"Head Office Attendance 01")}
     <label style={{display:"grid",gap:5,fontSize:12,fontWeight:750}}>{t("Vendor / Brand")}
      <select style={input} value={form.vendor} onChange={e=>setForm(v=>({...v,vendor:e.target.value}))}>
       <option>ZKTeco</option><option>Hikvision</option><option value="Shared Kiosk">{t("Shared Kiosk")}</option><option>{t("Other")}</option><option>{t("Mobile GPS")}</option>
      </select>
     </label>
     {form.vendor==="Other"?label("Other vendor / brand","other_vendor",true,"Brand name"):null}
     {label("Device model","model",false,"e.g. K40 or DS-K1T")}
     {label("Firmware version","firmware_version")}
     {label("Serial number","serial_number")}
     {label("Unique device ID","device_uid",true,"Device's unique ID / SN")}
     {label("Branch","branch_name",false,"Registered ERP branch")}
     {label("Location / Office","location_name")}
     {label("Connector adapter code (optional)","adapter_code")}
    </div>
    <p style={{fontSize:12,color:"#854d0e",margin:0}}>{t("A newly registered device starts as Pending. Registering it does not test or connect a private LAN terminal. Connectors must be separately enrolled and send authenticated reachability probes.")}</p>
    <button disabled={busy} type="submit" style={{...button,justifySelf:"start"}}>{t(busy?"Registering…":"Register Device")}</button>
   </form>:null}
   <div style={{display:"flex",gap:10,alignItems:"center",justifyContent:"space-between",flexWrap:"wrap",margin:"15px 0"}}>
    <label style={{fontSize:12,fontWeight:750,display:"grid",gap:5,minWidth:0,flex:"1 1 225px"}}>{t("Search device / status / branch")}
     <UnifiedSearchBar placeholder={t("Name, UID, branch, Online, Offline…")} value={search} onQuery={value => setSearch(value)} />
    </label>
    <a href="/modules/hrm-device-enrollment" style={{...button,textDecoration:"none",display:"inline-block"}}>{t("Device Enrollment & Staff Mapping")}</a>
   </div>
   <div className="hrm-device-mobile" style={{display:"none"}}>
    {filtered.map(d=><article key={d.id} style={{border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:10,padding:12,display:"grid",gap:9}}>
     <div style={{display:"flex",gap:8,justifyContent:"space-between",alignItems:"center",flexWrap:"wrap"}}>
      <strong style={{fontSize:15}}>{d.device_name}</strong>
      <span style={{background:(badgeColors[d.connection_status]||badgeColors.pending).bg,color:(badgeColors[d.connection_status]||badgeColors.pending).fg,padding:"5px 10px",borderRadius:99,fontWeight:800,fontSize:12}}>{t(d.status_label)}</span>
     </div>
     <div style={{fontSize:12}}>{d.vendor_label} · {d.model||t("Unspecified model")} · {d.device_uid}</div>
     <div style={{display:"grid",gap:5,fontSize:12,color:"#526678"}}>
      <div><b>{t("Branch")}:</b> {d.branch_name||t("Unassigned")} · {d.location_name||"—"}</div>
      <div><b>{t("Last physical probe")}:</b> {tz(d.last_probe_at)}</div>
      <div><b>{t("Last attendance sync")}:</b> {tz(d.last_sync_at)}</div>
      <div><b>{t("Reason")}:</b> {t(d.reason)}</div>
      {d.last_error?<div style={{color:"#a12626"}}>{d.last_error}</div>:null}
     </div>
    </article>)}
   </div>
   <div className="hrm-device-desktop hrm-device-table">
    <StudioTable tableId="t1" style={{borderCollapse:"collapse",minWidth:930,width:"100%",fontSize:12}}>
     <thead><tr style={{textAlign:"left",background:"#eef4f9"}}>{["Device / UID","Vendor / Model","Branch / Location","Connection","Last real probe","Last attendance sync","Details"].map(n=><th key={n} style={{padding:10}}>{t(n)}</th>)}</tr></thead>
     <tbody>{filtered.map(d=><tr key={d.id} style={{borderBottom:"1px solid #e6edf5"}}>
      <td style={{padding:10}}><strong>{d.device_name}</strong><div style={{color:"var(--jos-muted)"}}>{d.device_uid}</div></td>
      <td style={{padding:10}}>{d.vendor_label||d.vendor}<div style={{color:"var(--jos-muted)"}}>{d.model||"—"}</div></td>
      <td style={{padding:10}}>{d.branch_name||"—"}<div>{d.location_name||"—"}</div></td>
      <td style={{padding:10}}><span style={{background:(badgeColors[d.connection_status]||badgeColors.pending).bg,color:(badgeColors[d.connection_status]||badgeColors.pending).fg,padding:"5px 10px",borderRadius:99,fontWeight:800}}>{t(d.status_label)}</span><div style={{marginTop:5,color:"var(--jos-muted)"}}>{t(d.reason)}</div></td>
      <td style={{padding:10}}>{tz(d.last_probe_at)}</td><td style={{padding:10}}>{tz(d.last_sync_at)}</td>
      <td style={{padding:10}}>{d.last_error||"—"}</td>
     </tr>)}</tbody>
    </StudioTable>
   </div>
   {filtered.length===0?<p style={{fontSize:13,color:"var(--jos-muted)"}}>{t("No matching attendance devices.")}</p>:null}
  </section>
  <section style={card}>
   <h2 style={{fontSize:17,marginTop:0}}>{t("How Offline / Online is verified")}</h2>
   <p style={{fontSize:13,lineHeight:1.65}}>{t("A trusted local attendance connector must actively reach the registered physical terminal, then POST a signed-token heartbeat to")} <code>/api/hrm/device-ingest</code> {t("with")} <code>event_type: heartbeat</code>, <code>device_reachable: true/false</code>, <code>probe_method: tcp_connect / api_handshake / device_protocol</code>, {t("and a recent timezone-aware")} <code>probed_at</code>. {t("Send every 60 seconds. A device automatically shows Offline when the last verified probe is more than 3 minutes old. Devices with no probe stay Pending, never fake Online.")}</p>
   <p style={{fontSize:12,color:"var(--jos-muted)",marginBottom:0}}>{t("Private LAN access remains local. Cloudflare Workers never connect to your biometric LAN devices directly. Historic attendance and approved payroll are not changed by monitoring.")}</p>
  </section>
 </main>;
}
