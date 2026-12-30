import type { LoaderFunctionArgs } from "react-router";
import { opticalScope,type OpticalEnv } from "../lib/optical/optical-identity.server";
import {useCallback,useEffect,useState,type FormEvent} from "react";
import {Link,useSearchParams} from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";
import {SmartFieldGuide,OpticalFieldHint} from "../components/optical/SmartFieldGuide";
import "../components/optical/optical-distribution.css";

type Port={id:string;olt_id:string;pon_port:number|string;max_onus:number|null;max_splitter_outputs:number|null;capacity_evidence?:string|null;olt_sfp_tx_dbm?:number|null;fiber_loss_db_per_km?:number|null;connector_loss_db?:number|null;warning_rx_dbm?:number|null;critical_rx_dbm?:number|null;optical_config_evidence?:string|null;olt_name:string;branch_id:number|null;pop_id:number|null};
type Box={id:string;box_code:string;box_name:string;pole_number:string|null;latitude:number|null;longitude:number|null;status:string;photo_available?:boolean;branch_id?:number|null;pop_id?:number|null;area_zone?:string|null;incoming_cable_info?:string|null;gps_accuracy_m?:number|null};
type Splitter={id:string;tj_box_id:string|null;olt_id:string;pon_port:number|string;parent_type:string;parent_id:string|null;name:string;split_ratio:string;total_outputs:number;insertion_loss_db:number|null;loss_configured:boolean|number;status:string};
type Output={id:string;splitter_id:string;output_port_no:number;allocation_type:string|null;allocated_id:string|null;core_color:string|null;status:string};
type Pool={id:string;olt_id:string|null;pon_port:number|string;onu_mac_or_sn:string;onu_status:string;rx_power_dbm:number|null;tx_power_dbm:number|null;fiber_distance_m:number|null;matched_pppoe_username:string|null;identity_verified:boolean|number;is_mapped:boolean|number;first_seen_at:string|null;acknowledged_at:string|null;discovery_status?:string;new_discovery?:boolean;budget?:{estimated_rx_dbm:number|null;estimated_state:string|null;measured_rx_dbm:number|null;measured_state:string|null}|null;last_seen_at?:string|null};
type Profile={id:string;name:string;split_ratio:string;custom_ratio_label:string|null;total_outputs:number;default_loss_db:number|null;loss_evidence:string|null};
type Uplink={id:string;switch_id:string;switch_port_key:string;vlan_key?:string;olt_id:string|null;olt_uplink_port:string|null;evidence_status?:string;evidence_ref?:string|null;last_seen_at?:string|null};
type Discovery=Omit<Port,"id"|"max_onus"|"max_splitter_outputs">;
type Tree={success:true;ports:Port[];available_ports?:Discovery[];switch_uplinks?:Uplink[];uplinks?:Uplink[];boxes:Box[];splitters:Splitter[];outputs:Output[];pool:Pool[];profiles:Profile[];settings:{enabled:boolean;auto_sync_enabled:boolean;photo_upload_enabled?:boolean};canUploadPhoto?:boolean;canWrite:boolean;canConfigure:boolean};
type Mutation={operation?:string;request_id?:string;[key:string]:unknown};
type ActiveTab="tree"|"pool"|"uplinks"|"boxes"|"profiles";
const missing=(x:unknown)=>x==null||x===""?"—":String(x);
const samePon=(a:{olt_id:string|null;pon_port:number|string},b:{olt_id:string|null;pon_port:number|string})=>a.olt_id===b.olt_id&&String(a.pon_port)===String(b.pon_port);
const occupied=(o:Output)=>o.allocation_type!=="FREE"||o.allocated_id!=null;
const receiptId=()=>crypto.randomUUID();
function fields(form:HTMLFormElement):Mutation{
 return Object.fromEntries(new FormData(form).entries());
}
const numeric=(f:Mutation,keys:readonly string[])=>{const result={...f};for(const key of keys)if(result[key]!==""&&result[key]!=null)result[key]=Number(result[key]);else delete result[key];return result;};

export async function loader({context,request}:LoaderFunctionArgs){await opticalScope(context.cloudflare.env as OpticalEnv,request);return null;}
export default function NetworkOpticalDistribution(){
 const {t,language}=useUiLanguage();
 const [tree,setTree]=useState<Tree|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState(""),[success,setSuccess]=useState(""),[busy,setBusy]=useState(false);
 const [params,setParams]=useSearchParams();
 const requested=params.get("tab");
 const tab:ActiveTab=requested==="pool"||requested==="boxes"||requested==="uplinks"||requested==="profiles"?requested:"tree";
 function setTab(next:ActiveTab){
   const search=new URLSearchParams(params);
   if(next==="tree")search.delete("tab");else search.set("tab",next);
   setParams(search,{preventScrollReset:true});
 }
 const [portId,setPortId]=useState<string|null>(null),[search,setSearch]=useState("");
 const [photo, setPhoto]=useState<File|null>(null);
 const [photoRef,setPhotoRef]=useState<string|null>(null);
 const [coordinates,setCoordinates]=useState<{latitude:string;longitude:string;accuracy?:string}>({latitude:"",longitude:""}),[boxEdit,setBoxEdit]=useState<Box|null>(null);
 const [selected,setSelected]=useState<string[]>([]),[bulkOutputs,setBulkOutputs]=useState<Record<string,string>>({}),[draft,setDraft]=useState("");
 const [bulkPreview,setBulkPreview]=useState<{onu_pool_id:string;output_id:string}[]>([]);
 const [impact,setImpact]=useState<{entity_type:string;entity_id:string;data:{affected?:{onu_mac_or_sn:string;onu_status:string;name?:string|null;matched_pppoe_username?:string|null}[];mapped_count?:number;unresolved_count?:number;note?:string}}|null>(null);
 const [unconfigured,setUnconfigured]=useState<number|null>(null),[syncOffset,setSyncOffset]=useState(0);
 const [request,setRequest]=useState<{serialized:string;id:string}|null>(null);
 const load=useCallback(async(signal?:AbortSignal)=>{
  setLoading(true);
  try{
   const result=await fetch("/api/optical/tree",{credentials:"same-origin",cache:"no-store",signal});
   const value=await result.json() as Tree&{error?:string};
   if(!result.ok||!value.success||!Array.isArray(value.ports)||!Array.isArray(value.pool)||!Array.isArray(value.splitters)||!Array.isArray(value.outputs)||!Array.isArray(value.boxes)||!Array.isArray(value.profiles)||!value.settings)throw new Error(value.error||"Optical data unavailable");
   if(!signal?.aborted){setTree(value);setError("");setPortId(prev=>value.ports.some((p:Port)=>p.id===prev)?prev:value.ports[0]?.id??null);}
  }catch(e){if(!signal?.aborted)setError(e instanceof Error?e.message:"Optical data unavailable");}
  finally{if(!signal?.aborted)setLoading(false);}
 },[]);
 useEffect(()=>{const controller=new AbortController();void load(controller.signal);return()=>controller.abort()},[load]);
 const write=async(endpoint:string,body:Mutation)=>{
  if(busy||!tree||loading||error)return;
  const serialized=JSON.stringify([endpoint,body]),id=request?.serialized===serialized?request.id:receiptId();
  setRequest({serialized,id});setBusy(true);setSuccess("");
  try{const reply=await fetch(endpoint,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({...body,request_id:id})});
   const result=await reply.json() as {success?:boolean;error?:string;unconfigured_ports?:number;next_offset?:number|null};if(!reply.ok||!result.success)throw new Error(result.error||"Operation unavailable");
   setRequest(null);setSuccess("Operation recorded.");if(Number.isSafeInteger(result.unconfigured_ports))setUnconfigured(result.unconfigured_ports!);if(endpoint.endsWith("auto-sync"))setSyncOffset(result.next_offset??0);await load();}
  catch(e){setError(e instanceof Error?e.message:"Operation unavailable; refresh before retry");}
  finally{setBusy(false);}
 };
 const submit=(e:FormEvent<HTMLFormElement>,endpoint:string,convert:(f:Mutation)=>Mutation)=>{e.preventDefault();if(!e.currentTarget.reportValidity())return;void write(endpoint,convert(fields(e.currentTarget)));};
 const uploadPhoto=async(boxId:string)=>{
  if(!photo||!tree?.settings.enabled||!tree.canWrite||!(tree.canUploadPhoto||tree.settings.photo_upload_enabled)||busy||loading||error)return;
  setBusy(true);
  try{const form=new FormData();form.set("box_id",boxId);const ref=photoRef??receiptId();setPhotoRef(ref);form.set("request_id",ref);
    // Re-encode the explicitly selected image so avoidable EXIF is not uploaded.
    const bitmap=await createImageBitmap(photo),canvas=document.createElement("canvas");canvas.width=bitmap.width;canvas.height=bitmap.height;
    const painter=canvas.getContext("2d");if(!painter){bitmap.close();throw new Error("Image conversion unavailable");}painter.drawImage(bitmap,0,0);bitmap.close();
    const cleaned=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,"image/jpeg"));if(!cleaned)throw new Error("Image conversion unavailable");
    form.set("file",cleaned,"tj-photo.jpg");
    const response=await fetch("/api/optical/tj-photo",{method:"POST",credentials:"same-origin",body:form});const data=await response.json() as {success?:boolean;error?:string};if(!response.ok||!data.success)throw new Error(data.error||"Photo unavailable");
    setPhoto(null);setPhotoRef(null);setSuccess("Photo recorded.");await load();
  }catch(e){setError(e instanceof Error?e.message:"Photo upload failed");}finally{setBusy(false);}
 };
 const position=()=>{
  if(!navigator.geolocation){setError("GPS is unavailable in this browser.");return;}
  navigator.geolocation.getCurrentPosition(p=>setCoordinates({latitude:String(p.coords.latitude),longitude:String(p.coords.longitude),accuracy:String(p.coords.accuracy)}),()=>setError("GPS capture unavailable. Enter coordinates manually."),{enableHighAccuracy:true,timeout:10000,maximumAge:0});
 };
 const port=tree?.ports.find(p=>p.id===portId),splitters=port?tree?.splitters.filter(s=>samePon(s,port))??[]:[],pool=port?tree?.pool.filter(s=>samePon(s,port))??[]:[];
 const free=tree?.outputs.filter(o=>splitters.some(s=>s.id===o.splitter_id)&&!occupied(o)&&o.status==="OK")??[];
 const candidates=pool.filter(n=>Boolean(n.identity_verified)&&!n.is_mapped);
 const filtered=pool.filter(n=>[n.onu_mac_or_sn,n.matched_pppoe_username,n.onu_status].some(value=>String(value??"").toLowerCase().includes(search.trim().toLowerCase())));
 const canWrite=!!tree?.settings.enabled&&!!tree.canWrite&&!busy&&!loading&&!error;
 const canConfigure=!!tree?.settings.enabled&&!!tree.canConfigure&&!busy&&!loading&&!error;
 const inspectImpact=async(entity_type:string,entity_id:string)=>{
  if(!tree)return;try{const result=await fetch("/api/optical/outage?"+new URLSearchParams({entity_type,entity_id}),{credentials:"same-origin",cache:"no-store"});const data=await result.json() as {success?:boolean;error?:string;affected?:{onu_mac_or_sn:string;onu_status:string;name?:string|null;matched_pppoe_username?:string|null}[];mapped_count?:number;unresolved_count?:number;note?:string};if(!result.ok||!data.success)throw new Error(data.error||"Impact unavailable");setImpact({entity_type,entity_id,data});}catch(e){setError(e instanceof Error?e.message:"Impact unavailable");}
 };
 const title=(id:string)=>splitters.find(s=>s.id===id)?.name??String(id);
 const outputTitle=(id:string)=>{const o=tree?.outputs.find(x=>x.id===id);return o?title(o.splitter_id)+" / "+o.output_port_no:String(id)};
 const treeNode=(s:Splitter,visited:Set<string>)=>{
  if(visited.has(s.id))return <p role="alert" key={s.id}>{t("Circular splitter reference; inspect topology")}</p>;
  const seen=new Set(visited).add(s.id);
  return <details open key={s.id} className="optical-node">
   <summary><strong>{s.name}</strong> {s.tj_box_id&&<small>{tree?.boxes.find(b=>b.id===s.tj_box_id)?.box_code}</small>} <span className="optical-pill">{s.split_ratio}</span> <small>{missing(s.status)} · {s.loss_configured&&s.insertion_loss_db!=null?s.insertion_loss_db+" dB · "+t("Configured estimate"):t("Loss unknown")}</small></summary>
   <button type="button" onClick={()=>void inspectImpact("splitter",s.id)}>{t("Inspect impact")}</button>
   {canWrite&&<details><summary>{t("Move splitter")}</summary><form className="optical-grid" onSubmit={e=>submit(e,"/api/optical/tree",f=>({operation:"move",splitter_id:s.id,parent_type:f.parent_id==="root"?"PON_PORT":"SPLITTER_OUTPUT",parent_id:f.parent_id==="root"?port?.id:f.parent_id}))}><select name="parent_id" required aria-label={t("New parent")}><option value="">—</option><option value="root">{t("PON root")}</option>{free.filter(o=>o.splitter_id!==s.id).map(o=><option value={o.id} key={o.id}>{outputTitle(o.id)}</option>)}</select><button>{t("Move")}</button></form></details>}
   <div className="optical-outputs">
    {tree?.outputs.filter(o=>o.splitter_id===s.id).sort((a,b)=>a.output_port_no-b.output_port_no).map(o=>{
     const descendants=splitters.filter(child=>(child.parent_type==="SPLITTER_OUTPUT")&&child.parent_id===o.id);
     const mapped=pool.find(n=>n.id===o.allocated_id);
     return <div key={o.id} className="optical-output">
      <button type="button" onClick={()=>void inspectImpact("output",o.id)}>{t("Inspect impact")}</button><div><strong>{t("Output")} {o.output_port_no}</strong> <span className="optical-pill">{occupied(o)?missing(o.allocation_type):(language==="bn"?"খালি আউটপুট":"Available output")}</span> <small>{missing(o.status)} · {missing(o.core_color)}</small></div>
      {mapped&&<p>{mapped.onu_mac_or_sn} · {missing(mapped.matched_pppoe_username)} · {t("Measured Rx")}: {missing(mapped.rx_power_dbm)} · {t("Estimated Rx")}: {missing(mapped.budget?.estimated_rx_dbm)} · {missing(mapped.budget?.estimated_state)}</p>}
      {canWrite&&occupied(o)&&mapped&&<div className="optical-actions"><button type="button" onClick={()=>void write("/api/optical/tree",{operation:"unmap",output_id:o.id,onu_pool_id:mapped.id})}>{t("Unmap")}</button>
       <button type="button" onClick={()=>void inspectImpact("output",o.id)}>{t("Mark fault")}</button></div>}
      {canWrite&&mapped&&<details><summary>{t("Move ONU")}</summary><form onSubmit={e=>submit(e,"/api/optical/tree",f=>({operation:"move_onu",from_output_id:o.id,output_id:f.output_id,onu_pool_id:mapped.id}))}><select name="output_id" required aria-label={t("New free output")}><option value="">—</option>{free.map(f=><option key={f.id} value={f.id}>{outputTitle(f.id)}</option>)}</select><button>{t("Move ONU")}</button></form></details>}
      {descendants.map(child=>treeNode(child,seen))}
     </div>;
    })}
    {[]}
   </div>
  </details>;
 };
 const roots=splitters.filter(s=>s.parent_type==="PON_PORT");
 return <main className="optical-workspace">
  <header className="optical-header"><div><p className="optical-breadcrumb">{t("Network")} / {t("Optical Distribution")}</p><h1>{t("Optical Distribution & TJ Management")}</h1><p>{t("OLT · PON · Splitter · ONU · Field evidence")}</p></div><div className="optical-actions"><Link to="/network/ftth-gis">{t("Open FTTH GIS map")}</Link><button type="button" onClick={()=>void load()} disabled={busy||loading}>{t("Refresh")}</button></div></header>
  {error&&<p role="alert" className="optical-error">{t(error)} {tree&&t("Previously loaded data is shown; writes paused until refresh.")}</p>}{success&&<p role="status">{t(success)}</p>}
  {loading&&<p role="status">{t("Loading scoped optical data…")}</p>}
  {!loading&&!tree&&!error&&<p>{t("No optical data available.")}</p>}
  {tree&&!tree.settings.enabled?<p>{t("Optical distribution is disabled.")}</p>:tree&&<>
   <nav className="optical-tabs" aria-label={t("Optical sections")}>{([["tree","Distribution tree"],["pool","ONU pool"],["uplinks","Switch uplinks"],["boxes","TJ boxes"],["profiles","Loss profiles"]] as const).map(([key,label])=><button key={key} aria-current={tab===key?"page":undefined} onClick={()=>setTab(key)}>{t(label)}</button>)}</nav>
   <div className="optical-kpis"><article><small>{t("PON ports")}</small><strong>{tree.ports.length}</strong></article><article><small>{t("Splitters on selected PON")}</small><strong>{splitters.length}</strong></article><article><small>{t("Free outputs")}</small><strong>{free.length}</strong></article><article><small>{t("Verified unmapped ONUs")}</small><strong>{candidates.length}</strong></article><article><small>{t("TJ boxes visible")}</small><strong>{tree.boxes.length}</strong></article></div>
   <section className="optical-card optical-toolbar"><label>{t("OLT / PON")}<select value={portId??""} onChange={e=>{setPortId(e.target.value);setSyncOffset(0);setSelected([]);setBulkPreview([])}}><option value="" disabled>{t("Choose a PON port")}</option>{tree.ports.map(p=><option key={p.id} value={p.id}>{p.olt_name} · {p.pon_port}</option>)}</select><OpticalFieldHint label={t("OLT / PON")}/></label>{port&&<p>{t("ONU limit")}: {missing(port.max_onus)} · {t("Output limit")}: {missing(port.max_splitter_outputs)}</p>}
    {canConfigure&&port&&<details key={port.id} className="optical-config-fold"><summary>{language==="bn"?"PON কনফিগারেশন":"PON configuration"}</summary><form onSubmit={e=>submit(e,"/api/optical/tree",f=>({...numeric(f,["max_onus","max_splitter_outputs","olt_sfp_tx_dbm","fiber_loss_db_per_km","connector_loss_db","warning_rx_dbm","critical_rx_dbm"]),operation:"pon_config",port_id:port.id}))} className="optical-actions"><label>{t("ONU limit")}<input name="max_onus" type="number" min="1" defaultValue={port.max_onus??""} required/><OpticalFieldHint label={t("ONU limit")}/></label><label>{t("Output limit")}<input name="max_splitter_outputs" type="number" min="1" defaultValue={port.max_splitter_outputs??""} required/><OpticalFieldHint label={t("Output limit")}/></label><label>{t("Capacity evidence")}<input name="capacity_evidence" defaultValue={port.capacity_evidence??""} required/><OpticalFieldHint label={t("Capacity evidence")}/></label><details><summary>{t("Optical budget evidence")}</summary><div className="optical-grid">{["olt_sfp_tx_dbm","fiber_loss_db_per_km","connector_loss_db","warning_rx_dbm","critical_rx_dbm"].map(name=><label key={name}>{t(name)}<input name={name} type="number" step="any" defaultValue={port[name as keyof Port] as number??""}/><OpticalFieldHint label={t(name)}/></label>)}<label>{t("Optical configuration evidence")}<input name="optical_config_evidence" defaultValue={port.optical_config_evidence??""}/><OpticalFieldHint label={t("Optical configuration evidence")}/></label></div></details><button>{t("Save PON limits")}</button></form></details>}
    {unconfigured!==null&&<p role="status">{t("Discovered but unconfigured PON ports")}: {unconfigured}</p>}
    {canConfigure&&tree.available_ports?.filter(d=>!tree.ports.some(p=>samePon(p,d))).map(discovered=><details key={discovered.olt_id+"|"+discovered.pon_port}><summary>{discovered.olt_name} · {discovered.pon_port} · {t("Capacity not configured")}</summary><form className="optical-grid" onSubmit={e=>submit(e,"/api/optical/tree",f=>({...numeric(f,["max_onus","max_splitter_outputs"]),operation:"pon_config",olt_id:discovered.olt_id,pon_port:discovered.pon_port}))}><label>{t("Maximum ONUs")}<input name="max_onus" type="number" min="1" required/><OpticalFieldHint label={t("Maximum ONUs")}/></label><label>{t("Maximum splitter outputs")}<input name="max_splitter_outputs" type="number" min="1" required/><OpticalFieldHint label={t("Maximum splitter outputs")}/></label><label>{t("Capacity evidence")}<input name="capacity_evidence" required/><OpticalFieldHint label={t("Capacity evidence")}/></label><button>{t("Configure this port")}</button></form></details>)}
    {canWrite&&tree.settings.auto_sync_enabled&&<button onClick={()=>void write("/api/optical/auto-sync",{port_id:portId,offset:syncOffset})}>{t(syncOffset?"Sync next page":"Sync from existing collector")}</button>}
   </section>
   <div className="optical-layout"><section className="optical-card">
    {tab==="tree"&&<><h2>{t("Cascading splitter tree")}</h2>{!port?<p>{t("No authorized PON port.")}</p>:!splitters.length?<p>{t("No splitter recorded for this PON.")}</p>:<><p>{(tree.switch_uplinks??[]).filter(u=>u.olt_id===port.olt_id&&u.evidence_status==="VERIFIED").map(u=>u.switch_id+" / "+u.switch_port_key).join(" · ")||t("Switch uplink not verified")} → {port.olt_name} → {port.pon_port}</p>{roots.map(s=>treeNode(s,new Set()))}{roots.length===0&&<p role="alert">{t("No root splitter is recorded; inspect parent links.")}</p>}</>}
    {canWrite&&port&&<><details><summary>{t("Add splitter")}</summary><form className="optical-grid" onSubmit={e=>submit(e,"/api/optical/tree",f=>{const parent=String(f.parent??"");const {parent:_p,...rest}=f;const profile=tree.profiles.find(p=>String(p.id)===String(f.profile_id));return {...rest,...(profile?{split_ratio:profile.split_ratio,total_outputs:profile.total_outputs,custom_ratio_label:profile.custom_ratio_label,insertion_loss_db:profile.default_loss_db,loss_evidence:profile.loss_evidence}:{}),operation:"splitter_create",olt_id:port.olt_id,pon_port:port.pon_port,parent_type:parent?"SPLITTER_OUTPUT":"PON_PORT",parent_id:parent||port.id};})}>
      <label>{t("Splitter name")}<input name="name" required/><OpticalFieldHint label={t("Splitter name")}/></label><label>{t("Loss profile")}<select name="profile_id" required><option value="">{t("Choose verified profile")}</option>{tree.profiles.map(p=><option key={p.id} value={p.id}>{p.name} · {p.split_ratio}</option>)}</select><OpticalFieldHint label={t("Loss profile")}/></label>
      <label>{t("TJ box")}<select name="tj_box_id"><option value="">{t("No box selected")}</option>{tree.boxes.map(b=><option key={b.id} value={b.id}>{b.box_code} · {b.box_name}</option>)}</select><OpticalFieldHint label={t("TJ box")}/></label><label>{t("Upstream output")}<select name="parent"><option value="">{t("PON root")}</option>{free.map(o=><option key={o.id} value={o.id}>{outputTitle(o.id)}</option>)}</select><OpticalFieldHint label={t("Upstream output")}/></label><button>{t("Add splitter")}</button>
    </form></details><details><summary>{t("Map verified ONU")}</summary><form className="optical-grid" onSubmit={e=>submit(e,"/api/optical/tree",f=>({...f,operation:"map"}))}>
     <label>{t("Free output")}<select name="output_id" required><option value="">—</option>{free.map(o=><option key={o.id} value={o.id}>{outputTitle(o.id)}</option>)}</select><OpticalFieldHint label={t("Free output")}/></label><label>{t("Verified ONU")}<select name="onu_pool_id" required><option value="">—</option>{candidates.map(n=><option key={n.id} value={n.id}>{n.onu_mac_or_sn}</option>)}</select><OpticalFieldHint label={t("Verified ONU")}/></label><label>{t("Core color")}<input name="core_color" list="optical-known-cores"/><datalist id="optical-known-cores">{Array.from(new Set(tree.outputs.map(o=>o.core_color).filter(Boolean))).map(c=><option key={c} value={c!}/>)}</datalist><OpticalFieldHint label={t("Core color")}/></label><button disabled={!free.length||!candidates.length}>{t("Map ONU")}</button>
    </form></details></>}</>}
    {tab==="pool"&&<><h2>{t("ONU discovery pool")}</h2><label>{t("Search ONU or PPPoE")}<input value={search} onChange={e=>setSearch(e.target.value)}/></label>{filtered.length===0?<p>{t("No matching observed ONU.")}</p>:<div className="optical-scroll"><table><thead><tr><th>{t("ONU")}</th><th>{t("Identity")}</th><th>{t("Measured Rx / Tx")}</th><th>{t("Estimated Rx")}</th><th>{t("Distance")}</th><th>{t("Status / first seen")}</th><th>{t("Actions")}</th></tr></thead><tbody>{filtered.map(n=><tr key={n.id}><td>{canWrite&&n.identity_verified&&!n.is_mapped&&<input type="checkbox" checked={selected.includes(n.id)} onChange={e=>setSelected(old=>e.target.checked?[...old,n.id]:old.filter(v=>v!==n.id))}/>} {n.onu_mac_or_sn}</td><td>{n.identity_verified?t("Verified"):t("Unverified")} · {missing(n.matched_pppoe_username)}</td><td>{missing(n.budget?.measured_rx_dbm??n.rx_power_dbm)} / {missing(n.tx_power_dbm)} · {missing(n.budget?.measured_state)}</td><td>{missing(n.budget?.estimated_rx_dbm)} · {missing(n.budget?.estimated_state)}</td><td>{missing(n.fiber_distance_m)}</td><td>{missing(n.onu_status)} · {n.new_discovery===true||n.discovery_status==="NEW_DISCOVERY"?t("New discovery"):""} · {missing(n.first_seen_at)} · {n.is_mapped?t("Mapped"):t("Unmapped")}</td><td>{canWrite&&!n.acknowledged_at&&<button onClick={()=>void write("/api/optical/tree",{operation:"ack",onu_pool_id:n.id})}>{t("Acknowledge")}</button>}</td></tr>)}</tbody></table></div>}
     {canWrite&&selected.length>0&&<form className="optical-grid" onSubmit={e=>{e.preventDefault();const assignments=selected.map(id=>({onu_pool_id:id,output_id:bulkOutputs[id]}));if(assignments.every(x=>free.some(o=>o.id===x.output_id))&&new Set(assignments.map(x=>x.output_id)).size===assignments.length)setBulkPreview(assignments);}}>
      {selected.map(id=><label key={id}>{pool.find(n=>n.id===id)?.onu_mac_or_sn??String(id)}<select value={bulkOutputs[id]??""} required onChange={e=>setBulkOutputs(old=>({...old,[id]:e.target.value}))}><option value="">—</option>{free.map(o=><option key={o.id} value={o.id}>{outputTitle(o.id)}</option>)}</select></label>)}<button>{t("Preview selected ONU mappings")}</button>
     </form>}
     {canWrite&&bulkPreview.length>0&&<section><h3>{t("Review mappings before committing")}</h3><ul>{bulkPreview.map(row=><li key={row.onu_pool_id}>{pool.find(n=>n.id===row.onu_pool_id)?.onu_mac_or_sn??"—"} → {outputTitle(row.output_id)}</li>)}</ul><button type="button" onClick={()=>{void write("/api/optical/tree",{operation:"bulk_map",assignments:bulkPreview});setBulkPreview([])}}>{t("Confirm bulk mapping")}</button><button onClick={()=>setBulkPreview([])}>{t("Cancel")}</button></section>}
     <button type="button" onClick={()=>setDraft(filtered.filter(n=>!n.is_mapped).map(n=>n.onu_mac_or_sn+" · "+missing(n.onu_status)).join("\n"))}>{t("Prepare local alert draft")}</button>{draft&&<textarea readOnly value={draft} aria-label={t("Draft only; no messages sent")}/>}
     </>}
    {tab==="uplinks"&&<><h2>{t("Switch uplink evidence")}</h2>{(["VERIFIED","UNVERIFIED","AMBIGUOUS"] as const).map(status=><section key={status}><h3>{t(status)}</h3>{(tree.switch_uplinks??tree.uplinks)?.filter(row=>status===(row.evidence_status==="VERIFIED"||row.evidence_status==="AMBIGUOUS"?row.evidence_status:"UNVERIFIED")).map(row=><article className="optical-box" key={row.id}><strong>{row.switch_id} · {row.switch_port_key}</strong><p>{t("VLAN")}: {missing(row.vlan_key)} · {t("OLT / port")}: {missing(row.olt_id)} / {missing(row.olt_uplink_port)} · {t("Observed")}: {missing(row.last_seen_at)} · {t("Evidence")}: {missing(row.evidence_ref)}</p></article>)??<p>{t("Uplink evidence not available.")}</p>}</section>)}</>}
    {tab==="boxes"&&<><h2>{t("TJ box register")}</h2>{tree.boxes.length?tree.boxes.map(box=><article className="optical-box" key={box.id}><strong>{box.box_code} · {box.box_name}</strong><p>{t("Pole")}: {missing(box.pole_number)} · {missing(box.status)} · {missing(box.latitude)}, {missing(box.longitude)}</p><button type="button" onClick={()=>void inspectImpact("tj",box.id)}>{t("Inspect impact")}</button>{canWrite&&<button onClick={()=>{setBoxEdit(box);setCoordinates({latitude:box.latitude?.toString()??"",longitude:box.longitude?.toString()??"",accuracy:box.gps_accuracy_m?.toString()??""});setPhoto(null)}}>{t("Edit")}</button>}</article>):<p>{t("No TJ boxes registered.")}</p>}
    {canWrite&&<form key={boxEdit?.id??"create"} className="optical-grid" onSubmit={e=>submit(e,"/api/optical/tj",f=>({...numeric(f,["latitude","longitude","branch_id","pop_id","gps_accuracy_m"]),operation:boxEdit?"update":"create",...(boxEdit?{box_id:boxEdit.id}:{})}))}>
     <label>{t("Box code")}<input name="box_code" defaultValue={boxEdit?.box_code} required/><OpticalFieldHint label={t("Box code")}/></label><label>{t("Box name")}<input name="box_name" defaultValue={boxEdit?.box_name} required/><OpticalFieldHint label={t("Box name")}/></label><label>{t("Pole number")}<input name="pole_number" defaultValue={boxEdit?.pole_number??""}/><OpticalFieldHint label={t("Pole number")}/></label><label>{t("Area / zone")}<input name="area_zone" defaultValue={boxEdit?.area_zone??""}/><OpticalFieldHint label={t("Area / zone")}/></label><label>{t("Incoming cable information")}<input name="incoming_cable_info" defaultValue={boxEdit?.incoming_cable_info??""}/><OpticalFieldHint label={t("Incoming cable information")}/></label><label>{t("Authorized branch")}<select name="branch_id" defaultValue={boxEdit?.branch_id??""}><option value="">—</option>{[...new Set(tree.ports.map(p=>p.branch_id).filter((p):p is number=>p!=null))].map(id=><option key={id} value={id}>{id}</option>)}</select><OpticalFieldHint label={t("Authorized branch")}/></label><label>{t("Authorized POP")}<select name="pop_id" defaultValue={boxEdit?.pop_id??""}><option value="">—</option>{[...new Set(tree.ports.map(p=>p.pop_id).filter((p):p is number=>p!=null))].map(id=><option key={id} value={id}>{id}</option>)}</select><OpticalFieldHint label={t("Authorized POP")}/></label><select name="status" defaultValue={boxEdit?.status??"ACTIVE"} aria-label={t("Box status")}><option value="ACTIVE">{t("Active")}</option><option value="FAULT">{t("Faulty")}</option><option value="DAMAGED">{t("Damaged")}</option><option value="MAINTENANCE">{t("Maintenance")}</option></select>
     <label>{t("Latitude")}<input name="latitude" type="number" step="any" min="-90" max="90" value={coordinates.latitude} onChange={e=>setCoordinates(old=>({...old,latitude:e.target.value}))}/></label><label>{t("Longitude")}<input name="longitude" type="number" step="any" min="-180" max="180" value={coordinates.longitude} onChange={e=>setCoordinates(old=>({...old,longitude:e.target.value}))}/></label><label>{t("GPS accuracy (m)")}<input name="gps_accuracy_m" value={coordinates.accuracy??""} readOnly/><OpticalFieldHint label={t("GPS accuracy (m)")}/></label><button type="button" onClick={position}>{t("Capture GPS")}</button><button>{t(boxEdit?"Save box":"Create box")}</button>{boxEdit&&<button type="button" onClick={()=>{setBoxEdit(null);setCoordinates({latitude:"",longitude:""})}}>{t("Cancel edit")}</button>}
    </form>}
    {boxEdit&&boxEdit.photo_available&&<img alt={t("Private TJ evidence")} src={"/api/optical/tj-photo?"+new URLSearchParams({box_id:boxEdit.id})} className="optical-photo"/>}
    {boxEdit&&canWrite&&(tree.canUploadPhoto||tree.settings.photo_upload_enabled)?<section><label>{t("Private TJ evidence photo")}<input type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>{setPhoto(e.target.files?.[0]??null);setPhotoRef(null)}}/></label><button disabled={!photo||busy} onClick={()=>void uploadPhoto(boxEdit.id)}>{t("Upload private photo")}</button></section>:<small>{t("Photo evidence upload unavailable until private storage is enabled.")}</small>}
    </>}
    {tab==="profiles"&&<><h2>{t("Configured optical loss profiles")}</h2>{tree.profiles.length?tree.profiles.map(p=><article className="optical-box" key={p.id}><strong>{p.name} · {p.custom_ratio_label||p.split_ratio}</strong><p>{p.total_outputs} {t("outputs")} · {p.default_loss_db==null?t("Unknown loss"):p.default_loss_db+" dB"} · {missing(p.loss_evidence)}</p></article>):<p>{t("No verified loss profiles.")}</p>}
     {canConfigure&&<form className="optical-grid" onSubmit={e=>submit(e,"/api/optical/tree",f=>({...numeric(f,["total_outputs","default_loss_db"]),operation:"profile_create"}))}><label>{t("Profile name")}<input name="name" required/><OpticalFieldHint label={t("Profile name")}/></label><label>{t("Split ratio")}<input name="split_ratio"  required/><OpticalFieldHint label={t("Split ratio")}/></label><label>{t("Custom ratio label")}<input name="custom_ratio_label"/><OpticalFieldHint label={t("Custom ratio label")}/></label><label>{t("Output count")}<input name="total_outputs" type="number" min="1" required/><OpticalFieldHint label={t("Output count")}/></label><label>{t("Verified insertion loss (dB)")}<input name="default_loss_db" type="number" min="0" step="any"/><OpticalFieldHint label={t("Verified insertion loss (dB)")}/></label><label>{t("Loss evidence / source")}<input name="loss_evidence"/><OpticalFieldHint label={t("Loss evidence / source")}/></label><button>{t("Save profile")}</button></form>}</>}
   {impact&&<section aria-label={t("Read-only outage impact")}><h2>{t("Read-only outage impact")}</h2><p>{impact.entity_type} · {impact.entity_id}</p><p>{t("Mapped devices")}: {missing(impact.data.mapped_count)} · {t("Unresolved")}: {missing(impact.data.unresolved_count)}</p>{impact.data.note&&<p>{impact.data.note}</p>}<ul>{impact.data.affected?.map((row,i)=><li key={row.onu_mac_or_sn+i}>{row.onu_mac_or_sn} · {missing(row.onu_status)} · {missing(row.name)} · {missing(row.matched_pppoe_username)}</li>)}</ul>{canWrite&&<button type="button" onClick={()=>{if(window.confirm(t("Confirm marking this physical branch as fault? No messages will be sent.")))void write("/api/optical/tree",{operation:"mark_fault",entity_type:impact.entity_type,entity_id:impact.entity_id,status:"FAULT"})}}>{t("Confirm physical fault")}</button>}<button onClick={()=>setImpact(null)}>{t("Close")}</button></section>}
   </section><SmartFieldGuide/></div>
  </>}
 </main>;
}
