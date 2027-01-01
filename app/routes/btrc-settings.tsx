import { useEffect, useState } from "react";
import { Form, Link, useActionData } from "react-router";
import { useLoaderData } from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

import {readUpstreamDefaults,saveUpstreamDefaults,readConfirmedSynthetic,saveConfirmedSynthetic,readVerifiedNetTariff,saveVerifiedNetTariff,requireTenantReportAccess,reportHeaders} from "../lib/btrc-reporting.server";

export async function action({context,request}:ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,session=await getStaffSession(env,request,false,{throwOnError:true});
 if(!session||!hasPermission(session,"btrc.upstream.manage")||!hasPermission(session,"btrc.accounting.manage")||!isSameOrigin(request))throw new Response("Forbidden",{status:403,headers:reportHeaders});
 const tenant=await requireTenantReportAccess(env,session),form=await request.formData();
 if(form.get("intent")==="synthetic_exclusions"){
  if(form.get("verified")!=="yes")throw new Response("Confirm every listed customer is synthetic",{status:400,headers:reportHeaders});
  await saveConfirmedSynthetic(env,tenant,session.staffId,String(form.get("customer_ids")||""));
  return {saved:true};
 }
 if(form.get("intent")==="net_tariff"){await saveVerifiedNetTariff(env,tenant,session.staffId,form.get("verified_net_tariff")==="yes");return {saved:true};}
 if(form.get("intent")!=="upstream_defaults")throw new Response("Invalid operation",{status:400,headers:reportHeaders});
 await saveUpstreamDefaults(env,tenant,{operator_type:String(form.get("operator_type")||"").trim(),operator_name:String(form.get("operator_name")||"").trim(),bw_distribution_point:String(form.get("bw_distribution_point")||"").trim()});
 return {saved:true};
}
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session)throw new Response("Unauthorized",{status:401});
 if(!(session.role==="admin"||session.role==="super_admin"||hasPermission(session,"btrc.accounting.manage")))throw new Response("Forbidden",{status:403});
 let defaults:null|Awaited<ReturnType<typeof readUpstreamDefaults>>=null,synthetic:null|Awaited<ReturnType<typeof readConfirmedSynthetic>>=null,netTariff:boolean|null=null;
 if(hasPermission(session,"btrc.upstream.manage")&&hasPermission(session,"btrc.accounting.manage")){try{const tenant=await requireTenantReportAccess(env,session);[defaults,synthetic,netTariff]=await Promise.all([readUpstreamDefaults(env,tenant),readConfirmedSynthetic(env,tenant),readVerifiedNetTariff(env,tenant)]);}catch(e){if(!(e instanceof Response)||e.status!==403)throw e;}}
 return {haAdmin:session.role==="admin"||session.role==="super_admin",defaults,synthetic,netTariff};
}
type Setting={router_id:number;router_name:string;accounting_enabled:number;session_enabled:number;usage_enabled:number;flow_enabled:number;nat_enabled:number;dns_enabled:number;sampling_interval_seconds:number;retention_days:number};
const card:React.CSSProperties={background:"var(--bg-surface,var(--jos-paper))",border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:12,padding:15};
const label:React.CSSProperties={fontSize:12,color:"var(--color-text-main,var(--jos-ink))",fontWeight:650,display:"block",marginBottom:6};
const input:React.CSSProperties={padding:9,border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:7,width:"100%",background:"var(--bg-surface,var(--jos-paper))"};
export default function BtrcSettings(){
 const {t}=useUiLanguage();
 const {haAdmin,defaults,synthetic,netTariff}=useLoaderData<typeof loader>(),savedDefaults=useActionData<typeof action>();
 const [rows,setRows]=useState<Setting[]>([]),[loading,setLoading]=useState(true),[saving,setSaving]=useState<number|null>(null),[error,setError]=useState(""),[message,setMessage]=useState("");
 const load=()=>{setLoading(true);fetch("/api/btrc-accounting-settings",{cache:"no-store"}).then(async r=>{const j=await r.json() as any;if(!r.ok||!j.success)throw new Error(j.error||"Settings load failed");setRows(j.routers||[])}).catch(e=>setError(e.message)).finally(()=>setLoading(false))};
 useEffect(()=>{load()},[]);
 const change=(id:number,key:keyof Setting,value:number)=>setRows(old=>old.map(x=>{if(x.router_id!==id)return x;if(key==="accounting_enabled"&&value===0)return {...x,accounting_enabled:0,session_enabled:0,usage_enabled:0,flow_enabled:0,nat_enabled:0,dns_enabled:0};return {...x,[key]:value}}));
 const save=async(row:Setting)=>{setSaving(row.router_id);setError("");setMessage("");try{const r=await fetch("/api/btrc-accounting-settings",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(row)});const j=await r.json() as any;if(!r.ok||!j.success)throw new Error(j.error||"Save failed");setMessage("Saved settings for "+row.router_name)}catch(e){setError(e instanceof Error?e.message:"Save failed")}finally{setSaving(null)}};
 const toggle=(row:Setting,key:"accounting_enabled"|"session_enabled"|"usage_enabled"|"flow_enabled"|"nat_enabled"|"dns_enabled",title:string)=><label style={{display:"flex",gap:8,alignItems:"center",fontSize:12,color:"var(--color-text-main,var(--jos-ink))"}}><input type="checkbox" checked={!!row[key]} disabled={key!=="accounting_enabled"&&!row.accounting_enabled} onChange={e=>change(row.router_id,key,e.target.checked?1:0)}/>{t(title)}</label>;
 return <main className="erp-fluid-workspace" style={{color:"var(--color-text-main,var(--jos-ink))"}}>
 <header style={{marginBottom:16}}><h1 style={{fontSize:24,margin:"0 0 5px"}}>{t("BTRC Accounting Settings")}</h1><Link to="/btrc/log-control" style={{display:"inline-block",marginTop:8,padding:"8px 12px",borderRadius:8,background:"#174ea6",color:"#fff",textDecoration:"none",fontWeight:700}}>{t("Open Log & BTRC Control")}</Link><p style={{fontSize:12,color:"var(--jos-muted)",margin:0}}>{t("Router-wise collection controls. New routers remain disabled until an authorized user enables collection.")}</p></header>
 {defaults&&<section style={{border:"1px solid var(--surface-border)",background:"var(--bg-surface)",color:"var(--color-text-main)",padding:15,borderRadius:12,marginBottom:14}}>
 <h2>{t("Upstream report defaults")}</h2>{savedDefaults?.saved&&<p role="status">{t("Settings saved")}</p>}
 <Form method="post" style={{display:"grid",gap:10}}><input type="hidden" name="intent" value="upstream_defaults"/>
 {(["operator_type","operator_name","bw_distribution_point"] as const).map(key=><label key={key}>{t(({operator_type:"Operator Type",operator_name:"Operator Name",bw_distribution_point:"Bandwidth Distribution Point"})[key])}<input style={{...input,background:"var(--bg-surface)",color:"var(--color-text-main)",borderColor:"var(--surface-border)"}} name={key} defaultValue={defaults[key]} maxLength={200}/></label>)}
 <button type="submit">{t("Save settings")}</button></Form></section>}
 {synthetic&&<section style={{border:"1px solid var(--surface-border)",background:"var(--bg-surface)",color:"var(--color-text-main)",padding:15,borderRadius:12,marginBottom:14}}>
 <h2>{t("Confirmed test customer exclusions")}</h2><p>{t("Enter only confirmed synthetic customer IDs (comma or space separated). Payment sandbox eligibility alone is not a test-customer designation. No accounts or historical snapshots are deleted.")}</p>
 <Form method="post" style={{display:"grid",gap:10}}><input type="hidden" name="intent" value="synthetic_exclusions"/><label>{t("Customer IDs")}<textarea name="customer_ids" rows={3} maxLength={10000} defaultValue={synthetic.map(r=>r.customer_id).join(", ")} style={{...input,background:"var(--bg-surface)",color:"var(--color-text-main)",borderColor:"var(--surface-border)"}}/></label><label><input type="checkbox" name="verified" value="yes" required/> {t("I confirm the listed accounts are synthetic test customers")}</label><button type="submit">{t("Save settings")}</button></Form></section>}
 {netTariff!==null&&<section style={{border:"1px solid var(--surface-border)",background:"var(--bg-surface)",color:"var(--color-text-main)",padding:15,borderRadius:12,marginBottom:14}}>
 <h2>{t("BTRC VAT-exclusive tariff verification")}</h2><p>{t("The legacy monthly bill has no stored VAT breakdown. Confirm only if all stored monthly tariffs exclude VAT; otherwise net prices remain blank in new reports. Existing snapshots are unchanged.")}</p><Form method="post"><input type="hidden" name="intent" value="net_tariff"/><label><input type="checkbox" name="verified_net_tariff" value="yes" defaultChecked={netTariff}/> {t("I confirm stored monthly tariffs are VAT-exclusive")}</label><button type="submit">{t("Save settings")}</button></Form></section>}
 <div style={{...card,background:"#fffbeb",borderColor:"#fde68a",fontSize:12,color:"#92400e",marginBottom:14}}>{t("Safety: Flow, NAT and DNS domain metadata can generate high-volume or sensitive records. Keep them OFF unless separately approved and tested. Retention is enforced automatically: operational, network and audit logs plus Monthly BTRC DIS snapshots are retained for 1825 days (5 years). Financial accounting records (invoices, payments and ledger) are retained for the lifetime of the ERP.")}</div>
 {error?<p style={{color:"#b91c1c",fontSize:13}}>{t(error)}</p>:null}{message?<p style={{color:"#166534",fontSize:13}}>{message.startsWith("Saved settings for ")?`${t("Saved settings for")} ${message.slice("Saved settings for ".length)}`:t(message)}</p>:null}
 {loading?<p>{t("Loading routers…")}</p>:rows.length===0?<div style={card}>{t("No registered network-ingest routers found. Register routers first; settings will appear here.")}</div>:<div style={{display:"grid",gap:12}}>{rows.map(row=><section key={row.router_id} style={card}>
 <div style={{display:"flex",justifyContent:"space-between",gap:12,alignItems:"center",flexWrap:"wrap"}}><div><h2 style={{fontSize:16,margin:"0 0 4px"}}>{row.router_name}</h2><span style={{fontSize:11,color:"var(--jos-muted)"}}>{t("Router ID")}: {row.router_id}</span></div>{toggle(row,"accounting_enabled","Enable BTRC accounting for this router")}</div>
 <div style={{display:"flex",gap:18,flexWrap:"wrap",marginTop:14,padding:"12px 0",borderTop:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderBottom:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))"}}>
 {toggle(row,"session_enabled","PPPoE Sessions")}{toggle(row,"usage_enabled","Usage Samples")}{toggle(row,"flow_enabled","Flow Logs")}{toggle(row,"nat_enabled","NAT Mapping")}{toggle(row,"dns_enabled","DNS Domain Metadata")}
 </div>
 <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:12,marginTop:13}}>
 <label><span style={label}>{t("Sampling interval (seconds)")}</span><input style={input} type="number" min={30} max={3600} step={30} value={row.sampling_interval_seconds} onChange={e=>change(row.router_id,"sampling_interval_seconds",Number(e.target.value))}/></label>
 <label><span style={label}>{t("Retention policy (days)")}</span><input style={input} type="number" min={1825} max={1825} step={1} value={1825} readOnly/></label>
 </div>
 <div style={{display:"flex",justifyContent:"flex-end",marginTop:12}}><button disabled={saving===row.router_id} onClick={()=>save(row)} style={{padding:"9px 16px",border:0,borderRadius:8,background:"#1d4ed8",color:"#fff",fontWeight:700}}>{saving===row.router_id?t("Saving…"):t("Save Router Settings")}</button></div>
 </section>)}</div>}
 {haAdmin&&<><DNSBCollectorDraft/><HaBackupConfiguration/></>}
 </main>;
}

type HaDraft={
 local_wireguard_ip:string;oracle_wireguard_ip:string;oracle_region:string;
 receiver_port:number;r2_bucket:string;r2_endpoint:string;alert_email:string
};
const emptyHaDraft:HaDraft={
 local_wireguard_ip:"",oracle_wireguard_ip:"",oracle_region:"",
 receiver_port:6514,r2_bucket:"",r2_endpoint:"",alert_email:""
};
function HaBackupConfiguration(){
 const {t}=useUiLanguage();
 const [form,setForm]=useState<HaDraft>(emptyHaDraft);
 const [loading,setLoading]=useState(true),[saving,setSaving]=useState(false);
 const [error,setError]=useState(""),[message,setMessage]=useState("");
 const [lastSaved,setLastSaved]=useState<string|null>(null);
 useEffect(()=>{
   let mounted=true;
   fetch("/api/btrc-ha-config",{credentials:"same-origin",cache:"no-store"})
     .then(async r=>{
       const j=await r.json() as any;
       if(!r.ok||!j.success)throw new Error(j.error||"BTRC HA settings are unavailable");
       if(mounted){setForm({...emptyHaDraft,...j.config});setLastSaved(j.updated_at||null)}
     })
     .catch(e=>{if(mounted)setError(e instanceof Error?e.message:"Unable to load configuration")})
     .finally(()=>{if(mounted)setLoading(false)});
   return()=>{mounted=false};
 },[]);
 const update=(key:keyof HaDraft,value:string|number)=>setForm(old=>({...old,[key]:value}));
 const save=async()=>{
   setError("");setMessage("");setSaving(true);
   try{
     const r=await fetch("/api/btrc-ha-config",{
       method:"POST",credentials:"same-origin",cache:"no-store",
       headers:{"Content-Type":"application/json"},body:JSON.stringify(form)
     });
     const j=await r.json() as any;
     if(!r.ok||!j.success)throw new Error(j.error||"Unable to save draft");
     setMessage(j.message||"Configuration draft saved.");
     setLastSaved(new Date().toISOString());
   }catch(e){setError(e instanceof Error?e.message:"Unable to save configuration")}
   finally{setSaving(false)}
 };
 const field=(title:string,key:keyof HaDraft,placeholder:string,type="text")=>
   <label style={{display:"grid",gap:6,fontSize:12,fontWeight:650,color:"var(--color-text-main,var(--jos-ink))"}}>
    {title}
    <input type={type} autoComplete="off" value={form[key]} placeholder={placeholder}
      min={key==="receiver_port"?1025:undefined} max={key==="receiver_port"?65535:undefined}
      onChange={e=>update(key,key==="receiver_port"?Number(e.currentTarget.value):e.currentTarget.value)}
      style={{padding:10,border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:8,width:"100%",boxSizing:"border-box"}}/>
   </label>;
 return <section aria-label={t("BTRC high-availability backup configuration")} style={{...card,marginTop:18,background:"var(--workspace-soft-surface,color-mix(in srgb,var(--bg-surface,var(--jos-paper)) 94%,var(--color-text-main,var(--jos-ink))))"}}>
   <h2 style={{fontSize:20,margin:"0 0 4px"}}>{t("BTRC High Availability · Local / Oracle / Cloudflare")}</h2>
   <p style={{fontSize:13,color:"var(--color-text-main,var(--jos-ink))",margin:"0 0 12px"}}>
     {t("Add or edit receiver and backup destination metadata below. This is an admin-only configuration draft, not an active connection. Saving cannot enable RouterOS logging, create Oracle servers, or upload customer data.")}
   </p>
   <div style={{padding:"10px 12px",borderRadius:8,background:"#fff7ed",border:"1px solid #fed7aa",color:"#9a3412",fontSize:12,marginBottom:12}}>
     {t("Do not paste passwords, WireGuard private keys, R2 access keys or customer logs here. Set secrets directly on each authorized Ubuntu receiver. Live health and backup status remain unverified until independent hosts pass testing.")}
   </div>
   {error&&<p role="alert" style={{color:"#b91c1c",fontSize:13}}>{t(error)}</p>}
   {message&&<p role="status" style={{color:"#166534",fontSize:13}}>{t(message)}</p>}
   {loading?<p>{t("Loading draft…")}</p>:<div style={{display:"grid",gap:13}}>
     <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:12}}>
       {field(t("Local receiver · WireGuard IPv4"),"local_wireguard_ip","10.99.99.1")}
       {field(t("Oracle receiver · WireGuard IPv4"),"oracle_wireguard_ip","10.99.99.3")}
       {field(t("Receiver TCP port"),"receiver_port","6514","number")}
       {field(t("Oracle region (label)"),"oracle_region","ap-mumbai-1")}
       {field(t("Private R2 BTRC bucket name"),"r2_bucket","jupiterbd-btrc-log-backups")}
       {field(t("R2 S3 HTTPS endpoint"),"r2_endpoint","https://ACCOUNT_ID.r2.cloudflarestorage.com")}
       {field(t("Failure alert email"),"alert_email","noc@example.com","email")}
     </div>
     <p style={{fontSize:12,color:"var(--color-text-main,var(--jos-ink))",margin:0}}>
       Backup plan: completed Dhaka-day archives, encrypted with an offline-held age key,
       00:30 daily plus hourly retry, separate prefixes for Local/Oracle, no automatic deletion.
       These settings describe your intended setup; they do not change host configuration automatically.
     </p>
     <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap"}}>
       <span style={{fontSize:11,color:"var(--jos-muted)"}}>
         {t("Status: Draft only · Local / Oracle / R2 not verified")}
         {lastSaved?" · "+t("Last saved")+" "+lastSaved:""}
       </span>
       <button type="button" onClick={save} disabled={saving} style={{padding:"10px 16px",color:"#fff",fontWeight:700,background:"#164e91",border:0,borderRadius:8,cursor:"pointer"}}>
         {saving?t("Saving…"):t("Save BTRC HA Draft")}
       </button>
     </div>
     {lastSaved&&<p><a href="/api/btrc-ha-config?download=routeros" download>{t("Download MikroTik dual-receiver script")}</a>{" "}{t("Uses the saved WireGuard addresses and sends account logs to both receivers. Verify both listeners before importing.")}</p>}
     <a href="https://github.com/jupiteronlinebd-oss/isp-erp/blob/main/docs/BTRC_HA_LOG_CAPTURE.md"
       target="_blank" rel="noopener noreferrer" style={{fontSize:12,color:"#1167a0"}}>
       {t("Receiver installation, secure key setup and disaster-recovery checklist")}
     </a>
   </div>}
 </section>;
}


type CollectorDraft={name:string;host:string;port:number;auth_type:"password"|"token";username:string;tls:true;primary_requested:boolean};
const defaultCollector:CollectorDraft={name:"Local DNSB-LOG",host:"",port:443,auth_type:"password",username:"",tls:true,primary_requested:true};
function DNSBCollectorDraft(){
 const [form,setForm]=useState<CollectorDraft>(defaultCollector);
 const [busy,setBusy]=useState(false),[error,setError]=useState(""),[message,setMessage]=useState("");
 useEffect(()=>{let live=true;fetch("/api/dnsb-collectors",{cache:"no-store"}).then(async r=>{const j=await r.json() as any;if(!r.ok||!j.success)throw Error(j.error||"Unable to load");if(live)setForm(j.config||defaultCollector)}).catch(e=>{if(live)setError(String(e.message||e))});return()=>{live=false}},[]);
 const change=<K extends keyof CollectorDraft>(key:K,value:CollectorDraft[K])=>setForm(old=>({...old,[key]:value}));
 const save=async()=>{setBusy(true);setError("");setMessage("");try{const r=await fetch("/api/dnsb-collectors",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(form)});const j=await r.json() as any;if(!r.ok||!j.success)throw Error(j.error||"Save failed");setMessage("Draft saved. Local collector is NOT connected and Primary has NOT been activated.")}catch(e){setError(e instanceof Error?e.message:"Save failed")}finally{setBusy(false)}};
 return <section style={{...card,marginTop:18}} aria-label="DNSB-LOG Collector Management">
  <h2 style={{fontSize:20,margin:"0 0 5px"}}>DNSB-LOG · Collector Management</h2>
  <p style={{fontSize:12,color:"#92400e"}}>Registration draft only · Status: Not configured / Not verified. No password or API token is accepted here. Existing Oracle receiver and backup remain unchanged.</p>
  <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(210px,1fr))",gap:12}}>
   <label style={label}>Collector Name<input style={input} value={form.name} maxLength={80} onChange={e=>change("name",e.target.value)}/></label>
   <label style={label}>Server IP / Domain<input style={input} placeholder="collector.example.com" value={form.host} maxLength={253} onChange={e=>change("host",e.target.value)}/></label>
   <label style={label}>HTTPS Port<input style={input} type="number" min={1} max={65535} value={form.port} onChange={e=>change("port",Number(e.target.value))}/></label>
   <label style={label}>Authentication Type<select style={input} value={form.auth_type} onChange={e=>change("auth_type",e.target.value as CollectorDraft["auth_type"])}><option value="password">Username / Password (pending secure setup)</option><option value="token">API Token (pending secure setup)</option></select></label>
   <label style={label}>Username<input style={input} autoComplete="off" value={form.username} maxLength={100} onChange={e=>change("username",e.target.value)}/></label>
  </div>
  <div style={{display:"flex",gap:18,flexWrap:"wrap",marginTop:12,fontSize:13}}>
   <label><input type="checkbox" checked readOnly/> TLS required</label>
   <label><input type="checkbox" checked={form.primary_requested} onChange={e=>change("primary_requested",e.target.checked)}/> Request Local as Primary (not active)</label>
  </div>
  <p style={{fontSize:12,color:"var(--jos-muted)"}}>Connection testing, secure credential provisioning, online/offline heartbeat and failover will become available only after an authenticated collector API and secret-storage integration are implemented and verified. Saving cannot switch production log routing.</p>
  {error&&<p role="alert" style={{color:"#b91c1c"}}>{error}</p>}
  {message&&<p role="status" style={{color:"#166534"}}>{message}</p>}
  <button type="button" disabled={busy} onClick={save} style={{padding:"10px 16px",background:"#164e91",color:"white",border:0,borderRadius:8}}>{busy?"Saving…":"Save Collector Draft"}</button>
 </section>
}

function DnsbCollectorDraft(){
 const [form,setForm]=useState({name:"Local DNSB-LOG",host:"",port:443,auth_type:"password",username:"",tls:true,primary_requested:true});
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[error,setError]=useState("");
 useEffect(()=>{let active=true;fetch("/api/dnsb-collectors",{cache:"no-store"}).then(r=>r.json() as Promise<{success?:boolean;config:any}>).then(j=>{if(active&&j.success)setForm(j.config)}).catch(()=>{if(active)setError("Collector draft unavailable")});return()=>{active=false}},[]);
 const update=(key:string,value:string|number|boolean)=>setForm(old=>({...old,[key]:value}));
 const save=async()=>{setBusy(true);setError("");setNotice("");try{
  const r=await fetch("/api/dnsb-collectors",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(form)});
  const j=await r.json() as any;if(!r.ok||!j.success)throw new Error(j.error||"Save failed");setNotice(j.message);
 }catch(e){setError(e instanceof Error?e.message:"Save failed")}finally{setBusy(false)}};
 const field=(title:string,value:string,onChange:(v:string)=>void,placeholder:string)=><label style={{display:"grid",gap:5,fontSize:12,fontWeight:600}}>{title}<input style={input} value={value} onChange={e=>onChange(e.target.value)} placeholder={placeholder} autoComplete="off"/></label>;
 return <section style={{...card,marginTop:18}} aria-label="DNSB-LOG Collector Management">
  <h2 style={{fontSize:20,margin:"0 0 6px"}}>DNSB-LOG · Collector Management</h2>
  <p style={{fontSize:12,color:"var(--color-text-main,var(--jos-ink))"}}>Add a Local Collector like an email server. This is a safe configuration draft, not a live connection. No passwords or API tokens are accepted here.</p>
  <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(210px,1fr))",gap:12}}>
   {field("Collector Name",form.name,v=>update("name",v),"Local DNSB-LOG")}
   {field("IP Address or Domain (port optional)",form.host,v=>update("host",v),"logs.example.com or 192.168.1.10")}
   <label style={{display:"grid",gap:5,fontSize:12,fontWeight:600}}>HTTPS Port (default 443)<input style={input} type="number" min={1} max={65535} value={form.port} onChange={e=>update("port",e.target.value?Number(e.target.value):443)}/></label>
   {field("Username (optional until configured)",form.username,v=>update("username",v),"Collector username")}
   <label style={{display:"grid",gap:5,fontSize:12,fontWeight:600}}>Authentication type<select style={input} value={form.auth_type} onChange={e=>update("auth_type",e.target.value)}><option value="password">Username / Password</option><option value="token">API Token</option></select></label>
  </div>
  <div style={{display:"flex",gap:16,flexWrap:"wrap",marginTop:14,fontSize:12}}>
   <label><input type="checkbox" checked={form.tls} disabled readOnly/> HTTPS / TLS required</label>
   <label><input type="checkbox" checked={form.primary_requested} onChange={e=>update("primary_requested",e.target.checked)}/> Request Local as Primary</label>
  </div>
  <p style={{fontSize:12,color:"#92400e"}}>Password / token: configure through a dedicated encrypted secret-management integration when available. No credentials are stored in this draft. Connection status: Not verified. Primary routing: Unchanged.</p>
  {error?<p role="alert" style={{color:"#b91c1c"}}>{error}</p>:null}{notice?<p role="status" style={{color:"#166534"}}>{notice}</p>:null}
  <button type="button" disabled={busy} onClick={save} style={{background:"#164e91",color:"white",padding:"10px 15px",border:0,borderRadius:8,fontWeight:700}}>{busy?"Saving…":"Save Collector Draft"}</button>
 </section>;
}
