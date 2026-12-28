import { useNetworkLabel } from "../lib/use-network-label";
import {useUiLanguage} from "../lib/use-ui-language";
import type { CollectorTelemetryEnv } from "../lib/collector-telemetry.server";
import { UiText } from "../components/UiText";
import type {LoaderFunctionArgs} from "react-router";
import {Link,useLoaderData,useRevalidator} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";
import {readHardwareHealth} from "../lib/olt-network-health.server";
type Port={
 if_index:number;if_name:string;if_alias:string|null;port_type:string;status:"up"|"down"|"unknown";
 speed_bps:number|null;rx_bytes:number|null;tx_bytes:number|null;rx_bps:number|null;tx_bps:number|null;
 source_timestamp:string
};
type Switch={id:number;name:string;vendor:string|null;model:string|null;management_host:string|null;branch_name:string|null;pop_name:string|null};
const bps=(value:number|null)=>value==null?"No data":value>=1e9?(value/1e9).toFixed(2)+" Gbps":value>=1e6?(value/1e6).toFixed(2)+" Mbps":value>=1e3?(value/1e3).toFixed(1)+" Kbps":value+" bps";
const speed=(n:number|null)=>n==null?"—":n>=10e9?(n/1e9).toFixed(0)+"G":n>=1e9?(n/1e9).toFixed(0)+"G":n>=1e6?(n/1e6).toFixed(0)+"M":bps(n);
const fresh=(t:string)=>{const age=Date.now()-Date.parse(t);return Number.isFinite(age)&&age>=0&&age<5*60*1000;};
const moment=(t:string)=>new Date(t).toLocaleString("en-GB",{timeZone:"Asia/Dhaka",hour12:false});
export async function loader({context,params,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv & CollectorTelemetryEnv & {SWITCH_COLLECTOR_TOKEN?:string};
 const session=await getStaffSession(env,request,false,{throwOnError:true})
  .catch(()=>{throw new Response("Session verification temporarily unavailable; retry shortly",{status:503,headers:{"Cache-Control":"private, no-store"}});});
 if(!session)throw new Response("Sign in required",{status:401});
 const admin=session.role==="admin"||session.role==="super_admin";
 if(!admin&&!hasPermission(session,"network.switch.view"))throw new Response("Switch view permission required",{status:403});
 const id=Number(params.switchId);
 if(!Number.isSafeInteger(id)||id<1)throw new Response("Invalid switch ID",{status:400});
 const health=await readHardwareHealth(env,session,key=>hasPermission(session,key));
 const observation=health.devices.find(d=>d.kind==="switch"&&d.legacyId===id);
 if(!observation)throw new Response("Switch not found or outside permitted scope",{status:404});
 const device=await env.DB.prepare(
  "SELECT d.id,d.name,coalesce(d.vendor,d.brand) AS vendor,d.model,coalesce(d.management_host,d.ip_address) AS management_host,b.name AS branch_name,p.name AS pop_name "+
  "FROM network_devices d LEFT JOIN branches b ON b.id=d.branch_id LEFT JOIN pops p ON p.id=d.pop_id "+
  "WHERE d.id=? AND lower(coalesce(d.device_type,d.type))='switch' AND lower(coalesce(d.status,''))!='archived' "+
  "AND d.id=?"
 ).bind(id,id).first<Switch>();
 if(!device)throw new Response("Switch not found or outside permitted scope",{status:404});
 const exportAllowed=admin||hasPermission(session,"network.graphs.export");
 const local=!!env.COLLECTOR_TELEMETRY_MODE;
 let list:Port[];
 if(local){
  const format=new URL(request.url).searchParams.get("format");
  const {readCollectorTelemetry}=await import("../lib/collector-telemetry.server");
  const query=new URLSearchParams({telemetry:"switch",limit:format?"100":"1"});
  if(format){
   if(!exportAllowed)throw new Response("Graph export permission required",{status:403});
   query.set("format",format);
   query.set("download","1");
   return readCollectorTelemetry(env,query,"device:"+id);
  }
  const result=await readCollectorTelemetry(env,query,"device:"+id);
  if(!result.ok)throw new Response("Collector switch samples unavailable",{status:503});
  const snapshot=await result.json<{rows:{payload:{source_timestamp:string;ports:Omit<Port,"source_timestamp">[]}}[]}>();
  const payload=snapshot.rows[0]?.payload;
  if(payload&&(!Array.isArray(payload.ports)||!Number.isFinite(Date.parse(payload.source_timestamp))))
    throw new Response("Collector switch sample invalid",{status:503});
  list=(payload?.ports??[]).map(port=>({...port,source_timestamp:payload!.source_timestamp})).sort((a,b)=>a.if_index-b.if_index);
 }else{
  const ports=await env.DB.prepare(
   "SELECT if_index,if_name,if_alias,port_type,status,speed_bps,rx_bytes,tx_bytes,rx_bps,tx_bps,source_timestamp FROM switch_snmp_ports_latest WHERE device_id=? ORDER BY if_index LIMIT 512"
  ).bind(id).all<Port>();
  list=ports.results||[];
 }
 return {device,observation,ports:list,up:list.filter(p=>observation.polling&&p.status==="up"&&fresh(p.source_timestamp)).length,down:list.filter(p=>observation.polling&&p.status==="down"&&fresh(p.source_timestamp)).length,collectorReady:Boolean(env.SWITCH_COLLECTOR_TOKEN&&env.SWITCH_COLLECTOR_TOKEN.length>=32),canExport:local&&exportAllowed};
}
export default function SwitchPortMatrix(){
  const networkLabel = useNetworkLabel();
  const {t}=useUiLanguage();
 const {device,observation,ports,up,down,collectorReady,canExport}=useLoaderData<typeof loader>();
 const rev=useRevalidator();
 const latest=ports.map(p=>p.source_timestamp).filter(t=>{const age=Date.now()-Date.parse(t);return Number.isFinite(age)&&age>=0;}).sort().at(-1);
 const rejectedFutureSamples=ports.filter(p=>Date.parse(p.source_timestamp)>Date.now()).length;
 const isFresh=!!observation.polling&&latest?fresh(latest):false;
 const tile:React.CSSProperties={border:"1px solid #dce5ec",borderRadius:10,background:"#fff",padding:14};
 return <main style={{maxWidth:1330,margin:"0 auto",display:"grid",gap:16,color:"#1c3c52"}}>
  <header style={{display:"flex",flexWrap:"wrap",justifyContent:"space-between",alignItems:"center",gap:12}}>
   <div><div style={{fontSize:12,color:"#087c74",fontWeight:800}}><UiText value={"NETWORK / SWITCH MANAGEMENT"} /></div>
    <h1 style={{fontSize:25,margin:"6px 0"}}>{device.name} <UiText value={"· Port Status Matrix"} leadingSpace /></h1>
    <p style={{fontSize:12,color:"#64748b"}}>{[device.vendor,device.model,device.branch_name,device.pop_name,device.management_host].filter(Boolean).join(" · ")}</p>
   </div>
   <div style={{display:"flex",gap:8}}>
    <button disabled={rev.state!=="idle"} onClick={()=>rev.revalidate()} style={{padding:"9px 13px",borderRadius:8,border:0,background:"#163b59",color:"white"}}><UiText value={"Refresh"} /></button>
    {canExport&&<><a href="?format=csv"><UiText value="Download CSV" /></a><a href="?format=json"><UiText value="Download JSON" /></a></>}
    <Link to="/modules/switches"><UiText value={"Switch Management"} /></Link><Link to={"/network/olt-switch?device="+encodeURIComponent(observation.id)}>{t("Ports & ONU inspector")}</Link>
   </div>
  </header>
  <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(150px,1fr))",gap:12}}>
   {([["Reported Ports",ports.length],["Online (Up)",up],["Offline (Down)",down],["Not Fresh",ports.filter(p=>!fresh(p.source_timestamp)).length]] as const).map(([name,n])=><div key={name} style={tile}><div style={{fontSize:12,color:"#627b90"}}>{t(name)}</div><strong style={{fontSize:26}}>{n}</strong></div>)}
  </div>
  <section style={{...tile,background:isFresh?"#f0fdf4":"#fff9e9"}}>
   <strong>{observation.polling?(isFresh?t("Collector snapshot is fresh"):t("SNMP data missing or stale")):t("Inactive")}</strong>{observation.source&&<span> · {observation.source}</span>}
   <div style={{fontSize:12,color:collectorReady?"#166534":"#ad5d13",marginTop:6}}>
    <UiText value={"HTTPS collector receiver:"} leadingSpace trailingSpace />{collectorReady?t("Token configured"):t("SWITCH_COLLECTOR_TOKEN is missing or too short")}
   </div>
   {rejectedFutureSamples>0&&<p role="status" style={{margin:"5px 0",fontSize:12,color:"#b45309"}}>{rejectedFutureSamples} {t("future-dated port sample(s) excluded from freshness and last-sample reporting.")}</p>}
   <p style={{margin:"5px 0 0",fontSize:12}}><UiText value={"Last sample:"} trailingSpace />{latest?moment(latest):t("No sample received")} <UiText value={"· Read-only SNMP v2c. A Down label is displayed only for a fresh measured port; stale data is never treated as confirmed offline."} leadingSpace /></p>
  </section>
  <section style={tile}>
   <h2 style={{fontSize:18,marginTop:0}}>{networkLabel("Physical Port Grid · 10GE / GE / SFP+")}</h2>
   <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(195px,1fr))",gap:10}}>
    {ports.map(p=>{
      const current=observation.polling&&fresh(p.source_timestamp);
      const background=!current?"#f1f5f9":p.status==="up"?"#e8f9ee":p.status==="down"?"#fee9e7":"#f1f5f9";
      const color=!current?"#64748b":p.status==="up"?"#126c3d":p.status==="down"?"#b42318":"#64748b";
      return <article key={p.if_index} style={{border:"1px solid #d7e4eb",background,borderRadius:10,padding:12,display:"grid",gap:7}}>
       <div style={{display:"flex",justifyContent:"space-between",gap:8}}>
        <strong>{p.if_name}</strong><span style={{fontSize:11,fontWeight:800,color}}>{t(current?p.status.toUpperCase():"STALE")}</span>
       </div>
       <div style={{fontSize:12}}><UiText value={"Type:"} trailingSpace />{p.port_type} <UiText value={"· Link:"} leadingSpace trailingSpace />{speed(p.speed_bps)}</div>
       <div style={{fontSize:11,color:"#475569",minHeight:29}}><UiText value={"ifAlias:"} trailingSpace />{p.if_alias||t("Not set")}</div>
       <div style={{fontSize:12}}><UiText value={"RX"} trailingSpace /><strong>{bps(p.rx_bps)}</strong></div>
       <div style={{fontSize:12}}><UiText value={"TX"} trailingSpace /><strong>{bps(p.tx_bps)}</strong></div>
       <small style={{color:"#64748b"}}><UiText value={"ifIndex"} trailingSpace />{p.if_index} <UiText value={"·"} leadingSpace trailingSpace />{moment(p.source_timestamp)}</small>
      </article>;
    })}
   </div>
   {!ports.length&&<p style={{color:"#64748b"}}><UiText value={"No SNMP port snapshot yet. Configure the separate LAN switch collector; the ERP does not open UDP/161 or modify the switch."} /></p>}
  </section>
 </main>;
}

