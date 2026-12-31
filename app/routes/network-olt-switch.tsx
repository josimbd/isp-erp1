import {showJoslinkActivation} from "../lib/joslink-license-client";
import {useEffect,useRef,useState} from "react";
import {Link,useLoaderData,useLocation,type LoaderFunctionArgs} from "react-router";
import {canOperateCollector} from "../lib/collector-profiles.server";
import {inventory,staffScope,type OltEnv} from "../lib/olt-switch-inventory.server";
import {useUiLanguage} from "../lib/use-ui-language";
import {useBeginUiAction} from "../components/GlobalLoadingProvider";
import {LoadingSubmitButton} from "../components/LoadingSubmitButton";
import {LoadingSkeleton} from "../components/LoadingSkeleton";
import {categories,snmpTestWaitSeconds,type Device,type Detail,type Inventory} from "../lib/olt-switch";
import {OltSwitchForm,VendorProfileForm,type MibVendor} from "../components/OltSwitchForm";
import "./network-olt-switch.css";

export async function loader({context,request}:LoaderFunctionArgs){const env=context.cloudflare.env as OltEnv,s=await staffScope(env,request);
 const category=new URL(request.url).searchParams.get("category"),data=await inventory(env,s);
 if(category==="SWITCH"&&!s.grant("switch","view"))throw new Response("Switch view permission required",{status:403});
 return {...data,selectedCategory:category==="SWITCH"?"SWITCH":null,canConfigureOracle:await canOperateCollector(env,s.actor),showVendorProfiles:category!=="SWITCH"&&s.grant("olt","view")&&!s.disabled.includes("action.vendor_profiles")}}
const base="/api/olt-switches";
async function api<T>(url:string,method="GET",body?:unknown,signal?:AbortSignal):Promise<T>{
 const res=await fetch(url,{method,credentials:"same-origin",cache:"no-store",signal,headers:body?{"Content-Type":"application/json"}:undefined,body:body?JSON.stringify(body):undefined});
 const value=await res.json().catch(()=>({}));showJoslinkActivation(res.status,value);if(!res.ok)throw Error((value as {error?:string}|null)?.error||"Device service unavailable.");return value as T;
}
type Tab="ports"|"onus"|"uplinks";
export default function OltSwitchPage(){
 return <OltSwitchInspector initial={useLoaderData<typeof loader>()}/>;
}
export function OltSwitchInspector({initial,oracleHost=false}:{oracleHost?:boolean;initial:Inventory&{showVendorProfiles:boolean;canConfigureOracle?:boolean;selectedCategory?:string|null}}){
 const {t:ui,language}=useUiLanguage(),bn=language==="bn",l=(en:string,b:string)=>bn?b:en;
 const beginLoading=useBeginUiAction(),posting=useRef(false);
 const [activeAction,setActiveAction]=useState<"refresh"|"test"|"oracle-start"|null>(null);
 const query=new URLSearchParams(useLocation().search),requested=query.get("device"),switchOnly=initial.selectedCategory==="SWITCH";
 const [data,setData]=useState<Inventory>(initial),[id,select]=useState<string|null>(requested?(initial.devices.some(dev=>dev.id===requested&&(!switchOnly||dev.device_category==="SWITCH"))?requested:null):(switchOnly?initial.groups.SWITCH[0]?.id:initial.groups.OLT[0]?.id??initial.devices[0]?.id)??null);
 const [detail,setDetail]=useState<Detail|null>(null),[tab,setTab]=useState<Tab>(initial.devices.find(device=>device.id===id)?.device_category==="OLT"?"onus":"ports"),[page,setPage]=useState(0),[reload,refresh]=useState(0),[error,setError]=useState(""),[message,notice]=useState(""),[busy,setBusy]=useState(false);
 const [test,setTest]=useState<{device:string;id:string;until:number}|null>(null);
 const [form,setForm]=useState<"add"|"edit"|"ro"|null>(requested&&query.get("edit")==="snmp"?"edit":query.get("add")==="olt"&&initial.canAdd.includes("OLT")?"add":null),[token,setToken]=useState(""),[confirm,setConfirm]=useState<"archive"|"enroll"|"release"|null>(null);
 const [catalog,setCatalog]=useState<{profiles:MibVendor[];canManage:boolean}>({profiles:[],canManage:false});
 const [vendorForm,openVendorForm]=useState(false),[catalogError,setCatalogError]=useState(""),[catalogRetry,retryCatalog]=useState(0);
 useEffect(()=>{const c=new AbortController();
   if(initial.showVendorProfiles)api<typeof catalog>(base+"/vendor-profiles","GET",undefined,c.signal)
     .then(result=>{if(!c.signal.aborted){setCatalog(result);setCatalogError("")}})
     .catch(e=>{if(!c.signal.aborted)setCatalogError(e.message)});
   return ()=>c.abort();
 },[initial.showVendorProfiles,catalogRetry]);
 const shownDevices=switchOnly?data.groups.SWITCH:data.devices;
 const selected=detail?.device.id===id?detail:null,d=selected?.device,target=useRef(id);target.current=id;
 useEffect(()=>{setData(initial)},[initial]);
 useEffect(()=>{if(!id){setDetail(null);return}const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;
 async function read(){try{const got=await api<Detail>(base+"/"+encodeURIComponent(id!)+"/inspect","GET",undefined,controller.signal);
 if(controller.signal.aborted)return;setDetail(got);setError("");const pending=test?.device===id&&Date.now()<test.until&&!(got.oracle?.probe?.id===test.id&&got.oracle.probe.completedAt)&&!got.operations.some(o=>o.id===test.id&&["verified","failed","expired","cancelled"].includes(o.status));const sec=pending?4:got.device.polling_interval_sec;if(!got.device.inactive&&sec&&sec>0)timer=setTimeout(read,Math.min(sec*1000,2147483647));
 }catch(e){if(!controller.signal.aborted){setDetail(null);setError(e instanceof Error?e.message:"Unavailable")}}}void read();return ()=>{controller.abort();clearTimeout(timer)}},[id,reload,test]);
 function choose(d:Device|null){setTest(null);setForm(null);if(d?.id===id)refresh(n=>n+1);select(d?.id??null);setTab(d?.device_category==="OLT"?"onus":"ports");setPage(0);setDetail(null);setToken("");notice("");setError("");setConfirm(null)}
 async function sync(){setData(await api<Inventory>(base));refresh(n=>n+1)}
 async function manualRefresh(){
   if(posting.current||busy)return;posting.current=true;const endLoading=beginLoading();
   setBusy(true);setActiveAction("refresh");
   try{await sync()}catch(e){setError(e instanceof Error?e.message:"Unavailable")}finally{endLoading();posting.current=false;setBusy(false);setActiveAction(null)}
 }
 async function execute(path:string,method:string,body:unknown,after?:(v:{id:string;status?:string;token?:string})=>void,activity:"test"|"oracle-start"|null=null){
 if(posting.current||busy)return;posting.current=true;const endLoading=beginLoading();setBusy(true);setActiveAction(activity);setError("");notice("");const before=id;
 try{const v=await api<{id:string;status?:string;token?:string}>(base+path,method,body);if(target.current===before){after?.(v);if(v.status)notice(l("Queued for collector verification","কালেক্টর যাচাইয়ের জন্য কিউতে যোগ হয়েছে"))}await sync()}
 catch(e){if(target.current===before)setError(e instanceof Error?e.message:"Unavailable")}finally{endLoading();posting.current=false;setBusy(false);setActiveAction(null)}}
 const oracle=selected?.oracle;
 const setupPanel=useRef<HTMLDetailsElement>(null);
 const waitingForSetup=!!d&&!d.enrolled&&!oracle?.active;

 const oracleResults:Record<string,string>={
   read:l("Read verified","রিডিং যাচাই হয়েছে"),timeout:l("Device timed out","ডিভাইস থেকে সময়মতো উত্তর আসেনি"),
   identity_mismatch:l("SNMP identity differs from the saved device","SNMP পরিচয় সেভ করা ডিভাইসের সঙ্গে মেলেনি"),
   invalid_reply:l("Invalid SNMP reply","সঠিক SNMP উত্তর পাওয়া যায়নি"),unreachable:l("Device unreachable","ডিভাইসে পৌঁছানো যায়নি"),
   unknown_oid:l("Device does not expose the requested OID","ডিভাইসে চাওয়া OID পাওয়া যায়নি"),agent_error:l("Device returned an SNMP error","ডিভাইস SNMP ত্রুটি পাঠিয়েছে"),
   v3_unavailable:l("SNMPv3 client is missing on the collector","কালেক্টরে SNMPv3 ক্লায়েন্ট নেই"),authentication:l("SNMPv3 authentication failed","SNMPv3 অথেনটিকেশন ব্যর্থ"),privacy:l("SNMPv3 decryption failed","SNMPv3 ডিক্রিপশন ব্যর্থ"),unknown_user:l("Unknown SNMPv3 user","SNMPv3 ব্যবহারকারীর নাম মেলেনি"),unsupported_protocol:l("Collector does not support the selected security protocol","কালেক্টরে নির্বাচিত সুরক্ষা প্রোটোকল নেই"),access_denied:l("Device denied SNMP access","ডিভাইস SNMP রিড প্রত্যাখ্যান করেছে"),
   host_policy:l("Address outside the Oracle host’s allowed networks","ঠিকানাটি Oracle হোস্টের অনুমোদিত নেটওয়ার্কের বাইরে"),
 };
 const probe=oracle?.probe?.id===test?.id?oracle?.probe:null;
 const operation=selected?.operations.find(o=>o.id===test?.id);
 const testAt=test?.device===d?.id&&test;
 const testLive=()=>{if(!d||d.inactive||busy)return;
   if(waitingForSetup){
     const panel=setupPanel.current;
     if(panel){panel.open=true;panel.scrollIntoView({block:"nearest"});panel.querySelector<HTMLInputElement>("input:not(:disabled)")?.focus()}
     return;
   }
   const request_id=crypto.randomUUID();
   void execute("/"+d.id+"/"+(oracle?.active?"oracle":"test-snmp"),"POST",{test:true,revision:d.revision,request_id},v=>setTest({device:d.id,id:v.id,until:Date.now()+snmpTestWaitSeconds*1000}),"test")};
 async function syncLegacy(){if(!d||!d.canSync||d.inactive||busy||posting.current||!d.id.startsWith("inventory:"))return;
  posting.current=true;setBusy(true);setActiveAction("test");setError("");const end=beginLoading(),before=d.id;
  try{const result=await api<{message:string}>("/api/network/devices","POST",{op:"sync",id:Number(d.id.slice(10)),family:d.device_category==="OLT"?"olt":"switch",requestId:crypto.randomUUID()});if(target.current===before)notice(result.message);await sync();}
  catch(e){if(target.current===before)setError(e instanceof Error?e.message:"Unavailable");}finally{end();posting.current=false;setBusy(false);setActiveAction(null)}
 }
 const resultLabel=testAt?(probe?.completedAt?(probe.result==="read"?oracle!.sysName+" · sysUpTime "+Math.floor((probe.ticks??0)/100)+" s":oracleResults[probe.result??""]):operation&&["verified","failed","expired","cancelled"].includes(operation.status)?(operation.result_text||operation.status):Date.now()>=testAt.until?(operation?.status==="pending"?l("The device collector has not picked up this test. Check that its polling service is running with the issued token.","ডিভাইস কালেক্টর টেস্টটি নেয়নি। ইস্যু করা টোকেন দিয়ে তার পোলিং সার্ভিস চলছে কি না দেখুন।"):l("Collector did not return a result before the deadline","সময়ের মধ্যে কালেক্টর ফল পাঠায়নি")):l("Waiting for the collector","কালেক্টরের উত্তরের অপেক্ষায়")):null;
 const rows=selected?(tab==="ports"?[...selected.pon_ports,...selected.interfaces]:tab==="onus"?selected.connected_onus:selected.uplink_interfaces):[];
 const pageSize=25,currentPage=Math.min(page,Math.max(0,Math.ceil(rows.length/pageSize)-1));
 function toggle(on:boolean){if(!d?.canEdit)return;if(on){setForm("ro");return}
 void execute("/"+d.id,"PUT",{...d,snmp_ro_enabled:false,snmp_rw_enabled:!!d.snmp_rw_enabled})}
 const k=data.kpis,kpis=switchOnly?[[l("Total Devices","মোট ডিভাইস"),shownDevices.length],[l("Online","অনলাইন"),shownDevices.filter(d=>d.oper_status==="online"&&!d.inactive).length]]:[[l("Total Devices","মোট ডিভাইস"),k.total_devices],[l("Online Ports","অনলাইন পোর্ট"),k.online_ports+"/"+k.total_ports],[l("Offline/LOS ONUs","অফলাইন/LOS ONU"),k.offline_los_onus],[l("High Temp Alerts","উচ্চ তাপমাত্রার সতর্কতা"),k.high_temp_alerts]];
 const groupName=(c:string)=>c==="OLT"?"OLT":c==="SWITCH"?l("SWITCH","সুইচ"):l("ROUTER","রাউটার");
 const portLabel=d?.device_category==="OLT"?l("PON Ports","PON পোর্ট"):l("Interfaces","ইন্টারফেস");
 return <section className="os-page" data-section-key="olt-switch-management"><header className="os-top"><h1>{l("Network Management","নেটওয়ার্ক ম্যানেজমেন্ট")}</h1>{(switchOnly?data.canAdd.includes("SWITCH"):data.canAdd.length>0)&&<button className="os-primary" onClick={()=>setForm("add")}>＋ {l("Add Device","ডিভাইস যোগ")}</button>}{initial.showVendorProfiles&&catalog.canManage&&<button onClick={()=>openVendorForm(true)}>＋ {l("Add Vendor Profile","ভেন্ডর প্রোফাইল যোগ")}</button>}</header>
 {catalogError&&<p role="alert">{catalogError} <button onClick={()=>retryCatalog(n=>n+1)}>{l("Retry","আবার চেষ্টা করুন")}</button></p>}
 {vendorForm&&initial.showVendorProfiles&&catalog.canManage&&<VendorProfileForm catalog={catalog.profiles} bn={bn} close={()=>openVendorForm(false)} save={async body=>{
   const endLoading=beginLoading();try{await api(base+"/vendor-profiles","POST",body);openVendorForm(false);retryCatalog(n=>n+1);notice(l("Vendor profile saved.","ভেন্ডর প্রোফাইল সংরক্ষিত হয়েছে।"));}finally{endLoading()}
 }}/>}
 <div className="os-kpis">{kpis.map(([name,n],i)=><div className={"os-kpi k"+i} key={name}><span>{name}</span><b>{n}</b></div>)}</div>
 <div className="os-split"><aside className="os-devices"><button aria-pressed={!id} onClick={()=>choose(null)}>{l("All Devices","সব ডিভাইস")} ({shownDevices.length})</button>{categories.filter(cat=>!switchOnly||cat==="SWITCH").map((cat,i)=><section key={cat}><h3>{i+1}: {groupName(cat)} <small>{data.groups[cat].length}</small></h3>{data.groups[cat].map(dev=><button key={dev.id} aria-pressed={id===dev.id} onClick={()=>choose(dev)}><span aria-hidden="true">▤</span>{dev.name}<i className={"os-dot "+(dev.oper_status??"unknown")} aria-label={ui(dev.oper_status??"unknown")}/></button>)}</section>)}</aside>
 <main className="os-inspector"><header><h2>{switchOnly?ui("Switch Management"):id?l("Live Inspector & Controls","লাইভ ইন্সপেক্টর ও কন্ট্রোল"):l("All Devices","সব ডিভাইস")}</h2><LoadingSubmitButton type="button" pending={activeAction==="refresh"} disabled={busy} onClick={()=>void manualRefresh()}>{l("Refresh","রিফ্রেশ")}</LoadingSubmitButton>{switchOnly&&<Link to="/modules/switches">{ui("Switch inventory")}</Link>}</header>
 {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
 {!id?<div className="os-box os-list">{shownDevices.map(dev=><button key={dev.id} onClick={()=>choose(dev)}>{groupName(dev.device_category)} · {dev.name}</button>)}</div>:!d||!selected?(!error&&<LoadingSkeleton kind="list"/>):<>
 <div className="os-box os-health"><div><b className="os-pill category">{groupName(d.device_category)}</b> <strong>{d.name}</strong> <span>{d.host||"—"}</span></div><div className="os-actions"><span className={"os-pill "+(d.snmp_ro_enabled?"good":"")}>{d.snmp_ro_enabled?ui("SNMP RO"):ui("SNMP Off")}</span>{((d.canEdit&&!d.readonly)||(d.id.startsWith("router:")&&!!oracle))&&!!d.snmp_ro_enabled&&!d.inactive&&<LoadingSubmitButton type="button" data-menu-key="test-live-snmp" pending={activeAction==="test"} disabled={busy||(waitingForSetup&&!oracle?.registered&&!d.canEdit)} onClick={waitingForSetup&&!oracle?.registered&&d.canEdit?()=>setForm("edit"):testLive}>{waitingForSetup&&!oracle?.registered&&d.canEdit?l("Configure SNMP","SNMP সেটআপ"):d.device_category==="ROUTER"?l("Test Live SNMP","লাইভ SNMP পরীক্ষা"):l("Sync Now · Read-only test","এখন সিঙ্ক করুন · রিড-অনলি পরীক্ষা")}</LoadingSubmitButton>}{d.canSync&&!d.inactive&&d.id.startsWith("inventory:")&&<LoadingSubmitButton type="button" pending={activeAction==="test"} disabled={busy} onClick={()=>void syncLegacy()}>{l("Sync Now","এখন সিঙ্ক করুন")}</LoadingSubmitButton>}{d.canEdit&&<button onClick={()=>setForm("edit")}>{l("Edit","এডিট")}</button>}</div>
 <div className="os-metrics"><span>{l("Last polled","সর্বশেষ পোল")}: <b>{d.last_sample!=null?new Date(d.last_sample*1000).toLocaleString(language==="bn"?"bn-BD":"en-GB",{timeZone:"Asia/Dhaka"}):"—"}</b></span>{d.source&&<span className="os-pill">{d.source}</span>}{d.inactive&&<span className="os-pill">{l("Inactive","নিষ্ক্রিয়")}</span>}{[[l("Uptime","আপটাইম"),d.uptime_text],["CPU",d.cpu_usage_pct==null?null:d.cpu_usage_pct+"%"],["RAM",d.ram_usage_pct==null?null:d.ram_usage_pct+"%"],[l("Temp","তাপমাত্রা"),d.temperature_c==null?null:d.temperature_c+"°C"]].map(([a,b])=><span key={a}>{a}: <b>{b??"—"}</b></span>)}</div></div>
 {d.device_category!=="ROUTER"&&<p data-section-key="inspector-snmp-settings">SNMP {d.snmp_version==="3"?"v3 authPriv":"v2c"} · {d.host||"—"} · UDP {d.snmp_port??"—"} · {l("SNMP read setting","SNMP রিড সেটিং")} {d.snmp_ro_enabled?l("On","চালু"):l("Off","বন্ধ")}</p>}
 {resultLabel&&<p role="status" data-section-key="snmp-test-result">{resultLabel}</p>}
 {d.canEdit&&!d.readonly&&!d.enrolled&&!oracle?.active&&<p role="status">{l("Choose Oracle continuous SNMP read or enroll a collector in Collector & device settings.", "এই ডিভাইসের জন্য Oracle পোলিং চালু করুন অথবা ‘কালেক্টর ও ডিভাইস সেটিংস’ থেকে কালেক্টর যুক্ত করুন।")}</p>}
 {d.enrolled&&!oracle?.active&&!d.last_sample&&<p role="status">{l("Device collector token issued. Waiting for its first SNMP reading.","ডিভাইস কালেক্টর টোকেন ইস্যু হয়েছে। প্রথম SNMP রিডিংয়ের অপেক্ষায়।")}</p>}
 {oracle?.registered&&d.enrolled&&<div className="os-box">
 {confirm==="release"?<><p>{l("Release the assigned device collector? Its token will expire and pending SNMP tests will be cancelled.","বর্তমান ডিভাইস কালেক্টর বাদ দেবেন? তার টোকেন বাতিল হবে এবং অপেক্ষমাণ রিড টেস্ট বন্ধ হবে।")}</p>
 <button disabled={busy} onClick={()=>setConfirm(null)}>{l("Cancel","বাতিল")}</button>
 <button disabled={busy} onClick={()=>void execute("/"+d.id+"/oracle","POST",{release_collector:true,confirm:true,revision:d.revision},()=>{setConfirm(null);setTest(null)})}>{l("Release device collector","ডিভাইস কালেক্টর বাদ দিন")}</button></>:<button disabled={busy} onClick={()=>setConfirm("release")}>{l("Use Oracle instead","Oracle কালেক্টর ব্যবহার করুন")}</button>}</div>}
 {oracle&&!d.enrolled&&<details ref={setupPanel} className="os-box" data-section-key="oracle-device-snmp" open={oracle.active||!d.enrolled||undefined}>
   <summary>{l("Oracle Ubuntu · continuous SNMP read","Oracle Ubuntu · নিয়মিত SNMP রিড")}</summary>{d.id.startsWith("router:")&&<p>{l("This connection verifies router identity and uptime with read-only scalar queries. Traffic, CPU and optical readings use their existing collectors.","এই সংযোগ রিড-অনলি কুয়েরিতে রাউটারের পরিচয় ও আপটাইম যাচাই করে। ট্রাফিক, CPU ও অপটিক্যাল রিডিং আগের কালেক্টর থেকেই আসে।")}</p>}
   {oracle.active?<><p role="status">{l("Oracle polling enabled","Oracle পোলিং চালু")} · {oracleResults[oracle.lastResult??""]??l("Awaiting first read","প্রথম রিডিংয়ের অপেক্ষায়")}{oracle.lastRead?" · "+new Date(oracle.lastRead*1000).toLocaleString():""}</p>
     <button disabled={busy} onClick={()=>void execute("/"+d.id+"/oracle","POST",{enabled:false,revision:d.revision})}>{l("Stop Oracle polling","Oracle পোলিং বন্ধ করুন")}</button></>:
   <form key={d.id+"-"+d.revision} onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);
     void execute("/"+d.id+"/oracle","POST",{enabled:true,access:d.snmp_access??"private",revision:d.revision,host:String(f.get("host")).trim(),port:Number(f.get("port")),sysName:String(f.get("sysName")).trim(),sysObject:String(f.get("sysObject")).trim()},undefined,"oracle-start")}}>
     <p>{oracle.needsReview?l("Device settings changed. Verify the connection again.","ডিভাইসের সেটিং বদলেছে। সংযোগটি আবার যাচাই করুন।"):d.snmp_access==="dst_nat"?l("Oracle uses read-only SNMPv3 authPriv to the saved public IP and forwarded UDP port.","Oracle সেভ করা পাবলিক আইপি ও ফরওয়ার্ড করা UDP পোর্টে SNMPv3 authPriv দিয়ে পড়ে।"):l("Use the saved read credential over the management LAN or CHR/VPN. Oracle checks device identity on every read.","ম্যানেজমেন্ট LAN বা CHR/VPN দিয়ে সেভ করা রিড ক্রেডেনশিয়াল ব্যবহার হবে। Oracle প্রতিবার ডিভাইসের পরিচয় মিলিয়ে নেবে।")}</p>
     <fieldset disabled={busy||!oracle.registered||!d.snmp_ro_enabled||(d.snmp_version!=="2c"&&(d.snmp_version!=="3"||(d.device_category==="ROUTER"&&!d.id.startsWith("router:"))))||d.enrolled}>
       <label>{d.snmp_access==="dst_nat"?l("Saved public DST NAT IPv4","সেভ করা পাবলিক DST NAT IPv4"):l("Management IPv4 over LAN/VPN","LAN/VPN দিয়ে ম্যানেজমেন্ট IPv4")}<input required name="host" readOnly={d.snmp_access==="dst_nat"} defaultValue={d.snmp_access==="dst_nat"?d.host:oracle.host||d.host}/></label>
       <label>{ui("UDP port")}<input type="number" min={1} max={65535} name="port" required readOnly={d.snmp_access==="dst_nat"} defaultValue={d.snmp_access==="dst_nat"?d.snmp_port??161:oracle.port??d.snmp_port??161}/></label>
       <label>sysName<input required name="sysName" maxLength={255} defaultValue={oracle.sysName}/></label>
       <label>sysObjectID<input required name="sysObject" maxLength={128} defaultValue={oracle.sysObject}/></label>
       <LoadingSubmitButton pending={activeAction==="oracle-start"}>{l("Start Oracle polling","Oracle পোলিং চালু করুন")}</LoadingSubmitButton>
     </fieldset>
   </form>}</details>}
 <div className="os-perms"><label><input type="checkbox" checked={!!d.snmp_ro_enabled} disabled={!d.canEdit||busy} onChange={e=>toggle(e.target.checked)}/> {ui("SNMP Read-Only")}</label></div>
 <div className="os-box os-table"><nav>{([["ports",portLabel,selected.pon_ports.length+selected.interfaces.length],...(d.device_category==="OLT"?[["onus",l("Connected ONUs","সংযুক্ত ONU"),selected.connected_onus.length]]:[]),["uplinks",l("Uplink Interfaces","আপলিংক ইন্টারফেস"),selected.uplink_interfaces.length]] as const).map(([key,label,n])=><button key={key} aria-pressed={tab===key} onClick={()=>{setTab(key as Tab);setPage(0)}}>{label} ({n})</button>)}</nav>
 <div className="os-scroll"><table><thead><tr><th>{tab==="onus"?ui("ONU ID"):portLabel}</th><th>{tab==="onus"?l("Customer / PPPoE Name","গ্রাহক / PPPoE নাম"):l("Interface","ইন্টারফেস")}</th>{tab==="onus"&&<th>{ui("Serial / MAC")}</th>}<th>{l("Status","অবস্থা")}</th><th>{ui("Optical Rx Power")}</th></tr></thead>
 <tbody>{rows.slice(currentPage*pageSize,(currentPage+1)*pageSize).map(r=><tr key={(r.pon_key??"")+"."+r.key}><td>{r.key}</td><td>{r.customer_name||r.name||r.pppoe_username||"—"}{r.customer_name&&r.pppoe_username&&<small>{r.pppoe_username}</small>}</td>{tab==="onus"&&<td>{r.serial||r.mac_address||"—"}</td>}<td><span className={"os-pill "+(["up","online"].includes(r.oper_status??"")?"good":["down","los","offline","dyinggasp"].includes(r.oper_status??"")?"bad":"")}>{r.oper_status?ui(r.oper_status):"—"}</span></td>
 <td>{r.rx_power_dbm==null?"—":<span className={"os-pill "+(d.rx_critical_dbm!=null&&r.rx_power_dbm<=d.rx_critical_dbm?"bad":d.rx_warning_dbm!=null&&r.rx_power_dbm<=d.rx_warning_dbm?"warn":d.rx_warning_dbm!=null?"good":"")}>{r.rx_power_dbm} dBm</span>}</td>
 </tr>)}</tbody></table>{rows.length===0&&<p>{l("No readings available.","এখনও রিডিং পাওয়া যায়নি।")}</p>}</div>
 {rows.length>pageSize&&<footer><button disabled={!currentPage} onClick={()=>setPage(currentPage-1)}>‹</button> {currentPage+1} / {Math.ceil(rows.length/pageSize)} <button disabled={(currentPage+1)*pageSize>=rows.length} onClick={()=>setPage(currentPage+1)}>›</button></footer>}</div>
 {selected.operations.length>0&&<details className="os-box"><summary>{l("Collector operations","কালেক্টর অপারেশন")} · {ui(selected.operations[0].status)}</summary>{selected.operations.map(o=><p key={o.id}>{o.operation} · {ui(o.status)} {o.result_text}</p>)}</details>}
 {d.canEdit&&!d.readonly&&<details className="os-tools"><summary>{l("Collector & device settings","কালেক্টর ও ডিভাইস সেটিংস")}</summary><button onClick={()=>setConfirm("enroll")}>{d.enrolled?l("Rotate collector token","কালেক্টর টোকেন বদলান"):l("Enroll collector","কালেক্টর যুক্ত করুন")}</button> {!d.id.startsWith("inventory:")&&<button onClick={()=>setConfirm("archive")}>{l("Archive device","ডিভাইস আর্কাইভ")}</button>}
 {confirm&&confirm!=="release"&&<div><p>{confirm==="archive"?l("Archive this device and revoke its collector?","এই ডিভাইস আর্কাইভ ও কালেক্টরের অনুমতি বাতিল করবেন?"):l("Issue a new token for this device? Any previous token will expire.","এই ডিভাইসের নতুন টোকেন তৈরি করবেন? আগেরটি বাতিল হবে।")}</p><button disabled={busy} onClick={()=>setConfirm(null)}>{l("Cancel","বাতিল")}</button> <button disabled={busy} onClick={()=>confirm==="archive"?void execute("/"+d.id,"DELETE",{revision:d.revision},()=>choose(null)):void execute("/"+d.id+"/enroll","POST",{revision:d.revision},v=>{setToken(v.token??"");setConfirm(null)})}>{l("Confirm","নিশ্চিত করুন")}</button></div>}
 {token&&<label>{l("One-time collector token","একবার প্রদর্শিত কালেক্টর টোকেন")}<input readOnly value={token} onFocus={e=>e.target.select()}/><button onClick={()=>setToken("")}>{l("Hide","লুকান")}</button></label>}</details>}
 </>}</main></div>{form&&(form==="add"||d?.canEdit)&&<OltSwitchForm fixedCategory={switchOnly||query.get("add")==="olt"&&data.canAdd.includes("OLT")} initialCategory={switchOnly?"SWITCH":query.get("add")==="olt"&&data.canAdd.includes("OLT")?"OLT":d&&data.canAdd.includes(d.device_category)?d.device_category:undefined} catalogEnabled={initial.showVendorProfiles} oracle={form==="add"?undefined:oracle} canConfigureOracle={initial.canConfigureOracle||oracleHost} testLive={d&&form!=="add"&&d.snmp_ro_enabled&&(d.enrolled||oracle?.active)?testLive:undefined} testResult={resultLabel} readOnlySnmp={oracleHost} catalog={initial.showVendorProfiles?catalog.profiles:[]} data={data} bn={bn} device={form==="add"?null:d!} enable={form==="ro"?form:undefined} close={()=>setForm(null)} save={async (body,testSettings)=>{
 const endLoading=beginLoading();try{
 const saved=await api<{id:string}>(base+(form!=="add"&&d?"/"+d.id:""),form==="add"?"POST":"PUT",body);setForm(null);setError("");setToken("");setConfirm(null);setDetail(null);setTest(null);select(saved.id);setTab(body.device_category==="OLT"?"onus":"ports");notice(l("Device saved.","ডিভাইস সেভ হয়েছে।"));
 try{
   setData(await api<Inventory>(base));
   if(testSettings){
     const savedDetail=await api<Detail>(base+"/"+saved.id+"/inspect");
     const revision=savedDetail.device.revision,standalone=savedDetail.device.enrolled;
     if(!standalone)await api(base+"/"+saved.id+"/oracle","POST",{...testSettings,enabled:true,revision});
     const queued=await api<{id:string}>(base+"/"+saved.id+"/"+(standalone?"test-snmp":"oracle"),"POST",{revision,test:true,request_id:crypto.randomUUID()});
     setTest({device:saved.id,id:queued.id,until:Date.now()+snmpTestWaitSeconds*1000});
   }
 }catch(e){notice(l("Device saved.","ডিভাইস সেভ হয়েছে।")+" "+(e instanceof Error?e.message:"Collector unavailable"))}finally{refresh(n=>n+1)}}finally{endLoading()}}}/>}</section>;
}

export { OptionalModuleBoundary as ErrorBoundary } from "../components/OptionalModuleBoundary";
