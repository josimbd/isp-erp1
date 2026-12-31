import {useUiLanguage} from "../lib/use-ui-language";
import type { CollectorTelemetryEnv } from "../lib/collector-telemetry.server";
import "../components/network-management-nav.css";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import { UiText } from "../components/UiText";
import { Form, Link, redirect, useRouteLoaderData, useLoaderData, useRevalidator } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import {readHardwareHealth} from "../lib/olt-network-health.server";
import "./network-olt-switch.css";

type OltRow = {
  id:number; name:string; vendor:string|null; model:string|null;
  branch_name:string|null; pop_name:string|null; status:string|null;
  total:number; recorded_online:number; recorded_down:number; recorded_los:number; unknown:number;
  pon_count:number; monitoring_status:string; last_success_at:string|null;
  live_online:number|null; live_total:number|null;
};
type PonRow = {
  id:number; device_id:number; pon_number:number; pon_name:string|null;
  total:number; recorded_online:number; recorded_down:number; recorded_los:number;
};
type CustomerRow = {
  id:number; customer_id:number|null; customer_name:string|null; client_code:string|null;
  pppoe_username:string|null; olt_name:string; pon_number:number; pon_name:string|null;
  ont_name:string|null; ont_serial:string|null; ont_status:string|null;
  ont_rx_power_dbm:number|null; ont_tx_power_dbm:number|null; ont_distance_m:number|null;
  client_live_status:string; last_checked_at:string|null; offline_since:string|null;
};
type ConnectorRow={device_id:number;connection_status:string;last_success_at:string|null;last_attempt_at:string|null};
type LiveRow={device_id:number;item_key:string;status:string|null;source_timestamp:string};

const isDown=(s:string|null|undefined)=>["offline","los","down","disconnected"].includes(String(s||"").toLowerCase());
const asNumber=(v:unknown)=>Number(v||0);
const ageMinutes=(v:string|null|undefined)=>{
  if(!v)return Infinity;
  const normalized=String(v).trim().replace(" ","T");
  const ms=Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/.test(normalized)?normalized:normalized+"Z");
  const elapsed=Date.now()-ms;
  return Number.isFinite(ms)&&elapsed>=0?elapsed/60000:Infinity;
};

export async function loader({context,request}:LoaderFunctionArgs){
  const env=context.cloudflare.env as AuthEnv & CollectorTelemetryEnv;
  // A transient session-store failure must not redirect an otherwise valid user.
  const session=await getStaffSession(env,request,false,{throwOnError:true})
    .catch(()=>{throw new Response("Session verification temporarily unavailable; retry shortly",{status:503,headers:{"Cache-Control":"private, no-store"}});});
  if(!session)throw redirect("/login");
  const isAdmin=session.role==="admin"||session.role==="super_admin";
  if(!isAdmin&&!hasPermission(session,"network.olt.view"))throw new Response("OLT view permission required",{status:403});
  const canManage=isAdmin||hasPermission(session,"network.olt.manage");
  const canCustomerDetails=hasPermission(session,"customers.view")||hasPermission(session,"customers.list");
  const url=new URL(request.url);
  const q=String(url.searchParams.get("q")||"").trim().slice(0,80);
  const ponParam=url.searchParams.get("pon_id")||"";
  const requestedPonId=ponParam&&/^[1-9]\d*$/.test(ponParam)?Number(ponParam):null;
  if(ponParam&&(!Number.isSafeInteger(requestedPonId)||Number(requestedPonId)<=0))throw new Response("PON port not found",{status:404});

  const requestedFilter=url.searchParams.get("filter");
  const filter=requestedFilter==="all"||requestedFilter==="online"?"all"===requestedFilter?"all":"online":"down";
  const db=env.DB,health=await readHardwareHealth(env,session,key=>hasPermission(session,key));
  if(!health.view.olt)throw new Response("OLT view permission required",{status:403});
  const healthDevices=health.devices.filter(d=>d.kind==="olt");
  const allowedIds=healthDevices.flatMap(d=>d.legacyId===null?[]:[d.legacyId]);
  const deviceResult=await db.prepare(
    "SELECT d.id,d.name,COALESCE(d.vendor,d.brand) AS vendor,d.model,d.status,b.name AS branch_name,p.name AS pop_name "+
    "FROM network_devices d LEFT JOIN branches b ON b.id=d.branch_id LEFT JOIN pops p ON p.id=d.pop_id "+
    "WHERE (d.device_type='olt' OR (d.device_type IS NULL AND lower(d.type)='olt')) "+
    "AND d.id IN (SELECT value FROM json_each(?)) ORDER BY d.name LIMIT 500"
  ).bind(JSON.stringify(allowedIds)).all<Pick<OltRow,"id"|"name"|"vendor"|"model"|"status"|"branch_name"|"pop_name">>();
  const registered=deviceResult.results||[];
  if(!registered.length){
    if(requestedPonId)throw new Response("PON port not found",{status:404});
    return {selectedPonId:null,healthDevices,olts:[] as OltRow[],pons:[] as PonRow[],customers:[] as CustomerRow[],
      totals:{total:0,online:0,down:0,los:0,unknown:0,liveOnline:null as number|null,liveTotal:null as number|null,pppoeOnline:null as number|null,pppoeChecked:0},
      q,filter,canManage,canCustomerDetails,incidentPons:[] as PonRow[],incidentCount:0,hasMore:false,connectionNote:"No OLT registered in your permitted Branch / POP."};
  }
  const ids=registered.map(d=>Number(d.id));
  const placeholders="SELECT value FROM json_each(?)",idJson=JSON.stringify(ids);
  const [summaryResult,ponResult,connectorResult,liveResult,hasConnectionState]=await Promise.all([
    db.prepare(
      "SELECT p.device_id,COUNT(pc.id) AS total,"+
      "SUM(CASE WHEN lower(trim(coalesce(pc.ont_status,'')))='online' THEN 1 ELSE 0 END) AS recorded_online,"+
      "SUM(CASE WHEN lower(trim(coalesce(pc.ont_status,''))) IN ('offline','los','down','disconnected') THEN 1 ELSE 0 END) AS recorded_down,"+
      "SUM(CASE WHEN lower(trim(coalesce(pc.ont_status,'')))='los' THEN 1 ELSE 0 END) AS recorded_los,"+
      "SUM(CASE WHEN pc.id IS NOT NULL AND lower(trim(coalesce(pc.ont_status,''))) NOT IN ('online','offline','los','down','disconnected') THEN 1 ELSE 0 END) AS unknown "+
      "FROM olt_pon_ports p LEFT JOIN pon_port_customers pc ON pc.pon_port_id=p.id WHERE p.device_id IN ("+placeholders+") GROUP BY p.device_id"
    ).bind(idJson).all<{device_id:number;total:number;recorded_online:number;recorded_down:number;recorded_los:number;unknown:number}>(),
    db.prepare(
      "SELECT p.id,p.device_id,p.pon_number,p.pon_name,COUNT(pc.id) AS total,"+
      "SUM(CASE WHEN lower(trim(coalesce(pc.ont_status,'')))='online' THEN 1 ELSE 0 END) AS recorded_online,"+
      "SUM(CASE WHEN lower(trim(coalesce(pc.ont_status,''))) IN ('offline','los','down','disconnected') THEN 1 ELSE 0 END) AS recorded_down,"+
      "SUM(CASE WHEN lower(trim(coalesce(pc.ont_status,'')))='los' THEN 1 ELSE 0 END) AS recorded_los "+
      "FROM olt_pon_ports p LEFT JOIN pon_port_customers pc ON pc.pon_port_id=p.id "+
      "WHERE p.device_id IN ("+placeholders+") GROUP BY p.id ORDER BY p.device_id,p.pon_number"
    ).bind(idJson).all<PonRow>(),
    db.prepare("SELECT device_id,connection_status,last_success_at,last_attempt_at FROM olt_connector_configs WHERE device_id IN ("+placeholders+")")
      .bind(idJson).all<ConnectorRow>().catch(()=>({results:[] as ConnectorRow[]})),
    env.COLLECTOR_TELEMETRY_MODE?import("../lib/collector-telemetry.server").then(async ({readDeviceSnapshots})=>({
      results:(await readDeviceSnapshots<LiveRow & {sample_type:string}>(env,"olt",ids.map(Number))).filter(row=>row.sample_type==="onu")
    })):
    db.prepare(
      "SELECT device_id,item_key,status,source_timestamp FROM ("+
      "SELECT s.device_id,s.item_key,s.status,s.source_timestamp,ROW_NUMBER() OVER(PARTITION BY s.device_id,s.item_key ORDER BY julianday(s.source_timestamp) DESC,s.id DESC) AS position "+
      "FROM olt_connector_samples s WHERE s.sample_type='onu' AND s.device_id IN ("+placeholders+") "+
      "AND julianday(s.source_timestamp) BETWEEN julianday('now','-5 minutes') AND julianday('now')) WHERE position=1 LIMIT 20000"
    ).bind(idJson).all<LiveRow>().catch(()=>({results:[] as LiveRow[]})),
    db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='customer_connection_state'").first<{ok:number}>().then(v=>!!v).catch(()=>false)
  ]);
  const connectors=new Map((connectorResult.results||[]).map(d=>[Number(d.device_id),d]));
  const latest=new Map<string,LiveRow>();
  for(const sample of liveResult.results||[]){
    const cfg=connectors.get(Number(sample.device_id));
    if(!cfg||cfg.connection_status!=="online"||ageMinutes(cfg.last_success_at)>5)continue;
    if(ageMinutes(sample.source_timestamp)>5)continue;
    const key=JSON.stringify([Number(sample.device_id),sample.item_key]),previous=latest.get(key);
    if(!previous||ageMinutes(sample.source_timestamp)<ageMinutes(previous.source_timestamp))latest.set(key,sample);
  }
  const freshByDevice=new Map<number,{online:number;total:number}>();
  for(const sample of latest.values()){
    const entry=freshByDevice.get(Number(sample.device_id))||{online:0,total:0};
    entry.total++;
    if(String(sample.status||"").toLowerCase()==="online")entry.online++;
    freshByDevice.set(Number(sample.device_id),entry);
  }
  const summaries=new Map((summaryResult.results||[]).map(s=>[Number(s.device_id),s]));
  const pons=ponResult.results||[];
  const selectedPonId=requestedPonId&&pons.some(p=>Number(p.id)===requestedPonId)?requestedPonId:null;
  if(requestedPonId&&!selectedPonId)throw new Response("PON port not found",{status:404});
  const olts:OltRow[]=registered.map(d=>{
    const s=summaries.get(Number(d.id));
    const cfg=connectors.get(Number(d.id));
    const healthState=healthDevices.find(h=>h.legacyId===d.id);
    const live=healthState?.polling?freshByDevice.get(Number(d.id)):undefined;
    const monitoring_status= healthState?.polling===false?"Inactive":!cfg||!cfg.last_attempt_at?"Not configured":
      ageMinutes(cfg.last_attempt_at)>5?"Stale":
      cfg.connection_status==="online"&&ageMinutes(cfg.last_success_at)<=5?"Online":
      cfg.connection_status==="offline"?"Offline":"Pending / unavailable";
    return {...d,total:asNumber(s?.total),recorded_online:asNumber(s?.recorded_online),
      recorded_down:asNumber(s?.recorded_down),recorded_los:asNumber(s?.recorded_los),
      unknown:asNumber(s?.unknown),pon_count:pons.filter(p=>p.device_id===d.id).length,
      monitoring_status,last_success_at:cfg?.last_success_at||null,
      live_online:live?live.online:null,live_total:live?live.total:null};
  });
  const liveDevices=olts.filter(d=>d.live_total!==null);
  const totals={
    total:olts.reduce((n,d)=>n+d.total,0),
    online:olts.reduce((n,d)=>n+d.recorded_online,0),
    down:olts.reduce((n,d)=>n+d.recorded_down,0),
    los:olts.reduce((n,d)=>n+d.recorded_los,0),
    unknown:olts.reduce((n,d)=>n+d.unknown,0),
    liveOnline:liveDevices.length?liveDevices.reduce((n,d)=>n+asNumber(d.live_online),0):null as number|null,
    liveTotal:liveDevices.length?liveDevices.reduce((n,d)=>n+asNumber(d.live_total),0):null as number|null,
    pppoeOnline:null as number|null,pppoeChecked:0
  };
  if(hasConnectionState){
    const onlineRow=await db.prepare(
      "SELECT COUNT(*) AS checked,SUM(CASE WHEN ccs.connection_status='online' THEN 1 ELSE 0 END) AS online "+
      "FROM pon_port_customers pc JOIN olt_pon_ports p ON p.id=pc.pon_port_id "+
      "JOIN customer_connection_state ccs ON ccs.customer_id=pc.customer_id "+
      "WHERE p.device_id IN ("+placeholders+") AND julianday(ccs.last_checked_at) BETWEEN julianday('now','-5 minutes') AND julianday('now')"
    ).bind(idJson).first<{checked:number;online:number}>().catch(()=>null);
    if(onlineRow){totals.pppoeOnline=asNumber(onlineRow.online);totals.pppoeChecked=asNumber(onlineRow.checked);}
  }
  const conditions=["p.device_id IN ("+placeholders+")"];
  const bindings:(number|string)[]=[idJson];
  if(selectedPonId){conditions.push("p.id=?");bindings.push(selectedPonId);}
  if(filter==="down")conditions.push("lower(trim(coalesce(pc.ont_status,''))) IN ('offline','los','down','disconnected')");
  if(filter==="online")conditions.push("lower(trim(coalesce(pc.ont_status,'')))='online'");
  if(q){
    const search="%"+q+"%";
    conditions.push(canCustomerDetails?
      "(pc.ont_serial LIKE ? OR pc.ont_name LIKE ? OR c.name LIKE ? OR c.client_code LIKE ? OR c.username LIKE ?)":
      "(pc.ont_serial LIKE ? OR pc.ont_name LIKE ?)");
    for(let i=0;i<(canCustomerDetails?5:2);i++)bindings.push(search);
  }
  const stateSelect=hasConnectionState?
    "CASE WHEN julianday(ccs.last_checked_at) BETWEEN julianday('now','-5 minutes') AND julianday('now') THEN coalesce(ccs.connection_status,'unknown') ELSE 'unknown' END AS client_live_status,ccs.last_checked_at,ccs.offline_since":
    "'unknown' AS client_live_status,NULL AS last_checked_at,NULL AS offline_since";
  const query=
    "SELECT pc.id,"+(canCustomerDetails?"c.id":"NULL")+" AS customer_id,pc.ont_name,pc.ont_serial,pc.ont_status,pc.ont_rx_power_dbm,pc.ont_tx_power_dbm,pc.ont_distance_m,"+
    "p.pon_number,p.pon_name,d.name AS olt_name,"+
    (canCustomerDetails?"c.name AS customer_name,c.client_code,c.username AS pppoe_username,":"NULL AS customer_name,NULL AS client_code,NULL AS pppoe_username,")+
    stateSelect+" FROM pon_port_customers pc "+
    "JOIN olt_pon_ports p ON p.id=pc.pon_port_id JOIN network_devices d ON d.id=p.device_id "+
    "LEFT JOIN customers c ON c.id=pc.customer_id AND c.archived_at IS NULL AND c.branch_id IS d.branch_id AND (d.pop_id IS NULL OR c.pop_id IS d.pop_id) "+
    (hasConnectionState?"LEFT JOIN customer_connection_state ccs ON ccs.customer_id=pc.customer_id ":"")+
    "WHERE "+conditions.join(" AND ")+" ORDER BY CASE WHEN lower(trim(coalesce(pc.ont_status,''))) IN ('offline','los','down','disconnected') THEN 0 ELSE 1 END,p.device_id,p.pon_number,pc.id LIMIT 101";
  const rows=(await db.prepare(query).bind(...bindings).all<CustomerRow>()).results||[];
  const incidentAll=pons.filter(p=>healthDevices.some(d=>d.legacyId===p.device_id&&d.polling)&&asNumber(p.recorded_down)>=3).sort((a,b)=>asNumber(b.recorded_down)-asNumber(a.recorded_down));
  const incidentPons=incidentAll.slice(0,5);
  return {selectedPonId,healthDevices,olts,pons,customers:rows.slice(0,100),totals,q,filter,canManage,canCustomerDetails,incidentPons,incidentCount:incidentAll.length,
    hasMore:rows.length>100,
    connectionNote:liveDevices.length?
      "Verified recent ONU connector samples are available for some OLTs. Other values are saved inventory / ONU records.":
      "No verified fresh ONU polling. Recorded ONU states and recent MikroTik PPPoE customer status are shown separately; they are not proof of live optical connectivity."};
}

function bdTime(value:string|null|undefined){
  if(!value)return "—";
  const normalized=String(value).replace(" ","T");
  const d=new Date(/(?:Z|[+-]\d{2}:\d{2})$/.test(normalized)?normalized:normalized+"Z");
  return Number.isNaN(d.getTime())?"—":d.toLocaleString("en-GB",{timeZone:"Asia/Dhaka",day:"2-digit",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit",hour12:false});
}
const number=(v:number|null|undefined)=>v==null?"—":Number(v).toLocaleString("en-BD");
const card:React.CSSProperties={border:"1px solid #dbe5ee",background:"#fff",borderRadius:13,padding:17,minWidth:0,boxShadow:"0 2px 10px #0b34540a"};
const pill=(kind:"green"|"red"|"gray"):React.CSSProperties=>({
  display:"inline-block",padding:"3px 8px",fontSize:11,borderRadius:20,fontWeight:700,
  background:kind==="green"?"#dff8ed":kind==="red"?"#ffe7e9":"#e9eff6",
  color:kind==="green"?"#08734c":kind==="red"?"#9b2134":"#526378"
});
const miniButton:React.CSSProperties={display:"inline-flex",alignItems:"center",padding:"9px 14px",border:"1px solid #d7e1eb",borderRadius:9,fontWeight:700,fontSize:13,background:"#fff",color:"#17344f",cursor:"pointer"};
const heading:React.CSSProperties={color:"#142e45",margin:"0 0 6px",fontSize:21};
const subText:React.CSSProperties={color:"#66798a",fontSize:12,margin:0};
export default function OltDashboard(){
 const opticalMonitorVisible=!(useRouteLoaderData<{hiddenMenuPaths?:string[]}>("root")?.hiddenMenuPaths??["/network/olt-snmp-monitoring"]).includes("/network/olt-snmp-monitoring");
  const {t}=useUiLanguage();
  const {selectedPonId,healthDevices,olts,pons,customers,totals,q,filter,canManage,canCustomerDetails,incidentPons,incidentCount,hasMore,connectionNote}=useLoaderData<typeof loader>();
  const revalidator=useRevalidator();
  const totalPons=pons.length;
  const connectorMissing=olts.filter(o=>o.monitoring_status==="Not configured").length;
  const filters=["down","all","online"] as const;
  const labels={down:"Down lines",all:"All ONU records",online:"Recorded online"};
  const firstIncident=incidentPons[0];
  const firstOlt=olts.find(o=>o.id===firstIncident?.device_id);
  return <div className="os-page" style={{maxWidth:1350,margin:"0 auto",display:"grid",gap:15,color:"#20354a"}}>
    <header style={{display:"flex",alignItems:"flex-start",justifyContent:"space-between",flexWrap:"wrap",gap:14}}>
      <div><div style={{fontSize:11,fontWeight:800,letterSpacing:2,color:"#087f71"}}><UiText value={"NETWORK WORKSPACE / OLT MANAGER"} /></div>
        <h1 style={{fontSize:27,margin:"7px 0 3px",color:"#12344a"}}><UiText value={"OLT Network Overview"} /></h1>
        <p style={{margin:0,color:"#697b8f",fontSize:13}}><UiText value={"All OLT and connected ONU information in one dashboard · according to Branch/POP permissions"} /></p>
      </div>
      <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
        <button type="button" style={miniButton} onClick={()=>revalidator.revalidate()} disabled={revalidator.state!=="idle"}>{revalidator.state==="idle"?t("↻ Refresh"):t("Refreshing…")}</button>
        <Link style={{...miniButton,background:"#e8f7f2",color:"#0c6e60"}} to="/network/olt-router-discovery"><UiText value={"Router-wise Auto Discovery"} /></Link>
        {opticalMonitorVisible&&<Link style={{...miniButton,background:"#f2f7ff",color:"#184b78"}} to="/network/olt-snmp-monitoring"><UiText value={"SNMP Optical Monitoring"} /></Link>}
        <Link style={{...miniButton,background:"#0d3150",color:"#fff"}} to="/modules/olts">{canManage?t("+ Add OLT / Settings"):t("OLT Devices")}</Link>
      </div>
    </header>
    <section className="os-box os-scroll">
      <h2>{t("Registered OLT")} · {healthDevices.filter(d=>d.state==="online").length} / {healthDevices.length}</h2>
      <table className="os-table"><thead><tr>{["OLT","Status","Connection source","Last collected","Actions"].map(label=><th key={label}>{t(label)}</th>)}</tr></thead>
      <tbody>{healthDevices.map(d=><tr key={d.id}><td>{d.name}</td><td><span className={"os-pill "+(d.state==="online"?"good":d.state==="offline"?"bad":"")}>{t(d.state)}</span></td><td>{d.source??"—"}</td><td>{bdTime(d.seen)}</td><td><Link to={"/network/olt-switch?device="+encodeURIComponent(d.id)}>{t("View")}</Link></td></tr>)}</tbody></table>
      {!healthDevices.length&&<p>{t("No matching records")}</p>}
    </section>
    <section role="note" style={{background:"#e8f5fd",border:"1px solid #b8dfed",padding:"11px 14px",borderRadius:10,color:"#23566f",fontSize:12}}>
      {t(connectionNote)}
    </section>
    {olts.length>0&&totalPons===0&&<section role="status" style={{background:"#fff8ea",border:"1px solid #e8cd98",borderRadius:10,padding:"12px 14px",fontSize:13,color:"#7a541f"}}>
      <strong><UiText value={"OLT inventory registered — ONU monitoring not connected"} /></strong>
      <div style={{marginTop:5}}><UiText value={"There are"} trailingSpace />{olts.length} <UiText value={"OLT records, but no PON or ONU inventory records."} leadingSpace trailingSpace />{connectorMissing} <UiText value={"OLT connector(s) are not configured. Router Agent 1.19 verifies MikroTik polling only; it cannot read vendor optical data until a verified OLT collector sends it. OLTs sharing a management IP but using different ports cannot be assigned to a Router by IP alone."} leadingSpace /></div>
      <div style={{marginTop:8,display:"flex",gap:12,flexWrap:"wrap"}}>
        <Link to="/modules/olts" style={{color:"#285f87",fontWeight:700}}><UiText value={"Review OLT Settings"} /></Link>
        <Link to="/network/olt-router-discovery" style={{color:"#285f87",fontWeight:700}}><UiText value={"Review Router discovery evidence"} /></Link>
      </div>
    </section>}
    <div className="nm-olt-summary" data-erp-style="network.olt.summary" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:12}}>
      {[
        {label:"TOTAL ONU",value:number(totals.total),foot:olts.length+" OLT · "+totalPons+" PON",bg:"#edf6ff",accent:"#2572ac"},
        {label:"ONLINE NOW (verified)",value:number(totals.liveOnline),foot:totals.liveTotal===null?t("Live ONU connector unavailable"):number(totals.liveTotal)+" "+t("ONU recently reported"),bg:"#e8fbf3",accent:"#04845b"},
        {label:"OFFLINE / LOS (saved)",value:number(totals.down),foot:"LOS "+number(totals.los)+ " · "+t("Other down")+" "+number(totals.down-totals.los),bg:"#fff0f2",accent:"#bb3346"},
        {label:"PON NEEDING ATTENTION",value:number(incidentCount),foot:t("3+ recorded down ONU per PON"),bg:"#fff9e8",accent:"#aa7b10"}
      ].map(item=><div key={item.label} style={{...card,background:item.bg,borderTop:"3px solid "+item.accent}}>
        <div style={{fontSize:12,fontWeight:800,color:"#253b4f"}}>{t(item.label)}</div>
        <div style={{fontSize:32,fontWeight:800,color:item.accent,lineHeight:1.45}}>{item.value}</div>
        <div style={{fontSize:12,color:"#566b7c"}}>{item.foot}</div>
      </div>)}
    </div>
    <section style={{display:"flex",gap:15,alignItems:"center",flexWrap:"wrap",fontSize:12,color:"#526878"}}>
      <strong><UiText value={"From Online Client Monitoring:"} /></strong>
      {totals.pppoeOnline!==null?<span><strong style={{color:"#08764f"}}>{number(totals.pppoeOnline)} <UiText value={"PPPoE online"} leadingSpace /></strong> <UiText value={"/"} leadingSpace trailingSpace />{number(totals.pppoeChecked)} <UiText value={"recently checked mapped ONU customers"} leadingSpace /></span>:<span><UiText value={"PPPoE customer status not available"} /></span>}
      <span><UiText value={"Saved ONU online:"} trailingSpace />{number(totals.online)} <UiText value={"· Unclassified:"} leadingSpace trailingSpace />{number(totals.unknown)}</span>
    </section>
    {firstIncident&&<section role="alert" style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:14,flexWrap:"wrap",background:"#fff2f1",border:"1px solid #efc7ca",borderLeft:"6px solid #bd3447",borderRadius:10,padding:"13px 16px"}}>
      <div><strong style={{color:"#98283b"}}><UiText value={"Multiple ONU Down on one PON (recorded)"} /></strong>
        <div style={{fontSize:13,marginTop:4}}>{firstOlt?.name||"OLT"} <UiText value={"/"} leadingSpace trailingSpace />{firstIncident.pon_name||"PON "+firstIncident.pon_number} <UiText value={"—"} leadingSpace trailingSpace />{number(firstIncident.recorded_down)} <UiText value={"saved down statuses"} leadingSpace /></div>
        <small style={{color:"#7c5260"}}><UiText value={"This is a record-based alert; it does not confirm that multiple lines went down at once or that the feeder is faulty."} /></small>
      </div>
      <Link style={{...miniButton,background:"#ac1d36",border:0,color:"#fff"}} to={"?filter=down&pon_id="+firstIncident.id}><UiText value={"View down lines →"} /></Link>
    </section>}
    <section>
      <div style={{display:"flex",alignItems:"baseline",justifyContent:"space-between",gap:8,flexWrap:"wrap",marginBottom:10}}>
        <h2 style={heading}><UiText value={"Registered OLTs"} /></h2><span style={subText}>{olts.length} <UiText value={"devices in your permitted scope"} leadingSpace /></span>
      </div>
      <div className="nm-olt-cards" data-erp-style="network.olt.cards" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(230px,1fr))",gap:12}}>
        {olts.map(olt=>{
          const percentage=olt.total?Math.round(1000*olt.recorded_online/olt.total)/10:0;
          return <article id={"olt-"+olt.id} key={olt.id} style={card}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap"}}>
              <strong style={{fontSize:16}}>{olt.name}</strong>
              <span style={pill(olt.monitoring_status==="Online"?"green":olt.monitoring_status==="Offline"?"red":"gray")}>{t(olt.monitoring_status)}</span>
            </div>
            <p style={{...subText,marginTop:5}}>{[olt.vendor,olt.model,olt.branch_name,olt.pop_name].filter(Boolean).join(" · ")||t("Device inventory")}</p>
            <div style={{width:132,height:132,borderRadius:"50%",margin:"15px auto 7px",background:"conic-gradient(#069968 "+percentage+"%, #dce6ee 0)",display:"grid",placeItems:"center"}}>
              <div style={{background:"white",width:102,height:102,borderRadius:"50%",display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center"}}>
                <strong style={{fontSize:23}}>{olt.total?percentage+"%":"—"}</strong><small style={{fontSize:10,color:"#678"}}>{olt.total?t("Recorded online"):t("No ONU records")}</small>
              </div>
            </div>
            <div style={{fontSize:12,display:"grid",gap:7}}>
              <div style={{display:"flex",justifyContent:"space-between"}}><span><UiText value={"Online (saved)"} /></span><strong style={{color:"#00835b"}}>{number(olt.recorded_online)}</strong></div>
              <div style={{display:"flex",justifyContent:"space-between"}}><span><UiText value={"Offline / LOS (saved)"} /></span><strong style={{color:"#b42337"}}>{number(olt.recorded_down)}</strong></div>
              <div style={{display:"flex",justifyContent:"space-between"}}><span><UiText value={"Unknown / other"} /></span><strong>{number(olt.unknown)}</strong></div>
              <div style={{display:"flex",justifyContent:"space-between"}}><span><UiText value={"Total / PON"} /></span><strong>{number(olt.total)} <UiText value={"/"} leadingSpace trailingSpace />{number(olt.pon_count)}</strong></div>
              <div style={{color:"#687b8f",fontSize:11}}><UiText value={"Last verified ONU feed:"} trailingSpace />{bdTime(olt.last_success_at)}</div>
              {olt.total===0&&<div style={{color:"#9a6017",fontSize:11}}><UiText value={"No PON/ONU data recorded; 0% would not be a verified outage rate."} /></div>}
            </div>
          </article>;
        })}
        {!olts.length&&<div style={card}><UiText value={"No registered OLTs."} trailingSpace />{canManage?t("Use OLT Settings to add a device."):t("Ask an administrator to assign the relevant Branch / POP scope.")}</div>}
      </div>
    </section>
    <section style={card}>
      <div style={{display:"flex",justifyContent:"space-between",gap:10,alignItems:"center",flexWrap:"wrap"}}>
        <div><h2 style={heading}><UiText value={"Connections needing attention"} /></h2><p style={subText}><UiText value={"Recorded ONU status, optical power and fresh customer PPPoE monitoring"} /></p></div>
        <Link to={canCustomerDetails?"/network/online-clients":"/network"} style={{color:"#0a7767",fontSize:13,fontWeight:700}}><UiText value={"Online Client Monitoring →"} /></Link>
      </div>
      <Form method="get" style={{display:"flex",gap:8,margin:"15px 0 10px",flexWrap:"wrap"}}>
        <input type="hidden" name="filter" value={filter}/>
        <UnifiedSearchBar name="q" aria-label={t("Search ONU, customer code or PPPoE username")} defaultValue={q} placeholder={canCustomerDetails?t("Customer ID / PPPoE username / ONU serial or name"):t("ONU serial or name")} maxLength={80} />
        <select key={selectedPonId??"all"} name="pon_id" aria-label={t("PON port")} defaultValue={selectedPonId??""} style={{minWidth:0,maxWidth:"100%"}}>
          <option value="">{t("All PON ports")}</option>
          {pons.map(p=><option key={p.id} value={p.id}>{olts.find(o=>o.id===p.device_id)?.name||"OLT"} · {p.pon_name||"PON "+p.pon_number}</option>)}
        </select>
      </Form>
      <div style={{display:"flex",gap:7,flexWrap:"wrap",marginBottom:12}}>
        {filters.map(value=><Link key={value} to={"?filter="+value+(q?"&q="+encodeURIComponent(q):"")+(selectedPonId?"&pon_id="+selectedPonId:"")} style={{...miniButton,padding:"7px 11px",background:filter===value?"#174866":"#f5f8fb",color:filter===value?"#fff":"#344961"}}>{t(labels[value])}</Link>)}
      </div>
      <div style={{overflowX:"auto",border:"1px solid #e3eaf1",borderRadius:9}}>
        <table style={{width:"100%",borderCollapse:"collapse",fontSize:12,minWidth:850}}>
          <thead><tr style={{textAlign:"left",background:"#eef4f8",color:"#36495d"}}>
            {["Customer / ONU","Saved ONU status","PPPoE (recent)","OLT / PON","RX / TX dBm","Distance","Last checked"].map(h=><th key={h} style={{padding:"10px 9px",fontWeight:800}}>{t(h)}</th>)}
          </tr></thead>
          <tbody>{customers.map(c=><tr key={c.id} style={{borderTop:"1px solid #e5ebf1"}}>
            <td style={{padding:9}}><strong>{canCustomerDetails&&c.customer_name&&c.customer_id?<Link to={"/customers/"+c.customer_id} style={{color:"#134e75"}}>{c.customer_name}</Link>:(c.ont_name||"ONU "+c.id)}</strong>
              {canCustomerDetails&&<div style={subText}>{[c.client_code,c.pppoe_username].filter(Boolean).join(" · ")}</div>}
              <div style={subText}><UiText value={"Serial:"} trailingSpace />{c.ont_serial||"—"}</div>
            </td>
            <td style={{padding:9}}><span style={pill(isDown(c.ont_status)?"red":c.ont_status?.toLowerCase()==="online"?"green":"gray")}>{t(c.ont_status||"Unknown")}</span></td>
            <td style={{padding:9}}><span style={pill(c.client_live_status==="online"?"green":c.client_live_status==="offline"?"red":"gray")}>{t(c.client_live_status==="unknown"?"Not recently checked":c.client_live_status)}</span></td>
            <td style={{padding:9}}>{c.olt_name}<div style={subText}>{c.pon_name||"PON "+c.pon_number}</div></td>
            <td style={{padding:9}}>{c.ont_rx_power_dbm??"—"} <UiText value={"/"} leadingSpace trailingSpace />{c.ont_tx_power_dbm??"—"}</td>
            <td style={{padding:9}}>{c.ont_distance_m==null?"—":number(c.ont_distance_m)+" m"}</td>
            <td style={{padding:9}}>{bdTime(c.last_checked_at)}</td>
          </tr>)}
          {!customers.length&&<tr><td colSpan={7} style={{padding:20,color:"#6e7d8d",textAlign:"center"}}>{q?t("No matching ONU / customer records."):filter==="down"?t("No saved offline/LOS ONU records in your accessible OLTs."):t("No ONU records available in this view.")}</td></tr>}
          </tbody>
        </table>
      </div>
      {hasMore&&<p style={{...subText,marginTop:9}}><UiText value={"Showing the first 100 matching records. Use search to narrow the results."} /></p>}
      <p style={{...subText,marginTop:10}}><UiText value={"ONU status / RX / TX / distance are last saved values. PPPoE status is separately shown only when its MikroTik check was received within 5 minutes. Unchecked is not treated as online or offline."} /></p>
    </section>
  </div>;
}


export { OptionalModuleBoundary as ErrorBoundary } from "../components/OptionalModuleBoundary";
