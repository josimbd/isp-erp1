import { useNetworkLabel } from "../lib/use-network-label";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import {advertisedVendor} from "../lib/network-vendor";
import { UiText } from "../components/UiText";
import { useUiLanguage } from "../lib/use-ui-language";
import type { LoaderFunctionArgs } from "react-router";
import { useState } from "react";
import { Link, Navigate, redirect, useRouteLoaderData, useLoaderData, useLocation, useRevalidator } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

type Olt={id:number;name:string;vendor:string|null;model:string|null;management_host:string|null;management_port:number|null;ip_address:string|null;branch_name:string|null;pop_name:string|null};
type Observation={device_id:number|null;router_id:number;router_name:string;management_ip:string|null;
 advertised_identity:string|null;advertised_platform:string|null;mac_address:string|null;local_interface:string|null;
 match_basis:string;last_seen_at:string;seen_count:number};
type Router={id:number;name:string;connection_mode:string;last_seen_at:string|null;agent_version:string|null;last_discovery_at:string|null;last_neighbor_count:number|null};
type Assigned={device_id:number;router_name:string;mikrotik_router_id:number|null};
type Inferred={device_id:number;router_id:number;router_name:string;customer_count:number;mapping_sources:string|null};
type Candidate={id:number;router_id:number;router_name:string;source:string;device_type_hint:string;identity:string|null;platform:string|null;management_ip:string|null;mac_address:string|null;local_interface:string|null;evidence:string;last_seen_at:string;seen_count:number};
type DeviceRow={id:number;name:string;device_type:string;vendor:string|null;model:string|null;management_host:string|null;management_port:number|null;branch_id:number|null;pop_id:number|null;branch_name:string|null;pop_name:string|null;status:string};
type DeviceLink={device_id:number;router_id:number;router_name:string};

function observationTimestamp(value:string|null){
 if(!value)return NaN;
 const raw=value.trim().replace(" ","T");
 return Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/i.test(raw)?raw:raw+"Z");
}
const fresh=(value:string|null)=>{const age=Date.now()-observationTimestamp(value);return Number.isFinite(age)&&age>=0&&age<=15*60*1000;};
const bd=(value:string|null)=>{
 if(!value)return "—";
 const d=new Date(observationTimestamp(value));
 return Number.isFinite(d.getTime())?d.toLocaleString("en-GB",{timeZone:"Asia/Dhaka",day:"2-digit",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit",hour12:false}):"—";
};
// Inventory is authoritative; optional discovery/agent schema or storage failures
// must not turn an existing active router into an empty registration list.
export async function loadDiscoveryRouterInventory(db:D1Database,admin:boolean,staffId:number){
 type Base={id:number;name:string};
 type Agent={router_id:number;last_seen_at:string|null;agent_version?:string|null};
 type Receipt={router_id:number;last_received_at:string|null;last_neighbor_count:number|null};
 const base=await db.prepare("SELECT r.id,r.name FROM erp_mikrotik_routers r WHERE r.is_active=1 AND "+
   "(?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=? AND s.branch_id=r.branch_id AND (s.pop_id IS NULL OR s.pop_id=r.pop_id))) "+
   "ORDER BY r.name LIMIT 500").bind(admin?1:0,staffId).all<Base>();
 const inventory=base.results||[];
 const unavailable:string[]=[];
 if(!inventory.length)return {routers:[] as Router[],unavailable};
 // A single bound array avoids D1's variable limit. Only IDs from the scoped
 // active inventory can be read, including on the fallback paths.
 const ids=JSON.stringify(inventory.map(row=>row.id));
 const read=async<T,>(label:string,sql:string)=>{
  try{return {rows:(await db.prepare(sql).bind(ids).all<T>()).results||[],available:true};}
  catch{unavailable.push(label);return {rows:[] as T[],available:false};}
 };
 const [modes,agent,legacy,modern]=await Promise.all([
  read<{id:number;connection_mode:string}>("Connection mode","SELECT id,connection_mode FROM erp_mikrotik_routers WHERE id IN (SELECT value FROM json_each(?))"),
  read<Agent>("Agent version / heartbeat","SELECT router_id,last_seen_at,agent_version FROM mikrotik_router_agent_tokens WHERE router_id IN (SELECT value FROM json_each(?))"),
  read<Receipt>("Legacy OLT discovery","SELECT router_id,last_received_at,last_neighbor_count FROM olt_router_discovery_runs WHERE router_id IN (SELECT value FROM json_each(?))"),
  read<Receipt>("OLT / Switch discovery","SELECT router_id,last_received_at,last_record_count AS last_neighbor_count FROM network_discovery_receipts WHERE router_id IN (SELECT value FROM json_each(?))")
 ]);
 const heartbeat=agent.available?agent:await read<Agent>("Agent heartbeat","SELECT router_id,last_seen_at FROM mikrotik_router_agent_tokens WHERE router_id IN (SELECT value FROM json_each(?))");
 const routers:Router[]=inventory.map(row=>{
  const meta=heartbeat.rows.find(item=>item.router_id===row.id);
  // Prefer the newer report, not a stale modern receipt over a fresh legacy one.
  const receipts=[modern.rows.find(item=>item.router_id===row.id),legacy.rows.find(item=>item.router_id===row.id)]
   .filter((item):item is Receipt=>Boolean(item&&Number.isFinite(observationTimestamp(item.last_received_at))&&observationTimestamp(item.last_received_at)<=Date.now()))
   .sort((a,b)=>observationTimestamp(b.last_received_at)-observationTimestamp(a.last_received_at));
  return {...row,connection_mode:modes.rows.find(item=>item.id===row.id)?.connection_mode||"",
   last_seen_at:meta?.last_seen_at??null,agent_version:meta?.agent_version??null,
   last_discovery_at:receipts[0]?.last_received_at??null,last_neighbor_count:receipts[0]?.last_neighbor_count??null};
 });
 return {routers,unavailable:unavailable.sort()};
}

// A presentation-only projection of already authorized inventory and observations.
// A router assignment is not an observed physical link. Never infer a port.
export function buildDiscoveryDeviceViews(devices:DeviceRow[],routers:Router[],links:DeviceLink[],assigned:Assigned[],observations:Observation[],now=Date.now()){
 const visible=new Set(devices.map(d=>d.id)),routerNames=new Map(routers.map(r=>[r.id,r.name]));
 const ids=new Map<number,Set<number>>(),ports=new Map<number,Map<number,Set<string>>>();
 const add=(deviceId:number,routerId:number|null)=>{
  if(routerId===null||!visible.has(deviceId)||!routerNames.has(routerId))return false;
  if(!ids.has(deviceId))ids.set(deviceId,new Set());
  ids.get(deviceId)!.add(routerId);
  return true;
 };
 for(const link of links)add(link.device_id,link.router_id);
 for(const link of assigned)add(link.device_id,link.mikrotik_router_id);
 for(const o of observations){
  const age=now-observationTimestamp(o.last_seen_at);
  if(o.device_id===null||!Number.isFinite(age)||age<0||age>900000||!add(o.device_id,o.router_id))continue;
  if(!ports.has(o.device_id))ports.set(o.device_id,new Map());
  const byRouter=ports.get(o.device_id)!;
  if(!byRouter.has(o.router_id))byRouter.set(o.router_id,new Set());
  if(o.local_interface?.trim())byRouter.get(o.router_id)!.add(o.local_interface.trim());
 }
 return devices.map(device=>({device,routerIds:[...(ids.get(device.id)||[])],uplinks:[...(ports.get(device.id)||new Map<number,Set<string>>())].map(([routerId,observed])=>({
  routerId,routerName:routerNames.get(routerId)!,port:observed.size===1?[...observed][0]:null,conflict:observed.size>1
 }))}));
}
export function filterDiscoveryDeviceViews(rows:ReturnType<typeof buildDiscoveryDeviceViews>,filters:{query:string;kind:string;router:string}){
 const q=filters.query.trim().toLowerCase();
 return rows.filter(({device:d,routerIds,uplinks})=>(filters.kind==="all"||d.device_type===filters.kind)&&(!filters.router||routerIds.some(id=>String(id)===filters.router))&&(!q||[d.name,d.vendor,d.model,d.management_host,d.management_port,d.branch_name,d.pop_name,...uplinks.flatMap(u=>[u.routerName,u.port])].some(v=>String(v??"").toLowerCase().includes(q))));
}

export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 // A temporary session-store failure is retryable, not a sign-out.
 const session=await getStaffSession(env,request,false,{throwOnError:true})
  .catch(()=>{throw new Response("Session verification temporarily unavailable; retry shortly",{status:503,headers:{"Cache-Control":"private, no-store"}});});
 if(!session)throw redirect("/login");
 const admin=session.role==="admin"||session.role==="super_admin";
 const canViewOlt=admin||hasPermission(session,"network.olt.view");
 const canViewSwitch=admin||hasPermission(session,"network.switch.view");
 if(!canViewOlt&&!canViewSwitch)throw new Response("Network device view permission required",{status:403});
 const db=env.DB;
 const [oltsR,routerInventory]=await Promise.all([
  db.prepare("SELECT d.id,d.name,coalesce(d.vendor,d.brand) AS vendor,d.model,d.management_host,d.management_port,d.ip_address,b.name AS branch_name,p.name AS pop_name "+
   "FROM network_devices d LEFT JOIN branches b ON b.id=d.branch_id LEFT JOIN pops p ON p.id=d.pop_id "+
   "WHERE (d.device_type='olt' OR (d.device_type IS NULL AND lower(d.type)='olt')) AND "+
   "(?=1 OR EXISTS (SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=? AND s.branch_id=d.branch_id AND (s.pop_id IS NULL OR s.pop_id=d.pop_id))) ORDER BY d.name LIMIT 500")
   .bind(admin?1:0,session.staffId).all<Olt>(),
  loadDiscoveryRouterInventory(db,admin,session.staffId).catch(()=>{throw new Response("Router inventory temporarily unavailable",{status:503,headers:{"Cache-Control":"private, no-store"}});})
 ]);
 const olts=canViewOlt?(oltsR.results||[]):[],routers=routerInventory.routers;
 const ids=olts.map(d=>d.id);
 const placeholders=ids.map(()=>"?").join(",");
 const [obsR,assignedR,candidatesR,inferredR]=await Promise.all([
  ids.length?db.prepare("SELECT o.device_id,o.router_id,r.name AS router_name,o.management_ip,o.advertised_identity,o.advertised_platform,o.mac_address,o.local_interface,o.match_basis,o.last_seen_at,o.seen_count "+
   "FROM olt_router_observations o JOIN erp_mikrotik_routers r ON r.id=o.router_id JOIN network_devices device ON device.id=o.device_id AND device.branch_id=r.branch_id AND device.pop_id IS r.pop_id WHERE o.device_id IN ("+placeholders+") AND "+
   "(?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=? AND s.branch_id=r.branch_id AND (s.pop_id IS NULL OR s.pop_id=r.pop_id))) "+
   "ORDER BY o.last_seen_at DESC LIMIT 3000").bind(...ids,admin?1:0,session.staffId).all<Observation>().catch(()=>({results:[] as Observation[]})):Promise.resolve({results:[] as Observation[]}),
  ids.length?db.prepare("SELECT m.device_id,ir.name AS router_name,ir.mikrotik_router_id FROM network_ingest_device_map m JOIN network_ingest_routers ir ON ir.id=m.router_id WHERE m.device_id IN ("+placeholders+") AND (?=1 OR EXISTS (SELECT 1 FROM erp_mikrotik_routers r JOIN staff_branch_scopes s ON s.branch_id=r.branch_id AND (s.pop_id IS NULL OR s.pop_id=r.pop_id) WHERE r.id=ir.mikrotik_router_id AND s.staff_id=?))").bind(...ids,admin?1:0,session.staffId).all<Assigned>().catch(()=>({results:[] as Assigned[]})):Promise.resolve({results:[] as Assigned[]}),
  db.prepare("SELECT o.device_id,o.router_id,r.name AS router_name,o.management_ip,o.advertised_identity,o.advertised_platform,o.mac_address,o.local_interface,o.match_basis,o.last_seen_at,o.seen_count "+
   "FROM olt_router_observations o JOIN erp_mikrotik_routers r ON r.id=o.router_id WHERE o.device_id IS NULL AND "+
   "(?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=? AND s.branch_id=r.branch_id AND (s.pop_id IS NULL OR s.pop_id=r.pop_id))) "+
   "ORDER BY o.last_seen_at DESC LIMIT 100").bind(admin?1:0,session.staffId).all<Observation>().catch(()=>({results:[] as Observation[]})),
  ids.length?db.prepare(
   "WITH links AS ("+
   "SELECT p.device_id,pc.customer_id,'PON mapping' AS source FROM pon_port_customers pc JOIN olt_pon_ports p ON p.id=pc.pon_port_id "+
   "WHERE pc.customer_id IS NOT NULL AND p.device_id IN ("+placeholders+") "+
   "UNION ALL "+
   "SELECT d.id AS device_id,cn.customer_id,'Device inventory' AS source FROM customer_network_devices cn "+
   "JOIN network_devices d ON lower(trim(cn.olt_name))=lower(trim(d.name)) "+
   "WHERE cn.status!='retired' AND cn.customer_id IS NOT NULL AND trim(coalesce(cn.olt_name,''))<>'' "+
   "AND d.id IN ("+placeholders+") "+
   "AND (SELECT COUNT(*) FROM network_devices other WHERE lower(trim(other.name))=lower(trim(d.name)) AND "+
   "(other.device_type='olt' OR (other.device_type IS NULL AND lower(other.type)='olt')))=1 "+
   ") "+
   "SELECT l.device_id,r.id AS router_id,r.name AS router_name,COUNT(DISTINCT c.id) AS customer_count,"+
   "GROUP_CONCAT(DISTINCT l.source) AS mapping_sources FROM links l "+
   "JOIN customers c ON c.id=l.customer_id AND c.archived_at IS NULL "+
   "LEFT JOIN packages pkg ON pkg.id=c.package_id "+
   "LEFT JOIN customer_network_devices cnr ON cnr.customer_id=c.id AND cnr.router_id IS NOT NULL AND cnr.status!='retired' "+
   "JOIN erp_mikrotik_routers r ON r.id=COALESCE(cnr.router_id,c.mikrotik_router_id,pkg.mikrotik_router_id) AND r.is_active=1 "+
   "WHERE (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id))) "+
   "GROUP BY l.device_id,r.id,r.name ORDER BY l.device_id,customer_count DESC"
  ).bind(...ids,...ids,admin?1:0,session.staffId).all<Inferred>().catch(()=>({results:[] as Inferred[]})):Promise.resolve({results:[] as Inferred[]})
 ]);
 const observations=obsR.results||[],assigned=assignedR.results||[],candidates=candidatesR.results||[],inferred=inferredR.results||[];

 // Both OLT and Switch inventory are shown without touching existing OLT observations.
 const [candidateRowsResult,registeredResult,linksResult,matchedNeighborsResult]=await Promise.all([
   db.prepare(
     "SELECT c.id,c.router_id,r.name AS router_name,c.source,c.device_type_hint,c.identity,c.platform,c.management_ip,c.mac_address,c.local_interface,c.evidence,c.last_seen_at,c.seen_count "+
     "FROM network_discovery_candidates c JOIN erp_mikrotik_routers r ON r.id=c.router_id "+
     "WHERE c.device_id IS NULL AND c.ignored_at IS NULL AND r.is_active=1 AND "+
     "(?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id))) "+
     "ORDER BY c.last_seen_at DESC LIMIT 300"
   ).bind(admin?1:0,session.staffId).all<Candidate>().catch(()=>({results:[] as Candidate[],unavailable:true as const})),
   db.prepare(
     "SELECT d.id,d.name,lower(coalesce(d.device_type,d.type)) AS device_type,d.vendor,d.model,d.management_host,d.management_port,d.branch_id,d.pop_id,b.name AS branch_name,p.name AS pop_name,d.status "+
     "FROM network_devices d LEFT JOIN branches b ON b.id=d.branch_id LEFT JOIN pops p ON p.id=d.pop_id "+
     "WHERE lower(coalesce(d.device_type,d.type)) IN ('olt','switch') AND lower(coalesce(d.status,''))!='archived' AND "+
     "(?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=d.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=d.pop_id))) "+
     "ORDER BY d.device_type,d.name LIMIT 1000"
   ).bind(admin?1:0,session.staffId).all<DeviceRow>().catch(()=>({results:[] as DeviceRow[],unavailable:true as const})),
   db.prepare(
     "SELECT m.device_id,m.router_id,r.name AS router_name FROM network_device_router_links m "+
     "JOIN erp_mikrotik_routers r ON r.id=m.router_id JOIN network_devices d ON d.id=m.device_id AND d.branch_id IS r.branch_id AND d.pop_id IS r.pop_id WHERE m.removed_at IS NULL AND "+
     "(?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id)))"
   ).bind(admin?1:0,session.staffId).all<DeviceLink>().catch(()=>({results:[] as DeviceLink[]})),
   // Only registered, scoped, unignored LLDP/MNDP inventory matches are
   // topology observations. ARP alone never establishes a physical link.
   db.prepare(`SELECT c.device_id,c.router_id,r.name AS router_name,c.management_ip,
      c.identity AS advertised_identity,c.platform AS advertised_platform,c.mac_address,c.local_interface,
      'lldp_mndp' AS match_basis,c.last_seen_at,c.seen_count
      FROM network_discovery_candidates c
      JOIN erp_mikrotik_routers r ON r.id=c.router_id AND r.is_active=1
      JOIN network_devices d ON d.id=c.device_id AND d.branch_id=r.branch_id AND d.pop_id IS r.pop_id
      WHERE c.source='lldp_mndp' AND c.evidence='inventory_match' AND c.ignored_at IS NULL
        AND lower(coalesce(d.status,''))!='archived'
        AND ((lower(coalesce(d.device_type,d.type))='olt' AND ?=1) OR
             (lower(coalesce(d.device_type,d.type))='switch' AND ?=1))
        AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id)))
        AND ((nullif(trim(c.mac_address),'') IS NOT NULL AND upper(replace(trim(d.mac_address),'-',':'))=upper(replace(trim(c.mac_address),'-',':')))
          OR (nullif(trim(d.mac_address),'') IS NULL AND nullif(trim(c.management_ip),'') IS NOT NULL
              AND (c.management_ip=d.ip_address OR c.management_ip=d.management_host)
              AND nullif(trim(c.identity),'') IS NOT NULL AND lower(trim(c.identity))=lower(trim(d.name))))
        AND NOT EXISTS(SELECT 1 FROM network_devices other WHERE other.id<>d.id
          AND other.branch_id=d.branch_id AND other.pop_id IS d.pop_id AND lower(coalesce(other.status,''))!='archived'
          AND ((nullif(trim(c.mac_address),'') IS NOT NULL AND upper(replace(trim(other.mac_address),'-',':'))=upper(replace(trim(c.mac_address),'-',':')))
            OR (nullif(trim(c.management_ip),'') IS NOT NULL AND (other.ip_address=c.management_ip OR other.management_host=c.management_ip))))
      ORDER BY c.last_seen_at DESC LIMIT 3000`).bind(canViewOlt?1:0,canViewSwitch?1:0,admin?1:0,session.staffId).all<Observation>().catch(()=>({results:[] as Observation[]}))
 ]);
 const newCandidates=candidateRowsResult.results||[];
 const registered=(registeredResult.results||[]).filter(d=>d.device_type==="olt"?canViewOlt:canViewSwitch);
 const visibleDevices=new Set(registered.map(d=>d.id));
 const deviceLinks=(linksResult.results||[]).filter(link=>visibleDevices.has(link.device_id));
 const visibleRouters=new Set(routers.map(r=>r.id));
 const topologyObservations=[...observations,...(matchedNeighborsResult.results||[])].filter(o=>o.device_id!==null&&visibleDevices.has(o.device_id)&&visibleRouters.has(o.router_id));
 const canManageOlt=admin||hasPermission(session,"network.olt.manage");
 const canManageSwitch=admin||hasPermission(session,"network.switch.manage");
 const canViewNms=admin||hasPermission(session,"network.nms.view");
 return {olts,routers,routerMetadataUnavailable:routerInventory.unavailable,observations,topologyObservations,assigned,candidates,inferred,newCandidates,registered,deviceLinks,canManageOlt,canManageSwitch,canViewNms,deviceInventoryUnavailable:"unavailable" in registeredResult,candidateInventoryUnavailable:"unavailable" in candidateRowsResult};
}
const deviceManagerStyles=`
.ndm-page{min-width:0}.ndm-summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(175px,100%),1fr));gap:12px}.ndm-summary>div{padding:16px;border:1px solid var(--jos-line,#dae4ed);border-radius:10px;background:var(--jos-paper,#fff);color:var(--jos-ink,#172033)}.ndm-summary small{font-size:14px;font-weight:650;color:var(--jos-muted,#475569)}.ndm-summary strong{display:block;margin-top:6px;font-size:29px;font-weight:800;line-height:1.2}.ndm-source-note{margin:0;color:var(--jos-muted,#475569);font-size:13px}.ndm-inventory{min-width:0}.ndm-heading,.ndm-filters{display:flex;align-items:flex-end;justify-content:space-between;flex-wrap:wrap;gap:12px}.ndm-heading h2{font-size:20px;margin:0 0 4px}.ndm-heading p{margin:0;color:var(--jos-muted,#475569)}.ndm-filters{margin:14px 0}.ndm-filters label{display:grid;gap:5px;flex:1 1 160px;min-width:0;font-size:14px;font-weight:650}.ndm-filters input,.ndm-filters select,.ndm-page .ndm-inventory button,.ndm-columns summary{font:inherit;min-height:38px;box-sizing:border-box;border:1px solid var(--jos-line,#cbd5e1);background:var(--jos-paper,#fff);color:var(--jos-ink,#172033);border-radius:7px;padding:8px 10px}.ndm-filters input,.ndm-filters select{width:100%}.ndm-columns{position:relative}.ndm-columns summary{cursor:pointer;font-weight:700}.ndm-columns>div{position:absolute;right:0;top:calc(100% + 5px);z-index:12;width:min(260px,calc(100vw - 40px));display:grid;gap:9px;padding:12px;border:1px solid var(--jos-line,#cbd5e1);border-radius:8px;background:var(--jos-paper,#fff);color:var(--jos-ink,#172033);box-shadow:0 5px 16px #0002}.ndm-columns label{display:flex;align-items:center;gap:8px}.ndm-scroll{overflow-x:auto;max-width:100%;border:1px solid var(--jos-line,#dce5ef);border-radius:8px}.ndm-table{width:100%;min-width:900px;border-collapse:collapse;font-size:14px;text-align:left}.ndm-table th{padding:12px 10px;background:#163b65;color:#fff;font-weight:750;white-space:normal}.ndm-table td{padding:12px 10px;vertical-align:top;color:var(--jos-ink,#172033)}.ndm-table small{display:block;margin-top:4px;color:var(--jos-muted,#475569)}.ndm-recorded-status{font-weight:700}.ndm-actions{min-width:170px}.ndm-actions a,.ndm-actions button{display:inline-flex;align-items:center;margin:3px 5px 3px 0}.ndm-actions a{color:var(--jos-action,#1769c6);font-weight:700}.j-shell[data-theme=dark] .ndm-table th{background:#203b55;color:#f1f5f9}@media(max-width:760px){.ndm-summary{grid-template-columns:repeat(2,minmax(0,1fr))}.ndm-summary>div{padding:11px}.ndm-summary strong{font-size:24px}.ndm-filters label{flex-basis:100%}.ndm-filters input,.ndm-filters select{font-size:16px;min-height:44px}.ndm-columns>div{left:0;right:auto}.ndm-page .ndm-inventory button,.ndm-columns summary{min-height:44px}}`;
const card:React.CSSProperties={padding:16,background:"#fff",border:"1px solid #dae4ed",borderRadius:12};
const small:React.CSSProperties={fontSize:12,color:"#5e7386"};
const tag=(good:boolean):React.CSSProperties=>({fontSize:11,fontWeight:700,padding:"4px 8px",borderRadius:7,background:good?"#dcfce7":"#eef2f7",color:good?"#166534":"#526478"});
export default function OltRouterDiscovery(){
 const {hash,search}=useLocation();
 if(hash==="#router-topology")return <Navigate replace to={"/network/router-topology"+search}/>;
 return <DiscoveryInventory/>;
}
function DiscoveryInventory(){
 const opticalMonitorVisible=!(useRouteLoaderData<{hiddenMenuPaths?:string[]}>("root")?.hiddenMenuPaths??["/network/olt-snmp-monitoring"]).includes("/network/olt-snmp-monitoring");
  const networkLabel = useNetworkLabel();
 const {olts,routers,routerMetadataUnavailable=[],observations,topologyObservations,assigned,candidates,inferred,newCandidates,registered,deviceLinks,canManageOlt,canManageSwitch,deviceInventoryUnavailable=false,candidateInventoryUnavailable=false}=useLoaderData<typeof loader>();
 const {language,t:ui}=useUiLanguage();
 const tr=(en:string,bn:string)=>language==="bn"?bn:en;
 const [deviceQuery,setDeviceQuery]=useState(""),[deviceKind,setDeviceKind]=useState("all"),[deviceRouter,setDeviceRouter]=useState("");
 const optionalColumns=[["type",tr("Type / Vendor","ধরন / ব্র্যান্ড")],["management",tr("Management endpoint","ম্যানেজমেন্ট ঠিকানা")],["uplink",tr("Observed router-side port","রাউটারে পর্যবেক্ষিত পোর্ট")],["location",tr("Branch / POP","ব্রাঞ্চ / পপ")],["status",tr("Recorded status","রেকর্ডকৃত অবস্থা")]] as const;
 const [columns,setColumns]=useState<string[]>(["type","management","uplink","location","status"]);
 const hasColumn=(key:string)=>columns.includes(key);
 const [selected,setSelected]=useState<Candidate|null>(null);
 const [editDevice,setEditDevice]=useState<DeviceRow|null>(null);
 const [pending,setPending]=useState(false);
 const [notice,setNotice]=useState("");
 const [modalType,setModalType]=useState<"olt"|"switch">("olt");
 const [modalName,setModalName]=useState("");
 const [modalIp,setModalIp]=useState("");
 const [modalPort,setModalPort]=useState("161");
 const [modalCommunity,setModalCommunity]=useState("");
 const action=async(op:string,values:Record<string,string>)=>{
   setPending(true);setNotice("");
   try{
     const data=new FormData();
     data.set("op",op);
     for(const [k,v] of Object.entries(values))data.set(k,v);
     const endpoint="/api/network/discovery";
     const response=await fetch(endpoint,{method:"POST",credentials:"same-origin",body:data});
     const result=await response.json() as any;
     if(!response.ok||!result.success)throw new Error(result.error||"Operation rejected");
     setSelected(null);setEditDevice(null);setNotice(result.message||"Updated");
     revalidator.revalidate();
   }catch(error){setNotice(error instanceof Error?error.message:"Request failed");}
   finally{setPending(false);}
 };
 const openCandidate=(c:Candidate)=>{
   setSelected(c);setEditDevice(null);
   setModalType(c.device_type_hint==="switch"?"switch":"olt");
   setModalName(c.identity||c.platform||"");
   setModalIp(c.management_ip||"");
   setModalPort("161");setModalCommunity("");setNotice("");
 };
 const openEdit=(d:DeviceRow)=>{
   setEditDevice(d);setSelected(null);setModalType(d.device_type==="switch"?"switch":"olt");
   setModalName(d.name);setModalIp(d.management_host||"");setModalPort(String(d.management_port||161));
   setModalCommunity("");setNotice("");
 };
 const managed=(type:string)=>type==="olt"?canManageOlt:canManageSwitch;
 const counts=(routerId:number,type:string)=>{
   const registeredIds=new Set(deviceLinks.filter(x=>x.router_id===routerId).map(x=>x.device_id));
   if(type==="olt")for(const legacy of assigned)if(legacy.mikrotik_router_id===routerId)registeredIds.add(legacy.device_id);
   return registered.filter(d=>d.device_type===type&&registeredIds.has(d.id)).length;
 };

 const revalidator=useRevalidator();
 const linked=new Map<number,Observation[]>();
 for(const o of observations)linked.set(o.device_id!,[...(linked.get(o.device_id!)||[]),o]);
 const mapped=new Map(assigned.map(x=>[x.device_id,x]));
 const clientEvidence=new Map<number,Inferred[]>();
 for(const row of inferred)clientEvidence.set(row.device_id,[...(clientEvidence.get(row.device_id)||[]),row]);
 const detected=olts.filter(o=>(linked.get(o.id)||[]).some(x=>fresh(x.last_seen_at)));
 const outdatedAgents=routers.filter(r=>{
   if(routerMetadataUnavailable.includes("Agent version / heartbeat"))return false;
   const m=/^(\d+)\.(\d+)/.exec(r.agent_version||"");
   return !m||Number(m[1])<1||(Number(m[1])===1&&Number(m[2])<19);
 });
 const noIp=olts.filter(o=>!o.management_host&&!o.ip_address);
 const sharedHostCounts=new Map<string,number>();
 for(const olt of olts){const host=(olt.management_host||"").trim().toLowerCase();if(host)sharedHostCounts.set(host,(sharedHostCounts.get(host)||0)+1);}
 const sharedManagement=olts.filter(o=>(sharedHostCounts.get((o.management_host||"").trim().toLowerCase())||0)>=2);
 const noDirectNeighbors=routers.filter(r=>fresh(r.last_discovery_at)&&Number(r.last_neighbor_count)===0);
 const agentReadyWithoutDiscovery=routers.filter(r=>/^1\.(?:19|[2-9]\d)(?:\.|$)/.test(r.agent_version||"")&&!fresh(r.last_discovery_at));
 const noMapping=olts.filter(o=>!(clientEvidence.get(o.id)||[]).length && !mapped.has(o.id));
 const deviceViews=buildDiscoveryDeviceViews(registered,routers,deviceLinks,assigned,topologyObservations);
 const displayedDevices=filterDiscoveryDeviceViews(deviceViews,{query:deviceQuery,kind:deviceKind,router:deviceRouter});
 return <main className="ndm-page" style={{maxWidth:1440,display:"grid",gap:14,color:"#18374e",margin:"0 auto"}}>
  <style>{deviceManagerStyles}</style>
  <header style={{display:"flex",justifyContent:"space-between",flexWrap:"wrap",alignItems:"center",gap:12}}>
   <div><div style={{fontSize:11,fontWeight:800,letterSpacing:1.5,color:"#0a8079"}}><UiText value={"OLT MANAGER / ROUTER DISCOVERY"} /></div>
     <h1 style={{fontSize:25,margin:"7px 0 5px"}}><UiText value={"Router-wise OLT & Switch Auto Discovery"} /></h1>
     <p style={{...small,margin:0}}><UiText value={"যে MikroTik Router-এর Neighbor তালিকায় OLT পাওয়া যায়, তার অধীনে OLT দেখানো হবে।"} /></p>
   </div>
   <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
    <button type="button" style={{padding:"9px 13px",background:"#123d5a",color:"#fff",border:0,borderRadius:9,fontWeight:700,cursor:"pointer"}} disabled={revalidator.state!=="idle"} onClick={()=>revalidator.revalidate()}>{revalidator.state==="idle"?ui("↻ Refresh"):ui("Refreshing…")}</button>
    <Link to="/modules/olts" style={{...tag(false),padding:"10px 14px"}}><UiText value={"OLT Settings"} /></Link>
    <Link to="/network/olt-dashboard" style={{...tag(false),padding:"10px 14px"}}><UiText value={"Dashboard"} /></Link>
   </div>
  </header>
  <div className="ndm-summary">
   {([[tr("Registered OLTs","নিবন্ধিত OLT"),deviceInventoryUnavailable?"—":registered.filter(d=>d.device_type==="olt").length],[tr("Managed switches","নিবন্ধিত সুইচ"),deviceInventoryUnavailable?"—":registered.filter(d=>d.device_type==="switch").length],[tr("Recent OLT matches","সাম্প্রতিক OLT ম্যাচ"),detected.length],[tr("Recent unmatched candidates","সাম্প্রতিক অমিল ডিভাইস"),candidateInventoryUnavailable?"—":newCandidates.filter(c=>fresh(c.last_seen_at)).length],[tr("Registered routers","নিবন্ধিত রাউটার"),routers.length],[tr("OLTs with client mapping","ক্লায়েন্ট ম্যাপিংসহ OLT"),clientEvidence.size]] as const).map(([label,value])=><div key={label}><small>{label}</small><strong>{value}</strong></div>)}
  </div>
  <p className="ndm-source-note">{tr("Counts reflect scoped inventory and received evidence, not an active network scan. PON/ONU, CPU and temperature are not supplied by this inventory view.","সংখ্যাগুলো অনুমোদিত ইনভেন্টরি ও প্রাপ্ত তথ্যের ভিত্তিতে; সরাসরি নেটওয়ার্ক স্ক্যান নয়। এই তালিকায় PON/ONU, CPU ও তাপমাত্রার তথ্য নেই।")}</p>
  <section className="ndm-inventory" style={card}>
   <div className="ndm-heading"><div><h2>{tr("Registered Devices · OLT & Switch","নিবন্ধিত OLT ও সুইচ")}</h2><p>{deviceInventoryUnavailable?tr("Inventory unavailable","ইনভেন্টরি পাওয়া যাচ্ছে না"):displayedDevices.length+" / "+registered.length+" "+tr("visible devices","দৃশ্যমান ডিভাইস")}</p></div><details className="ndm-columns"><summary>{tr("Customize Columns","কলাম কাস্টমাইজ")}</summary><div>{optionalColumns.map(([key,label])=><label key={key}><input type="checkbox" checked={hasColumn(key)} onChange={e=>setColumns(old=>e.target.checked?[...new Set([...old,key])]:old.filter(k=>k!==key))}/>{label}</label>)}<button type="button" onClick={()=>setColumns(optionalColumns.map(([key])=>key))}>{tr("Reset","রিসেট")}</button></div></details></div>
   <div className="ndm-filters"><label>{tr("Search devices","ডিভাইস খুঁজুন")}<UnifiedSearchBar value={deviceQuery} onQuery={value => setDeviceQuery(value)} placeholder={tr("Name, model, IP or port","নাম, মডেল, আইপি বা পোর্ট")} /></label><label>{tr("Device type","ডিভাইসের ধরন")}<select value={deviceKind} onChange={e=>setDeviceKind(e.target.value)}><option value="all">{tr("All devices","সব ডিভাইস")}</option><option value="olt">OLT</option><option value="switch">{tr("Switch","সুইচ")}</option></select></label><label>{tr("Router · assigned / observed","রাউটার · নির্ধারিত / পর্যবেক্ষিত")}<select value={deviceRouter} onChange={e=>setDeviceRouter(e.target.value)}><option value="">{tr("All routers","সব রাউটার")}</option>{routers.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select></label><button type="button" onClick={()=>{setDeviceQuery("");setDeviceKind("all");setDeviceRouter("");}}>{tr("Clear filters","ফিল্টার মুছুন")}</button></div>
   <div className="ndm-scroll"><table className="ndm-table">
    <thead><tr><th>{tr("Device","ডিভাইস")}</th>{hasColumn("type")&&<th>{optionalColumns[0][1]}</th>}{hasColumn("management")&&<th>{optionalColumns[1][1]}</th>}{hasColumn("uplink")&&<th>{optionalColumns[2][1]}</th>}<th>{tr("Router assignments","রাউটার অ্যাসাইনমেন্ট")}</th>{hasColumn("location")&&<th>{optionalColumns[3][1]}</th>}{hasColumn("status")&&<th>{optionalColumns[4][1]}</th>}<th>{tr("Actions","অ্যাকশন")}</th></tr></thead>
    <tbody>{displayedDevices.map(({device:d,uplinks})=><tr key={d.id} style={{borderBottom:"1px solid #e3e8ee"}}>
     <td style={{padding:10}}><strong>{d.name}</strong></td>
     {hasColumn("type")&&<td style={{padding:10}}>{d.device_type.toUpperCase()}<div style={small}>{[d.vendor,d.model].filter(Boolean).join(" · ")||"—"}</div></td>}
     {hasColumn("management")&&<td style={{padding:10}}>{d.management_host||"—"}{d.management_port?":"+d.management_port:""}</td>}{hasColumn("uplink")&&<td>{uplinks.length?uplinks.map(u=><div key={u.routerId}><strong>{u.routerName}</strong><div>{u.conflict?tr("Conflicting ports","পোর্টের তথ্য পরস্পরবিরোধী"):u.port||tr("Port not reported","পোর্টের তথ্য নেই")}</div></div>):tr("No recent evidence","সাম্প্রতিক প্রমাণ নেই")}</td>}
     <td style={{padding:10}}>{deviceLinks.filter(l=>l.device_id===d.id).map(l=><div key={l.router_id} style={{display:"flex",gap:6,alignItems:"center"}}>
       {l.router_name}
       {managed(d.device_type)&&<button type="button" disabled={pending} onClick={()=>{if(window.confirm("Remove "+d.name+" from router "+l.router_name+"? The registered device will be kept."))void action("unmap",{id:String(d.id),router_id:String(l.router_id)});}} style={{fontSize:11,border:"1px solid #d2d8df",borderRadius:6,background:"#fff"}}><UiText value={"Remove from Router"} /></button>}
     </div>)}{!deviceLinks.some(l=>l.device_id===d.id)&&"—"}</td>
     {hasColumn("location")&&<td style={{padding:10}}>{[d.branch_name,d.pop_name].filter(Boolean).join(" / ")||"—"}</td>}{hasColumn("status")&&<td><span className="ndm-recorded-status">{d.status?ui(d.status):tr("Unknown","অজানা")}</span><small>{tr("Not verified live","লাইভ যাচাই নয়")}</small></td>}
     <td className="ndm-actions" style={{padding:10}}>
      {opticalMonitorVisible&&d.device_type==="olt"&&<Link to={"/network/olt-snmp-monitoring?q="+encodeURIComponent(d.name)}>{tr("Optical details","অপটিক্যাল তথ্য")}</Link>}{d.device_type==="switch"&&<Link to={"/network/switch/"+d.id} style={{display:"inline-block",marginRight:6}}><UiText value={"Port Matrix"} /></Link>}
      {managed(d.device_type)&&<><button type="button" onClick={()=>openEdit(d)} disabled={pending} style={{marginRight:6}}><UiText value={"Edit"} /></button>
      <button type="button" disabled={pending} onClick={()=>{if(window.confirm("Archive "+d.name+"? This hides the device but keeps its records and audit history."))void action("archive",{id:String(d.id)});}}><UiText value={"Delete (Archive)"} /></button></>}
     </td>
    </tr>)}
    {!displayedDevices.length&&<tr><td colSpan={3+columns.length} style={{padding:16}}>{deviceInventoryUnavailable?tr("Device inventory unavailable. Refresh to retry.","ডিভাইসের তথ্য পাওয়া যাচ্ছে না। আবার রিফ্রেশ করুন।"):tr("No matching registered devices in your permitted scope.","অনুমোদিত এলাকায় কোনো মিল পাওয়া যায়নি।")}</td></tr>}
    </tbody></table></div>
  </section>
  <section style={{padding:13,background:"#e9f6fb",border:"1px solid #b9dae8",borderRadius:10,fontSize:12,color:"#24556c"}}>
   <UiText value={"RouterOS Neighbor Discovery (LLDP/MNDP)-এর প্রমাণ দিয়ে OLT–Router relationship চিহ্নিত করা হয়। এটি একাধিক uplink বা L3 hop-এর সম্পূর্ণ physical topology প্রমাণ করে না। পুরোনো Router Agent-এ neighbor collection না থাকলে সেটি আগে আপডেট করতে হবে। শুধু Router-এর HTTP/HTTPS heartbeat দিয়ে OLT খুঁজে পাওয়া যায় না।"} leadingSpace trailingSpace /></section>
  {routerMetadataUnavailable.length>0&&<section role="status" style={{...card,borderLeft:"4px solid #c5791c",background:"#fffaf1",color:"#80510e"}}><strong><UiText value={"Router inventory loaded; some discovery metadata is unavailable."}/></strong><p style={{...small,margin:"6px 0 0"}}>{routerMetadataUnavailable.map((source,i)=><span key={source}>{i>0?" · ":""}<UiText value={source}/></span>)}</p><p style={{...small,margin:"6px 0 0"}}><UiText value={"Existing routers remain visible. Check the deployment schema and reporting source; do not recreate routers or rotate working tokens."}/></p></section>}
  {(outdatedAgents.length>0||noIp.length>0||noMapping.length>0||sharedManagement.length>0||noDirectNeighbors.length>0||agentReadyWithoutDiscovery.length>0)&&<section style={{...card,borderLeft:"4px solid #c5791c",background:"#fffaf1"}}>
   <h2 style={{fontSize:17,margin:"0 0 7px"}}><UiText value={"Why are Router / OLT matches showing zero?"} /></h2>
   {outdatedAgents.length>0&&<p style={{...small,margin:"5px 0",color:"#80510e"}}>
    <strong>{outdatedAgents.length} <UiText value={"Router Agent(s) do not report neighbor discovery yet."} leadingSpace /></strong> <UiText value={"Current versions:"} leadingSpace trailingSpace />{outdatedAgents.map(r=>r.name+" ("+(r.agent_version||"unknown")+")").join(", ")}<UiText value={". Existing RouterOS Agent must support 1.20 LLDP/ARP reports. GitHub deployment does not upgrade private routers."} trailingSpace /><Link to="/modules/mikrotik" style={{fontWeight:800,color:"#116b6e"}}><UiText value={"Upgrade Agent 1.20"} /></Link><UiText value={"."} trailingSpace /></p>}
   {agentReadyWithoutDiscovery.length>0&&<p style={{...small,margin:"5px 0",color:"#80510e"}}>
    <strong>{agentReadyWithoutDiscovery.length} <UiText value={"upgraded Router Agent(s) have not delivered a recent OLT discovery report."} leadingSpace /></strong> <UiText value={"A working PPPoE poll and a usable LLDP/neighbor report are separate checks."} leadingSpace trailingSpace /></p>}
   {noDirectNeighbors.length>0&&<p style={{...small,margin:"5px 0",color:"#80510e"}}>
    <strong>{noDirectNeighbors.length} <UiText value={"Router(s) sent a discovery report without recognizable OLT peers."} leadingSpace /></strong> <UiText value={"An OLT connected behind a Switch or routed management endpoint might not advertise directly to MikroTik Neighbor Discovery."} leadingSpace trailingSpace /></p>}
   {sharedManagement.length>0&&<p style={{...small,margin:"5px 0",color:"#80510e"}}>
    <strong>{sharedManagement.length} <UiText value={"OLTs use a management host shared with another registered OLT."} leadingSpace /></strong> <UiText value={"Distinct public management ports do not provide unique evidence of a Layer-2 Router/OLT link. Shared-IP matches remain ambiguous until independently verified."} leadingSpace trailingSpace /></p>}
   {noMapping.length>0&&<p style={{...small,margin:"5px 0",color:"#80510e"}}>
    <strong>{noMapping.length} <UiText value={"OLT(s) have no mapped PPPoE customers or existing Router assignment."} leadingSpace /></strong>
    <UiText value={"Customer-to-OLT links must exist through PON mapping or a uniquely matched Customer Device Inventory OLT name before router inference is possible."} leadingSpace trailingSpace /></p>}
   {noIp.length>0&&<p style={{...small,margin:"5px 0",color:"#80510e"}}>
    <strong>{noIp.length} <UiText value={"OLT(s) have no Management Host set."} leadingSpace /></strong> <UiText value={"Router neighbor matching needs a distinct reachable management IP or independently reported device-local IP to verify a registered device."} leadingSpace trailingSpace /></p>}
   <p style={{...small,margin:"6px 0 0"}}><UiText value={"LLDP/MNDP only lists advertised neighbors. OLTs behind a switch or L3 hop may not appear even with an updated Agent. No router settings are modified on this page."} /></p>
  </section>}
  <section style={card}>
   <h2 style={{margin:"0 0 10px",fontSize:17}}><UiText value={"MikroTik Router Discovery Status"} /></h2>
   <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:10}}>
    {routers.map(r=><div key={r.id} style={{padding:12,border:"1px solid #e0e7ed",borderRadius:9}}>
      <div style={{display:"flex",justifyContent:"space-between",gap:8}}><strong>{r.name}</strong><span style={tag(fresh(r.last_discovery_at))}>{fresh(r.last_discovery_at)?ui("Discovery received"):ui("No fresh discovery")}</span></div>
      <p style={{...small,margin:"8px 0 0"}}><UiText value={"Agent"} trailingSpace />{r.agent_version||ui("not reported")} <UiText value={"· Last agent:"} leadingSpace trailingSpace />{bd(r.last_seen_at)}</p>
      <p style={{...small,margin:"4px 0 0"}}><UiText value={"Last discovery:"} trailingSpace />{bd(r.last_discovery_at)} <UiText value={"· Discovery records:"} leadingSpace trailingSpace />{r.last_neighbor_count??"—"}</p>
      <div style={{display:"flex",gap:8,marginTop:10,flexWrap:"wrap"}}>
       <strong style={{...tag(true)}}><UiText value={"OLT linked:"} trailingSpace />{counts(r.id,"olt")}</strong>
       <strong style={{...tag(true)}}><UiText value={"Switch linked:"} trailingSpace />{counts(r.id,"switch")}</strong>
       <span style={tag(false)}><UiText value={"Unmatched hints:"} trailingSpace />{newCandidates.filter(c=>c.router_id===r.id).length}</span>
      </div>
    </div>)}
    {!routers.length&&<p style={small}><UiText value={"No router registered in your permitted Branch/POP. Register or connect an authorized MikroTik Router Agent."} /></p>}
   </div>
  </section>
  <section style={card}>
   <h2 style={{margin:"0 0 8px",fontSize:18}}><UiText value={"OLT → Router Relationships"} /></h2>
   <p style={{...small,margin:"0 0 12px"}}><UiText value={"Router evidence comes from authenticated neighbors; PPPoE customer mappings are a separate inference, not physical link proof. Existing assigned mappings remain untouched."} /></p>
   <div style={{overflowX:"auto"}}><table style={{width:"100%",minWidth:730,fontSize:12,borderCollapse:"collapse"}}>
    <thead><tr style={{background:"#24465f",color:"#fff",textAlign:"left"}}>{["OLT","Neighbor-observed Router","Router Interface / IP","Discovery","Client-derived Router (inferred)","Assigned Router (existing)"].map(x=><th key={x} style={{padding:10}}>{ui(x)}</th>)}</tr></thead>
    <tbody>{olts.map(o=>{
      const rows=(linked.get(o.id)||[]).filter(x=>fresh(x.last_seen_at));
      const uniqueRouterIds=new Set(rows.map(x=>x.router_id));
      const assignedRouter=mapped.get(o.id);
      const evidence=clientEvidence.get(o.id)||[];
      const conflict=uniqueRouterIds.size>1;
      return <tr key={o.id} style={{borderBottom:"1px solid #e3ebf2"}}>
       <td style={{padding:10}}><strong>{o.name}</strong><div style={small}>{[o.vendor,o.model,o.branch_name,o.pop_name].filter(Boolean).join(" · ")}</div><div style={small}><UiText value={"Management:"} trailingSpace />{o.management_host||"—"}{o.management_port?":"+o.management_port:""}</div>{(sharedHostCounts.get((o.management_host||"").trim().toLowerCase())||0)>=2&&<div style={{fontSize:11,color:"#a46619"}}><UiText value={"Shared management host · IP alone ambiguous"} /></div>}</td>
       <td style={{padding:10}}>{rows.length?rows.map((x,i)=><div key={x.router_id+":"+i}><strong>{x.router_name}</strong></div>):"—"}{conflict&&<span style={{color:"#ad3b3b",fontSize:11,fontWeight:800}}><UiText value={"Multiple routers observed — verify uplink"} /></span>}</td>
       <td style={{padding:10}}>{rows.length?rows.map((x,i)=><div key={i}>{x.local_interface||"—"} <UiText value={"·"} leadingSpace trailingSpace />{x.management_ip||"—"}</div>):"—"}</td>
       <td style={{padding:10}}><span style={tag(rows.length>0)}>{rows.length?ui("Observed in last 15m"):ui("Not recently observed")}</span><div style={small}>{rows[0]?bd(rows[0].last_seen_at):"—"}</div></td>
       <td style={{padding:10}}>{evidence.length?evidence.map(r=><div key={r.router_id}><strong>{r.router_name}</strong> <span style={small}><UiText value={"("} />{r.customer_count} <UiText value={"clients ·"} leadingSpace trailingSpace />{r.mapping_sources||ui("Customer records")}<UiText value={")"} /></span></div>):ui("No customer mapping")}{evidence.length>1&&<span style={{fontSize:11,color:"#ad3b3b"}}><UiText value={"Multiple routers carry mapped clients"} /></span>}</td>
       <td style={{padding:10}}>{assignedRouter?.router_name||ui("Not manually mapped")}{assignedRouter&&rows.length&&!rows.some(x=>x.router_id===assignedRouter.mikrotik_router_id)&&<div style={{fontSize:11,color:"#ab3548"}}><UiText value={"Existing mapping differs from observation"} /></div>}</td>
      </tr>
    })}
    {!olts.length&&<tr><td colSpan={6} style={{padding:16,color:"#728092"}}><UiText value={"No registered OLT in your Branch/POP scope. Unmatched candidates appear below when neighbors report them."} /></td></tr>}
    </tbody>
   </table></div>
  </section>
  <section style={card}>
   <h2 style={{margin:"0 0 8px",fontSize:18}}><UiText value={"Legacy OLT Neighbor Hints"} /></h2>
   <p style={{...small,margin:"0 0 12px"}}><UiText value={"Only OLT-looking advertisements or ambiguous management-IP matches are included. Unverified neighbors are not added as OLTs automatically."} /></p>
   <div style={{overflowX:"auto"}}><table style={{width:"100%",minWidth:620,fontSize:12,borderCollapse:"collapse"}}>
    <thead><tr style={{background:"#24465f",color:"#fff",textAlign:"left"}}>{["Router","Advertised Identity / Platform","Management IP / MAC","Interface","Evidence / Seen"].map(x=><th key={x} style={{padding:10}}>{ui(x)}</th>)}</tr></thead>
    <tbody>{candidates.map((x,i)=><tr key={x.router_id+":"+(x.mac_address||x.management_ip||i)} style={{borderBottom:"1px solid #e3ebf2"}}>
      <td style={{padding:10}}>{x.router_name}</td>
      <td style={{padding:10}}><strong>{x.advertised_identity||"—"}</strong><div style={small}>{x.advertised_platform||"—"}</div></td>
      <td style={{padding:10}}>{x.management_ip||"—"}<div style={small}>{x.mac_address||"—"}</div></td>
      <td style={{padding:10}}>{x.local_interface||"—"}</td>
      <td style={{padding:10}}><span style={tag(fresh(x.last_seen_at))}>{x.match_basis==="ambiguous_ip"?ui("Ambiguous IP"):ui("Potential OLT")}</span><div style={small}>{bd(x.last_seen_at)}</div></td>
     </tr>)}
     {!candidates.length&&<tr><td colSpan={5} style={{padding:16,color:"#748293"}}><UiText value={"No unidentified OLT candidates reported yet. The registered router agent must send neighbor observations."} /></td></tr>}
    </tbody></table></div>
  </section>

  <section style={card}>
   <h2 style={{fontSize:18,margin:"0 0 6px"}}><UiText value={"Discovered / Unmatched Candidates · OLT & Switch"} /></h2>
   <p style={small}><UiText value={"Passive LLDP/MNDP + ARP evidence. ARP alone does not prove device type or physical connection; approval is manual."} /></p>
   <div style={{overflowX:"auto"}}><table style={{width:"100%",minWidth:780,fontSize:12,borderCollapse:"collapse"}}>
    <thead><tr style={{background:"#24465f",color:"#fff"}}>{["MikroTik Router","Source / Type","Identity / Platform","Management IP / MAC","Evidence / Seen","Actions"].map(t=><th key={t} style={{textAlign:"left",padding:10}}>{ui(t)}</th>)}</tr></thead>
    <tbody>{newCandidates.map(c=><tr key={c.id} style={{borderBottom:"1px solid #e2e8f0"}}>
     <td style={{padding:10}}>{c.router_name}</td>
     <td style={{padding:10}}>{c.source==="arp"?"ARP":"LLDP/MNDP"} <UiText value={"·"} leadingSpace trailingSpace />{c.device_type_hint==="unknown"?ui("Unverified"):c.device_type_hint.toUpperCase()}</td>
     <td style={{padding:10}}><strong>{c.identity||"—"}</strong><div>{[advertisedVendor(c.identity,c.platform),c.platform].filter((v,i,a)=>v&&a.indexOf(v)===i).join(" · ")||"—"}</div></td>
     <td style={{padding:10}}>{c.management_ip||"—"}<div style={small}>{c.mac_address||"—"}</div></td>
     <td style={{padding:10}}>{c.evidence}<div style={small}>{bd(c.last_seen_at)} <UiText value={"·"} leadingSpace trailingSpace />{c.seen_count} <UiText value={"observations"} leadingSpace /></div></td>
     <td style={{padding:10,whiteSpace:"nowrap"}}>
      {(canManageOlt||canManageSwitch)&&<><button type="button" disabled={pending} onClick={()=>openCandidate(c)} style={{padding:"7px 10px",border:0,borderRadius:7,background:"#0b7666",color:"#fff",marginRight:7}}><UiText value={"Approve & Add"} /></button>
       <button type="button" disabled={pending} onClick={()=>{if(window.confirm("Ignore this discovered candidate? It will not delete a registered device."))void action("ignore",{candidate_id:String(c.id)});}} style={{padding:"7px 10px",borderRadius:7,border:"1px solid #b6c4d1",background:"#fff"}}><UiText value={"Remove / Ignore"} /></button></>}
     </td>
    </tr>)}
    {!newCandidates.length&&<tr><td colSpan={6} style={{padding:16,color:"#64748b"}}><UiText value={routerMetadataUnavailable.includes("OLT / Switch discovery")?"Discovery metadata unavailable; verify the existing schema and reporting source.":"No unmatched candidates yet. Verify the existing Router Agent discovery reports."} /></td></tr>}
    </tbody></table></div>
  </section>
  {(selected||editDevice)&&<div role="dialog" aria-modal="true" aria-label={selected?ui("Approve and add device"):ui("Edit device")} style={{position:"fixed",inset:0,background:"rgba(15,36,52,.64)",zIndex:9999,display:"grid",placeItems:"center",padding:18}}>
   <form onSubmit={e=>{
     e.preventDefault();
     if(selected)void action("approve",{candidate_id:String(selected.id),device_type:modalType,name:modalName,management_ip:modalIp,management_port:modalPort,snmp_community:modalCommunity});
     else if(editDevice)void action("edit",{id:String(editDevice.id),name:modalName,management_host:modalIp,management_port:modalPort,snmp_community:modalCommunity});
   }} style={{...card,width:"min(100%,500px)",display:"grid",gap:12,maxHeight:"90vh",overflowY:"auto"}}>
    <h2 style={{fontSize:18,margin:0}}>{selected?ui("Approve & Add Discovered Device"):ui("Edit Registered Device")}</h2>
    {selected&&<p style={small}><UiText value={"Router"} trailingSpace />{selected.router_name} <UiText value={"·"} leadingSpace trailingSpace />{selected.source} <UiText value={"·"} leadingSpace trailingSpace />{selected.evidence}<UiText value={". Confirm the device identity before approving."} /></p>}
    <label><UiText value={"Device Name"} /><input required maxLength={100} value={modalName} onChange={e=>setModalName(e.target.value)} style={{display:"block",width:"100%",padding:9}}/></label>
    <label><UiText value={"Type"} /><select value={modalType} disabled={!!editDevice} onChange={e=>setModalType(e.target.value as "olt"|"switch")} style={{display:"block",width:"100%",padding:9}}>
       <option value="olt"><UiText value={"OLT"} /></option><option value="switch"><UiText value={"Switch"} /></option></select></label>
    <label><UiText value={"Management IP"} /><input required value={modalIp} onChange={e=>setModalIp(e.target.value)} style={{display:"block",width:"100%",padding:9}}/></label>
    <label>{networkLabel("Management Port")}<input type="number" min={1} max={65535} required value={modalPort} onChange={e=>setModalPort(e.target.value)} style={{display:"block",width:"100%",padding:9}}/></label>
    <label><UiText value={"Read-only SNMP v2c Community (optional)"} /><input type="password" autoComplete="new-password" value={modalCommunity} onChange={e=>setModalCommunity(e.target.value)} style={{display:"block",width:"100%",padding:9}} placeholder={ui("Stored encrypted; leave blank to keep existing secret")}/></label>
    <p style={small}><UiText value={"No RouterOS configuration changes or SNMP SET operation occurs."} /></p>
    <div style={{display:"flex",gap:9,justifyContent:"flex-end"}}>
      <button type="button" disabled={pending} onClick={()=>{setSelected(null);setEditDevice(null);}}><UiText value={"Cancel"} /></button>
      <button type="submit" disabled={pending||!managed(modalType)} style={{padding:"9px 15px",background:"#0b7666",color:"#fff",border:0,borderRadius:7}}>{pending?ui("Saving…"):selected?ui("Approve & Add"):ui("Save Changes")}</button>
    </div>
   </form>
  </div>}
  {notice&&<p role="status" style={{...card,color:"#115e59"}}>{notice}</p>}
  <p style={{...small,margin:0}}><UiText value={"Read-only discovery never changes router configuration or polls SNMP directly; manually approved inventory and router links are audited."} /></p>
 </main>;
}
