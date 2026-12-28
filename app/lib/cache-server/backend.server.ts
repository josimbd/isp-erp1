import {digestHex,hasPermission} from "../auth.server";
import {canWriteD1Telemetry} from "../storage-governance.server";
import {parseDiskInventory,storageSelectionInstalled,storageInventoryWrite,cacheStorageAgentView} from "./storage-selection.server";
import {hardwareAccess} from "../hardware-permissions.server";
import {hardwareAllowed} from "../hardware-permissions";
import {featureEnabled} from "../enterprise-controls.server";
import {deviceOverrides} from "../device-visibility.server";
import {cacheNodeIpv4} from "./router-script";
import {cacheFail,ensureCacheSettings,requireCacheSchema,type CacheScope,type CacheInstallation} from "./identity.server";
const known=(input:Record<string,unknown>,keys:string[])=>{if(Object.keys(input).some(k=>!keys.includes(k)))throw cacheFail(400,"Unsupported field");};
const string=(v:unknown,max=120,optional=false):string|null=>{
 if((v===undefined||v===null||v==="")&&optional)return null;
 if(typeof v!=="string"||!v.trim()||v.trim().length>max||/[\u0000-\u001f\u007f]/.test(v)||/cache_[a-f0-9]{64}/i.test(v))throw cacheFail(400,"Invalid text field");
 return v.trim();
};
const bit=(v:unknown,old=0)=>v===undefined?old:v===true||v===1?1:v===false||v===0?0:(()=>{throw cacheFail(400,"Invalid control switch");})();
const integer=(v:unknown,min=0,max=Number.MAX_SAFE_INTEGER)=>{if(typeof v!=="number"||!Number.isSafeInteger(v)||v<min||v>max)throw cacheFail(400,"Invalid integer field");return v;};
const finite=(v:unknown,min=0,max=Number.MAX_SAFE_INTEGER)=>{if(typeof v!=="number"||!Number.isFinite(v)||v<min||v>max)throw cacheFail(400,"Invalid numeric field");return v;};
const clock=(v:unknown)=>{const t=string(v,5,true);if(t&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(t))throw cacheFail(400,"Invalid time HH:MM");return t;};
export function cacheDate(v:unknown){
 if(typeof v!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v)throw cacheFail(400,"Invalid record date");
 return v;
}
const changed=(r:D1Result)=>{if(r.meta.changes!==1)throw cacheFail(409,"Cache record changed; reload");};
function log(db:D1Database,ispId:string,nodeId:string|null,event:string,actor:number|null,requestId:string|null=null){
 return db.prepare("INSERT INTO cache_system_logs(isp_id,id,node_id,event_type,actor_staff_id,request_id,status) VALUES(CASE WHEN changes()=1 THEN ? ELSE NULL END,?,?,?,?,?,'SUCCESS')").bind(ispId,crypto.randomUUID(),nodeId,event,actor,requestId);
}
type NodeRow={
 id:string;name:string;enabled:number;is_paused:number;prefill_enabled:number;prefill_start_time:string|null;prefill_end_time:string|null;prefill_speed_limit_mbps:number|null;auto_cleanup_percent:number|null;
 approved_dns_ipv4:string|null;approved_router_id:number|null;local_ip:string|null;local_dashboard_port:number|null;os_type:string|null;storage_path:string|null;services_json:string|null;total_disk_gb:number|null;used_disk_gb:number|null;last_seen_at:string|null;revision:number;
};
const nodeProjection="id,name,enabled,is_paused,prefill_enabled,prefill_start_time,prefill_end_time,prefill_speed_limit_mbps,auto_cleanup_percent,approved_dns_ipv4,approved_router_id,local_ip,local_dashboard_port,os_type,storage_path,services_json,total_disk_gb,used_disk_gb,last_seen_at,revision";
async function node(scope:CacheInstallation,id:unknown){
 const row=await scope.db.prepare(`SELECT ${nodeProjection} FROM cache_nodes WHERE isp_id=? AND id=?`).bind(scope.ispId,string(id,80)).first<NodeRow>();
 if(!row)throw cacheFail(404,"Cache node not found");return row;
}
const nodeFields=["name","enabled","is_paused","prefill_enabled","prefill_start_time","prefill_end_time","prefill_speed_limit_mbps","auto_cleanup_percent","approved_dns_ipv4","approved_router_id"];
export async function cacheNodes(scope:CacheInstallation){
 if(!scope.installed)return [];
 const rows=await scope.db.prepare(`SELECT ${nodeProjection},EXISTS(SELECT 1 FROM cache_licenses l WHERE l.isp_id=n.isp_id AND l.node_id=n.id AND l.enabled=1 AND l.revoked_at IS NULL AND l.expires_at_ms>?) AS license_valid FROM cache_nodes n WHERE isp_id=? ORDER BY created_at,id`).bind(Date.now(),scope.ispId).all<NodeRow & {license_valid:number}>();
 let managedIds:Set<string>|null=null;
 if(scope.env.PAYMENT_POLICY_MODE==="central_managed"){
  managedIds=new Set<string>();const central=scope.env.PAYMENT_POLICY_DB,now=Date.now();
  if(central&&central!==scope.db)try{const records=await central.prepare(`SELECT l.node_id FROM saas_cache_licenses l WHERE ${centralGrantSql}`).bind(scope.ispId,now,now,now).all<{node_id:string}>();managedIds=new Set(records.results.map(r=>r.node_id));}catch{/* central unavailable means no valid reported license */}
 }
 return rows.results.map(({services_json,...source})=>{const row={...source,license_valid:managedIds===null?source.license_valid:Number(managedIds.has(source.id))};return {...row,services:services_json?JSON.parse(services_json):null,
 status:row.enabled!==1?"DISABLED":scope.settings.enabled!==1?"MODULE_OFF":scope.settings.emergency_paused||row.is_paused?"PAUSED":!row.license_valid?"UNLICENSED":row.last_seen_at?"LAST_REPORTED":"NEVER_REPORTED"};});
}
export async function mutateCacheNode(scope:CacheScope,input:Record<string,unknown>){
 requireCacheSchema(scope);await ensureCacheSettings(scope);
 const {db,ispId,actor}=scope,op=input.operation;
 if(op==="module"){
  known(input,["operation","revision","enabled","emergency_paused"]);
  if(input.revision!==scope.settings.revision)throw cacheFail(409,"Module settings changed; reload");
  const rows=await db.batch([db.prepare("UPDATE cache_module_settings SET enabled=?,emergency_paused=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE isp_id=? AND revision=?")
   .bind(bit(input.enabled,scope.settings.enabled),bit(input.emergency_paused,scope.settings.emergency_paused),ispId,scope.settings.revision),log(db,ispId,null,"MODULE_UPDATED",actor.staffId)]);
  changed(rows[0]);return;
 }
 if(op==="create"){
  known(input,["operation","name"]);const id=crypto.randomUUID();
  const rows=await db.batch([db.prepare("INSERT INTO cache_nodes(isp_id,id,name) VALUES(?,?,?)").bind(ispId,id,string(input.name)),log(db,ispId,id,"NODE_CREATED",actor.staffId)]);
  changed(rows[0]);return;
 }
 if(op!=="update"&&op!=="disable")throw cacheFail(400,"Unknown node operation");
 const row=await node(scope,input.id);
 if(input.revision!==row.revision)throw cacheFail(409,"Cache node changed; reload");
 known(input,["operation","id","revision",...(op==="update"?nodeFields:[])]);
 const name=Object.hasOwn(input,"name")?string(input.name):row.name;
 const enabled=op==="disable"?0:bit(input.enabled,row.enabled),paused=bit(input.is_paused,row.is_paused);
 const prefill=bit(input.prefill_enabled,row.prefill_enabled),start=Object.hasOwn(input,"prefill_start_time")?clock(input.prefill_start_time):row.prefill_start_time,end=Object.hasOwn(input,"prefill_end_time")?clock(input.prefill_end_time):row.prefill_end_time;
 const speed=Object.hasOwn(input,"prefill_speed_limit_mbps")?(input.prefill_speed_limit_mbps===null?null:finite(input.prefill_speed_limit_mbps)):row.prefill_speed_limit_mbps;
 let approvedDns=row.approved_dns_ipv4;if(Object.hasOwn(input,"approved_dns_ipv4")){if(input.approved_dns_ipv4===null||input.approved_dns_ipv4==="")approvedDns=null;else try{approvedDns=cacheNodeIpv4(input.approved_dns_ipv4);}catch{throw cacheFail(400,"Invalid approved cache DNS IPv4");}}
 let approvedRouter=row.approved_router_id;
 if(Object.hasOwn(input,"approved_router_id")){
  if(input.approved_router_id===null)approvedRouter=null;
  else{
   const id=integer(input.approved_router_id,1);
   if(!await featureEnabled(scope.env,"mikrotik_workspace"))throw cacheFail(403,"MikroTik workspace unavailable");
   const [r,rights,overrides]=await Promise.all([
    db.prepare(`SELECT r.id,r.branch_id,r.pop_id FROM erp_mikrotik_routers r JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=? WHERE r.id=? AND r.is_active=1 AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>i.tenant_id)`).bind(ispId,id).first<{id:number;branch_id:number|null;pop_id:number|null}>(),
    hardwareAccess(db,actor),deviceOverrides(db,ispId,actor.role),
   ]);
   if(!r||!hardwareAllowed(rights,"mikrotik.edit",r.branch_id,r.pop_id)||(!rights.head&&!hasPermission(actor,"network.mikrotik.manage"))||overrides.includes("family.mikrotik")||overrides.includes("action.edit"))throw cacheFail(403,"Router outside permitted management scope");
   approvedRouter=r.id;
  }
 }
 const cleanup=Object.hasOwn(input,"auto_cleanup_percent")?(input.auto_cleanup_percent===null?null:finite(input.auto_cleanup_percent,0,100)):row.auto_cleanup_percent;
 if(prefill&&(!start||!end||start===end||speed===null||speed===0))throw cacheFail(400,"Set both prefill times and a positive speed before enabling");
 // Cleanup is transmitted as desired policy, not disk/file commands; null means OFF.
 const writes=await db.batch([db.prepare("UPDATE cache_nodes SET name=?,enabled=?,is_paused=?,prefill_enabled=?,prefill_start_time=?,prefill_end_time=?,prefill_speed_limit_mbps=?,auto_cleanup_percent=?,approved_dns_ipv4=?,approved_router_id=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE isp_id=? AND id=? AND revision=?")
  .bind(name,enabled,paused,prefill,start,end,speed,cleanup,approvedDns,approvedRouter,ispId,row.id,row.revision),log(db,ispId,row.id,"NODE_UPDATED",actor.staffId)]);
 changed(writes[0]);
}
export async function cacheRules(scope:CacheInstallation){
 if(!scope.installed)return [];
 return (await scope.db.prepare("SELECT id,node_id,pattern,action,enabled,service_name,service_category,speed_limit_mbps,is_blocked,revision FROM cache_service_rules WHERE isp_id=? AND retired_at IS NULL ORDER BY node_id,pattern,id").bind(scope.ispId).all()).results;
}
function rulePattern(value:unknown){
 const s=string(value,180)!;
 // Domain/suffix only, never shell code, URL, credentials, or executable regex.
 if(!/^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/i.test(s))throw cacheFail(400,"Domain or wildcard suffix required");
 return s.toLowerCase();
}
const rulePolicy=["service_name","service_category","speed_limit_mbps","is_blocked"];
function servicePolicy(input:Record<string,unknown>,row?:{service_name:string|null;service_category:string|null;speed_limit_mbps:number|null;is_blocked:number}){
 const text=(k:"service_name"|"service_category")=>Object.hasOwn(input,k)?string(input[k],120,true):row?.[k]??null;
 const speed=Object.hasOwn(input,"speed_limit_mbps")?(input.speed_limit_mbps===null?null:finite(input.speed_limit_mbps)):row?.speed_limit_mbps??null;
 return {name:text("service_name"),category:text("service_category"),speed,blocked:bit(input.is_blocked,row?.is_blocked??0)};
}
function ruleAction(value:unknown){if(!["CACHE","BYPASS","PREFILL"].includes(String(value)))throw cacheFail(400,"Invalid rule action");return String(value);}
export async function mutateCacheRule(scope:CacheScope,input:Record<string,unknown>){
 requireCacheSchema(scope);const {db,ispId,actor}=scope,op=input.operation;
 if(op==="create"){
  known(input,["operation","node_id","pattern","action","enabled",...rulePolicy]);const n=await node(scope,input.node_id),id=crypto.randomUUID(),policy=servicePolicy(input);
  const writes=await db.batch([db.prepare("INSERT INTO cache_service_rules(isp_id,id,node_id,pattern,action,enabled,service_name,service_category,speed_limit_mbps,is_blocked) VALUES(?,?,?,?,?,?,?,?,?,?)")
   .bind(ispId,id,n.id,rulePattern(input.pattern),ruleAction(input.action),bit(input.enabled),policy.name,policy.category,policy.speed,policy.blocked),log(db,ispId,n.id,"RULE_CREATED",actor.staffId)]);
  changed(writes[0]);return;
 }
 if(op!=="update"&&op!=="retire")throw cacheFail(400,"Unknown rule operation");
 const row=await db.prepare("SELECT id,node_id,pattern,action,enabled,service_name,service_category,speed_limit_mbps,is_blocked,revision FROM cache_service_rules WHERE isp_id=? AND id=? AND retired_at IS NULL").bind(ispId,string(input.id,80)).first<{id:string;node_id:string;pattern:string;action:string;enabled:number;revision:number;service_name:string|null;service_category:string|null;speed_limit_mbps:number|null;is_blocked:number}>();
 if(!row)throw cacheFail(404,"Cache rule not found");
 if(input.revision!==row.revision)throw cacheFail(409,"Cache rule changed; reload");
 known(input,["operation","id","revision",...(op==="update"?["pattern","action","enabled",...rulePolicy]:[])]);
 const pattern=input.pattern===undefined?row.pattern:rulePattern(input.pattern),action=input.action===undefined?row.action:ruleAction(input.action),enabled=op==="retire"?0:bit(input.enabled,row.enabled),policy=servicePolicy(input,row);
 const writes=await db.batch([db.prepare("UPDATE cache_service_rules SET pattern=?,action=?,enabled=?,service_name=?,service_category=?,speed_limit_mbps=?,is_blocked=?,retired_at=CASE WHEN ?=1 THEN CURRENT_TIMESTAMP ELSE NULL END,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE isp_id=? AND id=? AND revision=? AND retired_at IS NULL")
  .bind(pattern,action,enabled,policy.name,policy.category,policy.speed,policy.blocked,op==="retire"?1:0,ispId,row.id,row.revision),log(db,ispId,row.node_id,op==="retire"?"RULE_RETIRED":"RULE_UPDATED",actor.staffId)]);
 changed(writes[0]);
}
export async function cacheStats(scope:CacheInstallation,url:URL){
 const today=new Date().toISOString().slice(0,10),to=cacheDate(url.searchParams.get("to")??today);
 const toMs=Date.parse(to+"T00:00:00Z"),from=cacheDate(url.searchParams.get("from")??new Date(toMs-29*86400000).toISOString().slice(0,10)),fromMs=Date.parse(from+"T00:00:00Z");
 if(to>today||from>to||toMs-fromMs>29*86400000)throw cacheFail(400,"Select an inclusive UTC date window of at most 30 days through today");
 const window={from,to};
 if(!scope.installed)return {stats:[],daily:[],totalNodes:0,logs:[],window,window_start:from,window_end:to,aggregation:"daily_observed"};
 const filters=["isp_id=?","record_date>=?","record_date<=?"],values:(string|number)[]=[scope.ispId,from,to];
 const id=url.searchParams.get("node_id");if(id){filters.push("node_id=?");values.push(string(id,80)!);}
 const raw=url.searchParams.get("limit"),limit=raw===null?100:integer(Number(raw),1,500);
 // Aggregate before any row cap: one row per observed UTC date, not a
 // truncated sample of nodes. TOTAL avoids SQLite integer overflow; omit an
 // aggregate beyond JS-safe numeric range rather than inventing precision.
 const safeTotal=(field:string,integerField:boolean)=>`CASE WHEN TOTAL(${field})<=9007199254740991 THEN ${integerField?`CAST(TOTAL(${field}) AS INTEGER)`:`TOTAL(${field})`} ELSE NULL END AS ${field}`;
 const [stats,counts,logs]=await Promise.all([
  scope.db.prepare(`SELECT record_date,${safeTotal("total_hit_bytes",true)},${safeTotal("total_miss_bytes",true)},${safeTotal("total_requests",true)},MAX(peak_speed_mbps) AS peak_speed_mbps,${safeTotal("total_disk_gb",false)},${safeTotal("used_disk_gb",false)},MAX(updated_at) AS updated_at,COUNT(*) AS reporting_nodes FROM cache_daily_metrics WHERE ${filters.join(" AND ")} GROUP BY record_date ORDER BY record_date DESC`).bind(...values).all<{record_date:string;reporting_nodes:number}>(),
  scope.db.prepare("SELECT COUNT(*) AS n FROM cache_nodes WHERE isp_id=?"+(id?" AND id=?":"")).bind(scope.ispId,...(id?[id]:[])).first<{n:number}>(),
  scope.db.prepare("SELECT id,node_id,event_type,status,reason_code,created_at FROM cache_system_logs WHERE isp_id=?"+(id?" AND node_id=?":"")+" ORDER BY created_at DESC LIMIT ?").bind(scope.ispId,...(id?[id]:[]),limit).all(),
 ]);
 const daily=stats.results.map(row=>({...row,node_id:id??null,nodes_reported:row.reporting_nodes}));
 return {stats:daily,daily,totalNodes:counts?.n??0,logs:logs.results,window,window_start:from,window_end:to,aggregation:"daily_observed"};
}
export async function cacheLicenses(scope:CacheScope){
 if(!scope.installed)return [];
 const rows=await scope.db.prepare("SELECT key_id,node_id,enabled,license_mode,revision,expires_at_ms,created_at,revoked_at FROM cache_licenses WHERE isp_id=? ORDER BY created_at DESC").bind(scope.ispId).all<{key_id:string;node_id:string;enabled:number;license_mode:string;revision:number;expires_at_ms:number;created_at:string;revoked_at:string|null}>();
 return rows.results.map(r=>({...r,expires_at:new Date(r.expires_at_ms).toISOString(),license_valid:r.enabled===1&&!r.revoked_at&&r.expires_at_ms>Date.now()}));
}
function futureExpiry(value:unknown){
 const expires=string(value,40)!,ms=Date.parse(expires);
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(expires)||!Number.isSafeInteger(ms)||ms<=Date.now()||new Date(ms).toISOString().slice(0,19)!==expires.slice(0,19))throw cacheFail(400,"Future UTC license expiry required");
 return ms;
}
export async function mutateCacheLicense(scope:CacheScope,input:Record<string,unknown>){
 requireCacheSchema(scope);const {db,ispId,actor}=scope;
 if(input.operation==="issue"){
  known(input,["operation","node_id","expires_at","license_mode"]);const row=await node(scope,input.node_id);
  if(row.enabled!==1)throw cacheFail(409,"Enable node before issuing a stage key");
  const ms=futureExpiry(input.expires_at),mode=input.license_mode??"erp_addon";
  if(mode!=="erp_addon"&&mode!=="standalone")throw cacheFail(400,"Invalid license mode");
  const raw="cache_"+Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,"0")).join("");
  const hash=await digestHex(raw),keyId=crypto.randomUUID();
  const rows=await db.batch([
   db.prepare("UPDATE cache_licenses SET enabled=0,revoked_at=CURRENT_TIMESTAMP,revision=revision+1 WHERE isp_id=? AND node_id=? AND revoked_at IS NULL").bind(ispId,row.id),
   db.prepare("INSERT INTO cache_licenses(isp_id,key_id,node_id,key_hash,enabled,license_mode,expires_at_ms,issued_by) VALUES(?,?,?,?,1,?,?,?)").bind(ispId,keyId,row.id,hash,mode,ms,actor.staffId),
   log(db,ispId,row.id,"LICENSE_ISSUED",actor.staffId),
  ]);changed(rows[1]);
  return {stage_key:raw,key_id:keyId,expires_at:new Date(ms).toISOString()}; // Show once; never persist plaintext.
 }
 if(["extend","suspend","reactivate","revoke"].includes(String(input.operation))){
  const op=String(input.operation);
  known(input,["operation","key_id","revision",...(op==="extend"?["expires_at"]:[])]);
  const keyId=string(input.key_id,80)!;
  const existing=await db.prepare("SELECT node_id,enabled,expires_at_ms,revision FROM cache_licenses WHERE isp_id=? AND key_id=? AND revoked_at IS NULL").bind(ispId,keyId).first<{node_id:string;enabled:number;expires_at_ms:number;revision:number}>();
  if(!existing)throw cacheFail(404,"License not found");
  if(input.revision!==existing.revision)throw cacheFail(409,"License changed; reload");
  const ms=op==="extend"?futureExpiry(input.expires_at):existing.expires_at_ms;
  if(op==="extend"&&ms<=existing.expires_at_ms)throw cacheFail(400,"Extension must increase expiry");
  if(op==="reactivate"&&(existing.enabled===1||ms<=Date.now()))throw cacheFail(409,"Only suspended, unexpired licenses can reactivate");
  const enabled=op==="suspend"||op==="revoke"?0:op==="reactivate"?1:existing.enabled;
  const writes=await db.batch([
   db.prepare(`UPDATE cache_licenses SET enabled=?,expires_at_ms=?,revoked_at=CASE WHEN ?=1 THEN CURRENT_TIMESTAMP ELSE NULL END,revision=revision+1
    WHERE isp_id=? AND key_id=? AND revision=? AND revoked_at IS NULL AND (?=0 OR NOT EXISTS(SELECT 1 FROM cache_licenses l WHERE l.isp_id=? AND l.node_id=? AND l.key_id<>? AND l.enabled=1 AND l.revoked_at IS NULL))`)
    .bind(enabled,ms,op==="revoke"?1:0,ispId,keyId,existing.revision,op==="reactivate"?1:0,ispId,existing.node_id,keyId),
   log(db,ispId,existing.node_id,"LICENSE_"+op.toUpperCase(),actor.staffId),
  ]);
  changed(writes[0]);return {};
 }
 throw cacheFail(400,"Unknown license operation");
}
const syncKeys=["request_id","record_date","telemetry_only","total_hit_bytes","total_miss_bytes","total_requests","peak_speed_mbps","total_disk_gb","used_disk_gb","local_ip","local_dashboard_port","os_type","storage_path","services","available_disks"];
function localIp(value:unknown){
 const ip=string(value,64,true);if(ip===null)return null;
 // The node reports metadata only; never fetch or dial this address.
 if(/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)&&ip.split(".").every(p=>Number(p)<=255&&String(Number(p))===p))return ip;
 if(/^[0-9a-f:]+$/i.test(ip)&&ip.includes(":")){
  try{return new URL("https://["+ip+"]/").hostname.slice(1,-1);}catch{}
 }
 throw cacheFail(400,"Invalid local IP address");
}
function services(input:unknown,telemetryOnly=false){
 if(input===undefined||input===null)return null;
 if(!Array.isArray(input)||input.length>64)throw cacheFail(400,"Invalid services");
 return input.map(item=>{
  if(!item||typeof item!=="object"||Array.isArray(item))throw cacheFail(400,"Invalid service metadata");
  const row=item as Record<string,unknown>;
  if(Object.hasOwn(row,"service")){
   if(telemetryOnly)throw cacheFail(400,"Telemetry-only heartbeat cannot include service counters");
   known(row,["service","total_hit_bytes","total_miss_bytes","total_requests"]);
   const name=string(row.service,80)!;
   if(!/^[A-Za-z0-9_.-]+$/.test(name))throw cacheFail(400,"Invalid service name");
   return {service:name,total_hit_bytes:integer(row.total_hit_bytes),total_miss_bytes:integer(row.total_miss_bytes),total_requests:integer(row.total_requests)};
  }
  known(row,["name","status"]);
  const name=string(row.name,80)!;
  if(!/^[A-Za-z0-9_.-]+$/.test(name)||!["RUNNING","STOPPED","DEGRADED","UNKNOWN"].includes(String(row.status)))throw cacheFail(400,"Invalid service metadata");
  return {name,status:String(row.status)};
 });
}
function syncPayload(input:Record<string,unknown>){
 known(input,syncKeys);
 if(Object.hasOwn(input,"telemetry_only")&&typeof input.telemetry_only!=="boolean")throw cacheFail(400,"Invalid telemetry-only flag");
 const telemetryOnly=input.telemetry_only===true;
 const measurementFields=["total_hit_bytes","total_miss_bytes","total_requests","peak_speed_mbps"];
 if(telemetryOnly&&measurementFields.some(k=>Object.hasOwn(input,k)))throw cacheFail(400,"Telemetry-only heartbeat cannot include traffic measurements");
 const requestId=string(input.request_id,120)!;
 if(!/^[A-Za-z0-9_.:-]+$/.test(requestId))throw cacheFail(400,"Invalid telemetry receipt ID");
 const total_disk_gb=finite(input.total_disk_gb),used_disk_gb=finite(input.used_disk_gb);
 if(used_disk_gb>total_disk_gb)throw cacheFail(400,"Disk usage exceeds reported capacity");
 const os_type=string(input.os_type,80,true)?.toLowerCase()??null,storage_path=string(input.storage_path,500,true);
 if(os_type&&!["windows","ubuntu"].includes(os_type))throw cacheFail(400,"Invalid OS metadata");
 if(storage_path&&(!(storage_path.startsWith("/")||/^[A-Za-z]:[\\/]/.test(storage_path))||/[;"'|&$<>\x60]/.test(storage_path)||storage_path.replace(/\\/g,"/").split("/").includes("..")))throw cacheFail(400,"Invalid storage path metadata");
 const ip=localIp(input.local_ip);
 if(telemetryOnly&&(!ip||!os_type))throw cacheFail(400,"Telemetry-only heartbeat requires observed LAN IP and OS");
 const common={request_id:requestId,record_date:cacheDate(input.record_date),
  total_disk_gb,used_disk_gb,local_ip:ip,local_dashboard_port:input.local_dashboard_port===undefined||input.local_dashboard_port===null?null:integer(input.local_dashboard_port,1,65535),
  os_type,storage_path,services:services(input.services,telemetryOnly),...(Object.hasOwn(input,"available_disks")?{available_disks:parseDiskInventory(input.available_disks,os_type)}:{})};
 return telemetryOnly?{...common,telemetry_only:true as const}:{...common,telemetry_only:false as const,
  total_hit_bytes:integer(input.total_hit_bytes),total_miss_bytes:integer(input.total_miss_bytes),total_requests:integer(input.total_requests),peak_speed_mbps:finite(input.peak_speed_mbps)};
}
type ValidLicense={key_id:string;node_id:string;authority:"LOCAL"|"CENTRAL";keyDigest:string};
const centralGrantSql=`l.tenant_id=? AND l.state='active' AND l.license_mode='erp_addon' AND l.expires_at_ms>?
 AND EXISTS(SELECT 1 FROM saas_tenants t JOIN saas_licenses a ON a.tenant_id=t.tenant_id WHERE t.tenant_id=l.tenant_id AND t.state='active' AND a.starts_at_ms<=? AND (a.expires_at_ms IS NULL OR a.expires_at_ms>?))
 AND EXISTS(SELECT 1 FROM saas_module_grants g WHERE g.tenant_id=l.tenant_id AND g.module_key='mikrotik' AND g.enabled=1)
 AND EXISTS(SELECT 1 FROM saas_enterprise_controls c WHERE c.tenant_id=l.tenant_id AND c.control_key='feature.cache_server_module' AND c.policy='allow')
 AND EXISTS(SELECT 1 FROM saas_resource_assignments a WHERE a.tenant_id=l.tenant_id AND a.kind='credential_scope' AND a.resource_id='cache-node.'||l.node_id)`;
async function centralCacheLicense(scope:CacheInstallation,hash:string){
 const central=scope.env.PAYMENT_POLICY_DB,now=Date.now();
 if(!central||central===scope.db)throw invalidLicense();
 const row=await central.prepare(`SELECT l.key_id,l.node_id FROM saas_cache_licenses l WHERE ${centralGrantSql} AND l.stage_key_hash=?`).bind(scope.ispId,now,now,now,hash).first<{key_id:string;node_id:string}>();
 if(!row)throw invalidLicense();
 const local=await scope.db.prepare("SELECT n.id FROM cache_nodes n JOIN cache_module_settings s ON s.isp_id=n.isp_id WHERE n.isp_id=? AND n.id=? AND n.enabled=1 AND s.enabled=1").bind(scope.ispId,row.node_id).first();
 if(!local)throw invalidLicense();return {...row,authority:"CENTRAL" as const,keyDigest:hash};
}
async function assertCentralCurrent(scope:CacheInstallation,license:ValidLicense){
 const fresh=await centralCacheLicense(scope,license.keyDigest);
 if(fresh.key_id!==license.key_id||fresh.node_id!==license.node_id)throw invalidLicense();
}
const invalidLicense=()=>cacheFail(401,"Cache license unavailable");
export async function cacheSyncLicense(scope:CacheInstallation,request:Request):Promise<ValidLicense>{
 requireCacheSchema(scope);if(scope.settings.enabled!==1)throw invalidLicense();
 const token=/^Bearer (cache_[a-f0-9]{64})$/.exec(request.headers.get("Authorization")??"")?.[1];
 if(!token)throw invalidLicense();
 const digest=await digestHex(token);
 if(scope.env.PAYMENT_POLICY_MODE==="central_managed")return centralCacheLicense(scope,digest);
 const license=await scope.db.prepare(`SELECT l.key_id,l.node_id FROM cache_licenses l JOIN cache_nodes n ON n.isp_id=l.isp_id AND n.id=l.node_id
  JOIN cache_module_settings s ON s.isp_id=l.isp_id WHERE l.isp_id=? AND l.key_hash=? AND l.enabled=1 AND l.revoked_at IS NULL AND l.expires_at_ms>? AND n.enabled=1 AND s.enabled=1`).bind(scope.ispId,digest,Date.now()).first<{key_id:string;node_id:string}>();
 if(!license)throw invalidLicense();return {...license,authority:"LOCAL",keyDigest:digest};
}
async function currentAgentSettings(scope:CacheInstallation,license:ValidLicense){
 if(license.authority==="CENTRAL")await assertCentralCurrent(scope,license);
 const base=`SELECT n.is_paused,n.prefill_enabled,n.prefill_start_time,n.prefill_end_time,n.prefill_speed_limit_mbps,n.auto_cleanup_percent,s.emergency_paused FROM cache_nodes n JOIN cache_module_settings s ON s.isp_id=n.isp_id WHERE n.isp_id=? AND n.id=? AND n.enabled=1 AND s.enabled=1`;
 const stmt=license.authority==="CENTRAL"?scope.db.prepare(base).bind(scope.ispId,license.node_id):scope.db.prepare(base+" AND EXISTS(SELECT 1 FROM cache_licenses l WHERE l.isp_id=n.isp_id AND l.node_id=n.id AND l.key_id=? AND l.enabled=1 AND l.revoked_at IS NULL AND l.expires_at_ms>?)").bind(scope.ispId,license.node_id,license.key_id,Date.now());
 const current=await stmt.first<Omit<NodeRow,"id"|"name">&{emergency_paused:number}>();
 if(!current)throw invalidLicense();
 const paused=Boolean(current.is_paused||current.emergency_paused);
 const rules=await scope.db.prepare("SELECT id,pattern,action,enabled,service_name,service_category,speed_limit_mbps,is_blocked FROM cache_service_rules WHERE isp_id=? AND node_id=? AND enabled=1 AND retired_at IS NULL ORDER BY id").bind(scope.ispId,license.node_id).all();
 return {is_paused:paused,prefill_enabled:!paused&&current.prefill_enabled===1,prefill_start_time:current.prefill_start_time,prefill_end_time:current.prefill_end_time,prefill_speed_limit_mbps:current.prefill_speed_limit_mbps,auto_cleanup_percent:paused?null:current.auto_cleanup_percent,service_rules:paused?[]:rules.results};
}
async function cacheSyncReply(scope:CacheInstallation,license:ValidLicense,telemetryOnly:boolean,replayed:boolean){
 const settings=await currentAgentSettings(scope,license);
 const storage=await cacheStorageAgentView(scope,license.node_id);
 return {success:true,license_valid:true,replayed,telemetry_only:telemetryOnly,settings,...(storage?{storage_selection:storage}:{})};
}
export async function cacheSync(scope:CacheInstallation,license:ValidLicense,input:Record<string,unknown>){
 const p=syncPayload(input),{db,ispId}=scope,nodeId=license.node_id,digest=await digestHex(JSON.stringify(p));
 if(p.available_disks!==undefined&&!await storageSelectionInstalled(scope))throw cacheFail(503,"Storage inventory schema not installed; retry base heartbeat without optional inventory");
 const now=Date.now(),today=new Date(now).toISOString().slice(0,10),yesterday=new Date(now-86400000).toISOString().slice(0,10);
 // Device agents aggregate UTC daily counters. Only today and the immediately
 // prior UTC date are accepted; historical backfill needs a separate review.
 if(p.record_date!==today&&p.record_date!==yesterday)throw cacheFail(400,"Telemetry date must be today or yesterday UTC");
 const prior=()=>db.prepare("SELECT payload_digest FROM cache_sync_receipts WHERE isp_id=? AND node_id=? AND request_id=?").bind(ispId,nodeId,p.request_id).first<{payload_digest:string}>();
 const replay=await prior();
 if(replay){if(replay.payload_digest!==digest)throw cacheFail(409,"Telemetry request ID already used");return cacheSyncReply(scope,license,p.telemetry_only,true);}
 // Existing D1 guard uses the actual binding's size_after. Missing/unknown
 // storage size or near-cap denies new telemetry. Exact replay above is read-only.
 if(!await canWriteD1Telemetry(db))throw cacheFail(503,"D1 telemetry storage guard active");
 const cadence=`EXISTS(SELECT 1 FROM cache_nodes n JOIN cache_module_settings s ON s.isp_id=n.isp_id WHERE n.isp_id=? AND n.id=? AND (n.last_accepted_sync_ms IS NULL OR n.last_accepted_sync_ms<=?-CASE WHEN n.prefill_enabled=1 AND n.is_paused=0 AND s.emergency_paused=0 THEN 10000 ELSE 60000 END))`;
 const allowedCadence=()=>db.prepare("SELECT "+cadence+" AS allowed").bind(ispId,nodeId,now).first<{allowed:number}>();
 const cadenceFailure=()=>cacheFail(429,"Telemetry cadence exceeded; retry after the configured interval");
 const admission=await allowedCadence();if(admission?.allowed!==1)throw cadenceFailure();
 try{
  // Batch is atomic. First statement rechecks license, cadence and module at write time;
  // a stale/disabled grant aborts rather than persisting telemetry.
  if(license.authority==="CENTRAL")await assertCentralCurrent(scope,license);
  const gate=license.authority==="CENTRAL"?
    "SELECT 1 FROM cache_nodes n JOIN cache_module_settings s ON s.isp_id=n.isp_id WHERE n.isp_id=? AND n.id=? AND n.enabled=1 AND s.enabled=1":
    "SELECT 1 FROM cache_licenses l JOIN cache_nodes n ON n.isp_id=l.isp_id AND n.id=l.node_id JOIN cache_module_settings s ON s.isp_id=l.isp_id WHERE l.isp_id=? AND l.node_id=? AND l.key_id=? AND l.enabled=1 AND l.revoked_at IS NULL AND l.expires_at_ms>? AND n.enabled=1 AND s.enabled=1";
  const gateValues=license.authority==="CENTRAL"?[ispId,nodeId]:[ispId,nodeId,license.key_id,Date.now()];
  const results=await db.batch([
   db.prepare(`INSERT INTO cache_sync_receipts(isp_id,node_id,request_id,license_key_id,license_authority,local_license_key_id,payload_digest,record_date)
    VALUES(CASE WHEN EXISTS(${gate}) AND ${cadence} THEN ? ELSE NULL END,?,?,?,?,?,?,?)`)
    .bind(...gateValues,ispId,nodeId,now,ispId,nodeId,p.request_id,license.key_id,license.authority,license.authority==="LOCAL"?license.key_id:null,digest,p.record_date),
   ...(!p.telemetry_only?[db.prepare(`INSERT INTO cache_daily_metrics(isp_id,node_id,record_date,total_hit_bytes,total_miss_bytes,total_requests,peak_speed_mbps,total_disk_gb,used_disk_gb)
   VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(isp_id,node_id,record_date) DO UPDATE SET
   total_hit_bytes=excluded.total_hit_bytes,total_miss_bytes=excluded.total_miss_bytes,total_requests=excluded.total_requests,peak_speed_mbps=excluded.peak_speed_mbps,total_disk_gb=excluded.total_disk_gb,used_disk_gb=excluded.used_disk_gb,updated_at=CURRENT_TIMESTAMP`)
    .bind(ispId,nodeId,p.record_date,p.total_hit_bytes,p.total_miss_bytes,p.total_requests,p.peak_speed_mbps,p.total_disk_gb,p.used_disk_gb)]:[]),
   ...(p.available_disks!==undefined?[storageInventoryWrite(scope,nodeId,p.request_id,p.available_disks,now)]:[]),
   db.prepare(`INSERT INTO cache_system_logs(isp_id,id,node_id,event_type,request_id,status)
    SELECT isp_id,?,id,'NODE_ADDRESS_OBSERVED',?,'SUCCESS' FROM cache_nodes WHERE isp_id=? AND id=? AND ? IS NOT NULL AND local_ip IS NOT ?`)
    .bind(crypto.randomUUID(),p.request_id,ispId,nodeId,p.local_ip,p.local_ip),
   db.prepare(`UPDATE cache_nodes SET local_ip=COALESCE(?,local_ip),local_dashboard_port=COALESCE(?,local_dashboard_port),os_type=COALESCE(?,os_type),storage_path=COALESCE(?,storage_path),services_json=COALESCE(?,services_json),
   total_disk_gb=?,used_disk_gb=?,last_seen_at=CURRENT_TIMESTAMP,last_accepted_sync_ms=?,updated_at=CURRENT_TIMESTAMP WHERE isp_id=? AND id=?`)
    .bind(p.local_ip,p.local_dashboard_port,p.os_type,p.storage_path,p.services===null?null:JSON.stringify(p.services),p.total_disk_gb,p.used_disk_gb,now,ispId,nodeId),
  ]);
  changed(results[0]);if(!p.telemetry_only)changed(results[1]);changed(results[results.length-1]);
 }catch(error){
  // A concurrent identical replay is harmless; never apply it a second time.
  const existing=await prior();
  if(existing){if(existing.payload_digest!==digest)throw cacheFail(409,"Telemetry request ID already used");return cacheSyncReply(scope,license,p.telemetry_only,true);}
  if(error instanceof Error&&error.message.includes("CACHE_COUNTER_REGRESSION"))throw cacheFail(409,"Daily cumulative counters regressed; use the current total");
  // Verify the license again and fail closed if it was revoked in the interim.
  await currentAgentSettings(scope,license);
  if((await allowedCadence())?.allowed!==1)throw cadenceFailure();
  throw error;
 }
 return cacheSyncReply(scope,license,p.telemetry_only,false);
}
