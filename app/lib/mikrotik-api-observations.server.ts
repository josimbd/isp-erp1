import type {AuthEnv} from "./auth.server";
import {routerTransportTenant,type CascadeEnv,type Rest} from "./mikrotik-cascade.server";
import {directSessionUptime,withDirectTransport,type DirectTransport} from "./mikrotik-direct-operations.server";
import {workspacePolicy} from "./mikrotik-workspace.server";
import {orderedPaths,type SyncPolicy} from "./mikrotik-workspace";

/** Explicit read-only API refresh. Only the saved enabled modes are attempted;
 * every adapter independently checks tenant ownership and credential scope. */
export async function readRouterApi<T>(env:AuthEnv&CascadeEnv,id:number,work:(call:Rest)=>Promise<T>,allowedTransports?:readonly DirectTransport[],signal?:AbortSignal,preview=false){
  signal?.throwIfAborted();
  const tenant=await routerTransportTenant(env,id),{policy}=await workspacePolicy(env.DB,tenant,id);
  if(!policy.pull)throw Error("Router-to-ERP sync is off.");
  const {guardedPoll}=await import("../../src/core/circuitBreaker");
  return guardedPoll(env.DB,tenant,id,async (signal)=>{
  for(const transport of orderedPaths(policy,["api","api_ssl","cf_direct","direct_rest","tunnel_rest"]).filter(path=>allowedTransports===undefined||allowedTransports.includes(path as DirectTransport))){
    signal?.throwIfAborted();
    try{return {value:await withDirectTransport(env,tenant,id,transport as DirectTransport,work,{signal}),transport};}
    catch{signal?.throwIfAborted();/* Read-only failure may try the next explicitly enabled mode. */}
  }
  throw Error("No enabled API route returned a verified current observation.");
  },signal,preview);
}

/** One requested interface observation for the short, operator-started preview.
 * The existing adapters enforce identity, current credentials and read-only
 * allowlists. No observation, health row or collector policy is written here. */
export async function readRouterTrafficPreview(env:AuthEnv&CascadeEnv,id:number,policy:SyncPolicy,operation:string,name:string|null,signal?:AbortSignal){
  const reject=(status:number,error:string):never=>{throw Response.json({error},{status,headers:{"Cache-Control":"private, no-store"}});};
  if(operation!=="interfaces"&&operation!=="sample")return reject(400,"Invalid live traffic request.");
  const validName=(value:unknown):value is string=>typeof value==="string"&&value.trim().length>0&&value.length<=128&&!/[\u0000-\u001f\u007f,]/.test(value)&&!/^(?:all|\*)$/i.test(value);
  if(operation==="sample"&&!validName(name))return reject(400,"Select one interface for live traffic.");
  const allowed=orderedPaths(policy,["api","api_ssl","cf_direct","direct_rest","tunnel_rest"]) as DirectTransport[];
  if(!policy.pull||!allowed.length)return reject(409,"Live preview requires an enabled API, API-SSL or HTTPS/REST route. Agent and SNMP reports keep their configured interval.");
  const read=await readRouterApi(env,id,async call=>{
    if(operation==="interfaces"){
      const rows:unknown=await call("/interface?.proplist=name,type,disabled,running");
      if(!Array.isArray(rows)||rows.length>50000)throw Error("Invalid interface response.");
      const seen=new Set<string>(),interfaces:{name:string;type:string;running:boolean}[]=[];
      for(const row of rows){
        // Dynamic subscriber interfaces are not useful in this router-level
        // chooser. Keep physical and configured virtual interfaces bounded.
        if(row&&String(row.type).toLowerCase()==="pppoe-in")continue;
        if(!row||!validName(row.name)||seen.has(row.name))throw Error("Invalid interface identity.");
        seen.add(row.name);
        interfaces.push({name:row.name,type:typeof row.type==="string"?row.type.slice(0,64):"unknown",running:String(row.disabled).toLowerCase()!=="true"&&String(row.running).toLowerCase()==="true"});
      }
      return {interfaces:interfaces.slice(0,256),truncated:interfaces.length>256};
    }
    const rows:unknown=await call("/interface/monitor-traffic?interface="+encodeURIComponent(name!)+"&once=true");
    if(!Array.isArray(rows)||rows.length!==1||rows[0]?.name!==name)throw Error("Ambiguous interface sample.");
    const rate=(value:unknown)=>typeof value==="number"||typeof value==="string"&&/^\d+(?:\.\d+)?$/.test(value)?Number(value):NaN;
    const rx=rate(rows[0]["rx-bits-per-second"]),tx=rate(rows[0]["tx-bits-per-second"]);
    if(!Number.isFinite(rx)||!Number.isFinite(tx)||rx<0||tx<0)throw Error("Invalid interface traffic sample.");
    return {interface:name!,traffic:{rx_bps:rx,tx_bps:tx,observed_at:new Date().toISOString()}};
  },allowed,signal,true).catch(()=>reject(502,"No enabled API route returned a verified live interface reading. Check the connection and router read permissions."));
  return {success:true,routerId:id,transport:read.transport,...read.value};
}

export type ApiSessionObservation={
  online:boolean;sessionId:string|null;onlineSince:string|null;observedAt:string;
};
/** Presence establishes Online, but only one unambiguous current session with
 * a valid RouterOS uptime establishes the green timer's start time. */
export function apiSessionObservations(rows:unknown,observedMs:number){
  if(!Array.isArray(rows)||rows.length>50000||!Number.isFinite(observedMs)||observedMs<=0)
    throw Error("Invalid current PPPoE observation.");
  const observedAt=new Date(observedMs).toISOString(),groups=new Map<string,Record<string,unknown>[]>();
  for(const row of rows){
    if(!row||typeof row!=="object"||Array.isArray(row)||typeof row.name!=="string"||!row.name||
      typeof row.service!=="string"||row.service!=="pppoe")throw Error("Incomplete PPPoE session response.");
    const current=groups.get(row.name)??[];current.push(row);groups.set(row.name,current);
  }
  return (username:string):ApiSessionObservation=>{
    const matches=groups.get(username);
    if(!matches)return {online:false,sessionId:null,onlineSince:null,observedAt};
    const row=matches.length===1?matches[0]:null;
    const seconds=row?directSessionUptime(row.uptime):null;
    const start=seconds===null?null:observedMs-seconds*1000;
    return {online:true,sessionId:row&&typeof row["session-id"]==="string"?row["session-id"]:null,
      onlineSince:start!==null&&start>0?new Date(start).toISOString():null,observedAt};
  };
}

export type ObservationRow={id:number;username:string;observation:ApiSessionObservation;revision?:string|null};
export type ScheduledFence={fingerprintSql:string;fingerprint:string;lease:string;startedAt:string};

type PrepareSessionWrite=(db:D1Database,tenant:string,routerId:number,rows:ObservationRow[],fence:ScheduledFence)=>D1PreparedStatement;

// Shared non-secret configuration fingerprint for scheduled router reads.
export function scheduledRouterFingerprintSql(configTime:string,effectiveInventoryCollectionSql:string){
 return `json_array(r.branch_id,r.pop_id,${configTime},r.host,r.port,r.username,r.connection_mode,
   (SELECT json_array(revision,config_json) FROM mikrotik_sync_policy WHERE tenant_id=i.tenant_id AND router_id=r.id),
   (SELECT revision FROM mikrotik_managed_routers WHERE tenant_id=i.tenant_id AND router_id=r.id),
   (SELECT json_array(revision,paused) FROM router_maintenance_policies WHERE tenant_id=i.tenant_id AND router_id=r.id),
   (${effectiveInventoryCollectionSql}),
   (SELECT json_group_array(json_array(mode_key,enabled,priority,endpoint_url,updated_at)) FROM
     (SELECT mode_key,enabled,priority,endpoint_url,updated_at FROM mikrotik_router_connection_modes WHERE router_id=r.id ORDER BY mode_key)))`;
}

const scheduledClientLimit=2500;
const scheduledBatchSize=100;
export async function syncScheduledApiSessions(env:AuthEnv&CascadeEnv,tenant:string,id:number,lease:string,prepareWrite:PrepareSessionWrite){
 const db=env.DB;
 await routerTransportTenant(env,id,tenant);
 const {routerEvidenceColumns}=await import("./router-connection-evidence.server");
 const {effectiveInventoryCollectionSql,parseCollection}=await import("./mikrotik-collection.server");
 const {agentOnline,routerFor}=await import("./mikrotik-cascade.server");
 const {validPolicy}=await import("./mikrotik-workspace");
 const {configTime}=await routerEvidenceColumns(db);
 const fingerprintSql=scheduledRouterFingerprintSql(configTime,effectiveInventoryCollectionSql);
 const snapshot=await db.prepare(`SELECT ${fingerprintSql} fingerprint,p.config_json policy,
   (${effectiveInventoryCollectionSql}) collection FROM erp_mikrotik_routers r
   JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=?
   JOIN mikrotik_sync_policy p ON p.tenant_id=i.tenant_id AND p.router_id=r.id
   JOIN mikrotik_sync_schedule s ON s.tenant_id=i.tenant_id AND s.router_id=r.id
   WHERE r.id=? AND r.is_active=1 AND s.lease_token=? AND s.next_due>unixepoch()
   AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>i.tenant_id)
   AND NOT EXISTS(SELECT 1 FROM router_maintenance_policies m WHERE m.router_id=r.id AND m.tenant_id=i.tenant_id AND m.paused=1)`)
   .bind(tenant,id,lease).first<{fingerprint:string;policy:string;collection:string|null}>();
 if(!snapshot||!parseCollection(snapshot.collection).monitoring)return {written:0,deferred:false};
 const policy:unknown=JSON.parse(snapshot.policy);
 if(!validPolicy(policy)||!policy.pull||!policy.interval)return {written:0,deferred:false};
 const router=await routerFor(db,id,tenant);
 if(!router)return {written:0,deferred:false};
 const paths=orderedPaths(policy,["api","api_ssl","cf_direct","direct_rest","tunnel_rest","outbound_agent"]);
 const agentIndex=paths.indexOf("outbound_agent");
 const allowed=(agentIndex>=0&&agentOnline(router.agent_last_seen)?paths.slice(0,agentIndex):paths)
   .filter(path=>path!=="outbound_agent") as DirectTransport[];
 if(!allowed.length)return {written:0,deferred:false};
 // Read the authorized mapping before the remote I/O, oldest first. A
 // bounded page rotates by last_checked_at instead of starving larger routers.
 const clients=(await db.prepare(`SELECT c.id,trim(c.username) username,c.updated_at revision
   FROM customers c LEFT JOIN packages p ON p.id=c.package_id
   LEFT JOIN customer_connection_state cs ON cs.customer_id=c.id
   WHERE coalesce(c.mikrotik_router_id,p.mikrotik_router_id)=?
   AND c.archived_at IS NULL AND lower(trim(c.protocol_type))='pppoe'
   AND length(trim(c.username)) BETWEEN 1 AND 255
   ORDER BY coalesce(julianday(cs.last_checked_at),0),c.id LIMIT ?`)
   .bind(id,scheduledClientLimit+1).all<{id:number;username:string;revision:string|null}>()).results;
 if(!clients.length)return {written:0,deferred:false};
 // The adapters require authenticated identity and a completed response.
 // Validate inside the fallback callback; a malformed list can never turn
 // missing customers into Offline observations.
 const {value:sample}=await readRouterApi(env,id,async call=>{
   const started=Date.now();
   const rows:unknown=await call("/ppp/active?.proplist=name,service,session-id,uptime&service=pppoe");
   const observed=Date.now();
   if(observed-started>60_000||observed<started)throw Error("Stale PPPoE session read.");
   const observe=apiSessionObservations(rows,observed);
   if(!Array.isArray(rows)||rows.some(row=>row.name.length>255||
     typeof row["session-id"]==="string"&&row["session-id"].length>255))throw Error("Oversized PPPoE session identifier.");
   return {observe,started,observed};
 },allowed);
 if(Date.now()-sample.started>90_000)return {written:0,deferred:false};
 const fence={fingerprintSql,fingerprint:snapshot.fingerprint,lease,startedAt:new Date(sample.started).toISOString()};
 const observations=clients.slice(0,scheduledClientLimit).map(client=>({...client,observation:sample.observe(client.username)}));
 const statements:D1PreparedStatement[]=[];
 const append=(part:ObservationRow[])=>{
   // Keep typical batches at 100 rows and split large UTF-8 identifiers.
   if(part.length>1&&new TextEncoder().encode(JSON.stringify(part)).byteLength>60_000){
     const middle=Math.floor(part.length/2);append(part.slice(0,middle));append(part.slice(middle));return;
   }
   statements.push(prepareWrite(db,tenant,id,part,fence));
 };
 for(let i=0;i<observations.length;i+=scheduledBatchSize)append(observations.slice(i,i+scheduledBatchSize));
 // D1 batch is atomic; each statement has the same lease and configuration fence.
 const results=await db.batch(statements);
 return {written:results.reduce((total,result)=>total+Number(result.meta.changes??0),0),deferred:clients.length>scheduledClientLimit};
}
