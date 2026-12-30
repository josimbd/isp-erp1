import {showJoslinkActivation} from "../lib/joslink-license-client";
import {useUiLanguage} from "../lib/use-ui-language";
import {MonitoringFields} from "./RouterCollectionSettings";
import {CollectorPresetSelect} from "./CollectorPresetSelect";
import {useEffect,useState} from "react";
import {NetworkLocationFields,type NetworkLocationOptions} from "./NetworkLocationFields";
import {blankEndpoint,emptyRouter,routerRoles,type EndpointKey,type EndpointDraft,type RouterDraft} from "../lib/mikrotik-router-form";
import {transports,type Transport} from "../lib/mikrotik-workspace";

// Older router records may come from an API that does not return monitoring preferences.
type LoadedRouter = Omit<RouterDraft,"collection"|"collectionVersion"> & Partial<Pick<RouterDraft,"collection"|"collectionVersion">>;

export async function routerJson<T>(url:string,init?:RequestInit):Promise<T>{
 const res=await fetch(url,{credentials:"same-origin",cache:"no-store",...init});
 const body=await res.json().catch(()=>({})) as T & {error?:string};
 showJoslinkActivation(res.status,body);
 if(!res.ok)throw Error(body.error||"Router request failed ("+res.status+").");
 return body;
}
export function MikrotikRouterForm({id,branches,pops,close,saved,visibleModes}:NetworkLocationOptions&{id:number|null;visibleModes?:string[];close:()=>void;saved:(id:number,enrolled:boolean)=>void}){
  const {t}=useUiLanguage();
 const [draft,set]=useState<LoadedRouter|null>(id?null:emptyRouter),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const [requestId]=useState(()=>crypto.randomUUID());
 useEffect(()=>{
  if(!id)return;const ctrl=new AbortController();
  routerJson<LoadedRouter>("/api/mikrotik/routers/"+id,{signal:ctrl.signal}).then(d=>{if(ctrl.signal.aborted)return;
   if(!d.policy.routes.some(r=>r.key==="cf_direct")&&(!visibleModes||visibleModes.includes("cf_direct"))){
    d.policy.routes.push({key:"cf_direct",enabled:false});
   }
   set(d)}).catch(e=>{if(!ctrl.signal.aborted)setError(e.message)});
  return ()=>ctrl.abort();
 },[id]);
 if(!draft)return <p role={error?"alert":"status"}>{error||t("Loading router settings.")}</p>;
 const d=draft;
 const {collection,collectionVersion,...router}=d;
 const monitoring=collection && collectionVersion!==undefined ? collection : null;
 const enabled=d.policy.routes.filter(r=>r.enabled&&(!visibleModes||visibleModes.includes(r.key)));
 function move(key:Transport,index:number){const routes=[...d.policy.routes],i=routes.findIndex(r=>r.key===key);routes.splice(index,0,routes.splice(i,1)[0]);set({...d,policy:{...d.policy,routes}})}
 function endpoint(k:EndpointKey,patch:Partial<EndpointDraft>){set({...d,endpoints:{...d.endpoints,[k]:{...blankEndpoint(),...d.endpoints[k],...patch}}})}
 async function save(form:HTMLFormElement){
  if(busy)return;setBusy(true);setError("");
  const fields=new FormData(form),location=(key:string)=>Number(fields.get(key))||null;
  try{const out=await routerJson<{id:number;enrolled:boolean}>("/api/mikrotik/routers"+(id?"/"+id:""),{method:id?"PATCH":"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({...router,...(monitoring?{collection:monitoring,collectionVersion}:{}),requestId,branch_id:location("branch_id"),pop_id:location("pop_id")})});saved(out.id,out.enrolled);
  }catch(e){setError(e instanceof Error?e.message:"Save failed.")}finally{setBusy(false)}
 }
 return <form onSubmit={e=>{e.preventDefault();void save(e.currentTarget)}}><fieldset disabled={busy}><legend>{t("Router & location")}</legend>
  {!id&&<CollectorPresetSelect driver="mikrotik" accept={p=>!!p.transport&&(!visibleModes||visibleModes.includes(p.transport))} apply={p=>set({...d,policy:{...d.policy,interval:p.interval,routes:d.policy.routes.map(r=>({...r,enabled:r.key===p.transport}))}})}/>}
  <label>{t("Router name")}<input autoFocus maxLength={80} value={d.name} onChange={e=>set({...d,name:e.target.value})} required/></label>
  <label>{t("Router type")}<select value={d.role} onChange={e=>set({...d,role:e.target.value as RouterDraft["role"]})}>{routerRoles.map(role=><option key={role} value={role}>{t(role)}</option>)}</select></label>
  <NetworkLocationFields branches={branches} pops={pops} initial={d} allowUnassigned/>
 </fieldset>
 {monitoring&&<MonitoringFields disabled={busy} title="Monitoring for this router" policy={monitoring} change={collection=>set({...d,collection})}/>}
 <fieldset disabled={busy}><legend>{t("Connection modes & failover")}</legend>
 {(!visibleModes||visibleModes.includes("outbound_agent"))&&<button type="button" onClick={()=>set({...d,policy:{...d.policy,routes:d.policy.routes.map(r=>({...r,enabled:r.key==="outbound_agent"}))}})}>{t("Agent only / Behind NAT")}</button>}
 <button type="button" onClick={()=>set({...d,policy:{...d.policy,routes:d.policy.routes.map(r=>({...r,enabled:!visibleModes||visibleModes.includes(r.key)}))}})}>{visibleModes&&visibleModes.length<6?t("Enable available modes"):t("Enable all six")}</button>
 {d.policy.routes.map((r,i)=>visibleModes&&!visibleModes.includes(r.key)?null:<div className="mk-w-policy" key={r.key}><label><input type="checkbox" checked={r.enabled} onChange={e=>set({...d,policy:{...d.policy,routes:d.policy.routes.map(m=>m.key===r.key?{...m,enabled:e.target.checked}:m)}})}/>{t(transports[r.key])}</label>
 <label>{t("Priority")}<select aria-label={t(transports[r.key])+" "+t("priority")} value={i} onChange={e=>move(r.key,Number(e.target.value))}>{d.policy.routes.map((m,n)=><option key={m.key} value={n}>{n+1}</option>)}</select></label></div>)}
 {enabled.length>0&&<label>{t("Primary failover mode")}<select value={enabled[0].key} onChange={e=>move(e.target.value as Transport,0)}>{enabled.map(m=><option key={m.key} value={m.key}>{t(transports[m.key])}</option>)}</select></label>}</fieldset>
 {enabled.map(({key})=>{
  if(key==="outbound_agent")return <fieldset key={key}><legend>{t("Router Agent")}</legend><p>{t("The router connects outbound.")} {id?t("Existing keys are preserved when you save."):t("Saving creates separate PPPoE and monitoring credentials.")}</p></fieldset>;
  const v=d.endpoints[key]??blankEndpoint(),snmp=key==="snmp",plain=key==="cf_direct"&&v.protocol==="api",directApi=key==="cf_direct"&&v.protocol==="direct_api",tls=!plain&&!directApi&&["api_ssl","cf_direct","direct_rest","tunnel_rest"].includes(key);
  const configured=!!v.hasSecret||[v.host,v.port,v.username,v.password,v.community].some(value=>String(value??"").trim()!=="");
  return <fieldset key={key} disabled={busy}><legend>{t(transports[key])}</legend>
   {key==="cf_direct"&&<label>{t("Protocol")}<select name="router_cf_direct_protocol" value={v.protocol??"api_ssl"} onChange={e=>{
    const protocol=e.target.value==="direct_api"?"direct_api":e.target.value==="api"?"api":"api_ssl";
    endpoint(key,{protocol,tlsVerify:protocol==="api_ssl",password:"",hasSecret:false,port:"",host:""});
   }}>
    <option value="api_ssl">{t("API-SSL (TLS)")}</option>
    <option value="direct_api">{t("Direct API (no TLS)")}</option>
    <option value="api">{t("API (private tunnel)")}</option>
   </select></label>}
   {directApi&&<p role="alert">{t("Direct API sends your router password and data without encryption. Use API-SSL on public networks.")}</p>}
   {plain&&<p>{t("Use this router’s private tunnel IP. No RouterOS certificate is needed.")}</p>}
   <p>{configured?t("This endpoint is configured. Complete all connection fields; saved credentials are preserved."):t("Enabled for failover. Add an endpoint when ready; this mode is skipped until configured.")}</p>
   <label>{plain?t("Private tunnel IP"):t("Host IP / domain")}<input name={"router_"+key+"_host"} value={v.host} onChange={e=>endpoint(key,{host:e.target.value})} required={configured}/></label>
   <label>{snmp?t("SNMP port"):(key==="api"||plain||directApi)?t("API port"):(key==="api_ssl"||key==="cf_direct")?t("API-SSL port"):t("HTTPS port")}<input name={"router_"+key+"_port"} type="number" min="1" max="65535" value={v.port} onChange={e=>endpoint(key,{port:e.target.value})} required={configured}/></label>
   {!snmp&&<label>{t("RouterOS username")}<input name={"router_"+key+"_username"} value={v.username} autoComplete="off" onChange={e=>endpoint(key,{username:e.target.value})} required={configured}/></label>}
   <label>{snmp?t("Read-only SNMP community"):t("RouterOS password")}<input name={"router_"+key+"_credential"} type="password" autoComplete="new-password" placeholder={v.hasSecret?t("Saved credential"):undefined} required={configured&&!v.hasSecret} value={snmp?v.community:v.password} onChange={e=>endpoint(key,snmp?{community:e.target.value}:{password:e.target.value})}/></label>
   {tls&&<label><input name={"router_"+key+"_verify_tls"} type="checkbox" checked={v.tlsVerify} onChange={e=>endpoint(key,{tlsVerify:e.target.checked})} required={configured}/>{t("Verify TLS certificate (required for configured endpoints)")}</label>}
  </fieldset>})}
 <fieldset disabled={busy}><legend>{t("Sync settings")}</legend><label>{t("Sync direction")}<select value={d.policy.push&&d.policy.pull?"both":d.policy.push?"push":d.policy.pull?"pull":"off"} onChange={e=>set({...d,policy:{...d.policy,push:["both","push"].includes(e.target.value),pull:["both","pull"].includes(e.target.value)}})}>
 <option value="both">{t("Both directions")}</option><option value="push">{t("ERP to MikroTik")}</option><option value="pull">{t("MikroTik to ERP")}</option><option value="off">{t("Paused")}</option></select></label>
 {(["interval","retries"] as const).map(k=><label key={k}>{k==="interval"?t("Polling interval (seconds)"):t("Automatic retry limit")}<input type="number" min={k==="interval"?1:0} max={k==="interval"?86400:50} required={!id} value={d.policy[k]??""} onChange={e=>set({...d,policy:{...d.policy,[k]:e.target.value===""?null:Number(e.target.value)}})}/></label>)}
 <label>{t("Connection timeout (seconds)")}<input type="number" min="1" max="300" required value={d.timeout??""} onChange={e=>set({...d,timeout:e.target.value===""?null:Number(e.target.value)})}/></label></fieldset>
 {error&&<p role="alert">{error}</p>}<footer><button type="button" onClick={close} disabled={busy}>{t("Cancel")}</button><button className="mk-w-primary" disabled={busy||!enabled.length}>{busy?t("Saving..."):t("Save Router")}</button></footer></form>;
}
