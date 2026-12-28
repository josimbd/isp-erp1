import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,isSameOrigin,type AuthEnv} from "./auth.server";
import {rawCsv,rawPdf} from "../../packages/portable-log-agent/forensics.mjs";
import {encryptMerchant,decryptMerchantScoped} from "./payment-merchant-vault.server";
import {defaultArchiveDays,defaultDiskThreshold,effectiveArchivePolicy,retentionChoices,type ArchivePolicy,type ArchiveMode} from "./local-archive-policy";
type Env=AuthEnv & {LOG_PAIRING_ROOT_KEY?:string};
const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"};
const reply=(value:unknown,status=200)=>Response.json(value,{status,headers});
const fail=(status:number,message:string):never=>{throw reply({success:false,error:message},status)};
const defaults={log_module_enabled:1,local_btrc_disk_log_enabled:0,max_local_log_gb:10,retention_days:defaultArchiveDays,auto_purge_enabled:1,alert_on_server_offline:1};
// Legacy evidence tables have no tenant column. Only verified isolated owner DB
// is admitted until the central-managed evidence ownership contract is verified.
function tenant(env:Env):string{
 if(env.PAYMENT_POLICY_MODE==="owner_standalone"&&!env.PAYMENT_POLICY_TENANT_ID&&!env.PAYMENT_POLICY_DB)return "owner_standalone";
 return fail(403,"Verified isolated installation required");
}
const int=(v:unknown,min:number,max:number):number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=min&&v<=max?v:fail(400,"Invalid numeric field");
const flag=(v:unknown)=>int(v,0,1);
const str=(v:unknown,max:number):string=>typeof v==="string"&&v.trim().length>0&&v.length<=max&&!/[\u0000-\u001f]/.test(v)?v.trim():fail(400,"Invalid text field");
const ip=(v:unknown):string=>{
 const s=str(v,45);
 if(!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(s)||s.split(".").some(n=>Number(n)>255||String(Number(n))!==n))return fail(400,"Valid IPv4 required");
 return s;
};
const optionalIp=(v:unknown)=>v==null||v===""?null:ip(v);
const choice=(v:unknown,options:string[])=>typeof v==="string"&&options.includes(v)?v:fail(400,"Invalid selection");
const digest=async(s:string)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))),n=>n.toString(16).padStart(2,"0")).join("");
const serverFields="id,server_name,os_type,connection_mode,detected_lan_ip,detected_public_ip,listen_bind_ip,syslog_port,query_api_port,priority_role,max_storage_gb,retention_days,status,last_heartbeat_at,config_version,applied_config_version,offline_alert_pending";
type ModeRow={scope_key:string;retention_mode:ArchiveMode;disk_threshold_percent:number};
async function policies(db:D1Database,tenant:string){
 try{
   const {results}=await db.prepare("SELECT scope_key,retention_mode,disk_threshold_percent FROM btrc_local_archive_policy WHERE tenant_id=?").bind(tenant).all<ModeRow>();
   return new Map(results.map(row=>[row.scope_key,{retention_mode:row.retention_mode,disk_threshold_percent:row.disk_threshold_percent}]));
 }catch(error){if(/no such table: (?:main\.)?btrc_local_archive_policy/i.test(String(error)))return new Map<string,Omit<ModeRow,"scope_key">>();throw error}
}
function policyWrite(db:D1Database,tenant:string,key:string,v:Record<string,unknown>,days:number,guard=false){
 const mode=choice(v.retention_mode,key==="tenant"?["legacy","preset","custom","lifetime"]:["legacy","preset","custom","lifetime","inherit"]);
 if(mode==="preset"&&!retentionChoices.some(p=>p.days===days))return fail(400,"Unknown retention preset");
 const threshold=int(v.disk_threshold_percent,50,95);
 return db.prepare("INSERT INTO btrc_local_archive_policy(tenant_id,scope_key,retention_mode,disk_threshold_percent) SELECT ?,?,?,? WHERE "+(guard?"changes()=1":"1")+" ON CONFLICT(tenant_id,scope_key) DO UPDATE SET retention_mode=excluded.retention_mode,disk_threshold_percent=excluded.disk_threshold_percent").bind(tenant,key,mode,threshold);
}
async function settings(db:D1Database,t:string){
 const row=await db.prepare("SELECT log_module_enabled,local_btrc_disk_log_enabled,max_local_log_gb,retention_days,auto_purge_enabled,alert_on_server_offline FROM tenant_log_settings WHERE tenant_id=?").bind(t).first<typeof defaults>();
 return {...(row??defaults),retention_mode:row?"legacy" as const:"preset" as const,disk_threshold_percent:defaultDiskThreshold};
}
async function health(db:D1Database,t:string){
 // A persisted transition queues an alert, never claims it was delivered.
 // No arbitrary gateway calls/remote requests from an untrusted host address.
 await db.prepare("UPDATE tenant_log_servers SET status='offline',offline_alert_pending=CASE WHEN EXISTS(SELECT 1 FROM tenant_log_settings s WHERE s.tenant_id=? AND s.alert_on_server_offline=1) THEN 1 ELSE offline_alert_pending END WHERE tenant_id=? AND status IN ('online','degraded') AND last_heartbeat_at<datetime('now','-5 minutes')").bind(t,t).run();
 const rows=(await db.prepare("SELECT "+serverFields+" FROM tenant_log_servers WHERE tenant_id=? ORDER BY priority_role DESC,id").bind(t).all()).results||[];
 const active=rows.find(r=>r.status==="online"&&r.priority_role==="primary")??rows.find(r=>r.status==="online"&&r.priority_role==="backup")??null;
 return {servers:rows,selected_server_id:active?.id??null,selection_only:true};
}
async function admin(env:Env,request:Request){
 const s=await getStaffSession(env,request,false,{throwOnError:true});
 if(!s)return fail(401,"Authentication required");
 if(s.role!=="admin"&&s.role!=="super_admin")return fail(403,"Administrator required");
 return s;
}
async function audit(db:D1Database,staffId:number,t:string,action:string,entity:string){
 await db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'btrc','log_configuration',?,?)").bind(staffId,action,entity,JSON.stringify({tenant_id:t})).run();
}
async function body(request:Request,limit=8192):Promise<Record<string,unknown>>{
 if(!request.headers.get("content-type")?.toLowerCase().includes("application/json"))return fail(415,"JSON required");
 const reader=request.body?.getReader();if(!reader)return fail(400,"Body required");
 const decoder=new TextDecoder("utf-8",{fatal:true});let size=0,raw="";
 try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>limit){await reader.cancel();return fail(413,"Payload too large");}raw+=decoder.decode(part.value,{stream:true});}raw+=decoder.decode();const v:unknown=JSON.parse(raw);if(!v||typeof v!=="object"||Array.isArray(v))return fail(400,"JSON object required");return v as Record<string,unknown>;}catch(e){if(e instanceof Response)throw e;return fail(400,"Invalid JSON");}
}
function utc(v:string|null):string{
 if(!v||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().replace(".000Z","Z")!==v)return fail(400,"UTC timestamp required");
 return v.replace("T"," ").replace("Z","");
}
async function search(env:Env,request:Request,t:string,staffId:number){
 const q=new URL(request.url).searchParams,from=utc(q.get("from")),to=utc(q.get("to"));
 const span=Date.parse(to.replace(" ","T")+"Z")-Date.parse(from.replace(" ","T")+"Z");
 if(span<=0||span>86400000)return fail(400,"Maximum search window 24 hours");
 const args:(string|number)[]=[from,to],where=["n.mapping_started_at>=?","n.mapping_started_at<?"];
 if(q.has("public_ip")){where.push("n.public_ip=?");args.push(ip(q.get("public_ip")));}
 if(q.has("port")){where.push("n.public_port=?");args.push(int(Number(q.get("port")),1,65535));}
 if(q.has("mac")){const mac=str(q.get("mac"),17).replace(/[:-]/g,"").toUpperCase();if(!/^[A-F0-9]{12}$/.test(mac))return fail(400,"Invalid MAC");where.push("upper(replace(replace(s.caller_id,':',''),'-',''))=?");args.push(mac);}
 if(q.has("pppoe")){where.push("n.pppoe_username=?");args.push(str(q.get("pppoe"),128));}
 if(where.length===2)return fail(400,"Specify IP, port, MAC or PPPoE");
 const format=choice(q.get("format")??"json",["json","csv"]);
 // Join only by recorded router/session identity; never infer a customer by IP alone.
 const sql="SELECT n.id,n.router_id,n.pppoe_username,s.caller_id AS mac,n.private_ip,n.private_port,n.public_ip,n.public_port,n.protocol,n.mapping_started_at,n.mapping_ended_at,s.started_at AS login_utc,s.ended_at AS logout_utc,s.upload_bytes,s.download_bytes FROM network_nat_mappings n LEFT JOIN network_pppoe_sessions s ON s.router_id=n.router_id AND s.session_id=n.session_id WHERE "+where.join(" AND ")+" ORDER BY n.mapping_started_at DESC,n.id DESC LIMIT 1001";
 const records=(await env.DB.prepare(sql).bind(...args).all<Record<string,unknown>>()).results||[];
 const rows=records.slice(0,1000);
 await audit(env.DB,staffId,t,"btrc.forensic."+format,"canonical_nat");
 if(format==="json")return reply({success:true,rows,truncated:records.length>1000,source:"canonical_nat",tenant_id:t});
 const columns=["id","router_id","pppoe_username","mac","private_ip","private_port","public_ip","public_port","protocol","mapping_started_at","mapping_ended_at","login_utc","logout_utc","upload_bytes","download_bytes"];
 const cell=(v:unknown)=>{let s=String(v??"");if(/^[\s]*[=+@-]/.test(s)||/^[\t\r\n]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
 return new Response([columns.join(","),...rows.map(r=>columns.map(k=>cell(r[k])).join(","))].join("\r\n"),{headers:{...headers,"Content-Type":"text/csv; charset=utf-8","Content-Disposition":"attachment; filename=forensic.csv","X-Result-Truncated":String(records.length>1000)}});
}
type RawJob={id:string;node_id:string;staff_id:number;query_envelope:string;result_envelope:string|null;result_digest:string|null;status:string;expires_ms:number;lease:string|null};
const rawScope=(t:string,node:string,staff:number,id:string,kind:string)=>["portable-forensic-v1",t,node,staff,id,kind];
const rawKey=(env:Env)=>env.LOG_PAIRING_ROOT_KEY&&/^[a-f0-9]{64}$/i.test(env.LOG_PAIRING_ROOT_KEY)?env.LOG_PAIRING_ROOT_KEY:fail(503,"Forensic vault unavailable");
async function envelope(env:Env,scope:unknown[],value:string){return JSON.stringify(await encryptMerchant({value},rawKey(env),scope));}
async function openEnvelope(env:Env,scope:unknown[],encoded:string){return (await decryptMerchantScoped(JSON.parse(encoded),rawKey(env),scope)).value;}
function rawQuery(v:Record<string,unknown>){
 const from=utc(typeof v.from==="string"?v.from:null).replace(" ","T")+"Z",to=utc(typeof v.to==="string"?v.to:null).replace(" ","T")+"Z";
 const span=Date.parse(to)-Date.parse(from);
 if(span<=0||span>86400000)return fail(400,"Maximum search window 24 hours");
 const q:Record<string,string|number>={from,to};
 if(v.ip!==undefined)q.ip=ip(v.ip);
 if(v.port!==undefined)q.port=int(v.port,1,65535);
 if(v.mac!==undefined){const mac=str(v.mac,17);if(!/^(?:[a-f0-9]{2}[:-]){5}[a-f0-9]{2}$/i.test(mac))return fail(400,"Invalid MAC");q.mac=mac;}
 if(v.pppoe!==undefined){const user=str(v.pppoe,128);if(/\s/.test(user))return fail(400,"Invalid PPPoE");q.pppoe=user;}
 if(Object.keys(q).length===2)return fail(400,"At least one filter required");
 return q;
}
const rawUuid=(v:unknown)=>typeof v==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v)?v:fail(400,"Invalid request ID");
// Raw evidence may include subscribers from any POP. Until portable log
// source ownership is mapped per POP, never admit a scoped staff account.
const rawStaffFence=(id:string)=>`EXISTS(SELECT 1 FROM staff s LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE s.id=${id} AND s.is_active=1 AND s.role IN ('admin','super_admin') AND COALESCE(c.login_enabled,1)=1 AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=s.id) AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes WHERE staff_id=s.id) AND NOT EXISTS(SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=s.id))`;
async function rawStaffAllowed(env:Env,id:number){return !!await env.DB.prepare("SELECT 1 WHERE "+rawStaffFence("?")).bind(id).first().catch(()=>null);}
async function rawForensic(env:Env,t:string,request:Request,op:string,v:Record<string,unknown>){
 const db=env.DB,now=Date.now();rawKey(env);
 if((await settings(db,t)).log_module_enabled!==1)return fail(403,"Log module disabled");
 if(op==="remote-poll"||op==="remote-complete"){
  const token=request.headers.get("Authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];if(!token)return fail(401,"Agent authentication required");
  const node=rawUuid(v.node),hash=await digest(token);
  const registration=await db.prepare("SELECT id FROM tenant_log_servers WHERE tenant_id=? AND id=? AND pairing_token_digest=?").bind(t,node,hash).first();
  if(!registration)return fail(401,"Agent registration denied");
  const fence="EXISTS(SELECT 1 FROM tenant_log_servers WHERE tenant_id=? AND id=? AND pairing_token_digest=?)";
  if(op==="remote-poll"){
   const lease=crypto.randomUUID();
   const job=await db.prepare("UPDATE portable_forensic_jobs SET status='claimed',lease=? WHERE tenant_id=? AND node_id=? AND id=(SELECT id FROM portable_forensic_jobs WHERE tenant_id=? AND node_id=? AND node_token_digest=? AND status='pending' AND expires_ms>? AND "+rawStaffFence("portable_forensic_jobs.staff_id")+" ORDER BY created_ms LIMIT 1) AND "+fence+" RETURNING id,node_id,staff_id,query_envelope,expires_ms").bind(lease,t,node,t,node,hash,now,t,node,hash).first<RawJob>();
   if(!job)return reply({success:true,job:null});
   const query=JSON.parse(await openEnvelope(env,rawScope(t,node,job.staff_id,job.id,"query"),job.query_envelope));
   return reply({success:true,job:{id:job.id,lease,expires_ms:job.expires_ms,query}});
  }
  const id=rawUuid(v.id),lease=rawUuid(v.lease);
  const job=await db.prepare("SELECT * FROM portable_forensic_jobs WHERE tenant_id=? AND node_id=? AND id=? AND lease=? AND node_token_digest=? AND expires_ms>? AND "+rawStaffFence("portable_forensic_jobs.staff_id")+" AND "+fence).bind(t,node,id,lease,hash,now,t,node,hash).first<RawJob>();
  if(!job)return fail(409,"Request expired or lease changed");
  const value=v.result;
  if(typeof value!=="string"||new TextEncoder().encode(value).byteLength>48000)return fail(400,"Bounded result required");
  let decoded:unknown;try{decoded=JSON.parse(value)}catch{return fail(400,"Invalid result");}
  const result=decoded as {source?:string;truncated?:boolean;rows?:unknown[];error?:string};
  if(result===null||typeof result!=="object"||Object.keys(result).some(k=>!["source","rows","truncated","error"].includes(k))||result?.source!=="raw_syslog"||typeof result.truncated!=="boolean"||!Array.isArray(result.rows)||result.rows.length>100||result.error!==undefined&&result.error!=="unavailable"||result.rows.some(row=>{const r=row as {raw?:unknown;received_at?:unknown;source_ip?:unknown};return !r||typeof r.raw!=="string"||r.raw.length>8192||typeof r.received_at!=="string"||!Number.isFinite(Date.parse(r.received_at))||typeof r.source_ip!=="string"||!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(r.source_ip)||Object.keys(r).some(k=>!["raw","received_at","source_ip"].includes(k));}))return fail(400,"Invalid raw result");
  const hashResult=await digest(value);if(v.digest!==hashResult)return fail(400,"Result digest mismatch");
  if(["ready","failed"].includes(job.status))return job.result_digest===hashResult?reply({success:true,accepted:true}):fail(409,"Already completed");
  const encrypted=await envelope(env,rawScope(t,node,job.staff_id,id,"result"),value),state=result.error?"failed":"ready";
  const update=await db.prepare("UPDATE portable_forensic_jobs SET result_envelope=?,result_digest=?,status=? WHERE tenant_id=? AND node_id=? AND id=? AND lease=? AND status='claimed' AND expires_ms>? AND "+rawStaffFence("portable_forensic_jobs.staff_id")+" AND "+fence).bind(encrypted,hashResult,state,t,node,id,lease,now,t,node,hash).run();
  return Number(update.meta.changes)===1?reply({success:true,accepted:true}):fail(409,"Request changed");
 }
 if(!isSameOrigin(request))return fail(403,"Cross-origin request denied");
 const staff=await admin(env,request);
 if(!await rawStaffAllowed(env,staff.staffId))return fail(403,"Unscoped active administrator required");
 if(op==="remote-request"){
  const node=rawUuid(v.node),id=crypto.randomUUID(),query=JSON.stringify(rawQuery(v)),expiry=now+600000;
  const encrypted=await envelope(env,rawScope(t,node,staff.staffId,id,"query"),query);
  // Expired temporary forensic results are isolated from canonical log tables.
  // At most 20 live jobs per tenant and two per requester.
  const [_,write]=await db.batch([
   db.prepare("DELETE FROM portable_forensic_jobs WHERE tenant_id=? AND expires_ms<=?").bind(t,now),
   db.prepare("INSERT INTO portable_forensic_jobs(tenant_id,id,node_id,node_token_digest,staff_id,created_ms,expires_ms,status,query_envelope) SELECT ?,?,?,pairing_token_digest,?,?,?,'pending',? FROM tenant_log_servers WHERE tenant_id=? AND id=? AND pairing_token_digest IS NOT NULL AND status='online' AND last_heartbeat_at>=datetime('now','-5 minutes') AND (SELECT count(*) FROM portable_forensic_jobs WHERE tenant_id=? AND expires_ms>?)<20 AND (SELECT count(*) FROM portable_forensic_jobs WHERE tenant_id=? AND staff_id=? AND expires_ms>?)<2 AND "+rawStaffFence("?")).bind(t,id,node,staff.staffId,now,expiry,encrypted,t,node,t,now,t,staff.staffId,now,staff.staffId)]);
  if(Number(write.meta.changes)!==1)return fail(409,"Collector unavailable or request limit reached");
  await audit(db,staff.staffId,t,"btrc.remote.request",id);return reply({success:true,id,expires_ms:expiry},201);
 }
 if(op==="remote-result"){
  if(v.format!==undefined&&v.format!=="pdf"&&v.format!=="csv")return fail(400,"Unknown format");
  const id=rawUuid(v.id);
  const job=await db.prepare("SELECT * FROM portable_forensic_jobs j WHERE tenant_id=? AND id=? AND staff_id=? AND expires_ms>? AND EXISTS(SELECT 1 FROM tenant_log_servers n WHERE n.tenant_id=j.tenant_id AND n.id=j.node_id AND n.pairing_token_digest=j.node_token_digest) AND "+rawStaffFence("j.staff_id")).bind(t,id,staff.staffId,now).first<RawJob>();
  if(!job)return fail(404,"Request unavailable");
  if(!job.result_envelope)return reply({success:true,status:job.status});
  const result=await openEnvelope(env,rawScope(t,job.node_id,staff.staffId,id,"result"),job.result_envelope);
  if(await digest(result)!==job.result_digest)return fail(409,"Result integrity failed");
  if(v.format&&job.status!=="ready")return fail(409,"Result unavailable");
  await audit(db,staff.staffId,t,v.format?"btrc.remote.export."+v.format:"btrc.remote.result",id);
  const decoded=JSON.parse(result);
  if(v.format==="csv")return new Response(rawCsv(decoded),{headers:{...headers,"Content-Type":"text/csv; charset=utf-8","Content-Disposition":"attachment; filename=raw-syslog.csv"}});
  if(v.format==="pdf")return new Response(rawPdf(decoded),{headers:{...headers,"Content-Type":"application/pdf","Content-Disposition":"attachment; filename=raw-syslog.pdf"}});
  return reply({success:true,status:job.status,result:decoded});
 }
 return fail(400,"Unsupported remote operation");
}
async function rawArchive(env:Env,t:string,request:Request,op:string,v:Record<string,unknown>){
 if((await settings(env.DB,t)).log_module_enabled!==1)return fail(403,"Log module disabled");
 const token=request.headers.get("Authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];if(!token)return fail(401,"Agent authentication required");
 const node=rawUuid(v.node),hash=await digest(token),registration=await env.DB.prepare("SELECT id FROM tenant_log_servers WHERE tenant_id=? AND id=? AND pairing_token_digest=?").bind(t,node,hash).first();
 if(!registration)return fail(401,"Agent registration denied");
 const sha=typeof v.digest==="string"&&/^[a-f0-9]{64}$/.test(v.digest)?v.digest:fail(400,"Invalid archive digest");
 const size=int(v.bytes,1,600000),id="log-"+node+"-"+sha.slice(0,20);
 const storage=await import("./storage-dynamic.server"),storageEnv=env as import("./storage-dynamic.server").DynamicStorageEnv;
 if(!storage.dynamicProducerEnabled(storageEnv))return fail(503,"Archive storage not enabled");
 if(op==="archive-put"){
  const encoded=typeof v.data==="string"&&v.data.length<=800000&&/^[A-Za-z0-9+/]+={0,2}$/.test(v.data)?v.data:fail(400,"Invalid archive content");
  let bytes:Uint8Array<ArrayBuffer>;try{bytes=Uint8Array.from(atob(encoded),n=>n.charCodeAt(0));}catch{return fail(400,"Invalid archive encoding");}
  if(bytes.length!==size||bytes[0]!==31||bytes[1]!==139)return fail(400,"Invalid compressed archive");
  const checked=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),n=>n.toString(16).padStart(2,"0")).join("");
  if(checked!==sha)return fail(400,"Archive digest mismatch");
  await storage.enqueueDynamicBinary(storageEnv,"backup",id,bytes,"portable-raw-syslog-jsonl-gzip");
 }
 const readback=v.require_readback===true;
 let verified=await storage.verifiedDynamicBinaryReceipt(storageEnv,"backup",id,sha,size,readback);
 if(verified){const unchanged=await env.DB.prepare("SELECT 1 FROM tenant_log_servers WHERE tenant_id=? AND id=? AND pairing_token_digest=?").bind(t,node,hash).first();if(!unchanged)return fail(401,"Agent registration changed");verified=(await settings(env.DB,t)).log_module_enabled===1;}
 return reply({success:true,verified,readback:verified&&readback,digest:sha,bytes:size,node});
}
export async function logControlLoader({context,request}:LoaderFunctionArgs){
 try{const env=context.cloudflare.env as Env,t=tenant(env),s=await admin(env,request);
 if(new URL(request.url).searchParams.get("op")==="search")return await search(env,request,t,s.staffId);
 // GET is read-only; derive freshness without mutating health state.
 const rows=(await env.DB.prepare("SELECT "+serverFields+" FROM tenant_log_servers WHERE tenant_id=? ORDER BY priority_role DESC,id").bind(t).all()).results||[];
 const fresh=rows.filter(r=>r.status==="online"&&typeof r.last_heartbeat_at==="string"&&Date.parse(r.last_heartbeat_at.replace(" ","T")+"Z")>Date.now()-300000);
 const saved=await policies(env.DB,t);
 return reply({success:true,settings:{...await settings(env.DB,t),...saved.get("tenant")},servers:rows.map(s=>({...s,retention_mode:"legacy",disk_threshold_percent:defaultDiskThreshold,...saved.get(String(s.id))})),selected_server_id:(fresh.find(r=>r.priority_role==="primary")??fresh.find(r=>r.priority_role==="backup"))?.id??null,selection_only:true});
 }catch(e){if(e instanceof Response)return e;return reply({success:false,error:"Log service unavailable"},503);}
}
export async function logControlAction({context,request}:ActionFunctionArgs){
 try{if(request.method!=="POST")return fail(405,"Method not allowed");
 const env=context.cloudflare.env as Env,t=tenant(env),db=env.DB,op=new URL(request.url).searchParams.get("op");
 if(["archive-put","archive-status","remote-poll","remote-complete"].includes(op??"")&&!/^Bearer [a-f0-9]{64}$/.test(request.headers.get("Authorization")??""))return fail(401,"Agent authentication required");
 const v=await body(request,op==="archive-put"?820000:op==="remote-complete"?65536:8192);
 if(op?.startsWith("remote-"))return await rawForensic(env,t,request,op,v);
 if(op==="archive-put"||op==="archive-status")return await rawArchive(env,t,request,op,v);
 if(op==="heartbeat"){
  const token=request.headers.get("Authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];if(!token)return fail(401,"Agent authentication required");
  const hash=await digest(token),id=str(v.id,64);
  const applied=int(v.applied_config_version,0,2147483647);
  const row=await db.prepare("SELECT id,config_version FROM tenant_log_servers WHERE tenant_id=? AND id=? AND pairing_token_digest=?").bind(t,id,hash).first<{id:string;config_version:number}>();
  if(!row)return fail(401,"Agent authentication failed");
  if(applied>row.config_version)return fail(409,"Unrecognized configuration revision");
  await db.prepare("UPDATE tenant_log_servers SET detected_lan_ip=?,detected_public_ip=?,status=?,last_heartbeat_at=datetime('now'),applied_config_version=? WHERE tenant_id=? AND id=? AND pairing_token_digest=?").bind(optionalIp(v.detected_lan_ip),optionalIp(v.detected_public_ip),choice(v.status,["online","degraded"]),applied,t,id,hash).run();
  const own=await db.prepare("SELECT "+serverFields+" FROM tenant_log_servers WHERE tenant_id=? AND id=? AND pairing_token_digest=?").bind(t,id,hash).first();
  if(!own)return fail(401,"Agent registration changed");
  const saved=await policies(db,t),main={...await settings(db,t),...saved.get("tenant")};
  const local:ArchivePolicy={retention_mode:"legacy",retention_days:Number(own.retention_days),disk_threshold_percent:defaultDiskThreshold,...saved.get(id)};
  const effective=effectiveArchivePolicy(local,main);
  const needsUpgrade=v.archive_policy_version!==2&&(saved.has(id)||saved.has("tenant"))&&(effective.retention_mode!=="legacy"||effective.disk_threshold_percent!==defaultDiskThreshold);
  if(needsUpgrade)await db.prepare("UPDATE tenant_log_servers SET status='degraded' WHERE tenant_id=? AND id=? AND pairing_token_digest=?").bind(t,id,hash).run();
  return reply({success:true,desired_config:own,settings:needsUpgrade?{...main,local_btrc_disk_log_enabled:0}:main,archive_policy:effective,agent_upgrade_required:needsUpgrade,configuration_delivery:"heartbeat_pull"});
 }
 if(!isSameOrigin(request))return fail(403,"Cross-origin request denied");
 const s=await admin(env,request);
 if(op==="settings"){
  const data={log_module_enabled:flag(v.log_module_enabled),local_btrc_disk_log_enabled:flag(v.local_btrc_disk_log_enabled),max_local_log_gb:int(v.max_local_log_gb,1,100000),retention_days:int(v.retention_days,1,3650),auto_purge_enabled:flag(v.auto_purge_enabled),alert_on_server_offline:flag(v.alert_on_server_offline)};
  await db.batch([db.prepare("INSERT INTO tenant_log_settings(tenant_id,log_module_enabled,local_btrc_disk_log_enabled,max_local_log_gb,retention_days,auto_purge_enabled,alert_on_server_offline) VALUES(?,?,?,?,?,?,?) ON CONFLICT(tenant_id) DO UPDATE SET log_module_enabled=excluded.log_module_enabled,local_btrc_disk_log_enabled=excluded.local_btrc_disk_log_enabled,max_local_log_gb=excluded.max_local_log_gb,retention_days=excluded.retention_days,auto_purge_enabled=excluded.auto_purge_enabled,alert_on_server_offline=excluded.alert_on_server_offline,updated_at=datetime('now')").bind(t,...Object.values(data)),...(v.retention_mode===undefined?[]:[policyWrite(db,t,"tenant",v,data.retention_days)]),db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'btrc.log.settings','btrc','log_configuration',?,?)").bind(s.staffId,t,JSON.stringify({...data,retention_mode:v.retention_mode,disk_threshold_percent:v.disk_threshold_percent}))]);
  return reply({success:true,settings:data,agent_applied:false});
 }
 if(op==="health"){const result=await health(db,t);return reply({success:true,...result,alert_delivery:"pending_integration"});}
 if(op==="pair"||op==="configure"){
  const name=str(v.server_name,80),os=choice(v.os_type,["windows","ubuntu_linux","docker","external_syslog"]),mode=choice(v.connection_mode,["local_lan","remote_public"]),bind=ip(v.listen_bind_ip),port=int(v.syslog_port,1,65535),query=int(v.query_api_port,1,65535),priority=choice(v.priority_role,["primary","backup"]),cap=int(v.max_storage_gb,1,100000),days=int(v.retention_days,1,3650);
  if(op==="pair"){
   const root=env.LOG_PAIRING_ROOT_KEY;if(!root||! /^[a-f0-9]{64}$/i.test(root))return fail(503,"Pairing vault unavailable");
   const id=crypto.randomUUID(),token=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,"0")).join("");
   const encrypted=await encryptMerchant({token},root,["log:"+id,0,null,"pairing",t]);
   await db.batch([db.prepare("INSERT OR IGNORE INTO tenant_log_settings(tenant_id,retention_days) VALUES(?,?)").bind(t,defaultArchiveDays),db.prepare("INSERT INTO tenant_log_servers(id,tenant_id,server_name,os_type,connection_mode,listen_bind_ip,syslog_port,query_api_port,pairing_tag_token_encrypted,pairing_token_digest,priority_role,max_storage_gb,retention_days) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(id,t,name,os,mode,bind,port,query,JSON.stringify(encrypted),await digest(token),priority,cap,days),...(v.retention_mode===undefined?[]:[policyWrite(db,t,id,v,days)]),db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'btrc.log.pair','btrc','log_configuration',?,?)").bind(s.staffId,id,JSON.stringify({tenant_id:t}))]);
   return reply({success:true,id,pairing_token:token,agent_verified:false},201);
  }
  const id=str(v.id,64),version=int(v.config_version,1,2147483646);
  const update=db.prepare("UPDATE tenant_log_servers SET server_name=?,os_type=?,connection_mode=?,listen_bind_ip=?,syslog_port=?,query_api_port=?,priority_role=?,max_storage_gb=?,retention_days=?,config_version=config_version+1 WHERE tenant_id=? AND id=? AND config_version=?").bind(name,os,mode,bind,port,query,priority,cap,days,t,id,version);
  const [result]=await db.batch([update,...(v.retention_mode===undefined?[]:[policyWrite(db,t,id,v,days,true)]),db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'btrc.log.configure','btrc','log_configuration',?,? WHERE changes()=1").bind(s.staffId,id,JSON.stringify({tenant_id:t,retention_mode:v.retention_mode,retention_days:days,disk_threshold_percent:v.disk_threshold_percent}))]);
  if(Number(result.meta.changes)!==1)return fail(409,"Configuration changed or server unavailable");
  return reply({success:true,config_version:version+1,agent_applied:false});
 }
 return fail(400,"Unsupported log operation");
 }catch(e){if(e instanceof Response)return e;return reply({success:false,error:"Log operation unavailable"},503);}
}
