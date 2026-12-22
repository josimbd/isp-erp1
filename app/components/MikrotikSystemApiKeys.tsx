import {useUiLanguage} from "../lib/use-ui-language";
import {useEffect,useRef,useState} from "react";

type RouterOption={id:number;name:string};
type Action="sync_customer"|"set_service"|"set_profile";
type ApiKey={id:number;name:string;is_active:number;created_at:string;last_used_at:string|null;router_ids?:number[];actions?:Action[];scope_available?:boolean};
type IssuedKey={token:string;endpoint:string};
type ApiResult={keys?:ApiKey[];token?:string;endpoint?:string};
const endpoint="/api/mikrotik/webhook-keys";
const actionLabels:Record<Action,string>={sync_customer:"Sync a customer",set_service:"Enable or disable service",set_profile:"Change the assigned PPPoE profile"};
const permissionError="System API permission is unavailable. Reopen this window after signing in with an authorized administrator.";
function keyList(value:unknown):ApiKey[]{
 if(!Array.isArray(value))throw Error("System API key list is unavailable.");
 return value.map(row=>{
  if(!row||typeof row!=="object"||!Number.isSafeInteger(row.id)||row.id<1||typeof row.name!=="string"||row.name.length>80||
   ![0,1].includes(row.is_active)||typeof row.created_at!=="string"||!(row.last_used_at===null||typeof row.last_used_at==="string")||
   !Array.isArray(row.router_ids)||!row.router_ids.every((id:unknown)=>typeof id==="number"&&Number.isSafeInteger(id)&&id>0)||
   !Array.isArray(row.actions)||!row.actions.every((action:unknown)=>typeof action==="string"&&Object.hasOwn(actionLabels,action)))throw Error("System API key list is unavailable.");
  // Persist only documented display fields, never unexpected token/hash fields.
  return {id:row.id,name:row.name,is_active:row.is_active,created_at:row.created_at,last_used_at:row.last_used_at,
   router_ids:row.router_ids,actions:row.actions,scope_available:row.scope_available!==false};
 });
}

/** Existing router API permissions control this form; the server rechecks each grant. */
export function MikrotikSystemApiKeys({routers}:{routers:RouterOption[]}){
  const {t}=useUiLanguage();
 const [keys,setKeys]=useState<ApiKey[]>([]),[name,setName]=useState("");
 const [selected,setSelected]=useState<number[]>([]),[actions,setActions]=useState<Action[]>(["sync_customer"]);
 const [busy,setBusy]=useState(false),[ready,setReady]=useState(false),[error,setError]=useState("");
 const [,showIssued]=useState(0),[copied,setCopied]=useState(false);
 const issued=useRef<IssuedKey|null>(null),requests=useRef(new Set<AbortController>());
 const life=useRef({active:true,epoch:0,ready:false,busy:false,copying:false});
 const live=(epoch:number)=>life.current.active&&life.current.epoch===epoch;
 function clearIssued(render=true){
  if(issued.current)issued.current.token="";
  issued.current=null;life.current.copying=false;
  if(render&&life.current.active){showIssued(value=>value+1);setCopied(false);}
 }
 function losePermission(){
  life.current.epoch++;life.current.ready=false;life.current.busy=false;clearIssued();
  for(const request of requests.current)request.abort();
  if(life.current.active){setReady(false);setBusy(false);setKeys([]);setError(permissionError);}
 }
 async function call(form?:FormData){
  const epoch=life.current.epoch;
  if(!live(epoch))throw Error("System API window closed.");
  const controller=new AbortController();requests.current.add(controller);let raw:Record<string,unknown>|null=null;
  try{
   const response=await fetch(endpoint,{method:form?"POST":"GET",body:form,credentials:"same-origin",cache:"no-store",signal:controller.signal});
   if(!live(epoch))throw Error("System API request is no longer current.");
   // Clear a displayed key immediately, even if an error body never completes.
   if(response.status===401||response.status===403){losePermission();throw Error(permissionError);}
   if(!response.ok)throw Error("System API request failed. Refresh these settings before retrying.");
   const value:unknown=await response.json().catch(()=>null);
   raw=value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:null;
   if(!live(epoch))throw Error("System API request is no longer current.");
   if(raw?.success!==true)throw Error("System API settings are unavailable.");
   const data:ApiResult={};
   if(!form)data.keys=keyList(raw.keys);
   if(form?.get("action")==="create"){
    if(typeof raw.token!=="string"||!/^joshook_[0-9a-f]{64}$/.test(raw.token)||raw.endpoint!=="/api/integrations/mikrotik/webhook")throw Error("The API key response is invalid. Refresh before retrying.");
    data.token=raw.token;data.endpoint=raw.endpoint;
   }
   return data;
  }finally{if(raw)delete raw.token;requests.current.delete(controller);}
 }
 async function reload(){
  const epoch=life.current.epoch,data=await call();
  if(live(epoch)){setKeys(data.keys!);life.current.ready=true;setReady(true);}
 }
 useEffect(()=>{
  const epoch=++life.current.epoch;life.current.active=true;life.current.busy=false;life.current.ready=false;
  void reload().catch(()=>{if(live(epoch))setError("System API settings are unavailable.");});
  return ()=>{life.current.active=false;life.current.epoch++;life.current.ready=false;clearIssued(false);
   for(const request of requests.current)request.abort();requests.current.clear();};
 },[]);
 async function submit(form:FormData){
  if(!life.current.active||life.current.busy||!life.current.ready)return;
  const epoch=life.current.epoch;life.current.busy=true;setBusy(true);setError("");clearIssued();
  let data:ApiResult|undefined;
  try{
   data=await call(form);
   if(!live(epoch))return;
   if(form.get("action")==="create"){
    issued.current={token:data.token!,endpoint:data.endpoint!};showIssued(value=>value+1);setName("");
   }
   await reload();
  }catch{if(live(epoch))setError("System API request failed. Refresh these settings before retrying.");}
  finally{if(data)delete data.token;if(live(epoch)){life.current.busy=false;setBusy(false);}}
 }
 async function copyKey(){
  if(!life.current.active||!life.current.ready||life.current.copying||!issued.current)return;
  const epoch=life.current.epoch,key=issued.current;life.current.copying=true;
  try{await navigator.clipboard.writeText(key.token);if(live(epoch)&&issued.current===key)setCopied(true);}
  catch{if(live(epoch)&&issued.current===key)setError("Clipboard is unavailable. Select and copy the key field.");}
  finally{if(live(epoch))life.current.copying=false;}
 }
 const visibleIssued=issued.current;
 return <section data-section-key="mikrotik-system-api-keys" data-menu-key="mikrotik-system-api-keys">
  <p>{t("Create a key for selected routers and actions. Each request must identify its customer and event; retries keep the same event ID.")}</p>
  {error&&<p role="alert">{t(error)}</p>}
  {visibleIssued&&<section aria-label={t("New system API key")} data-section-key="mikrotik-system-api-issued">
   <p>{t("Copy this key now. Closing this window clears it.")}</p>
   <label>{t("New API key")}<input name="system_api_issued_key" data-menu-key="mikrotik-system-api-issued-key" type="password" value={visibleIssued.token} readOnly autoComplete="off" spellCheck={false} style={{width:"100%",boxSizing:"border-box"}}/></label>
   <button name="system-api-copy" data-menu-key="mikrotik-system-api-copy" type="button" disabled={copied||!ready} onClick={()=>void copyKey()}>{copied?t("Copied"):t("Copy API key")}</button>
   <p>{t("Webhook endpoint:")} <code>{visibleIssued.endpoint}</code></p>
  </section>}
  <form name="system-api-create-form" data-menu-key="mikrotik-system-api-create" onSubmit={event=>{
   event.preventDefault();const form=new FormData();form.set("action","create");form.set("name",name.trim());
   form.set("router_ids",JSON.stringify(selected));form.set("actions",JSON.stringify(actions));void submit(form);
  }}>
   <fieldset disabled={busy||!ready}><legend>{t("New scoped API key")}</legend>
    <label>{t("Key name")}<input name="system_api_key_name" data-menu-key="mikrotik-system-api-key-name" value={name} onChange={event=>setName(event.target.value)} maxLength={80} required autoComplete="off"/></label>
    <fieldset><legend>{t("Allowed routers")}</legend>{routers.map(router=><label key={router.id}><input name="system_api_router_ids" value={router.id} data-menu-key="mikrotik-system-api-router-scope" type="checkbox" checked={selected.includes(router.id)} onChange={event=>setSelected(event.target.checked?[...selected,router.id]:selected.filter(id=>id!==router.id))}/>{router.name} {t("· Router ID #")}{router.id}</label>)}</fieldset>
    <fieldset><legend>{t("Allowed actions")}</legend>{(Object.keys(actionLabels) as Action[]).map(action=><label key={action}><input name="system_api_actions" value={action} data-menu-key="mikrotik-system-api-action-scope" type="checkbox" checked={actions.includes(action)} onChange={event=>setActions(event.target.checked?[...actions,action]:actions.filter(item=>item!==action))}/>{t(actionLabels[action])}</label>)}</fieldset>
    <button name="system-api-create" type="submit" disabled={!name.trim()||!selected.length||!actions.length}>{t("Create API key")}</button>
   </fieldset>
  </form>
  <h3>{t("Saved API keys")}</h3>
  {!ready?<p role="status">{error?t("System API controls unavailable."):t("Loading system API permissions…")}</p>:keys.length?<div className="mk-w-table"><table><thead><tr><th>{t("Name")}</th><th>{t("Routers")}</th><th>{t("Actions")}</th><th>{t("Status")}</th><th>{t("Last used")}</th><th>{t("Control")}</th></tr></thead><tbody>{keys.map(key=><tr key={key.id}>
   <td>{key.name}</td><td>{key.router_ids?.map(id=>routers.find(router=>router.id===id)?.name??`Router #${id}`).join(", ")||t("No authorized scope")}</td>
   <td>{key.actions?.map(action=>t(actionLabels[action])).join(", ")||t("None")}</td><td>{key.is_active?key.scope_available===false?t("Scope unavailable"):t("Active"):t("Revoked")}</td><td>{key.last_used_at||t("Never used")}</td>
   <td>{key.is_active===1&&<button name={"system-api-revoke-"+key.id} data-menu-key="mikrotik-system-api-revoke" type="button" disabled={busy||!ready} onClick={()=>{const form=new FormData();form.set("action","revoke");form.set("id",String(key.id));void submit(form)}}>{t("Revoke")}</button>}</td>
  </tr>)}</tbody></table></div>:<p>{t("No scoped system API keys.")}</p>}
 </section>;
}
