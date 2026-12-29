import {useLocalSettingsControls} from "../components/StudioWorkspace";
import { StudioTable } from "../components/StudioTable";
import {ReferenceIcon,MetricTile} from "../components/ReferenceDesign";
import {canManageCollector} from "../lib/collector-profiles.server";
import {RouterCardReadings} from "../components/RouterCardReadings";
import {RouterLiveReadings,RouterPingSummary} from "../components/RouterLiveReadings";
import {RouterActionFeedback,RouterActionSpinner} from "../components/RouterActionFeedback";
import {RouterTunnelSetup} from "../components/RouterTunnelSetup";
import {actionFeedback,type RouterActionFeedback as ActionFeedback,type RouterActionResult,type RouterLiveData} from "../lib/router-workspace-display";
import {AddVendorProfile} from "../components/AddVendorProfile";
import {useEffect,useRef,useState} from "react";
import {useLoaderData,useNavigation,useRevalidator,useSearchParams,type LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";
import {deviceContext,deviceInventory} from "../lib/device-workspace.server";
import {allowed,deviceModes,families,normalizeInventoryView,rightsKeys,tabs,type Device,type Family,type Inventory,type InventoryView,type Tab} from "../lib/device-workspace";
import {NeighborTable} from "../components/NeighborTable";
import type {NeighborPage} from "../lib/mikrotik-neighbors";
import {WorkspaceDialog} from "../components/MikrotikWorkspace";
import {DeviceForm} from "../components/DeviceForm";
import {routerJson} from "../components/MikrotikRouterForm";
import {NetworkBackupRequest} from "../components/NetworkConfigBackups";
import {RouterCollectionSettings} from "../components/RouterCollectionSettings";
import type {networkBackupBoard} from "../lib/network-config-backup.server";
import {frozenIngressEnabled,type FrozenIngestEnv} from "../../workers/lib/mikrotik-frozen-ingest";
import {useUiLanguage} from "../lib/use-ui-language";
import "../components/mikrotik-workspace.css";

export async function loader({request,context}:LoaderFunctionArgs){
  const env=context.cloudflare.env as AuthEnv,actor=await getStaffSession(env,request);
  if(!actor)throw new Response("Sign in required.",{status:401});
  const inventory=await deviceInventory(env,await deviceContext(env,actor),normalizeInventoryView(new URL(request.url).searchParams.get("inventory_view")));
  const canBackup=hasPermission(actor,"backup.view")&&hasPermission(actor,"backup.manage");
  const backupEnv=env as FrozenIngestEnv;
  return {...inventory,canManageProfiles:canManageCollector(env,actor),canBackup,
    canRouterBackup:canBackup&&inventory.canAdmin&&["admin","super_admin"].includes(actor.role)&&hasPermission(actor,"network.mikrotik.manage")&&
      frozenIngressEnabled(backupEnv,request)&&!!backupEnv.BACKUPS&&/^[a-f0-9]{64}$/i.test(backupEnv.BACKUP_ENCRYPTION_KEY||"")};
}
type Row={id?:number;name:string;kind?:string;status?:string;package_name?:string;details?:string;disabled?:number};
type Records={rows:Row[];hasMore:boolean;inventoryGeneration?:string|null;inventoryChanged?:boolean;neighbors?:NeighborPage;rights?:{create:boolean;edit:boolean;profiles:boolean;update:boolean};policy?:{push:boolean;pull:boolean};packages?:{id:number;name:string}[]};
const identity=(d:Device)=>d.family+"-"+d.id;
const send=<T,>(url:string,body:unknown)=>routerJson<T>(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
export default function Devices(){
 const data=useLoaderData<typeof loader>(),navigation=useNavigation(),[params,setParams]=useSearchParams();
 const inventoryView=data.inventoryView??"active";
 const pendingView=navigation.location?.pathname==="/network/devices"?normalizeInventoryView(new URLSearchParams(navigation.location.search).get("inventory_view")):inventoryView;
 return <DeviceWorkspace key={inventoryView} data={data} inventoryPending={pendingView!==inventoryView} onInventoryViewChange={next=>{
   const query=new URLSearchParams(params);query.set("inventory_view",next);setParams(query,{preventScrollReset:true});
 }}/>;
}
export function DeviceWorkspace({data,oracle=false,onInventoryViewChange,inventoryPending=false}:{data:Inventory & {canManageProfiles:boolean;canBackup?:boolean;canRouterBackup?:boolean};oracle?:boolean;onInventoryViewChange?:(view:InventoryView)=>void;inventoryPending?:boolean}){
 const configuring=useLocalSettingsControls();
 const revalidate=useRevalidator();
 const {language,t:ui}=useUiLanguage(),tr=(en:string,bn:string)=>language==="bn"?bn:en;
 const [backupData,setBackupData]=useState<Awaited<ReturnType<typeof networkBackupBoard>>|null>(null),[backupDevice,setBackupDevice]=useState<Device|null>(null);
 const [filter,setFilter]=useState<Family|"all">("all"),[selected,select]=useState(""),[tab,openTab]=useState<Tab>("setup");
 const [form,edit]=useState<Device|"new"|null>(null),[settings,configure]=useState<string[]|null>(null),[notice,report]=useState(""),[busy,pending]=useState(false);
 const [vendorOpen,openVendor]=useState(false);
 const actionLock=useRef(false);
 const actionLife=useRef({active:true});
 useEffect(()=>{actionLife.current.active=true;return()=>{actionLife.current.active=false;};},[]);
 const [rowActivity,setRowActivity]=useState<{key:string;op:string}|null>(null),[rowResults,setRowResults]=useState<Record<string,ActionFeedback>>({});
 const [liveReadings,setLiveReadings]=useState<{seed:Inventory["devices"];rows:Record<number,RouterLiveData|null>}|null>(null);
 const [collectionId,editCollection]=useState<number|null>(null);
 const [tunnelId,editTunnel]=useState<number|null>(null);
 const [batch,refresh]=useState(0),[recordPage,records]=useState<{scope:string;page:number;data:Records}|null>(null),[page,setPage]=useState(0),[link,setLink]=useState<Row|null>(null),[client,setClient]=useState("");
 const inventoryGeneration=useRef<{scope:string;generation:string|null|undefined}|null>(null);
 const [checked,check]=useState<Row[]>([]);
 const archived=data.inventoryView==="archived";
 const operational=!archived&&!inventoryPending;
 const permitted=(key:string)=>allowed(data.disabled,key);
 const [deviceSearch,setDeviceSearch]=useState("");
 const inventory=inventoryPending?[]:data.devices.filter(d=>filter==="all"||filter===d.family);
 const shown=inventory.filter(d=>!deviceSearch.trim()||[d.name,d.vendor,d.location,d.role].some(v=>String(v??"").toLowerCase().includes(deviceSearch.trim().toLowerCase())));
 const current=shown.find(d=>identity(d)===selected)??shown[0];
 const visibleTabs=(Object.keys(tabs) as Tab[]).filter(k=>permitted("tab."+k)&&(!["clients","unmapped"].includes(k)||data.canClients));
 const view=archived?(visibleTabs.includes("setup")?"setup":undefined):visibleTabs.includes(tab)?tab:visibleTabs[0];
 const pageScope=(current?identity(current):"")+":"+view,result=recordPage?.scope===pageScope&&recordPage.page===page?recordPage.data:null;
 useEffect(()=>{
   if(!data.canBackup||!operational){setBackupData(null);return;}
   const controller=new AbortController();
   void routerJson<Awaited<ReturnType<typeof networkBackupBoard>>>("/api/backup-settings?view=network",{signal:controller.signal,cache:"no-store"})
     .then(board=>{if(!controller.signal.aborted)setBackupData(board);}).catch(()=>{if(!controller.signal.aborted)setBackupData(null);});
   return()=>controller.abort();
 },[data.canBackup,operational,batch]);
 useEffect(()=>{check([]);setPage(0);setLink(null)},[current?.id,current?.family,view]);
 useEffect(()=>{
   records(null);if(!operational||!current||!view||view==="setup")return;
   const ctrl=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
   const url=current.family==="mikrotik"?"/api/mikrotik/workspace?router_id="+current.id+"&tab="+view:"/api/network/devices?id="+current.id+"&family="+current.family+"&tab="+view;
   const paged=current.family==="mikrotik"&&(view==="discovery"||view==="unmapped"),scope=identity(current)+":"+view;
   if(inventoryGeneration.current?.scope!==scope){inventoryGeneration.current={scope,generation:undefined};if(page){setPage(0);return;}}
   const load=async()=>{try{
     const generation=paged?inventoryGeneration.current?.generation:undefined;
     let next=await routerJson<Records>(url+"&page="+page+(generation!==undefined?"&generation="+encodeURIComponent(generation??""):""),{signal:ctrl.signal});
     if(ctrl.signal.aborted)return;
     if(next.inventoryChanged){
       inventoryGeneration.current={scope,generation:undefined};records(null);check([]);setLink(null);report("Inventory refreshed. Showing the first page.");
       if(page){setPage(0);return;}
       next=await routerJson<Records>(url+"&page=0",{signal:ctrl.signal});
       if(ctrl.signal.aborted)return;
       if(next.inventoryChanged)throw Error("Inventory is updating. Please retry shortly.");
     }
     inventoryGeneration.current={scope,generation:next.inventoryGeneration};records({scope,page,data:next});
   }catch(e){if(!ctrl.signal.aborted){records(null);report(e instanceof Error?e.message:"Data unavailable.");}}
     finally{if(!ctrl.signal.aborted&&current.interval)timer=setTimeout(load,current.interval*1000)}};
   void load();return()=>{ctrl.abort();clearTimeout(timer)};
 },[current?.id,current?.family,current?.interval,view,page,batch,operational]);
 async function run(work:()=>Promise<string>){if(actionLock.current||!actionLife.current.active)return;actionLock.current=true;pending(true);report("");try{const message=await work();if(actionLife.current.active){report(message);refresh(n=>n+1);await revalidate.revalidate();}}catch(e){if(actionLife.current.active)report(e instanceof Error?e.message:"Operation failed.")}finally{actionLock.current=false;if(actionLife.current.active)pending(false)}}
 async function operationResult(d:Device,op:string,fields:Record<string,unknown>={}){
   const mk=d.family==="mikrotik";return send<RouterActionResult>(mk?"/api/mikrotik/workspace":"/api/network/devices",mk?{router_id:d.id,op:({sync:"discover",probe:"test"} as Record<string,string>)[op]??op,...fields}:{id:d.id,family:d.family,requestId:crypto.randomUUID(),op,...fields});
 }
 async function operation(d:Device,op:string,fields:Record<string,unknown>={}){
   return (await operationResult(d,op,fields)).message;
 }
 async function runDeviceAction(d:Device,op:"probe"|"sync"){
   if(actionLock.current||!actionLife.current.active)return;actionLock.current=true;pending(true);report("");const key=identity(d);setRowActivity({key,op});setRowResults(previous=>{const next={...previous};delete next[key];return next;});
   try{const result=actionFeedback(op,await operationResult(d,op));if(actionLife.current.active){setRowResults(previous=>({...previous,[key]:result}));refresh(n=>n+1);await revalidate.revalidate();}}
   catch(error){if(actionLife.current.active)setRowResults(previous=>({...previous,[key]:{tone:"error",title:op==="probe"?"Connection test failed":"Sync failed",detail:error instanceof Error?error.message:"Operation failed."}}));}
   finally{actionLock.current=false;if(actionLife.current.active){pending(false);setRowActivity(null);}}
 }
 function choose(d:Device,k:Tab){select(identity(d));openTab(k);setPage(0);report("")}
 const showAction=(key:string,d:Device)=>operational&&d.canEdit&&permitted("action."+key)&&(key!=="sync"||d.collection?.discovery!==false);
 const collectionDevice=data.devices.find(d=>d.family==="mikrotik"&&d.id===collectionId&&showAction("edit",d));
 const tunnelDevice=data.devices.find(d=>d.family==="mikrotik"&&d.id===tunnelId&&showAction("edit",d)&&d.modes.some(mode=>mode.key==="tunnel_rest"&&mode.enabled));
 const canQuickBackup=(d:Device)=>operational&&data.canBackup&&d.canEdit&&permitted("action.export")&&(d.family==="mikrotik"
   ?data.canRouterBackup&&d.modes.some(m=>m.enabled&&m.key==="outbound_agent")
   :backupData?.available&&backupData.enabled&&backupData.storageReady&&backupData.devices.some(x=>x.id===d.id&&x.family===d.family&&x.canCapture)&&backupData.profiles.some(p=>p.vendor_key===d.vendorKey&&p.enabled));
 const selectedRows=(r:Row)=>checked.some(x=>x.name===r.name&&x.kind===r.kind&&x.id===r.id);
 const setDone=()=>{edit(null);report("Device saved.");void revalidate.revalidate();refresh(n=>n+1)};
 return <section className="mk-workspace" data-erp-style="network.all-devices"><header className="mk-w-head"><h1><span className="ref-heading-icon"><ReferenceIcon name="network"/></span>{tr("Network Workspace","নেটওয়ার্ক ওয়ার্কস্পেস")}</h1><div>
 {operational&&data.canManageProfiles&&view==="setup"&&permitted("action.vendor_profiles")&&data.vendors.some(v=>["switch","olt"].includes(v.family))&&<button onClick={()=>openVendor(true)}>{ui("+ Add Vendor Profile")}</button>} {configuring&&data.canAdmin&&!inventoryPending&&<button onClick={()=>configure([...data.disabled])}>{ui("Visibility settings")}</button>} {operational&&view==="setup"&&data.canAdd.length>0&&<button className="mk-w-primary" onClick={()=>edit("new")}>{ui("+ Add Device")}</button>}
 {view==="setup"&&permitted("action.sync")&&shown.some(d=>showAction("sync",d))&&<button disabled={busy} onClick={()=>void run(async()=>{const messages=[];for(const d of shown.filter(d=>showAction("sync",d)&&["pull","both"].includes(d.direction))){try{messages.push(d.name+" · "+await operation(d,"sync"))}catch(e){messages.push(d.name+" · "+(e instanceof Error?e.message:"Failed"))}}return messages.join(" / ")})}>{ui("Sync All Now")}</button>}</div></header>
 {permitted("tab.setup")&&<nav className="mk-w-category-tabs" aria-label={ui("Device categories")} data-menu-key="network.device-categories">{(["all",...Object.keys(families)] as ("all"|Family)[]).filter(k=>k==="all"||data.vendors.some(v=>v.family===k)).map(k=><button key={k} aria-current={filter===k&&view==="setup"?"page":undefined} onClick={()=>{setFilter(k);select("");openTab("setup");report("")}}>{ui(k==="all"?"All Devices":families[k])} <span>{data.devices.filter(d=>k==="all"||d.family===k).length}</span></button>)}</nav>}
 {view==="setup"&&operational&&<><div className="ref-network-kpis"><MetricTile icon="stack" label={tr("Devices","ডিভাইস")} value={inventory.length}/><MetricTile icon="online" tone="green" label={tr("Online","অনলাইন")} value={inventory.filter(d=>d.online===true).length}/><MetricTile icon="offline" tone="red" label={tr("Offline","অফলাইন")} value={inventory.filter(d=>d.online===false).length}/><MetricTile icon="clock" tone="amber" label={tr("Unverified","যাচাই হয়নি")} value={inventory.filter(d=>d.online==null).length}/></div><label className="ref-device-search"><ReferenceIcon name="search"/><input type="search" value={deviceSearch} onChange={e=>setDeviceSearch(e.target.value)} aria-label={tr("Search devices","ডিভাইস খুঁজুন")} placeholder={tr("Search device name, location, vendor…","নাম, অবস্থান, ভেন্ডর দিয়ে খুঁজুন…")}/></label></>}
 <div className="mk-w-split mk-w-wide-workspace"><aside aria-label={ui("Device operations")}><h2>{ui("Operations")}</h2>
 {operational&&view&&view!=="setup"&&shown.map(d=><button key={identity(d)} aria-current={current===d?"page":undefined} onClick={()=>select(identity(d))}>{d.name}</button>)}
<nav aria-label={ui("Device workspace")}>{visibleTabs.filter(k=>k!=="setup").map(k=><button key={k} disabled={inventoryPending||archived} aria-current={view===k?"page":undefined} onClick={()=>{openTab(k);report("")}}>{ui(tabs[k])}</button>)}</nav>
 {data.inventoryView&&onInventoryViewChange&&<div className="mk-w-inventory-filter" data-menu-key="network.inventory.filter">
   <label htmlFor="network-inventory-view">{tr("Inventory view","ইনভেন্টরি দেখুন")}</label>
   <select id="network-inventory-view" value={data.inventoryView} disabled={inventoryPending} onChange={e=>onInventoryViewChange(normalizeInventoryView(e.target.value))}>
     <option value="active">{tr("Active","সক্রিয়")}</option><option value="hidden">{tr("Hidden","লুকানো")}</option><option value="archived">{tr("Inactive","নিষ্ক্রিয়")}</option>
   </select>
 </div>}</aside>
    <main>
 {notice&&<p role="status">{notice}</p>}
 {operational&&vendorOpen&&<WorkspaceDialog title={ui("Add Vendor Profile")} close={()=>openVendor(false)}><AddVendorProfile vendors={data.vendors} close={()=>openVendor(false)} saved={name=>{openVendor(false);report(name+" added to the device vendor list.");void revalidate.revalidate()}}/></WorkspaceDialog>}
 {inventoryPending?<p role="status">{tr("Loading inventory…","ইনভেন্টরি লোড হচ্ছে…")}</p>:view==="setup"?<>{operational&&<RouterPingSummary routers={shown.filter(d=>d.family==="mikrotik"&&d.collection?.ping).map(d=>({id:d.id,name:d.name,readings:liveReadings?.seed===data.devices?liveReadings.rows[d.id]:null}))}/>}<div className="mk-w-grid mk-w-wide-grid">{!shown.length&&<p>{tr("No devices in this inventory view.","এই ইনভেন্টরি তালিকায় কোনো ডিভাইস নেই।")}</p>}{shown.map(d=>{const renderHeader=(online:boolean|null)=><header><span className="ref-device-symbol"><ReferenceIcon name={d.family==="mikrotik"?"router":"server"}/></span><div><span className="router-role-badge">{d.role?ui(d.role):d.vendor}</span><h3>{d.name}</h3><small>{[d.vendor,d.family==="mikrotik"?tr("Router ID","রাউটার আইডি")+": #"+d.id:null,d.location?tr("Location","অবস্থান")+": "+d.location:null].filter(Boolean).join(" · ")}</small></div><strong className="device-pill" data-status={archived?"Archived":online===true?"Active":online===false?"Offline":"Standby"}>{archived?(d.family==="mikrotik"?tr("Inactive","নিষ্ক্রিয়"):tr("Archived","আর্কাইভ করা")):online===null?tr("Unverified","যাচাই হয়নি"):online?tr("Online","অনলাইন"):tr("Offline","অফলাইন")}</strong></header>;return <article key={identity(d)} className="router-wide-card" data-section-key="network.device.card">
 {!archived&&d.card?<RouterCardReadings routerId={d.id} data={d.card} modes={d.modes.filter(m=>m.enabled).map(m=>({key:m.key,label:deviceModes[m.key]}))} interval={d.interval} layout="wide" renderHeader={card=>renderHeader(card.online)} telemetry={d.collection&&(d.collection.ping||d.collection.graph)?<RouterLiveReadings id={d.id} interval={d.interval} ping={d.collection.ping} graph={d.collection.graph} scope={d} onReadings={(id,value)=>setLiveReadings(previous=>({seed:data.devices,rows:{...(previous?.seed===data.devices?previous.rows:{}),[id]:value}}))}/>:undefined}/>:<div className="router-wide-content" data-has-telemetry="false"><div className="router-wide-identity">{renderHeader(d.online)}<div className="mk-w-modes">{d.modes.filter(x=>x.enabled).map((m,i)=><span key={m.key} className="mk-w-pill">{i+1}. {ui(deviceModes[m.key])}</span>)}</div></div><div className="router-wide-metrics">
 <dl>{Object.entries(d.metrics).map(([k,val])=><div key={k}><dt>{ui(k)}</dt><dd>{val??"—"}</dd></div>)}<div><dt>{ui("Last observation")}</dt><dd>{d.seen??"—"}</dd></div><div><dt>{ui("Polling interval")}</dt><dd>{d.interval?d.interval+" s":"—"}</dd></div></dl></div></div>}
 <RouterActionFeedback feedback={rowResults[identity(d)]}/><footer>{showAction("probe",d)&&<button name={"device_test_"+identity(d)} data-menu-key="network.device.test" disabled={busy} aria-busy={rowActivity?.key===identity(d)&&rowActivity.op==="probe"} onClick={()=>void runDeviceAction(d,"probe")}>{rowActivity?.key===identity(d)&&rowActivity.op==="probe"?<><RouterActionSpinner/>{ui("Testing…")}</>:ui("Test Connection")}</button>}
 {operational&&d.canEdit&&(d.family==="switch"||d.family==="olt")&&<a href={"/network/olt-switch?device=inventory%3A"+d.id}>{ui("SNMP polling & live test")}</a>}{operational&&oracle&&d.canEdit&&(d.family==="switch"||d.family==="olt")&&<a href={"/network/nms?device_id="+d.id+"#nms-devices"}>{ui("Oracle SNMP connection settings")}</a>}
 {d.family==="mikrotik"&&showAction("installer",d)&&d.modes.some(m=>m.enabled&&m.key==="outbound_agent")&&<a href={"/modules/mikrotik?router_id="+d.id+"&installer=1"}>{tr("1-Line Installer","১-লাইনের ইনস্টলার")}</a>}
 {d.family==="mikrotik"&&showAction("edit",d)&&<button data-menu-key="network-mikrotik-discovery-settings" onClick={()=>editCollection(d.id)}>{tr("Discovery & Monitoring","ডিসকভারি ও মনিটরিং")}</button>}
 {showAction("edit",d)&&(d.family==="mikrotik"?<a data-menu-key="network.device.modes" href={"/modules/mikrotik?router_id="+d.id+"&modes=1"}>{ui("Modes & Priorities")}</a>:<button data-menu-key="network.device.modes" onClick={()=>edit(d)}>{ui("Modes & Priorities")}</button>)}
 {d.family==="mikrotik"&&showAction("edit",d)&&d.modes.some(mode=>mode.key==="tunnel_rest"&&mode.enabled)&&<button name={"device_tunnel_"+d.id} data-menu-key="network.device.tunnel-setup" onClick={()=>editTunnel(d.id)}>{ui("VPN / Tunnel Setup")}</button>}
 {operational&&visibleTabs.includes("discovery")&&<button onClick={()=>choose(d,"discovery")}>{ui("Auto-Discovery")}</button>}{showAction("edit",d)&&<button onClick={()=>edit(d)}>{ui("Edit")}</button>}{canQuickBackup(d)&&<button data-menu-key="backup.network.quick" disabled={busy} onClick={()=>setBackupDevice(d)}>{tr("Backup","ব্যাকআপ")}</button>}{showAction("sync",d)&&<button name={"device_sync_"+identity(d)} data-menu-key="network.device.sync" className="mk-w-primary" disabled={busy} aria-busy={rowActivity?.key===identity(d)&&rowActivity.op==="sync"} onClick={()=>void runDeviceAction(d,"sync")}>{rowActivity?.key===identity(d)&&rowActivity.op==="sync"?<><RouterActionSpinner/>{ui("Syncing…")}</>:ui("Sync Now")}</button>}</footer></article>;})}</div></>:
 current&&view?<><div className="mk-w-toolbar"><h2>{ui(tabs[view])} · {current.name}</h2>
 {view==="discovery"&&showAction("sync",current)&&<button disabled={busy} onClick={()=>void run(()=>operation(current,"sync"))}>{ui("Sync inventory")}</button>}
 {current.family==="mikrotik"&&view==="clients"&&showAction("export",current)&&result?.rights?.update&&result.policy?.push&&<button disabled={!checked.length||busy} onClick={()=>void run(()=>operation(current,"export",{ids:checked.map(r=>r.id)}))}>{ui("Export selected")}</button>}
 {current.family==="mikrotik"&&view==="unmapped"&&showAction("import",current)&&result?.rights?.create&&result.policy?.pull&&<button disabled={!checked.length||busy} onClick={()=>void run(async()=>{const messages=[];for(const kind of new Set(checked.map(r=>r.kind)))messages.push(await operation(current,"import",{names:checked.filter(r=>r.kind===kind).map(r=>r.name),kind,job_id:crypto.randomUUID()}));return messages.join(" / ")})}>{ui("Add selected to ERP")}</button>}</div>
 {result?.neighbors&&view==="discovery"&&<NeighborTable data={result.neighbors}/>}
 {result?<><div className="mk-w-table"><StudioTable tableId="t1"><thead><tr><th>{ui("Name")}</th><th>{ui("Type / status")}</th><th>{ui("Actions")}</th></tr></thead><tbody>{result.rows.map(r=><tr key={r.id??r.kind+":"+r.name}><td>
 {current.family==="mikrotik"&&["clients","unmapped"].includes(view)&&<input type="checkbox" aria-label={ui("Select")+" "+r.name} checked={selectedRows(r)} onChange={e=>check(e.target.checked?[...checked,r]:checked.filter(x=>x!==checked.find(y=>y.id===r.id&&y.kind===r.kind&&y.name===r.name)))}/>} {r.name}</td><td>{[r.kind,r.status,r.details,r.package_name].filter(Boolean).join(" · ")}</td><td>
 {view==="queue"&&["failed","pending"].includes(r.status??"")&&showAction(r.status==="failed"?"retry":"cancel",current)&&<button disabled={busy} onClick={()=>void run(()=>operation(current,r.status==="failed"?"retry":"cancel",current.family==="mikrotik"?{id:r.id}:{subject:r.id}))}>{r.status==="failed"?ui("Retry"):ui("Cancel")}</button>}
 {view==="discovery"&&current.family==="mikrotik"&&showAction("map",current)&&result.rights?.profiles&&["profile","pool","queue"].includes(r.kind??"")&&<select aria-label={ui("Map")+" "+r.name} value={result.packages?.find(p=>p.name===r.package_name)?.id??""} onChange={e=>void run(()=>operation(current,"map",{name:r.name,kind:r.kind,package_id:Number(e.target.value)}))}><option value="">{ui("Choose package")}</option>{result.packages?.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select>}
 {view==="unmapped"&&current.family==="olt"&&showAction("map",current)&&data.canUpdateClients&&<button onClick={()=>{setLink(r);setClient("")}}>{ui("Link ERP client")}</button>}
 {view==="unmapped"&&current.family==="mikrotik"&&result.rights?.update&&result.policy?.push&&[r.disabled?"enable":"disable","remove"].filter(k=>showAction(k,current)).map(k=><button key={k} disabled={busy} onClick={()=>{if(k!=="remove"||window.confirm("Remove "+r.name+" from "+current.name+"?"))void run(()=>operation(current,k,{kind:r.kind,names:[r.name]}))}}>{k}</button>)}</td></tr>)}</tbody></StudioTable>{!result.rows.length&&<p>{ui("No records on this page.")}</p>}</div>
 {(page>0||result.hasMore||result.neighbors?.hasMore)&&<footer><button disabled={!page} onClick={()=>setPage(page-1)}>{ui("Previous")}</button><span>{ui("Page")} {page+1}</span><button disabled={!result.hasMore&&!result.neighbors?.hasMore} onClick={()=>setPage(page+1)}>{ui("Next")}</button></footer>}</>:!notice&&<p>{ui("Loading device records…")}</p>}</>:<p>{ui("No device available for this view.")}</p>}</main></div>
 {operational&&form!==null&&<WorkspaceDialog title={form==="new"?ui("Add Device"):ui("Edit Device")} close={()=>edit(null)}><DeviceForm data={data} device={form==="new"?null:form} close={()=>edit(null)} saved={setDone}/></WorkspaceDialog>}
 {collectionDevice&&<WorkspaceDialog title={tr("Discovery & Monitoring","ডিসকভারি ও মনিটরিং")} close={()=>{editCollection(null);void revalidate.revalidate();refresh(n=>n+1)}}><RouterCollectionSettings key={collectionDevice.id} kind="inventory" id={collectionDevice.id} name={collectionDevice.name} canManage/></WorkspaceDialog>}
 {tunnelDevice&&<WorkspaceDialog title={ui("VPN / Tunnel Setup")} close={()=>editTunnel(null)}><RouterTunnelSetup key={tunnelDevice.id} routerId={tunnelDevice.id} routerName={tunnelDevice.name} routerOsVersion={typeof tunnelDevice.card?.metrics.RouterOS==="string"?tunnelDevice.card.metrics.RouterOS:null}/></WorkspaceDialog>}
 {operational&&backupDevice&&<WorkspaceDialog title={tr("Device backup","ডিভাইস ব্যাকআপ")} close={()=>setBackupDevice(null)}><NetworkBackupRequest data={backupData} device={backupDevice} canRouterExport={data.canRouterBackup} onRequested={()=>refresh(n=>n+1)}/></WorkspaceDialog>}
 {operational&&link&&current&&<WorkspaceDialog title={ui("Link {name} to ERP").replace("{name}",()=>link.name)} close={()=>setLink(null)}><form onSubmit={e=>{e.preventDefault();void run(async()=>{const msg=await operation(current,"map",{subject:link.id,username:client});setLink(null);return msg})}}><label>{ui("Client PPPoE username")}<input value={client} onChange={e=>setClient(e.target.value)} required/></label><button disabled={busy}>{ui("Save mapping")}</button></form></WorkspaceDialog>}
 {configuring&&!inventoryPending&&settings&&<WorkspaceDialog title={ui("Workspace visibility")} close={()=>configure(null)}><fieldset><legend>{ui("Visible for this installation")}</legend>{rightsKeys.map(k=><label key={k}><input type="checkbox" checked={!settings.includes(k)} onChange={e=>configure(e.target.checked?settings.filter(x=>x!==k):[...settings,k])}/>{k}</label>)}</fieldset><button disabled={busy} onClick={()=>void run(async()=>{const r=await send<{message:string}>("/api/network/devices",{op:"visibility",disabled:settings});configure(null);return r.message})}>{ui("Save visibility")}</button></WorkspaceDialog>}
 </section>;
}
