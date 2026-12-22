import {useEffect,useRef,useState} from "react";
import {useFetcher} from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";
import type {ClientFormPresets} from "../lib/customer-form-presets";
import type {NetworkInventory,NetworkPolicy} from "../lib/package-network";

type Option={value:string;label:string};
type Feedback={ok?:boolean;saved?:boolean;revision?:number;packageId?:number;createdName?:string;error?:string};
const controlsStyle={display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,180px),1fr))",gap:8,paddingBlock:8};
export function ClientFormPresetSettings({presets,choices,zones}:{presets:ClientFormPresets;choices:(category:string)=>Option[];zones:readonly Record<string,unknown>[]}){
 const {t}=useUiLanguage(),fetcher=useFetcher<Feedback>();
 const [draft,setDraft]=useState(presets),box=useRef<HTMLDetailsElement>(null),pending=useRef(false);
 useEffect(()=>{if(window.location.hash==="#client-form-presets"){if(box.current){box.current.open=true;box.current.scrollIntoView({block:"start"});}}},[]);
 useEffect(()=>{
  if(fetcher.state==="idle"&&pending.current&&fetcher.data){
   pending.current=false;
   if(fetcher.data.saved&&typeof fetcher.data.revision==="number")setDraft(v=>({...v,revision:fetcher.data!.revision!}));
  }
 },[fetcher.state,fetcher.data]);
 const change=<K extends keyof ClientFormPresets>(key:K,value:ClientFormPresets[K])=>setDraft(v=>({...v,[key]:value}));
 const today=new Date(Date.now()+6*60*60*1000).toISOString().slice(0,10);
 const select=(key:"district"|"upazila"|"zone"|"clientType"|"billingStatus",label:string,options:Option[])=><label className="client-form-field"><span>{t(label)}</span><select value={draft[key]} onChange={e=>change(key,e.currentTarget.value)}>
  <option value="">{t("No default")}</option>{draft[key]&&!options.some(o=>o.value===draft[key])&&<option value={draft[key]} disabled>{draft[key]} · {t("Unavailable")}</option>}{options.map(o=><option key={o.value} value={o.value}>{o.label}</option>)}</select></label>;
 return <details id="client-form-presets" ref={box} className="new-customer-card" style={{scrollMarginTop:84,padding:12,marginBottom:12}}>
 <summary><strong>{t("Client Form Presets & Defaults")}</strong></summary>
 <div style={controlsStyle}>
 {select("district","District",choices("district"))}
 {select("upazila","Upazila / Thana",choices("upazila"))}
 {select("zone","Zone",zones.map(z=>({value:String(z.id),label:String(z.name)})))}
 {select("clientType","Client Type",choices("client-type"))}
 {select("billingStatus","Default Billing Status",choices("billing-status"))}
 <label className="client-form-field">{t("Auto Client Code Prefix")}<input value={draft.clientCodePrefix} maxLength={24} onChange={e=>change("clientCodePrefix",e.currentTarget.value)}/></label>
 <label className="client-form-field">{t("Auto PPPoE ID Prefix")}<input value={draft.usernamePrefix} maxLength={24} onChange={e=>change("usernamePrefix",e.currentTarget.value)}/></label>
 <label><input type="checkbox" checked={draft.autoUsername} onChange={e=>change("autoUsername",e.currentTarget.checked)}/> {t("Suggest a unique PPPoE ID")}</label>
 <label><input type="checkbox" checked={draft.autoPassword} onChange={e=>change("autoPassword",e.currentTarget.checked)}/> {t("Generate a fresh secure PPPoE password")}</label>
 <label className="client-form-field">{t("Activation Date")}<select value={draft.activationDate==="today"?"today":draft.activationDate?"fixed":""} onChange={e=>change("activationDate",e.currentTarget.value==="fixed"?today:e.currentTarget.value)}><option value="today">{t("Current date")}</option><option value="">{t("No default")}</option><option value="fixed">{t("Specific date")}</option></select>{draft.activationDate&&draft.activationDate!=="today"&&<input type="date" value={draft.activationDate} onChange={e=>change("activationDate",e.currentTarget.value)}/>}</label>
 <label className="client-form-field">{t("Billing Start Month")}<select value={draft.billingMonth==="current"?"current":draft.billingMonth?"fixed":""} onChange={e=>change("billingMonth",e.currentTarget.value==="fixed"?today.slice(0,7):e.currentTarget.value)}><option value="current">{t("Current month")}</option><option value="">{t("No default")}</option><option value="fixed">{t("Specific month")}</option></select>{draft.billingMonth&&draft.billingMonth!=="current"&&<input type="month" value={draft.billingMonth} onChange={e=>change("billingMonth",e.currentTarget.value)}/>}</label>
 </div><p style={{fontSize:12}}>{t("Defaults apply when opening a new client form. Every value remains editable; password generation never stores a default password.")}</p>
 <button type="button" disabled={fetcher.state!=="idle"} onClick={()=>{pending.current=true;fetcher.submit({intent:"entry-presets",presets:JSON.stringify(draft)},{method:"post",action:"/customers/new"});}}>{t("Save defaults")}</button>
 {fetcher.state==="idle"&&fetcher.data?.error&&<p role="alert">{fetcher.data.error}</p>}
 {fetcher.state==="idle"&&fetcher.data?.saved&&<p role="status">{t("Defaults saved. They will apply to the next new client form.")}</p>}
 </details>;
}

export function InlineClientTypeAdd({onCreated}:{onCreated:(name:string)=>void}){
 const {t}=useUiLanguage(),fetcher=useFetcher<Feedback>();
 const [name,setName]=useState(""),pending=useRef(false);
 useEffect(()=>{
 if(fetcher.state==="idle"&&pending.current&&fetcher.data){
  pending.current=false;
  if(fetcher.data.ok&&fetcher.data.createdName){onCreated(fetcher.data.createdName);setName("");}
 }
 },[fetcher.state,fetcher.data,onCreated]);
 return <details><summary>＋ {t("Add Client Type")}</summary>
 <div style={controlsStyle}><label className="client-form-field">{t("Client Type Name")}<input value={name} maxLength={120} onChange={e=>setName(e.currentTarget.value)} /></label>
 <button type="button" disabled={fetcher.state!=="idle"||!name.trim()} onClick={()=>{pending.current=true;fetcher.submit({intent:"create",quick_customer_create:"1",name:name.trim(),status:"active"},{method:"post",action:"/configuration/client-type"});}}>{t("Add Client Type")}</button></div>
 {fetcher.state==="idle"&&fetcher.data?.error&&<p role="alert">{fetcher.data.error}</p>}
 {fetcher.state==="idle"&&fetcher.data?.ok&&<p role="status">{t("Client type added.")}</p>}
 </details>;
}

export function InlinePackageAdd({policy,inventory,onCreated}:{policy:NetworkPolicy|null;inventory:NetworkInventory|null;onCreated:(id:string)=>void}){
 const {t}=useUiLanguage(),fetcher=useFetcher<Feedback>(),pending=useRef(false);
 const [values,setValues]=useState({name:"",speed_mbps:"",price:"",duration_days:"30",mikrotik_router_id:"",network_protocol:"",mikrotik_profile_name:""});
 const set=(key:keyof typeof values,value:string)=>setValues(v=>({...v,[key]:value,...(key==="mikrotik_router_id"||key==="network_protocol"?{mikrotik_profile_name:""}:{})}));
 useEffect(()=>{
 if(fetcher.state==="idle"&&pending.current&&fetcher.data){
  pending.current=false;
  if(fetcher.data.ok&&fetcher.data.packageId){
   onCreated(String(fetcher.data.packageId));
   setValues({name:"",speed_mbps:"",price:"",duration_days:"30",mikrotik_router_id:"",network_protocol:"",mikrotik_profile_name:""});
  }
 }
 },[fetcher.state,fetcher.data,onCreated]);
 const visible=(field:"protocol_type"|"mikrotik_router_id"|"mikrotik_profile")=>!policy||policy.mode==="package"||policy.fields.includes(field);
 const protocols=(policy?.configuredProtocolChoices??[]).filter(x=>policy?.protocols.includes(x.value as NetworkPolicy["protocols"][number]));
 const profiles=(inventory?.profiles??[]).filter(x=>String(x.router_id)===values.mikrotik_router_id);
 const input=(key:"name"|"speed_mbps"|"price"|"duration_days",label:string,type="text")=><label className="client-form-field">{t(label)}<input type={type} inputMode={type==="number"?"decimal":undefined} value={values[key]} maxLength={key==="name"?120:undefined} onChange={e=>set(key,e.currentTarget.value)}/></label>;
 const ready=values.name.trim()&&values.speed_mbps.trim()&&values.price.trim()&&values.duration_days.trim()&&(!policy?.requireConnected||values.mikrotik_router_id)&&(policy?.mode!=="package"||values.network_protocol);
 return <details><summary>＋ {t("Add Package")}</summary><div style={controlsStyle}>
 {input("name","Package Name")}
 {input("speed_mbps","Speed (Mbps)","number")}
 {input("price","Monthly price (BDT)","number")}
 {input("duration_days","Duration (days)","number")}
 {visible("protocol_type")&&<label className="client-form-field">{t("Network protocol")}<select value={values.network_protocol} onChange={e=>set("network_protocol",e.currentTarget.value)}><option value="">{t("Select Protocol")}</option>{protocols.map(x=><option key={x.value} value={x.value}>{x.label}</option>)}</select></label>}
 {visible("mikrotik_router_id")&&<label className="client-form-field">{t("MikroTik Router")}<select value={values.mikrotik_router_id} onChange={e=>set("mikrotik_router_id",e.currentTarget.value)}><option value="">{t("No router")}</option>{inventory?.routers.filter(x=>!policy?.requireConnected||x.online===1).map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>}
 {visible("mikrotik_profile")&&(!values.network_protocol||values.network_protocol==="pppoe")&&<label className="client-form-field">{t("MikroTik Profile")}<select value={values.mikrotik_profile_name} disabled={!values.mikrotik_router_id} onChange={e=>set("mikrotik_profile_name",e.currentTarget.value)}><option value="">{t("Select Profile")}</option>{profiles.map(x=><option key={x.profile_name} value={x.profile_name}>{x.profile_name}</option>)}</select></label>}
 <button type="button" disabled={fetcher.state!=="idle"||!ready} onClick={()=>{pending.current=true;fetcher.submit({...values,intent:"create",quick_customer_create:"1",status:"active",display_on_profile:"1",assignment_mode:"manual"},{method:"post",action:"/configuration/package"});}}>{t("Add Package")}</button>
 </div>{fetcher.state==="idle"&&fetcher.data?.error&&<p role="alert">{fetcher.data.error}</p>}
 {fetcher.state==="idle"&&fetcher.data?.ok&&<p role="status">{t("Package added.")}</p>}
 </details>;
}

