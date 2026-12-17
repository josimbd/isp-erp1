import {configLineDiff} from "./config-line-diff";
import {currentStaffPermissions,digestHex,hasPermission,safeSecretEqual,type AuthEnv,type StaffSession} from "./auth.server";
import {featureEnabled} from "./enterprise-controls.server";
import {deviceContext} from "./device-workspace.server";
import {vendors} from "./network-vendors.server";
import {type Family} from "./device-workspace";
import {unavailable} from "./mikrotik-workspace.server";
import {automaticBackupGuard,scheduleExecutionSql} from "./network-backup-schedule-policy.server";
import {collectionDeviceSql} from "./collector-policy.server";
import {writeVerifiedBackupChunk,readVerifiedBackupCiphertext,decryptVerifiedBackupChunk,type BackupObjectReceipt} from "../../workers/lib/backup-crypto";

export type NetworkBackupEnv=AuthEnv & {BACKUPS?:R2Bucket;BACKUP_ENCRYPTION_KEY?:string;STORAGE_DYNAMIC_ROUTING_ENABLED?:string};
type Scope=Awaited<ReturnType<typeof deviceContext>>;
type Profile={vendor_key:string;enabled:number;source_kind:"manual"|"collector";file_format:"text"|"json"|"xml";adapter_key:string;max_bytes:number;revision:number};
type Device={id:number;name:string;branch_id:number|null;pop_id:number|null;vendor_key:string;family:Family;vendor:string;may_write:number};
type Capture={id:string;tenant_id:string;device_id:number;vendor_key:string;profile_revision:number;profile_json:string;source_kind:"manual"|"collector";requested_by:number;requested_ms:number;expires_ms:number;status:string;agent_id:number|null;lease_hash:string|null;lease_until_ms:number|null;receipt_json:string|null;plaintext_sha256:string|null;reserved_bytes:number;completed_ms:number|null;error_code:string|null};
export type BackupCollector={tenant:string;deviceId:number;agentId:number;tokenHash:string};
const uuid=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const permission=(s:StaffSession,key:string)=>{if(!hasPermission(s,key))return unavailable(403,"Network backup permission required.")};
const headers={"Cache-Control":"private, no-store"};
const ok=(value:unknown)=>Response.json(value,{headers});
const audit=(db:D1Database,staff:number,action:string,id:string,detail:Record<string,unknown>)=>db.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
 SELECT ?,?,'backup','network_config',?,? WHERE changes()=1`).bind(staff,action,id,JSON.stringify(detail));
const profileFence=`EXISTS(SELECT 1 FROM network_config_backup_profiles p JOIN network_workspace_devices w
 ON w.tenant_id=p.tenant_id AND w.vendor_key=p.vendor_key JOIN network_devices d ON d.id=w.device_id
 JOIN staff owner ON owner.id=q.requested_by AND owner.is_active=1 LEFT JOIN hrm_staff_account_controls controls ON controls.staff_id=owner.id
 WHERE p.tenant_id=q.tenant_id AND p.vendor_key=q.vendor_key AND p.revision=q.profile_revision AND p.enabled=1
 AND w.device_id=q.device_id AND d.branch_id IS q.branch_id AND d.pop_id IS q.pop_id AND lower(coalesce(d.status,''))<>'archived'
 AND coalesce(controls.login_enabled,1)=1 AND coalesce(controls.revoked_after_ms,0)<q.requested_ms)`;
const agentFence=`EXISTS(SELECT 1 FROM nms_agent_registrations a JOIN nms_agent_device_map m ON m.agent_id=a.id
 WHERE a.id=? AND a.token_hash=? AND a.is_active=1 AND m.device_id=q.device_id)`;

/** Bounded JSON bodies are also used by the existing collector endpoint. */
export async function readBackupJson(request:Request,max=6*1024*1024):Promise<Record<string,unknown>>{
 const length=Number(request.headers.get("Content-Length")||0);
 if(length>max)return unavailable(413,"Backup request is too large.");
 const reader=request.body?.getReader();if(!reader)return unavailable(400,"JSON body required.");
 const chunks:Uint8Array[]=[];let size=0;
 try{for(;;){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>max){await reader.cancel();return unavailable(413,"Backup request is too large.")}chunks.push(value)}}finally{reader.releaseLock()}
 const bytes=new Uint8Array(size);let n=0;for(const chunk of chunks){bytes.set(chunk,n);n+=chunk.length}
 try{const value=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));if(!value||typeof value!=="object"||Array.isArray(value))throw Error();return value}
 catch{return unavailable(400,"Invalid JSON body.")}
}
function storage(env:NetworkBackupEnv){
 if(!env.BACKUPS||!env.BACKUP_ENCRYPTION_KEY||!/^[a-f0-9]{64}$/i.test(env.BACKUP_ENCRYPTION_KEY))return unavailable(503,"Private backup storage and encryption must be configured.");
 return {bucket:env.BACKUPS,key:env.BACKUP_ENCRYPTION_KEY};
}
async function enabled(env:NetworkBackupEnv){if(!await featureEnabled(env,"network_config_backup"))return unavailable(403,"Network configuration backups are off.")}
async function inventory(env:NetworkBackupEnv,s:Scope,id:number|null=null){
 const rows=await env.DB.prepare(`SELECT d.id,d.name,d.branch_id,d.pop_id,w.vendor_key,v.family,v.label AS vendor,
 CASE WHEN ?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=d.branch_id
  AND (sc.pop_id IS NULL OR sc.pop_id=d.pop_id) AND sc.access_level IN ('write','full'))
  OR EXISTS(SELECT 1 FROM staff_direct_pop_scopes sc WHERE sc.staff_id=? AND sc.pop_id=d.pop_id AND d.branch_id IS NULL) THEN 1 ELSE 0 END AS may_write
 FROM network_workspace_devices w JOIN network_devices d ON d.id=w.device_id JOIN network_workspace_vendors v ON v.vendor_key=w.vendor_key
 LEFT JOIN network_workspace_vendor_profiles vp ON vp.vendor_key=v.vendor_key
 WHERE w.tenant_id=? AND (vp.tenant_id=w.tenant_id OR (vp.vendor_key IS NULL AND substr(v.vendor_key,1,7)<>'custom_'))
 AND v.family IN ('olt','switch') AND lower(coalesce(d.status,''))<>'archived' AND (? IS NULL OR d.id=?) ORDER BY d.name LIMIT 500`)
 .bind(Number(s.access.head),s.actor.staffId,s.actor.staffId,s.tenant,id,id).all<Device>();
 return rows.results.filter(d=>s.grant(d.family,"view",d));
}
async function device(env:NetworkBackupEnv,s:Scope,id:number,write=false){
 const d=(await inventory(env,s,id)).find(x=>x.id===id);
 if(!d||s.disabled.includes("action.export")||write&&(!d.may_write||!s.grant(d.family,"edit",d)))return unavailable(403,"Device backup is outside your Branch/POP permissions or is disabled.");
 return d;
}
async function capture(env:NetworkBackupEnv,tenant:string,id:unknown){
 if(!uuid(id))return unavailable(400,"Invalid capture identifier.");
 const q=await env.DB.prepare("SELECT * FROM network_config_backup_requests WHERE tenant_id=? AND id=?").bind(tenant,id).first<Capture>();
 if(!q)return unavailable(404,"Capture unavailable.");return q;
}
async function expire(db:D1Database,tenant:string){
 // Never recycle a receiving job: its R2 write may already have succeeded.
 await db.prepare(`UPDATE network_config_backup_requests SET status='expired',reserved_bytes=0,error_code='capture_expired'
 WHERE tenant_id=? AND ((status='pending' AND expires_ms<?) OR (status='leased' AND (expires_ms<? OR lease_until_ms<?)))`)
 .bind(tenant,Date.now(),Date.now(),Date.now()).run();
}
async function stillAuthorized(env:NetworkBackupEnv,q:Capture){
 const owner=await env.DB.prepare(`SELECT s.id,s.name,s.email,s.role FROM staff s LEFT JOIN hrm_staff_account_controls a ON a.staff_id=s.id
 WHERE s.id=? AND s.is_active=1 AND coalesce(a.login_enabled,1)=1 AND coalesce(a.revoked_after_ms,0)<?`).bind(q.requested_by,q.requested_ms)
 .first<{id:number;name:string;email:string;role:string}>();
 if(!owner)return unavailable(403,"Capture requester is no longer active.");
 const actor={staffId:owner.id,name:owner.name,email:owner.email,role:owner.role,permissions:await currentStaffPermissions(env.DB,owner.id,owner.role)};
 permission(actor,"backup.manage");permission(actor,"backup.network.capture");
 const s=await deviceContext(env,actor);if(s.tenant!==q.tenant_id)return unavailable(403,"Capture tenant mismatch.");
 await device(env,s,q.device_id,true);
}
type RouterVersion = { id:string; device_id:number; name:string; completed_ms:number; receipt_json:string; branch_id:number|null; pop_id:number|null };

async function routerVersions(env:NetworkBackupEnv, s:Scope, id:string|null=null) {
 if (!s.access.head || !s.grant("mikrotik","view") || s.disabled.includes("action.export") ||
     !hasPermission(s.actor,"network.mikrotik.manage") || !hasPermission(s.actor,"backup.network.download")) return [];
 if (!await env.DB.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='mikrotik_v7_export_requests'").first()) return [];
 const rows = await env.DB.prepare(`SELECT q.request_id id,q.router_id device_id,r.name,q.completed_at_ms completed_ms,q.receipt_json,r.branch_id,r.pop_id
   FROM mikrotik_v7_export_requests q JOIN erp_mikrotik_routers r ON r.id=q.router_id AND r.is_active=1
   WHERE q.tenant_id=? AND q.status='stored' AND (? IS NULL OR q.request_id=?)
   ORDER BY q.completed_at_ms DESC,q.request_id LIMIT 200`).bind(s.tenant,id,id).all<RouterVersion>();
 return rows.results.filter(row => s.grant("mikrotik","view",row));
}

export async function networkBackupBoard(env:NetworkBackupEnv,actor:StaffSession){
 permission(actor,"backup.view");
 if(!await featureEnabled(env,"network_config_backup"))return {available:false as const,message:"Network configuration backups are off."};
 const schema=await env.DB.prepare("SELECT count(*) n FROM sqlite_schema WHERE type='table' AND name IN ('network_config_backup_limits','network_config_backup_profiles','network_config_backup_requests')").first<{n:number}>();
 if(schema?.n!==3)return {available:false as const,message:"Network configuration backup migration is not installed."};
 if(!await featureEnabled(env,"network_device_workspace"))return {available:false as const,message:"Network device workspace is off."};
 const s=await deviceContext(env,actor),devices=await inventory(env,s);
 const profiles=(await env.DB.prepare("SELECT vendor_key,enabled,source_kind,file_format,adapter_key,max_bytes,revision FROM network_config_backup_profiles WHERE tenant_id=?").bind(s.tenant).all<Profile>()).results;
 const history=(await env.DB.prepare(`SELECT id,device_id,vendor_key,source_kind,requested_by,requested_ms,expires_ms,status,reserved_bytes,completed_ms,error_code
 FROM network_config_backup_requests WHERE tenant_id=? AND device_id IN (SELECT value FROM json_each(?)) ORDER BY requested_ms DESC LIMIT 200`)
 .bind(s.tenant,JSON.stringify(devices.map(d=>d.id))).all<Omit<Capture,"receipt_json"|"plaintext_sha256"|"profile_json"|"lease_hash">>()).results;
 const canCapture=hasPermission(actor,"backup.manage")&&hasPermission(actor,"backup.network.capture")&&!s.disabled.includes("action.export");
 const canProfiles=s.access.head&&hasPermission(actor,"backup.manage")&&hasPermission(actor,"backup.network.profiles");
 const budget=s.access.head?await env.DB.prepare(`SELECT coalesce((SELECT budget_bytes FROM network_config_backup_limits WHERE tenant_id=?),0) budget_bytes,
 coalesce(sum(reserved_bytes),0) reserved_bytes FROM network_config_backup_requests WHERE tenant_id=?`).bind(s.tenant,s.tenant).first<{budget_bytes:number;reserved_bytes:number}>():null;
 const catalog=(await vendors(env.DB,s.tenant)).filter(v=>["olt","switch"].includes(v.family)&&s.grant(v.family,"view"));
 const routerHistory = (await routerVersions(env,s)).map(({id,device_id,name,completed_ms}) => ({id,device_id,name,completed_ms}));
 return {routerHistory,available:true as const,enabled:true,storageReady:!!env.BACKUPS&&/^[a-f0-9]{64}$/i.test(env.BACKUP_ENCRYPTION_KEY||""),canProfiles,budget,
  vendors:catalog,profiles:profiles.filter(p=>catalog.some(v=>v.key===p.vendor_key)),
  devices:devices.map(d=>({...d,canCapture:canCapture&&!!d.may_write&&s.grant(d.family,"edit",d)})),
  history:history.filter(q=>devices.some(d=>d.id===q.device_id)).map(q=>({...q,canUpload:canCapture&&q.source_kind==="manual"&&q.requested_by===actor.staffId&&q.status==="pending"&&q.expires_ms>Date.now(),
   canCancel:canCapture&&["pending","leased"].includes(q.status),canDownload:hasPermission(actor,"backup.network.download")&&!s.disabled.includes("action.export")&&q.status==="completed"}))};
}
export async function networkBackupAction(env:NetworkBackupEnv,actor:StaffSession,v:Record<string,unknown>,scheduledRunId?:string){
 if(scheduledRunId!==undefined&&(!uuid(scheduledRunId)||v.intent!=="network-request"||v.request_id!==scheduledRunId))return unavailable(400,"Invalid scheduled capture request.");
 if(v.tenant_id!==undefined)return unavailable(400,"Tenant comes from the authenticated installation.");
 permission(actor,"backup.manage");await enabled(env);const s=await deviceContext(env,actor),db=env.DB;
 if(v.intent==="network-profile"||v.intent==="network-budget"){
  permission(actor,"backup.network.profiles");if(!s.access.head)return unavailable(403,"Tenant administrator required.");
  if(v.intent==="network-budget"){
   const amount=Number(v.budget_bytes);if(!Number.isSafeInteger(amount)||amount<0||amount>1073741824)return unavailable(400,"Choose a storage reservation budget from 0 to 1 GiB.");
   await db.batch([db.prepare(`INSERT INTO network_config_backup_limits(tenant_id,budget_bytes,updated_by) VALUES(?,?,?)
    ON CONFLICT(tenant_id) DO UPDATE SET budget_bytes=excluded.budget_bytes,updated_by=excluded.updated_by,updated_at=CURRENT_TIMESTAMP`).bind(s.tenant,amount,actor.staffId),
    audit(db,actor.staffId,"network.backup.budget",s.tenant,{tenant:s.tenant,budget_bytes:amount})]);
   return ok({success:true,message:"Capture storage budget saved. Existing backups are preserved."});
  }
  const vendor=(await vendors(db,s.tenant)).find(x=>x.key===v.vendor_key&&["olt","switch"].includes(x.family)),max=Number(v.max_bytes),revision=Number(v.revision);
  if(!vendor||typeof v.enabled!=="boolean"||!["manual","collector"].includes(String(v.source_kind))||!["text","json","xml"].includes(String(v.file_format))||
   !Number.isSafeInteger(max)||max<1||max>4194304||!Number.isSafeInteger(revision)||revision<0)return unavailable(400,"Invalid vendor capture profile.");
  const adapter=v.source_kind==="collector"?String(v.adapter_key||""):"";
  if(v.source_kind==="collector"&&!/^[a-z][a-z0-9_-]{2,63}$/.test(adapter))return unavailable(400,"Enter the exact adapter key supported by your registered collector.");
  const statement=revision===0?db.prepare(`INSERT OR IGNORE INTO network_config_backup_profiles(tenant_id,vendor_key,enabled,source_kind,file_format,adapter_key,max_bytes,updated_by) VALUES(?,?,?,?,?,?,?,?)`)
   .bind(s.tenant,vendor.key,Number(v.enabled),v.source_kind,v.file_format,adapter,max,actor.staffId):
   db.prepare(`UPDATE network_config_backup_profiles SET enabled=?,source_kind=?,file_format=?,adapter_key=?,max_bytes=?,revision=revision+1,updated_by=?,updated_at=CURRENT_TIMESTAMP
   WHERE tenant_id=? AND vendor_key=? AND revision=?`).bind(Number(v.enabled),v.source_kind,v.file_format,adapter,max,actor.staffId,s.tenant,vendor.key,revision);
  const [r]=await db.batch([statement,audit(db,actor.staffId,"network.backup.profile",vendor.key,{tenant:s.tenant,enabled:v.enabled,source_kind:v.source_kind,file_format:v.file_format,adapter,max_bytes:max})]);
  if(!r.meta.changes)return unavailable(409,"Profile changed. Reload before saving.");
  return ok({success:true,message:"Vendor capture profile saved. Pending requests using an older profile will not upload."});
 }
 permission(actor,"backup.network.capture");
 if(v.intent==="network-cancel"){
  const q=await capture(env,s.tenant,v.request_id);await device(env,s,q.device_id,true);
  const [r]=await db.batch([db.prepare(`UPDATE network_config_backup_requests SET status='cancelled',reserved_bytes=0,error_code=NULL
   WHERE tenant_id=? AND id=? AND status IN ('pending','leased')`).bind(s.tenant,q.id),audit(db,actor.staffId,"network.backup.cancelled",q.id,{tenant:s.tenant,device:q.device_id})]);
  if(!r.meta.changes)return unavailable(409,"Capture already changed. A receiving or completed backup cannot be cancelled.");return ok({success:true,message:"Capture cancelled."});
 }
 await enabled(env);storage(env);
 if(v.intent==="network-upload"){
  const q=await capture(env,s.tenant,v.request_id);await device(env,s,q.device_id,true);
  if(q.source_kind!=="manual"||q.requested_by!==actor.staffId)return unavailable(403,"Only this capture's requester may upload the configuration.");
  return writeCapture(env,q,v.content_base64,null);
 }
 if(v.intent!=="network-request"||!uuid(v.request_id)||!Number.isSafeInteger(v.device_id)||Number(v.device_id)<1)return unavailable(400,"Invalid capture request.");
 const d=await device(env,s,Number(v.device_id),true),profile=await db.prepare("SELECT * FROM network_config_backup_profiles WHERE tenant_id=? AND vendor_key=? AND enabled=1").bind(s.tenant,d.vendor_key).first<Profile>();
 if(!profile)return unavailable(409,"Enable a vendor capture profile first.");
 const existing=await db.prepare("SELECT device_id,requested_by,status FROM network_config_backup_requests WHERE tenant_id=? AND id=?").bind(s.tenant,v.request_id).first<{device_id:number;requested_by:number;status:string}>();
 if(existing){if(existing.device_id!==d.id||existing.requested_by!==actor.staffId)return unavailable(409,"Request identifier already used.");return ok({success:true,id:v.request_id,status:existing.status,message:"Capture request already exists."})}
 await expire(db,s.tenant);
 const now=Date.now(),snapshot=JSON.stringify({vendor_key:profile.vendor_key,source_kind:profile.source_kind,file_format:profile.file_format,adapter_key:profile.adapter_key,max_bytes:profile.max_bytes,revision:profile.revision});
 const [r]=await db.batch([db.prepare(`INSERT OR IGNORE INTO network_config_backup_requests(id,tenant_id,device_id,vendor_key,profile_revision,profile_json,source_kind,branch_id,pop_id,requested_by,requested_ms,expires_ms,reserved_bytes)
 SELECT ?,?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM network_config_backup_limits l WHERE l.tenant_id=? AND l.budget_bytes>=?
  +(SELECT coalesce(sum(reserved_bytes),0) FROM network_config_backup_requests WHERE tenant_id=l.tenant_id))
 AND EXISTS(SELECT 1 FROM network_config_backup_profiles WHERE tenant_id=? AND vendor_key=? AND revision=? AND enabled=1)
 AND NOT EXISTS(SELECT 1 FROM network_config_backup_requests WHERE tenant_id=? AND device_id=? AND requested_ms>?)
 ${scheduledRunId?"AND "+scheduleExecutionSql("device","?","?","?"):""}`)
 .bind(v.request_id,s.tenant,d.id,d.vendor_key,profile.revision,snapshot,profile.source_kind,d.branch_id,d.pop_id,actor.staffId,now,now+15*60000,profile.max_bytes+28,
  s.tenant,profile.max_bytes+28,s.tenant,d.vendor_key,profile.revision,s.tenant,d.id,now-5*60000,...(scheduledRunId?[scheduledRunId,s.tenant,d.id]:[])),
 audit(db,actor.staffId,"network.backup.requested",v.request_id,{tenant:s.tenant,device:d.id,vendor:d.vendor_key,source:profile.source_kind})]);
 if(!r.meta.changes)return unavailable(409,"A capture is pending, the five-minute capture interval has not passed, or the explicit storage budget is exhausted.");
 return ok({success:true,id:v.request_id,message:profile.source_kind==="manual"?"Capture reserved. Upload the device's exported configuration within 15 minutes.":"Capture queued for an assigned collector advertising this profile's adapter."});
}
function plaintext(encoded:unknown,profile:Profile){
 if(typeof encoded!=="string"||!encoded.length||encoded.length>Math.ceil(profile.max_bytes/3)*4||encoded.length%4!==0||/[^A-Za-z0-9+/=]/.test(encoded))return unavailable(400,"Invalid or oversized configuration file.");
 let binary:string;try{binary=atob(encoded)}catch{return unavailable(400,"Invalid configuration encoding.")}
 if(!binary.length||binary.length>profile.max_bytes)return unavailable(413,"Configuration exceeds the vendor profile size limit.");
 const bytes=Uint8Array.from(binary,c=>c.charCodeAt(0));let text:string;
 try{text=new TextDecoder("utf-8",{fatal:true}).decode(bytes)}catch{return unavailable(400,"Export must be UTF-8 text, JSON or XML.")}
 if(!text.trim()||/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(text))return unavailable(400,"Binary configuration exports are not supported.");
 if(profile.file_format==="json"){try{const value=JSON.parse(text);if(!value||typeof value!=="object")throw Error()}catch{return unavailable(400,"Expected a JSON configuration object or array.")}}
 if(profile.file_format==="xml"&&(!/^\s*(?:<\?xml[^?]*\?>\s*)?</.test(text)||/<!DOCTYPE|<!ENTITY/i.test(text)))return unavailable(400,"Expected XML without external entity declarations.");
 return bytes;
}
async function writeCapture(env:NetworkBackupEnv,q:Capture,content:unknown,collector:(BackupCollector&{lease:string})|null){
 const profile=JSON.parse(q.profile_json) as Profile,bytes=plaintext(content,profile);
 const plainHash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new Uint8Array(bytes))),v=>v.toString(16).padStart(2,"0")).join("");
 await stillAuthorized(env,q);
 if(q.status==="completed"){
  if(q.plaintext_sha256!==plainHash)return unavailable(409,"Completed capture is immutable.");
  return ok({success:true,id:q.id,message:"This exact configuration was already captured."});
 }
 const store=storage(env),db=env.DB,now=Date.now(),leaseHash=collector?await digestHex(collector.lease):crypto.randomUUID();
 const automatic=await automaticBackupGuard(db,"device","q.id","q.tenant_id","q.device_id",collector?collectionDeviceSql("collector","q.agent_id"):"1");
 const claim=await db.prepare(`UPDATE network_config_backup_requests AS q SET status='receiving',lease_hash=?
 WHERE tenant_id=? AND id=? AND status=? AND expires_ms>=? AND ${profileFence} AND ${automatic}
 ${collector?`AND agent_id=? AND lease_hash=? AND lease_until_ms>=? AND ${agentFence}`:"AND source_kind='manual' AND requested_by=?"}`)
 .bind(leaseHash,q.tenant_id,q.id,collector?"leased":"pending",now,...(collector?[collector.agentId,leaseHash,now,collector.agentId,collector.tokenHash]:[q.requested_by])).run();
 if(!claim.meta.changes)return unavailable(409,"Capture expired, changed, or was already claimed.");
 try{
  if(!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(q.tenant_id)||!/^[a-z0-9_-]{1,100}$/i.test(q.vendor_key))throw Error("Invalid backup ownership path");
  const key=`backups/${q.id}/network/${q.tenant_id}/${q.device_id}/${q.vendor_key}.config.enc`;
  const receipt=await writeVerifiedBackupChunk(store.bucket,store.key,q.id,key,bytes);
  const [r]=await db.batch([db.prepare(`UPDATE network_config_backup_requests SET status='completed',receipt_json=?,plaintext_sha256=?,reserved_bytes=?,completed_ms=?,error_code=NULL
   WHERE tenant_id=? AND id=? AND status='receiving' AND lease_hash=?`)
   .bind(JSON.stringify(receipt),plainHash,receipt.ciphertextBytes,Date.now(),q.tenant_id,q.id,leaseHash),
   audit(db,q.requested_by,"network.backup.captured",q.id,{tenant:q.tenant_id,device:q.device_id,agent:collector?.agentId??null,ciphertext_bytes:receipt.ciphertextBytes})]);
  if(!r.meta.changes)throw Error("Capture receipt could not be committed");
  if(env.STORAGE_DYNAMIC_ROUTING_ENABLED==="1"){
   try{
    const m=await import("./storage-dynamic.server");
    if(m.dynamicProducerEnabled(env)){
     const object=await store.bucket.get(receipt.key);
     if(!object||object.size!==receipt.ciphertextBytes)throw Error();
     const encrypted=new Uint8Array(await object.arrayBuffer());
     const h=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",encrypted)),x=>x.toString(16).padStart(2,"0")).join("");
     if(h!==receipt.sha256)throw Error();
     await m.enqueueDynamicBinary(env,"snapshots",q.id,encrypted,"jupiterbd-backup-chunk-v1");
    }
   }catch{console.warn("Storage snapshot archive queue unavailable");}
  }
  return ok({success:true,id:q.id,message:"Configuration encrypted and stored bytes verified. Device syntax and restore are not certified by this capture."});
 }catch{
  // Preserve the reservation and any object after uncertain storage writes.
  await db.prepare("UPDATE network_config_backup_requests SET status='failed',error_code='storage_verification_failed' WHERE tenant_id=? AND id=? AND status='receiving' AND lease_hash=?").bind(q.tenant_id,q.id,leaseHash).run();
  return unavailable(503,"Capture did not complete storage verification. Its reservation is retained for administrator review; do not automatically retry.");
 }finally{bytes.fill(0)}
}
export async function collectorNetworkBackup(env:NetworkBackupEnv,identity:BackupCollector,v:Record<string,unknown>){
 await enabled(env);storage(env);const db=env.DB,now=Date.now();
 if(v.op==="backup_poll"){
  if(!Number.isSafeInteger(identity.agentId)||identity.agentId<1)return unavailable(403,"Collector identity unavailable.");
  if(!Array.isArray(v.adapters)||v.adapters.length>16||!v.adapters.every(x=>typeof x==="string"&&/^[a-z][a-z0-9_-]{2,63}$/.test(x)))return unavailable(400,"Declare supported configuration export adapters.");
  await expire(db,identity.tenant);
  const automatic=await automaticBackupGuard(db,"device","q.id","q.tenant_id","q.device_id",collectionDeviceSql("collector",String(identity.agentId)));
  const pending=await db.prepare(`SELECT q.* FROM network_config_backup_requests q WHERE q.tenant_id=? AND q.device_id=? AND q.source_kind='collector'
   AND q.status='pending' AND q.expires_ms>=? AND ${profileFence} AND ${automatic}
   AND json_extract(q.profile_json,'$.adapter_key') IN (SELECT value FROM json_each(?)) ORDER BY q.requested_ms LIMIT 1`)
   .bind(identity.tenant,identity.deviceId,now,JSON.stringify(v.adapters)).first<Capture>();
  if(!pending)return ok({task:null});await stillAuthorized(env,pending);
  const lease=crypto.randomUUID(),leaseHash=await digestHex(lease),until=Math.min(pending.expires_ms,now+120000);
  const r=await db.prepare(`UPDATE network_config_backup_requests AS q SET status='leased',agent_id=?,lease_hash=?,lease_until_ms=?
   WHERE tenant_id=? AND id=? AND device_id=? AND status='pending' AND expires_ms>=? AND ${profileFence} AND ${agentFence} AND ${automatic}`)
   .bind(identity.agentId,leaseHash,until,identity.tenant,pending.id,identity.deviceId,now,identity.agentId,identity.tokenHash).run();
  if(!r.meta.changes)return ok({task:null});
  const profile=JSON.parse(pending.profile_json) as Profile;
  return ok({task:{id:pending.id,device_id:pending.device_id,vendor_key:pending.vendor_key,adapter_key:profile.adapter_key,file_format:profile.file_format,max_bytes:profile.max_bytes,lease,expires_ms:until}});
 }
 if(!["backup_upload","backup_fail"].includes(String(v.op))||!uuid(v.lease))return unavailable(400,"Invalid capture acknowledgement.");
 const q=await capture(env,identity.tenant,v.request_id),hash=await digestHex(v.lease);
 if(q.device_id!==identity.deviceId||q.source_kind!=="collector"||q.agent_id!==identity.agentId||!q.lease_hash||!safeSecretEqual(q.lease_hash,hash))return unavailable(403,"Capture lease does not belong to this agent and device.");
 if(v.op==="backup_upload")return writeCapture(env,q,v.content_base64,{...identity,lease:v.lease});
 const [r]=await db.batch([db.prepare(`UPDATE network_config_backup_requests AS q SET status='failed',reserved_bytes=0,error_code='collector_capture_failed'
  WHERE tenant_id=? AND id=? AND status='leased' AND lease_hash=? AND lease_until_ms>=? AND ${agentFence}`)
  .bind(identity.tenant,q.id,hash,now,identity.agentId,identity.tokenHash),audit(db,q.requested_by,"network.backup.collector_failed",q.id,{tenant:identity.tenant,agent:identity.agentId})]);
 if(!r.meta.changes)return unavailable(409,"Capture lease expired or already acknowledged.");return ok({success:true});
}
function base64(bytes:Uint8Array){let value="";for(let i=0;i<bytes.length;i+=32768)value+=String.fromCharCode(...bytes.subarray(i,i+32768));return btoa(value)}
export async function networkBackupDownload(env:NetworkBackupEnv,actor:StaffSession,id:unknown){
 permission(actor,"backup.view");permission(actor,"backup.network.download");
 await enabled(env);
 const s=await deviceContext(env,actor),q=await capture(env,s.tenant,id),d=await device(env,s,q.device_id);
 if(q.status!=="completed"||!q.receipt_json||!env.BACKUPS)return unavailable(409,"Verified encrypted capture is unavailable.");
 const receipt=JSON.parse(q.receipt_json) as BackupObjectReceipt;
 if(receipt.key!==`backups/${q.id}/network/${s.tenant}/${d.id}/${q.vendor_key}.config.enc`)return unavailable(409,"Backup ownership verification failed.");
 const bytes=await readVerifiedBackupCiphertext(env.BACKUPS,q.id,receipt);
 await env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
 VALUES(?,'network.backup.downloaded','backup','network_config',?,?)`).bind(actor.staffId,q.id,JSON.stringify({tenant:s.tenant,device:d.id})).run();
 return new Response(JSON.stringify({format:"jupiterbd-network-config-v1",id:q.id,tenant_id:s.tenant,device_id:d.id,vendor_key:q.vendor_key,completed_ms:q.completed_ms,
  file_format:(JSON.parse(q.profile_json) as Profile).file_format,receipt,encrypted_base64:base64(bytes)}),{headers:{...headers,
  "Content-Type":"application/json","Content-Disposition":`attachment; filename="network-config-${q.id}.json"`,"X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; sandbox"}});
}

export async function networkBackupDiff(env:NetworkBackupEnv, actor:StaffSession, family:unknown, before:unknown, after:unknown) {
 permission(actor,"backup.view"); permission(actor,"backup.network.download");
 await enabled(env);
 if ((family!=="inventory" && family!=="mikrotik") || !uuid(before) || !uuid(after) || before===after)
   return unavailable(400,"Choose two different completed versions.");
 const s=await deviceContext(env,actor);
 async function version(id:string) {
   if (family==="mikrotik") {
     const [q]=await routerVersions(env,s,id);
     if (!q) return unavailable(404,"Router configuration version unavailable.");
     return {device:q.device_id,vendor:"mikrotik",receipt:JSON.parse(q.receipt_json) as BackupObjectReceipt,
       path:`backups/${id}/routers/${s.tenant}/${q.device_id}/export.rsc.enc`};
   }
   const q=await capture(env,s.tenant,id);
   await device(env,s,q.device_id);
   if(q.status!=="completed" || !q.receipt_json) return unavailable(409,"Configuration version is incomplete.");
   return {device:q.device_id,vendor:q.vendor_key,receipt:JSON.parse(q.receipt_json) as BackupObjectReceipt,
     path:`backups/${id}/network/${s.tenant}/${q.device_id}/${q.vendor_key}.config.enc`};
 }
 const [a,b]=await Promise.all([version(before),version(after)]);
 if(a.device!==b.device||a.vendor!==b.vendor) return unavailable(400,"Choose versions from the same device and vendor.");
 const store=storage(env);
 async function read(id:string,v:typeof a) {
   if(v.receipt.key!==v.path || v.receipt.plaintextBytes<1 || v.receipt.plaintextBytes>4194304)
     return unavailable(409,"Configuration receipt does not match the selected version.");
   let bytes:Uint8Array|undefined;
   try {
     bytes=await decryptVerifiedBackupChunk(store.bucket,store.key,id,v.receipt);
     return new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);
   } catch { return unavailable(409,"Stored configuration could not be verified."); }
   finally {bytes?.fill(0);}
 }
 const result=configLineDiff(await read(before,a),await read(after,b));
 await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'network.backup.compared','backup','network_config',?,?)")
   .bind(actor.staffId,after,JSON.stringify({tenant:s.tenant,device:a.device,family,before,after})).run();
 return ok(result);
}
