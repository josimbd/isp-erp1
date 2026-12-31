import {getStaffSession} from "../lib/auth.server";
import {platformSettingsOwner,tenantSettingsAdmin} from "../lib/master-settings-access.server";
import {useState,type FormEvent} from "react";
import {Link,useLoaderData,useRevalidator,type LoaderFunctionArgs} from "react-router";
import {catalogRows,canManageCollector,canSelectPreset,type CatalogEnv} from "../lib/collector-profiles.server";
import {collectorDrivers,snmpDriver,type CollectorPreset,type Driver,type PresetRow} from "../lib/collector-profiles";
import {transports,type Transport} from "../lib/mikrotik-workspace";
import {validProfile,type Profile} from "../lib/olt-switch";
import {MappingFields,readMappings} from "../components/OltSwitchForm";
import {useUiLanguage} from "../lib/use-ui-language";
import "./network-olt-switch.css";

async function optionalSource<T>(name:string, query:Promise<D1Result<T>>) {
  try {
    return {rows:(await query).results,available:true};
  } catch(error) {
    const missing=String(error).match(/no such table:\s*(?:main\.)?([\w]+)/i);
    if(missing?.[1]!==name) throw error;
    return {rows:[] as T[],available:false};
  }
}

export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as CatalogEnv;
  const staff=await getStaffSession(env,request,false,{throwOnError:true});
  if(!staff)throw new Response("Sign in required",{status:401});
  const platform=await platformSettingsOwner(env,staff);
  const canEdit=platform&&canManageCollector(env,staff);
  if(!platform&&!await tenantSettingsAdmin(env,staff))throw new Response("Vendor MIB access denied",{status:403});
  if(!canEdit){
    const drivers=(await Promise.all((["OLT","SWITCH"] as const).map(async d=>await canSelectPreset(env,staff,d)?d:null))).filter(Boolean);
    if(!drivers.length&&!platform)throw new Response("Vendor MIB access denied",{status:403});
    return {platform,canEdit:false,shared:!!env.COLLECTOR_CATALOG_DB,profiles:(await catalogRows(env,true)).filter(row=>drivers.some(d=>row.preset.driver===d)),templatesAvailable:false,adaptersAvailable:false,seeds:[],adapters:[]};
  }
  const [profiles,seeds,adapters]=await Promise.all([
    catalogRows(env,false),
    optionalSource("network_olt_mib_templates", env.DB.prepare("SELECT profile_key,label,oid_map FROM network_olt_mib_templates ORDER BY label").all<{profile_key:string;label:string;oid_map:string}>()),
    optionalSource("hrm_device_adapters", env.DB.prepare("SELECT adapter_code,protocol_name FROM hrm_device_adapters WHERE is_enabled=1 ORDER BY protocol_name").all<{adapter_code:string;protocol_name:string}>())
  ]);
  return {platform,canEdit,shared:!!env.COLLECTOR_CATALOG_DB,profiles,templatesAvailable:seeds.available,adaptersAvailable:adapters.available,seeds:seeds.rows.map(s=>({id:s.profile_key,label:s.label,profile:JSON.parse(s.oid_map) as Profile})).filter(s=>validProfile(s.profile)),adapters:adapters.rows};
}
function blank():CollectorPreset {
  return {name:"",deviceType:"",vendor:"",model:"",driver:"OLT",port:null,interval:null,transport:null,adapter:"",mappings:{}};
}
export default function Collector() {
  const {shared,profiles,platform,canEdit,seeds,adapters,templatesAvailable,adaptersAvailable}=useLoaderData<typeof loader>();
  const revalidate=useRevalidator();
  const {language}=useUiLanguage();
  const [edit,setEdit]=useState<PresetRow|null>(null),[driver,choose]=useState<Driver>("OLT");
  const [seed,setSeed]=useState(""),[notice,report]=useState(""),[saving,setSaving]=useState(false);
  function open(row:PresetRow){setEdit(row);choose(row.preset.driver);setSeed("");report("");}
  async function save(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!edit||saving)return;
    const f=new FormData(event.currentTarget);
    const str=(k:string)=>String(f.get(k)??"").trim(),num=(k:string)=>str(k)?Number(str(k)):null;
    const publish=(event.nativeEvent as SubmitEvent).submitter?.getAttribute("value")==="publish";
    setSaving(true);report("");
    try {
      const preset:CollectorPreset={name:str("name"),vendor:str("vendor"),deviceType:str("type"),model:str("model"),driver,
        port:snmpDriver(driver)?num("port"):null,interval:driver!=="attendance"?num("interval"):null,
        adapter:driver==="attendance"?str("adapter"):"",transport:driver==="mikrotik"?str("transport") as Transport:null,
        mappings:snmpDriver(driver)?readMappings(f):{}};
      const r=await fetch("/api/collector/profiles",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json","Accept":"application/json"},body:JSON.stringify({id:edit.id,revision:edit.revision,publish,preset})});
      if(!r.ok)throw Error(r.status===409?"A newer revision exists. Refresh the profiles before editing.":"Could not save the profile. Check the required fields and mappings.");
      setEdit(null);report(publish?"Published. Device registration can now use this revision.":"Draft saved.");await revalidate.revalidate();
    }catch(e){report(e instanceof Error?e.message:"Could not save the profile.");}finally{setSaving(false);}
  }
  return <main data-section-key="collector" className="os-page"><h1>Vendor MIB</h1>
    {platform&&<Link to="/network/collector/ubuntu">Collector &amp; Nodes</Link>}
    <section data-section-key="collector-profiles"><h2>Vendor MIB &amp; device profiles</h2><p>{shared?"Published profiles are available to connected ISPs.":"Profiles are available on this installation."}</p>
    {canEdit&&!templatesAvailable&&<p role="status">Vendor templates are unavailable on this installation. You can still enter numeric OID mappings.</p>}
    {canEdit&&driver==="attendance"&&!adaptersAvailable&&<p role="status">Attendance adapters are unavailable on this installation.</p>}
    {canEdit&&<button type="button" disabled={saving} onClick={()=>open({id:crypto.randomUUID(),revision:0,published:false,preset:blank()})}>Add profile</button>}
    {profiles.length>0&&<ul>{profiles.map(row=><li key={row.id}>{canEdit?<button type="button" disabled={saving} onClick={()=>open(row)}>{row.preset.name}</button>:<strong>{row.preset.name}</strong>} · {row.preset.deviceType} · {row.published?"Published":"Draft"} · v{row.revision}</li>)}</ul>}
    {edit&&<form key={edit.id} onSubmit={save}><fieldset className="os-form" disabled={saving}>
      <legend>Device profile</legend>
      <label>Profile name<input name="name" required maxLength={100} defaultValue={edit.preset.name}/></label>
      <label>Device type<input name="type" required maxLength={80} defaultValue={edit.preset.deviceType}/></label>
      <label>Vendor<input name="vendor" required maxLength={80} defaultValue={edit.preset.vendor}/></label>
      <label>Model<input name="model" maxLength={100} defaultValue={edit.preset.model}/></label>
      <label>Collection driver<select value={driver} onChange={e=>{choose(e.target.value as Driver);setSeed("");}}>{Object.entries(collectorDrivers).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
      {driver==="attendance"&&<label>Installed attendance adapter<select name="adapter" required defaultValue={edit.preset.adapter}><option value="">Select adapter</option>{adapters.map(a=><option key={a.adapter_code} value={a.adapter_code}>{a.protocol_name}</option>)}</select></label>}
      {driver==="mikrotik"&&<label>Router transport<select name="transport" required defaultValue={edit.preset.transport??""}><option value="">Select transport</option>{Object.entries(transports).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>}
      {driver!=="attendance"&&<label>Polling interval (seconds)<input name="interval" type="number" min={1} max={86400} defaultValue={edit.preset.interval??""}/></label>}
      {snmpDriver(driver)&&<><label>SNMP port<input name="port" type="number" min={1} max={65535} defaultValue={edit.preset.port??""}/></label>
      <label>Vendor MIB template<select value={seed} onChange={e=>setSeed(e.target.value)}><option value="">Current mappings</option>{seeds.map(x=><option key={x.id} value={x.id}>{x.label}</option>)}</select></label>
      <MappingFields key={edit.id+driver+seed} bn={language==="bn"} profile={seeds.find(x=>x.id===seed)?.profile??edit.preset.mappings}/></>}
    </fieldset><footer><button type="button" disabled={saving} onClick={()=>setEdit(null)}>Cancel</button> <button disabled={saving} value="draft">Save draft</button> <button disabled={saving} value="publish">Publish profile</button></footer></form>}
    {notice&&<p role="status">{notice}</p>}</section></main>;
}

export { OptionalModuleBoundary as ErrorBoundary } from "../components/OptionalModuleBoundary";
