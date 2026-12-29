import {decryptNmsSnmpCredential, ipv4Mode, saveControl, validIdentity, type OracleSyncEnv} from "./nms-snmp-secret.server";
import {tenantForWorkspace, unavailable} from "./mikrotik-workspace.server";
import {routerAccess} from "./mikrotik-workspace.server";
import {hasPermission,type StaffSession} from "./auth.server";
import {canOperateCollector} from "./collector-profiles.server";
import {routerSnmpCollectorProfile} from "./mikrotik-snmp-installer.server";
import type {Device} from "./olt-switch";
import {collectionAllowedSql,collectionDeviceSql,readCollectorControl,collectorNodeSelection,collectorControlKey,collectorDevicePrefix,inspectorRevisionFence,inspectorPolicyRevisions} from "./collector-policy.server";

const prefix="nms.oracle.inspector.";
type Grant={access?:"private"|"dst_nat";device:string;tenant:string;generation:string;revision:number;host:string;port:number;sysName:string;sysObject:string;due:number;lease?:string;collectorNode?:string;collectorPolicy?:string|null;collectorPolicyRevision?:string|null;collectorDevicePolicyRevision?:string|null;collectorInventoryPolicyRevision?:string|null;lastReceipt?:{lease:string;result:string;ticks?:number};lastResult?:string;lastRead?:number;lastAttempt?:number;probeId?:string;requestedAt?:number;completedAt?:number;probeResult?:string;probeTicks?:number;profileRevision?:string;lastTicks?:number};
export type InspectorNode={id:string;tenant:string;pop_id:number;token_hash:string};
const keyFor=(tenant:string,id:string)=>prefix+tenant+"."+id;
const read=(db:D1Database,key:string)=>db.prepare("SELECT value FROM settings WHERE key=?").bind(key).first<string>("value");
const failures=["timeout","identity_mismatch","invalid_reply","host_policy","unreachable","v3_unavailable","authentication","privacy","unknown_user","unsupported_protocol","access_denied","unknown_oid","agent_error"] as const;
const registrationKey="nms.oracle.sync.registration.v1";
type RouterProfile=NonNullable<Awaited<ReturnType<typeof routerSnmpCollectorProfile>>>;
const routerId=(device:string)=>/^router:[1-9]\d*$/.test(device)&&Number.isSafeInteger(Number(device.slice(7)))?Number(device.slice(7)):null;
const parseGrant=(raw:string|null):Grant|null=>{try{return raw?JSON.parse(raw) as Grant:null}catch{return null}};
const routerGrantMatches=(g:Grant|null,p:RouterProfile,tenant:string,generation:string)=>!!g&&g.tenant===tenant&&g.device==="router:"+p.router.id&&g.generation===generation&&g.revision===p.revision&&g.profileRevision===p.fingerprint&&g.host===p.host&&g.port===p.port&&g.access===p.access&&validIdentity(g.sysName,g.sysObject);
const routerCollectionFence=(p:RouterProfile)=>"("+collectionAllowedSql("inventory",String(p.router.id))+") AND ("+collectionDeviceSql("device",String(p.device!.id))+") AND ("+collectionDeviceSql("inspector", "'router:"+p.router.id+"'")+")";

async function managedRouterProfile(env:OracleSyncEnv,tenant:string,actor:StaffSession,id:number){
 if(!await canOperateCollector(env,actor)||!hasPermission(actor,"network.nms.snmp.manage"))return unavailable(403,"Collector and SNMP administration permissions are required.");
 const access=await routerAccess(env,actor,id,true);
 if(access.tenant!==tenant)return unavailable(403,"Installation mismatch.");
 const p=await routerSnmpCollectorProfile(env,tenant,id);
 if(!p)return unavailable(409,"Save the uniquely linked router's supported SNMP profile and collector source restriction first.");
 return p;
}
/** Read-only view over the existing MikroTik inventory. It does not create a
 * second device row or expose the underlying vault credential. */
export async function routerInspectorInfo(env:OracleSyncEnv,tenant:string,actor:StaffSession,id:number){
 const p=await managedRouterProfile(env,tenant,actor,id),reg=parseGrant(await read(env.DB,registrationKey));
 const g=parseGrant(await read(env.DB,keyFor(tenant,"router:"+id))),current=routerGrantMatches(g,p,tenant,reg?.generation??"");
 return {device:{host:p.host,snmp_port:p.port,snmp_version:p.version==="v3"?"3":"2c",snmp_access:p.access,snmp_ro_enabled:1,snmp_rw_enabled:0,revision:p.revision,polling_interval_sec:p.interval,readonly:true,canEdit:false,enrolled:false,
   ...(current&&g?.lastRead?{last_sample:g.lastRead,uptime_text:g.lastTicks===undefined?null:Math.floor(g.lastTicks/100)+" s",oper_status:g.lastRead>=Date.now()/1000-p.interval*2?"online":"offline"}:{})},
  oracle:{active:current,registered:!!reg?.generation,needsReview:!!g?.generation&&!current,access:p.access,host:p.host,port:p.port,sysName:g?.sysName??"",sysObject:g?.sysObject??"",lastResult:current?g?.lastResult??null:null,lastRead:current?g?.lastRead??null:null,
   probe:current&&g?.probeId?{id:g.probeId,requestedAt:g.requestedAt,completedAt:g.completedAt,result:g.completedAt?g.probeResult:null,ticks:g.completedAt?g.probeTicks:null}:null}};
}
export async function configureRouterInspector(env:OracleSyncEnv,tenant:string,actor:StaffSession,id:number,b:Record<string,unknown>){
 const p=await managedRouterProfile(env,tenant,actor,id),device="router:"+id,key=keyFor(tenant,device),previous=await read(env.DB,key),old=parseGrant(previous);
 if(b.revision!==p.revision)return unavailable(409,"Router SNMP settings changed. Reload before continuing.");
 if(Object.keys(b).some(k=>!["revision","enabled","access","host","port","sysName","sysObject","test","request_id"].includes(k)))return unavailable(400,"Invalid router observation configuration.");
 const regRaw=await read(env.DB,registrationKey),reg=parseGrant(regRaw);
 if(!reg?.generation||!/^[a-f0-9]{64}$/.test(reg.generation))return unavailable(409,"Register this installation's Oracle host first.");
 let next:Partial<Grant>={};
 if(b.test===true){
  if(!routerGrantMatches(old,p,tenant,reg.generation))return unavailable(409,"Enable Oracle polling for this exact router profile first.");
  if(typeof b.request_id!=="string"||!/^[a-f0-9-]{36}$/i.test(b.request_id))return unavailable(400,"A test request ID is required.");
  const now=Math.floor(Date.now()/1000);
  if(old!.probeId===b.request_id||old!.probeId&&now-(old!.requestedAt??0)<30)return {id:old!.probeId,status:"queued"};
  next={...old!,probeId:b.request_id,requestedAt:now,completedAt:undefined,lease:undefined,due:0};
 }else if(b.enabled===true){
  if(b.host!==p.host||b.port!==p.port||b.access!==p.access||!validIdentity(b.sysName,b.sysObject))return unavailable(400,"Use the saved SNMP endpoint and independently verified sysName and sysObjectID.");
  next={device,tenant,generation:reg.generation,revision:p.revision,profileRevision:p.fingerprint,host:p.host,port:p.port,access:p.access,sysName:b.sysName as string,sysObject:b.sysObject as string,due:0};
 }else if(b.enabled!==false)return unavailable(400,"Choose an Oracle collection setting.");
 const fence={sql:p.fence+" AND (SELECT value FROM settings WHERE key=?)=?",args:[...p.args,registrationKey,regRaw]};
 if(!await saveControl(env.DB,key,previous,next,actor.staffId,b.test===true?"inspector_snmp_test":b.enabled?"inspector_snmp_enable":"inspector_snmp_disable",device,fence))return unavailable(409,"Router profile or Oracle registration changed. Reload before saving.");
 return {id:b.test===true?b.request_id:device,...(b.test===true?{status:"queued"}:{})};
}

type RouterLeaseContext={tenant:string;generation:string;regRaw:string;now:number;node?:InspectorNode;control:Awaited<ReturnType<typeof readCollectorControl>>;selected:Awaited<ReturnType<typeof collectorNodeSelection>>|null;nodeFence:string;nodeArgs:unknown[]};
function routerLeaseFence(p:RouterProfile,c:RouterLeaseContext){
 const owner=c.node?" AND EXISTS(SELECT 1 FROM erp_mikrotik_routers WHERE id=? AND pop_id=?)":c.control.primary_node_id?" AND NOT EXISTS(SELECT 1 FROM collector_hosts WHERE tenant_id=? AND id=? AND pop_id=?)":"";
 const ownerArgs=c.node?[p.router.id,c.node.pop_id]:c.control.primary_node_id?[c.tenant,c.control.primary_node_id,p.router.pop_id]:[];
 return {sql:p.fence+" AND "+routerCollectionFence(p)+" AND (SELECT value FROM settings WHERE key=?)=? AND (SELECT value FROM settings WHERE key=?) IS ?"+c.nodeFence+owner,
  args:[...p.args,registrationKey,c.regRaw,collectorControlKey,c.control.version,...c.nodeArgs,...ownerArgs]};
}
async function pollRouterInspector(env:OracleSyncEnv,c:RouterLeaseContext){
 const base=keyFor(c.tenant,"router:"),db=env.DB;
 const candidates=(await db.prepare(`SELECT key,value FROM settings WHERE substr(key,1,?)=? AND json_valid(value)
  AND json_extract(value,'$.generation')=? AND json_extract(value,'$.tenant')=? AND json_extract(value,'$.due')<=?
  ORDER BY json_extract(value,'$.due'),key LIMIT 50`).bind(base.length,base,c.generation,c.tenant,c.now).all<{key:string;value:string}>()).results;
 for(const row of candidates){
  const g=parseGrant(row.value),id=g&&routerId(g.device);
  if(!id||row.key!==keyFor(c.tenant,"router:"+id))continue;
  const p=await routerSnmpCollectorProfile(env,c.tenant,id);
  if(!p?.collectionEnabled||!routerGrantMatches(g,p,c.tenant,c.generation)||c.node&&p.router.pop_id!==c.node.pop_id)continue;
  const fence=routerLeaseFence(p,c),lease=crypto.randomUUID(),next={...g!,lease,collectorNode:c.node?.id,collectorPolicy:c.node?c.control.version:undefined,due:c.now+p.interval};
  const changed=await db.prepare("UPDATE settings SET value=? WHERE key=? AND value=? AND "+fence.sql).bind(JSON.stringify(next),row.key,row.value,...fence.args).run();
  if(!changed.meta.changes)continue;
  const v=p.credential,usm=p.version==="v3"?{user:v.name,auth:v.authPassword!,priv:v.privPassword!,authProtocol:({SHA1:"SHA",SHA256:"SHA-256",SHA384:"SHA-384",SHA512:"SHA-512"} as Record<string,string>)[v.authProtocol!],privProtocol:v.privProtocol!}:null;
  return Response.json({task:{device:g!.device,lease,expires_ms:next.due*1000,host:p.host,port:p.port,sysName:g!.sysName,sysObject:g!.sysObject,...(p.access==="dst_nat"?{access:p.access}:{}),...(usm?{version:"3",usm}:{community:v.name})}},{headers:{"Cache-Control":"no-store"}});
 }
 return Response.json({task:null},{headers:{"Cache-Control":"no-store"}});
}
async function acknowledgeRouterInspector(env:OracleSyncEnv,c:RouterLeaseContext,b:Record<string,unknown>){
 const id=typeof b.device==="string"?routerId(b.device):null;
 if(!id||typeof b.lease!=="string"||!b.lease)return unavailable(400,"Invalid router observation.");
 const key=keyFor(c.tenant,String(b.device)),raw=await read(env.DB,key),g=parseGrant(raw),p=await routerSnmpCollectorProfile(env,c.tenant,id);
 if(!p?.collectionEnabled||!routerGrantMatches(g,p,c.tenant,c.generation)||g!.lease!==b.lease||g!.due<=c.now)return unavailable(409,"Router observation expired or the saved profile changed.");
 if((g!.collectorNode??null)!==(c.node?.id??null)||c.node&&(g!.collectorPolicy!==c.control.version||c.selected?.selected_node_id!==c.node.id||p.router.pop_id!==c.node.pop_id))return unavailable(409,"Collector assignment changed.");
 const ok=b.result==="read";
 if(ok?(b.sysName!==g!.sysName||b.sysObject!==g!.sysObject||!Number.isInteger(b.ticks)||Number(b.ticks)<0||Number(b.ticks)>4294967295):!failures.some(f=>f===b.result))return unavailable(400,"Invalid SNMP observation.");
 const next={...g!,lease:undefined,lastResult:String(b.result),lastAttempt:c.now,...(g!.probeId&&!g!.completedAt?{completedAt:c.now,probeResult:String(b.result),probeTicks:ok?Number(b.ticks):undefined}:{}),...(ok?{lastRead:c.now,lastTicks:Number(b.ticks)}:{})};
 const fence=routerLeaseFence(p,c),writes=[env.DB.prepare("UPDATE settings SET value=? WHERE key=? AND value=? AND "+fence.sql).bind(JSON.stringify(next),key,raw,...fence.args)];
 if(ok){
  const measurement=JSON.stringify({mode:"snmp",identity:g!.sysName,uptime:Math.floor(Number(b.ticks)/100)+" s",checkedAt:new Date(c.now*1000).toISOString(),source:"oracle_scalar_read"});
  // Preserve a richer transport's values and timestamp. A scalar read may add
  // its own receipt, but must not refresh or erase previously measured CPU,
  // memory, version or traffic fields from another collector.
  writes.push(env.DB.prepare(`INSERT INTO mikrotik_sync_monitor(tenant_id,router_id,measurement) SELECT ?,?,? WHERE changes()=1
   ON CONFLICT(tenant_id,router_id) DO UPDATE SET measurement=CASE WHEN json_valid(mikrotik_sync_monitor.measurement) THEN
    CASE WHEN json_type(mikrotik_sync_monitor.measurement)='object' AND coalesce(json_extract(mikrotik_sync_monitor.measurement,'$.source'),'')<>'oracle_scalar_read'
     THEN json_set(mikrotik_sync_monitor.measurement,'$.oracle_snmp',json(excluded.measurement)) ELSE excluded.measurement END
    ELSE excluded.measurement END`).bind(c.tenant,id,measurement));
 }
 if(!(await env.DB.batch(writes))[0].meta.changes)return unavailable(409,"Router collection configuration changed.");
 return Response.json({accepted:true},{headers:{"Cache-Control":"no-store"}});
}

const eligibleDevice=`d.archived_at IS NULL AND d.collector_hash IS NULL AND d.snmp_ro_enabled=1 AND (d.snmp_version='2c' OR (d.snmp_version='3' AND d.device_category IN ('OLT','SWITCH')))
    AND (d.id NOT LIKE 'inventory:%' OR EXISTS(SELECT 1 FROM network_devices n
      LEFT JOIN network_workspace_devices w ON w.device_id=n.id
      WHERE d.id='inventory:'||n.id AND lower(trim(coalesce(n.status,''))) NOT IN ('archived','inactive','disabled','retired') AND n.branch_id IS d.branch_id AND n.pop_id IS d.pop_id
      AND (w.tenant_id IS NULL OR w.tenant_id=d.tenant_id) AND coalesce(json_extract(w.config_json,'$.collection.monitoring'),1)=1))`;
const collectionEnabled=`(${collectionAllowedSql("inspector","d.id")}) AND
  (d.id NOT LIKE 'inventory:%' OR (${collectionDeviceSql("device","substr(d.id,11)")}))`;
export async function activeInspectorCount(db:D1Database,tenant:string,generation:string) {
  // This inventory count retains the existing device-only schema contract.
  // Router receipts are surfaced on each router, whose vault fingerprint must
  // be checked with the installation encryption context before counting it.
  return await db.prepare(`SELECT count(*) AS assigned,
    coalesce(sum(coalesce(json_extract(s.value,'$.lastAttempt'),json_extract(s.value,'$.lastRead'),0)>=unixepoch()-max(180,2*coalesce(d.polling_interval_sec,60))),0) AS active
    FROM network_olt_switches d JOIN settings s ON s.key=?||d.id
    WHERE d.tenant_id=? AND ${eligibleDevice} AND ${collectionEnabled} AND json_extract(s.value,'$.generation')=?
    AND json_extract(s.value,'$.revision')=d.revision`).bind(prefix+tenant+".",tenant,generation).first<{assigned:number;active:number}>()??{assigned:0,active:0};
}

export async function inspectorStatus(env:OracleSyncEnv,tenant:string,d:Device){
  const [raw,registration]=await Promise.all([read(env.DB,keyFor(tenant,d.id)),read(env.DB,registrationKey)]);
  const g:Grant|null=raw?JSON.parse(raw):null;
  const current=!!g?.generation&&g.generation===JSON.parse(registration??"null")?.generation&&g.revision===d.revision;
  return {active:current,registered:!!registration,needsReview:!!g?.generation&&!current,
    access:g?.access??"private",host:g?.host??"",port:g?.port??d.snmp_port,sysName:g?.sysName??"",sysObject:g?.sysObject??"",
    probe:current&&g?.probeId?{id:g.probeId,requestedAt:g.requestedAt,completedAt:g.completedAt,result:g.completedAt?g.probeResult:null,ticks:g.completedAt?g.probeTicks:null}:null,
    lastResult:current?g?.lastResult:null,lastRead:current?g?.lastRead:null};
}
export async function configureInspector(env:OracleSyncEnv,tenant:string,staffId:number,d:Device,b:Record<string,unknown>){
  if(!d.canEdit||d.readonly)return unavailable(403,"Device management permission required.");
  if(b.revision!==d.revision)return unavailable(409,"Device settings changed. Refresh before continuing.");
  const key=keyFor(tenant,d.id),previous=await read(env.DB,key);
  let next:Partial<Grant>={};
  if(b.test===true){
    const g:Grant|null=previous?JSON.parse(previous):null;
    const reg=JSON.parse(await read(env.DB,registrationKey)??"null");
    if(!g?.generation||g.generation!==reg?.generation||g.revision!==d.revision||!d.snmp_ro_enabled||d.enrolled)return unavailable(409,"Enable Oracle polling for the current device settings first.");
    if(typeof b.request_id!=="string"||! /^[a-f0-9-]{36}$/i.test(b.request_id))return unavailable(400,"A test request ID is required.");
    const now=Math.floor(Date.now()/1000);
    if(g.probeId===b.request_id||g.probeId&&now-(g.requestedAt??0)<30)return {id:g.probeId,status:"queued"};
    next={...g,probeId:b.request_id,requestedAt:now,completedAt:undefined,lease:undefined,lastReceipt:undefined,due:0};
    if(!await saveControl(env.DB,key,previous,next,staffId,"inspector_snmp_test",d.id))return unavailable(409,"Collector settings changed. Retry the test.");
    return {id:b.request_id,status:"queued"};
  }
  if(b.enabled===true){
    const reg=JSON.parse(await read(env.DB,registrationKey)??"null");
    if(!reg?.generation)return unavailable(409,"Register this installation's Oracle host first.");
    if(!d.snmp_ro_enabled||!(d.snmp_version==="2c"||d.snmp_version==="3"&&d.device_category!=="ROUTER")||d.enrolled)return unavailable(409,"Choose a supported read-only SNMP profile without another assigned inspector collector.");
    const access=b.access??"private";
    if(d.snmp_access==="dst_nat"&&access!=="dst_nat")return unavailable(400,"Use the saved public SNMPv3 connection path.");
    if(typeof b.host!=="string"||!Number.isInteger(b.port)||Number(b.port)<1||Number(b.port)>65535||!["private","dst_nat"].includes(String(access))||ipv4Mode(b.host)!==access)
      return unavailable(400,"Enter the management IPv4 and UDP port for the selected connection path.");
    if(access==="dst_nat"&&(d.snmp_access!=="dst_nat"||d.snmp_version!=="3"||!["OLT","SWITCH"].includes(d.device_category)||b.host!==d.host||b.port!==d.snmp_port))
      return unavailable(400,"Public DST NAT requires SNMPv3 authPriv and this device’s saved public IP and UDP port.");
    if(!validIdentity(b.sysName,b.sysObject))return unavailable(400,"Enter the device's verified sysName and sysObjectID.");
    next={access:access==="dst_nat"?"dst_nat":"private",device:d.id,tenant,generation:reg.generation,revision:d.revision,host:b.host,port:Number(b.port),sysName:String(b.sysName),sysObject:String(b.sysObject),due:0};
  }else if(b.enabled!==false)return unavailable(400,"Choose an Oracle collection setting.");
  if(!await saveControl(env.DB,key,previous,next,staffId,b.enabled?"inspector_snmp_enable":"inspector_snmp_disable",d.id))
    return unavailable(409,"Collector settings changed. Refresh and try again.");
  return {id:d.id};
}
export async function pollInspector(request:Request,env:OracleSyncEnv,regRaw:string,generation:string,node?:InspectorNode){
  if(request.method!=="POST"||!request.headers.get("Content-Type")?.startsWith("application/json"))return unavailable(405,"JSON POST required.");
  const body=await (await import("./network-config-backup.server")).readBackupJson(request,2048);
  if(!body||typeof body!=="object"||Array.isArray(body))return unavailable(400,"Invalid collection request.");
  const b=body as Record<string,unknown>,db=env.DB,tenant=await tenantForWorkspace(env),now=Math.floor(Date.now()/1000);
  const headers={"Cache-Control":"no-store"};
  const valid="EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)";
  const active=eligibleDevice;
  const control=await readCollectorControl(db);
  if(node&&node.tenant!==tenant)return unavailable(403,"Collector installation mismatch.");
  const selected=node?await collectorNodeSelection(db,tenant,control):null;
  const ownership=node?" AND d.pop_id=?":control.primary_node_id?
    " AND NOT EXISTS(SELECT 1 FROM collector_hosts c WHERE c.tenant_id=d.tenant_id AND c.id=? AND c.pop_id=d.pop_id)":"";
  const ownerArgs=node?[node.pop_id]:control.primary_node_id?[control.primary_node_id]:[];
  const policyFence=" AND (SELECT value FROM settings WHERE key=?) IS ?";
  const policyArgs=[collectorControlKey,control.version];
  const capable="CASE WHEN json_valid(capabilities) THEN CASE WHEN json_type(capabilities)='array' THEN EXISTS(SELECT 1 FROM json_each(capabilities) WHERE value='inspector-snmp-read') ELSE 0 END ELSE 0 END";
  const freshness="-"+control.offline_after_seconds+" seconds";
  const nodeFence=node?` AND EXISTS(SELECT 1 FROM collector_hosts WHERE tenant_id=? AND id=? AND token_hash=? AND enabled=1 AND pop_id=?
    AND last_seen_at>=datetime('now',?) AND ${capable})`+(node.id===control.backup_node_id?` AND EXISTS(SELECT 1 FROM collector_hosts
    WHERE tenant_id=? AND id=? AND enabled=1 AND token_hash IS NOT NULL AND pop_id=?
      AND (last_seen_at IS NULL OR last_seen_at<datetime('now',?) OR NOT (${capable})))`:""):"";
  const nodeArgs=node?[tenant,node.id,node.token_hash,node.pop_id,freshness,
    ...(node.id===control.backup_node_id?[tenant,control.primary_node_id,node.pop_id,freshness]:[])]:[];
  const routerContext:RouterLeaseContext={tenant,generation,regRaw,now,node,control,selected,nodeFence,nodeArgs};
  if(b.op==="poll"){
    // The managed primary/backup replaces only read polling, after explicit
    // assignment. Legacy host polling is unchanged until that assignment exists.
    if(node&&selected?.selected_node_id!==node.id)
      return Response.json({task:null,standby:true,selected_node_id:selected?.selected_node_id??null},{headers});
    const row=await db.prepare(`SELECT s.key,s.value,d.host AS saved_host,d.snmp_port AS saved_port,d.snmp_version version,d.snmp_ro_community_enc cipher,d.polling_interval_sec interval_sec FROM network_olt_switches d
      JOIN settings s ON s.key=?||d.id WHERE d.tenant_id=? AND ${active} AND ${collectionEnabled}${ownership}
      AND json_extract(s.value,'$.generation')=? AND json_extract(s.value,'$.revision')=d.revision AND json_extract(s.value,'$.due')<=?
      ORDER BY json_extract(s.value,'$.due'),s.key LIMIT 1`).bind(prefix+tenant+".",tenant,...ownerArgs,generation,now).first<{key:string;value:string;saved_host:string;saved_port:number;version:string;cipher:string;interval_sec:number}>();
    if(!row)return pollRouterInspector(env,routerContext);
    const g:Grant=JSON.parse(row.value),secret=await decryptNmsSnmpCredential(row.cipher,env.NID_ENCRYPTION_KEY);
    if(g.tenant!==tenant||secret.tenant!==tenant||secret.device!==g.device||secret.mode!=="ro"||(row.version==="3"?(!secret.value||typeof secret.value!=="object"):typeof secret.value!=="string"))return unavailable(409,"Invalid read profile.");
    if(g.access==="dst_nat"&&(row.version!=="3"||g.host!==row.saved_host||g.port!==row.saved_port||ipv4Mode(g.host)!=="dst_nat"))return unavailable(409,"The saved NAT endpoint changed.");
    const revisions=await inspectorPolicyRevisions(db,g.device);
    const lease=crypto.randomUUID(),next={...g,lease,lastReceipt:undefined,collectorNode:node?.id,collectorPolicy:control.version,
      collectorPolicyRevision:revisions.master,collectorDevicePolicyRevision:revisions.device,collectorInventoryPolicyRevision:revisions.inventory,due:now+Math.max(30,row.interval_sec||60)};
    const updated=await db.prepare(`UPDATE settings SET value=? WHERE key=? AND value=? AND ${valid}${policyFence}${nodeFence}${inspectorRevisionFence}
      AND EXISTS(SELECT 1 FROM network_olt_switches d WHERE d.tenant_id=? AND d.id=? AND d.revision=? AND ${active} AND ${collectionEnabled}${ownership})`)
      .bind(JSON.stringify(next),row.key,row.value,registrationKey,regRaw,...policyArgs,...nodeArgs,...revisions.args,tenant,g.device,g.revision,...ownerArgs).run();
    return Response.json({task:updated.meta.changes?{device:g.device,lease,expires_ms:next.due*1000,...(g.access==="dst_nat"?{access:"dst_nat"}:{}),host:g.host,port:g.port,sysName:g.sysName,sysObject:g.sysObject,...(row.version==="3"?{version:"3",usm:secret.value}:{community:secret.value})}:null},{headers});
  }
  if(b.op!=="ack"||typeof b.device!=="string"||b.device.length>100||typeof b.lease!=="string"||!b.lease)return unavailable(400,"Invalid observation.");
  if(b.device.startsWith("router:"))return acknowledgeRouterInspector(env,routerContext,b);
  const key=keyFor(tenant,b.device),raw=await read(db,key),g:Grant|null=raw?JSON.parse(raw):null;
  if(!g||g.device!==b.device||g.tenant!==tenant||g.generation!==generation||g.due<=now)return unavailable(409,"Observation expired.");
  const duplicate=!g.lease&&g.lastReceipt?.lease===b.lease;
  if(!duplicate&&g.lease!==b.lease)return unavailable(409,"Observation expired.");
  // Bind both managed and unassigned OLT/Switch read leases to the exact policy
  // seen at claim time. Pre-upgrade unbound legacy leases expire safely.
  if((g.collectorNode??null)!==(node?.id??null)||g.collectorPolicy!==control.version||node&&selected?.selected_node_id!==node.id)
    return unavailable(409,"Collector assignment changed.");
  const revisions=await inspectorPolicyRevisions(db,g.device);
  if(g.collectorPolicyRevision!==revisions.master||g.collectorDevicePolicyRevision!==revisions.device||g.collectorInventoryPolicyRevision!==revisions.inventory)
    return unavailable(409,"Collection policy revision changed.");
  const ok=b.result==="read";
  if(ok?(b.sysName!==g.sysName||b.sysObject!==g.sysObject||!Number.isInteger(b.ticks)||Number(b.ticks)<0||Number(b.ticks)>4294967295):!failures.some(f=>f===b.result))return unavailable(400,"Invalid SNMP observation.");
  const receipt={lease:b.lease,result:String(b.result),...(ok?{ticks:Number(b.ticks)}:{})};
  // A lost HTTP response can be recovered within the original lease window.
  // Return only the exact prior result under the same current fences; do not
  // refresh readings, re-execute the probe, or write another receipt.
  if(duplicate){
    if(g.lastReceipt?.result!==receipt.result||g.lastReceipt?.ticks!==receipt.ticks)return unavailable(409,"Observation receipt differs.");
    const matched=await db.prepare(`SELECT 1 AS accepted FROM settings WHERE key=? AND value=? AND ${valid}${policyFence}${nodeFence}${inspectorRevisionFence}
      AND EXISTS(SELECT 1 FROM network_olt_switches d WHERE d.tenant_id=? AND d.id=? AND d.revision=? AND ${active} AND ${collectionEnabled}${ownership})`)
      .bind(key,raw,registrationKey,regRaw,...policyArgs,...nodeArgs,...revisions.args,tenant,g.device,g.revision,...ownerArgs).first<number>("accepted");
    if(matched!==1)return unavailable(409,"Collection configuration changed.");
    return Response.json({accepted:true},{headers});
  }
  const next={...g,lease:undefined,lastReceipt:receipt,lastResult:String(b.result),lastAttempt:now,...(g.probeId&&!g.completedAt?{completedAt:now,probeResult:String(b.result),probeTicks:ok?Number(b.ticks):undefined}:{}),...(ok?{lastRead:now}:{})};
  // Legacy and managed read leases share the same final collection-policy fence.
  // A paused device must not accept an in-flight observation on either path.
  const statements=[db.prepare(`UPDATE settings SET value=? WHERE key=? AND value=? AND ${valid}${policyFence}${nodeFence}${inspectorRevisionFence}
    AND EXISTS(SELECT 1 FROM network_olt_switches d WHERE d.tenant_id=? AND d.id=? AND d.revision=? AND ${active} AND ${collectionEnabled}${ownership})`)
    .bind(JSON.stringify(next),key,raw,registrationKey,regRaw,...policyArgs,...nodeArgs,...revisions.args,tenant,g.device,g.revision,...ownerArgs)];
  if(ok)statements.push(db.prepare(`UPDATE network_olt_switches AS d SET last_sample=?,uptime_text=?,oper_status='online'
    WHERE tenant_id=? AND id=? AND revision=? AND ${active} AND changes()=1 AND (last_sample IS NULL OR last_sample<=?)`)
    .bind(now,Math.floor(Number(b.ticks)/100)+" s",tenant,g.device,g.revision,now));
  if(!(await db.batch(statements))[0].meta.changes)return unavailable(409,"Collection configuration changed.");
  return Response.json({accepted:true},{headers});
}
