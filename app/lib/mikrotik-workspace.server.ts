import type { CollectorTelemetryEnv } from "./collector-telemetry.server";
import {subscriberCounts,routerTimestamp} from "./router-card";
import {neighborFields,parseNeighbors} from "./mikrotik-neighbors";
import {withNativeApi} from "./mikrotik-native.server";
import {installationTenant} from "./installation-identity.server";
import {type AuthEnv,type StaffSession,hasPermission} from "./auth.server";
import {hardwareAccess} from "./hardware-permissions.server";
import {hardwareAllowed} from "./hardware-permissions";
import {legacyPolicy,orderedPaths,validPolicy,type SyncPolicy,type WorkspaceTab} from "./mikrotik-workspace";
import {exposedModes,modesFor,routerFor,withRest,type Rest,type CascadeEnv} from "./mikrotik-cascade.server";
import {routerMaintenance} from "./router-maintenance.server";
import {routerCollection,parseCollection,effectiveInventoryCollectionSql} from "./mikrotik-collection.server";
import {mikrotikOperationSchema} from "./mikrotik-agent-operations-schema.server";

export const unavailable=(status:number,message:string):never=>{throw Response.json({error:message},{status,headers:{"Cache-Control":"private, no-store"}})};
export async function tenantForWorkspace(env: AuthEnv) {
  const tenant=await installationTenant(env);
  const read=()=>env.DB.prepare("SELECT tenant_id FROM reseller_wallet_installation WHERE singleton=1").first<{tenant_id:string}>();
  let owner=await read();
  if(!owner){
    await env.DB.prepare("INSERT OR IGNORE INTO reseller_wallet_installation(singleton,tenant_id) VALUES(1,?)").bind(tenant).run();
    owner=await read();
  }
  if(owner?.tenant_id!==tenant)return unavailable(403,"Installation mismatch.");
  return tenant;
}
export async function routerAccess(env:AuthEnv,actor:StaffSession,id:number,write=false) {
  if(!await import("./enterprise-controls.server").then(m=>m.featureEnabled(env,"mikrotik_workspace")))return unavailable(404,"Router workspace unavailable.");
  const tenant=await tenantForWorkspace(env);
  const router=await env.DB.prepare("SELECT id,branch_id,pop_id FROM erp_mikrotik_routers r WHERE id=? AND is_active=1 AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>?)").bind(id,tenant)
    .first<{id:number;branch_id:number|null;pop_id:number|null}>();
  const access=await hardwareAccess(env.DB,actor);
  if(!router || !hardwareAllowed(access,write?"mikrotik.edit":"mikrotik.view",router.branch_id,router.pop_id) ||
    (!access.head && !hasPermission(actor,write?"network.mikrotik.manage":"network.mikrotik.view"))) return unavailable(403,"Router outside your permissions.");
  const mayWrite=access.head||!!await env.DB.prepare(`SELECT 1 FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND (pop_id IS NULL OR pop_id IS ?)
    AND access_level IN ('write','full') UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=? AND pop_id=? AND ? IS NULL LIMIT 1`)
    .bind(actor.staffId,router.branch_id,router.pop_id,actor.staffId,router.pop_id,router.branch_id).first();
  if(write&&!mayWrite)return unavailable(403,"Write access to this location is required.");
  return {tenant,router,access,mayWrite};
}
export async function storedPolicy(db:D1Database,tenant:string,id:number) {
  const row=await db.prepare("SELECT config_json,revision FROM mikrotik_sync_policy WHERE tenant_id=? AND router_id=?")
    .bind(tenant,id).first<{config_json:string;revision:number}>();
  if(!row)return null;
  const policy:unknown=JSON.parse(row.config_json);
  if(!validPolicy(policy))return unavailable(409,"Invalid router policy. Restore its saved settings.");
  return {policy,revision:row.revision};
}
// Before this additive migration, existing service control continues to use its legacy transports.
export async function optionalDispatchPolicy(env:AuthEnv,id:number){
  try{
    const exists=await env.DB.prepare("SELECT 1 FROM mikrotik_sync_policy WHERE router_id=? AND tenant_id=?").bind(id,(await import("./payment-tenant-policy.server")).paymentPortalTenant(env)??"").first();
    return exists?await storedPolicy(env.DB,await tenantForWorkspace(env),id):null;
  }catch(e){
    if(e instanceof Error&&/no such table: (?:main\.)?mikrotik_sync_policy\b/i.test(e.message))return null;
    throw e;
  }
}
export async function workspacePolicy(db:D1Database,tenant:string,id:number) {
  const [saved,router,routes]=await Promise.all([storedPolicy(db,tenant,id),routerFor(db,id,tenant),modesFor(db,id,tenant)]);
  if(!router)return unavailable(403,"Router unavailable.");
  const legacy=exposedModes(routes,router);
  const nativeMode=router.connection_mode==="direct_api"?"api":["direct_api_ssl","api_ssl"].includes(router.connection_mode)?"api_ssl":false;
  return {policy:saved?.policy??legacyPolicy(legacy,nativeMode),revision:saved?.revision??0,legacy};
}
export async function saveWorkspacePolicy(db:D1Database,tenant:string,router:number,actor:number,revision:number,policy:SyncPolicy) {
  if(!validPolicy(policy)||!Number.isSafeInteger(revision)||revision<0)return unavailable(400,"Invalid router settings.");
  const data=JSON.stringify(policy);
  const write=revision===0?db.prepare("INSERT OR IGNORE INTO mikrotik_sync_policy(tenant_id,router_id,revision,config_json) VALUES(?,?,1,?)").bind(tenant,router,data):
    db.prepare("UPDATE mikrotik_sync_policy SET revision=revision+1,config_json=? WHERE tenant_id=? AND router_id=? AND revision=?").bind(data,tenant,router,revision);
  const legacyModes=policy.routes.filter(r=>["direct_rest","tunnel_rest","outbound_agent"].includes(r.key));
  const result=await db.batch([
    write,
    db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'router.sync-policy','network','router',?,? WHERE changes()=1").bind(actor,String(router),data),
    ...legacyModes.map((m,index)=>db.prepare(`INSERT INTO mikrotik_router_connection_modes(router_id,mode_key,priority,enabled)
      SELECT ?,?,?,? WHERE changes()=1 ON CONFLICT(router_id,mode_key) DO UPDATE SET priority=excluded.priority,enabled=excluded.enabled,
      is_active_route=CASE WHEN excluded.enabled=0 THEN 0 ELSE is_active_route END,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
      .bind(router,m.key,index+1,Number(m.enabled)))
  ]);
  if(!result[0].meta.changes)return unavailable(409,"Router settings changed. Reload before saving.");
}
export type InventoryKind="pppoe"|"hotspot"|"profile"|"pool"|"queue";
const records:Record<InventoryKind,string>={
  pppoe:"/ppp/secret?.proplist=name,profile,disabled,service",hotspot:"/ip/hotspot/user?.proplist=name,profile,disabled",
  profile:"/ppp/profile?.proplist=name",pool:"/ip/pool?.proplist=name",queue:"/queue/simple?.proplist=name",
};
type InventoryObject={kind:InventoryKind;name:string;profile:string|null;disabled:number|null};
/** A complete, bounded agent inventory shares the existing discovery snapshot.
 * Omitted, failed or partial kinds must never advance its shared generation. */
export async function recordMikrotikAgentInventory(db:D1Database,tenant:string,id:number,input:unknown){
  if(!input||typeof input!=="object"||Array.isArray(input))return {accepted:false};
  if(new TextEncoder().encode(JSON.stringify(input)).byteLength>60000)return {accepted:false};
  const value=input as Record<string,unknown>;
  if(value.version!==1||value.complete!==true)return {accepted:false};
  const objects:InventoryObject[]=[],seen=new Set<string>();
  for(const kind of Object.keys(records) as InventoryKind[]){
    const rows=value[kind];if(!Array.isArray(rows)||rows.length>500)return {accepted:false};
    for(const raw of rows){
      if(!raw||typeof raw!=="object"||Array.isArray(raw))return {accepted:false};
      const row=raw as Record<string,unknown>;
      if(typeof row.name!=="string"||!row.name.trim()||row.name.length>255||/[\u0000-\u001f]/.test(row.name))return {accepted:false};
      if(kind==="pppoe"&&row.service!=="pppoe"&&row.service!=="any")return {accepted:false};
      if((kind==="pppoe"||kind==="hotspot")&&(typeof row.disabled!=="boolean"||typeof row.profile!=="string"||row.profile.length>128))return {accepted:false};
      const key=kind+"\0"+row.name;if(seen.has(key))return {accepted:false};seen.add(key);
      objects.push({kind,name:row.name,profile:kind==="pppoe"||kind==="hotspot"?String(row.profile):null,disabled:typeof row.disabled==="boolean"?Number(row.disabled):null});
    }
  }
  if(objects.length>2500)return {accepted:false};
  const collection=await db.prepare(`SELECT ${effectiveInventoryCollectionSql} AS value FROM erp_mikrotik_routers r WHERE r.id=? AND r.is_active=1`)
    .bind(id).first<{value:string|null}>();
  if(!collection||!parseCollection(collection.value).discovery)return {accepted:false,reason:"paused"};
  const previous=await db.prepare("SELECT generation,collected_at FROM mikrotik_sync_snapshots WHERE tenant_id=? AND router_id=?")
    .bind(tenant,id).first<{generation:string;collected_at:string}>();
  if(previous&&Date.parse(previous.collected_at.replace(" ","T")+"Z")>Date.now()-5*60*1000)return {accepted:false,reason:"not_due"};
  const generation=crypto.randomUUID();
  const statements=[db.prepare(`INSERT INTO mikrotik_sync_snapshots(tenant_id,router_id,generation,collected_at,transport)
    SELECT ?,?,?,datetime('now'),'outbound_agent' WHERE EXISTS(SELECT 1 FROM reseller_wallet_installation i JOIN erp_mikrotik_routers r ON r.id=?
      WHERE i.singleton=1 AND i.tenant_id=? AND r.is_active=1 AND (${effectiveInventoryCollectionSql}) IS ?
      AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>i.tenant_id))
    ON CONFLICT(tenant_id,router_id) DO UPDATE SET generation=excluded.generation,collected_at=excluded.collected_at,transport=excluded.transport WHERE generation=?`)
    .bind(tenant,id,generation,id,tenant,collection.value,previous?.generation??null)];
  for(let offset=0;offset<objects.length;offset+=100){
    statements.push(db.prepare(`INSERT INTO mikrotik_sync_objects(tenant_id,router_id,generation,kind,name,profile,disabled)
      SELECT s.tenant_id,s.router_id,s.generation,j.value->>'kind',j.value->>'name',j.value->>'profile',j.value->>'disabled'
      FROM mikrotik_sync_snapshots s,json_each(?) j WHERE s.tenant_id=? AND s.router_id=? AND s.generation=?
      ON CONFLICT(tenant_id,router_id,kind,name) DO UPDATE SET generation=excluded.generation,profile=excluded.profile,disabled=excluded.disabled`)
      .bind(JSON.stringify(objects.slice(offset,offset+100)),tenant,id,generation));
  }
  const [claim]=await db.batch(statements);
  return {accepted:Number(claim.meta.changes)===1,count:Number(claim.meta.changes)===1?objects.length:0};
}
export async function discoverRouter(env:AuthEnv & CascadeEnv & CollectorTelemetryEnv,tenant:string,id:number,policy:SyncPolicy) {
  // Preserve the SQL timestamp shape consumed by the frozen Agent inventory
  // deduplication reader, while retaining subsecond configuration ordering.
  const startedAt=new Date().toISOString().replace("T"," ").slice(0,-1);
  if(!policy.pull||!policy.tabs.includes("discovery")||!(await routerCollection(env.DB,"inventory",id)).discovery)return unavailable(403,"Router discovery is off.");
  if((await routerMaintenance(env.DB,id)).paused)return unavailable(409,"Router maintenance is enabled.");
  const router=await routerFor(env.DB,id,tenant);if(!router)return unavailable(409,"Router unavailable.");
  const {enterPoll,recordPoll,CircuitOpen}=await import("../../src/core/circuitBreaker");
  let probe:string;
  try{probe=await enterPoll(env.DB,tenant,"router",id)}
  catch(error){
    if(error instanceof CircuitOpen)return unavailable(503,"[CIRCUIT_OPEN]");
    throw error;
  }
  const [routes,previous]=await Promise.all([modesFor(env.DB,id,tenant),env.DB.prepare("SELECT generation FROM mikrotik_sync_snapshots WHERE tenant_id=? AND router_id=?").bind(tenant,id).first<{generation:string}>()]);
  for(const key of orderedPaths(policy,["api","api_ssl","cf_direct","direct_rest","tunnel_rest"])){
    const mode=routes.find(r=>r.mode_key===key);
    if(key!=="api"&&key!=="api_ssl"&&key!=="cf_direct"&&!mode?.enabled)continue;
    type ApiInventoryObject=Omit<InventoryObject,"kind">&{kind:InventoryKind|"interface"};
    let objects:ApiInventoryObject[];
    let sessions:unknown=null;
    let neighbors:ReturnType<typeof parseNeighbors>|null=null;
    const startedAt=new Date().toISOString().replace("T"," ").slice(0,-1);
    try{
      const collect=async(call:Rest)=>{
        const out:ApiInventoryObject[]=[],seen=new Set<string>();
        // API-only inventory adds interfaces without changing the frozen Agent
        // kinds or its complete-snapshot input contract.
        const apiRecords={...records,interface:"/interface?.proplist=name,disabled"};
        for(const [kind,path] of Object.entries(apiRecords) as [InventoryKind|"interface",string][]){
          const rows:unknown=await call(path);
          if(!Array.isArray(rows)||rows.length>50000)throw Error("Invalid RouterOS inventory.");
          for(const row of rows){
            if(typeof row?.name!=="string"||!row.name.trim()||row.name.length>255||/[\u0000-\u001f\u007f]/.test(row.name))throw Error("Invalid router identifier.");
            if(kind==="pppoe" && !["pppoe","any"].includes(row.service))continue;
            const itemKey=kind+"\0"+row.name;
            if(seen.has(itemKey)||out.length>=50000)throw Error("Invalid or oversized RouterOS inventory.");
            seen.add(itemKey);
            out.push({kind,name:row.name,profile:typeof row.profile==="string"?row.profile:null,
              disabled:[true,"true","yes"].includes(row.disabled)?1:[false,"false","no"].includes(row.disabled)?0:null});
          }
        }
        if(policy.metrics.includes("active")){
          try{sessions=await call("/ppp/active?.proplist=name,service&service=pppoe")}catch{sessions=null}
        }
        if(policy.neighbors!==false){
          try{neighbors=parseNeighbors(await call("/ip/neighbor?.proplist="+neighborFields.join(",")))}catch{neighbors=null}
        }
        return out;
      };
      objects=key==="api"||key==="api_ssl"||key==="cf_direct"?await withNativeApi(env,id,collect,{mode:key,tenantId:tenant,verifyIdentity:true}):await withRest(env,router,mode!,collect,tenant,{verifyIdentity:true});
    }catch{continue}
    await recordPoll(env.DB,tenant,"router",id,true,probe);
    const generation=crypto.randomUUID();
    const statements=[env.DB.prepare(`INSERT INTO mikrotik_sync_snapshots(tenant_id,router_id,generation,collected_at,transport)
      SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM reseller_wallet_installation i JOIN erp_mikrotik_routers r
        ON r.id=? AND r.is_active=1 WHERE i.singleton=1 AND i.tenant_id=?
        AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>i.tenant_id))
      ON CONFLICT(tenant_id,router_id) DO UPDATE SET generation=excluded.generation,
      collected_at=excluded.collected_at,transport=excluded.transport WHERE generation=?`).bind(tenant,id,generation,startedAt,key,id,tenant,previous?.generation??null)];
    const counts=subscriberCounts(objects.filter(o=>o.kind==="pppoe"),sessions);
    if(!env.COLLECTOR_TELEMETRY_MODE)statements.push(env.DB.prepare(`INSERT INTO mikrotik_pppoe_card_samples(tenant_id,router_id,generation,total,online,offline,disabled)
      SELECT tenant_id,router_id,generation,?,?,?,? FROM mikrotik_sync_snapshots WHERE tenant_id=? AND router_id=? AND generation=?
      ON CONFLICT(tenant_id,router_id) DO UPDATE SET generation=excluded.generation,total=excluded.total,online=excluded.online,offline=excluded.offline,disabled=excluded.disabled`)
      .bind(counts.total,counts.online,counts.offline,counts.disabled,tenant,id,generation));
    for(let offset=0;offset<objects.length;offset+=100){
      const part=JSON.stringify(objects.slice(offset,offset+100));
      statements.push(env.DB.prepare(`INSERT INTO mikrotik_sync_objects(tenant_id,router_id,generation,kind,name,profile,disabled)
        SELECT s.tenant_id,s.router_id,s.generation,j.value->>'kind',j.value->>'name',j.value->>'profile',j.value->>'disabled'
        FROM mikrotik_sync_snapshots s,json_each(?) j WHERE s.tenant_id=? AND s.router_id=? AND s.generation=?
        ON CONFLICT(tenant_id,router_id,kind,name) DO UPDATE SET generation=excluded.generation,profile=excluded.profile,disabled=excluded.disabled`).bind(part,tenant,id,generation));
    }
    if(policy.neighbors!==false){
      const observed=neighbors as ReturnType<typeof parseNeighbors>|null;
      statements.push(env.DB.prepare(`INSERT INTO mikrotik_neighbor_state(tenant_id,router_id,generation,observed_at,last_attempt,available)
        SELECT tenant_id,router_id,CASE WHEN ? THEN generation END,CASE WHEN ? THEN collected_at END,collected_at,?
        FROM mikrotik_sync_snapshots WHERE tenant_id=? AND router_id=? AND generation=?
        ON CONFLICT(tenant_id,router_id) DO UPDATE SET generation=coalesce(excluded.generation,generation),
        observed_at=coalesce(excluded.observed_at,observed_at),last_attempt=excluded.last_attempt,available=excluded.available`)
        .bind(Number(observed!==null),Number(observed!==null),Number(observed!==null),tenant,id,generation));
      if(observed){
        for(let i=0;i<observed.length;i+=100){
          statements.push(env.DB.prepare(`INSERT INTO mikrotik_neighbors(tenant_id,router_id,generation,link_key,details)
            SELECT s.tenant_id,s.router_id,s.generation,j.value->>'key',j.value FROM mikrotik_neighbor_state s,json_each(?) j
            WHERE s.tenant_id=? AND s.router_id=? AND s.generation=?
            ON CONFLICT(tenant_id,router_id,link_key) DO UPDATE SET generation=excluded.generation,details=excluded.details`)
            .bind(JSON.stringify(observed.slice(i,i+100)),tenant,id,generation));
        }
        statements.push(env.DB.prepare(`DELETE FROM mikrotik_neighbors WHERE tenant_id=? AND router_id=? AND generation<>?
          AND EXISTS(SELECT 1 FROM mikrotik_neighbor_state WHERE tenant_id=? AND router_id=? AND generation=?)`).bind(tenant,id,generation,tenant,id,generation));
      }
    }
    const [claim]=await env.DB.batch(statements);
    if(env.COLLECTOR_TELEMETRY_MODE&&Number(claim.meta.changes)===1){
      const {storeCollectorSample}=await import("./collector-telemetry.server");
      await storeCollectorSample(env,"pppoe_card","router:"+id,generation,{
        generation,...counts,source_timestamp:startedAt,
      });
    }
    if(!claim.meta.changes)return unavailable(409,"Another discovery finished first. Refresh the inventory.");
    return {count:objects.length,pppoe_count:counts.total,transport:key};
  }
  await recordPoll(env.DB,tenant,"router",id,false,probe);
  return unavailable(409,"No enabled discovery transport returned a complete inventory.");
}
export async function readNeighbors(db:D1Database,tenant:string,id:number,page:number,agent=false) {
  const state=await db.prepare("SELECT observed_at,last_attempt,available FROM mikrotik_neighbor_state WHERE tenant_id=? AND router_id=?").bind(tenant,id).first<{observed_at:string|null;last_attempt:string;available:number}>();
  if(agent&&!state?.observed_at){
    const receipt=await db.prepare("SELECT r.last_received_at FROM network_discovery_receipts r JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=? WHERE r.router_id=?").bind(tenant,id).first<string>("last_received_at");
    if(receipt){
      const observed=await db.prepare("SELECT identity,local_interface AS interface,management_ip AS address,mac_address AS [mac-address],platform,last_seen_at FROM network_discovery_candidates WHERE router_id=? AND source='lldp_mndp' AND ignored_at IS NULL AND EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?) ORDER BY neighbor_key LIMIT 251 OFFSET ?").bind(id,tenant,page*250).all();
      return {agent:true,state:{observed_at:receipt,last_attempt:receipt,available:1},rows:observed.results.slice(0,250).flatMap(item=>parseNeighbors([item]).map(n=>({...n,seen:String(item.last_seen_at)}))),hasMore:observed.results.length>250};
    }
  }
  const rows=await db.prepare("SELECT n.details FROM mikrotik_neighbors n JOIN mikrotik_neighbor_state s USING(tenant_id,router_id,generation) WHERE n.tenant_id=? AND n.router_id=? ORDER BY n.link_key LIMIT 251 OFFSET ?").bind(tenant,id,page*250).all<{details:string}>();
  return {state,rows:rows.results.slice(0,250).map(r=>JSON.parse(r.details) as ReturnType<typeof parseNeighbors>[number]),hasMore:rows.results.length>250};
}
export function requireTab(policy:SyncPolicy,tab:WorkspaceTab) {
  if(!policy.tabs.includes(tab))return unavailable(403,"This workspace tab is off.");
}
export const currentObjects="mikrotik_sync_objects o JOIN mikrotik_sync_snapshots s USING(tenant_id,router_id,generation)";
export const clientRouter="COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)";
export async function workspaceRows(db:D1Database,tenant:string,id:number,tab:WorkspaceTab,head:boolean,page=0,showSecrets=false,receiver?:CollectorTelemetryEnv) {
  if(!Number.isSafeInteger(page)||page<0||page>1000000)return unavailable(400,"Invalid page.");
  const owners="JOIN erp_mikrotik_routers r ON r.id=? JOIN reseller_wallet_installation i ON i.tenant_id=?";
  const scoped="(?=1 OR (c.branch_id IS r.branch_id AND (r.pop_id IS NULL OR c.pop_id IS r.pop_id)))";
  if(tab==="queue")return (await db.prepare(`SELECT q.id,q.operation AS name,q.status,q.attempt_count,q.requested_at,q.last_error
    FROM mikrotik_task_queue q JOIN customers c ON c.id=q.customer_id ${owners}
    WHERE q.tenant_id=i.tenant_id AND q.router_id=r.id AND ${scoped} ORDER BY q.id DESC LIMIT 251 OFFSET ?`).bind(id,tenant,Number(head),page*250).all()).results;
  if(tab==="clients"){
    const operations=await mikrotikOperationSchema(db);
    const session=`FROM customer_connection_state observed JOIN mikrotik_agent_session_observations session ON session.customer_id=observed.customer_id
      WHERE observed.customer_id=c.id AND observed.connection_status='online' AND observed.last_checked_at>=datetime('now','-120 seconds')
      AND session.tenant_id=i.tenant_id AND session.router_id=r.id AND session.username=lower(trim(c.username)) AND session.session_id=observed.last_session_id
      AND session.active=1 AND session.uptime_seconds>=3 AND session.observed_at_ms>=unixepoch()*1000-120000`;
    const extra=operations?`,coalesce((SELECT version FROM customer_connection_control WHERE customer_id=c.id),0) control_version,
      ${receiver?`NULL session_id,NULL session_incarnation,NULL session_seen_at`:`(SELECT session.session_id ${session}) session_id,
      (SELECT session.incarnation ${session}) session_incarnation,(SELECT observed.last_checked_at ${session}) session_seen_at`},
      (SELECT m.caller_id FROM mikrotik_agent_command_metadata m JOIN mikrotik_agent_commands q ON q.id=m.command_id
        WHERE m.tenant_id=i.tenant_id AND m.router_id=r.id AND m.customer_id=c.id AND m.username=trim(c.username) AND m.kind='caller_id' AND m.outcome='verified' AND q.status='completed' ORDER BY m.command_id DESC LIMIT 1) caller_id,
      (SELECT json_object('kind',m.kind,'status',q.status,'outcome',m.outcome,'requested_at',q.requested_at,'last_error',q.last_error)
        FROM mikrotik_agent_command_metadata m JOIN mikrotik_agent_commands q ON q.id=m.command_id WHERE m.tenant_id=i.tenant_id AND m.router_id=r.id AND m.customer_id=c.id ORDER BY m.command_id DESC LIMIT 1) agent_operation_json`:"";
    const rows=(await db.prepare(`SELECT c.id,c.username AS name,lower(trim(c.protocol_type)) AS kind,c.status${extra}
      FROM customers c LEFT JOIN packages p ON p.id=c.package_id ${owners} WHERE ${clientRouter}=r.id AND c.archived_at IS NULL AND ${scoped} ORDER BY c.username,c.id LIMIT 251 OFFSET ?`).bind(id,tenant,Number(head),page*250).all<Record<string,unknown>>()).results;
    if(receiver&&operations){
      try{
        const {collectorSessionGeneration,readCollectorCustomerSessions}=await import("./collector-telemetry.server");
        const generation=await collectorSessionGeneration(receiver,tenant,id);
        if(generation?.published_generation){
          const sessions=await readCollectorCustomerSessions(receiver,id,generation.published_generation,rows.map(row=>Number(row.id)));
          const byCustomer=new Map(sessions.map(session=>[session.customer,session]));
          for(const row of rows){
            const item=byCustomer.get(Number(row.id));
            if(row.kind==="pppoe"&&item&&item.username===String(row.name).trim().toLowerCase()&&
              item.observed_at_ms===generation.published_at_ms){
              Object.assign(row,{session_id:item.session_id,session_incarnation:item.incarnation,
                session_seen_at:new Date(item.observed_at_ms).toISOString()});
            }
          }
        }
      }catch{/* Missing receiver evidence leaves session actions unavailable. */}
    }
    return rows.map(({agent_operation_json,...row})=>({...row,...(agent_operation_json?{agent_operation:JSON.parse(String(agent_operation_json))}:{})}));
  }
  if(tab==="unmapped")return (await db.prepare(`SELECT o.kind,o.name,o.profile,o.disabled FROM ${currentObjects}
    WHERE o.tenant_id=? AND o.router_id=? AND o.kind IN ('pppoe','hotspot') AND NOT EXISTS
    (SELECT 1 FROM customers c WHERE c.archived_at IS NULL AND lower(trim(c.username))=lower(trim(o.name)))
    ORDER BY o.name,o.kind LIMIT 251 OFFSET ?`).bind(tenant,id,page*250).all()).results;
  if(tab==="discovery")return (await db.prepare(`WITH profiles AS (
    SELECT o.tenant_id,o.router_id,o.kind,o.name FROM ${currentObjects}
    WHERE o.tenant_id=? AND o.router_id=? AND (o.kind IN ('profile','pool','queue','interface') OR (?=1 AND o.kind='pppoe'))
    UNION SELECT o.tenant_id,o.router_id,'hotspot_profile',o.profile FROM ${currentObjects}
    WHERE o.tenant_id=? AND o.router_id=? AND o.kind='hotspot' AND trim(coalesce(o.profile,''))<>'')
    SELECT o.kind,o.name,p.name AS package_name,m.package_id FROM profiles o
    LEFT JOIN mikrotik_sync_mappings m USING(tenant_id,router_id,kind,name) LEFT JOIN packages p ON p.id=m.package_id
    ORDER BY o.kind,o.name LIMIT 251 OFFSET ?`).bind(tenant,id,Number(showSecrets),tenant,id,page*250).all()).results;
  return [];
}

/** A page belongs to one completed inventory generation. A replacement between
 * requests or during a read must restart pagination, never mix generations. */
export async function workspacePage(db:D1Database,tenant:string,id:number,tab:WorkspaceTab,head:boolean,page=0,showSecrets=false,expectedGeneration?:string|null,receiver?:CollectorTelemetryEnv){
  if(!Number.isSafeInteger(page)||page<0||page>1000000)return unavailable(400,"Invalid page.");
  if(expectedGeneration!==undefined&&expectedGeneration!==null&&
    (typeof expectedGeneration!=="string"||!expectedGeneration||expectedGeneration.length>128||/[\u0000-\u001f]/.test(expectedGeneration)))return unavailable(400,"Invalid inventory generation.");
  if(tab!=="discovery"&&tab!=="unmapped")return {rows:await workspaceRows(db,tenant,id,tab,head,page,showSecrets,receiver)};
  const generation=()=>db.prepare("SELECT generation FROM mikrotik_sync_snapshots WHERE tenant_id=? AND router_id=?").bind(tenant,id).first<string>("generation");
  const before=await generation();
  if(expectedGeneration!==undefined&&before!==expectedGeneration)return {rows:[],inventoryGeneration:before,inventoryChanged:true};
  const rows=await workspaceRows(db,tenant,id,tab,head,page,showSecrets);
  const after=await generation();
  return before===after?{rows,inventoryGeneration:before,inventoryChanged:false}:{rows:[],inventoryGeneration:after,inventoryChanged:true};
}


// Monitoring has a one-minute Worker wakeup. Keep expensive inventory/profile
// reads bounded independently, and retain the existing per-router lease.
const SCHEDULED_INVENTORY_MIN_AGE_MS=300000;
const SCHEDULED_REMOTE_MIN_SECONDS=30;
function scheduledCacheDue(value:string|null|undefined,now=Date.now()){
  const time=routerTimestamp(value);
  return !Number.isFinite(time)||time>now||now-time>=SCHEDULED_INVENTORY_MIN_AGE_MS;
}
type ObserveDueSessions=(env:AuthEnv & CascadeEnv,tenant:string,id:number,lease:string)=>Promise<unknown>;
export async function runDueDiscovery(env:AuthEnv & CascadeEnv,observeSessions:ObserveDueSessions,onlyRouter:number|null=null) {
  if(!await import("./enterprise-controls.server").then(m=>m.featureEnabled(env,"mikrotik_workspace")))return;
  const tenant=await tenantForWorkspace(env);
  const due=await env.DB.prepare(`SELECT p.router_id,p.config_json,p.revision,r.branch_id,r.pop_id FROM mikrotik_sync_policy p
    JOIN erp_mikrotik_routers r ON r.id=p.router_id AND r.is_active=1
    LEFT JOIN mikrotik_sync_schedule d ON d.tenant_id=p.tenant_id AND d.router_id=p.router_id
    WHERE p.tenant_id=? AND (? IS NULL OR p.router_id=?) AND json_extract(p.config_json,'$.pull')=1
    AND json_extract(p.config_json,'$.interval')>0 AND coalesce(d.next_due,0)<=unixepoch()
    ORDER BY coalesce(d.next_due,0),p.router_id LIMIT 5`).bind(tenant,onlyRouter,onlyRouter).all<{router_id:number;config_json:string;revision:number;branch_id:number|null;pop_id:number|null}>();
  for(const row of due.results){
    const policy:unknown=JSON.parse(row.config_json);if(!validPolicy(policy)||!policy.interval)continue;
    const lease=crypto.randomUUID(),id=row.router_id;
    const direct=orderedPaths(policy,["api","api_ssl","cf_direct","direct_rest","tunnel_rest"]).length>0;
    const remote=policy.routes.some(route=>route.enabled&&route.key!=="outbound_agent");
    const interval=remote?Math.max(policy.interval,SCHEDULED_REMOTE_MIN_SECONDS):policy.interval;
    const started=Math.floor(Date.now()/1000);
    const take=await env.DB.prepare(`INSERT INTO mikrotik_sync_schedule VALUES(?,?,unixepoch()+?,?)
      ON CONFLICT(tenant_id,router_id) DO UPDATE SET next_due=excluded.next_due,lease_token=excluded.lease_token
      WHERE next_due<=unixepoch()`).bind(tenant,id,Math.max(policy.interval,120),lease).run();
    if(!take.meta.changes)continue;
    try{
      const collection=await routerCollection(env.DB,"inventory",id);
      if((await routerMaintenance(env.DB,id)).paused)continue;
      if(collection.monitoring){
        try{await import("./mikrotik-monitor.server").then(m=>m.monitorInPriorityOrder(env,tenant,id,policy,{lease,revision:row.revision,configJson:row.config_json}));}
        catch{console.warn("Scheduled router monitoring unavailable",{router:id});}
        if(direct){
          try{await observeSessions(env,tenant,id,lease);}
          catch{console.warn("Scheduled PPPoE session observation unavailable",{router:id});}
        }
      }
      // Agent inventory remains on its existing authenticated publication path.
      // Auto-refresh direct profiles through the same fenced, read-only API used
      // by manual Sync Profiles; never promote an empty or failed response.
      if(direct&&collection.discovery){
        try{
          const cached=await env.DB.prepare("SELECT min(last_synced_at) AS stamp FROM mikrotik_ppp_profiles WHERE router_id=?").bind(id).first<{stamp:string|null}>();
          if(scheduledCacheDue(cached?.stamp)&&!(await routerMaintenance(env.DB,id)).paused&&(await routerCollection(env.DB,"inventory",id)).discovery){
            await import("./mikrotik-api-profiles.server").then(m=>m.refreshRouterProfiles(env,id,{branch_id:row.branch_id,pop_id:row.pop_id}));
          }
        }catch{console.warn("Scheduled router profile refresh unavailable",{router:id});}
        if(policy.tabs.includes("discovery")){
          try{
            const cached=await env.DB.prepare("SELECT collected_at FROM mikrotik_sync_snapshots WHERE tenant_id=? AND router_id=?").bind(tenant,id).first<{collected_at:string|null}>();
            if(scheduledCacheDue(cached?.collected_at))await discoverRouter(env,tenant,id,policy);
          }catch{console.warn("Scheduled router inventory unavailable",{router:id});}
        }
      }
    }
    catch(e){if(!(e instanceof Response))console.warn("Router discovery did not finish",{router:id})}
    // Schedule from the start, not the end of the read: a short successful
    // poll must not miss the next minute just because it took a few seconds.
    finally{await env.DB.prepare("UPDATE mikrotik_sync_schedule SET next_due=MAX(unixepoch(),?),lease_token=NULL WHERE tenant_id=? AND router_id=? AND lease_token=?").bind(started+interval,tenant,id,lease).run()}
  }
}
