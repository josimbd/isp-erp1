import CollectorReceiverRetention from "./CollectorReceiverRetention";
import CollectorTelemetry from "./CollectorTelemetry";
import {ReferenceIcon,MetricTile} from "./ReferenceDesign";
import {CollectorSetupGuide} from "./CollectorSetupGuide";
import {useEffect,useRef,useState,type ReactNode} from "react";
import {Link,useSearchParams} from "react-router";
import {authenticateBrowserPasskey} from "../lib/passkey-browser";
import {hostOperations,instanceProfiles,isCollectorWorkloadView,nodeServices,nodeServiceStates,reportedChrProcess,reportedSelectedStorage,selectedStoragePressure,validAction,type NodeServiceState} from "../lib/collector-operations";
import {useUiLanguage} from "../lib/use-ui-language";
import {ArchiveRetentionFields} from "./ArchiveRetentionFields";
import CollectorHostAlerts from "./CollectorHostAlerts";
import type {ArchivePolicy} from "../lib/local-archive-policy";
import "./collector-workspace.css";

type Host={id:string;name:string;pop_id:number;enabled:number;online:number;enrolled?:number;version?:string|null;os_name?:string|null;os_version?:string|null;last_seen_at:string|null;capabilities:string;targets:string;metrics:string|null};
type Named={id:number;name:string};
type Control={enabled:boolean;version:string|null;primary_node_id:string|null;backup_node_id:string|null;failover_enabled:boolean;offline_after_seconds:number;selected_node_id?:string|null;selection_only?:boolean;automatic_handover_available?:boolean;handover_scope?:"same_pop_read_only_snmp";valid?:boolean};
type Board={
  nodes:Host[];actions:{id:string;node_id:string;operation:string;status:string;result:string|null}[];
  releases?:{node_id:string;event:string}[];pops:Named[];devices:(Named&{pop_id:number})[];vaultDownloads:boolean;
  scope?:{selected:string;options:{id:string;label:string}[];multiTenant:boolean};control?:Control;
  health?:{enrollment_required:boolean;enrolled:number;online:number};
  evidence?:Evidence|null; evidence_status?:"available"|"unavailable"; refresh_seconds?:number;
  reports?:{btrc_href?:string;dis_href?:string};
  settings_links?:{backup?:string;alerts?:string;retention?:string;notifications?:string};
};
export type CollectorProfile={
  id:number|string;kind:string;name:string;collection_active:boolean;last_ingest_at:string|null;
  agent_name?:string;router_name?:string|null;identity_key?:string;control_kind?:string;control_id?:number|string;configured_enabled?:boolean;
  control_version?:string|null;can_toggle?:boolean;enabled?:boolean|number;edit_href?:string;
  policy?:Record<string,boolean>;version?:string|null;source_count?:number;
};
type Evidence={profiles:CollectorProfile[];master_enabled?:boolean};
const endpoint="/api/collector/hosts";
const sections=[
  ["matrix","ISP Polling Matrix","Polling settings and accepted data"],
  ["nodes","Collector Nodes & Failover","Host health, services and node preferences"],
  ["onboarding","Client ISP Onboarding","Enrollment and installation guides"],
  ["vms","VM Graphical Manager","Observed CHR service and secure console access"],
  ["docker","Docker Graphical Manager","Approved workload templates and secure console access"],
  ["backups","Auto-Backup & Restore","Verified backups and recovery tools"],
  ["alerts","Offline Alerts (TG/WA)","Notification channels and delivery evidence"],
  ["retention","Retention & Auto-Cleanup","Storage policy and host maintenance"],
  ["inspector","Live Inspector & Logs","Device diagnostics and action receipts"],
] as const;
export type CollectorView=typeof sections[number][0];
export function collectorView(search:URLSearchParams):CollectorView{
  if(search.get("controls")==="devices"||search.get("controls")==="inspector")return "inspector";
  const view=search.get("view");return sections.some(s=>s[0]===view)?view as CollectorView:"matrix";
}
// Record only reported samples in the open, scoped view. A duplicate heartbeat adds no point.
function CollectorHeartbeatCard({host}:{host:Host}){
 const {t,language}=useUiLanguage(),health=parsed<{cpu_percent?:number;ram_percent?:number;disk_percent?:number;resource_capacity?:Record<string,number>}|null>(host.metrics,null);
 const capacity=host.online?health?.resource_capacity:undefined;
 const gib=(n:number)=>new Intl.NumberFormat(language==="bn"?"bn-BD":"en-GB",{maximumFractionDigits:1}).format(n/2**30)+" GiB";
 const capacities=(["ram","root_disk"] as const).flatMap(key=>{
   const used=capacity?.[key+"_used_bytes"],total=capacity?.[key+"_total_bytes"];
   return typeof used==="number"&&typeof total==="number"&&Number.isSafeInteger(used)&&Number.isSafeInteger(total)&&used>=0&&total>0&&used<=total
     ? [{key,used,total}] : [];
 });
 const cpu=health?.cpu_percent,ram=health?.ram_percent,stamp=host.last_seen_at;
 const [samples,setSamples]=useState<{at:string;v:number}[]>([]);
 useEffect(()=>{if(!host.online||!stamp||typeof cpu!=="number"||!Number.isFinite(cpu)||cpu<0||cpu>100)return;
  setSamples(old=>old.some(p=>p.at===stamp)?old:[...old,{at:stamp,v:cpu}].sort((a,b)=>a.at.localeCompare(b.at)).slice(-16));
 },[cpu,stamp,host.online]);
 return <div className="cw-host-readings">{([["CPU",cpu],["RAM",ram]] as const).map(([label,v])=><span key={label}>{t(label)} <b>{typeof v==="number"&&Number.isFinite(v)&&v>=0&&v<=100?v+"%":"—"}</b></span>)}
 {capacities.map(({key,used,total})=><span key={key} data-resource-capacity={key}>{t(key==="ram"?"Host RAM":"Root filesystem")} <b>{gib(used)} / {gib(total)}</b></span>)}
 {host.online&&samples.length>=2&&<svg viewBox="0 0 70 20" width="70" height="20" role="img" aria-label={t("CPU history")}><polyline points={samples.map((v,i)=>(1+i*68/(samples.length-1))+","+(19-v.v*.18)).join(" ")} fill="none" stroke="currentColor" strokeWidth="2"/></svg>}</div>;
}
function parsed<T>(value:string|null|undefined,fallback:T):T{try{return value?JSON.parse(value) as T:fallback}catch{return fallback}}
function array(value:string|undefined){const v=parsed<unknown>(value,[]);return Array.isArray(v)?v.filter((s):s is string=>typeof s==="string"):[]}
function localHref(value:string|undefined){return value?.startsWith("/")&&!value.startsWith("//")&&!/[\r\n]/.test(value)?value:undefined}
async function json<T>(path:string,options?:RequestInit):Promise<T>{
  const response=await fetch(path,{cache:"no-store",credentials:"same-origin",...options});
  const data=await response.json().catch(()=>null) as {error?:unknown;success?:unknown}|null;
  if(!response.ok||data?.success===false)throw Error(data&&typeof data.error==="string"?data.error:response.status===401?"Sign in again to view collector status.":"Collector status unavailable");
  if(!data||typeof data!=="object")throw Error("Collector status unavailable");
  return data as T;
}
const stamp=(value:string|null|undefined)=>{if(!value)return "—";const date=new Date(value.includes("T")?value:value.replace(" ","T")+"Z");return Number.isNaN(date.valueOf())?"—":date.toLocaleString()};
const defaultPollMs=30000;
function dashboardPollDelay(data:unknown){
  const seconds=data&&typeof data==="object"&&"refresh_seconds" in data?data.refresh_seconds:undefined;
  return typeof seconds==="number"&&Number.isSafeInteger(seconds)&&seconds>=30&&seconds<=300?seconds*1000:defaultPollMs;
}
function usePolling<T>(path:string){
  const [data,setData]=useState<T|null>(null),[error,setError]=useState(""),[sequence,refresh]=useState(0);
  useEffect(()=>{
    let active=true,timer:number|undefined,request:AbortController|undefined;
    setData(null);setError("");
    async function read(){
      if(!active||document.hidden||request)return;
      window.clearTimeout(timer);
      const current=new AbortController();
      request=current;
      let nextDelay=defaultPollMs;
      try{
        const next=await json<T>(path,{signal:current.signal});
        if(active&&request===current&&!document.hidden){setData(next);setError("");nextDelay=dashboardPollDelay(next);}
      }catch(error){
        if(active&&request===current&&!current.signal.aborted&&!document.hidden){
          setData(null);setError(error instanceof Error?error.message:"Collector status unavailable");
          nextDelay=defaultPollMs*2;
        }
      }finally{
        if(request===current){
          request=undefined;
          if(active&&!document.hidden)timer=window.setTimeout(read,nextDelay);
        }
      }
    }
    function stop(){
      window.clearTimeout(timer);
      const current=request;
      request=undefined;
      current?.abort();
    }
    function onVisibility(){if(document.hidden)stop();else void read();}
    document.addEventListener("visibilitychange",onVisibility);
    void read();
    return()=>{active=false;document.removeEventListener("visibilitychange",onVisibility);stop();};
  },[path,sequence]);
  return {data,error,refresh:()=>refresh(v=>v+1)};
}
// Collapse only the same verified device identity. Equal labels alone never establish ownership.
export function collectorEvidenceRows(profiles:CollectorProfile[]):CollectorProfile[]{
  const rows=new Map<string,CollectorProfile>();
  for(const profile of profiles){
    const key=profile.identity_key||profile.kind+":"+profile.id;
    const old=rows.get(key);
    if(!old){rows.set(key,{...profile,source_count:1});continue}
    // Separate independently controlled registrations remain visible.
    if(old.control_kind!==profile.control_kind||old.control_id!==profile.control_id){rows.set(key+":"+profile.kind+":"+profile.id,{...profile,source_count:1});continue}
    const recent=[old.last_ingest_at,profile.last_ingest_at].filter((s):s is string=>!!s).sort().at(-1)??null;
    rows.set(key,{...old,last_ingest_at:recent,source_count:(old.source_count??1)+1});
  }
  return [...rows.values()];
}
export async function confirmCollectorAction(action:{op:string;node:string;target:string;pop:number}){
  const send=<T,>(body:object)=>json<T>(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...action,...body})});
  const options=await send<{challenge:string;rpId:string;credentialId:string}>({phase:"challenge"});
  const assertion=await authenticateBrowserPasskey(options);
  return send<{id:string;enrollment?:string;enrollment_expires_at?:number;installer_sha256?:string;windows_installer_sha256?:string;download?:string}>({phase:"confirm",challenge:options.challenge,assertion});
}
type Props={setup?:ReactNode;backups?:ReactNode;backupUnavailable?:string;contextualLinks?:{ip:boolean;upstream:boolean};hiddenMenuPaths?:string[];deviceControls?:ReactNode;inspector?:ReactNode;canViewCatalog?:boolean;canViewWorkloads?:boolean;error?:string};
export default function CollectorHosts({setup,backups,backupUnavailable,contextualLinks,hiddenMenuPaths=[],deviceControls,inspector,canViewCatalog=false,canViewWorkloads=false,error}:Props){
  const {t}=useUiLanguage(),[search,setSearch]=useSearchParams();
  const selectedView=collectorView(search);
  const view=!canViewWorkloads&&isCollectorWorkloadView(selectedView)?"matrix":selectedView,scopeQuery=search.get("isp")??"all",suffix="?isp="+encodeURIComponent(scopeQuery);
  const board=usePolling<Board>(endpoint+suffix+(view==="matrix"?"&with=evidence":""));
  const profiles=board.data?.evidence??null;
  const evidenceUnavailable=view==="matrix"&&board.data?.evidence_status==="unavailable";
  const [node,setNode]=useState(""),[op,setOp]=useState(""),[target,setTarget]=useState("");
  const [name,setName]=useState(""),[pop,setPop]=useState(""),[pairing,setPairing]=useState(""),[day,setDay]=useState("");
  const [busy,setBusy]=useState(false),[message,setMessage]=useState("");
  const [installerOs,setInstallerOs]=useState("ubuntu");
  const [windowsReceiver,setWindowsReceiver]=useState(false);
  const [install,setInstall]=useState<{command:string;token:string;expiresAt:number}|null>(null),locked=useRef(false);
  useEffect(()=>{if(!install)return;const timer=window.setTimeout(()=>setInstall(null),Math.max(0,install.expiresAt-Date.now()));return()=>window.clearTimeout(timer)},[install]);
  useEffect(()=>{setNode("");setOp("");setTarget("");setInstall(null);setMessage("")},[scopeQuery]);
  const selected=board.data?.nodes.find(n=>n.id===node),metrics=parsed<Record<string,number>|null>(selected?.metrics,null);
  const currentEvidence=selected?.online?parsed<{service_health?:Record<string,NodeServiceState>;workload_inventory?:unknown;selected_storage?:unknown}|null>(selected.metrics,null):null;
  const serviceEvidence=currentEvidence?.service_health;
  const selectedStorage=reportedSelectedStorage(currentEvidence?.selected_storage);
  const chrProcess=serviceEvidence?.chr==="active"?reportedChrProcess(currentEvidence?.workload_inventory):null;
  const serviceState=(target:string)=>nodeServiceStates.find(state=>state===serviceEvidence?.[target])??"unknown";
  const serviceLabels:Record<NodeServiceState,string>={active:"Active",inactive:"Stopped",failed:"Failed",
    activating:"Starting",deactivating:"Stopping",reloading:"Reloading",maintenance:"Maintenance",unknown:"Not reported"};

  const caps=array(selected?.capabilities),installed=array(selected?.targets),control=board.data?.control;
  const scope=board.data?.scope,rows=collectorEvidenceRows(profiles?.profiles??[]),enabledNodes=board.data?.nodes.filter(n=>n.enabled)??[];
  const assignableNodes=enabledNodes.filter(n=>!!n.enrolled&&array(n.capabilities).includes("inspector-snmp-read"));
  const latest=rows.flatMap(p=>p.last_ingest_at?[p.last_ingest_at]:[]).sort().at(-1);
  const targets=(action:string)=>{
    if(["start","stop","restart"].includes(action))return nodeServices.filter(id=>installed.includes(id)).map(id=>({id,name:id}));
    if(action.startsWith("instance-"))return instanceProfiles.filter(id=>installed.includes(id)).map(id=>({id,name:id}));
    if(["ping","traceroute","port-check"].includes(action))return (board.data?.devices??[]).filter(d=>d.pop_id===selected?.pop_id).map(d=>({id:String(d.id),name:d.name}));
    return [{id:"host",name:"Host"}];
  };
  const serviceActions=["start","stop","restart"].filter(action=>caps.includes(action));
  const operations=hostOperations.filter(action=>action!=="deploy-now"&&!serviceActions.includes(action)&&caps.includes(action)&&targets(action).length>0);
  const viewOperations=operations.filter(action=>view==="backups"?action.startsWith("vault-"):view==="retention"?["rotate-logs","clean-cache"].includes(action):view==="inspector"?["ping","traceroute","port-check"].includes(action):view==="nodes"?action.startsWith("instance-"):view==="docker"?["instance-start","instance-stop"].includes(action):false);
  function href(next:CollectorView,controls?:string){const p=new URLSearchParams(search);p.set("view",next);p.delete("controls");if(controls)p.set("controls",controls);return "?"+p}
  async function mutate(body:Record<string,unknown>){
    if(locked.current)return;locked.current=true;setBusy(true);setMessage("");
    try{await json(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...body,isp:scope?.selected??scopeQuery})});setMessage("Collection settings saved.");board.refresh()}
    catch(error){setMessage(error instanceof Error?error.message:"Could not save collection settings.")}
    finally{locked.current=false;setBusy(false)}
  }
  function saveControl(changes:Partial<Pick<Control,"enabled"|"primary_node_id"|"backup_node_id"|"failover_enabled"|"offline_after_seconds">>){if(!control)return;const settings={enabled:control.enabled,primary_node_id:control.primary_node_id,backup_node_id:control.backup_node_id,failover_enabled:control.failover_enabled,offline_after_seconds:control.offline_after_seconds};void mutate({op:"collection-settings",expected:control.version,settings:{...settings,...changes}})}
  async function perform(operation: string, nodeId: string, value: string, popId = 0) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setMessage("");
    setInstall(null);
    const action = { op: operation, node: nodeId, target: value, pop: popId };
    try {
      const result=await confirmCollectorAction(action);
      if (result.download && /^[a-f0-9]{64}$/.test(result.download)) {
        const form = document.createElement("form"),
          ticket = document.createElement("input");
        form.method = "post";
        form.action = endpoint;
        ticket.type = "hidden";
        ticket.name = "ticket";
        ticket.value = result.download;
        form.appendChild(ticket);
        document.body.appendChild(form);
        form.submit();
        form.remove();
      } else if (
        result.enrollment &&
        result.installer_sha256 &&
        /^[a-f0-9]{64}$/.test(result.installer_sha256) &&
        /^[a-f0-9-]{36}$/.test(result.id)
      ) {
        const origin = window.location.origin;
        if (!/^https:\/\/[a-z0-9.-]+$/.test(origin)) throw Error("HTTPS installation origin required");
        const windows = installerOs === "windows";
        if (windows && !/^[a-f0-9]{64}$/.test(result.windows_installer_sha256 ?? "")) throw Error("Windows installer checksum unavailable");
        const windowsCommand = `$ErrorActionPreference = 'Stop'; $f = Join-Path $env:TEMP ([guid]::NewGuid().ToString() + '.ps1'); try { Invoke-WebRequest -UseBasicParsing -Uri '${origin}/downloads/collector-node.py?os=windows' -OutFile $f; if ((Get-FileHash -Algorithm SHA256 -LiteralPath $f).Hash -ne '${result.windows_installer_sha256}') { throw 'Installer checksum mismatch' }; powershell.exe -NoProfile -ExecutionPolicy Bypass -File $f -ErpOrigin '${origin}' -NodeId '${result.id}'${windowsReceiver?' -EnableLocalReceiver':''} } finally { Remove-Item -LiteralPath $f -ErrorAction SilentlyContinue }`;
        setInstall({
          token: result.enrollment,
          expiresAt: result.enrollment_expires_at??Date.now()+10*60_000,
          command: windows ? windowsCommand : `(set -eu; f=$(mktemp); trap 'rm -f -- "$f"' EXIT; curl -fsS '${origin}/downloads/collector-node.py' -o "$f"; printf '%s  %s\\n' '${result.installer_sha256}' "$f" | sha256sum -c -; sudo python3 -I "$f" --install '${origin}' '${result.id}')`,
        });
      } else
        setMessage(
          operation === "pair"
            ? "Oracle host paired"
            : operation === "revoke"
              ? "Node revoked"
              : "Action queued",
        );
      board.refresh();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Action failed");
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  const hostSelector=<label className="cw-field" data-field-key="collector-selected-node">{t("Host")}
    <select value={node} onChange={e=>{setNode(e.target.value);setOp("");setTarget("")}}><option value="">{t("Select host")}</option>{enabledNodes.map(n=><option key={n.id} value={n.id}>{n.name}</option>)}</select></label>;
  const canSubmitMaintenance=!!selected?.online&&!busy&&viewOperations.some(action=>action===op)&&validAction(op,target)&&targets(op).some(item=>item.id===target);
  const maintenance=selected&&!!selected.online&&viewOperations.length>0?<form className="cw-form" data-section-key="collector-maintenance" onSubmit={e=>{e.preventDefault();if(canSubmitMaintenance)void perform(op,node,target)}}>
    <label className="cw-field">{t("Operation")}<select required value={viewOperations.includes(op as typeof viewOperations[number])?op:""} onChange={e=>{setOp(e.target.value);setTarget(targets(e.target.value)[0]?.id??"")}}><option value="">{t("Select action")}</option>{viewOperations.map(action=><option key={action} value={action}>{t(action)}</option>)}</select></label>
    <label className="cw-field">{t("Target")}<select required value={target} onChange={e=>setTarget(e.target.value)}><option value="">{t("Select target")}</option>{targets(op).map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
    <button className="cw-primary" disabled={!canSubmitMaintenance}>{t("Verify passkey and run")}</button>
  </form>:selected&&!selected.online?<p className="cw-note">{t("This host has no current heartbeat. Remote controls become available when it reconnects.")}</p>:null;
  const actions=(board.data?.actions??[]).filter(a=>!node||a.node_id===node);
  return <main className="collector-workspace" data-section-key="ubuntu-collector">
    <header className="cw-header"><div><p className="cw-eyebrow">{t("Network settings")}</p><h1>{t("Collector Management")}</h1><p>{t("Polling, host management, backups and collection evidence in one workspace.")}</p></div>
      <div className="cw-header-tools"><label className="cw-field" data-field-key="collector-isp-scope">{t("ISP scope")}<select aria-label={t("ISP scope")} value={scopeQuery} disabled={!scope} onChange={e=>{const p=new URLSearchParams(search);p.set("isp",e.target.value);setSearch(p)}}>
        <option value="all">{t("All authorized ISPs")}</option>{scope?.options.map(option=><option key={option.id} value={option.id}>{option.label}</option>)}</select></label>
        <button type="button" className="cw-primary" data-menu-key="collector-refresh" onClick={()=>{board.refresh()}}>{t("Refresh status")}</button></div>
    </header>
    {scope&&!scope.multiTenant&&<p className="cw-scope" data-section-key="collector-scope-note">{t("Showing the authorized ISP in this installation.")} <strong>{scope.options.find(option=>option.id===scope.selected)?.label??scope.selected}</strong></p>}
    {view==="matrix"&&<><nav className="ref-collector-tabs" aria-label={t("Collector management")}><Link aria-current="page" to={href("matrix")}>{t("Collectors")}</Link><Link to={href("inspector")}>{t("Devices")}</Link><Link to={href("alerts")}>{t("Alerts")}</Link><Link to={href("nodes")}>{t("Settings")}</Link></nav><div className="ref-network-kpis" data-section-key="collector-summary"><MetricTile icon="server" label={t("Total collectors")} value={board.data?.nodes.length??"—"}/><MetricTile icon="online" tone="green" label={t("Online")} value={board.data?.nodes.filter(n=>n.enabled&&n.online).length??"—"}/><MetricTile icon="offline" tone="red" label={t("Offline")} value={board.data?.nodes.filter(n=>n.enabled&&n.last_seen_at&&!n.online).length??"—"}/><MetricTile icon="network" tone="purple" label={t("Devices")} value={board.data?.devices.length??"—"}/></div></>}
    <details className="ref-collector-evidence" open={view!=="matrix"||undefined}><summary>{t("Polling summary")}</summary>
    <div className="cw-stats" data-section-key="collector-polling-summary">
      {[
        ["isps","Authorized ISPs",scope?String(scope.options.length):"—","Verified installation scope"],
        ["polling","Collection ON",profiles?String(rows.filter(p=>p.collection_active).length):"—","Enabled profiles in this scope"],
        ["nodes","Online nodes",board.data?String(board.data.health?.online??board.data.nodes.filter(n=>n.enabled&&n.online).length):"—","Based on accepted heartbeats"],
        ["ingest","Last accepted ingest",latest?stamp(latest):profiles?t("No accepted sample"):"—","Collection setting is separate from received data"],
      ].map(([key,label,value,note])=><section className={"cw-stat cw-stat-"+key} data-section-key={"collector-summary-"+key} key={key}><span>{t(label)}</span><strong>{value}</strong><small>{t(note)}</small></section>)}
    </div>
    </details>
    {view==="matrix"&&!!board.data?.nodes.length&&<section className="ref-collector-inventory" aria-label={t("Collectors")}>{board.data.nodes.map(n=><article className="ref-collector-card" key={n.id}><header><span className="ref-device-symbol"><ReferenceIcon name="server"/></span><div><h3>{n.name}</h3><small>{n.id===control?.primary_node_id?t("Primary"):n.id===control?.backup_node_id?t("Backup"):t("Collector")}</small></div><span className="cw-pill" data-state={!n.enabled?"paused":n.online?"online":"pending"}>{t(!n.enabled?"Revoked":n.online?"Online":n.last_seen_at?"Offline":"Awaiting heartbeat")}</span></header><CollectorHeartbeatCard key={scopeQuery+"/"+n.id} host={n}/><p>{t("Last heartbeat")} · <time>{stamp(n.last_seen_at)}</time></p><footer className="ref-compact-actions"><button type="button" onClick={()=>board.refresh()}>{t("Refresh")}</button><Link to={href("nodes")} onClick={()=>{setNode(n.id);setOp("");setTarget("")}}>{t("Details")}</Link></footer></article>)}</section>}
    <div className="cw-layout"><aside className="cw-rail" data-section-key="collector-navigation"><nav aria-label={t("Collector workspace")}>
      {sections.filter(([key])=>!isCollectorWorkloadView(key)||(canViewWorkloads&&!hiddenMenuPaths.includes("/network/collector/ubuntu?view="+key))).map(([key,label])=><Link key={key} to={href(key)} data-menu-key={"collector-view-"+key} aria-current={view===key?"page":undefined}><span className="cw-nav-mark" aria-hidden="true">{key==="matrix"?"▦":key==="nodes"?"◉":key==="onboarding"?"＋":key==="backups"?"↺":key==="alerts"?"◇":key==="retention"?"◷":"⌕"}</span>{t(label)}</Link>)}
    </nav>{canViewCatalog&&<Link className="cw-catalog" to="/network/collector" data-menu-key="collector-vendor-profiles">{t("Vendor MIB & device profiles")} <span aria-hidden="true">↗</span></Link>}</aside>
    <div className="cw-main"><header className="cw-section-title"><h2>{t(sections.find(s=>s[0]===view)![1])}</h2><p>{t(sections.find(s=>s[0]===view)![2])}</p></header>
      {(error||board.error||evidenceUnavailable)&&<div className="cw-notice cw-error" role="alert">{t(error||board.error||"Collector evidence is unavailable. Host status is listed separately.")}</div>}
      {message&&<p className="cw-notice" role="status">{t(message)}</p>}
      {!board.data&&!board.error&&<p className="cw-note" role="status">{t("Loading collector status…")}</p>}
      {view==="matrix"&&<>
        <CollectorTelemetry />
        {contextualLinks?.ip&&!hiddenMenuPaths.includes("/network/ip-management")&&<div className="cw-actions"><Link to="/network/ip-management" data-menu-key="collector-ip-management">{t("IP management")}</Link></div>}
        {control&&scope&&<section className="cw-panel" data-section-key="collector-isp-polling"><div className="cw-panel-heading"><div><h3>{scope.options.find(option=>option.id===scope.selected)?.label??scope.selected}</h3><p>{t("Pause or resume polling while preserving each device’s saved settings.")}</p></div>
          <button type="button" role="switch" aria-checked={control.enabled} aria-label={t("ISP polling")} className="cw-toggle" data-menu-key="collector-master-polling" disabled={busy} onClick={()=>saveControl({enabled:!control.enabled})}><span/>{t(control.enabled?"ON":"OFF")}</button></div>
          {!control.enabled&&<p className="cw-note">{t("ISP polling is paused. Device preferences and previously accepted samples remain saved.")}</p>}</section>}
        <section className="cw-panel" data-section-key="collector-ingest-status"><div className="cw-panel-heading"><h3>{t("Device polling matrix")}</h3><Link to={href("inspector","devices")}>{t("Device settings & commands")} ↗</Link></div>
          <div className="cw-table-scroll"><table><thead><tr>{["Device / profile","Collection setting","Last accepted ingest","Actions"].map(label=><th key={label}>{t(label)}</th>)}</tr></thead><tbody>
            {rows.map(p=><tr key={(p.identity_key??p.kind)+":"+p.id} data-device-key={p.identity_key??p.kind+":"+p.id}><td><strong>{p.router_name||p.name}</strong><small>{t(p.kind)}{p.agent_name&&p.agent_name!==(p.router_name||p.name)?" · "+p.agent_name:p.router_name&&p.name!==p.router_name?" · "+p.name:""}{(p.source_count??1)>1?" · "+p.source_count+" "+t("sources"):""}</small></td>
              <td><span className="cw-pill" data-state={p.collection_active?"online":"paused"}>{t(p.collection_active?"ON":"OFF")}</span>{p.configured_enabled&&!p.collection_active&&<small>{t(control?.enabled===false?"ISP paused":"Awaiting enabled registration or collection features")}</small>}</td>
              <td><time>{p.last_ingest_at?stamp(p.last_ingest_at):t("No accepted sample")}</time></td><td><div className="cw-row-actions">
                {p.can_toggle&&p.control_kind&&p.control_id!==undefined&&<button type="button" role="switch" aria-label={t("Collection for")+" "+(p.router_name||p.name)} aria-checked={!!p.configured_enabled} data-menu-key={"collector-device-toggle-"+p.control_kind} className="cw-toggle cw-toggle-small" disabled={busy} onClick={()=>void mutate({op:"collection-device",kind:p.control_kind,id:p.control_id,enabled:!p.configured_enabled,expected:p.control_version??null})}><span/>{t(p.configured_enabled?"ON":"OFF")}</button>}
                {localHref(p.edit_href)&&<Link to={p.edit_href!} data-menu-key="collector-device-edit">{t("Edit")}</Link>}
              </div></td></tr>)}
          </tbody></table></div>{profiles&&!rows.length&&<p className="cw-empty">{t("No devices or collector profiles in this scope.")}</p>}
        </section>
      </>}
      {view==="nodes"&&<>
        <CollectorReceiverOrigins/>
        {contextualLinks?.upstream&&!hiddenMenuPaths.includes("/settings/upstream-failover")&&<div className="cw-actions"><Link to="/settings/upstream-failover" data-menu-key="collector-upstream-failover">{t("Upstream failover settings")}</Link></div>}
        <section className="cw-panel" data-section-key="collector-host-management"><div className="cw-panel-heading"><h3>{t("VPS nodes")}</h3><Link to={href("onboarding")}>{t("Enroll node")} ＋</Link></div>
          {board.data?.nodes.length?<div className="cw-table-scroll"><table><thead><tr>{["Node name","Status","Last heartbeat","Collector version","Host health"].map(label=><th key={label}>{t(label)}</th>)}</tr></thead><tbody>{board.data.nodes.map(n=><tr key={n.id} data-collector-node={n.id}><td><button type="button" className="cw-text-button" onClick={()=>{setNode(n.id);setOp("");setTarget("")}}>{n.name}</button><small>{n.id===control?.primary_node_id?t("Primary"):n.id===control?.backup_node_id?t("Backup"):t("Node")}</small></td><td><span className="cw-pill" data-state={!n.enabled?"paused":n.online?"online":"pending"}>{t(!n.enabled?"Revoked":n.online?"Online":n.last_seen_at?"Offline":"Awaiting heartbeat")}</span></td><td data-label={t("Last heartbeat")}>{stamp(n.last_seen_at)}</td><td data-label={t("Collector version")}><code title={n.version??undefined}>{n.version?.slice(0,12)??"—"}</code></td><td className="cw-node-metrics"><CollectorHeartbeatCard key={scopeQuery+"/"+n.id} host={n}/></td></tr>)}</tbody></table></div>:board.data&&<div className="cw-empty"><h3>{t("No collector node is enrolled")}</h3><p>{t("Create an enrollment token, complete installation, then verify the first heartbeat.")}</p><Link to={href("onboarding")}>{t("Open onboarding")} →</Link></div>}
        </section>
        {control&&<section className="cw-panel" data-section-key="collector-failover"><h3>{t("Node preferences & failover")}</h3><p className="cw-note">{t("Choose enrolled, read-capable primary and backup nodes in the same POP. A saved preference is separate from a current heartbeat.")}</p>
          <p className="cw-note" data-section-key="collector-selected-read-node">{t("Selected polling node")}: <strong>{board.data?.nodes.find(n=>n.id===control.selected_node_id)?.name??t("No eligible online node")}</strong></p>
          {control.automatic_handover_available&&control.handover_scope==="same_pop_read_only_snmp"&&<p className="cw-note">{t("Automatic failover covers read-only SNMP polling within the selected POP.")}</p>}
          {control.automatic_handover_available===false&&<p className="cw-note" data-section-key="collector-failover-capability">{t("Node preference is available. Automatic device handover is not active for this installation.")}</p>}
          <form className="cw-form" key={control.version??"initial"} onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);saveControl({primary_node_id:String(f.get("primary")||"")||null,backup_node_id:String(f.get("backup")||"")||null,failover_enabled:f.get("failover")==="on",offline_after_seconds:Number(f.get("offline_after_seconds"))})}}>
            {[["primary","Primary node",control.primary_node_id],["backup","Backup node",control.backup_node_id]].map(([key,label,value])=><label className="cw-field" key={key} data-field-key={"collector-"+key}>{t(label!)}<select name={key!} defaultValue={value??""}><option value="">{t("Not assigned")}</option>{assignableNodes.map(n=><option key={n.id} value={n.id}>{n.name} · {board.data?.pops.find(p=>p.id===n.pop_id)?.name??t("POP")+" "+n.pop_id}</option>)}</select></label>)}
            <label className="cw-field" data-field-key="collector-offline-threshold">{t("Offline threshold (seconds)")}<input name="offline_after_seconds" type="number" min={60} max={3600} required defaultValue={control.offline_after_seconds}/></label>
            <label className="cw-check" data-field-key="collector-failover-enabled"><input name="failover" type="checkbox" defaultChecked={control.failover_enabled}/>{t(control.automatic_handover_available?"Automatic SNMP polling failover":"Prefer backup when primary is unavailable")}</label>
            <button className="cw-primary" disabled={busy}>{t("Save node preferences")}</button>
          </form></section>}
        {board.data&&<section className="cw-panel" data-section-key="collector-node-services"><h3>{t("Host health & services")}</h3>{hostSelector}
          {selected&&<><p className="cw-note">{t(selected.online?"Online":selected.last_seen_at?"Offline":"Awaiting heartbeat")} · {stamp(selected.last_seen_at)}</p>{selected.os_name&&<p>{selected.os_name} {selected.os_version}</p>}<dl className="cw-health">{[["CPU","cpu_percent"],["RAM","ram_percent"],["Root disk","disk_percent"],["Uptime (seconds)","uptime_seconds"]].map(([label,key])=><div key={key}><dt>{t(label)}</dt><dd>{metrics&&Number.isFinite(metrics[key])?metrics[key].toLocaleString()+(key.endsWith("percent")?"%":""):t("Unavailable")}</dd></div>)}</dl><p className="cw-note" data-field-key="collector-selected-storage">{t("Selected storage")}: {selectedStorage
              ?<>{new Intl.NumberFormat().format(selectedStorage.used_bytes)} / {new Intl.NumberFormat().format(selectedStorage.total_bytes)} {t("bytes used")} · {t({cap:"90% cap reached",warning:"Above 85% warning threshold",normal:"Below warning threshold"}[selectedStoragePressure(selectedStorage.used_bytes,selectedStorage.total_bytes)])}
              {selectedStorage.cleanup&&<> · {t("Recent cleanup reported")}: {selectedStorage.cleanup.removed_files} {t("managed log files")}</>}</>
              :t("Not reported")}</p>
            {nodeServices.filter(service=>installed.includes(service)).map(service=><fieldset className="cw-service" key={service}><legend>{t({chr:"MikroTik CHR",collector:"Ubuntu collector service","messaging-bridge":"WhatsApp / SMS bridge"}[service])}</legend>
              <span className="cw-pill" data-field-key={`collector-service-state-${service}`} data-state={serviceState(service)==="active"?"online":"pending"}>{t(serviceLabels[serviceState(service)])}</span>
              {service==="chr"&&<p className="cw-note">{t("Service status only. Guest login and hardware acceleration are not verified here.")}</p>}
              {!!selected.online&&serviceActions.map(action=><button type="button" key={action} disabled={busy} onClick={()=>void perform(action,node,service)}>{t(action[0].toUpperCase()+action.slice(1))}</button>)}</fieldset>)}
            {!!selected.online&&instanceProfiles.some(profile=>installed.includes(profile))&&<section aria-label={t("Approved Docker templates")}>
              <h4>{t("Approved Docker templates")}</h4>
              <p className="cw-note">{t("Reported template availability is not container running status.")}</p>
              <ul>{instanceProfiles.filter(profile=>installed.includes(profile)).map(profile=><li key={profile}>{t(profile)}</li>)}</ul>
            </section>}
            {maintenance}<details className="cw-advanced"><summary>{t("Node access")}</summary><p>{t("Revoking this node prevents further authenticated host operations.")}</p><button type="button" disabled={busy} onClick={()=>void perform("revoke",node,"host")}>{t("Revoke Access")}</button></details>
          </>}
        </section>}
      </>}
      {isCollectorWorkloadView(view)&&<section className="cw-panel" data-section-key={"collector-workload-"+view}>
        <h3>{t(view==="vms"?"MikroTik CHR service":"Approved Docker templates")}</h3>
        {hostSelector}
        {!selected?<p>{t("Select an enrolled host to review its reported workload evidence.")}</p>:<>
          <p className="cw-note">{t(selected.online?"Online":selected.last_seen_at?"Offline":"Awaiting heartbeat")} · <time>{stamp(selected.last_seen_at)}</time></p>
          {view==="vms"?selected.online&&installed.includes("chr")
            ?<p>{t("Observed host service")}: <strong data-field-key="collector-vm-service-state">{t(serviceLabels[serviceState("chr")])}</strong></p>
            :<p>{t("Current CHR service status is unavailable for this host.")}</p>
            :selected.online&&instanceProfiles.some(profile=>installed.includes(profile))
              ?<ul className="cw-list">{instanceProfiles.filter(profile=>installed.includes(profile)).map(profile=><li key={profile}>{t(profile)}</li>)}</ul>
              :<p>{t("No approved Docker template was reported by this host.")}</p>}
        </>}
        {view==="vms"&&selected&&<p data-field-key="collector-vm-process">{selected.online&&chrProcess
          ?<>{t("QEMU host process observed")} · <code>{chrProcess.architecture}</code></>
          :t("No current QEMU process evidence.")}</p>}
        <p className="cw-note">{t(view==="vms"
          ?"A host service heartbeat does not verify guest login, hardware acceleration, VM inventory or hypervisor availability."
          :"A reported template does not prove a container exists or is running. Docker inventory is not available through this Collector view.")}</p>
        {view==="docker"&&selected&&maintenance&&<><p className="cw-note">{t("Start or stop an existing approved slot through the passkey-protected queue. A queued request does not prove the container is running.")}</p>{maintenance}</>}
        {!hiddenMenuPaths.includes("/settings/server-console")&&<p><Link data-menu-key={"collector-workload-console-"+view} to="/settings/server-console">{t("Open Server Web Console settings")}</Link></p>}
        <p className="cw-note">{t("Console access and modules are verified independently for each configured destination. This link does not sign you in or attest any workload.")}</p>
      </section>}
      {view==="onboarding"&&<>
        {setup&&<section className="cw-panel" data-section-key="collector-existing-host">{setup}</section>}
        <section className="cw-panel" data-section-key="collector-enrollment">{board.data&&<dl className="cw-health" data-section-key="collector-provisioning-state"><div><dt>{t("ISP collection preference")}</dt><dd>{control?t(control.enabled?"ON":"OFF"):t("Unavailable")}</dd></div><div><dt>{t("Enrolled hosts")}</dt><dd>{board.data.health?.enrolled??t("Not reported")}</dd></div><div><dt>{t("Current heartbeats")}</dt><dd>{board.data.health?.online??t("Not reported")}</dd></div><div><dt>{t("Provisioning")}</dt><dd>{t(board.data.health?.enrollment_required?"Enrollment required":"Review host evidence")}</dd></div></dl>}<h3>{t("Add or pair a VPS node")}</h3><p className="cw-note">{t("Enrollment remains pending until the node authenticates and sends its first heartbeat.")}</p>
          {board.data&&<form className="cw-form" onSubmit={e=>{e.preventDefault();void perform(pairing?"pair":"enroll",pairing.trim(),name.trim(),Number(pop))}}>
            {!pairing&&<label className="cw-field">{t("Host operating system")}<select value={installerOs} onChange={e=>{setInstallerOs(e.target.value);setInstall(null)}}>
              <option value="ubuntu">{t("Ubuntu · systemd")}</option>
              <option value="linux-experimental">{t("Other Linux · Experimental / Unverified")}</option>
              <option value="windows">{t("Windows Server / 10 / 11 · Preview")}</option>
            </select></label>}
            {installerOs==="windows"&&!pairing&&<p role="status">{t("Run the installer in Windows PowerShell as Administrator. Windows verifies enrollment and heartbeat. Live reboot verification is pending.")}</p>}
            {installerOs==="windows"&&!pairing&&<label className="cw-check" data-field-key="collector-windows-local-receiver">
              <input type="checkbox" checked={windowsReceiver} onChange={e=>{setWindowsReceiver(e.target.checked);setInstall(null)}} />
              {t("Enable local telemetry receiver (machine-wide Python 3.11+ required)")}
            </label>}
            {installerOs==="linux-experimental"&&!pairing&&<p role="status">{t("This installer requires systemd, Python 3 and polkit. Compatibility on non-Ubuntu hosts is unverified.")}</p>}
            <label className="cw-field">{t("Node name")}<input name="node_name" required maxLength={64} value={name} onChange={e=>setName(e.target.value)}/></label>
            <label className="cw-field">{t("POP")}<select name="pop" required value={pop} onChange={e=>setPop(e.target.value)}><option value="">{t("Select POP")}</option>{board.data.pops.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
            <label className="cw-field cw-wide">{t("Installed Oracle host pairing ID (optional)")}<input name="pairing" value={pairing} maxLength={101} pattern="[a-f0-9\-]{36}\.[a-f0-9]{64}" onChange={e=>setPairing(e.target.value)}/></label>
            <button disabled={busy||!board.data.pops.length} className="cw-primary">{t(pairing?"Pair installed host":"Create enrollment token")}</button>
            {!board.data.pops.length&&<p className="cw-note">{t("An active authorized POP is required before enrolling a node.")}</p>}
          </form>}
          {install&&<aside className="cw-install"><p>{t("Run once in the host terminal and enter the single-use token at the hidden prompt.")} · {t("Expires")} {stamp(new Date(install.expiresAt).toISOString())}</p><pre>{install.command}</pre><label className="cw-field">{t("Enrollment token")}<input readOnly type="password" autoComplete="off" value={install.token}/></label><div className="cw-actions"><button type="button" onClick={()=>void navigator.clipboard.writeText(install.token).catch(()=>setMessage("Select and copy the enrollment token"))}>{t("Copy token")}</button><button type="button" onClick={()=>setInstall(null)}>{t("Dismiss")}</button></div></aside>}
        </section>
        <section className="cw-panel"><CollectorSetupGuide pops={board.data?.pops??[]} enroll={(name,pop)=>confirmCollectorAction({op:"enroll",node:"",target:name,pop})}/></section>
      </>}
      {view==="backups"&&<>
        {backupUnavailable&&<section className="cw-panel" data-section-key="collector-backup-readiness"><h3>{t("Backup readiness")}</h3><p role="status">{t(backupUnavailable)}</p></section>}
        {backups&&<section data-section-key="collector-network-backups">{backups}</section>}
        <section className="cw-panel" data-section-key="collector-backup-recovery"><h3>{t("Backup & recovery")}</h3><p className="cw-note">{t("Review backup schedules and restore evidence before choosing a recovery action.")}</p><div className="cw-actions"><Link to={localHref(board.data?.settings_links?.backup)??"/backup-settings"}>{t("Backup settings & restore")}</Link><Link to="/network/devices">{t("All Devices Backup")}</Link></div>
          {board.data?.vaultDownloads&&<form className="cw-form" onSubmit={e=>{e.preventDefault();void perform("vault-download","",day)}}><label className="cw-field">{t("Backup date (UTC)")}<input type="date" required value={day} onChange={e=>setDay(e.target.value)}/></label><button disabled={busy} className="cw-primary">{t("Download encrypted SQL backup")}</button></form>}
        </section><section className="cw-panel"><h3>{t("Offline vault operations")}</h3>{hostSelector}{maintenance}{!selected&&<p className="cw-note">{t("Select a connected host to see supported backup and isolated restore-drill actions.")}</p>}</section>
      </>}
      {view==="alerts"&&<>
        {board.data&&<><CollectorHostAlerts isp={board.data.scope?.selected}/><CollectorAlerts pops={board.data.pops}/></>}
        <section className="cw-panel" data-section-key="collector-offline-alerts"><h3>{t("Offline notification channels")}</h3>
        <p>{t("Channels use this installation’s configured notification services. An enabled channel is separate from successful delivery.")}</p>
        <div className="cw-actions"><Link to={localHref(board.data?.settings_links?.alerts)??"/network/nms"}>{t("Offline alert settings")}</Link><Link to={localHref(board.data?.settings_links?.notifications)??"/settings/sms-management"}>{t("Notification gateway settings")}</Link></div>
        <p className="cw-note">{t("Review configured destinations and delivery receipts in the existing settings.")}</p>
        <h3>{t("Bridge hosts")}</h3>{board.data?.nodes.filter(n=>array(n.targets).includes("messaging-bridge")).length?<ul className="cw-list">{board.data.nodes.filter(n=>array(n.targets).includes("messaging-bridge")).map(n=><li key={n.id}><strong>{n.name}</strong><span className="cw-pill" data-state={n.enabled&&n.online?"online":"pending"}>{t(n.enabled&&n.online?"Online":"Awaiting heartbeat")}</span><time>{stamp(n.last_seen_at)}</time></li>)}</ul>:<p className="cw-empty">{t("No messaging bridge has reported its capability in this scope.")}</p>}
      </section></>}
      {view==="retention"&&<>
        <CollectorReceiverRetention />
        {board.data&&<CollectorRetention/>}
        <section className="cw-panel" data-section-key="collector-retention"><h3>{t("Retention & storage policy")}</h3><p>{t("Manage retention through the existing storage and backup policy. Customer, billing and payment records are preserved.")}</p><div className="cw-actions"><Link to={localHref(board.data?.settings_links?.retention)??"/storage-governance"}>{t("Storage & retention policy")}</Link><Link to="/backup-settings">{t("Archive retention settings")}</Link></div></section>
        <section className="cw-panel"><h3>{t("Host cleanup")}</h3><p className="cw-note">{t("Only the host’s advertised log-rotation and cache-cleanup operations are available.")}</p>{hostSelector}{maintenance}</section>
      </>}
      {view==="inspector"&&<>
        <section className="cw-panel" data-section-key="collector-device-controls"><div className="cw-actions"><Link to={href("inspector","devices")} aria-current={search.get("controls")==="devices"?"page":undefined}>{t("Device settings & commands")}</Link><Link to={href("inspector","inspector")} aria-current={search.get("controls")!=="devices"?"page":undefined}>{t("Live Inspector & Controls")}</Link></div>
          {deviceControls??inspector??<p className="cw-note">{t("Open the device inspector to see authorized device controls.")}</p>}
        </section>
        <section className="cw-panel" data-section-key="collector-diagnostics"><h3>{t("Host diagnostics")}</h3>{hostSelector}{maintenance}</section>
        <section className="cw-panel" data-section-key="collector-action-log"><h3>{t("Action receipts")}</h3>{actions.length?<ol className="cw-list">{actions.map(action=><li key={action.id}><div><strong>{t(action.operation)}</strong> <span className="cw-pill" data-state={action.status==="passed"?"online":"pending"}>{t(action.status)}</span></div>{action.result&&<pre>{action.result}</pre>}</li>)}</ol>:<p className="cw-empty">{t("No recorded host actions in this scope.")}</p>}</section>
        {selected&&(caps.includes("deploy-now")||board.data?.releases?.some(entry=>entry.node_id===node))&&<section className="cw-panel" data-section-key="collector-oracle-deployment"><h3>{t("Auto-Deploy")}</h3>{!!selected.online&&caps.includes("deploy-now")&&<button type="button" disabled={busy} onClick={()=>void perform("deploy-now",node,"host")}>{t("Deploy Now")}</button>}<ol className="cw-list">{board.data?.releases?.filter(entry=>entry.node_id===node).map(({event},index)=>{const [,time,sha,stage,outcome,check]=event.split(" ");return <li key={index}><time>{stamp(time)}</time> · <code>{sha?.slice(0,9)}</code> · {t(stage??"")} · <strong>{t(outcome??"")}</strong>{check&&<> · {check}</>}</li>})}</ol></section>}
        {board.data?.reports&&<section className="cw-panel" data-section-key="collector-report-links"><h3>{t("Reports & exports")}</h3><div className="cw-actions">{localHref(board.data.reports.btrc_href)&&<Link to={board.data.reports.btrc_href!}>{t("BTRC reports")}</Link>}{localHref(board.data.reports.dis_href)&&<a href={board.data.reports.dis_href!}>{t("DIS export")}</a>}</div></section>}
      </>}
    </div></div>
  </main>;
}

type AlertEvent={id:number;device_name?:string;message:string;severity:string;detected_at:string;delivery_status?:string;resolved_at?:string|null};
function CollectorAlerts({pops}:{pops:Named[]}){
  const {t}=useUiLanguage(),state=usePolling<{alerts:AlertEvent[];permissions:{manageAlerts:boolean}}>("/api/nms");
  const [channel,setChannel]=useState("generic"),[busy,setBusy]=useState(false),[notice,setNotice]=useState("");
  const saving=useRef(false);
  async function save(event:React.FormEvent<HTMLFormElement>){
    event.preventDefault();if(saving.current)return;saving.current=true;setBusy(true);setNotice("");const form=event.currentTarget,f=new FormData(form);
    try{await json("/api/nms",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation:"save_alert_rule",rule_type:"device_down",threshold:Number(f.get("threshold")),webhook_kind:channel,webhook_url:String(f.get("webhook_url")||"").trim()||null,branch_id:null,pop_id:Number(f.get("pop_id"))||null})});setNotice("Offline alert rule saved. Delivery is reported separately.");form.reset();setChannel("generic");state.refresh()}
    catch(error){setNotice(error instanceof Error?error.message:"Could not save the alert rule.")}
    finally{saving.current=false;setBusy(false)}
  }
  return <section className="cw-panel" data-section-key="collector-alert-rules"><h3>{t("Device offline alerts")}</h3>
    <p className="cw-note">{t("Use the existing network alert engine for device and telemetry outages. Host enrollment remains separate from notification delivery.")}</p>
    {state.error&&<p role="alert">{t(state.error)}</p>}
    {state.data?.permissions.manageAlerts&&<form className="cw-form" onSubmit={save}>
      <label className="cw-field" data-field-key="collector-alert-channel">{t("Channel")}<select name="channel" value={channel} onChange={e=>setChannel(e.target.value)}><option value="generic">{t("Dashboard / configured webhook")}</option><option value="telegram">Telegram</option><option value="whatsapp">WhatsApp</option></select></label>
      <label className="cw-field" data-field-key="collector-alert-threshold">{t("Offline threshold (minutes)")}<input name="threshold" type="number" min={1} max={1440} defaultValue={3} required/></label>
      <label className="cw-field" data-field-key="collector-alert-pop">{t("POP scope")}<select name="pop_id"><option value="">{t("All authorized POPs")}</option>{pops.map(pop=><option key={pop.id} value={pop.id}>{pop.name}</option>)}</select></label>
      <label className="cw-field" data-field-key="collector-alert-endpoint">{t("Configured HTTPS webhook")}<input name="webhook_url" type="password" autoComplete="new-password" maxLength={500} required={channel!=="generic"}/></label>
      <button className="cw-primary" disabled={busy}>{t("Save offline alert rule")}</button><small className="cw-note">{t("Leave the webhook empty for dashboard-only alerts.")}</small>
    </form>}
    {notice&&<p role="status" className="cw-notice">{t(notice)}</p>}
    <h3 className="cw-subheading">{t("Recent alert and delivery evidence")}</h3>
    {state.data?.alerts.length?<div className="cw-table-scroll"><table><thead><tr>{["Device / alert","Detected","Delivery","State"].map(label=><th key={label}>{t(label)}</th>)}</tr></thead><tbody>{state.data.alerts.map(alert=><tr key={alert.id}><td><strong>{alert.device_name??t("Network")}</strong><small>{alert.message}</small></td><td>{stamp(alert.detected_at)}</td><td>{t(alert.delivery_status??"Not reported")}</td><td>{t(alert.resolved_at?"Resolved":alert.severity)}</td></tr>)}</tbody></table></div>:state.data&&<p className="cw-empty">{t("No alert events recorded yet.")}</p>}
  </section>;
}
function CollectorReceiverOrigins() {
  const {t} = useUiLanguage();
  const originsEndpoint = endpoint + "?origins=receiver";
  const state = usePolling<{pairs: {id:string; primary:string; standby:string}[]; selected:string}>(originsEndpoint);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  if (!state.data?.pairs?.length) return null;
  return <section className="cw-panel" data-section-key="collector-receiver-origins">
    <h3>{t("Receiver origins")}</h3>
    <form className="cw-form" key={state.data.selected} onSubmit={async event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      setSaving(true);
      setNotice("");
      try {
        await json(originsEndpoint, {method:"POST", body:form});
        state.refresh();
        setNotice(t("Receiver origins saved."));
      } catch {
        setNotice(t("Could not save receiver origins."));
      } finally {
        setSaving(false);
      }
    }}>
      <label className="cw-field" data-field-key="collector-receiver-pair">{t("Primary and standby receiver pair")}
        <select name="pair" defaultValue={state.data.selected}>
          <option value="">{t("Deployment defaults")}</option>
          {state.data.pairs.map(pair => <option key={pair.id} value={pair.id}>{pair.primary} / {pair.standby}</option>)}
        </select>
      </label>
      <button className="cw-primary" disabled={saving}>{t("Save receiver origins")}</button>
      {notice&&<p role="status">{notice}</p>}
    </form>
  </section>;
}

type DiskSettings=ArchivePolicy&{log_module_enabled:number;local_btrc_disk_log_enabled:number;max_local_log_gb:number;retention_days:number;auto_purge_enabled:number;alert_on_server_offline:number};
type LogSettings={settings:DiskSettings;servers:{id:string;server_name:string;status:string;config_version:number;applied_config_version:number;last_heartbeat_at:string|null}[]};
function CollectorRetention(){
  const {t}=useUiLanguage(),state=usePolling<LogSettings>("/api/dnsb-collectors?suite=logs"),[notice,setNotice]=useState("");
  return <section className="cw-panel" data-section-key="collector-disk-retention"><h3>{t("Local log retention & auto-cleanup")}</h3>
    {state.error&&<p role="alert">{t(state.error)}</p>}
    {notice&&<p role="status" className="cw-notice">{t(notice)}</p>}
    {state.data&&<><CollectorDiskForm key={JSON.stringify(state.data.settings)} initial={state.data.settings} saved={()=>{setNotice("Retention settings saved. Check the host’s applied revision before treating them as active.");state.refresh()}}/>
      <h3 className="cw-subheading">{t("Host configuration evidence")}</h3>{state.data.servers.length?<div className="cw-table-scroll"><table><thead><tr>{["Server","Status","Applied / requested revision","Last heartbeat"].map(label=><th key={label}>{t(label)}</th>)}</tr></thead><tbody>{state.data.servers.map(server=><tr key={server.id}><td>{server.server_name}</td><td>{t(server.status)}</td><td>{server.applied_config_version} / {server.config_version}</td><td>{stamp(server.last_heartbeat_at)}</td></tr>)}</tbody></table></div>:<p className="cw-empty">{t("No log server has reported an applied configuration in this scope.")}</p>}</>}
  </section>;
}
export function CollectorDiskForm({initial,saved}:{initial:DiskSettings;saved:()=>void}){
  const {t}=useUiLanguage(),[value,setValue]=useState(initial),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const saving=useRef(false);
  async function save(event:React.FormEvent<HTMLFormElement>){event.preventDefault();if(saving.current)return;saving.current=true;setBusy(true);setError("");try{await json("/api/dnsb-collectors?suite=logs&op=settings",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(value)});saved()}catch(error){setError(error instanceof Error?error.message:"Could not save retention settings.")}finally{saving.current=false;setBusy(false)}}
  return <form className="cw-retention-form" onSubmit={save}><fieldset disabled={busy}>
    <label className="cw-check" data-field-key="collector-local-storage"><input type="checkbox" name="local_btrc_disk_log_enabled" checked={!!value.local_btrc_disk_log_enabled} onChange={e=>setValue({...value,local_btrc_disk_log_enabled:e.target.checked?1:0})}/>{t("Keep BTRC logs on the registered local host")}</label>
    {!!value.local_btrc_disk_log_enabled&&<div className="cw-form"><label className="cw-field" data-field-key="collector-log-capacity">{t("Maximum local log storage (GB)")}<input name="max_local_log_gb" type="number" min={1} max={100000} value={value.max_local_log_gb} onChange={e=>setValue({...value,max_local_log_gb:Number(e.target.value)})} required/></label>
      <ArchiveRetentionFields value={value} onChange={patch=>setValue(old=>({...old,...patch}))}/>
      <label className="cw-check" data-field-key="collector-auto-purge"><input name="auto_purge_enabled" type="checkbox" checked={!!value.auto_purge_enabled} onChange={e=>setValue({...value,auto_purge_enabled:e.target.checked?1:0})}/>{t("Purge completed log archives after their retention period")}</label>
    </div>}
    <p className="cw-note">{t("These settings apply to local log archives. Customer, billing, payment and audit records are retained.")}</p>
    <button className="cw-primary" disabled={busy}>{t("Save retention settings")}</button>{error&&<p role="alert" className="cw-notice cw-error">{t(error)}</p>}
  </fieldset></form>;
}
