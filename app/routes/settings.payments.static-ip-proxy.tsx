import {paymentProxyProvisioned} from "../lib/payment-proxy.server";
import {useEffect, useRef, useState} from "react";
import {Link, useLoaderData, type LoaderFunctionArgs} from "react-router";
import {confirmCollectorAction} from "../components/CollectorHosts";
import {getStaffSession, type AuthEnv} from "../lib/auth.server";
import {settingsTabAccess} from "../lib/payment-settings-access.server";
import {useUiLanguage} from "../lib/use-ui-language";
import "../styles/payment-static-ip-proxy.css";

const endpoint = "/api/payment-proxy/settings";
const backupDefaultPort = "8080";
const testFreshMs = 15 * 60 * 1000;
const maxTimeoutMs = 12000;
const safeErrors = new Set([
 "Save an approved HTTPS proxy endpoint first.", "Wait 15 seconds between tests.",
 "Save and disable this proxy before rotating its token.", "Settings changed; refresh and try again.",
 "The HTTPS endpoint is not on the installation’s approved proxy list.", "Collector is not enrolled for this tenant.",
 "Save disabled, install if needed, then test the endpoint before enabling.", "Run a successful connection test before enabling.",
]);
type Slot = "primary" | "backup";
type Health = {state:"online" | "offline"; outboundIp:string | null; latencyMs:number; checkedAt:number};
type Setting = {label:string; endpoint:string; port:number | null; enabled:boolean; collectorId:string | null; hasSecret:boolean; health:Health | null};
type Collector = {id:string; label:string; paymentProxyDeploy?:boolean};
type Snapshot = {success:true; timeoutMs:number; slots:Record<Slot,Setting | null>; collectors:Collector[]; deploymentAvailable:boolean};
type Draft = {label:string; endpoint:string; port:string; enabled:boolean; collectorId:string};
type Mutation =
 | {intent:"save"; slot:Slot; label:string; endpoint:string; port:number | null; enabled:boolean; collectorId:string | null; timeoutMs:number}
 | {intent:"rotate" | "test"; slot:Slot};
const slots = ["primary","backup"] as const;
const defaults = (slot:Slot, data:Setting | null):Draft => ({
 label:data?.label??"", endpoint:data?.endpoint??"", port:String(data?.port??(slot==="backup"?backupDefaultPort:"")),
 enabled:data?.enabled??false, collectorId:data?.collectorId??""
});
const slotTitle = {primary:"Primary proxy",backup:"Backup proxy"} as const;

export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 const staff=await getStaffSession(env,request);
 if(!staff)throw new Response("Staff login required",{status:401});
 if(!(await settingsTabAccess(env,staff)).mfs)throw new Response("Settings unavailable",{status:403});
 const vaultReady=paymentProxyProvisioned(env as AuthEnv & {PAYMENT_PROXY_VAULT_KEY?:string});
 const schemaReady=vaultReady&&await env.DB.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name IN ('payment_proxy_configs','payment_proxy_preferences','payment_proxy_events')")
  .first<{count:number}>().then(value=>value?.count===3).catch(()=>false);
 const provisioned=vaultReady&&schemaReady;
 return Response.json({provisioned},{headers:{"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"}});
}

async function readSnapshot(signal?:AbortSignal):Promise<Snapshot>{
 const response=await fetch(endpoint,{credentials:"same-origin",cache:"no-store",signal});
 const value=await response.json() as Snapshot;
 if(!response.ok||value?.success!==true||!value.slots||!Array.isArray(value.collectors)||!Number.isSafeInteger(value.timeoutMs)){
  throw Error("Settings unavailable");
 }
 return value;
}

export default function PaymentStaticIpProxy(){
 const {t}=useUiLanguage();
 const {provisioned}=useLoaderData<typeof loader>();
 const [snapshot,setSnapshot]=useState<Snapshot | null>(null);
 const [drafts,setDrafts]=useState<Record<Slot,Draft>>({primary:defaults("primary",null),backup:defaults("backup",null)});
 const [timeoutMs,setTimeoutMs]=useState("4000");
 const [busy,setBusy]=useState(false);
 const [notice,setNotice]=useState("");
 const [error,setError]=useState("");
 const [oneTime,setOneTime]=useState<{slot:Slot; secret:string} | null>(null);
 const [rotate,setRotate]=useState<Slot | null>(null);
 const [queued,setQueued]=useState<string | null>(null);
 const [loadGeneration,reload]=useState(0);
 const live=useRef(false),pending=useRef(false);
 useEffect(()=>{
  if(!provisioned)return;
  live.current=true;
  const controller=new AbortController();
  void readSnapshot(controller.signal).then(value=>{
   if(controller.signal.aborted)return;
   setSnapshot(value); setDrafts({primary:defaults("primary",value.slots.primary),backup:defaults("backup",value.slots.backup)});
   setTimeoutMs(String(value.timeoutMs));
  }).catch(()=>{if(!controller.signal.aborted)setError("Proxy settings unavailable.");});
  return ()=>{live.current=false;controller.abort();};
 },[loadGeneration,provisioned]);
 const edit=<K extends keyof Draft>(slot:Slot,key:K,value:Draft[K])=>
  setDrafts(prev=>({...prev,[slot]:{...prev[slot],[key]:value}}));
 const mutate=async(body:Mutation)=>{
  if(pending.current)return;
  pending.current=true;setBusy(true);setError("");setNotice("");setRotate(null);
  if(body.intent!=="test")setOneTime(null);
  try{
   const response=await fetch(endpoint,{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
   const value=await response.json() as {success?:boolean;secret?:string;error?:string};
   if(!response.ok||value.success!==true){
    if(!live.current)return;
    setError(typeof value.error==="string"&&safeErrors.has(value.error)?value.error:"Proxy request not confirmed. Refresh before retrying.");
    return;
   }
   if(!live.current)return;
   if(typeof value.secret==="string"&&/^[a-f\d]{64}$/i.test(value.secret)&&body.intent!=="test")setOneTime({slot:body.slot,secret:value.secret});
   setNotice(body.intent==="test"?"Connection test finished.":body.intent==="rotate"?"Proxy token rotated.":"Proxy settings saved.");
   try{
    const latest=await readSnapshot();
    if(!live.current)return;
    setSnapshot(latest);
    if(body.intent==="save"){
     setDrafts(previous=>({...previous,[body.slot]:defaults(body.slot,latest.slots[body.slot])}));
     setTimeoutMs(String(latest.timeoutMs));
    }
   }catch{
    if(live.current)setError("The request succeeded, but the updated settings could not be read. Refresh before making another change.");
   }
  }catch{
   if(live.current)setError("Proxy request not confirmed. Refresh before retrying.");
  }finally{
   pending.current=false;
   if(live.current)setBusy(false);
  }
 };
 const deploy=async(nodeId:string)=>{
  if(pending.current)return;
  pending.current=true;setBusy(true);setError("");setNotice("");setQueued(null);
  try{
   const result=await confirmCollectorAction({op:"payment-proxy-install",node:nodeId,target:"payment-proxy",pop:0});
   if(live.current)setQueued(result.id);
  }catch{
   if(live.current)setError("Proxy installation was not confirmed. Check the collector job history before retrying.");
  }finally{
   pending.current=false;
   if(live.current)setBusy(false);
  }
 };
 const copy=async(value:string)=>{
  try{await navigator.clipboard.writeText(value);if(live.current)setNotice("Copied.");}
  catch{if(live.current)setNotice("Clipboard unavailable. Select and copy the displayed text.");}
 };
 const save=(slot:Slot)=>{
  const chosen=drafts[slot];
  const port=chosen.port===""?null:Number(chosen.port), timeout=Number(timeoutMs);
  if((port!==null&&(!Number.isInteger(port)||port<1||port>65535))||!Number.isInteger(timeout)||timeout<500||timeout>maxTimeoutMs){
   setError("Enter a valid port and timeout.");return;
  }
  void mutate({intent:"save",slot,label:chosen.label.trim(),endpoint:chosen.endpoint.trim(),port,
   enabled:chosen.enabled,collectorId:slot==="backup"?chosen.collectorId||null:null,timeoutMs:timeout});
 };
 const ipRows=slots.map(slot=>{
  const health=snapshot?.slots[slot]?.health;
  return [slotTitle[slot],health?.state==="online"?health.outboundIp:null] as const;
 });
 const copyableIps=Array.from(new Set(ipRows.flatMap(([,ip])=>ip?[ip]:[])));
 return <main className="payment-proxy-page">
  <nav aria-label={t("Breadcrumb")}><Link to="/settings/payments">{t("Payment Gateways")}</Link><span aria-hidden="true"> / </span>{t("Static IP Proxy & Failover")}</nav>
  <header className="ppx-card">
   <h1>{t("Static IP Proxy & Failover")}</h1>
   <p>{t("Manage outbound routing for bKash and Nagad without changing merchant accounts or payment verification.")}</p>
  </header>
  {error&&<p role="alert" className="ppx-error">{t(error)}</p>}
  {notice&&<p role="status">{t(notice)}</p>}
  {!provisioned?<section className="ppx-card" aria-label={t("Proxy setup")}>
   <p role="status">{t("Proxy routing is OFF. Existing payments are unchanged.")}</p>
   <p>{t("Once the installation’s proxy vault and database setup are ready, add and test your Primary and Backup proxies here.")}</p>
  </section>:!snapshot?(error?<button type="button" onClick={()=>{setError("");reload(n=>n+1);}}>{t("Reload settings")}</button>:<p role="status">{t("Loading proxy settings…")}</p>):<>
   <section className="ppx-card" aria-labelledby="ppx-failover">
    <h2 id="ppx-failover">{t("Failover settings")}</h2>
    <label htmlFor="ppx-timeout">{t("Timeout threshold (ms)")}</label>
    <input id="ppx-timeout" value={timeoutMs} type="number" min="500" max={maxTimeoutMs} step="1" required onChange={e=>setTimeoutMs(e.target.value)} />
    <p>{t("The timeout is saved when you save either proxy. Payment requests are not automatically repeated when receipt is uncertain.")}</p>
   </section>
   <div className="ppx-grid">
    {slots.map(slot=>{
     const saved=snapshot.slots[slot],draft=drafts[slot],health=saved?.health;
     const testedOnline=health?.state==="online"&&health.checkedAt>=Date.now()-testFreshMs;
     const sameEndpoint=!!saved?.endpoint&&saved.endpoint===draft.endpoint.trim()&&String(saved.port??"")===draft.port&&(saved.collectorId??"")===draft.collectorId;
     const canEnable=Boolean(saved?.enabled||(testedOnline&&sameEndpoint&&(slot==="primary"||draft.collectorId)));
     const matchingCollector=snapshot.collectors.find(node=>node.id===saved?.collectorId);
     const canDeploy=slot==="backup"&&snapshot.deploymentAvailable&&matchingCollector?.paymentProxyDeploy===true&&draft.collectorId===saved?.collectorId&&!!saved?.hasSecret;
     return <section key={slot} className="ppx-card" aria-labelledby={"ppx-"+slot}>
      <header className="ppx-inline"><h2 id={"ppx-"+slot}>{t(slotTitle[slot])}</h2>
       <span className="ppx-badge">{t(saved?.enabled?"ON":"OFF")}</span>
       <span className="ppx-badge" data-health={health?.state}>{t(health?(health.state==="online"?"Online":"Offline"):"Not tested")}</span>
      </header>
      <p>{t(slot==="primary"?"Bangladeshi ISP / MikroTik":"Oracle Ubuntu Collector")}</p>
      <form className="ppx-fields" onSubmit={e=>{e.preventDefault();save(slot);}}>
       {canEnable?<label className="ppx-switch"><input type="checkbox" checked={draft.enabled} onChange={e=>edit(slot,"enabled",e.target.checked)} />{t("Enable proxy routing")}</label>:<p>{t("Save while off, then run a successful connection test before enabling.")}</p>}
       <label>{t("Proxy label")}<input value={draft.label} onChange={e=>edit(slot,"label",e.target.value)} required maxLength={80} /></label>
       {slot==="backup"&&<label>{t("Connected Ubuntu collector")}<select value={draft.collectorId} required={draft.enabled} onChange={e=>edit(slot,"collectorId",e.target.value)}>
        <option value="">{t("Select a collector")}</option>
        {draft.collectorId&&!snapshot.collectors.some(node=>node.id===draft.collectorId)&&<option value={draft.collectorId}>{t("Saved collector unavailable")}</option>}
        {snapshot.collectors.map(node=><option key={node.id} value={node.id}>{node.label}</option>)}
       </select></label>}
       <label>{t("HTTPS endpoint or static IP URL")}<input value={draft.endpoint} onChange={e=>edit(slot,"endpoint",e.target.value)} required={draft.enabled} type="url" spellCheck={false} autoComplete="off" maxLength={256} /></label>
       <label>{t("Port")}<input value={draft.port} onChange={e=>edit(slot,"port",e.target.value)} type="number" min="1" max="65535" step="1" inputMode="numeric" /></label>
       <div className="ppx-inline"><button className="ppx-primary" type="submit" disabled={busy}>{t("Save proxy")}</button>
        {saved?.endpoint&&saved.hasSecret&&<button type="button" disabled={busy} onClick={()=>void mutate({intent:"test",slot})}>{t("Test connection & check outbound IP")}</button>}
       </div>
      </form>
      {health&&<p>{t("Last connection test")}: {health.latencyMs} ms · <time dateTime={new Date(health.checkedAt).toISOString()}>{new Date(health.checkedAt).toLocaleString()}</time></p>}
      {saved?.hasSecret&&<section className="ppx-token">
       <p>{t("Secret token configured. It is not retrievable after this screen is closed.")}</p>
       {!saved.enabled&&(rotate===slot?<div className="ppx-inline"><span>{t("The current proxy token will stop working.")}</span><button type="button" disabled={busy} onClick={()=>void mutate({intent:"rotate",slot})}>{t("Confirm token rotation")}</button><button type="button" onClick={()=>setRotate(null)}>{t("Cancel")}</button></div>
       :<button type="button" disabled={busy} onClick={()=>setRotate(slot)}>{t("Rotate secret token")}</button>)}
      </section>}
      {oneTime?.slot===slot&&<section className="ppx-token" aria-label={t("One-time proxy token")}>
       <p>{t("Copy this token now. It will not be shown again.")}</p>
       <input readOnly aria-label={t("One-time proxy token")} value={oneTime.secret} spellCheck={false} autoComplete="off" onFocus={e=>e.target.select()} />
       <div className="ppx-inline"><button type="button" onClick={()=>void copy(oneTime.secret)}>{t("Copy token")}</button><button type="button" onClick={()=>setOneTime(null)}>{t("Hide token")}</button></div>
      </section>}
      {canDeploy&&matchingCollector&&<button type="button" disabled={busy} onClick={()=>void deploy(matchingCollector.id)}>{t("Deploy proxy on Ubuntu")}</button>}
      {slot==="backup"&&queued&&<p role="status">{t("Installation queued; wait for the collector to confirm it.")} <Link to="/network/collector/ubuntu">{t("View collector jobs")}</Link></p>}
     </section>;
    })}
   </div>
   <section className="ppx-card" aria-labelledby="ppx-egress">
    <header className="ppx-inline"><h2 id="ppx-egress">{t("Outbound IPs for whitelisting")}</h2>
    {copyableIps.length>0&&<button type="button" onClick={()=>void copy(copyableIps.join("\n"))}>{t("Copy IPs for whitelisting")}</button>}</header>
    <dl>{ipRows.map(([label,ip])=><div key={label}><dt>{t(label)}</dt><dd>{ip?<code>{ip}</code>:t("Not verified")}</dd></div>)}</dl>
   </section>
  </>}
 </main>;
}
