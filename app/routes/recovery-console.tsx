import { StudioTable } from "../components/StudioTable";
import {Form,useLoaderData,useActionData} from "react-router";
import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router";
import {isSameOrigin} from "../lib/auth.server";
import {recoveryAccess,type Job,type RecoveryEnv} from "../lib/disaster-recovery.server";
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as RecoveryEnv,{manage,restore,tenant,connected}=await recoveryAccess(env,request);
 if(!connected)return {settings:null,jobs:[] as Job[],manage:false,restore:false,connected,ref:"",now:Date.now()};
 const [settings,jobs]=await Promise.all([env.DB.prepare("SELECT interval_hours,last_seen,free_bytes,active_archive,previous_archive FROM recovery_agent_policy WHERE tenant_id=?").bind(tenant).first<{interval_hours:number;last_seen:number;free_bytes:number;active_archive:string|null;previous_archive:string|null}>(),env.DB.prepare("SELECT id,kind,archive,state,created_ms,finished_ms,detail FROM recovery_agent_jobs WHERE tenant_id=? ORDER BY created_ms DESC LIMIT 100").bind(tenant).all<Job>()]);
 return {settings,jobs:jobs.results,manage,restore,connected,ref:crypto.randomUUID(),now:Date.now()};
}
export async function action({request,context}:ActionFunctionArgs){
 const env=context.cloudflare.env as RecoveryEnv,{manage,restore,tenant,user}=await recoveryAccess(env,request);
 if(!isSameOrigin(request)||request.method!=="POST")throw new Response("Invalid request",{status:403});
 const f=await request.formData(),kind=String(f.get("kind")),ref=String(f.get("ref")),archive=String(f.get("archive")||"");
 if(kind==="schedule"&&manage){
  const hours=Number(f.get("hours"));if(!Number.isInteger(hours)||hours<0||hours>720)throw new Response("Invalid interval",{status:400});
  await env.DB.prepare("INSERT INTO recovery_agent_policy(tenant_id,interval_hours) VALUES(?,?) ON CONFLICT(tenant_id) DO UPDATE SET interval_hours=excluded.interval_hours").bind(tenant,hours).run();return {message:"Schedule saved"};
 }
 if(!/^[-0-9a-f]{36}$/i.test(ref)||!((kind==="backup"&&manage)||(["restore","rollback"].includes(kind)&&restore)))throw new Response("Unauthorized recovery action",{status:403});
 if(kind==="restore"&&!await env.DB.prepare("SELECT 1 FROM recovery_agent_jobs WHERE tenant_id=? AND id=? AND kind='backup' AND state='verified'").bind(tenant,archive).first())throw new Response("Verified archive required",{status:409});
 if(kind==="rollback"&&!await env.DB.prepare("SELECT 1 FROM recovery_agent_policy WHERE tenant_id=? AND previous_archive IS NOT NULL").bind(tenant).first())throw new Response("Previous recovery slot unavailable",{status:409});
 await env.DB.prepare("INSERT OR IGNORE INTO recovery_agent_jobs(id,tenant_id,kind,archive,created_ms,requested_by) VALUES(?,?,?,?,?,?)").bind(ref,tenant,kind,kind==="restore"?archive:null,Date.now(),user.staffId).run();return {message:"Recovery request queued"};
}
export default function Recovery(){
 const d=useLoaderData<typeof loader>(),out=useActionData<typeof action>(),p=d.settings;
 if(!d.connected)return <main className="support-workspace"><h1>Disaster recovery</h1><p role="status">Recovery agent is not configured. Connect the installation’s recovery agent to enable backups and restores.</p></main>;
 const submit=(kind:string,label:string,archive="")=><Form method="post"><input type="hidden" name="ref" value={d.ref}/><input type="hidden" name="kind" value={kind}/><input type="hidden" name="archive" value={archive}/><button>{label}</button></Form>;
 return <main className="support-workspace"><h1>Disaster recovery</h1><p>Agent · {p?.last_seen?d.now-p.last_seen<120000?"Online":"Stale":"Awaiting heartbeat"}{p?.free_bytes!=null?" · Archive disk free "+(p.free_bytes/2**30).toFixed(1)+" GiB":""}</p><p>Recovery slot · {p?.active_archive||"Empty"}</p>{out&&<p role="status">{out.message}</p>}
 {d.manage&&<><Form method="post"><input type="hidden" name="kind" value="schedule"/><label>Backup interval in hours (0 = OFF) <input name="hours" type="number" min="0" max="720" defaultValue={p?.interval_hours||0} required/></label><button>Save schedule</button></Form>{submit("backup","Create encrypted backup")}</>}
 {d.restore&&p?.previous_archive&&submit("rollback","Roll back isolated recovery slot")}
 <StudioTable tableId="t1"><caption>Backup and recovery history</caption><thead><tr>{["Requested","Operation","Result","Verification","Recovery"].map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{d.jobs.map(j=><tr key={j.id}><td>{new Date(j.created_ms).toISOString()}</td><td>{j.kind}</td><td>{j.state}</td><td>{j.detail}</td><td>{d.restore&&j.kind==="backup"&&j.state==="verified"&&submit("restore","Restore to isolated slot",j.id)}</td></tr>)}</tbody></StudioTable></main>
}
