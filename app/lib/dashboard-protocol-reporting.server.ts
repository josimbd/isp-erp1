import {hasPermission,type AuthEnv,type StaffSession} from "./auth.server";
import {cascade} from "./cascade.server";
import {requireBtrcTenant} from "./btrc-reporting.server";
import {STAFF_CUSTOMER_SCOPE_SQL} from "./customer-branch-scope.server";
import {CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL} from "./db";
import {unrestrictedDashboardScope} from "../../src/core/cacheLayer";
import {featureEnabled} from "./enterprise-controls.server";
import {hardwareAccess} from "./hardware-permissions.server";
import {hardwareAllowed} from "./hardware-permissions";
import {deviceOverrides} from "./device-visibility.server";
import {effectiveInventoryCollectionSql} from "./mikrotik-collection.server";
import {ROUTER_CONNECTION_MAX_AGE_MS} from "./router-card";

const roster="c.archived_at IS NULL AND lower(trim(coalesce(c.status,'')))<>'left' AND lower(trim(coalesce(c.billing_status,'')))<>'left'";
const protocol="lower(trim(coalesce(c.protocol_type,'')))";
const inventoryKinds="('pppoe','hotspot','profile','pool','queue')";
const scopeTenant="EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?)";
const globalFence=`(EXISTS(SELECT 1 FROM staff a WHERE a.id=? AND a.is_active=1 AND a.role IN ('admin','super_admin'))
 AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM staff_branch_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=?))`;
type Scope={sql:string;args:(string|number)[]};
type Unavailable={status:"unavailable";reason:"schema_unavailable"|"no_pppoe_accounts"|"coverage_limit"|"customer_mapping_unverified"|"router_access_unavailable"|"fresh_complete_inventory_required"|"ambiguous_membership"|"roster_changed"|"unsupported_protocol_inventory"|"exact_inventory_not_requested"};
export type ConfiguredProtocols=null|Unavailable|{status:"ready";total:number;pppoe:number;staticIp:number;other:number;unknown:number};
export type ProtocolMatch=null|Unavailable|{status:"ready";matched:number;missing:number;total:number;asOf:string};
export type DashboardProtocolReporting={configured:ConfiguredProtocols;pppoeMatch:ProtocolMatch;allProtocolMatch:ProtocolMatch};
const unavailable=(reason:Unavailable["reason"]):Unavailable=>({status:"unavailable",reason});
const hidden=():DashboardProtocolReporting=>({configured:null,pppoeMatch:null,allProtocolMatch:null});
const count=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
const maxRouters=100,maxCustomers=2000,maxInventoryObjects=50000; // Bound this optional exact membership read, never report a partial match count.
function scopeFor(tenant:string,actor:StaffSession,global:boolean):Scope{
 return {sql:`${scopeTenant} AND (${global?globalFence+" OR ":""}${STAFF_CUSTOMER_SCOPE_SQL})`,args:[tenant,...(global?[actor.staffId,actor.staffId,actor.staffId,actor.staffId]:[]),actor.staffId]};
}
async function configuredCounts(db:D1Database,scope:Scope):Promise<ConfiguredProtocols>{
 try{
  const row=await db.prepare(`SELECT COUNT(*) total,COUNT(CASE WHEN ${protocol}='pppoe' THEN 1 END) pppoe,
   COUNT(CASE WHEN ${protocol}='static-ip' THEN 1 END) staticIp,COUNT(CASE WHEN ${protocol} IN ('hotspot','dhcp','ipoe') THEN 1 END) other
   FROM customers c WHERE ${roster} AND ${scope.sql}`).bind(...scope.args).first<{total:number;pppoe:number;staticIp:number;other:number}>();
  if(!row||![row.total,row.pppoe,row.staticIp,row.other].every(count)||row.pppoe+row.staticIp+row.other>row.total)return unavailable("schema_unavailable");
  return {status:"ready",...row,unknown:row.total-row.pppoe-row.staticIp-row.other};
 }catch{return unavailable("schema_unavailable");}
}
const rosterCte=(scope:Scope)=>`WITH clients AS MATERIALIZED (
 SELECT c.id,c.updated_at,trim(coalesce(c.username,'')) username,lower(trim(coalesce(c.username,''))) normalized,
 directory_router.id router_id,COALESCE(NULLIF(c.mikrotik_router_id,0),NULLIF(p.mikrotik_router_id,0)) configured_router
 FROM customers c LEFT JOIN packages p ON p.id=c.package_id
 LEFT JOIN erp_mikrotik_routers directory_router ON ${CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL}
 WHERE ${roster} AND ${protocol}='pppoe' AND ${scope.sql}
 LIMIT ${maxCustomers+1}
)`;
type RouterRow={id:number;branch_id:number|null;pop_id:number|null;clients:number;invalid:number};
const canSeeInventory=async(env:AuthEnv,tenant:string,actor:StaffSession,routers:RouterRow[])=>{
 const [access,off]=await Promise.all([hardwareAccess(env.DB,actor),deviceOverrides(env.DB,tenant,actor.role)]);
 if(off.some(key=>['family.mikrotik','tab.discovery','tab.unmapped','tab.clients','mode.outbound_agent'].includes(key)))return false;
 return routers.every(r=>hardwareAllowed(access,"mikrotik.view",r.branch_id,r.pop_id)&&hardwareAllowed(access,"mikrotik.profiles",r.branch_id,r.pop_id));
};
async function pppoeMatch(env:AuthEnv,actor:StaffSession,tenant:string,scope:Scope,expected:number,clock:number):Promise<ProtocolMatch>{
 if(!expected)return unavailable("no_pppoe_accounts");
 if(expected>maxCustomers)return unavailable("coverage_limit");
 try{
  const db=env.DB;
  if(!Number.isFinite(clock)||clock<=0)return unavailable("schema_unavailable");
  const {results:routers}=await db.prepare(`${rosterCte(scope)}
   SELECT r.id,r.branch_id,r.pop_id,COUNT(*) clients,
    COUNT(CASE WHEN c.router_id IS NULL OR c.configured_router IS NULL OR c.configured_router<>c.router_id OR length(c.username) NOT BETWEEN 1 AND 255 OR julianday(c.updated_at) IS NULL THEN 1 END) invalid
    FROM clients c LEFT JOIN erp_mikrotik_routers r ON r.id=c.router_id GROUP BY r.id,r.branch_id,r.pop_id LIMIT ${maxRouters+1}`).bind(...scope.args).all<RouterRow>();
  if(routers.length>maxRouters)return unavailable("coverage_limit");
  if(routers.reduce((n,r)=>n+r.clients,0)!==expected)return unavailable("roster_changed");
  if(routers.some(r=>!count(r.id)||r.id===0||r.invalid!==0))return unavailable("customer_mapping_unverified");
  if(!await canSeeInventory(env,tenant,actor,routers))return unavailable("router_access_unavailable");
  const manifestSize=await db.prepare(`SELECT COALESCE(SUM(row_total),0) total FROM mikrotik_agent_sync_batches WHERE tenant_id=? AND stream='inventory' AND router_id IN (SELECT value FROM json_each(?))`).bind(tenant,JSON.stringify(routers.map(r=>r.id))).first<{total:number}>();
  if(!manifestSize||!count(manifestSize.total))return unavailable("schema_unavailable");
  if(manifestSize.total>maxInventoryObjects)return unavailable("coverage_limit");
  // A snapshot alone establishes historical discovery, not complete current
  // identity/configuration coverage. Only the current completed paged Agent
  // manifest carries a durable bound policy, collection, token and generation.
  // Active sessions and desired service states are deliberately not consulted.
  const row=await db.prepare(`${rosterCte(scope)}, clock AS (SELECT ? now_ms), needed AS (SELECT DISTINCT router_id FROM clients), proofs AS MATERIALIZED (
   SELECT r.id router_id,s.generation,b.started_at_ms
   FROM needed n JOIN erp_mikrotik_routers r ON r.id=n.router_id AND r.is_active=1
   JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=?
   JOIN mikrotik_sync_snapshots s ON s.tenant_id=i.tenant_id AND s.router_id=r.id AND s.transport='outbound_agent'
   JOIN mikrotik_agent_sync_batches b ON b.tenant_id=s.tenant_id AND b.router_id=s.router_id AND b.stream='inventory' AND b.generation=s.generation
   CROSS JOIN clock
   WHERE r.id IN (SELECT value FROM json_each(?))
    AND (SELECT COALESCE(SUM(other.row_total),0) FROM mikrotik_agent_sync_batches other WHERE other.tenant_id=i.tenant_id AND other.stream='inventory' AND other.router_id IN (SELECT router_id FROM needed))<=${maxInventoryObjects}
    AND b.published_generation=s.generation AND b.published_at_ms=b.started_at_ms AND b.published_token_hash=b.token_hash
    AND b.commit_nonce IS NOT NULL AND b.commit_nonce<>'' AND b.started_at_ms BETWEEN clock.now_ms-? AND clock.now_ms
    AND b.completed_at_ms BETWEEN b.started_at_ms AND clock.now_ms AND b.next_offset=b.row_total AND b.expected_json=b.received_json
    AND s.collected_at=datetime(b.started_at_ms/1000,'unixepoch')
    AND b.page_count=(SELECT COUNT(*) FROM mikrotik_agent_sync_pages page WHERE page.tenant_id=b.tenant_id AND page.router_id=b.router_id AND page.stream='inventory' AND page.generation=b.generation)
    AND b.row_total=(SELECT COALESCE(SUM(page.row_count),0) FROM mikrotik_agent_sync_pages page WHERE page.tenant_id=b.tenant_id AND page.router_id=b.router_id AND page.stream='inventory' AND page.generation=b.generation)
    AND julianday(r.connection_config_at) IS NOT NULL AND (julianday(r.connection_config_at)-2440587.5)*86400000<=b.started_at_ms
    AND EXISTS(SELECT 1 FROM mikrotik_router_agent_tokens t WHERE t.router_id=r.id AND t.is_active=1 AND (t.token_hash=b.published_token_hash OR t.pending_token_hash=b.published_token_hash))
    AND (r.connection_mode='router_agent' OR EXISTS(SELECT 1 FROM mikrotik_router_connection_modes route WHERE route.router_id=r.id AND route.mode_key='outbound_agent' AND route.enabled=1))
    AND NOT EXISTS(SELECT 1 FROM mikrotik_router_connection_modes mode WHERE mode.router_id=r.id AND mode.mode_key='outbound_agent'
      AND (julianday(mode.updated_at) IS NULL OR (julianday(mode.updated_at)-2440587.5)*86400000>b.started_at_ms))
    AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>i.tenant_id)
    AND NOT EXISTS(SELECT 1 FROM settings f WHERE f.key IN ('enterprise.'||i.tenant_id||'.mikrotik_workspace','enterprise.'||i.tenant_id||'.network_device_workspace') AND coalesce(f.value,'')<>'' AND f.value<>'on')
    AND NOT EXISTS(SELECT 1 FROM router_maintenance_policies m WHERE m.tenant_id=i.tenant_id AND m.router_id=r.id AND m.paused=1)
    AND (${effectiveInventoryCollectionSql}) IS b.collection_json AND (b.collection_json IS NULL OR json_extract(CASE WHEN json_valid(b.collection_json) THEN b.collection_json ELSE '{}' END,'$.discovery')=1)
    AND (SELECT config_json FROM mikrotik_sync_policy WHERE router_id=r.id AND tenant_id=i.tenant_id) IS b.policy_json
    AND NOT EXISTS(SELECT 1 FROM mikrotik_sync_policy p WHERE p.router_id=r.id AND p.tenant_id<>i.tenant_id)
    AND (b.policy_json IS NULL OR (json_valid(b.policy_json) AND json_extract(b.policy_json,'$.pull')=1
      AND EXISTS(SELECT 1 FROM json_each(b.policy_json,'$.tabs') WHERE value='discovery')
      AND EXISTS(SELECT 1 FROM json_each(b.policy_json,'$.tabs') WHERE value='clients')
      AND EXISTS(SELECT 1 FROM json_each(b.policy_json,'$.tabs') WHERE value='unmapped')
      AND EXISTS(SELECT 1 FROM json_each(b.policy_json,'$.routes') WHERE json_extract(value,'$.key')='outbound_agent' AND json_extract(value,'$.enabled')=1)))
    AND json_valid(b.expected_json) AND json_type(b.expected_json)='object'
    AND (SELECT COUNT(DISTINCT key) FROM json_each(b.expected_json))=5 AND (SELECT COUNT(*) FROM json_each(b.expected_json))=5
    AND NOT EXISTS(SELECT 1 FROM json_each(b.expected_json) k WHERE k.key NOT IN ${inventoryKinds} OR k.type<>'integer' OR k.value<0
      OR k.value<>(SELECT COUNT(*) FROM mikrotik_sync_objects o WHERE o.tenant_id=s.tenant_id AND o.router_id=s.router_id AND o.generation=s.generation AND o.kind=k.key))
    AND b.row_total=(SELECT COUNT(*) FROM mikrotik_sync_objects o WHERE o.tenant_id=s.tenant_id AND o.router_id=s.router_id AND o.generation=s.generation)
  ), inventory_names AS MATERIALIZED (
   SELECT o.router_id,lower(trim(o.name)) normalized,COUNT(*) possible,MIN(o.name) exact_name
   FROM proofs p JOIN mikrotik_sync_objects o ON o.tenant_id=? AND o.router_id=p.router_id AND o.generation=p.generation AND o.kind='pppoe'
   GROUP BY o.router_id,lower(trim(o.name))
  ), customer_names AS MATERIALIZED (
   SELECT COALESCE(NULLIF(other.mikrotik_router_id,0),NULLIF(pkg.mikrotik_router_id,0)) router_id,
    lower(trim(coalesce(other.username,''))) normalized,COUNT(*) instances
   FROM customers other LEFT JOIN packages pkg ON pkg.id=other.package_id
   WHERE other.archived_at IS NULL AND lower(trim(coalesce(other.protocol_type,'')))='pppoe'
    AND COALESCE(NULLIF(other.mikrotik_router_id,0),NULLIF(pkg.mikrotik_router_id,0)) IN (SELECT router_id FROM needed)
   GROUP BY 1,2
  ), membership AS (
   SELECT c.id,p.started_at_ms,coalesce(n.possible,0) possible,
    CASE WHEN n.possible=1 AND n.exact_name=c.username COLLATE BINARY THEN 1 ELSE 0 END exact,
    CASE WHEN coalesce(names.instances,0)<>1 THEN 1 ELSE 0 END duplicate,
    CASE WHEN c.configured_router IS NULL OR c.configured_router<>c.router_id OR length(c.username) NOT BETWEEN 1 AND 255 OR julianday(c.updated_at) IS NULL
     OR (julianday(c.updated_at)-2440587.5)*86400000>p.started_at_ms THEN 1 ELSE 0 END AS invalid
   FROM clients c LEFT JOIN proofs p ON p.router_id=c.router_id
   LEFT JOIN inventory_names n ON n.router_id=c.router_id AND n.normalized=c.normalized
   LEFT JOIN customer_names names ON names.router_id=c.router_id AND names.normalized=c.normalized
  ) SELECT COUNT(*) total,COUNT(CASE WHEN started_at_ms IS NULL THEN 1 END) incomplete,
   COUNT(CASE WHEN invalid=1 THEN 1 END) invalid,COUNT(CASE WHEN duplicate=1 OR possible>1 OR possible=1 AND exact<>1 THEN 1 END) ambiguous,
   COUNT(CASE WHEN exact=1 AND possible=1 AND duplicate=0 AND invalid=0 THEN 1 END) matched,
   MIN(started_at_ms) oldest FROM membership`).bind(...scope.args,clock,tenant,JSON.stringify(routers.map(r=>r.id)),ROUTER_CONNECTION_MAX_AGE_MS,tenant).first<{total:number;incomplete:number;invalid:number;ambiguous:number;matched:number;oldest:number|null}>();
  if(!row||![row.total,row.incomplete,row.invalid,row.ambiguous,row.matched].every(count))return unavailable("schema_unavailable");
  if(row.total!==expected)return unavailable("roster_changed");
  if(row.incomplete!==0)return unavailable("fresh_complete_inventory_required");
  if(row.invalid!==0)return unavailable("customer_mapping_unverified");
  if(row.ambiguous!==0)return unavailable("ambiguous_membership");
  if(!count(row.oldest)||row.matched>row.total)return unavailable("schema_unavailable");
  if(!await canSeeInventory(env,tenant,actor,routers)||!await featureEnabled(env,"mikrotik_workspace")||!await featureEnabled(env,"network_device_workspace"))return unavailable("router_access_unavailable");
  return {status:"ready",matched:row.matched,missing:row.total-row.matched,total:row.total,asOf:new Date(row.oldest).toISOString()};
 }catch{return unavailable("schema_unavailable");}
}

// Internal only, using the existing authenticated Dashboard session. Cached
// local observations are not a command, PPPoE administrative state or online status.
export async function readDashboardProtocolReporting(env:AuthEnv,actor:StaffSession,now=new Date(),includeExactInventory=true):Promise<DashboardProtocolReporting>{
 if(!actor||!count(actor.staffId)||actor.staffId===0||!hasPermission(actor,"dashboard.view")||!hasPermission(actor,"customers.view"))return hidden();
 try{
  const [rights,tenant]=await Promise.all([cascade(env,actor),requireBtrcTenant(env)]);
  if(!rights.permission("dashboard.view")||!rights.permission("customers.view")||rights.pathLevel("/customers")<1||!rights.cards("widget.clients"))return hidden();
  const scope=scopeFor(tenant,actor,rights.owner&&await unrestrictedDashboardScope(env.DB,actor));
  const configured=await configuredCounts(env.DB,scope);
  if(!hasPermission(actor,"network.mikrotik.view")||!rights.permission("network.mikrotik.view")||rights.pathLevel("/modules/mikrotik")<1||!(await featureEnabled(env,"mikrotik_workspace"))||!(await featureEnabled(env,"network_device_workspace")))return {configured,pppoeMatch:null,allProtocolMatch:null};
  const off=await deviceOverrides(env.DB,tenant,actor.role).catch(()=>null);
  if(!off||off.some(key=>['family.mikrotik','tab.discovery','tab.unmapped','tab.clients','mode.outbound_agent'].includes(key)))return {configured,pppoeMatch:null,allProtocolMatch:null};
  if(!includeExactInventory)return {configured,pppoeMatch:unavailable("exact_inventory_not_requested"),allProtocolMatch:unavailable("exact_inventory_not_requested")};
  let match=configured?.status==="ready"?await pppoeMatch(env,actor,tenant,scope,configured.pppoe,now.getTime()):unavailable("schema_unavailable");
  if(match?.status==="ready"&&configured?.status==="ready"){
   const current=await configuredCounts(env.DB,scope);
   if(current?.status!=="ready"||current.total!==configured.total||current.pppoe!==configured.pppoe||current.staticIp!==configured.staticIp||current.other!==configured.other||current.unknown!==configured.unknown)match=unavailable("roster_changed");
  }
  // No static-IP account inventory or other protocol mapping is persisted by
  // the current generation writer. Do not call a PPPoE subset all-protocol match.
  const allProtocolMatch=configured?.status==="ready"&&(configured.staticIp+configured.other+configured.unknown)>0?unavailable("unsupported_protocol_inventory"):match;
  return {configured,pppoeMatch:match,allProtocolMatch};
 }catch{return hidden();}
}
