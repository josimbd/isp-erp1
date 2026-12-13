import { StudioTable } from "../components/StudioTable";
import type {GuardPolicy} from "../lib/staff-network-guard.server";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import { useUiLanguage } from "../lib/use-ui-language";
import {useEffect,useMemo,useState} from "react";
type Staff={id:number;name:string;email:string;role:string;department:string|null;is_active:number;mode:"disabled"|"alert"|"block"};
type Incident={id:number;staff_id:number;staff_name:string;staff_email:string;policy_mode:string;verdict:string;decision:string;latitude:number;longitude:number;accuracy_m:number;nearest_distance_m:number|null;nearest_location:string|null;ip_address:string;created_at:string};
type Payload={guard:GuardPolicy|null;success:boolean;error?:string;staff:Staff[];events:Incident[];canManage:boolean};
const input:React.CSSProperties={background:"#fff",border:"1px solid #cbd5e1",borderRadius:8,padding:"9px 11px",color:"#12344a",minWidth:0};
const panel:React.CSSProperties={background:"#fff",border:"1px solid #dbe5ed",borderRadius:14,padding:16};
const localDate=(date:string)=>date?new Date(date.endsWith("Z")?date:date.replace(" ","T")+"Z").toLocaleString("en-GB",{timeZone:"Asia/Dhaka",hour12:false}):"—";
export default function SecurityGeofence(){
  const { t } = useUiLanguage();
 const [payload,setPayload]=useState<Payload|null>(null),[error,setError]=useState(""),[loading,setLoading]=useState(true);
 const [search,setSearch]=useState(""),[from,setFrom]=useState(""),[to,setTo]=useState(""),[filter,setFilter]=useState("alerts");
 const [busy,setBusy]=useState<number|null>(null);
 async function refresh(){
  setLoading(true);
  try{
   const q=new URLSearchParams({from,to});
   const r=await fetch("/api/security-geofence?"+q,{credentials:"same-origin",cache:"no-store"});
   const j=await r.json() as Payload;
   if(!r.ok||!j.success)throw Error(j.error||"Unable to load geo-security history");
   setPayload(j);setError("");
  }catch(e){setError(e instanceof Error?e.message:"Failed to load");setPayload(null);}
  finally{setLoading(false);}
 }
 useEffect(()=>{void refresh()},[from,to]);
 async function save(staff:Staff,mode:Staff["mode"]){
  setBusy(staff.id);
  try{
   const r=await fetch("/api/security-geofence",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({staff_id:staff.id,mode})});
   const j=await r.json() as {success:boolean;error?:string};
   if(!r.ok||!j.success)throw Error(j.error||"Could not save policy");
   await refresh();
  }catch(e){setError(e instanceof Error?e.message:"Could not save policy");}
  finally{setBusy(null);}
 }
 const staff=useMemo(()=>(payload?.staff||[]).filter(s=>(s.name+" "+s.email+" "+(s.department||"")).toLowerCase().includes(search.toLowerCase())),[payload,search]);
 const events=useMemo(()=>(payload?.events||[]).filter(e=>(filter==="all"||e.decision==="alert"||e.decision==="block")&&(e.staff_name+" "+e.staff_email).toLowerCase().includes(search.toLowerCase())),[payload,search,filter]);
 const alerts=payload?.events.filter(e=>e.decision==="alert"||e.decision==="block").length||0;
 return <main style={{maxWidth:1480,margin:"0 auto",padding:18,display:"grid",gap:14,color:"#173448"}}>
  <header style={panel}>
   <h1 style={{fontSize:22,margin:"0 0 6px"}}>{t("Employee Login Geo-Fencing")}</h1>
   <p style={{fontSize:13,color:"#52677a",margin:"0 0 10px"}}>Approved attendance sites define login zones. Alert only is the default: delayed or unavailable GPS retries without ending the session. Only employees with an explicit Block login policy have a 60-second location-verification deadline.</p>
   <a href="/security-activity" style={{fontSize:13,color:"#087ca3"}}>{t("Security & Login Activity")}</a>
  </header>
  {payload?.guard&&<form style={panel} key={payload.guard.revision} onSubmit={async event=>{
   event.preventDefault();const f=new FormData(event.currentTarget);setBusy(0);
   try{const r=await fetch("/api/security-geofence",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...Object.fromEntries(f),enabled:f.has("enabled"),intent:"network_guard",revision:payload.guard!.revision})});
    if(!r.ok)throw Error(r.status===409?"Settings changed. Reload before saving.":"Network policy could not be saved.");await refresh();
   }catch(e){setError(e instanceof Error?e.message:"Could not save");}finally{setBusy(null);}
  }}><h2>VPN &amp; proxy detector / ভিপিএন শনাক্তকরণ</h2>
  <label><input type="checkbox" name="enabled" defaultChecked={payload.guard.enabled}/> Enable on staff login and attendance / লগইন ও হাজিরায় চালু করুন</label>
  <p>Flag records a security decision. Block rejects a matching request. The user and IP whitelist applies to all roles, including administrators.</p>
  <label>Action <select name="mode" defaultValue={payload.guard.mode}><option value="flag">Flag</option><option value="block">Block</option></select></label>
  {([["countries","Allowed country codes"],["proxy_asns","Known VPN or proxy network ASNs"],["allowed_ips","Exempt IP addresses"],["allowed_staff","Exempt staff IDs"]] as const).map(([key,title])=><label key={key} style={{display:"block"}}>{title}<input style={input} name={key} maxLength={2048} defaultValue={payload.guard![key]}/></label>)}
  <small>Separate values with commas. Empty lists apply no restriction. / একাধিক মান কমা দিয়ে লিখুন।</small><button disabled={busy===0}>Save network policy</button></form>}
  {error&&<p role="alert" style={{...panel,color:"#b42318"}}>{error}</p>}
  <section style={panel}>
   <div style={{display:"flex",flexWrap:"wrap",alignItems:"end",gap:10}}>
    <label style={{display:"grid",gap:5,fontSize:12}}>{t("From")} <input style={input} type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label>
    <label style={{display:"grid",gap:5,fontSize:12}}>{t("To")} <input style={input} type="date" value={to} onChange={e=>setTo(e.target.value)}/></label>
    <label style={{display:"grid",gap:5,fontSize:12}}>{t("Employee")} <UnifiedSearchBar placeholder={t("Name or email")} value={search} onQuery={value => setSearch(value)} /></label>
    <label style={{display:"grid",gap:5,fontSize:12}}>{t("Events")} <select style={input} value={filter} onChange={e=>setFilter(e.target.value)}><option value="alerts">{t("Alerts & blocks")}</option><option value="all">{t("All records")}</option></select></label>
    <button type="button" style={input} onClick={()=>void refresh()} disabled={loading}>{loading?"Loading...":"Refresh"}</button>
   </div>
   <p style={{fontSize:12,color:"#64748b"}}>{alerts} geo-security alerts in latest 300 records. All times displayed Asia/Dhaka. GPS coordinates are device-reported and may be inaccurate.</p>
   <div style={{overflowX:"auto"}}>
    <StudioTable tableId="t1" style={{width:"100%",borderCollapse:"collapse",fontSize:12,minWidth:800}}>
     <thead><tr style={{background:"#12344a",color:"white"}}>{["Time","Employee","Decision","GPS result","Nearest site","IP","Location"].map(s=><th key={s} style={{textAlign:"left",padding:10}}>{s}</th>)}</tr></thead>
     <tbody>{events.map(e=><tr key={e.id} style={{borderBottom:"1px solid #e4e8ed"}}>
      <td style={{padding:9,whiteSpace:"nowrap"}}>{localDate(e.created_at)}</td><td style={{padding:9}}>{e.staff_name}</td>
      <td style={{padding:9,fontWeight:700,color:e.decision==="block"?"#b91c1c":e.decision==="alert"?"#a16207":"#166534"}}>{e.decision.toUpperCase()}</td>
      <td style={{padding:9}}>{e.verdict} ({Math.round(e.accuracy_m)}m)</td>
      <td style={{padding:9}}>{e.nearest_location||"—"} {e.nearest_distance_m==null?"":Math.round(e.nearest_distance_m)+"m"}</td>
      <td style={{padding:9}}>{e.ip_address}</td><td style={{padding:9}}><a target="_blank" rel="noopener noreferrer" href={"https://www.google.com/maps?q="+encodeURIComponent(e.latitude+","+e.longitude)}>{t("View map")}</a></td>
     </tr>)}{!loading&&!events.length&&<tr><td colSpan={7} style={{padding:16,textAlign:"center"}}>{t("No matching records")}</td></tr>}</tbody>
    </StudioTable>
   </div>
  </section>
  <section style={panel}>
   <h2 style={{fontSize:17,marginTop:0}}>{t("Employee login policies")}</h2>
   <p style={{fontSize:12,color:"#64748b"}}>Block login ends an employee session when a fresh location is definitely outside approved sites or location verification expires after 60 seconds. Admin accounts and Disabled policies are exempt. Policy changes apply to sessions already using location monitoring; sessions started without monitoring require a new login.</p>
   <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(250px,1fr))",gap:10}}>
    {staff.map(s=><div key={s.id} style={{border:"1px solid #e2e8f0",borderRadius:12,padding:12,display:"grid",gap:9}}>
     <div><strong>{s.name}</strong><div style={{fontSize:12,color:"#64748b"}}>{s.email} · {s.department||s.role}</div></div>
     <label style={{fontSize:12}}>{t("Outside-area login")}
      <select aria-label={"Location policy for "+s.name} value={s.mode} disabled={!payload?.canManage||busy===s.id} onChange={e=>void save(s,e.target.value as Staff["mode"])} style={{...input,width:"100%",display:"block",marginTop:6}}>
       <option value="disabled">{t("Disabled")}</option><option value="alert">{t("Alert only")}</option>{s.role!=="admin"&&s.role!=="super_admin"&&<option value="block">{t("Block login")}</option>}
      </select>
     </label>
    </div>)}
   </div>
  </section>
 </main>;
}
