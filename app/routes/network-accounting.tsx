import { useNetworkLabel } from "../lib/use-network-label";
import { UiText } from "../components/UiText";
import {useUiLanguage} from "../lib/use-ui-language";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import type { LoaderFunctionArgs } from "react-router";
import { Link, useLoaderData } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

type View = "sessions" | "usage" | "flows" | "nat" | "dns";
type SourceFlag = "session_enabled" | "usage_enabled" | "flow_enabled" | "nat_enabled" | "dns_enabled";
type RouterOption = {id:number;name:string;accounting_enabled:number;session_enabled:number;usage_enabled:number;flow_enabled:number;nat_enabled:number;dns_enabled:number};
const sourceFlag:Record<View,SourceFlag> = {sessions:"session_enabled",usage:"usage_enabled",flows:"flow_enabled",nat:"nat_enabled",dns:"dns_enabled"};
const producerHint:Record<View,string> = {
 sessions:"PPPoE session HTTPS sender",
 usage:"PPPoE usage HTTPS sender",
 flows:"tested Traffic Flow/IPFIX or other compatible flow collector",
 nat:"validated CGNAT original/translated port mapping collector",
 dns:"approved DNS resolver query-metadata collector"
};
const titles: Record<View, string> = {
  sessions: "PPPoE Session History", usage: "Client Usage History", flows: "Destination IP / Port Flow Logs", nat: "Public IP / NAT Mapping Logs", dns: "DNS Domain Activity"
};
const th: CSSProperties = { padding: "10px 9px", textAlign: "left", background: "var(--workspace-soft-surface,color-mix(in srgb,var(--bg-surface,var(--jos-paper)) 94%,var(--color-text-main,var(--jos-ink))))", color: "var(--color-text-main,var(--jos-ink))", fontSize: 11, whiteSpace: "nowrap", borderBottom: "1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))" };
const td: CSSProperties = { padding: "9px", fontSize: 12, borderBottom: "1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))", whiteSpace: "nowrap", color: "var(--color-text-main,var(--jos-ink))" };
function bytes(v: unknown) { const n = Number(v || 0); if (!Number.isFinite(n)) return "—"; const units = ["B", "KB", "MB", "GB", "TB"]; let x = n, i = 0; while (x >= 1024 && i < units.length - 1) { x /= 1024; i++; } return x.toFixed(i ? 2 : 0) + " " + units[i]; }
function speed(v: unknown) { const n=Number(v||0); if(!Number.isFinite(n)) return "—"; if(n>=1_000_000) return (n/1_000_000).toFixed(2)+" Mbps"; if(n>=1_000) return (n/1_000).toFixed(2)+" Kbps"; return n.toFixed(0)+" bps"; }
function stamp(v: unknown) { if (!v) return "—"; const d = new Date(String(v)); return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleString("en-GB", { timeZone: "Asia/Dhaka" }); }
function cell(v: unknown) { return v == null || v === "" ? "—" : String(v); }
export async function loader({ context, request }: LoaderFunctionArgs) {
 const env = context.cloudflare.env as AuthEnv;
 const session = await getStaffSession(env, request, false, {throwOnError:true})
   .catch(()=>{throw new Response("Session verification temporarily unavailable; retry shortly",{status:503,headers:{"Cache-Control":"private, no-store"}});});
 if (!session) throw new Response("Unauthorized", { status: 401 });
 if (!(session.role === "admin" || session.role === "super_admin" || hasPermission(session, "btrc.accounting.view"))) throw new Response("Forbidden", { status: 403 });
 return {canManage:session.role==="admin"||session.role==="super_admin"||hasPermission(session,"btrc.accounting.manage")};
}

export default function NetworkAccountingPage() {
  const networkLabel = useNetworkLabel();
 const {t}=useUiLanguage();
 const {canManage}=useLoaderData<typeof loader>();
 const [view,setView]=useState<View>("sessions"),[q,setQ]=useState(""),[period,setPeriod]=useState("hour");
 const [from,setFrom]=useState(""),[to,setTo]=useState(""),[routerId,setRouterId]=useState("");
 const [routers,setRouters]=useState<RouterOption[]>([]),[rows,setRows]=useState<any[]>([]);
 const [page,setPage]=useState(1),[loading,setLoading]=useState(false),[error,setError]=useState("");
 const [updated,setUpdated]=useState(""),[refreshTick,setRefreshTick]=useState(0),[canExport,setCanExport]=useState(false);
 useEffect(()=>{let active=true;const controller=new AbortController();setLoading(true);setError("");
  const params=new URLSearchParams({view,page:String(page),limit:"50"});if(q.trim())params.set("q",q.trim());if(routerId)params.set("router_id",routerId);if(from)params.set("from",new Date(from+"T00:00:00+06:00").toISOString());if(to)params.set("to",new Date(to+"T23:59:59+06:00").toISOString());if(view==="usage")params.set("period",period);
  fetch("/api/network-accounting?"+params.toString(),{headers:{Accept:"application/json"},cache:"no-store",signal:controller.signal}).then(async r=>{const j=await r.json() as any;if(!r.ok||!j.success)throw new Error(j.error||"Accounting data could not be loaded");if(active){setRows(j.data||[]);setRouters(j.routers||[]);setCanExport(!!j.can_export);setUpdated(new Date().toISOString())}}).catch(e=>{if(active&&e.name!=="AbortError"){setError(e.message||"Accounting data unavailable");setRows([])}}).finally(()=>{if(active)setLoading(false)});
  return()=>{active=false;controller.abort()};
 },[view,q,page,period,from,to,routerId,refreshTick]);
 const visibleRouters=routerId?routers.filter(r=>String(r.id)===routerId):routers;
 const activeSources=visibleRouters.filter(r=>Number(r.accounting_enabled)===1 && Number(r[sourceFlag[view]])===1).length;
 const noSearchOrDateFilter=!q.trim()&&!from&&!to;
 // This uses only the newest event visible on this page; it does not verify router health or completeness.
 const newestDisplayedSessionUpdate=view==="sessions"&&page===1&&noSearchOrDateFilter
   ? rows.reduce((max:number,r:any)=>{
       const time=Date.parse(String(r.last_seen_at||r.updated_at||r.started_at||""));
       return Number.isFinite(time)?Math.max(max,time):max;
     },0):0;
 const shownSessionsStale=newestDisplayedSessionUpdate>0 && Date.now()-newestDisplayedSessionUpdate>60*60*1000;
 const emptyReason=visibleRouters.length===0
   ? "No routers in your scope are linked to an accounting source."
   : activeSources===0
     ? "Collection is disabled in ERP settings for the selected router(s). Historical logs remain visible; no new source data is being accepted for this type."
     : "No matching records were found. The ERP flag does not configure RouterOS; a separate, tested source is required.";
 const columns=useMemo(()=>view==="sessions"?[
  ["Customer Code","customer_code"],["PPPoE ID","pppoe_username"],["Client","customer_name"],["Router","router_name"],["Session ID","session_id"],["Remote IP","remote_ip"],["Start","started_at"],["End","ended_at"],["Duration (sec)","duration_seconds"],["Upload","upload_bytes"],["Download","download_bytes"],["Status","status"]
 ]:view==="usage"?[
  ["Customer Code","customer_code"],["PPPoE ID","pppoe_username"],["Client","customer_name"],["Router","router_name"],["Period","period"],["Upload","upload_bytes"],["Download","download_bytes"],["Avg Upload","average_upload_bps"],["Avg Download","average_download_bps"],["Peak Upload","peak_upload_bps"],["Peak Download","peak_download_bps"],["Samples","sample_count"],["First Sample","first_sample"],["Last Sample","last_sample"]
 ]:view==="flows"?[
  ["Customer Code","customer_code"],["PPPoE ID","pppoe_username"],["Router","router_name"],["Source IP","source_ip"],["Source Port","source_port"],["Destination IP","destination_ip"],["Destination Port","destination_port"],["Protocol","protocol"],["Bytes","bytes"],["Packets","packets"],["Translated Source","translated_source_ip"],["First Seen","first_seen_at"]
 ]:view==="dns"?[
  ["Customer Code","customer_code"],["PPPoE ID","pppoe_username"],["Client","customer_name"],["Router","router_name"],["Client IP","client_ip"],["Domain","queried_domain"],["Query Type","query_type"],["Response","response_code"],["Resolved IPs","response_ips"],["Transport","transport"],["Queried At","queried_at"]
 ]:[
  ["Customer Code","customer_code"],["PPPoE ID","pppoe_username"],["Router","router_name"],["Private IP","private_ip"],["Private Port","private_port"],["Public IP","public_ip"],["Public Port","public_port"],["Destination IP","destination_ip"],["Destination Port","destination_port"],["Protocol","protocol"],["Mapping Start","mapping_started_at"],["Mapping End","mapping_ended_at"]
 ],[view]);
 const display=(key:string,value:any)=>key.includes("_at")||key==="period"?stamp(value):key.endsWith("_bps")?speed(value):key.includes("bytes")||key==="bytes"?bytes(value):cell(value);
 const exportCsv=()=>{const csvCell=(value:unknown)=>{let s=String(value??"");if(/^[\\s]*[=+@-]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"'};const csv=[columns.map(x=>x[0]),...rows.map(row=>columns.map(([,key])=>row[key]??""))].map(line=>line.map(csvCell).join(",")).join("\\r\\n");const url=URL.createObjectURL(new Blob(["\\uFEFF"+csv],{type:"text/csv;charset=utf-8"}));const a=document.createElement("a");a.href=url;a.download="jupiterbd-"+view+"-accounting.csv";a.click();URL.revokeObjectURL(url)};
 return <main className="erp-fluid-workspace" style={{color:"var(--color-text-main,var(--jos-ink))"}}>
  <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap"}}>
   <div><h1 style={{fontSize:24,margin:"0 0 5px"}}><UiText value={"Client Usage & BTRC Network Logs"} /></h1><p style={{fontSize:12,color:"var(--jos-muted)",margin:0}}><UiText value={"PPPoE Session · Usage Accounting · Destination Flow · CGNAT NAT Mapping · DNS Domain Activity"} /></p></div>
   <button onClick={()=>{setPage(1);setRefreshTick(v=>v+1)}} style={{padding:"9px 13px",border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:8,background:"var(--bg-surface,var(--jos-paper))",fontWeight:650}}><UiText value={"↻ Refresh"} /></button>
  </div>
  <section style={{display:"flex",gap:7,flexWrap:"wrap",marginTop:16}}>
   {(["sessions","usage","flows","nat","dns"] as View[]).map(v=><button key={v} onClick={()=>{setView(v);setPage(1)}} style={{padding:"9px 12px",borderRadius:8,border:"1px solid "+(view===v?"var(--color-primary)":"var(--workspace-soft-border,var(--surface-border,var(--jos-line)))"),background:view===v?"var(--workspace-action-bg,var(--color-primary))":"var(--bg-surface,var(--jos-paper))",color:view===v?"var(--workspace-action-text,var(--color-on-primary,#fff))":"var(--color-text-main,var(--jos-ink))",fontWeight:700,fontSize:12}}><UiText value={titles[v]} /></button>)}
  </section>
  <section aria-label={t("BTRC log source status")} style={{marginTop:12,padding:"12px 14px",border:"1px solid "+(activeSources===0?"#fed7aa":"#dbe3ed"),borderRadius:10,background:activeSources===0?"var(--brand-warning-bg)":"var(--bg-surface,var(--jos-paper))",fontSize:12,color:activeSources===0?"var(--brand-warning-ink)":"var(--color-text-main,var(--jos-ink))",display:"grid",gap:6}}>
   <div style={{display:"flex",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}>
     <strong><UiText value={"Source configuration"} /> · <UiText value={titles[view]} /></strong>
     {canManage?<Link to="/btrc/settings" style={{color:activeSources===0?"var(--brand-warning-ink)":"var(--jos-action)"}}><UiText value={"Open BTRC Router Settings"} /></Link>:null}
   </div>
   <span>{visibleRouters.length===0
     ? <UiText value={"No routers available in your access scope"} />
     : activeSources===0
       ? <UiText value={"ERP collection is disabled for this source"} />
       : activeSources===visibleRouters.length
         ? <UiText value={"ERP collection flag enabled; router sender is not verified"} />
         : <><UiText value={"ERP collection flag enabled on"} /> {activeSources}/{visibleRouters.length} <UiText value={"routers"} /></>
   }</span>
   <span><UiText value={"Required producer:"} /> <UiText value={producerHint[view]} />. <UiText value={"Saving ERP settings alone does not generate network logs."} /></span>
   {shownSessionsStale?<strong style={{color:"#9a3412"}}><UiText value={"Possible stale PPPoE history: newest update shown on this page was"} /> {stamp(new Date(newestDisplayedSessionUpdate).toISOString())}. <UiText value={"Check the router sender/scheduler and network connectivity."} /></strong>:null}
  </section>
  <section style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:9,marginTop:12,padding:12,background:"var(--bg-surface,var(--jos-paper))",border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:12}}>
   <input value={q} onChange={e=>{setQ(e.target.value);setPage(1)}} placeholder={t("Customer Code / PPPoE / IP / Domain")} style={{padding:10,border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:8,minWidth:0}}/>
   <select value={routerId} onChange={e=>{setRouterId(e.target.value);setPage(1)}} style={{padding:10,border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:8,background:"var(--bg-surface,var(--jos-paper))"}}><option value=""><UiText value={"All Routers"} /></option>{routers.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select>
   <input type="date" aria-label={t("From date")} value={from} onChange={e=>{setFrom(e.target.value);setPage(1)}} style={{padding:10,border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:8}}/>
   <input type="date" aria-label={t("To date")} value={to} onChange={e=>{setTo(e.target.value);setPage(1)}} style={{padding:10,border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:8}}/>
   {view==="usage"?<select value={period} onChange={e=>{setPeriod(e.target.value);setPage(1)}} style={{padding:10,border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:8,background:"var(--bg-surface,var(--jos-paper))"}}>{["second","minute","hour","day","month","year"].map(x=><option key={x} value={x}>{t(x[0].toUpperCase()+x.slice(1))}</option>)}</select>:null}
   {canExport?<button onClick={exportCsv} disabled={!rows.length} style={{padding:"9px 12px",border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:8,background:"var(--workspace-soft-surface,color-mix(in srgb,var(--bg-surface,var(--jos-paper)) 94%,var(--color-text-main,var(--jos-ink))))",fontWeight:700}}><UiText value={"Export Current Page CSV"} /></button>:null}
  </section>
  <section style={{marginTop:12,background:"var(--bg-surface,var(--jos-paper))",border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:12,overflow:"hidden"}}>
   <div style={{padding:"12px 14px",display:"flex",justifyContent:"space-between",gap:10,flexWrap:"wrap",borderBottom:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))"}}><strong style={{fontSize:14}}><UiText value={titles[view]} /></strong><span style={{fontSize:11,color:"var(--jos-muted)"}}>{loading?<UiText value={"Loading…"} />:<>{rows.length} <UiText value={"records on this page"} /></>}{updated?<> · <UiText value={"Page refreshed"} /> {stamp(updated)}</>:null}</span></div>
   {error?<p style={{padding:16,color:"#b91c1c",fontSize:13}}>{t(error)}</p>:null}
   <div style={{overflowX:"auto"}}><table style={{borderCollapse:"collapse",width:"100%",minWidth:900}}><thead><tr>{columns.map(([label])=><th key={label} style={th}>{networkLabel(label)}</th>)}</tr></thead><tbody>
    {rows.map((row,i)=><tr key={row.id||row.session_id||i}>{columns.map(([label,key])=><td key={key} style={td}>{display(key,row[key])}</td>)}</tr>)}
    {!loading&&!rows.length?<tr><td colSpan={columns.length} style={{padding:30,textAlign:"center",fontSize:13,color:"var(--jos-muted)"}}><UiText value={emptyReason} /></td></tr>:null}
   </tbody></table></div>
   <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:12,borderTop:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))"}}><span style={{fontSize:11,color:"var(--jos-muted)"}}><UiText value={"Page"} trailingSpace />{page} <UiText value={"· 50 records per page"} leadingSpace /></span><div style={{display:"flex",gap:7}}><button disabled={page<=1||loading} onClick={()=>setPage(p=>Math.max(1,p-1))} style={{padding:"7px 11px",border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:7,background:"var(--bg-surface,var(--jos-paper))"}}><UiText value={"Previous"} /></button><button disabled={rows.length<50||loading} onClick={()=>setPage(p=>p+1)} style={{padding:"7px 11px",border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:7,background:"var(--bg-surface,var(--jos-paper))"}}><UiText value={"Next"} /></button></div></div>
  </section>
  <p style={{fontSize:11,color:"var(--jos-muted)",marginTop:10}}><UiText value={"Times are displayed in Bangladesh time. Flow/NAT records are metadata only; this page does not capture packet contents or browsing content."} /></p>
 </main>;
}

