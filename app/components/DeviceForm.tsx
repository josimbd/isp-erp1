import {DynamicCustomFields} from "./DynamicCustomFields";
import {useUiLanguage} from "../lib/use-ui-language";
import type {FieldView} from "../services/zeroCodeEngine.server";
import {useEffect,useState} from "react";
import {NetworkLocationFields} from "./NetworkLocationFields";
import {MikrotikRouterForm,routerJson} from "./MikrotikRouterForm";
import {MonitoringFields} from "./RouterCollectionSettings";
import {collectionPreset} from "../lib/mikrotik-collection";
import {transports,type Transport} from "../lib/mikrotik-workspace";
import type {DeviceInventoryFields} from "../lib/device-workspace.server";
import {commonDriver,commonModes,connectionMode,deviceModes,type Device,type Inventory,type Mode} from "../lib/device-workspace";

type DeviceDetails=Partial<{[K in keyof DeviceInventoryFields]:DeviceInventoryFields[K]|null}>;
type DeviceFamily="olt"|"switch";
export function DeviceForm({data,device,family,details,close,saved}:{data:Inventory;device:Device|null;family?:DeviceFamily;details?:DeviceDetails;close:()=>void;saved:()=>void}){
  const choices=data.vendors.filter(v=>(!family||v.family===family)&&(device?v.family===device.family:data.canAdd.includes(v.family)));
  const [key,vendor]=useState(device?.vendorKey??choices.find(v=>details?.vendor&&v.label.toLowerCase().startsWith(details.vendor.toLowerCase()))?.key??choices[0]?.key??"");
  const v=choices.find(v=>v.key===key);
  const {t}=useUiLanguage();
  const [studio,setStudio]=useState<{url:string;view:FieldView|null}|null>(null);
  const studioUrl=v&&v.family!=="mikrotik"?"/api/network/devices?studio_vendor="+encodeURIComponent(key)+(device?"&id="+device.id:""):"";
  useEffect(()=>{
    if(!studioUrl)return;
    const controller=new AbortController();
    routerJson<FieldView>(studioUrl,{signal:controller.signal,cache:"no-store"})
      .then(view=>{if(!controller.signal.aborted)setStudio({url:studioUrl,view});})
      .catch(()=>{if(!controller.signal.aborted)setStudio({url:studioUrl,view:null});});
    return ()=>controller.abort();
  },[studioUrl]);
  const fields=studio?.url===studioUrl?studio.view:null;
  const shared=v?.family==="olt"||v?.family==="switch";
  const [collection,setCollection]=useState(device?.collection??collectionPreset(true));
  const [modes,setModes]=useState<Mode[]>(device?.modes.filter(x=>x.enabled)??[]),[busy,pending]=useState(false),[error,fail]=useState("");
  const [requestId]=useState(()=>crypto.randomUUID());
  const change=(key:string,patch:Partial<Mode>)=>setModes(modes.map(m=>m.key===key?{...m,...patch}:m));
  function move(key:string,pos:number){const next=[...modes],old=next.findIndex(m=>m.key===key);next.splice(pos,0,next.splice(old,1)[0]);setModes(next)}
  const shown=shared?modes.filter(m=>connectionMode(m.key)):modes;
  const order=[...new Set(shown.map(m=>connectionMode(m.key)!))];
  const newMode=(key:string):Mode=>({key,enabled:true,host:"",port:connectionMode(key)==="snmp"?"161":"",username:"",secret:"",verify:true});
  function enableOrder(keys:Transport[]){
    if(!v)return;
    const next=keys.flatMap(k=>{
      const saved=modes.filter(m=>connectionMode(m.key)===k);
      const driver=commonDriver(v,k,data.disabled);
      return saved.length?saved:driver?[newMode(driver)]:[];
    });
    setModes(next);
  }
  function priority(key:Transport,position:number){
    const next=order.filter(k=>k!==key);next.splice(position,0,key);enableOrder(next);
  }
  return <><fieldset disabled={busy}><legend>{t("Device vendor / type")}</legend><select aria-label={t("Device vendor")} value={key} onChange={e=>{vendor(e.target.value);setModes([])}}>{choices.map(v=><option key={v.key} value={v.key}>{v.label}</option>)}</select></fieldset>
  {v?.family==="mikrotik"?<MikrotikRouterForm id={device?.id??null} branches={data.branches} pops={data.pops} close={close} saved={saved} visibleModes={v.modes}/>:
  v&&<form onSubmit={async e=>{e.preventDefault();if(busy||!fields)return;const form=new FormData(e.currentTarget);pending(true);fail("");
    const inspect=(e.nativeEvent as SubmitEvent).submitter?.getAttribute("value")==="snmp";
    try{const result=await routerJson<{id:number}>("/api/network/devices",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({op:"save",studio_fields:Object.fromEntries(Array.from(form).filter(([k])=>k.startsWith("studio.")).map(([k,v])=>[k.slice(7),String(v)])),id:device?.id,vendorKey:key,requestId,
      revision:device?.revision??0,name:form.get("name"),role:form.get("role"),branch_id:Number(form.get("branch_id"))||null,pop_id:Number(form.get("pop_id"))||null,
      direction:form.get("direction"),interval:Number(form.get("interval")),retries:Number(form.get("retries")),modes:shown,
      ...(shared?{layout:"common",collection,timeout:form.get("timeout")?Number(form.get("timeout")):null}:{}),
      ...(details?{inventory:{vendor:String(form.get("vendor")||v.label),model:String(form.get("model")||""),serial_number:String(form.get("serial_number")||""),
        management_host:String(form.get("management_host")||""),management_port:Number(form.get("management_port"))||null,pon_port_count:Number(form.get("pon_port_count"))||0,notes:String(form.get("notes")||"")}}:{})})});if(inspect&&result?.id){window.location.assign("/network/olt-switch?edit=snmp&device=inventory%3A"+result.id);return}saved()}catch(err){fail(err instanceof Error?err.message:"Save failed.")}finally{pending(false)}
  }}><fieldset disabled={busy}><legend>{t("Device & location")}</legend><label>{t("Device name")}<input name="name" required maxLength={128} defaultValue={device?.name}/></label>
    <label>{t("Role")}<select name="role" defaultValue={device&&data.roles.includes(device.role)?device.role:v.family==="olt"?"OLT":"Core"}>{data.roles.map(r=><option key={r} value={r}>{t(r)}</option>)}</select></label>
    <NetworkLocationFields branches={data.branches} pops={data.pops} initial={device??undefined} allowUnassigned/></fieldset>
    {details&&<fieldset disabled={busy}><legend>{t("Device details")}</legend>
      {([["vendor","Vendor / Brand",80],["model","Model",100],["serial_number","Serial number",100],["management_host","Management host",253],["notes","Notes",500]] as const).map(([key,label,max])=><label key={key}>{t(label)}<input name={key} maxLength={max} defaultValue={details[key]??""}/></label>)}
      <label>{t("Management port")}<input name="management_port" type="number" min={1} max={65535} defaultValue={details.management_port??""}/></label>
      {v.family==="olt"&&<label>{t("PON port count")}<input name="pon_port_count" type="number" min={0} max={512} defaultValue={details.pon_port_count??0}/></label>}
    </fieldset>}
    {shared&&<MonitoringFields title="Monitoring for this device" policy={collection} change={setCollection} disabled={busy}/>}
    {shared?<fieldset disabled={busy}><legend>{t("Connection modes & failover")}</legend>
      <p>{t("Each mode requires a compatible device and assigned collector.")}</p>
      <button type="button" disabled={!commonDriver(v,"outbound_agent",data.disabled)} onClick={()=>enableOrder(["outbound_agent"])}>{t("Agent only / Behind NAT")}</button>
      <button type="button" onClick={()=>enableOrder(commonModes.filter(k=>!!commonDriver(v,k,data.disabled)))}>{commonModes.every(k=>commonDriver(v,k,data.disabled))?t("Enable all six"):t("Enable available modes")}</button>
      {[...order,...commonModes.filter(k=>!order.includes(k))].map(k=><div className="mk-w-policy" key={k}><label>
        <input type="checkbox" disabled={!commonDriver(v,k,data.disabled)&&!order.includes(k)} checked={order.includes(k)} onChange={e=>enableOrder(e.target.checked?[...order,k]:order.filter(m=>m!==k))}/>{t(transports[k])}</label>
        {order.includes(k)&&<label>{t("Priority")}<select aria-label={t(transports[k])+" "+t("priority")} value={order.indexOf(k)} onChange={e=>priority(k,Number(e.target.value))}>{order.map((m,i)=><option key={m} value={i}>{i+1}</option>)}</select></label>}</div>)}
      {order.length>0&&<label>{t("Primary failover mode")}<select value={order[0]} onChange={e=>priority(e.target.value as Transport,0)}>{order.map(k=><option key={k} value={k}>{t(transports[k])}</option>)}</select></label>}
    </fieldset>:<fieldset disabled={busy}><legend>{t("Connection modes & priority failover")}</legend>
    {v.modes.map(k=>{const index=modes.findIndex(m=>m.key===k);return <div key={k} className="mk-w-policy"><label><input type="checkbox" checked={index>=0} onChange={e=>setModes(e.target.checked?[...modes,{key:k,enabled:true,host:"",port:"",username:"",secret:"",verify:true}]:modes.filter(m=>m.key!==k))}/>{t(deviceModes[k])}</label>
    {index>=0&&<label>{t("Priority")}<select value={index} onChange={e=>move(k,Number(e.target.value))}>{modes.map((m,n)=><option value={n} key={m.key}>{n+1}</option>)}</select></label>}</div>})}</fieldset>}
    {shown.filter(m=>m.key!=="heartbeat"&&m.key!=="outbound_agent").map(m=><fieldset key={m.key} disabled={busy}><legend>{t(deviceModes[(shared&&connectionMode(m.key))||m.key])}</legend>
       <label>{t("Host IP / domain")}<input value={m.host} required onChange={e=>change(m.key,{host:e.target.value})}/></label>
       <label>{t("Port")}<input type="number" min={1} max={65535} required value={m.port} onChange={e=>change(m.key,{port:e.target.value})}/></label>
       {!["snmp2","snmp","tunnel","tunnel_rest"].includes(m.key)&&<label>{t("Username")}<input autoComplete="off" value={m.username} onChange={e=>change(m.key,{username:e.target.value})}/></label>}
       <label>{["snmp","snmp2"].includes(m.key)?t("Read-only community"):m.key==="ssh_tunnel"?t("SSH private key"):m.key==="radius"?t("Shared secret"):t("Credential")}<input type="password" autoComplete="new-password" aria-label={t(deviceModes[m.key])+" "+t("credential")} value={m.secret??""} placeholder={m.hasSecret?t("Saved credential"):undefined} required={!m.hasSecret&&!["tunnel","tunnel_rest"].includes(m.key)} onChange={e=>change(m.key,{secret:e.target.value})}/></label>
       {m.key==="snmp3"&&<label>{t("Security profile")}<input value={m.profile??""} onChange={e=>change(m.key,{profile:e.target.value})}/></label>}
       {["olt_web","restconf","direct_rest","api_ssl","tunnel_rest"].includes(m.key)&&<label><input type="checkbox" checked={m.verify} required onChange={e=>change(m.key,{verify:e.target.checked})}/>{t("Verify TLS certificate")}</label>}</fieldset>)}
    <fieldset disabled={busy}><legend>{t("Bi-directional sync")}</legend><label>{t("Sync direction")}<select name="direction" defaultValue={device?.direction??(details?"off":"both")}><option value="both">{t("Both directions")}</option><option value="pull">{t("Device → ERP")}</option><option value="push">{t("ERP → Device")}</option><option value="off">{t("Paused")}</option></select></label>
    <label>{t("Polling interval (seconds)")}<input name="interval" type="number" min="1" required defaultValue={device?.interval??(details?60:"")}/></label>
    {shared&&<label>{t("Connection timeout (seconds)")}<input name="timeout" type="number" min="1" max="300" defaultValue={device?.timeout??""}/></label>}
    <label>{t("Retry limit")}<input name="retries" type="number" min="0" required defaultValue={device?.retries??(details?0:"")}/></label></fieldset>
    {shared&&device&&<a href={"/network/olt-switch?edit=snmp&device=inventory%3A"+device.id}>{t("SNMP polling settings & live test")}</a>}{fields&&<DynamicCustomFields key={studioUrl} view={fields}/>}
    {studio?.url===studioUrl&&!fields&&<p role="alert">{t("studio.loadError")}</p>}
    {error&&<p role="alert">{t(error)}</p>}<footer><button type="button" disabled={busy} onClick={close}>{t("Cancel")}</button><button disabled={busy||!fields||(!details&&!shown.length&&!device?.modes.some(m=>shared&&!connectionMode(m.key)))}>{t("Save Device")}</button>{shared&&!device&&<button type="submit" value="snmp" disabled={busy||!fields}>{t("Save and configure SNMP polling")}</button>}</footer></form>}</>;
}


// Open the shared editor only for the requested family and the authorized physical device.
export function InventoryDeviceForm({family,id,details,close,saved}:{family:DeviceFamily;id:number|null;details:DeviceDetails;close:()=>void;saved:()=>void}){
  const {t}=useUiLanguage();
 const [data,setData]=useState<Inventory|null>(null),[error,fail]=useState("");
 useEffect(()=>{
   const controller=new AbortController();
   routerJson<Inventory>("/api/network/devices?workspace=1&family="+family+"&edit_id="+(id??""),{signal:controller.signal})
     .then(result=>{if(!controller.signal.aborted)setData(result)})
     .catch(err=>{if(!controller.signal.aborted)fail(err instanceof Error?err.message:"Unable to load device settings.")});
   return ()=>controller.abort();
 },[family,id]);
 if(!data)return <p role={error?"alert":"status"}>{error||t("Loading device settings…")}</p>;
 const device=data.devices.find(d=>d.family===family&&d.id===id)??null;
 if(id!==null?!device?.canEdit:!data.canAdd.includes(family))return <p role="alert">{t("Device settings unavailable.")}</p>;
 return <DeviceForm data={data} device={device} family={family} details={details} close={close} saved={saved}/>;
}
