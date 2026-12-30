import {showJoslinkActivation} from "../lib/joslink-license-client";
import {useUiLanguage} from "../lib/use-ui-language";
import {useBeginUiAction} from "./GlobalLoadingProvider";
import {LoadingSubmitButton} from "./LoadingSubmitButton";
import {LoadingSkeleton} from "./LoadingSkeleton";
import {ReferenceIcon,MetricTile} from "./ReferenceDesign";
import {RouterLiveReadings,RouterPingSummary} from "./RouterLiveReadings";
import {RouterActionFeedback,RouterActionSpinner} from "./RouterActionFeedback";
import {RouterTunnelSetup} from "./RouterTunnelSetup";
import {actionFeedback,type RouterActionFeedback as ActionFeedback,type RouterActionResult,type RouterLiveData} from "../lib/router-workspace-display";
import {validIpBinding} from "../lib/mikrotik-ip-binding";
import {RouterCardReadings} from "./RouterCardReadings";
import {NeighborTable} from "./NeighborTable";
import {MikrotikRouterForm,routerJson} from "./MikrotikRouterForm";
import MikrotikOneLineInstaller from "./MikrotikOneLineInstaller";
import RouterSnmpInstallSettings from "./RouterSnmpInstallSettings";
import {RouterCollectionSettings} from "./RouterCollectionSettings";
import {MikrotikSystemApiKeys} from "./MikrotikSystemApiKeys";
import {useEffect,useRef,useState,type ReactNode} from "react";
import {NetworkLocationFields,type NetworkLocationOptions} from "./NetworkLocationFields";
import {metricLabels,transports,workspaceTabs,type SyncPolicy,type WorkspaceTab} from "../lib/mikrotik-workspace";
import "./mikrotik-workspace.css";

type Router={branch_id:number|null;pop_id:number|null;telemetry_router_id?:number|null;id:number;name:string;is_active:number;can_edit?:boolean;branch_name?:string|null;pop_name?:string|null;role?:string|null;
  host:string;routeros_version:string|null;telemetry_online:number;telemetry_last_seen_at:string|null;router_agent_online?:number;
  router_agent_version?:string|null;router_agent_last_seen_at?:string|null;connection_mode?:string};
type ResultRow={id?:number;name:string;status?:string;kind?:string;profile?:string;disabled?:number;package_id?:number|null;package_name?:string;attempt_count?:number;requested_at?:string;last_error?:string;
  control_version?:number;session_id?:string|null;session_incarnation?:string|null;session_seen_at?:string|null;caller_id?:string|null;
  api_session?:{session_id:string;proof:string;observed_at:string;transport:string};
  agent_operation?:{kind:string;status:string;outcome?:string|null;requested_at?:string;last_error?:string|null}|null};
type SnmpFields={endpoint:string;target:string;port:number;module:string;auth:string;identity:string;revision:number};
type Snapshot={card?:import("../lib/router-card").RouterCardData;neighbors?:import("../lib/mikrotik-neighbors").NeighborPage|null;snmp:SnmpFields|null;monitor:{mode:string;checkedAt:string;version?:string;uptime?:string;cpu?:number;free?:number;total?:number}|null;policy:SyncPolicy;revision:number;rights:{assign:boolean;accounting:boolean;edit:boolean;profiles:boolean;clients:boolean;create:boolean;update:boolean};
  collection:import("../lib/mikrotik-collection").CollectionPolicy;telemetry:Record<string,number|string|null>|null;
  collector:{state:string;checked_at:string|null}|null;activeCount:number|null;health:{mode:string;status:string;checked_at:string;version:string|null;public_ip:string|null;tunnel_ip:string|null}[];legacy:{mode_key:string;health_status:string;is_active_route:number;latency_ms:number|null}[];
  rows:ResultRow[];hasMore:boolean;inventoryGeneration?:string|null;inventoryChanged?:boolean;packages:{id:number;name:string;network_protocol?:string|null}[];agentOperations?:{available:boolean;reason:string};directOperations?:{available:boolean;transport:string|null;reason?:string}};
export type RouterFormTarget="add"|number|null;
type Props=NetworkLocationOptions & {routers:Router[];recordForm:RouterFormTarget;setRecordForm:(target:RouterFormTarget)=>void;
  canAdd:boolean;canManage:boolean;canManageSystemApi?:boolean;onAdd:()=>void;onEdit:(id:number)=>void;onScripts:(id:number)=>void;onRadius:(routerId:number)=>void;onRecord:(id:number)=>void;
  filter:ReactNode;onRefresh:()=>Promise<void>};
const api="/api/mikrotik/workspace";
async function fetchResult<T>(url:string,init?:RequestInit):Promise<T>{
  const res=await fetch(url,{credentials:"same-origin",cache:"no-store",...init});
  const data=await res.json().catch(()=>({})) as T & {error?:string};
  showJoslinkActivation(res.status,data);
  if(!res.ok)throw Error(data.error||"Router workspace unavailable ("+res.status+").");
  return data;
}
async function read(id:number,tab:WorkspaceTab,signal?:AbortSignal,page=0,generation?:string|null):Promise<Snapshot>{
  const data=await fetchResult<Snapshot>(api+"?router_id="+id+"&tab="+tab+"&page="+page+(generation!==undefined?"&generation="+encodeURIComponent(generation??""):""),{signal});
  if(!data?.rights||!data.collection||!Array.isArray(data.policy?.routes)||!Array.isArray(data.policy.tabs)||
    !Array.isArray(data.policy.metrics)||!Array.isArray(data.rows)||!Array.isArray(data.health)||!Array.isArray(data.legacy)||!Array.isArray(data.packages)){
    throw Error("Router details unavailable. Refresh to try again.");
  }
  return data;
}
function post(id:number,op:string,fields:Record<string,unknown>={}){
  return fetchResult<RouterActionResult>(api,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({router_id:id,op,...fields})});
}
export function WorkspaceDialog({title,close,children}:{title:string;close:()=>void;children:ReactNode}){
  const {t}=useUiLanguage();
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{ref.current?.showModal()},[]);
  return <dialog ref={ref} className="mk-w-modal" aria-label={title} onCancel={close}><header><h2>{title}</h2><button onClick={close} aria-label={t("Close")}>×</button></header>{children}</dialog>;
}
function PolicyEditor({snapshot,save}:{snapshot:Snapshot;save:(p:SyncPolicy)=>Promise<void>}){
  const {t}=useUiLanguage();
  const beginLoading=useBeginUiAction();
  const [draft,set]=useState(snapshot.policy),[busy,pending]=useState(false),[error,fail]=useState("");
  const [ipBindingEnabled,setIpBindingEnabled]=useState(snapshot.policy.ipBinding?.enabled??false);
  const [ipAllowlist,setIpAllowlist]=useState((snapshot.policy.ipBinding?.cidrs??[]).join("\n"));
  const lifecycle=useRef({active:true,busy:false});
  useEffect(()=>{lifecycle.current.active=true;return()=>{lifecycle.current.active=false;};},[]);
  function reorder(i:number,rank:number){const routes=[...draft.routes];routes.splice(rank,0,routes.splice(i,1)[0]);set({...draft,routes})}
  return <form name="mikrotik-policy-form" data-menu-key="mikrotik-connection-policy" onSubmit={async e=>{e.preventDefault();
    if(!lifecycle.current.active||lifecycle.current.busy)return;
    lifecycle.current.busy=true;const endLoading=beginLoading();pending(true);fail("");try{
    const ipBinding={enabled:ipBindingEnabled,cidrs:ipBindingEnabled?ipAllowlist.split(/[\s,]+/).filter(Boolean):[]};
    if(!validIpBinding(ipBinding))throw Error("Enter up to 32 valid IP addresses or CIDRs. Enabled IP binding needs at least one address.");
    await save({...draft,ipBinding});
  }catch(err){if(lifecycle.current.active)fail(err instanceof Error?err.message:"Could not save connection settings.");}
  finally{endLoading();lifecycle.current.busy=false;if(lifecycle.current.active)pending(false);}}}>
    <fieldset disabled={busy}><legend>{t("Connection modes & failover priority")}</legend>
    <p>{t("Enable any combination. Priority 1 is tried first. Unavailable modes are skipped before sending a command. SNMP supports monitoring only.")}</p>
    <button type="button" disabled={draft.routes.every(r=>r.enabled)} onClick={()=>set({...draft,routes:draft.routes.map(r=>({...r,enabled:true}))})}>{t("Enable all six modes")}</button>
    {draft.routes.map((m,i)=><div className="mk-w-policy" key={m.key}><label><input name={"mode_"+m.key} type="checkbox" checked={m.enabled} onChange={e=>set({...draft,routes:draft.routes.map(r=>r.key===m.key?{...r,enabled:e.target.checked}:r)})}/>{t(transports[m.key])}</label>
      <label>{t("Priority")} <select name={"priority_"+m.key} aria-label={t(transports[m.key])+" "+t("priority")} value={i} onChange={e=>reorder(i,Number(e.target.value))}>{draft.routes.map((r,n)=><option key={r.key} value={n}>{n+1}</option>)}</select></label></div>)}</fieldset>
    <fieldset disabled={busy} data-section-key="mikrotik-ip-binding"><legend>{t("Optional IP binding / allowlist")}</legend>
    <label><input name="ip_binding_enabled" data-menu-key="mikrotik-ip-binding-enabled" type="checkbox" checked={ipBindingEnabled} onChange={e=>setIpBindingEnabled(e.target.checked)}/> {t("Bind this router's API management addresses")}</label>
    <p>{t("Off by default. Tenant, Router ID and credentials authorize every connection. Keep this off for dynamic IPs or DDNS.")}</p>
    <label>{t("Allowed static IPs or CIDRs")}<textarea name="ip_binding_cidrs" data-menu-key="mikrotik-ip-binding-cidrs" aria-label={t("Allowed static router IPs or CIDRs")} rows={3} maxLength={2600} value={ipAllowlist} onChange={e=>setIpAllowlist(e.target.value)} disabled={!ipBindingEnabled} required={ipBindingEnabled} style={{width:"100%",boxSizing:"border-box",padding:8,border:"1px solid var(--erp-border,#d5e0e8)",borderRadius:6,background:"var(--erp-card,#fff)",color:"inherit",font:"inherit"}}/></label>
    <p>{t("When enabled, API, API-SSL, REST and Oracle API tests use only listed literal management IPs. Enter one IP or CIDR per line. This does not bind staff or System API clients to an IP.")}</p></fieldset>
    <fieldset disabled={busy}><legend>{t("Sync directions")}</legend>
    <label><input type="checkbox" checked={draft.push} onChange={e=>set({...draft,push:e.target.checked})}/> {t("ERP → MikroTik")}</label>
    <label><input type="checkbox" checked={draft.pull} onChange={e=>set({...draft,pull:e.target.checked})}/> {t("MikroTik → ERP")}</label>
    <label>{t("Tunnel interface")} <input value={draft.tunnelInterface??""} maxLength={64} onChange={e=>set({...draft,tunnelInterface:e.target.value})}/></label>
    <label>{t("ERP polling interval (seconds)")} <input type="number" min="1" max="86400" value={draft.interval??""} onChange={e=>set({...draft,interval:e.target.value?Number(e.target.value):null})}/></label>
    <label>{t("Automatic retry limit")} <input type="number" min="0" max="50" value={draft.retries??""} onChange={e=>set({...draft,retries:e.target.value?Number(e.target.value):null})}/></label></fieldset>
    <label><input type="checkbox" checked={draft.neighbors!==false} onChange={e=>set({...draft,neighbors:e.target.checked})}/>{t("Read connected neighbors (MNDP / LLDP / CDP)")}</label>
    <fieldset disabled={busy}><legend>{t("Workspace tabs")}</legend>{(Object.keys(workspaceTabs) as WorkspaceTab[]).filter(k=>k!=="routers").map(k=><label key={k}><input type="checkbox" checked={draft.tabs.includes(k)} onChange={e=>set({...draft,tabs:e.target.checked?[...draft.tabs,k]:draft.tabs.filter(t=>t!==k)})}/>{t(workspaceTabs[k])}</label>)}</fieldset>
    <fieldset disabled={busy}><legend>{t("Router card metrics")}</legend>{(Object.keys(metricLabels) as SyncPolicy["metrics"]).map(k=><label key={k}><input type="checkbox" checked={draft.metrics.includes(k)} onChange={e=>set({...draft,metrics:e.target.checked?[...draft.metrics,k]:draft.metrics.filter(t=>t!==k)})}/>{t(metricLabels[k])}</label>)}</fieldset>
    {error&&<p role="alert">{t(error)}</p>}<LoadingSubmitButton name="mikrotik-policy-save" data-menu-key="mikrotik-policy-save" pending={busy}>{t("Save changes")}</LoadingSubmitButton></form>;
}
function SnmpEditor({initial,save}:{initial:SnmpFields|null;save:(value:Record<string,unknown>)=>Promise<void>}){
  const {t}=useUiLanguage();
  const beginLoading=useBeginUiAction(),posting=useRef(false);
  const [busy,setBusy]=useState(false),[error,showError]=useState("");
  return <form onSubmit={async e=>{
    e.preventDefault();if(posting.current||busy)return;const data=Object.fromEntries(new FormData(e.currentTarget));posting.current=true;const endLoading=beginLoading();setBusy(true);showError("");
    try{await save({...data,port:Number(data.port),revision:initial?.revision??0})}catch(e){showError(e instanceof Error?e.message:"Save failed.")}finally{endLoading();posting.current=false;setBusy(false)}
  }}><fieldset disabled={busy}><legend>{t("SNMP exporter")}</legend>
  <label>{t("HTTPS exporter endpoint")}<input type="url" name="endpoint" defaultValue={initial?.endpoint} required/></label>
  <label>{t("Exporter bearer token")}<input type="password" name="token" autoComplete="new-password" required={!initial}/></label>
  <label>{t("Router host on collector network")}<input name="target" defaultValue={initial?.target} required/></label>
  <label>{t("SNMP port")}<input name="port" type="number" min="1" max="65535" defaultValue={initial?.port} required/></label>
  <label>{t("Exporter module")}<input name="module" defaultValue={initial?.module} required/></label>
  <label>{t("Read-only auth profile")}<input name="auth" defaultValue={initial?.auth} required/></label>
  <label>{t("Expected router sysName")}<input name="identity" defaultValue={initial?.identity} required/></label>
  <LoadingSubmitButton pending={busy}>{t("Save changes")}</LoadingSubmitButton></fieldset>{error&&<p role="alert">{t(error)}</p>}</form>;
}
function shown(s:Snapshot,tab:WorkspaceTab){
  return s.policy.tabs.includes(tab) && (tab!=="discovery"||s.rights.profiles&&s.collection.discovery) &&
    (tab!=="unmapped"||s.collection.discovery) && (tab==="routers"||tab==="discovery"||s.rights.clients);
}
function localTime(s:string|null|undefined){if(!s)return "—";const t=new Date(s.includes("T")?s:s.replace(" ","T")+"Z");return Number.isNaN(t.getTime())?"—":t.toLocaleString()}
function details(r:Router,s:Snapshot,ui:(value:string)=>string){
  const t=s.telemetry, mb=(n:number)=>Math.round(n/1048576)+" MB";
  const total=s.monitor?.total??t?.total_memory,free=s.monitor?.free??t?.free_memory,cpu=s.monitor?.cpu??t?.cpu_load;
  const values:Record<keyof typeof metricLabels,string|number|null|undefined>={
    version:s.monitor?.version??s.health.find(h=>h.version)?.version??t?.routeros_version??r.routeros_version,publicIp:s.health.find(h=>h.public_ip)?.public_ip,tunnelIp:s.health.find(h=>h.tunnel_ip)?.tunnel_ip,cpu:cpu!=null?cpu+"%":null,
    ram:typeof total==="number"&&typeof free==="number"&&total>=free?mb(total-free)+" / "+mb(total):null,uptime:s.monitor?.uptime??t?.uptime,
    active:s.activeCount,poll:localTime(s.monitor?.checkedAt??r.router_agent_last_seen_at)+(s.policy.interval?" · "+s.policy.interval+"s":"")};
  return <dl>{s.policy.metrics.filter(k=>s.collection.monitoring||!["ram","cpu","active","uptime"].includes(k)).map(k=><div key={k}><dt>{ui(metricLabels[k])}</dt><dd>{values[k]??"—"}</dd></div>)}</dl>;
}
export function MikrotikWorkspace(props:Props){
  const {t}=useUiLanguage();
  const beginLoading=useBeginUiAction();
  const {recordForm=null,setRecordForm}=props;
  const [systemApiOpen,setSystemApiOpen]=useState(false);
  const [install,setInstall]=useState<{id:number;agent:string;monitor:string;telemetryId:number;epoch:number}|null>(null);
  const [newInstallerId,queueInstaller]=useState<number|null>(null);
  const installerScope=JSON.stringify([props.canManage,props.routers.filter(r=>r.can_edit&&r.is_active===1).map(r=>[r.id,r.telemetry_router_id??null]).sort((a,b)=>Number(a[0])-Number(b[0]))]);
  const installerAccess=useRef({scope:installerScope,epoch:0,mounted:true,props});
  if(installerAccess.current.scope!==installerScope){installerAccess.current.scope=installerScope;installerAccess.current.epoch++;}
  installerAccess.current.props=props;
  const installerAllowed=(id:number)=>installerAccess.current.mounted&&installerAccess.current.props.canManage&&installerAccess.current.props.routers.some(r=>r.id===id&&r.can_edit&&r.is_active===1);
  const visibleInstall=install&&install.epoch===installerAccess.current.epoch&&installerAllowed(install.id)?install:null;
  function closeInstaller(){installerAccess.current.epoch++;setInstall(null);queueInstaller(null);}
  useEffect(()=>{if(install&&!visibleInstall)setInstall(null);},[install,visibleInstall]);
  useEffect(()=>{installerAccess.current.mounted=true;return()=>{installerAccess.current.mounted=false;};},[]);
  async function openInstaller(id:number){
    if(!installerAllowed(id))return;
    const epoch=++installerAccess.current.epoch;setInstall(null);
    try{
      const pair=await routerJson<{agent:string;monitor:string;telemetryId:number}>("/api/mikrotik/routers/"+id+"/installer",{method:"POST"});
      if(epoch!==installerAccess.current.epoch||!installerAllowed(id))return;
      setInstall({id,...pair,epoch});
    }catch(e){
      if(epoch!==installerAccess.current.epoch||!installerAllowed(id))return;
      if(e instanceof Error&&e.message==="This router uses its existing installer credentials.")installerAccess.current.props.onScripts(id);else report(e instanceof Error?e.message:"Installer unavailable.");
    }
  }
  // A newly saved router must reach the current scoped list before enrollment opens.
  useEffect(()=>{
    if(newInstallerId===null)return;
    if(!props.canManage){queueInstaller(null);return;}
    if(!props.routers.some(r=>r.id===newInstallerId))return;
    queueInstaller(null);void openInstaller(newInstallerId);
  },[newInstallerId,props.canManage,props.routers]);
  const [snmpId,editSnmp]=useState<number|null>(null);
  const [collectionId,editCollection]=useState<number|null>(null);
  const [tunnelId,editTunnel]=useState<number|null>(null);
  const [macBinding,editMacBinding]=useState<{routerId:number;row:ResultRow}|null>(null);
  const [moving,move]=useState(false),[page,setPage]=useState(0);
  const [routerId,choose]=useState<number|null>(null),[tab,setTab]=useState<WorkspaceTab>("routers"),[snapshot,cache]=useState<Record<number,Snapshot>>({});
  const [activePage,setActive]=useState<{scope:string;page:number;data:Snapshot}|null>(null),[selected,select]=useState<string[]>([]),[editor,edit]=useState<number|null>(null);
  const inventoryGeneration=useRef<{scope:string;generation:string|null|undefined}|null>(null);
  const [revision,refresh]=useState(0),[busy,pending]=useState(false),[notice,report]=useState(""),[loadError,loadFail]=useState("");
  const [toolbarAction,setToolbarAction]=useState<"refresh"|"bulk-sync"|null>(null);
  const [rowActivity,setRowActivity]=useState<{id:number;op:string}|null>(null),[rowResults,setRowResults]=useState<Record<number,ActionFeedback>>({});
  const [liveReadings,setLiveReadings]=useState<{seed:Props["routers"];rows:Record<number,RouterLiveData|null>}|null>(null);
  const [requestedPolicyId,requestPolicy]=useState<number|null>(null);
  const actionLife=useRef({active:true,busy:false});
  useEffect(()=>{actionLife.current.active=true;return()=>{actionLife.current.active=false;};},[]);
  const ids=props.routers.filter(r=>r.is_active===1).map(r=>r.id).join(",");
  const handledDeepLink=useRef(false);
  useEffect(()=>{
    if(handledDeepLink.current||!ids)return;
    const q=new URLSearchParams(window.location.search),id=Number(q.get("router_id"));
    const router=props.routers.find(r=>r.id===id&&r.is_active===1);
    if(!router)return;
    handledDeepLink.current=true;choose(id);
    if(q.get("installer")==="1"&&props.canManage&&router.can_edit)void openInstaller(id);
    if(q.get("modes")==="1"&&props.canManage&&router.can_edit)requestPolicy(id);
  },[ids,props.canManage]);
  useEffect(()=>{
    if(requestedPolicyId===null||!snapshot[requestedPolicyId])return;
    if(props.canManage&&snapshot[requestedPolicyId].rights.edit&&props.routers.some(r=>r.id===requestedPolicyId&&r.can_edit&&r.is_active===1))edit(requestedPolicyId);
    requestPolicy(null);
  },[requestedPolicyId,snapshot,props.canManage,props.routers]);
  const current=props.routers.find(r=>r.id===routerId&&r.is_active===1)?.id??props.routers.find(r=>r.is_active===1)?.id;
  const pageScope=current+":"+tab,active=activePage?.scope===pageScope&&activePage.page===page?activePage.data:null;
  const [routerSearch,setRouterSearch]=useState("");
  const inventoryRouters=routerId==null?props.routers:props.routers.filter(r=>r.id===routerId);
  const visible=inventoryRouters.filter(r=>!routerSearch.trim()||[r.name,r.branch_name,r.pop_name].some(v=>String(v??"").toLowerCase().includes(routerSearch.trim().toLowerCase())));
  const settings=current?snapshot[current]:null;
  const collectionRouter=props.canManage?props.routers.find(r=>r.id===collectionId&&r.can_edit&&r.is_active===1):undefined;
  const tunnelRouter=props.canManage?props.routers.find(r=>r.id===tunnelId&&r.can_edit&&r.is_active===1&&snapshot[r.id]?.rights.edit&&snapshot[r.id]?.policy.routes.some(mode=>mode.key==="tunnel_rest"&&mode.enabled)):undefined;
  useEffect(()=>{
    const ctrl=new AbortController();let cancelled=false;
    cache({});loadFail("");
    (async()=>{for(const key of ids.split(",").filter(Boolean)){try{const id=Number(key),s=await read(id,"routers",ctrl.signal);if(!cancelled)cache(old=>({...old,[id]:s}))}catch(e){if(!cancelled)loadFail(e instanceof Error?e.message:"Router details unavailable.")}}})();
    return ()=>{cancelled=true;ctrl.abort()};
  },[ids,revision]);
  useEffect(()=>{
    const ctrl=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
    setActive(null);select([]);if(!current||!settings||tab==="routers")return;
    if(!shown(settings,tab)){setTab("routers");return}
    const paged=tab==="discovery"||tab==="unmapped",scope=current+":"+tab;
    if(inventoryGeneration.current?.scope!==scope){inventoryGeneration.current={scope,generation:undefined};if(page){setPage(0);return;}}
    const update=async()=>{try{
      let s=await read(current,tab,ctrl.signal,page,paged?inventoryGeneration.current?.generation:undefined);
      if(ctrl.signal.aborted)return;
      if(s.inventoryChanged){
        inventoryGeneration.current={scope,generation:undefined};setActive(null);select([]);report("Inventory refreshed. Showing the first page.");
        if(page){setPage(0);return;}
        s=await read(current,tab,ctrl.signal,0);
        if(ctrl.signal.aborted)return;
        if(s.inventoryChanged)throw Error("Inventory is updating. Please retry shortly.");
      }
      inventoryGeneration.current={scope,generation:s.inventoryGeneration};setActive({scope,page,data:s});
    }
      catch(e){if(!ctrl.signal.aborted){setActive(null);loadFail(e instanceof Error?e.message:"Workspace unavailable.")}}
      finally{if(!ctrl.signal.aborted&&settings.policy.interval)timer=setTimeout(update,settings.policy.interval*1000)}};
    void update();return()=>{ctrl.abort();clearTimeout(timer)};
  },[current,settings,tab,page]);
  async function run(work:()=>Promise<string>,toolbar:"refresh"|"bulk-sync"|null=null){
    if(!actionLife.current.active||actionLife.current.busy)return;
    actionLife.current.busy=true;const endLoading=beginLoading();pending(true);report("");setToolbarAction(toolbar);
    try{const message=await work();if(actionLife.current.active){report(message);refresh(n=>n+1);}}
    catch(e){if(actionLife.current.active)report(e instanceof Error?e.message:"Request failed.");}
    finally{endLoading();actionLife.current.busy=false;if(actionLife.current.active){pending(false);setToolbarAction(null);}}
  }
  async function runRouterAction(id:number,op:"test"|"discover"){
    if(!actionLife.current.active||actionLife.current.busy)return;
    actionLife.current.busy=true;const endLoading=beginLoading();pending(true);report("");setRowActivity({id,op});setRowResults(previous=>{const next={...previous};delete next[id];return next;});
    try{const result=actionFeedback(op,await post(id,op));if(actionLife.current.active){setRowResults(previous=>({...previous,[id]:result}));refresh(n=>n+1);}}
    catch(error){if(actionLife.current.active)setRowResults(previous=>({...previous,[id]:{tone:"error",title:op==="test"?"Connection test failed":"Sync failed",detail:error instanceof Error?error.message:"Request failed."}}));}
    finally{endLoading();actionLife.current.busy=false;if(actionLife.current.active){pending(false);setRowActivity(null);}}
  }
  const act=(id:number,op:string,fields?:Record<string,unknown>)=>op==="test"||op==="discover"?runRouterAction(id,op):run(async()=>(await post(id,op,fields)).message);
  function navigate(next:WorkspaceTab){setPage(0);select([]);setActive(null);setTab(next)}
  const canSync=(s?:Snapshot)=>s&&s.rights.edit&&s.rights.profiles&&s.policy.pull&&s.collection.discovery&&s.policy.tabs.includes("discovery");
  const syncable=props.routers.filter(r=>r.can_edit&&r.is_active&&canSync(snapshot[r.id]));
  const bulkSync=()=>run(async()=>{const results:string[]=[];for(const r of syncable){try{results.push(r.name+" · "+(await post(r.id,"discover")).message)}catch(e){results.push(r.name+" · "+(e instanceof Error?e.message:"Unavailable"))}}return results.join(" / ")},"bulk-sync");
  const reviewImport=(id:number,names:string[],kind:string|undefined)=>run(async()=>{
    if(!kind||!names.length)return t("Select accounts of one service at a time.");
    const fields={names,kind,job_id:crypto.randomUUID()};
    const preview=await post(id,"import-preview",fields);
    const result=preview.outcome;
    if(!preview.review_id||!result||result.ready!==names.length||result.review!==0){
      const reasons=result?.rows?.flatMap(row=>row.issues||[]).slice(0,5)||[];
      return preview.message+(reasons.length?" · "+reasons.join(" · "):"");
    }
    if(!window.confirm(t("Import the reviewed, conflict-free accounts into ERP?")+ " "+result.ready+" / "+result.total))return t("No clients created.");
    return (await post(id,"import",{...fields,review_id:preview.review_id})).message;
  });
  const actionGroup=(mode:"import"|"export")=>{if(!current||!active||!selected.length)return;
    if(mode==="export")return act(current,"export",{ids:selected.map(Number),...(active.directOperations?.available?{api_sync:true,request_id:crypto.randomUUID()}:{})});
    const rows=active.rows.filter(r=>selected.includes(JSON.stringify([r.kind,r.name])));
    if(rows.some(r=>r.kind!==rows[0].kind)){report("Select accounts of one service at a time.");return}
    return reviewImport(current,rows.map(r=>r.name),rows[0].kind)};
  const operationUnavailable=active&&!active.directOperations?.available&&!active.agentOperations?.available?
    (active.policy.routes.some(route=>route.enabled&&route.key!=="outbound_agent"&&route.key!=="snmp")?
      active.directOperations?.reason||active.agentOperations?.reason:active.agentOperations?.reason):undefined;
  return <section className="mk-workspace" data-section-key="mikrotik-workspace"><header className="mk-w-head"><div><h1><span className="ref-heading-icon"><ReferenceIcon name="router"/></span>{t("MikroTik Management")}</h1><span>{t("ERP ↔ MikroTik Sync")}</span></div>{props.canAdd&&<button className="mk-w-primary" onClick={()=>setRecordForm("add")}>{t("+ Add Router")}</button>}</header>
    {tab==="routers"&&<div className="ref-network-kpis"><MetricTile icon="router" label={t("Routers")} value={props.routers.length}/><MetricTile icon="paid" tone="green" label={t("Enabled")} value={props.routers.filter(r=>r.is_active).length}/><MetricTile icon="offline" tone="red" label={t("Inactive")} value={props.routers.filter(r=>!r.is_active).length}/><MetricTile icon="activity" tone="purple" label={t("Sync available")} value={syncable.length}/></div>}
    <div className="mk-w-category-tabs"><button aria-current={tab==="routers"?"page":undefined} onClick={()=>navigate("routers")}>{t("Routers & Setup")} <span>{props.routers.length}</span></button><label className="mk-w-router-filter">{t("Select Router")} <select name="mikrotik_router_filter" data-menu-key="mikrotik-router-filter" value={routerId??""} onChange={event=>{choose(event.target.value?Number(event.target.value):null);navigate("routers");}}><option value="">{t("All Routers")}</option>{props.routers.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select></label>{props.filter}</div>
    <div className="mk-w-split mk-w-wide-workspace"><aside aria-label={t("Router operations")}><h2>{t("Operations")}</h2>
<nav aria-label={t("MikroTik tabs")}>{(Object.keys(workspaceTabs) as WorkspaceTab[]).filter(k=>k!=="routers"&&settings&&shown(settings,k)).map(k=><button key={k} aria-current={tab===k?"page":undefined} onClick={()=>navigate(k)}>{t(workspaceTabs[k])}</button>)}</nav></aside>
    <main>
    {loadError&&<p role="alert">{t(loadError)}</p>}{notice&&<p role="status">{t(notice)}</p>}
    {tab==="routers"?<><label className="ref-device-search"><ReferenceIcon name="search"/><input type="search" aria-label={t("Search routers")} placeholder={t("Search router name, branch, POP…")} value={routerSearch} onChange={e=>setRouterSearch(e.target.value)}/></label><div className="mk-w-toolbar"><h2>{routerId===null?t("Router inventory"):visible[0]?.name}</h2>
    <LoadingSubmitButton type="button" pending={toolbarAction==="refresh"} disabled={busy} onClick={()=>void run(async()=>{await props.onRefresh();return "Router status refreshed."},"refresh")}>{t("Refresh")}</LoadingSubmitButton>{!!syncable.length&&<LoadingSubmitButton type="button" pending={toolbarAction==="bulk-sync"} disabled={busy} onClick={bulkSync}>{t("Sync All Now")}</LoadingSubmitButton>}
    {props.canManage&&props.canManageSystemApi&&<button data-menu-key="mikrotik-system-api-keys" onClick={()=>setSystemApiOpen(true)}>{t("System API keys")}</button>}
    {props.canManage&&current&&settings?.rights.accounting&&props.routers.some(r=>r.id===current&&r.telemetry_router_id)&&<button onClick={()=>props.onRadius(current)}>{t("RADIUS Accounting")}</button>}</div>
    <RouterPingSummary routers={visible.filter(r=>r.is_active===1&&snapshot[r.id]?.collection.ping).map(r=>({id:r.id,name:r.name,readings:liveReadings?.seed===props.routers?liveReadings.rows[r.id]:null}))}/>
    <div className="mk-w-grid mk-w-wide-grid">{visible.map(r=>{const s=snapshot[r.id],freshTest=!!s?.policy.interval&&s.health.some(h=>h.status==="verified"&&Date.now()-(Date.parse(h.checked_at.includes("T")?h.checked_at:h.checked_at.replace(" ","T")+"Z"))<s.policy.interval!*1000);
      const agentEnabled=s?.policy.routes.some(m=>m.enabled&&m.key==="outbound_agent");
      const online=s?.card?s.card.online===true:!!(r.telemetry_online||agentEnabled&&r.router_agent_online||freshTest),seen=s?.card?s.card.online!==null:!!(r.telemetry_last_seen_at||agentEnabled&&r.router_agent_last_seen_at||s?.health.length);
      const location=[r.branch_name,r.pop_name].filter(Boolean).join(" / ");
      const renderHeader=(status:boolean|null)=><header><div><span className="router-role-badge">{r.role?t(r.role):(r.pop_id?"POP":r.branch_id?t("Branch"):t("Router"))}</span><h3>{r.name}</h3><small>{[t("Router ID")+": #"+r.id,location?t("Location")+": "+location:null].filter(Boolean).join(" · ")}</small></div><strong className="mk-w-pill" data-status={!r.is_active?"Archived":status===true?"Active":status===false?"Offline":"Standby"}>{t(r.is_active?(status===true?"Online":status===false?"Offline":s?.card?"Unverified":"No heartbeat"):"Inactive")}</strong></header>;
      return <article key={r.id} className="router-wide-card" data-section-key="mikrotik-router-card">
      {r.is_active===1&&s?.card?<RouterCardReadings routerId={r.id} data={s.card} modes={s.policy.routes.filter(m=>m.enabled).map(m=>({key:m.key,label:transports[m.key]}))} interval={s.policy.interval} renderHeader={card=>renderHeader(card.online)} layout="wide" telemetry={r.is_active===1&&(s.collection.ping||s.collection.graph)?<RouterLiveReadings id={r.id} interval={s.policy.interval} ping={s.collection.ping} graph={s.collection.graph} scope={s} onReadings={(id,value)=>setLiveReadings(previous=>({seed:props.routers,rows:{...(previous?.seed===props.routers?previous.rows:{}),[id]:value}}))}/>:undefined}/>:<>{renderHeader(online?true:seen?false:null)}{s&&<><div className="mk-w-pills">{s.policy.routes.filter(m=>m.enabled).map(m=>{const state=s.legacy.find(l=>l.mode_key===m.key),probe=s.health.find(h=>h.mode===m.key);
        return <span className="mk-w-pill" key={m.key}>{t(transports[m.key])} · {m.key==="api"&&s.collector?t(s.collector.state)+" · "+localTime(s.collector.checked_at):probe?t(probe.status)+" · "+localTime(probe.checked_at):state?.health_status?.replaceAll("_"," ")??t("Unverified")}{m.key==="outbound_agent"&&r.router_agent_version?" · v"+r.router_agent_version:""}{state?.is_active_route?" · "+t("Active path"):""}</span>})}</div>{details(r,s,t)}</>}</>}
      <RouterActionFeedback feedback={rowResults[r.id]}/>{props.canManage&&r.can_edit&&r.is_active===1&&<footer><button onClick={()=>setRecordForm(r.id)}>{t("Edit router")}</button><button data-menu-key="mikrotik-discovery-settings" onClick={()=>editCollection(r.id)}>{t("Discovery & Monitoring")}</button>{s?.rights.edit&&<><button data-menu-key="mikrotik-modes-priorities" onClick={()=>edit(r.id)}>{t("Modes & priorities")}</button>
        {s.policy.routes.some(mode=>mode.key==="tunnel_rest"&&mode.enabled)&&<button name={"mikrotik_tunnel_"+r.id} data-menu-key="mikrotik-tunnel-setup" onClick={()=>editTunnel(r.id)}>{t("VPN / Tunnel Setup")}</button>}
        {s.rights.assign&&s.collection.monitoring&&s.policy.routes.some(m=>m.key==="snmp"&&m.enabled)&&<button onClick={()=>editSnmp(r.id)}>{t("SNMP settings")}</button>}
        {!s.policy.routes.some(m=>m.enabled)?<button disabled={busy} onClick={()=>edit(r.id)}>{t("Configure connection")}</button>:<button name={"mikrotik_test_"+r.id} data-menu-key="mikrotik-test-connection" disabled={busy} aria-busy={rowActivity?.id===r.id&&rowActivity.op==="test"} onClick={()=>act(r.id,"test")}>{rowActivity?.id===r.id&&rowActivity.op==="test"?<><RouterActionSpinner/>{t("Testing…")}</>:t("Test connection")}</button>}
        {s.policy.routes.some(m=>m.key==="outbound_agent"&&m.enabled)&&<button onClick={()=>void openInstaller(r.id)}>{t("1-Line Installer")}</button>}
        {canSync(s)&&<><button onClick={()=>{choose(r.id);navigate("discovery")}}>{t("Auto-discovery")}</button><button name={"mikrotik_sync_"+r.id} data-menu-key="mikrotik-sync-now" className="mk-w-primary" disabled={busy} aria-busy={rowActivity?.id===r.id&&rowActivity.op==="discover"} onClick={()=>act(r.id,"discover")}>{rowActivity?.id===r.id&&rowActivity.op==="discover"?<><RouterActionSpinner/>{t("Syncing…")}</>:t("Sync Now")}</button></>}</>}<button onClick={()=>props.onRecord(r.id)}>{t("Record settings")}</button></footer>}{props.canManage&&r.can_edit&&!r.is_active&&<footer><button onClick={()=>props.onRecord(r.id)}>{t("Record settings")}</button></footer>}</article>})}
    </div></>:
    active&&current?<><div className="mk-w-toolbar"><h2>{t(workspaceTabs[tab])}</h2><span>{props.routers.find(r=>r.id===current)?.name}</span>
      {tab==="discovery"&&active.rights.assign&&<button onClick={()=>move(true)}>{t("Assign Branch / POP")}</button>}
      {tab==="discovery"&&canSync(active)&&<LoadingSubmitButton type="button" pending={rowActivity?.id===current&&rowActivity.op==="discover"} disabled={busy} onClick={()=>act(current,"discover")}>{t("Sync inventory")}</LoadingSubmitButton>}
      {tab==="clients"&&active.rights.edit&&active.rights.update&&active.policy.push&&(active.directOperations?.available||active.policy.routes.some(m=>m.enabled&&m.key==="outbound_agent"))&&<button name="mikrotik-export-selected" data-menu-key="mikrotik-export-selected" disabled={busy||!selected.length||!!active.directOperations?.available&&selected.length>25} title={active.directOperations?.available?t("Sync up to 25 selected ERP clients through the configured API priority"):t("Queue selected ERP clients for Router Agent")} onClick={()=>actionGroup("export")}>{t("Export selected")}</button>}
      {tab==="clients"&&active.rights.create&&shown(active,"unmapped")&&active.policy.pull&&<button onClick={()=>navigate("unmapped")}>{t("Import from router")}</button>}
      {tab==="unmapped"&&active.rights.create&&active.rights.edit&&active.policy.pull&&<button disabled={busy||!selected.length} onClick={()=>actionGroup("import")}>{t("Add selected to ERP")}</button>}</div>
      {tab==="clients"&&operationUnavailable&&<p role="status" data-menu-key="mikrotik-operation-status">{operationUnavailable}</p>}
      {tab==="discovery"&&active.neighbors&&<NeighborTable data={active.neighbors}/>}
      {active.rows.length?<div className="mk-w-table"><table><thead><tr><th>{tab==="queue"?t("Task"):t("Name")}</th><th>{tab==="discovery"?t("Package"):t("Status / type")}</th><th>{t("Actions")}</th></tr></thead><tbody>{active.rows.map((r,i)=>{const key=tab==="clients"?String(r.id):JSON.stringify([r.kind,r.name]);return <tr key={r.id??r.kind+":"+r.name}><td>
        {(tab==="clients"||tab==="unmapped")&&<input aria-label={t("Select")+" "+r.name} type="checkbox" checked={selected.includes(key)} onChange={e=>select(e.target.checked?[...selected,key]:selected.filter(x=>x!==key))}/>} {r.name}</td>
        <td>{r.package_name??(r.status?t(r.status):r.status)??r.kind}{r.attempt_count!=null?" · "+r.attempt_count+" "+t("attempts"):""}{r.last_error&&<small>{r.last_error}</small>}
        {tab==="clients"&&<>{r.session_seen_at&&<small>{t("Session seen")} {localTime(r.session_seen_at)}</small>}{r.caller_id!=null&&<small>{t("Verified MAC:")} {r.caller_id||t("unbound")}</small>}
        {r.agent_operation&&<small>{r.agent_operation.kind} · {r.agent_operation.outcome||r.agent_operation.status}{r.agent_operation.last_error?" · "+r.agent_operation.last_error:""}</small>}</>}</td><td>
        {tab==="clients"&&r.id&&r.kind==="pppoe"&&active.rights.edit&&active.rights.update&&active.policy.push&&(active.directOperations?.available||active.policy.routes.some(m=>m.enabled&&m.key==="outbound_agent"))&&<>
          {active.policy.routes.some(m=>m.enabled&&m.key==="outbound_agent")&&<button data-menu-key="mikrotik-pppoe-mac-binding" disabled={busy||!active.agentOperations?.available} onClick={()=>editMacBinding({routerId:current,row:r})}>{t("MAC binding")}</button>}
          <button name={"mikrotik-kick-"+r.id} data-menu-key="mikrotik-pppoe-kick" disabled={busy||(active.directOperations?.available?!r.api_session?.proof:!active.agentOperations?.available||!r.session_id||!r.session_incarnation)} title={r.api_session?.proof||r.session_id&&r.session_incarnation?t("Disconnect this exact observed PPPoE session"):t("No fresh verified active session")} onClick={()=>act(current,"pppoe-kick",{customer_id:r.id,expected_version:r.control_version??0,request_id:crypto.randomUUID(),...(active.directOperations?.available?{api_session_proof:r.api_session?.proof}:{session_id:r.session_id,session_incarnation:r.session_incarnation})})}>{t("Kick session")}</button>
        </>}
        {tab==="queue"&&active.rights.edit&&active.rights.update&&["pending","failed"].includes(r.status??"")&&<button disabled={busy} onClick={()=>act(current,r.status==="failed"?"retry":"cancel",{id:r.id})}>{r.status==="failed"?t("Retry"):t("Cancel")}</button>}
        {tab==="discovery"&&active.rights.edit&&active.rights.profiles&&["profile","hotspot_profile","pool","queue"].includes(r.kind??"")&&<select aria-label={t("Map package for")+" "+r.name} value={r.package_id??""} onChange={e=>act(current,"map",{name:r.name,kind:r.kind,package_id:Number(e.target.value)})}><option value="">{t("Choose package")}</option>{active.packages.filter(p=>r.kind==="hotspot_profile"?p.network_protocol==="hotspot":r.kind==="profile"?p.network_protocol==="pppoe":true).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select>}
        {tab==="unmapped"&&active.rights.edit&&<>{active.rights.create&&active.policy.pull&&<button disabled={busy} onClick={()=>reviewImport(current,[r.name],r.kind)}>{t("Add to ERP")}</button>}
        {active.rights.update&&active.policy.push&&<>{r.disabled!=null&&<button disabled={busy} onClick={()=>act(current,r.disabled?"enable":"disable",{names:[r.name],kind:r.kind})}>{r.disabled?t("Enable"):t("Disable")}</button>}
        <button disabled={busy} onClick={()=>{if(window.confirm(t("Remove {name} from {router}?").replace(/\{(name|router)\}/g,(_,part)=>part==="name"?r.name:String(props.routers.find(item=>item.id===current)?.name))))act(current,"remove",{names:[r.name],kind:r.kind})}}>{t("Remove")}</button></>}</>}</td></tr>})}</tbody></table></div>:<p>{t("No records on this page.")}</p>}{(page>0||active.hasMore||active.neighbors?.hasMore)&&<nav aria-label={t("Record pages")}><button disabled={page===0||busy} onClick={()=>setPage(n=>n-1)}>{t("Previous")}</button><span>{t("Page")} {page+1}</span><button disabled={(!active.hasMore&&!active.neighbors?.hasMore)||busy} onClick={()=>setPage(n=>n+1)}>{t("Next")}</button></nav>}</>:(loadError?null:<LoadingSkeleton kind="list"/>)}</main></div>
    {systemApiOpen&&props.canManage&&props.canManageSystemApi&&<WorkspaceDialog title={t("System API keys")} close={()=>setSystemApiOpen(false)}><MikrotikSystemApiKeys key={props.routers.filter(r=>r.can_edit&&r.is_active===1).map(r=>r.id).sort((a,b)=>a-b).join(",")} routers={props.routers.filter(r=>r.can_edit&&r.is_active===1).map(r=>({id:r.id,name:r.name}))}/></WorkspaceDialog>}
    {recordForm!==null&&props.canManage&&(recordForm==="add"?props.canAdd:props.routers.some(r=>r.id===recordForm&&r.can_edit&&r.is_active))&&<WorkspaceDialog title={recordForm==="add"?t("Add Router"):t("Edit Router")} close={()=>setRecordForm(null)}><MikrotikRouterForm id={recordForm==="add"?null:recordForm} branches={props.branches} pops={props.pops} close={()=>setRecordForm(null)} saved={(id,enrolled)=>{
      setRecordForm(null);report("Router saved.");void props.onRefresh().then(()=>{refresh(n=>n+1);if(enrolled)queueInstaller(id)}).catch(()=>report("Router saved. Refresh to load its current status."));
    }}/>{typeof recordForm==="number"&&<button onClick={()=>{const id=recordForm;setRecordForm(null);props.onEdit(id)}}>{t("Advanced connection settings")}</button>}</WorkspaceDialog>}
    {visibleInstall&&<WorkspaceDialog title={t("1-Line MikroTik Installer")} close={closeInstaller}><RouterEnrollment pair={visibleInstall}/></WorkspaceDialog>}
    {collectionRouter&&<WorkspaceDialog title={t("Discovery & Monitoring")} close={()=>{editCollection(null);refresh(n=>n+1)}}><RouterCollectionSettings key={collectionRouter.id} kind="inventory" id={collectionRouter.id} name={collectionRouter.name} canManage/></WorkspaceDialog>}
    {tunnelRouter&&<WorkspaceDialog title={t("VPN / Tunnel Setup")} close={()=>editTunnel(null)}><RouterTunnelSetup key={tunnelRouter.id} routerId={tunnelRouter.id} routerName={tunnelRouter.name} routerOsVersion={tunnelRouter.routeros_version}/></WorkspaceDialog>}
    {macBinding&&<WorkspaceDialog title={t("PPPoE MAC binding")} close={()=>editMacBinding(null)}><PppoeMacBindingForm row={macBinding.row} save={async callerId=>{
      const result=await post(macBinding.routerId,"pppoe-caller-id",{customer_id:macBinding.row.id,expected_version:macBinding.row.control_version??0,request_id:crypto.randomUUID(),caller_id:callerId});
      editMacBinding(null);report(result.message);refresh(n=>n+1);
    }}/></WorkspaceDialog>}
    {snmpId!==null&&snapshot[snmpId]&&<WorkspaceDialog title={t("Read-only SNMP monitoring")} close={()=>editSnmp(null)}><SnmpEditor initial={snapshot[snmpId].snmp} save={async fields=>{await post(snmpId,"snmp-settings",fields);editSnmp(null);refresh(n=>n+1);report("SNMP settings saved.")}}/><RouterSnmpInstallSettings routerId={snmpId}/></WorkspaceDialog>}
    {moving&&current&&active?.rights.assign&&<WorkspaceDialog title={t("Assign Branch / POP")} close={()=>move(false)}><form onSubmit={e=>{
      e.preventDefault();const form=new FormData(e.currentTarget),r=props.routers.find(r=>r.id===current);if(!r)return;
      const num=(key:string)=>form.get(key)?Number(form.get(key)):null;
      void run(async()=>{const out=await post(current,"assign",{branch_id:num("branch_id"),pop_id:num("pop_id"),previous_branch:r.branch_id,previous_pop:r.pop_id});move(false);await props.onRefresh();return out.message});
    }}><NetworkLocationFields branches={props.branches} pops={props.pops} allowUnassigned initial={props.routers.find(r=>r.id===current)}/><button disabled={busy}>{t("Save location")}</button></form></WorkspaceDialog>}
    {editor!==null&&snapshot[editor]?.rights.edit&&<WorkspaceDialog title={t("Modes, priorities & visibility")} close={()=>edit(null)}><PolicyEditor snapshot={snapshot[editor]} save={async policy=>{await post(editor,"save",{policy,revision:snapshot[editor].revision});edit(null);refresh(n=>n+1);report("Router settings saved.")}}/></WorkspaceDialog>}</section>;
}

function PppoeMacBindingForm({row,save}:{row:ResultRow;save:(callerId:string)=>Promise<void>}){
  const {t}=useUiLanguage();
  const beginLoading=useBeginUiAction(),posting=useRef(false);
  const [mode,setMode]=useState<"bind"|"unbind">("bind"),[callerId,setCallerId]=useState(row.caller_id??""),[busy,setBusy]=useState(false),[error,setError]=useState("");
  return <form data-section-key="mikrotik-pppoe-mac-binding" onSubmit={async e=>{e.preventDefault();if(posting.current||busy)return;posting.current=true;const endLoading=beginLoading();setBusy(true);setError("");try{await save(mode==="unbind"?"":callerId.trim().toUpperCase())}catch(err){setError(err instanceof Error?err.message:"MAC binding request failed.")}finally{endLoading();posting.current=false;setBusy(false)}}}>
    <p>{row.name}</p><p>{t("This queues the current ERP PPPoE settings with your explicit MAC choice. A changed binding reconnects the active PPPoE session after the router applies it.")}</p>
    <fieldset disabled={busy}><legend>{t("Allowed client MAC")}</legend><label><input type="radio" name="caller-id-mode" checked={mode==="bind"} onChange={()=>setMode("bind")}/>{t("Bind a specific MAC")}</label>
    <label><input type="radio" name="caller-id-mode" checked={mode==="unbind"} onChange={()=>setMode("unbind")}/>{t("Remove the MAC restriction")}</label>
    {mode==="bind"&&<label>{t("MAC address")}<input name="pppoe_caller_id" value={callerId} onChange={e=>setCallerId(e.target.value)} placeholder="AA:BB:CC:DD:EE:FF" pattern="[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){5}" maxLength={17} required autoComplete="off"/></label>}
    <LoadingSubmitButton pending={busy} pendingLabel={t("Queuing…")}>{mode==="unbind"?t("Sync PPPoE + remove MAC binding"):t("Sync PPPoE + MAC")}</LoadingSubmitButton></fieldset>{error&&<p role="alert">{t(error)}</p>}
  </form>;
}

function RouterEnrollment({pair}:{pair:{id:number;agent:string;monitor:string;telemetryId:number}}){
  return <MikrotikOneLineInstaller routerId={pair.id} token={pair.agent}/>;
}
type AccountingRow={router_id:number;accounting_enabled:number;session_enabled:number;usage_enabled:number;flow_enabled:number;nat_enabled:number;dns_enabled:number;sampling_interval_seconds:number;retention_days:number};
export function RouterAccountingForm({id,name}:{id:number;name:string}){
  const {t}=useUiLanguage();
  const beginLoading=useBeginUiAction(),posting=useRef(false);
  const [row,setRow]=useState<AccountingRow|null>(null),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false);
  useEffect(()=>{const c=new AbortController();setRow(null);setNotice("");
    fetchResult<{routers:AccountingRow[]}>("/api/btrc-accounting-settings",{signal:c.signal}).then(data=>{
      if(c.signal.aborted)return;const r=data.routers.find(r=>r.router_id===id);if(r)setRow(r);else setNotice("Accounting is unavailable for this router.");
    }).catch(e=>{if(!c.signal.aborted)setNotice(String(e))});return()=>c.abort()},[id]);
  const fields={accounting_enabled:"Accounting",session_enabled:"Sessions",usage_enabled:"Usage",flow_enabled:"Traffic flow",nat_enabled:"NAT records",dns_enabled:"DNS records"} as const;
  return <form onSubmit={async e=>{e.preventDefault();if(!row||posting.current||busy)return;posting.current=true;const endLoading=beginLoading();setBusy(true);try{
    const result=await fetchResult<{message:string}>("/api/btrc-accounting-settings",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(row)});setNotice(result.message);
  }catch(err){setNotice(String(err))}finally{endLoading();posting.current=false;setBusy(false)}}}><h3>{name}</h3>{row&&<fieldset disabled={busy}><legend>{t("ERP accounting capture")}</legend>
    {(Object.keys(fields) as (keyof typeof fields)[]).map(k=><label key={k}><input type="checkbox" checked={!!row[k]} onChange={e=>setRow({...row,[k]:Number(e.target.checked)})}/>{t(fields[k])}</label>)}
    <label>{t("Sampling interval (seconds)")} <input type="number" required value={row.sampling_interval_seconds} onChange={e=>setRow({...row,sampling_interval_seconds:Number(e.target.value)})}/></label>
    <LoadingSubmitButton pending={busy}>{t("Save accounting settings")}</LoadingSubmitButton></fieldset>}{notice&&<p role="status">{t(notice)}</p>}</form>;
}
