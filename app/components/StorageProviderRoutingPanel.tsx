import {useEffect,useRef,useState,type CSSProperties,type FormEvent} from "react";
import {useUiLanguage} from "../lib/use-ui-language";
import {quotaPressure} from "../lib/resource-quota-display";
import {useLocation} from "react-router";
import {ManagementWorkspace} from "./ManagementWorkspace";

export type ProviderRoutingState = {
 providers: Array<{id:string;kind:string;label:string;enabled:boolean;revision:string;families:string[];configured:boolean}>;
 rules: Array<{family:string;providerIds:string[];enabled:boolean;revision:string|null}>;
 ready:boolean;
 queue?:{pending:number;dispatching:number;review:number;verified:number}|null;
};
type Provider=ProviderRoutingState["providers"][number];
type RouteRule=ProviderRoutingState["rules"][number];
type QuotaProbe={ok:boolean;usedBytes:number|null;limitBytes:number|null;checkedAtMs:number|null;source?:string|null;eligible?:boolean};
type Reply={success?:boolean;state?:ProviderRoutingState;probe?:QuotaProbe;ok?:boolean;usedBytes?:number|null;limitBytes?:number|null;checkedAtMs?:number|null;source?:string|null;eligible?:boolean;error?:string};
const providerNames:Record<string,string>={
 cloudflare_r2:"Cloudflare R2",cloudflare_d1_backup:"Cloudflare D1",cloudflare_kv:"Cloudflare KV",
 firebase_rtdb:"Firebase Realtime Database",firebase_storage:"Firebase Storage",firebase_firestore:"Firestore",
 s3_compatible:"S3-compatible storage",supabase_storage:"Supabase Storage",backblaze_b2:"Backblaze B2",
 custom_rest:"Custom REST / Webhook"
};
const providerCredentials:Record<string,string>={
 cloudflare_r2:'{"token":"…"}',cloudflare_d1_backup:'{"token":"…"}',cloudflare_kv:'{"token":"…"}',
 firebase_rtdb:'{"clientEmail":"…","privateKey":"…"}',firebase_storage:'{"clientEmail":"…","privateKey":"…"}',firebase_firestore:'{"clientEmail":"…","privateKey":"…"}',
 s3_compatible:'{"endpoint":"…","accessKeyId":"…","secretAccessKey":"…"}',
 backblaze_b2:'{"region":"…","keyId":"…","applicationKey":"…"}',supabase_storage:'{"token":"…"}',custom_rest:'{"readToken":"…","writeToken":"…"}',
};
type CredentialField={key:string;label:string;optional?:true;multiline?:true};
const tokenField={key:"token",label:"Access token"};
const googleFields:CredentialField[]=[{key:"clientEmail",label:"Service account email"},{key:"privateKey",label:"Service account private key (PEM)",multiline:true}];
const credentialFields:Record<string,CredentialField[]>={
 cloudflare_r2:[tokenField],cloudflare_d1_backup:[tokenField],cloudflare_kv:[tokenField],
 firebase_rtdb:googleFields,firebase_storage:googleFields,firebase_firestore:googleFields,
 s3_compatible:[{key:"endpoint",label:"S3 HTTPS endpoint"},{key:"accessKeyId",label:"Access key ID"},{key:"secretAccessKey",label:"Secret access key"},{key:"sessionToken",label:"Temporary session token",optional:true}],
 backblaze_b2:[{key:"region",label:"Region"},{key:"keyId",label:"Application key ID"},{key:"applicationKey",label:"Application key"}],
 supabase_storage:[{key:"token",label:"Scoped user access token"},{key:"apiKey",label:"Project publishable key",optional:true}],
 custom_rest:[{key:"readToken",label:"Archive read token"},{key:"writeToken",label:"Archive write token"}],
};
const routeNames:Record<string,string>={backup:"Encrypted backups",telemetry:"Ping and traffic telemetry",snapshots:"OLT and router snapshots",media:"Invoices and document media"};
const field:CSSProperties={boxSizing:"border-box",padding:"8px 10px",width:"100%",minWidth:0,borderRadius:7,border:"1px solid var(--surface-border,var(--erp-border,#cbd5e1))",background:"var(--bg-surface,var(--erp-surface,#fff))",color:"inherit"};
const group:CSSProperties={background:"var(--bg-surface,var(--erp-surface,#fff))",border:"1px solid var(--surface-border,var(--erp-border,#cbd5e1))",borderRadius:12,padding:14,display:"grid",gap:9,minWidth:0};
const grid:CSSProperties={display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,220px),1fr))",gap:10};
const row:CSSProperties={display:"flex",alignItems:"center",flexWrap:"wrap",gap:8};
const labelStyle:CSSProperties={display:"grid",gap:4,minWidth:0};
function objectJSON(raw:string):Record<string,unknown>|null{
 if(!raw.trim())return null;
 const parsed:unknown=JSON.parse(raw);
 if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw new Error("object");
 return parsed as Record<string,unknown>;
}
function ruleDrafts(state:ProviderRoutingState):Record<string,RouteRule>{
 return Object.fromEntries(state.rules.map(r=>[r.family,{...r,providerIds:[...r.providerIds]}]));
}
function initialForm(p?:Provider){
 return {id:p?.id??null,revision:p?.revision??null,label:p?.label??"",kind:p?.kind??"cloudflare_r2",accountRef:"",resourceRef:"",credentials:"",credentialValues:{} as Record<string,string>,advanced:false,usageEndpoint:"",usageToken:"",password:"",free:false};
}

export default function StorageProviderRoutingPanel({initial}:{initial:ProviderRoutingState}){
 const {t,language}=useUiLanguage();
 const location=useLocation();
 const [state,setState]=useState(initial);
 const [rules,setRules]=useState(()=>ruleDrafts(initial));
 const [form,setForm]=useState<ReturnType<typeof initialForm>|null>(null);
 const [toggle,setToggle]=useState<{provider:Provider;password:string}|null>(null);
 const [busy,setBusy]=useState(false);
 const [notice,setNotice]=useState<{error:boolean;text:string}|null>(null);
 const [probes,setProbes]=useState<Record<string,QuotaProbe&{revision:string}>>({});
 const activeRequest=useRef<AbortController|null>(null);
 useEffect(()=>()=>activeRequest.current?.abort(),[]);
 const enabled=state.providers.filter(p=>p.enabled);
 const disabled=state.providers.filter(p=>!p.enabled);
 const params=new URLSearchParams(location.search);
 const pane=params.get("storageView");
 const selected=pane==="provider"?enabled.find(p=>p.id===params.get("storageProvider")):undefined;
 const mode=pane==="routing"?"routing":pane==="disabled"&&disabled.length?"disabled":selected?"provider":"overview";
 const active=selected?"storage-provider-"+selected.id:"storage-"+mode;
 const destination=(view:string,provider?:string)=>{
  const p=new URLSearchParams(location.search);
  p.delete("storageProvider");
  if(view==="overview")p.delete("storageView");else p.set("storageView",view);
  if(provider)p.set("storageProvider",provider);
  return location.pathname+(p.size?"?"+p.toString():"");
 };
 const views=[
  {id:"storage-overview",label:t("Storage providers"),to:destination("overview")},
  ...enabled.map(p=>({id:"storage-provider-"+p.id,label:p.label,to:destination("provider",p.id),
      description:providerNames[p.kind]??p.kind,status:t(p.configured?"Configured":"Not configured")})),
  {id:"storage-routing",label:t("Routing priorities"),to:destination("routing")},
  ...(disabled.length?[{id:"storage-disabled",label:t("Manage disabled providers"),to:destination("disabled")}]:[]),
 ];
 useEffect(()=>{
  setForm(null);setToggle(null);setNotice(null);
 },[location.search]);
 const displayBytes=(n:number|null)=>n===null?t("Unknown"):new Intl.NumberFormat(language==="bn"?"bn-BD":"en-GB").format(n)+" "+t("bytes");

 async function request(data:Record<string,unknown>,accept:(reply:Reply)=>void){
  if(activeRequest.current)return;
  const controller=new AbortController();activeRequest.current=controller;
  setBusy(true);setNotice(null);
  try{
   const body=JSON.stringify(data);
   if(new TextEncoder().encode(body).byteLength>32768)throw new Error("size");
   const response=await fetch("/storage-governance?dynamicStorage=1",{method:"POST",credentials:"same-origin",cache:"no-store",redirect:"error",headers:{"Content-Type":"application/json","Accept":"application/json"},body,signal:controller.signal});
   const reply=await response.json() as Reply;
   if(!response.ok||reply.success===false)throw new Error("request");
   if(reply.state){
    setState(reply.state);setRules(ruleDrafts(reply.state));
   }
   accept(reply);
  }catch{
   if(!controller.signal.aborted)setNotice({error:true,text:t("Storage request failed. Reload if another administrator changed the configuration.")});
  }finally{
   if(activeRequest.current===controller){activeRequest.current=null;if(!controller.signal.aborted)setBusy(false);}
  }
 }
 function edit(p?:Provider){setNotice(null);setToggle(null);setForm(initialForm(p));}
 function submit(e:FormEvent){
  e.preventDefault();if(!form||busy)return;
  let credentials:Record<string,unknown>|null;
  if(form.advanced){
   try{credentials=objectJSON(form.credentials);}catch{setNotice({error:true,text:t("Credentials must be a valid JSON object.")});return;}
  }else{
   const descriptors=credentialFields[form.kind]??[];
   const entered=Object.fromEntries(descriptors.filter(({key})=>form.credentialValues[key]?.trim()).map(({key})=>[key,form.credentialValues[key]]));
   credentials=Object.keys(entered).length?entered:null;
   if((!form.id||credentials)&&descriptors.some(({key,optional})=>!optional&&!entered[key])){
    setNotice({error:true,text:t("Enter all required credential fields to replace the saved credential set.")});return;
   }
  }
  const profile=form.accountRef||form.resourceRef||!form.id?{accountRef:form.accountRef.trim(),resourceRef:form.resourceRef.trim()}:null;
  const usageProfile=form.usageEndpoint||form.usageToken||!form.id?{endpoint:form.usageEndpoint.trim(),token:form.usageToken}:null;
  const id=form.id;
  const values={op:"save_provider",id,revision:form.revision,kind:form.kind,label:form.label.trim(),profile,credentials,usageProfile,password:form.password,freeTierConfirmed:form.free};
  void request(values,()=>{setForm(null);if(id)setProbes(prev=>{const next={...prev};delete next[id];return next;});setNotice({error:false,text:t("Provider settings saved.")});});
  setForm({...form,accountRef:"",resourceRef:"",credentials:"",credentialValues:{},usageEndpoint:"",usageToken:"",password:""});
 }
 function submitToggle(e:FormEvent){
  e.preventDefault();if(!toggle||busy)return;
  const p=toggle.provider;
  void request({op:"set_enabled",id:p.id,revision:p.revision,enabled:!p.enabled,password:toggle.password},()=>{
   setToggle(null);setProbes(prev=>{const next={...prev};delete next[p.id];return next;});
   setNotice({error:false,text:t("Provider status saved.")});
  });
  setToggle({...toggle,password:""});
 }
 function probe(p:Provider){
  void request({op:"probe",id:p.id,revision:p.revision},reply=>{
   const v=reply.probe??(typeof reply.ok==="boolean"?{ok:reply.ok,usedBytes:reply.usedBytes??null,limitBytes:reply.limitBytes??null,checkedAtMs:reply.checkedAtMs??null,source:reply.source,eligible:reply.eligible}:null);
   if(!v){setNotice({error:true,text:t("Connection or quota result unavailable.")});return;}
   setProbes(prev=>({...prev,[p.id]:{...v,revision:p.revision}}));
  });
 }
 function providerCard(p:Provider){
  const observation=probes[p.id];
  const usage=observation?.revision===p.revision?observation:undefined;
  const pressure=usage?.ok?quotaPressure(usage.usedBytes,usage.limitBytes):null;
  return <article key={p.id} style={group}>
   <div style={row}><strong>{p.label}</strong><span>{providerNames[p.kind]??p.kind}</span>{!p.configured&&<span>{t("Configuration incomplete")}</span>}</div>
   <div style={row}>
    <button disabled={busy} type="button" onClick={()=>edit(p)}>{t("Edit")}</button>
    <button disabled={busy||!p.configured} type="button" onClick={()=>probe(p)}>{t("Test Connection / Live Usage")}</button>
    <button disabled={busy} type="button" onClick={()=>{setForm(null);setNotice(null);setToggle({provider:p,password:""});}}>{t(p.enabled?"Disable":"Enable")}</button>
   </div>
   {usage&&<div role={usage.ok?"status":"alert"}>
    <strong>{t(usage.ok?"Connection verified":"Connection or quota unavailable")}</strong>
    <div>{t("Usage / quota")}: {displayBytes(usage.usedBytes)} / {displayBytes(usage.limitBytes)}</div>
    {usage.ok&&<div>{t("Quota source")}: {t(usage.source??"Verified quota feed")}</div>}
    {pressure!==null&&pressure>0&&<p data-quota-pressure={pressure} role={pressure>=95?"alert":undefined}>
     {t("Storage quota at last verified check")}: <strong>{pressure}% {t("threshold reached")}</strong>
    </p>}
    {usage.ok&&usage.eligible===false&&<div>{t("Not eligible for writes at the last verified quota check.")}</div>}
    {usage.checkedAtMs!==null&&<div>{t("Checked")}: {new Date(usage.checkedAtMs).toLocaleString(language==="bn"?"bn-BD":"en-GB")}</div>}
   </div>}
  </article>;
 }
 function changeRule(family:string,patch:Partial<RouteRule>){
  setRules(x=>({...x,[family]:{...(x[family]??{family,providerIds:[],enabled:false,revision:null}),...patch}}));
 }
 function priority(ids:string[],index:number,to:number){
  const next=[...ids];[next[index],next[to]]=[next[to],next[index]];return next;
 }

 return <section aria-label={t("Dynamic storage routing")} style={group} data-section-key="storage-dynamic-provider-routing">
  <h2 style={{margin:0}}>{t("Dynamic storage routing")}</h2>
  <p style={{margin:0}}>{t("Set a priority for each data type. Unavailable providers and providers at 80% of their verified quota are skipped. Unknown quota does not enable writes.")}</p>
  {initial.queue?<p role="status">{t("Archive queue")}: {t("Queued")} {initial.queue.pending}, {t("In progress")} {initial.queue.dispatching}, {t("Needs review")} {initial.queue.review}, {t("Verified")} {initial.queue.verified}.</p>:null}
  {!state.ready?<p role="status">{t("Dynamic storage setup is unavailable for this installation.")}</p>:
  <ManagementWorkspace title={t("Storage provider management")} views={views} active={active}
    searchLabel={t("Find a provider or section")} emptyLabel={t("No storage sections match")} backLabel={t("Back to storage providers")}>
   {mode!=="routing"&&<div style={row}><button type="button" disabled={busy} onClick={()=>edit()}>{t("Add storage provider")}</button></div>}
   {notice&&<p role={notice.error?"alert":"status"}>{notice.text}</p>}
   {toggle&&<form style={group} onSubmit={submitToggle}>
    <strong>{t(toggle.provider.enabled?"Disable provider":"Enable provider")}: {toggle.provider.label}</strong>
    <label style={labelStyle}>{t("Current administrator password")}<input style={field} required type="password" autoComplete="current-password" value={toggle.password} onChange={e=>setToggle({...toggle,password:e.target.value})}/></label>
    <div style={row}><button disabled={busy}>{t("Confirm")}</button><button type="button" disabled={busy} onClick={()=>setToggle(null)}>{t("Cancel")}</button></div>
   </form>}
   {form&&<form style={group} onSubmit={submit} autoComplete="off">
    <h3 style={{margin:0}}>{t(form.id?"Edit storage provider":"Add storage provider")}</h3>
    <p style={{margin:0}}>{t(form.id?"Leave protected fields blank to keep saved values. Saved endpoints and secrets are never displayed. After saving, enable the provider again.":"Endpoints and credentials are encrypted. Use a free plan with verified limits; do not enter paid credentials. Enable the provider after saving.")}</p>
    <div style={grid}>
     <label style={labelStyle}>{t("Provider label")}<input style={field} required maxLength={80} value={form.label} onChange={e=>setForm({...form,label:e.target.value})}/></label>
     <label style={labelStyle}>{t("Provider type")}<select style={field} disabled={!!form.id} value={form.kind} onChange={e=>setForm({...form,kind:e.target.value,credentials:"",credentialValues:{},advanced:false})}>{Object.entries(providerNames).map(([kind,name])=><option key={kind} value={kind}>{t(name)}</option>)}</select></label>
     <label style={labelStyle}>{t("Account / project reference")}<input style={field} type="password" autoComplete="new-password" maxLength={512} value={form.accountRef} onChange={e=>setForm({...form,accountRef:e.target.value})}/></label>
     <label style={labelStyle}>{t("Resource reference / storage endpoint")}<input style={field} type="password" autoComplete="new-password" maxLength={1024} value={form.resourceRef} onChange={e=>setForm({...form,resourceRef:e.target.value})}/></label>
     {form.advanced?
      <label style={labelStyle}>{t("Credentials (JSON object)")}<input style={field} type="password" autoComplete="new-password" spellCheck={false} maxLength={26000} value={form.credentials} onChange={e=>setForm({...form,credentials:e.target.value})}/><small><code>{providerCredentials[form.kind]}</code></small></label>:
      (credentialFields[form.kind]??[]).map(({key,label,optional,multiline})=><label key={key} style={labelStyle}>{t(label)}{optional&&<small>{t("Optional")}</small>}
       {multiline?<textarea style={field} rows={3} spellCheck={false} autoComplete="off" maxLength={20000} value={form.credentialValues[key]??""} onChange={e=>setForm({...form,credentialValues:{...form.credentialValues,[key]:e.target.value}})}/>:
        <input style={field} type="password" autoComplete="new-password" spellCheck={false} maxLength={8192} value={form.credentialValues[key]??""} onChange={e=>setForm({...form,credentialValues:{...form.credentialValues,[key]:e.target.value}})}/>}
      </label>)}
     <div><button type="button" aria-pressed={form.advanced} disabled={busy} onClick={()=>setForm({...form,advanced:!form.advanced,credentials:"",credentialValues:{}})}>{t(form.advanced?"Use credential fields":"Use advanced JSON")}</button></div>
     <label style={labelStyle}>{t("Quota endpoint (HTTPS)")}<input style={field} type="password" autoComplete="new-password" maxLength={1024} required={!form.id} value={form.usageEndpoint} onChange={e=>setForm({...form,usageEndpoint:e.target.value})}/></label>
     <label style={labelStyle}>{t("Current administrator password")}<input style={field} required type="password" autoComplete="current-password" value={form.password} onChange={e=>setForm({...form,password:e.target.value})}/></label>
     <label style={labelStyle}>{t("Quota endpoint token")}<input style={field} type="password" autoComplete="new-password" maxLength={8192} required={!form.id} value={form.usageToken} onChange={e=>setForm({...form,usageToken:e.target.value})}/></label>
    </div>
    <label><input type="checkbox" checked={form.free} required onChange={e=>setForm({...form,free:e.target.checked})}/> {t("I confirm this storage account is approved for free-tier use.")}</label>
    <div style={row}><button disabled={busy}>{t("Save provider")}</button><button type="button" disabled={busy} onClick={()=>setForm(null)}>{t("Cancel")}</button></div>
   </form>}
   {mode==="overview"&&<p>{t(enabled.length?"Select an enabled account to configure it or verify its capacity.":"No active storage providers.")}</p>}
   {selected&&providerCard(selected)}
   {mode==="disabled"&&<div style={{display:"grid",gap:8}}>{disabled.map(p=>providerCard(p))}</div>}
   {mode==="routing"&&<><h3 style={{margin:0}}>{t("Routing priorities")}</h3>
   {Object.entries(routeNames).map(([family,name])=>{
    const rule=rules[family]??{family,providerIds:[],enabled:false,revision:null};
    const options=enabled.filter(p=>p.families.includes(family));
    const shown=rule.providerIds.filter(id=>options.some(p=>p.id===id));
    return <fieldset key={family} style={group}>
     <legend>{t(name)}</legend>
     <label><input type="checkbox" checked={rule.enabled} onChange={e=>changeRule(family,{enabled:e.target.checked})}/> {t("Enable this route")}</label>
     {shown.length>0&&<ol style={{paddingInlineStart:22,margin:0,display:"grid",gap:6}}>{shown.map((id,i)=><li key={id}><div style={row}>
      <strong>{options.find(p=>p.id===id)?.label}</strong>
      <button type="button" disabled={busy||i===0} aria-label={t("Move provider up")} onClick={()=>changeRule(family,{providerIds:priority(shown,i,i-1)})}>↑</button>
      <button type="button" disabled={busy||i===shown.length-1} aria-label={t("Move provider down")} onClick={()=>changeRule(family,{providerIds:priority(shown,i,i+1)})}>↓</button>
      <button type="button" disabled={busy} onClick={()=>changeRule(family,{providerIds:shown.filter(x=>x!==id)})}>{t("Remove from route")}</button>
     </div></li>)}</ol>}
     <label style={labelStyle}>{t("Add enabled provider")}<select style={field} value="" disabled={busy} onChange={e=>{if(e.target.value)changeRule(family,{providerIds:[...shown,e.target.value]});}}>
      <option value="">{t("Select provider")}</option>
      {options.filter(p=>!shown.includes(p.id)).map(p=><option key={p.id} value={p.id}>{p.label}</option>)}
     </select></label>
     <div><button type="button" disabled={busy||rule.enabled&&!shown.length} onClick={()=>void request({op:"save_rule",family,providerIds:shown,enabled:rule.enabled,revision:rule.revision},()=>setNotice({error:false,text:t("Routing priority saved.")}))}>{t("Save routing priority")}</button></div>
    </fieldset>;
   })}</>}
  </ManagementWorkspace>}
 </section>;
}
