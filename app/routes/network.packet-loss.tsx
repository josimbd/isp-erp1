import { useNetworkLabel } from "../lib/use-network-label";
import { UiText } from "../components/UiText";
import {useUiLanguage} from "../lib/use-ui-language";
import {formatPingTimestamp} from "../lib/ping-timestamp";
import {normalizePingTargetAddress} from "../lib/network-ping-target-address";
import {useEffect,useRef,useState} from "react";
import {useSearchParams} from "react-router";
import "../components/network-management-nav.css";
type RecordRow={id:number;router_id:number;router_name:string;target_key:string;target_label:string;source_ip?:string|null;destination_ip?:string|null;target_address?:string|null;wan_interface?:string|null;gateway_ip?:string|null;packet_loss:number;source_timestamp:string;received_at:string;event_id:string};
type Summary={target_key:string;target_label:string;incidents:number;average_loss:number;maximum_loss:number;last_occurrence:string};
const targets=["google","facebook","youtube","whatsapp","imo","cloudflare","gateway"];
const names:Record<string,string>={google:"Google",facebook:"Facebook",youtube:"YouTube",whatsapp:"WhatsApp",imo:"IMO",cloudflare:"Cloudflare",gateway:"Gateway"};
type SavedSite={id:number;name:string;address:string;target_key:string;sync_status:string};
type HourSlot={hour:number;samples:number;loss_events:number;average_loss:number;peak_loss:number};
type MetadataCoverage={records:number;source_ips:number;gateway_ips:number;destination_ips:number;wan_interfaces:number};
export default function PacketLossReport(){
  const networkLabel = useNetworkLabel();
 const {t}=useUiLanguage();
 const [searchParams,setSearchParams]=useSearchParams();
 const router=searchParams.get("router_id")||"";
 const [routers,setRouters]=useState<{id:number;name:string}[]>([]);
 const selectRouter=(value:string)=>{const next=new URLSearchParams(searchParams);if(value)next.set("router_id",value);else next.delete("router_id");setOffset(0);setSearchParams(next,{replace:true});};
 const [showAdd,setShowAdd]=useState(false),[editingSiteId,setEditingSiteId]=useState<number|null>(null),[siteName,setSiteName]=useState(""),[siteAddress,setSiteAddress]=useState(""),[savedSites,setSavedSites]=useState<SavedSite[]>([]),[siteMessage,setSiteMessage]=useState(""),[siteSaveError,setSiteSaveError]=useState(false),[saving,setSaving]=useState(false);
 // Accept the newest settled read, and fence reads started before a successful save or cleanup.
 const siteLoadRevision=useRef(0),siteAppliedRevision=useRef(0),siteMutationFailed=useRef(false);
 const loadSites=async()=>{const revision=++siteLoadRevision.current;try{const response=await fetch("/api/network-ingest/ping-targets",{cache:"no-store"});const data=await response.json() as any;if(!response.ok||!data.success)throw new Error(data.error||"Unable to load saved sites");if(!Array.isArray(data.targets))throw new Error("Invalid saved sites response");if(revision<=siteAppliedRevision.current)return false;siteAppliedRevision.current=revision;setSavedSites(data.targets);if(!siteMutationFailed.current){setSiteSaveError(false);setSiteMessage("");}return true;}catch(error){if(revision<=siteAppliedRevision.current)return false;siteAppliedRevision.current=revision;if(!siteMutationFailed.current){setSiteSaveError(true);setSiteMessage(error instanceof Error?error.message:"Unable to load saved sites");}return false;}};
 useEffect(()=>{loadSites();const timer=setInterval(loadSites,30000);return()=>{siteAppliedRevision.current=++siteLoadRevision.current;clearInterval(timer);}},[]);

 const beginSiteEdit=(site:SavedSite)=>{siteMutationFailed.current=false;setEditingSiteId(site.id);setSiteName(site.name);setSiteAddress(site.address);setSiteMessage("");setSiteSaveError(false);setShowAdd(true);};
 const beginSiteAdd=()=>{siteMutationFailed.current=false;setEditingSiteId(null);setSiteName("");setSiteAddress("");setSiteMessage("");setSiteSaveError(false);setShowAdd(true);};
 const addSite=async()=>{
  if(saving)return;
  siteMutationFailed.current=false;setSaving(true);setSiteMessage("");setSiteSaveError(false);
  try{
   const isEdit=editingSiteId!==null;
   const response=await fetch("/api/network-ingest/ping-targets",{
    method:isEdit?"PATCH":"POST",
    headers:{"Content-Type":"application/json"},
    body:JSON.stringify({id:editingSiteId,name:siteName.trim(),address:siteAddress.trim()})
   });
   const data=await response.json() as any;
   if(!response.ok||!data.success)throw new Error(data.error||"Unable to save site");
   const saved:SavedSite=data.target;
   siteAppliedRevision.current=siteLoadRevision.current;
   setSavedSites(prev=>[saved,...prev.filter(site=>site.id!==saved.id)]);
   if(isEdit)setTarget(saved.target_key);
   setSiteName("");setSiteAddress("");setEditingSiteId(null);
   // Confirm the persisted list was reloaded before reporting success. A failed
   // GET must keep its error visible instead of being overwritten by a toast.
   const reloaded=await loadSites();
   if(reloaded)setSiteMessage(isEdit?"Site updated. Router sync is pending until acknowledged. Existing ping history is preserved.":"Site saved. Router sync is pending until acknowledged.");
  }catch(e:any){siteMutationFailed.current=true;setSiteSaveError(true);setSiteMessage(e.message||"Save failed");}
  finally{setSaving(false);}
 };
 // Recent built-in ping samples include 0% loss; historical coverage below does not.
 const [liveSamples,setLiveSamples]=useState<any[]>([]);
 const [liveError,setLiveError]=useState("");
 const [liveLoaded,setLiveLoaded]=useState(false);
 useEffect(()=>{
  let active=true,inflight=false;
  setLiveSamples([]);setLiveLoaded(false);setLiveError("");
  const refresh=async()=>{
   if(inflight)return;inflight=true;
   try{
    const params=new URLSearchParams({view:"ping"});if(router)params.set("router_id",router);
    const response=await fetch("/api/network-ingest/status?"+params,{headers:{Accept:"application/json"},cache:"no-store"});
    const data=await response.json() as any;
    if(!response.ok||!data.success)throw new Error(data.error||"Router ping evidence unavailable");
    if(active){setLiveSamples(Array.isArray(data.pingSamples)?data.pingSamples:[]);setRouters(Array.isArray(data.erpRouters)?data.erpRouters:[]);setLiveError("");setLiveLoaded(true);}
   }catch(e){if(active){setLiveError(e instanceof Error?e.message:"Unable to verify router samples");setLiveLoaded(true);}}finally{inflight=false;}
  };
  void refresh();
  const timer=setInterval(refresh,30000);
  return()=>{active=false;clearInterval(timer);};
 },[router]);
 const [rows,setRows]=useState<RecordRow[]>([]),[summary,setSummary]=useState<Summary[]>([]),[hourly,setHourly]=useState<HourSlot[]>([]),[hourlyPeriod,setHourlyPeriod]=useState("last_7_days"),[metadata,setMetadata]=useState<MetadataCoverage>({records:0,source_ips:0,gateway_ips:0,destination_ips:0,wan_interfaces:0}),[total,setTotal]=useState(0),[offset,setOffset]=useState(0),[target,setTarget]=useState(""),[from,setFrom]=useState(""),[to,setTo]=useState(""),[error,setError]=useState(""),[loading,setLoading]=useState(true);

const historyExport=(format:string)=>"/api/network-ingest/packet-loss?"+new URLSearchParams({
 limit:"100",offset:String(offset),format,...(router?{router_id:router}:{}),...(target?{target}:{}),...(from?{from}:{}),...(to?{to}:{})
});
 const currentHistoryScope=JSON.stringify([router,target,from,to,offset]);
 const [historyResult,setHistoryResult]=useState<{scope:string;ok:boolean;allowed?:boolean}|null>(null);
 const historyMatches=historyResult?.scope===currentHistoryScope;
 const canExportHistory=historyMatches&&historyResult?.ok===true&&historyResult.allowed===true&&rows.length>0;
useEffect(()=>{let active=true,revision=0,appliedRevision=0;setLoading(true);setRows([]);setSummary([]);setHourly([]);setTotal(0);setMetadata({records:0,source_ips:0,gateway_ips:0,destination_ips:0,wan_interfaces:0});async function load(){const current=++revision;try{const params=new URLSearchParams({limit:"100",offset:String(offset)});if(router)params.set("router_id",router);if(target)params.set("target",target);if(from)params.set("from",from);if(to)params.set("to",to);const response=await fetch("/api/network-ingest/packet-loss?"+params,{headers:{Accept:"application/json"},cache:"no-store"});const data=await response.json() as any;if(!response.ok||!data.success)throw new Error(data.error||"Unable to load packet loss history");if(active&&current>appliedRevision){appliedRevision=current;setRows(data.rows||[]);setSummary(data.summary||[]);setHourly(data.hourly||[]);setHourlyPeriod(data.hourlyPeriod||"last_7_days");setMetadata(data.metadata||{records:0,source_ips:0,gateway_ips:0,destination_ips:0,wan_interfaces:0});setTotal(data.total||0);setError("");setHistoryResult({scope:currentHistoryScope,ok:true,allowed:data.canExport===true});}}catch(e:any){if(active&&current>appliedRevision){appliedRevision=current;setError(e.message||"Unable to load history");setHistoryResult({scope:currentHistoryScope,ok:false});}}finally{if(active&&current===appliedRevision)setLoading(false);}}load();const timer=setInterval(load,30000);return()=>{active=false;clearInterval(timer)};},[offset,target,from,to,router]);
 const toReceiptMs=(input:unknown)=>{
  const raw=String(input||"").trim().replace(" ","T");
  if(!raw)return NaN;
  return Date.parse(/(?:Z|[+-][0-9]{2}:[0-9]{2})$/i.test(raw)?raw:raw+"Z");
 };
 const recentByRouter=new Map<number,any>();
 for(const sample of liveSamples){
  const routerId=Number(sample.router_id);
  if(!Number.isSafeInteger(routerId)||routerId<1)continue;
  const existing=recentByRouter.get(routerId);
  if(!existing||toReceiptMs(sample.received_at)>toReceiptMs(existing.received_at))recentByRouter.set(routerId,sample);
 }
 const latestRouterSamples=Array.from(recentByRouter.values()).sort((a,b)=>String(a.router_name||"").localeCompare(String(b.router_name||"")));
 // Coverage of latest built-in samples, including successful 0%-loss pings.
 const recentPingSamples=liveSamples.filter((sample:any)=>{
  const received=toReceiptMs(sample.received_at);
  return Number.isFinite(received)&&received<=Date.now()&&Date.now()-received<=180000;
 });
 const recentPingCoverage={
  records:recentPingSamples.length,
  source_ips:recentPingSamples.filter((sample:any)=>Boolean(String(sample.source_ip||"").trim())).length,
  gateway_ips:recentPingSamples.filter((sample:any)=>Boolean(String(sample.gateway_ip||"").trim())).length,
  destination_ips:recentPingSamples.filter((sample:any)=>destinationIp(sample as RecordRow)!=="Not Recorded").length,
  wan_interfaces:recentPingSamples.filter((sample:any)=>Boolean(String(sample.wan_interface||"").trim())).length
 };
 const pingMetadataState=(sample:any)=>{
  const receiptMs=toReceiptMs(sample.received_at);
  const fresh=Number.isFinite(receiptMs)&&receiptMs<=Date.now()&&Date.now()-receiptMs<=180000;
  const source=Boolean(String(sample.source_ip||"").trim());
  const gateway=Boolean(String(sample.gateway_ip||"").trim());
  const destination=destinationIp(sample as RecordRow)!=="Not Recorded";
  const wanInterface=Boolean(String(sample.wan_interface||"").trim());
  // Inspect the authenticated stored sender payload, without inventing missing router metadata.
  let metadataKeysPresent=false;
  try{
   const raw=JSON.parse(String(sample.raw_payload||""));
   metadataKeysPresent=Boolean(raw&&typeof raw==="object"&&["source_ip","gateway_ip","destination_ip","wan_interface"].some(key=>Object.prototype.hasOwnProperty.call(raw,key)));
  }catch{}
  return {fresh,source,gateway,destination,wanInterface,metadataKeysPresent,complete:fresh&&source&&gateway&&destination&&wanInterface};
 };
 const selectedSite=savedSites.find(site=>site.target_key===target);
 const hourlySorted=[...hourly].sort((a,b)=>a.hour-b.hour);
 const worstAverage=[...hourly].filter(slot=>Number(slot.samples)>0).sort((a,b)=>Number(b.average_loss)-Number(a.average_loss)||Number(b.samples)-Number(a.samples))[0];
 const mostEvents=[...hourly].sort((a,b)=>Number(b.loss_events)-Number(a.loss_events)||Number(b.samples)-Number(a.samples))[0];
 const highestPeak=[...hourly].sort((a,b)=>Number(b.peak_loss)-Number(a.peak_loss)||Number(b.samples)-Number(a.samples))[0];
 const totalHourlySamples=hourly.reduce((sum,slot)=>sum+Number(slot.samples||0),0);
 const totalHourlyLossEvents=hourly.reduce((sum,slot)=>sum+Number(slot.loss_events||0),0);
 const hourRange=(hour:number)=>String(hour).padStart(2,"0")+":00–"+String(hour).padStart(2,"0")+":59";
 const hourlyMax=Math.max(1,...hourly.map(slot=>Number(slot.average_loss||0)));
 function destinationIp(p:RecordRow){const stored=p.destination_ip?.trim();if(stored)return stored;const address=p.target_address?.trim();if(!address)return "Not Recorded";const normalized=normalizePingTargetAddress(address);return normalized&&(normalized.includes(":")||/^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/.test(normalized))?normalized:"Not Recorded";}
 const exportPdf=async()=>{if(!canExportHistory)return;const generatedAt=new Date().toISOString();const reportRows=rows.map(p=>[p.target_label,p.router_name,p.source_ip||"Not Recorded",destinationIp(p),p.wan_interface||"Not Recorded",p.gateway_ip||"Not Recorded",Number(p.packet_loss).toFixed(1)+"%",formatPingTimestamp(p.source_timestamp),formatPingTimestamp(p.received_at),p.event_id||""]);const payload=JSON.stringify({generatedAt,filters:{router_id:router||null,target,from,to,offset},rows:reportRows});const bytes=new TextEncoder().encode(payload);const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))).map(x=>x.toString(16).padStart(2,"0")).join("");const reportId="PLH-"+hash.slice(0,16).toUpperCase();const esc=(v:string)=>v.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]||c));const win=window.open("","_blank");if(!win){setError("Allow pop-ups to export PDF");return;}win.document.write('<!doctype html><html><head><title>'+reportId+'</title><style>body{font:12px Arial,sans-serif;margin:24px;color:#142033}h1{font-size:22px}table{width:100%;border-collapse:collapse;font-size:10px}td,th{border:1px solid #cbd5e1;padding:6px;text-align:left;overflow-wrap:anywhere}th{background:#e2e8f0}.meta{margin:12px 0;line-height:1.7}@page{size:A4 landscape;margin:12mm}</style></head><body><h1>Packet Loss History</h1><div class="meta">Report ID: '+reportId+'<br>Generated (UTC): '+generatedAt+'<br>Router: '+esc(routers.find(item=>String(item.id)===router)?.name||(router?"Router #"+router:"All Routers"))+' | Target: '+esc(target||"All")+' | From: '+esc(from||"Any")+' | To: '+esc(to||"Any")+'<br>Records on this page: '+rows.length+' | Page offset: '+offset+' | Matching records: '+total+'<br>SHA-256 of export payload: '+hash+'<br><strong>Unsigned report — digital signature and independent server verification not yet available.</strong></div><table><thead><tr>'+["Site","Router","Source IP","Destination IP","WAN interface","Gateway","Loss","Ping time","Received","Event ID"].map(x=>"<th>"+x+"</th>").join("")+'</tr></thead><tbody>'+reportRows.map(row=>"<tr>"+row.map(x=>"<td>"+esc(String(x))+"</td>").join("")+"</tr>").join("")+'</tbody></table></body></html>');win.document.close();win.focus();win.print();};
 const displayDestination=(p:RecordRow)=>{const ip=destinationIp(p);return ip==="Not Recorded"?t("Not Recorded"):ip};
 const badge=(loss:number)=>({background:loss>=50?"#fee2e2":loss>=10?"#ffedd5":"#fef9c3",color:loss>=50?"#991b1b":loss>=10?"#9a3412":"#854d0e"});
 return <main className="nm-ping-page" data-erp-style="network.ping.workspace" style={{padding:20,maxWidth:1300,margin:"auto"}}><h1 style={{marginBottom:4}}><UiText value={"Packet Loss History"} /></h1><p style={{color:"#64748b"}}><UiText value={"Network / Packet Loss History · Only recorded samples with at least 1% packet loss · Times shown in Bangladesh time (BDT, UTC+06:00) · Auto-refresh every 30 seconds"} /></p>

 <div className="nm-ping-filters" data-erp-style="network.ping.filters" style={{display:"flex",gap:12,flexWrap:"wrap",alignItems:"end",margin:"18px 0"}}>
  <label><UiText value="Select Router" trailingSpace/><select name="ping_router_id" data-menu-key="network-ping-router-filter" aria-label={t("Select Router")} value={router} onChange={e=>selectRouter(e.target.value)}>
   <option value=""><UiText value="All Routers"/></option>{routers.map(item=><option key={item.id} value={item.id}>{item.name} {t("· Router ID")} {item.id}</option>)}
  </select></label>
  <label><UiText value={"Website / Target"} trailingSpace /><select value={target} onChange={e=>{setTarget(e.target.value);setOffset(0)}}>
   <option value=""><UiText value={"All sites"} /></option>{targets.map(t=><option key={t} value={t}>{t==="gateway"?networkLabel("Gateway"):names[t]}</option>)}
   {savedSites.map(site=><option key={site.target_key} value={site.target_key}>{site.name} <UiText value={"—"} leadingSpace trailingSpace />{t(site.sync_status==="pending"?"Pending Sync":site.sync_status)}</option>)}
  </select></label>
  <button type="button" onClick={beginSiteAdd}><UiText value={"+ Add Site"} /></button>
  {savedSites.some(site=>site.target_key===target)?<button type="button" onClick={()=>{const site=savedSites.find(s=>s.target_key===target);if(site)beginSiteEdit(site);}}><UiText value={"Edit Selected Site"} /></button>:null}
  <label><UiText value={"From"} trailingSpace /><input type="date" value={from} onChange={e=>{setFrom(e.target.value);setOffset(0)}}/></label>
  <label><UiText value={"To"} trailingSpace /><input type="date" value={to} onChange={e=>{setTo(e.target.value);setOffset(0)}}/></label>
  {(from||to)?<button type="button" onClick={()=>{setFrom("");setTo("");setOffset(0)}}><UiText value={"Clear Dates"} /></button>:null}
  {canExportHistory&&rows.length>0&&["csv","json"].map(format=><a key={format} href={historyExport(format)}><UiText value={format==="csv"?"Export current page CSV":"Export current page JSON"} /></a>)}
  <button onClick={exportPdf} disabled={!canExportHistory}><UiText value={"Export current page PDF"} /></button>
 </div>
 {!showAdd&&siteSaveError&&siteMessage?<p role="alert" style={{padding:12,border:"1px solid #fecaca",borderRadius:9,color:"#991b1b",background:"#fff7f7"}}>{t(siteMessage)} <button type="button" onClick={()=>void loadSites()} style={{marginLeft:10,padding:"5px 10px",border:"1px solid #fca5a5",borderRadius:6}}>{t("Retry loading sites")}</button></p>:null}
 {showAdd?<section style={{padding:14,border:"1px solid #cbd5e1",borderRadius:10,marginBottom:16,background:"#f8fafc"}}>
  <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8}}>
   <strong>{editingSiteId!==null?t("Edit Ping Site"):t("Add Ping Site")}</strong>
   <button type="button" onClick={()=>{siteMutationFailed.current=false;setShowAdd(false);setSiteMessage("");setSiteSaveError(false);setEditingSiteId(null);}} disabled={saving}><UiText value={"Close"} /></button>
  </div>
  <p style={{fontSize:12}}>{editingSiteId!==null?t("Edit the saved name or destination. Previous ping records and Event IDs remain unchanged; edits need a fresh router acknowledgment."):t("Enter a domain, IPv4, or IPv6 address. Saving is immediate; router sync remains pending until confirmed.")}</p>
  <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
   <input aria-label={t("Website name")} placeholder={t("Website name")} value={siteName} onChange={e=>setSiteName(e.target.value)}/>
   <input aria-label={t("Domain, IPv4, or IPv6 address")} placeholder={t("Domain, IPv4, or IPv6 address")} value={siteAddress} onChange={e=>setSiteAddress(e.target.value)}/>
   <button type="button" onClick={addSite} disabled={saving||!siteAddress.trim()}>{saving?t("Saving…"):editingSiteId!==null?t("Save Changes"):t("Save Site")}</button>
   {editingSiteId!==null?<button type="button" onClick={beginSiteAdd} disabled={saving}><UiText value={"Cancel Edit"} /></button>:null}
  </div>
  {siteMessage?<p role={siteSaveError?"alert":"status"} style={{fontSize:12,color:siteSaveError?"#b91c1c":"#14532d"}}>{t(siteMessage)}</p>:null}
  {savedSites.length?<div style={{marginTop:14,borderTop:"1px solid #dce4ef",paddingTop:10}}>
   <strong style={{fontSize:13}}><UiText value={"Saved Ping Sites"} /></strong>
   <div style={{display:"grid",gap:7,marginTop:8}}>
    {savedSites.map(site=><div key={site.id} style={{display:"flex",gap:8,flexWrap:"wrap",justifyContent:"space-between",alignItems:"center",padding:8,border:"1px solid #dce4ef",borderRadius:8,background:"#fff"}}>
     <span style={{fontSize:12}}><b>{site.name}</b> <UiText value={"·"} leadingSpace trailingSpace />{site.address} <span style={{color:"#64748b"}}><UiText value={"("} />{t(site.sync_status)}<UiText value={")"} /></span></span>
     <button type="button" onClick={()=>beginSiteEdit(site)} disabled={saving}><UiText value={"Edit"} /></button>
    </div>)}
   </div>
  </div>:null}
 </section>:null}
 {selectedSite?.sync_status==="pending"?<p role="status" style={{padding:12,border:"1px solid #f5d49c",borderRadius:9,background:"#fffaf0",fontSize:13}}>
  <strong>{selectedSite.name} <UiText value={"— Pending Sync."} leadingSpace /></strong> <UiText value={"The site is saved, but no acknowledged ping sample has arrived from the router for its current configuration. Until the router reports a sample, its Ping Timestamp, Source IP, WAN interface and Gateway remain Not Recorded. Existing sites continue monitoring normally."} leadingSpace trailingSpace /></p>:null}
 <section style={{padding:14,background:"#fff",border:"1px solid #dce4ef",borderRadius:12,margin:"14px 0"}}>
  <h2 style={{fontSize:18,margin:"0 0 6px"}}><UiText value={"Latest Router Ping Metadata — Live Evidence"} /></h2>
  <p style={{fontSize:12,color:"#64748b",margin:"0 0 12px"}}><UiText value={"Most recent stored built-in ping sample per router, including successful 0% loss pings. This check is separate from the loss-only history counts below. A sample is current only when ERP received it in the last 3 minutes. Source IP, outbound interface, Gateway IP and Destination IP are shown only when the router actually reports them."} /></p>
  {liveError?<p role="alert" style={{color:"#b91c1c"}}>{t(liveError)} <UiText value={"— Historical loss report remains available."} leadingSpace /></p>:null}
  {!liveLoaded?<p style={{fontSize:12}}><UiText value={"Checking latest router samples…"} /></p>:null}
  {latestRouterSamples.length?<div style={{overflowX:"auto"}}>
   <table style={{width:"100%",borderCollapse:"collapse",minWidth:820,fontSize:12}}>
    <thead><tr style={{background:"#f1f5f9",textAlign:"left"}}>{["Router","Evidence","Source IP","WAN interface","Gateway","Destination / Target","Received by ERP","Event ID","Raw Sample"].map(label=><th key={label} style={{padding:9}}>{networkLabel(label)}</th>)}</tr></thead>
    <tbody>{latestRouterSamples.map(sample=>{
     const observed=pingMetadataState(sample);
     const status=!observed.fresh?"STALE":observed.complete?"METADATA RECEIVED":(observed.source||observed.gateway||observed.destination||observed.wanInterface)?"PARTIAL":observed.metadataKeysPresent?"FIELDS EMPTY":"LEGACY PAYLOAD";
     return <tr key={sample.router_id} style={{borderBottom:"1px solid #e2e8f0"}}>
      <td style={{padding:9,fontWeight:700}}>{sample.router_name||t("Router")+" #"+sample.router_id}</td>
      <td style={{padding:9,color:observed.complete?"#15803d":"#b45309",fontWeight:750}}>{t(status)}</td>
      <td style={{padding:9}}>{sample.source_ip||t("Not recorded")}</td>
      <td style={{padding:9}}>{sample.wan_interface||t("Not recorded")}</td>
      <td style={{padding:9}}>{sample.gateway_ip||t("Not recorded")}</td>
      
      <td style={{padding:9}}>{sample.destination_ip||sample.target_address||t("Not recorded")}</td>
      <td style={{padding:9,whiteSpace:"nowrap"}}>{formatPingTimestamp(sample.received_at)}</td>
      <td style={{padding:9,overflowWrap:"anywhere",fontFamily:"monospace",fontSize:10}}>{sample.event_id||t("Not recorded")}</td>
      <td style={{padding:9}}>{sample.raw_payload?<details><summary style={{cursor:"pointer",fontWeight:700,color:"#0369a1"}}><UiText value={"View JSON"} /></summary><pre style={{whiteSpace:"pre-wrap",wordBreak:"break-word",fontSize:10,maxWidth:300}}>{sample.raw_payload}</pre></details>:t("Not stored")}</td>
     </tr>;
    })}</tbody>
   </table>
  </div>:liveLoaded&&!liveError?<p style={{fontSize:12,color:"#a16207"}}><UiText value={"No built-in router ping samples found. This does not prove the RouterOS script was updated."} /></p>:null}
  <h3 style={{fontSize:14,margin:"14px 0 6px"}}><UiText value={"Recent Ping Metadata Coverage (including 0% loss)"} /></h3>
  <p style={{fontSize:12,color:"#64748b",margin:"0 0 8px"}}><UiText value={"Most recent saved built-in target samples received in the past 3 minutes. Successful 0%-loss pings are included here, unlike the loss-only history below."} /></p>
  <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(150px,1fr))",gap:8}}>
   {([["Gateway IP",recentPingCoverage.gateway_ips],["Source IP",recentPingCoverage.source_ips],["Destination IP",recentPingCoverage.destination_ips],["WAN interface",recentPingCoverage.wan_interfaces]] as const).map(([label,count])=><div key={label} style={{padding:10,border:"1px solid #dce4ef",borderRadius:9,background:"#f8fafc"}}><strong style={{fontSize:12}}>{t(label)}</strong><div style={{fontSize:18,fontWeight:800}}>{count} <span style={{color:"#64748b",fontSize:12}}><UiText value={"/"} trailingSpace />{recentPingCoverage.records} <UiText value={"recent samples"} leadingSpace /></span></div></div>)}
  </div>
  {!recentPingCoverage.records&&liveLoaded?<p style={{fontSize:12,color:"#a16207",marginTop:8}}><UiText value={"No new built-in samples received in the last 3 minutes; past loss history is not live evidence."} /></p>:null}
  <p style={{fontSize:11,color:"#64748b",margin:"10px 0 0"}}><strong><UiText value={"LEGACY PAYLOAD"} /></strong> <UiText value={"means the stored sender JSON has none of the metadata keys (likely old RouterOS Script)."} leadingSpace trailingSpace /><strong><UiText value={"FIELDS EMPTY"} /></strong> <UiText value={"means metadata keys exist but the values are missing (check active route and IP discovery)."} leadingSpace trailingSpace /><strong><UiText value={"STALE"} /></strong> <UiText value={"means no recent matching built-in ping was received. Never rotate a working token or create another scheduler just to refresh this display. Historic loss records remain unchanged."} leadingSpace /></p>
 </section>
 {!historyMatches?<p role="status"><UiText value={"Loading records…"} /></p>:error?<p role="alert" style={{color:"#b91c1c"}}>{t(error)}</p>:<><h2 style={{fontSize:18,marginTop:20}}><UiText value={"When is packet loss highest?"} /></h2>
 <p style={{fontSize:12,color:"#64748b",marginTop:0}}><UiText value={"Hourly comparison in Bangladesh local time (24-hour clock)."} trailingSpace />{hourlyPeriod==="last_7_days"?t("Last 7 days. Select From/To to analyze another day or range."):t("Selected date range.")} <UiText value={"Calculated from all stored ping samples, including successful 0%-loss samples—not only loss incidents."} leadingSpace /></p>
 {totalHourlySamples>0?<><div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:10,marginBottom:14}}>
   <section style={{border:"1px solid #dce4ef",borderRadius:12,padding:14,background:"#fff"}}><strong style={{fontSize:13}}><UiText value={"Highest Average Loss Hour"} /></strong><div style={{fontSize:22,fontWeight:800,color:"#b91c1c",marginTop:7}}>{worstAverage?hourRange(Number(worstAverage.hour)):"—"}</div><div style={{fontSize:12}}>{Number(worstAverage?.average_loss||0).toFixed(1)}<UiText value={"% avg ·"} trailingSpace />{Number(worstAverage?.samples||0)} <UiText value={"samples"} leadingSpace /></div></section>
   <section style={{border:"1px solid #dce4ef",borderRadius:12,padding:14,background:"#fff"}}><strong style={{fontSize:13}}><UiText value={"Most Loss Events Hour"} /></strong><div style={{fontSize:22,fontWeight:800,color:"#b91c1c",marginTop:7}}>{mostEvents?hourRange(Number(mostEvents.hour)):"—"}</div><div style={{fontSize:12}}>{Number(mostEvents?.loss_events||0)} <UiText value={"affected /"} leadingSpace trailingSpace />{Number(mostEvents?.samples||0)} <UiText value={"samples"} leadingSpace /></div></section>
   <section style={{border:"1px solid #dce4ef",borderRadius:12,padding:14,background:"#fff"}}><strong style={{fontSize:13}}><UiText value={"Highest Recorded Loss"} /></strong><div style={{fontSize:22,fontWeight:800,color:"#b91c1c",marginTop:7}}>{Number(highestPeak?.peak_loss||0).toFixed(1)}<UiText value={"%"} /></div><div style={{fontSize:12}}>{highestPeak?hourRange(Number(highestPeak.hour)):"—"} <UiText value={"· single sample peak"} leadingSpace /></div></section>
   <section style={{border:"1px solid #dce4ef",borderRadius:12,padding:14,background:"#fff"}}><strong style={{fontSize:13}}><UiText value={"Samples with Loss"} /></strong><div style={{fontSize:22,fontWeight:800,marginTop:7}}>{totalHourlyLossEvents.toLocaleString("en-BD")}</div><div style={{fontSize:12}}><UiText value={"of"} trailingSpace />{totalHourlySamples.toLocaleString("en-BD")} <UiText value={"measured samples"} leadingSpace /></div></section>
  </div>
  <div style={{overflowX:"auto",border:"1px solid #dce4ef",borderRadius:12,padding:12,background:"#fff",marginBottom:20}}>
   <strong style={{fontSize:13}}><UiText value={"Average Packet Loss by Hour (00:00–23:59)"} /></strong>
   <div style={{display:"grid",gridTemplateColumns:"repeat(24,minmax(24px,1fr))",gap:4,minWidth:650,alignItems:"end",marginTop:12}}>
    {Array.from({length:24},(_,hour)=>{const slot=hourlySorted.find(s=>Number(s.hour)===hour);const avg=Number(slot?.average_loss||0);return <div key={hour} title={hourRange(hour)+ " · "+t("Avg")+" "+avg.toFixed(1)+"% · "+Number(slot?.loss_events||0)+"/"+Number(slot?.samples||0)+" "+t("loss events")} style={{display:"flex",flexDirection:"column",alignItems:"center",gap:4}}>
     <span style={{fontSize:10,color:"#64748b"}}>{slot?avg.toFixed(1)+"%":"—"}</span>
     <div style={{height:88,width:"100%",display:"flex",alignItems:"end",justifyContent:"center",background:"#f8fafc",borderRadius:5}}>
      <div style={{height:(slot?Math.max(2,avg/hourlyMax*86):0)+"px",width:"72%",borderRadius:"5px 5px 0 0",background:slot?"#d97742":"transparent"}} />
     </div>
     <span style={{fontSize:10,color:"#475569"}}>{String(hour).padStart(2,"0")}</span>
    </div>})}
   </div>
   <p style={{fontSize:11,color:"#64748b",margin:"10px 0 0"}}><UiText value={"Each bar shows mean packet-loss percentage across the samples captured in that hour. No sample = “—”; it is not treated as 0%."} /></p>
  </div>
 </>:<p style={{padding:14,border:"1px solid #dce4ef",borderRadius:9,background:"#fff",color:"#64748b"}}><UiText value={"No ping samples are recorded for this site and time range yet. Hourly statistics will appear after the router reports data."} /></p>}
 <h2 style={{fontSize:18}}><UiText value={"Historical Loss-Only Metadata"} /></h2>
 <p style={{fontSize:12,color:"#64748b",marginTop:0}}><UiText value={"Only records with packet loss of at least 1% are counted here. A new successful 0%-loss Gateway ping will not increase these historical counts. See the recent all-ping coverage above."} /></p>
 <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(165px,1fr))",gap:10,marginBottom:20}}>
  {([["Gateway IP",metadata.gateway_ips],["Source IP",metadata.source_ips],["Destination IP",metadata.destination_ips],["WAN interface",metadata.wan_interfaces]] as const).map(([label,count])=><section key={label} style={{border:"1px solid #dce4ef",borderRadius:10,padding:12,background:"#fff"}}><strong style={{fontSize:13}}>{t(label)}</strong><div style={{fontSize:19,fontWeight:800,marginTop:4}}>{count} <span style={{fontSize:12,color:"#64748b"}}><UiText value={"/"} trailingSpace />{metadata.records} <UiText value={"loss records"} leadingSpace /></span></div></section>)}
 </div>
 {metadata.records>0&&(metadata.source_ips<metadata.records||metadata.gateway_ips<metadata.records||metadata.destination_ips<metadata.records||metadata.wan_interfaces<metadata.records)?<p style={{fontSize:12,color:"#92400e"}}><UiText value={"“Not Recorded” means the router's existing ping payload did not provide that field. The system will not invent Gateway, Source, Destination IP or WAN interface for old samples. Future samples need updated router telemetry to supply those values."} /></p>:null}
 <h2 style={{fontSize:18}}><UiText value={"Site-wise Packet Loss Summary"} /></h2><div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(190px,1fr))",gap:12,marginBottom:22}}>{summary.map(s=><section key={s.target_key} style={{border:"1px solid #dce4ef",borderRadius:12,padding:16,background:"#fff"}}><strong style={{fontSize:17}}>{s.target_label}</strong><div style={{fontSize:25,fontWeight:800,margin:"9px 0",color:"#b91c1c"}}>{Number(s.maximum_loss).toFixed(1)}<UiText value={"%"} trailingSpace /><span style={{fontSize:12,color:"#64748b"}}><UiText value={"maximum"} /></span></div><div><UiText value={"Average:"} trailingSpace /><b>{Number(s.average_loss).toFixed(1)}<UiText value={"%"} /></b></div><div><UiText value={"Loss events:"} trailingSpace /><b>{s.incidents}</b></div><div style={{fontSize:11,color:"#64748b",marginTop:6}}><UiText value={"Last:"} trailingSpace />{formatPingTimestamp(s.last_occurrence)}</div></section>)}</div>
 <h2 style={{fontSize:18}}><UiText value={"Individual Loss Records ("} />{total}<UiText value={")"} /></h2>{loading?<p><UiText value={"Loading records…"} /></p>:null}<div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:800}}><thead><tr style={{background:"#f1f5f9"}}>{["Site","Router","Source IP","Destination IP","WAN interface","Gateway","Packet Loss","Time of Ping","Received by ERP","Event ID"].map(h=><th key={h} style={{textAlign:"left",padding:12}}>{networkLabel(h)}</th>)}</tr></thead><tbody>{rows.map(p=><tr key={p.target_key+":"+p.router_id+":"+p.event_id} style={{borderBottom:"1px solid #e2e8f0"}}><td style={{padding:12,fontWeight:700}}>{p.target_label}</td><td>{p.router_name}</td><td>{p.source_ip||t("Not Recorded")}</td><td>{displayDestination(p)}</td><td>{p.wan_interface||t("Not Recorded")}</td><td>{p.gateway_ip||t("Not Recorded")}</td><td><span style={{...badge(Number(p.packet_loss)),padding:"5px 10px",borderRadius:8,fontWeight:800}}>{Number(p.packet_loss).toFixed(1)}<UiText value={"%"} /></span></td><td>{formatPingTimestamp(p.source_timestamp)}</td><td>{formatPingTimestamp(p.received_at)}</td><td style={{fontFamily:"monospace",fontSize:11,wordBreak:"break-all"}}>{p.event_id}</td></tr>)}</tbody></table></div>{!rows.length&&!loading?<p><UiText value={"No recorded packet loss of 1% or higher matches the filters."} /></p>:null}<div style={{display:"flex",gap:12,alignItems:"center",marginTop:16}}><button disabled={offset===0} onClick={()=>setOffset(Math.max(0,offset-100))}><UiText value={"Previous"} /></button><span>{total?offset+1:0}<UiText value={"–"} />{Math.min(offset+100,total)} <UiText value={"of"} leadingSpace trailingSpace />{total}</span><button disabled={offset+100>=total} onClick={()=>setOffset(offset+100)}><UiText value={"Next"} /></button></div><p style={{fontSize:12,color:"#64748b"}}><UiText value={"Summary covers only matching records with packet loss of at least 1%, not every ping sample. PDF export prints the current page only; use Save as PDF. Report is unsigned and not independently verifiable yet. Ping time is the router event time; Received by ERP is the server receipt time. Both are displayed in Bangladesh local time with seconds."} /></p></>}</main>;
}

