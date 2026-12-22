import {useEffect,useRef,useState,type CSSProperties,type FormEvent,type ReactNode} from "react";
import {useUiLanguage} from "../lib/use-ui-language";

export type ProviderRoutingState = {
 providers: Array<{id:string;kind:string;label:string;enabled:boolean;revision:string;families:string[];configured:boolean}>;
 rules: Array<{family:string;providerIds:string[];enabled:boolean;revision:string|null;mode?:"failover"|"mirror"}>;
 ready:boolean;
 queue?:{pending:number;dispatching:number;review:number;verified:number}|null;
 alerts?:Array<{id:string;revision:string;label:string;status:"unavailable"|"quota_blocked"|"write_review";checkedAtMs:number}>|null;
};
type Provider=ProviderRoutingState["providers"][number];
type RouteRule=ProviderRoutingState["rules"][number];
type QuotaProbe={ok:boolean;usedBytes:number|null;limitBytes:number|null;checkedAtMs:number|null;source?:string|null;eligible?:boolean;latencyMs?:number;endpointOrigin?:string|null;resolvedIp?:string|null;revision?:string;status?:"working"|"unavailable"};
type Observation=QuotaProbe&{revision:string;receivedAt:number};
type Reply={success?:boolean;state?:ProviderRoutingState;probe?:QuotaProbe;ok?:boolean;usedBytes?:number|null;limitBytes?:number|null;checkedAtMs?:number|null;source?:string|null;eligible?:boolean;error?:string;latencyMs?:number;endpointOrigin?:string|null;resolvedIp?:string|null;revision?:string;status?:"working"|"unavailable"};
const providerNames:Record<string,string>={
 cloudflare_r2:"Cloudflare R2",cloudflare_d1_backup:"Cloudflare D1",cloudflare_kv:"Cloudflare KV",
 firebase_rtdb:"Firebase Realtime Database",firebase_storage:"Firebase Storage",firebase_firestore:"Firestore",
 s3_compatible:"S3-compatible storage",supabase_storage:"Supabase Storage",backblaze_b2:"Backblaze B2",
 custom_rest:"Custom REST / Webhook",cloudinary:"Cloudinary private archive",github_private_vault:"GitHub Private Repo"
};
const providerCredentials:Record<string,string[]>={
 cloudflare_r2:["token"],cloudflare_d1_backup:["token"],cloudflare_kv:["token"],
 firebase_rtdb:["clientEmail","privateKey"],firebase_storage:["clientEmail","privateKey"],firebase_firestore:["clientEmail","privateKey"],
 s3_compatible:["endpoint","accessKeyId","secretAccessKey"],
 backblaze_b2:["region","keyId","applicationKey"],supabase_storage:["token"],custom_rest:["readToken","writeToken"],cloudinary:["apiKey","apiSecret"],github_private_vault:["token","branch"],
};
const credentialNames:Record<string,string>={
 token:"API token",clientEmail:"Service account email",privateKey:"Private key",
 endpoint:"Admitted HTTPS S3 endpoint",accessKeyId:"Access key ID",secretAccessKey:"Secret access key",
 region:"Region",keyId:"Key ID",applicationKey:"Application key",readToken:"Read access token",writeToken:"Write access token",apiKey:"API key",apiSecret:"API secret",branch:"Repository branch"
};
const presets:readonly {name:string;kind?:string;detail:string;guide?:string}[]=[
 {name:"Cloudflare R2",kind:"cloudflare_r2",detail:"Private encrypted object archives. Verify the account allowance and operations quota.",guide:"https://developers.cloudflare.com/r2/get-started/"},
 {name:"Firebase Storage",kind:"firebase_storage",detail:"Private storage adapter; current storage use requires a billing plan. Do not activate a paid plan.",guide:"https://firebase.google.com/docs/storage/web/start"},
 {name:"Supabase Storage",kind:"supabase_storage",detail:"Private bucket and scoped access. Use a verified free quota feed.",guide:"https://supabase.com/docs/guides/storage/quickstart"},
 {name:"Backblaze B2",kind:"backblaze_b2",detail:"Private encrypted archive. Verify the account allowance and transfer costs.",guide:"https://www.backblaze.com/docs/en/cloud-storage-get-started-with-a-backblaze-integration"},
 {name:"Storj DCS",kind:"s3_compatible",detail:"Admitted S3-compatible gateway only. Free trial is not a permanent quota.",guide:"https://storj.dev/dcs/getting-started"},
 {name:"MinIO / NAS / Local PC / Ubuntu Server",kind:"s3_compatible",detail:"Use an admitted HTTPS gateway for private S3 storage. Never open an unauthenticated NAS or PC port."},
 {name:"Cloudinary",kind:"cloudinary",detail:"Admitted authenticated encrypted archive only. Do not expose NID or photos to a public CDN.",guide:"https://cloudinary.com/documentation/upload_images"},
 {name:"ImageKit.io",detail:"Reference only: no active encrypted document adapter in this workspace. Do not expose NID or photos to a public CDN."},
 {name:"GitHub Private Repo",kind:"github_private_vault",detail:"Encrypted private repository archive only. Verify repository limits and account allowance; storage is not unlimited."},
 {name:"Telegram Bot Channel",detail:"Existing draft setup only; not an unlimited or active backup destination."},
 {name:"pCloud",detail:"Reference only: requires an approved private archive adapter.",guide:"https://help.pcloud.com/article/connect-to-pcloud-using-webdav-and-rsync"},
 {name:"MEGA",detail:"Reference only: requires an approved private archive adapter."},
 {name:"WebDAV / SFTP / Local Agent",detail:"Reference only: use the existing collector and recovery controls for an approved private adapter."},
];
const sections=[
 ["providers","Storage Providers & Presets"],["routing","Routing & Failover Mode"],["diagnostics","Live Ping & IP Diagnostics"],
 ["backups","Auto-Backup & Snapshots"],["alerts","Failover Alerts & Logs"],
] as const;
type Section=typeof sections[number][0];
const railCss=`
.storage-workspace{display:grid;grid-template-columns:minmax(180px,230px) minmax(0,1fr);gap:14px;align-items:start;min-width:0}
.storage-workspace-rail{position:sticky;top:12px;display:grid;gap:8px;min-width:0}
.storage-workspace-nav{display:grid;gap:5px}
.storage-workspace-nav button,.storage-workspace-toggle{color:inherit;background:transparent;text-align:start;border:1px solid transparent;padding:11px 10px;border-radius:8px;overflow-wrap:anywhere;font-weight:600;cursor:pointer}
.storage-workspace-nav button[aria-current="page"]{background:var(--bg-surface,var(--erp-surface,#fff));border-color:var(--surface-border,var(--erp-border,#cbd5e1));color:var(--color-text-main,var(--erp-text,#1e293b));box-shadow:inset 3px 0 0 var(--color-text-main,var(--erp-text,#1e293b))}
.storage-workspace-nav button:focus-visible,.storage-workspace-toggle:focus-visible{outline:2px solid currentColor;outline-offset:2px}
.storage-workspace-toggle{display:none}
@media(max-width:760px){.storage-workspace{grid-template-columns:minmax(0,1fr)}.storage-workspace-rail{position:static}.storage-workspace-toggle{display:block}.storage-workspace[data-menu-open="false"] .storage-workspace-nav{display:none}}
`;
const routeNames:Record<string,string>={backup:"Database backup archives",telemetry:"Ping and traffic telemetry",snapshots:"OLT and router snapshots",media:"Encrypted document media"};
const field:CSSProperties={boxSizing:"border-box",padding:"8px 10px",width:"100%",minWidth:0,borderRadius:7,border:"1px solid var(--surface-border,var(--erp-border,#cbd5e1))",background:"var(--bg-surface,var(--erp-surface,#fff))",color:"inherit"};
const group:CSSProperties={background:"var(--bg-surface,var(--erp-surface,#fff))",border:"1px solid var(--surface-border,var(--erp-border,#cbd5e1))",borderRadius:12,padding:14,display:"grid",gap:9,minWidth:0};
const grid:CSSProperties={display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,220px),1fr))",gap:10};
const row:CSSProperties={display:"flex",alignItems:"center",flexWrap:"wrap",gap:8};
const labelStyle:CSSProperties={display:"grid",gap:4,minWidth:0};
function safeEndpointOrigin(raw:unknown){
 if(typeof raw!=="string")return null;
 try{const u=new URL(raw);return u.protocol==="https:"&&u.origin===raw&&!u.username&&!u.password?u.origin:null;}catch{return null;}
}
function ruleDrafts(state:ProviderRoutingState):Record<string,RouteRule>{
 return Object.fromEntries(state.rules.map(r=>[r.family,{...r,providerIds:[...r.providerIds]}]));
}
function initialForm(p?:Provider,preset?:{name:string;kind?:string}){
 return {id:p?.id??null,revision:p?.revision??null,label:p?.label??preset?.name??"",kind:p?.kind??preset?.kind??"cloudflare_r2",accountRef:"",resourceRef:"",credentials:{} as Record<string,string>,usageEndpoint:"",usageToken:"",password:"",free:false};
}

export default function StorageProviderRoutingPanel({initial,routingPanel,capacityPanel,backupPanel}:{initial:ProviderRoutingState;routingPanel?:ReactNode;capacityPanel?:ReactNode;backupPanel?:ReactNode}){
 const {t,language}=useUiLanguage();
 const [state,setState]=useState(initial);
 const [rules,setRules]=useState(()=>ruleDrafts(initial));
 const [form,setForm]=useState<ReturnType<typeof initialForm>|null>(null);
 const [manageDisabled,setManageDisabled]=useState(false);
 const [toggle,setToggle]=useState<{provider:Provider;password:string;remove?:boolean}|null>(null);
 const [busy,setBusy]=useState(false);
 const [notice,setNotice]=useState<{error:boolean;text:string}|null>(null);
 const [probes,setProbes]=useState<Record<string,Observation>>({});
 const [section,setSection]=useState<Section>("providers"),[mobileMenuOpen,setMobileMenuOpen]=useState(false);
 const [clock,setClock]=useState(()=>Date.now());
 const activeRequest=useRef<AbortController|null>(null);
 useEffect(()=>()=>activeRequest.current?.abort(),[]);
 useEffect(()=>{const timer=setInterval(()=>setClock(Date.now()),30_000);return ()=>clearInterval(timer);},[]);
 useEffect(()=>{setState(initial);setRules(ruleDrafts(initial));setProbes({});setForm(null);setToggle(null);},[initial]);
 const enabled=state.ready?state.providers.filter(p=>p.enabled):[];
 const disabled=state.providers.filter(p=>!p.enabled);
 const latest=(p:Provider)=>p.enabled&&probes[p.id]?.revision===p.revision&&clock-probes[p.id].receivedAt<120_000?probes[p.id]:undefined;
 const freshQuota=(p:Provider)=>{const v=latest(p);return v?.ok&&v.checkedAtMs!==null&&clock-v.checkedAtMs<120_000?v:undefined;};
 const activeFailures=enabled.filter(p=>latest(p)?.ok===false);
 const storedWarnings=(state.alerts??[]).filter(a=>enabled.some(p=>p.id===a.id&&p.revision===a.revision)&&(a.status==="write_review"||!latest(enabled.find(p=>p.id===a.id)!)));
 const activeQuotas=enabled.map(freshQuota);
 const sum=(field:"usedBytes"|"limitBytes")=>{if(activeQuotas.some(v=>!v||v[field]===null))return null;const n=activeQuotas.reduce((a,v)=>a+(v?.[field]??0),0);return Number.isSafeInteger(n)?n:null;};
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
    const next=reply.state;setState(old=>({...next,queue:next.queue??old.queue,alerts:next.alerts===undefined?old.alerts:next.alerts}));setRules(ruleDrafts(next));
    setProbes(old=>Object.fromEntries(Object.entries(old).filter(([id,v])=>next.providers.some(p=>p.id===id&&p.enabled&&p.revision===v.revision))));
   }
   accept(reply);
  }catch{
   if(!controller.signal.aborted)setNotice({error:true,text:t("Storage request failed. Reload if another administrator changed the configuration.")});
  }finally{
   if(activeRequest.current===controller){activeRequest.current=null;if(!controller.signal.aborted)setBusy(false);}
  }
 }
 function edit(p?:Provider,preset?:{name:string;kind?:string}){setNotice(null);setToggle(null);setSection("providers");setForm(initialForm(p,preset));}
 function submit(e:FormEvent){
  e.preventDefault();if(!form||busy)return;
  const keys=providerCredentials[form.kind]??[];
  const supplied=keys.some(k=>Boolean(form.credentials[k]));
  if((!form.id||supplied)&&(!keys.length||keys.some(k=>!form.credentials[k]?.trim()))){setNotice({error:true,text:t("Complete every required credential field, or leave all credentials blank when editing.")});return;}
  const credentials=supplied?Object.fromEntries(keys.map(k=>[k,form.credentials[k]])):null;
  const profile=form.accountRef||form.resourceRef||!form.id?{accountRef:form.accountRef.trim(),resourceRef:form.resourceRef.trim()}:null;
  const usageProfile=form.usageEndpoint||form.usageToken||!form.id?{endpoint:form.usageEndpoint.trim(),token:form.usageToken}:null;
  const id=form.id;
  const values={op:"save_provider",id,revision:form.revision,kind:form.kind,label:form.label.trim(),profile,credentials,usageProfile,password:form.password,freeTierConfirmed:form.free};
  void request(values,()=>{setForm(null);if(id)setProbes(prev=>{const next={...prev};delete next[id];return next;});setNotice({error:false,text:t("Provider settings saved.")});});
  setForm({...form,accountRef:"",resourceRef:"",credentials:{},usageEndpoint:"",usageToken:"",password:""});
 }
 function submitToggle(e:FormEvent){
  e.preventDefault();if(!toggle||busy)return;
  const p=toggle.provider;
  void request(toggle.remove?{op:"delete_provider",id:p.id,revision:p.revision,password:toggle.password}:{op:"set_enabled",id:p.id,revision:p.revision,enabled:!p.enabled,password:toggle.password},()=>{
   setToggle(null);setProbes(prev=>{const next={...prev};delete next[p.id];return next;});
   setNotice({error:false,text:t(toggle.remove?"Unused provider profile removed. Archives are unchanged.":"Provider status saved.")});
  });
  setToggle({...toggle,password:""});
 }
 function probe(p:Provider){
  if(!p.enabled||!p.configured)return;
  void request({op:"probe",id:p.id,revision:p.revision},reply=>{
   const v=reply.probe??(typeof reply.ok==="boolean"?{ok:reply.ok,usedBytes:reply.usedBytes??null,limitBytes:reply.limitBytes??null,checkedAtMs:reply.checkedAtMs??null,source:reply.source,eligible:reply.eligible,latencyMs:reply.latencyMs,endpointOrigin:reply.endpointOrigin,resolvedIp:reply.resolvedIp,revision:reply.revision,status:reply.status}:null);
   if(!v){setNotice({error:true,text:t("Connection or quota result unavailable.")});return;}
   if(v.revision&&v.revision!==p.revision)return;
   const receivedAt=Date.now();setClock(receivedAt);setProbes(prev=>({...prev,[p.id]:{...v,receivedAt,revision:p.revision}}));
  });
 }
 function providerCard(p:Provider){
  return <article key={p.id} style={group} data-storage-provider-status={p.enabled?"on":"off"}>
   <div style={row}><strong>{p.label}</strong><span>{providerNames[p.kind]??p.kind}</span><span>{p.enabled?t("ON"):t("OFF")}</span>{!p.configured&&<span>{t("Configuration incomplete")}</span>}</div>
   <div style={row}>
    <button disabled={busy} type="button" onClick={()=>edit(p)}>{t("Edit")}</button>
    <button disabled={busy} type="button" onClick={()=>{setForm(null);setNotice(null);setToggle({provider:p,password:""});}}>{t(p.enabled?"Disable":"Enable")}</button>
    {!p.enabled&&<button disabled={busy} type="button" onClick={()=>{setForm(null);setNotice(null);setToggle({provider:p,password:"",remove:true});}}>{t("Remove unused profile")}</button>}
   </div>
  </article>;
 }
 function diagnosticCard(p:Provider){
  const usage=latest(p);
  const meter=freshQuota(p),origin=safeEndpointOrigin(usage?.endpointOrigin);
  return <article key={p.id} style={group} data-storage-active-probe={p.id}>
   <div style={row}><strong>{p.label}</strong><span>{providerNames[p.kind]??p.kind}</span><strong role="status">{t(usage?.ok?"WORKING":usage?"Verification failed":"Not measured")}</strong></div>
   <button disabled={busy||!p.configured} type="button" onClick={()=>probe(p)}>{t("Test Ping / Live Usage")}</button>
   <div>{t("Response latency (HTTPS verification)")}: {typeof usage?.latencyMs==="number"&&Number.isFinite(usage.latencyMs)?usage.latencyMs+" ms":t("Unknown")}</div>
   <div>{t("Endpoint origin")}: {origin?<a href={origin} target="_blank" rel="noopener noreferrer">{origin}</a>:t("Protected or not reported")}</div>
   <div>{t("Resolved server IP")}: {usage?.resolvedIp??t("Not measured")}</div>
   <div>{t("Usage / quota")}: {displayBytes(meter?.usedBytes??null)} / {displayBytes(meter?.limitBytes??null)}</div>
   {meter&&<div>{t("Quota source")}: {t(meter.source??"Verified quota feed")}</div>}
   {meter&&meter.eligible===false&&<div>{t("Not eligible for writes at the current quota.")}</div>}
   {usage&&<div>{t("Observation received")}: {new Date(usage.receivedAt).toLocaleString(language==="bn"?"bn-BD":"en-GB")}</div>}
  </article>;
 }
 function changeRule(family:string,patch:Partial<RouteRule>){
  setRules(x=>({...x,[family]:{...(x[family]??{family,providerIds:[],enabled:false,revision:null}),...patch}}));
 }
 function priority(ids:string[],index:number,to:number){
  const next=[...ids];[next[index],next[to]]=[next[to],next[index]];return next;
 }

 return <section aria-label={t("Dynamic storage routing")} data-section-key="storage-dynamic-provider-routing">
  <style>{railCss}</style>
  <div className="storage-workspace" data-menu-open={mobileMenuOpen?"true":"false"}>
   <aside className="storage-workspace-rail" style={group}>
    <button className="storage-workspace-toggle" type="button" aria-expanded={mobileMenuOpen} aria-controls="storage-workspace-nav" onClick={()=>setMobileMenuOpen(v=>!v)}>{t(sections.find(x=>x[0]===section)![1])} ▾</button>
    <nav id="storage-workspace-nav" className="storage-workspace-nav" aria-label={t("Storage Manager menu")}>
      {sections.map(([id,label])=><button key={id} type="button" aria-current={section===id?"page":undefined} onClick={()=>{setSection(id);setMobileMenuOpen(false);}}>{t(label)}</button>)}
    </nav>
   </aside>
   <div style={{display:"grid",gap:12,minWidth:0}}>
    <h2 style={{margin:0}}>{t(sections.find(x=>x[0]===section)![1])}</h2>
    {notice&&<p role={notice.error?"alert":"status"}>{notice.text}</p>}
    {section==="providers"&&<section style={group}>
    {!state.ready?<p role="status">{t("Dynamic storage setup is unavailable for this installation.")}</p>:<>
   <div style={row}><button type="button" disabled={busy} onClick={()=>edit()}>{t("Add storage provider")}</button></div>
   {toggle&&<form style={group} onSubmit={submitToggle}>
    <strong>{t(toggle.remove?"Remove unused provider profile":toggle.provider.enabled?"Disable provider":"Enable provider")}: {toggle.provider.label}</strong>
    {toggle.remove&&<p>{t("Only a disabled, unused and unreferenced profile may be removed. Existing archive data is never deleted.")}</p>}
    <label style={labelStyle}>{t("Current administrator password")}<input style={field} required type="password" autoComplete="current-password" value={toggle.password} onChange={e=>setToggle({...toggle,password:e.target.value})}/></label>
    <div style={row}><button disabled={busy}>{t("Confirm")}</button><button type="button" disabled={busy} onClick={()=>setToggle(null)}>{t("Cancel")}</button></div>
   </form>}
   {form&&<form style={group} onSubmit={submit} autoComplete="off">
    <h3 style={{margin:0}}>{t(form.id?"Edit storage provider":"Add storage provider")}</h3>
    <p style={{margin:0}}>{t(form.id?"Leave protected fields blank to keep saved values. Saved endpoints and secrets are never displayed. After saving, enable the provider again.":"Endpoints and credentials are encrypted. Use a free plan with verified limits; do not enter paid credentials. Enable the provider after saving.")}</p>
    <div style={grid}>
     <label style={labelStyle}>{t("Provider label")}<input style={field} required maxLength={80} value={form.label} onChange={e=>setForm({...form,label:e.target.value})}/></label>
     <label style={labelStyle}>{t("Provider type")}<select style={field} disabled={!!form.id} value={form.kind} onChange={e=>setForm({...form,kind:e.target.value,credentials:{}})}>{Object.entries(providerNames).map(([kind,name])=><option key={kind} value={kind}>{t(name)}</option>)}</select></label>
     <label style={labelStyle}>{t("Account / project reference")}<input style={field} type="password" autoComplete="new-password" maxLength={512} value={form.accountRef} onChange={e=>setForm({...form,accountRef:e.target.value})}/></label>
     <label style={labelStyle}>{t("Resource reference / storage endpoint")}<input style={field} type="password" autoComplete="new-password" maxLength={1024} value={form.resourceRef} onChange={e=>setForm({...form,resourceRef:e.target.value})}/></label>
     {(providerCredentials[form.kind]??[]).map(key=><label key={key} style={labelStyle}>{t(credentialNames[key]??key)}
      {key==="privateKey"?<textarea style={field} rows={3} autoComplete="off" spellCheck={false} maxLength={20000} required={!form.id} value={form.credentials[key]??""} onChange={e=>setForm({...form,credentials:{...form.credentials,[key]:e.target.value}})}/>:<input style={field} type="password" autoComplete="new-password" spellCheck={false} maxLength={8192} required={!form.id} value={form.credentials[key]??""} onChange={e=>setForm({...form,credentials:{...form.credentials,[key]:e.target.value}})}/>}</label>)}
     <label style={labelStyle}>{t("Quota endpoint (HTTPS)")}<input style={field} type="password" autoComplete="new-password" maxLength={1024} required={!form.id} value={form.usageEndpoint} onChange={e=>setForm({...form,usageEndpoint:e.target.value})}/></label>
     <label style={labelStyle}>{t("Current administrator password")}<input style={field} required type="password" autoComplete="current-password" value={form.password} onChange={e=>setForm({...form,password:e.target.value})}/></label>
     <label style={labelStyle}>{t("Quota endpoint token")}<input style={field} type="password" autoComplete="new-password" maxLength={8192} required={!form.id} value={form.usageToken} onChange={e=>setForm({...form,usageToken:e.target.value})}/></label>
    </div>
    <label><input type="checkbox" checked={form.free} required onChange={e=>setForm({...form,free:e.target.checked})}/> {t("I confirm this storage account is approved for free-tier use.")}</label>
    <div style={row}><button disabled={busy}>{t("Save provider")}</button><button type="button" disabled={busy} onClick={()=>setForm(null)}>{t("Cancel")}</button></div>
   </form>}
   <div style={{display:"grid",gap:8}}>
    {enabled.length?enabled.map(p=>providerCard(p)):<p>{t("No active storage providers.")}</p>}
    {disabled.length>0&&<details onToggle={e=>setManageDisabled(e.currentTarget.open)}><summary>{t("Manage disabled providers")}</summary>{manageDisabled&&<div style={{display:"grid",gap:8,marginTop:8}}>{disabled.map(p=>providerCard(p))}</div>}</details>}
   </div>
   </>}
   <h3 style={{margin:"8px 0 0"}}>{t("Provider presets")}</h3>
   <p style={{margin:0}}>{t("Presets are not configured accounts. No free quota is assumed; all active writes require a verified no-overage limit.")}</p>
   <div style={grid}>{presets.map(p=><article key={p.name} style={group}><strong>{p.name}</strong><span>{t(p.detail)}</span>{p.guide&&<a href={p.guide} target="_blank" rel="noopener noreferrer">{t("Official setup guide")}</a>}{p.kind&&state.ready?<button type="button" disabled={busy} onClick={()=>edit(undefined,p)}>{t("Configure provider")}</button>:<small>{t("Awaiting approved configuration or adapter")}</small>}</article>)}</div>
   </section>}
   {section==="routing"&&<>
   {state.ready?<section style={group}>
   <h3 style={{margin:0}}>{t("Routing priorities")}</h3>
   <p style={{margin:0}}>{t("Select eligible ON providers by purpose. Priority failover skips unavailable or full providers. Selective multi-save requires a qualified archive outbox; unknown quotas do not enable writes.")}</p>
   {Object.entries(routeNames).map(([family,name])=>{
    const rule=rules[family]??{family,providerIds:[],enabled:false,revision:null,mode:"failover" as const};
    const options=enabled.filter(p=>p.families.includes(family));
    const shown=rule.providerIds.filter(id=>options.some(p=>p.id===id));
    return <fieldset key={family} style={group}>
     <legend>{t(name)}</legend>
     <label><input type="checkbox" checked={rule.enabled} onChange={e=>changeRule(family,{enabled:e.target.checked})}/> {t("Enable this route")}</label>
     {(family==="backup"||family==="media")&&<label style={labelStyle}>{t("Delivery mode")}<select style={field} value={rule.mode??"failover"} onChange={e=>changeRule(family,{mode:e.target.value==="mirror"?"mirror":"failover"})}><option value="failover">{t("Priority Auto-Failover")}</option><option value="mirror">{t("Selective Multi-Save")}</option></select></label>}
     {family==="media"&&<small>{t("Original customer photos and NID remain in their existing private storage; do not assume identity documents are mirrored.")}</small>}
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
     <div><button type="button" disabled={busy||rule.enabled&&!shown.length} onClick={()=>void request({op:"save_rule",family,providerIds:shown,enabled:rule.enabled,revision:rule.revision,mode:rule.mode??"failover"},()=>setNotice({error:false,text:t("Routing priority saved.")}))}>{t("Save routing priority")}</button></div>
    </fieldset>;
   })}
   </section>:<p role="status">{t("Dynamic storage setup is unavailable for this installation.")}</p>}
   {routingPanel}
   </>}
   {section==="diagnostics"&&<>
   <section style={group}>
    <h3 style={{margin:0}}>{t("Active provider checks")}</h3>
    <p style={{margin:0}}>{t("Only ON providers are eligible for checks. Response latency is the measured HTTPS verification time, not ICMP ping. A failed check does not prove the storage server is offline.")}</p>
    <div style={row}><strong>{t("Active providers")}: {enabled.length}</strong><span>{t("Verified profile quota")}: {displayBytes(sum("usedBytes"))} / {displayBytes(sum("limitBytes"))}</span></div>
    <small>{t("Profile quotas may share an account. The sum is not a unique account capacity; missing or stale measurements remain unknown.")}</small>
    {enabled.length?enabled.map(diagnosticCard):<p>{t("No active storage providers.")}</p>}
   </section>
   {capacityPanel}
   </>}
   {section==="backups"&&backupPanel}
   {section==="alerts"&&<section style={group}>
    <h3 style={{margin:0}}>{t("Active verification warnings")}</h3>
    {activeFailures.map(p=><p key={p.id} role="alert">[STORAGE_ALERT] {p.label}: {t("Verification failed")}</p>)}
    {storedWarnings.map(a=><p key={a.id} role="alert">[STORAGE_ALERT] {a.label}: {t(a.status==="quota_blocked"?"Quota blocked":a.status==="write_review"?"Archive write needs review":"Last provider verification unavailable")} · {new Date(a.checkedAtMs).toLocaleString(language==="bn"?"bn-BD":"en-GB")}</p>)}
    {!activeFailures.length&&!storedWarnings.length&&<p role="status">{t("No current observed verification failures among ON providers.")}</p>}
    {state.alerts==null&&<p role="status">{t("Persistent storage health evidence unavailable.")}</p>}
    <small>{t("Only current ON profiles and matching configuration revisions are shown. Older recorded warnings are dated. Unknown or untested providers do not generate failure alerts.")}</small>
    <h3 style={{margin:0}}>{t("Archive queue history")}</h3>
    {state.queue?<p role="status">{t("Queued")} {state.queue.pending}, {t("In progress")} {state.queue.dispatching}, {t("Needs review")} {state.queue.review}, {t("Verified")} {state.queue.verified}.</p>:<p>{t("Archive queue data is unavailable.")}</p>}
    <small>{t("Historical archive states are not active provider alarms.")}</small>
   </section>}
   </div>
  </div>
 </section>;
}
