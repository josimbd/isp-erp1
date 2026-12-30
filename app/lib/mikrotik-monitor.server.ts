import type {CascadeEnv,Rest} from "./mikrotik-cascade.server";
import {directHealthStatement} from "./router-connection-evidence.server";
import {agentOnline,modesFor,routerFor,withRest,routerTransportTenant} from "./mikrotik-cascade.server";
import {decryptRouterPassword,encryptRouterPassword,routerEndpointHostValid} from "./mikrotik-credentials.server";
import {withNativeApi} from "./mikrotik-native.server";
import {orderedPaths,type SyncPolicy,type Transport} from "./mikrotik-workspace";

type SnmpProfile={endpoint:string;target:string;port:number;module:string;auth:string;identity:string;revision:number};
type Measurement={mode:Transport;identity?:string;version?:string;uptime?:string;cpu?:number;total?:number;free?:number;checkedAt:string;startedAt?:string};
const now=()=>new Date().toISOString();
function field(value:unknown,max:number){return typeof value==="string"&&value.trim()!==""&&value.length<=max&&!/[\u0000-\u001f\u007f]/.test(value)}
export async function snmpProfile(db:D1Database,tenant:string,id:number){
  return db.prepare("SELECT endpoint,target,port,module,auth,identity,revision FROM mikrotik_snmp_profiles WHERE tenant_id=? AND router_id=?")
    .bind(tenant,id).first<SnmpProfile>();
}
export async function saveSnmpProfile(env:CascadeEnv,tenant:string,id:number,actor:number,data:Record<string,unknown>){
  let endpoint:URL;
  try{endpoint=new URL(String(data.endpoint))}catch{throw new Response("Enter the exporter HTTPS endpoint.",{status:400})}
  const {target,port,module,auth,identity,token,revision}=data;
  if(endpoint.protocol!=="https:"||endpoint.username||endpoint.password||endpoint.search||endpoint.hash||!routerEndpointHostValid(endpoint.hostname)||
    !field(target,253)||!/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(target as string)||!Number.isSafeInteger(port)||Number(port)<1||Number(port)>65535||
    ![module,auth].every(x=>field(x,80)&&/^[a-zA-Z0-9_.-]+$/.test(x as string))||!field(identity,128)||
    !Number.isSafeInteger(revision)||Number(revision)<0||typeof token!=="string"||token.length>1024||/[\s\x00-\x1f]/.test(token)){
    throw Response.json({error:"Check the HTTPS exporter URL, target, port, module, auth profile and router identity."},{status:400});
  }
  const current=await snmpProfile(env.DB,tenant,id);
  if(!token && (!current||current.endpoint!==endpoint.href))throw Response.json({error:"Enter a dedicated exporter access token for this endpoint."},{status:400});
  const ciphertext=token?await encryptRouterPassword(token,env.NID_ENCRYPTION_KEY):null;
  const inputs=[endpoint.href,target,port,module,auth,identity,ciphertext];
  const write=revision===0?env.DB.prepare("INSERT OR IGNORE INTO mikrotik_snmp_profiles(tenant_id,router_id,endpoint,target,port,module,auth,identity,token_ciphertext,revision) VALUES(?,?,?,?,?,?,?,?,?,1)").bind(tenant,id,...inputs):
   env.DB.prepare("UPDATE mikrotik_snmp_profiles SET endpoint=?,target=?,port=?,module=?,auth=?,identity=?,token_ciphertext=coalesce(?,token_ciphertext),revision=revision+1 WHERE tenant_id=? AND router_id=? AND revision=?").bind(...inputs,tenant,id,revision);
  const [changed]=await env.DB.batch([write,env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) SELECT ?,'router.snmp.settings','network','router',? WHERE changes()=1").bind(actor,String(id))]);
  if(!changed.meta.changes)throw Response.json({error:"Exporter settings changed. Reload before saving."},{status:409});
}
export function readSnmpMetrics(text:string,identity:string){
  let matched=false,uptime:string|undefined,version:string|undefined;
  for(const line of text.split(/\r?\n/)){
    const m=/^(sysName|sysUpTime|sysUpTimeInstance|mtxrLicVersion)(?:\{([^\n]*)\})?\s+([\d.eE+-]+)(?:\s+\d+)?$/.exec(line);
    if(!m)continue;
    const label=/(?:^|,)(sysName|mtxrLicVersion)="((?:[^"\\]|\\.)*)"(?:,|$)/.exec(m[2]??"");
    if(m[1]==="sysName" && Number(m[3])===1 && label?.[1]==="sysName" && label[2]===identity)matched=true;
    if(m[1]==="mtxrLicVersion"&&Number(m[3])===1&&label?.[1]==="mtxrLicVersion")version=label[2].slice(0,80);
    if(m[1].startsWith("sysUpTime")&&Number.isFinite(Number(m[3]))&&Number(m[3])>=0)uptime=Math.floor(Number(m[3])/100)+" s";
  }
  if(!matched)throw Error("Configured SNMP sysName was not observed.");
  return {identity,uptime,version};
}
async function snmpMeasurement(env:CascadeEnv,tenant:string,id:number,timeout:number,parent?:AbortSignal):Promise<Measurement>{
  const row=await env.DB.prepare("SELECT endpoint,target,port,module,auth,identity,token_ciphertext FROM mikrotik_snmp_profiles WHERE tenant_id=? AND router_id=?").bind(tenant,id).first<SnmpProfile&{token_ciphertext:string}>();
  if(!row)throw Error("SNMP exporter is not configured.");
  const url=new URL(row.endpoint);
  url.searchParams.set("target",row.target+":"+row.port);url.searchParams.set("module",row.module);url.searchParams.set("auth",row.auth);
  const token=await decryptRouterPassword(row.token_ciphertext,env.NID_ENCRYPTION_KEY);
  const deadline=AbortSignal.timeout(timeout*1000);
  const res=await fetch(url,{method:"GET",redirect:"error",signal:parent?AbortSignal.any([parent,deadline]):deadline,headers:{Authorization:"Bearer "+token,Accept:"text/plain"}});
  if(!res.ok||!res.body)throw Error("Exporter did not return SNMP measurements.");
  const reader=res.body.getReader(),decoder=new TextDecoder();let bytes=0,body="";
  try{for(;;){const {value,done}=await reader.read();if(done)break;bytes+=value.length;if(bytes>1048576){await reader.cancel();throw Error("Use a smaller SNMP monitoring module.")}body+=decoder.decode(value,{stream:true})}}
  finally{reader.releaseLock()}
  return {mode:"snmp",...readSnmpMetrics(body+decoder.decode(),row.identity),checkedAt:now()};
}
const number=(v:unknown)=>v!==null&&v!==""&&Number.isFinite(Number(v))&&Number(v)>=0?Number(v):undefined;
export async function monitorPath(env:CascadeEnv,tenant:string,id:number,policy:SyncPolicy,key:Transport,signal?:AbortSignal):Promise<Measurement>{
  signal?.throwIfAborted();
  const startedAt=now();
  await routerTransportTenant(env,id,tenant);
  if(!policy.routes.some(m=>m.enabled&&m.key===key))throw Error("Mode disabled.");
  if(key==="snmp"){
    const timeout=await env.DB.prepare("SELECT timeout_seconds FROM erp_mikrotik_routers WHERE id=? AND is_active=1").bind(id).first<number>("timeout_seconds");
    if(!timeout||timeout<1||timeout>300)throw Error("Set a router timeout first.");
    return {...await snmpMeasurement(env,tenant,id,timeout,signal),startedAt};
  }
  const router=await routerFor(env.DB,id,tenant);if(!router)throw Error("Router unavailable.");
  if(key==="outbound_agent"){
    if(!agentOnline(router.agent_last_seen)||!router.agent_last_seen)throw Error("No current authenticated agent poll.");
    return {mode:key,checkedAt:router.agent_last_seen};
  }
  const get=async(call:Rest)=>{
    const rows=await call("/system/resource?.proplist=version,uptime,cpu-load,free-memory,total-memory"),names=await call("/system/identity?.proplist=name");
    const resource=Array.isArray(rows)?rows[0]:rows,name=(Array.isArray(names)?names[0]:names)?.name;
    if(typeof resource?.version!=="string"||typeof name!=="string")throw Error("Router identity and version were not confirmed.");
    return {mode:key,identity:name,version:resource.version,uptime:resource.uptime,cpu:number(resource["cpu-load"]),free:number(resource["free-memory"]),total:number(resource["total-memory"]),checkedAt:now(),startedAt};
  };
  if(key==="api"||key==="api_ssl"||key==="cf_direct")return withNativeApi(env,id,get,{mode:key,tenantId:tenant,verifyIdentity:true,signal});
  const mode=(await modesFor(env.DB,id,tenant)).find(m=>m.enabled&&m.mode_key===key);
  if(!mode)throw Error("Endpoint not configured.");
  return withRest(env,router,mode,get,tenant,{verifyIdentity:true,signal});
}
export async function monitorInPriorityOrder(env:CascadeEnv,tenant:string,id:number,policy:SyncPolicy){
  try{await routerTransportTenant(env,id,tenant)}catch{return null}
  const {guardedPoll}=await import("../../src/core/circuitBreaker");
  return guardedPoll(env.DB,tenant,id,async signal=>{
  for(const key of orderedPaths(policy,["api","api_ssl","cf_direct","direct_rest","outbound_agent","snmp","tunnel_rest"])){
    signal.throwIfAborted();
    const startedAt=now();
    let observation:Measurement;
    try{observation=await monitorPath(env,tenant,id,policy,key,signal)}catch{
      signal.throwIfAborted();
      if(key!=="outbound_agent"&&key!=="snmp"){
        // Invalidate this path only. Keep trying the remaining enabled paths.
        // Recheck ownership in the write since the device read was asynchronous.
        await directHealthStatement(env.DB,tenant,{routerId:id},key,{checkedAt:startedAt,status:"failed"}).run();
      }
      continue;
    }
    // Direct observations retain the beginning of the verified read so a
    // request started before a configuration change cannot certify the new one.
    // An Agent observation describes its already-authenticated earlier poll.
    signal.throwIfAborted();
    const evidence=key==="outbound_agent"?observation:{...observation,startedAt};
    await env.DB.prepare(`INSERT INTO mikrotik_sync_monitor(tenant_id,router_id,measurement)
      SELECT i.tenant_id,r.id,? FROM erp_mikrotik_routers r JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=?
      WHERE r.id=? AND r.is_active=1 AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>i.tenant_id)
      ON CONFLICT(tenant_id,router_id) DO UPDATE SET measurement=excluded.measurement
      WHERE julianday(coalesce(json_extract(excluded.measurement,'$.startedAt'),json_extract(excluded.measurement,'$.checkedAt')))
        >=julianday(coalesce(json_extract(mikrotik_sync_monitor.measurement,'$.startedAt'),json_extract(mikrotik_sync_monitor.measurement,'$.checkedAt')))`)
      .bind(JSON.stringify(evidence),tenant,id).run();
    return observation;
  }
  return null;
  },undefined,false,5_000);
}
