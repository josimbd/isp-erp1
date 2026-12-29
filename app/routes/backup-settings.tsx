import {RestoreSectionDefaults} from "../components/RestoreSectionDefaults";
import {platformSettingsOwner} from "../lib/master-settings-access.server";
import {linked,type RecoveryEnv} from "../lib/disaster-recovery.server";
import { useEffect, useState } from "react";
import { useUiLanguage } from "../lib/use-ui-language";
import type { LoaderFunctionArgs } from "react-router";
import { Link, useLoaderData } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import {networkBackupBoard} from "../lib/network-config-backup.server";
import NetworkConfigBackups from "../components/NetworkConfigBackups";

export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as Env;
 const session=await getStaffSession(env as AuthEnv,request,false,{throwOnError:true}).catch(()=>{
  throw new Response("Session verification temporarily unavailable; retry shortly",{status:503,headers:{"Cache-Control":"private, no-store"}});
 });
 if(!session)return Response.redirect(new URL("/login",request.url));
 if(!(session.role==="admin"||session.role==="super_admin"||hasPermission(session,"backup.view")))throw new Response("Forbidden",{status:403});
 const settings=await env.DB.prepare("SELECT daily_enabled,weekly_enabled,monthly_enabled,recipient_email,timezone,daily_hour,daily_minute,weekly_day,monthly_day,retention_daily_days,retention_weekly_weeks,retention_monthly_months FROM erp_backup_settings WHERE id=1").first();
 const {results:history}=await env.DB.prepare("SELECT id,backup_type,status,size_bytes,table_count,file_count,started_at,completed_at,error_message FROM erp_backup_runs ORDER BY id DESC LIMIT 20").all();
 const network=await networkBackupBoard(env,session);
 const platform=await platformSettingsOwner(env,session)&&await import("../lib/system-hub-access.server").then(m=>m.requireHubEntry(env,request)).then(()=>true).catch(()=>false);
 return {network,platform,canRecover:platform&&linked(env as RecoveryEnv)&&hasPermission(session,"backup.view")&&!await env.DB.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(session.staffId).first(),settings,history:history||[],canManage:session.role==="admin"||session.role==="super_admin"||hasPermission(session,"backup.manage")};
}
const initial={daily_enabled:false,weekly_enabled:false,monthly_enabled:false,recipient_email:"",daily_hour:2,daily_minute:0,weekly_day:5,monthly_day:1,retention_daily_days:30,retention_weekly_weeks:12,retention_monthly_months:24};
export default function BackupSettings(){
 const {t}=useUiLanguage();
 const data=useLoaderData<typeof loader>();
 const [form,setForm]=useState<any>({...initial,...data.settings, daily_enabled:Boolean(data.settings?.daily_enabled??0),weekly_enabled:Boolean(data.settings?.weekly_enabled??0),monthly_enabled:Boolean(data.settings?.monthly_enabled??0)});
 const [saving,setSaving]=useState(false),[message,setMessage]=useState("");
 const [preflight,setPreflight]=useState<any>(null),[checking,setChecking]=useState(true);
 useEffect(()=>{if(!data.platform)return;let active=true;fetch("/api/backup-preflight",{headers:{"Accept":"application/json"}}).then(async response=>{const result=await response.json() as any;if(!response.ok||!result.success)throw new Error(result.error||"Preflight check failed");if(active)setPreflight(result);}).catch(error=>{if(active)setPreflight({ready:false,checks:{preflight:{status:"error",detail:error instanceof Error?error.message:"Preflight check failed"}}});}).finally(()=>{if(active)setChecking(false);});return()=>{active=false;};},[data.platform]);
 const update=(key:string,value:any)=>setForm((old:any)=>({...old,[key]:value}));
 async function save(values=form){
  setSaving(true);setMessage("");
  try{const response=await fetch("/api/backup-settings",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(values)});
   const result=await response.json() as any;if(!response.ok||!result.success)throw new Error(result.error||"Save failed");
   setForm(values);setMessage(t("Backup settings saved."));}
  catch(e){setMessage(e instanceof Error?e.message:"Could not save settings");}
  finally{setSaving(false);}
 }
 const field=(label:string,key:string,min:number,max:number)=> <label style={{display:"grid",gap:5,fontSize:13,color:"#334155"}}>{t(label)}<input type="number" min={min} max={max} value={form[key]} onChange={e=>update(key,Number(e.target.value))} style={{padding:10,border:"1px solid #cbd5e1",borderRadius:8,width:"100%"}}/></label>;
 const toggle=(label:string,key:string)=><label style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,padding:"13px 0",borderBottom:"1px solid #e2e8f0"}}><span>{t(label)}</span><input type="checkbox" checked={form[key]} onChange={e=>update(key,e.target.checked)} disabled={true}/></label>;
 return <main style={{maxWidth:1100,margin:"0 auto",display:"grid",gap:18}}>
  <header><h1 style={{margin:"0 0 5px",fontSize:24}}>{t("ERP Backup & Recovery")}</h1>{data.canRecover&&<Link to="/settings/disaster-recovery">Disaster recovery</Link>}<p style={{margin:0,color:"#64748b"}}>{t("Configure notification and retention preferences. Automatic schedules remain locked until restore certification.")}</p>{data.platform&&<p><Link to="/storage-governance" style={{color:"#1e5c86",fontWeight:700}}>{t("Cloudflare Storage Governance · Preserve All Data")}</Link></p>}</header>
  <NetworkConfigBackups data={data.network}/>
  {data.platform&&<section style={{background:"white",border:"1px solid #e2e8f0",borderRadius:14,padding:20}}>
   <h2 style={{marginTop:0,fontSize:18}}>{t("Infrastructure preflight")}</h2>
   <p style={{fontSize:13,color:"#64748b"}}>{t("Read-only checks. This does not start a backup or change stored objects.")}</p>
   {checking?<p style={{fontSize:13,color:"#64748b"}}>{t("Checking Worker bindings and backup schema…")}</p>:<div style={{display:"grid",gap:9}}>
    {Object.entries(preflight?.checks||{}).map(([key,value]:[string,any])=><div key={key} style={{display:"flex",justifyContent:"space-between",gap:12,alignItems:"center",padding:"9px 0",borderBottom:"1px solid #f1f5f9"}}>
     <span style={{fontSize:13,fontWeight:600}}>{t(({database:"D1 database",backup_bucket:"Private R2 backup bucket",encryption_key:"Encryption secret",encryption_runtime:"Encryption self-test",backup_schema:"Backup database tables",backup_runner:"Verified backup and restore runner"} as Record<string,string>)[key]||key)}</span>
     <span style={{fontSize:12,color:value.status==="ready"?"#15803d":value.status==="missing"?"#b45309":"#b91c1c"}}>{value.status==="ready"?t("Ready"):value.status==="missing"?t("Missing"):t("Check failed")} — {t(String(value.detail||""))}</span>
    </div>)}
   </div>}
   <p style={{fontSize:12,color:"#64748b"}}>{t("Even when all checks pass, backups remain inactive until the export, encryption, archive verification and isolated restore workflow are implemented and tested.")}</p>
  </section>}
  <section style={{background:"white",border:"1px solid #e2e8f0",borderRadius:14,padding:20}}>
   <h2 style={{marginTop:0,fontSize:18}}>{t("Automatic schedules")}</h2>
   {toggle("Daily backup", "daily_enabled")}{toggle("Weekly backup (Friday)", "weekly_enabled")}{toggle("Monthly backup (1st day)", "monthly_enabled")}
   <p style={{fontSize:12,color:"#64748b"}}>{t("Timezone: Bangladesh (Asia/Dhaka). Default time: 02:00 AM.")}</p>
   <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(150px,1fr))",gap:12}}>{field("Hour (0–23)","daily_hour",0,23)}{field("Minute (0–59)","daily_minute",0,59)}</div>
  </section>
  <section style={{background:"white",border:"1px solid #e2e8f0",borderRadius:14,padding:20}}>
   <h2 style={{marginTop:0,fontSize:18}}>{t("Email & retention")}</h2>
   <label style={{display:"grid",gap:5,fontSize:13}}>{t("Backup notification email")}<input type="email" value={form.recipient_email||""} onChange={e=>update("recipient_email",e.target.value)} placeholder="your-email@example.com" disabled={!data.canManage} style={{padding:10,border:"1px solid #cbd5e1",borderRadius:8}}/></label>
   <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(160px,1fr))",gap:12,marginTop:14}}>{field("Daily retention (days)","retention_daily_days",7,365)}{field("Weekly retention (weeks)","retention_weekly_weeks",4,104)}{field("Monthly retention (months)","retention_monthly_months",6,120)}</div>
   <p style={{fontSize:12,color:"#64748b"}}>{t("Email delivery and failure alerts will become active after the dedicated backup storage, encryption and verified backup runner are configured.")}</p>
   {data.canManage&&<RestoreSectionDefaults busy={saving} description={["Turn off scheduled backups and restore the schedule defaults. Stored backups are kept.","নির্ধারিত ব্যাকআপ বন্ধ করে সময়সূচি আগের অবস্থায় ফিরবে। সংরক্ষিত ব্যাকআপ থাকবে।"]} restore={()=>save({...initial})}/>}
   {data.canManage&&<button onClick={()=>save()} disabled={saving} style={{marginTop:16,padding:"10px 18px",border:0,borderRadius:8,background:"#12344a",color:"white",fontWeight:700,cursor:"pointer"}}>{saving?t("Saving…"):t("Save backup settings")}</button>}
   {message&&<p role="status" style={{color:message.includes("saved")?"#15803d":"#b91c1c"}}>{t(message)}</p>}
  </section>
  <section style={{background:"white",border:"1px solid #e2e8f0",borderRadius:14,padding:20,overflowX:"auto"}}>
   <h2 style={{marginTop:0,fontSize:18}}>{t("Backup history")}</h2>
   <p style={{fontSize:13,color:"#64748b"}}>{t("No backup runs are shown until storage and encryption are configured and the backup runner is enabled.")}</p>
   <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}><thead><tr>{["Type","Status","Started","Size","Tables"].map(x=><th key={x} style={{textAlign:"left",padding:9,borderBottom:"1px solid #e2e8f0"}}>{t(x)}</th>)}</tr></thead><tbody>{data.history.length?data.history.map((x:any)=><tr key={x.id}>{[x.backup_type,x.status,x.started_at,Number(x.size_bytes||0).toLocaleString()+" B",x.table_count].map((v:any,i)=><td key={i} style={{padding:9,borderBottom:"1px solid #f1f5f9"}}>{v}</td>)}</tr>):<tr><td colSpan={5} style={{padding:12,color:"#64748b"}}>{t("No backup history yet.")}</td></tr>}</tbody></table>
  </section>
 </main>;
}
