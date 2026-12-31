import {hasPermission,type StaffSession} from "./auth.server";
import {installationTenant} from "./installation-identity.server";
import {enterpriseFeatures} from "./enterprise-controls.server";
import {deviceOverrides} from "./device-visibility.server";
import {collectorMasterSql,collectionDeviceSql} from "./collector-policy.server";
import {collectionPreset,type CollectionPolicy} from "./mikrotik-collection";
import {readDeviceSnapshots,type CollectorTelemetryEnv} from "./collector-telemetry.server";

export async function dashboardTenant(env:CollectorTelemetryEnv){
  const tenant=await installationTenant(env);
  const owner=await env.DB.prepare("SELECT tenant_id FROM reseller_wallet_installation WHERE singleton=1").first<{tenant_id:string}>();
  if(owner?.tenant_id!==tenant)throw Response.json({success:false,error:"Installation mismatch."},{status:403,headers:{"Cache-Control":"private, no-store"}});
  return tenant;
}

export type DashboardNetworkRights={permission(key:string):boolean;pathLevel(path:string):number};
export async function dashboardCategories(env:CollectorTelemetryEnv,session:StaffSession,tenant:string,rights:DashboardNetworkRights){
  if(!hasPermission(session,"dashboard.view")||!rights.permission("dashboard.view")||rights.pathLevel("/")<1||rights.pathLevel("/network")<1)return null;
  const [features,disabled]=await Promise.all([enterpriseFeatures(env),deviceOverrides(env.DB,tenant,session.role)]);
  const on=new Set(features.filter(feature=>feature.enabled).map(feature=>feature.id));
  const admin=["admin","super_admin"].includes(session.role);
  const allowed=(family:string,path:string)=>on.has("network_device_workspace")&&!disabled.includes("family."+family)&&
    rights.pathLevel(path)>0&&rights.permission("network."+family+".view")&&(admin||hasPermission(session,"network."+family+".view"));
  const mikrotik=on.has("mikrotik_workspace")&&allowed("mikrotik","/modules/mikrotik");
  const olt=allowed("olt","/network/olt-dashboard"),switchView=allowed("switch","/modules/switches");
  return mikrotik||olt||switchView?{mikrotik,olt,switchView}:null;
}

// Same effective collection policy as routerCollection; never read a paused
// graph, monitoring or ping family just to discard its result afterwards.
export const dashboardCollectionSql=`CASE WHEN (${collectorMasterSql}) AND CASE WHEN r.mikrotik_router_id IS NULL
 THEN (${collectionDeviceSql("telemetry","r.id")}) ELSE (${collectionDeviceSql("inventory","r.mikrotik_router_id")}) END
 THEN COALESCE((SELECT value FROM settings WHERE key='network.mikrotik.collection.inventory.'||r.mikrotik_router_id),
 (SELECT value FROM settings WHERE key='network.mikrotik.collection.telemetry.'||r.id)) ELSE '${JSON.stringify(collectionPreset(false))}' END`;

type Router={id:number;name:string;is_active:number;last_seen_at:string|null};
type Device={id:number;name:string;type:string;device_type:string;status:string|null};
type Traffic={id:number;router_id:number;interface_name:string;rx_bps:number;tx_bps:number;source_timestamp:string;received_at:string};
type MarkedTraffic=Traffic&{global_row:number;device_row:number};
type Snapshot={router_id:number;uptime?:string;received_at:string};
type Ping={id:number;router_id:number;target_key:string;source_timestamp:string;received_at:string;latency_ms:number|null;packet_loss:number|null};
const limit=50,maxRouters=500; // Keep an optional dashboard read below the Worker/D1 request budget.
const chunks=(ids:number[])=>Array.from({length:Math.ceil(ids.length/limit)},(_,i)=>ids.slice(i*limit,(i+1)*limit));
const recentOrder=(a:Traffic,b:Traffic)=>a.source_timestamp===b.source_timestamp?b.id-a.id:a.source_timestamp>b.source_timestamp?-1:1;
const pingOrder=(a:Ping,b:Ping)=>b.source_timestamp.localeCompare(a.source_timestamp)||b.id-a.id;

// The dashboard only consumes 30 overall samples and 24 valid samples on
// each router's newest valid interface. Use the existing indexed latest
// history seeks, preserve the legacy 24h and 2,881/interface eligibility,
// and avoid the unrelated volume/LAG window. The rank check also handles
// malformed historical rates and the one legacy pre-boundary predecessor.
const recent=(alias:string)=>`julianday(${alias}.source_timestamp)>=julianday('now','-24 hours')`;
const valid=(alias:string)=>`${alias}.source_timestamp<>'' AND typeof(${alias}.rx_bps) IN ('integer','real') AND typeof(${alias}.tx_bps) IN ('integer','real')
 AND ${alias}.rx_bps BETWEEN 0 AND 1.7976931348623157e308 AND ${alias}.tx_bps BETWEEN 0 AND 1.7976931348623157e308`;
const newer=(a:string,b:string)=>`(${a}.source_timestamp>${b}.source_timestamp OR (${a}.source_timestamp=${b}.source_timestamp AND ${a}.id>${b}.id))`;
// Only the 2,881st current sample can be displaced by the one
// pre-boundary predecessor. The normal latest reads seek the indexed
// newer timestamp range and short-circuit without scanning for it.
const rankedNewer=(alias:string)=>`SELECT 1 FROM network_traffic_samples n
 WHERE n.router_id=${alias}.router_id AND n.interface_name=${alias}.interface_name
 AND n.source_timestamp>=${alias}.source_timestamp AND ${recent("n")} AND ${newer("n",alias)}`;
const inRank=(alias:string)=>`CASE
 WHEN NOT EXISTS(${rankedNewer(alias)} LIMIT 1 OFFSET 2879) THEN 1
 WHEN EXISTS(${rankedNewer(alias)} LIMIT 1 OFFSET 2880) THEN 0
 ELSE NOT EXISTS(SELECT 1 FROM network_traffic_samples p WHERE p.id=(
   SELECT p2.id FROM network_traffic_samples p2 WHERE p2.router_id=${alias}.router_id AND p2.interface_name=${alias}.interface_name
    AND julianday(p2.source_timestamp)<julianday('now','-24 hours') ORDER BY p2.source_timestamp DESC,p2.id DESC LIMIT 1)
   AND ${newer("p",alias)}) END`;
const trafficQuery=`WITH scope AS MATERIALIZED (SELECT value id FROM json_each(?)),
 global_rows AS MATERIALIZED (
  SELECT t.id FROM scope r CROSS JOIN network_traffic_samples t
  WHERE t.id IN (SELECT x.id FROM network_traffic_samples x WHERE x.router_id=r.id AND ${recent("x")}
   ORDER BY x.source_timestamp DESC,x.id DESC LIMIT 30) ORDER BY t.source_timestamp DESC,t.id DESC LIMIT 30
 ), latest AS MATERIALIZED (
  SELECT r.id router_id,t.interface_name FROM scope r JOIN network_traffic_samples t ON t.id=(
   SELECT x.id FROM network_traffic_samples x WHERE x.router_id=r.id AND ${recent("x")} AND ${valid("x")} AND ${inRank("x")}
   ORDER BY x.source_timestamp DESC,x.id DESC LIMIT 1)
 ), device_rows AS MATERIALIZED (
  SELECT t.id FROM latest r CROSS JOIN network_traffic_samples t
  WHERE t.id IN (SELECT x.id FROM network_traffic_samples x WHERE x.router_id=r.router_id AND x.interface_name=r.interface_name
   AND ${recent("x")} AND ${valid("x")} AND ${inRank("x")} ORDER BY x.source_timestamp DESC,x.id DESC LIMIT 24)
 ), chosen AS (SELECT id FROM global_rows UNION SELECT id FROM device_rows)
 SELECT a.id,a.router_id,a.interface_name,a.rx_bps,a.tx_bps,a.source_timestamp,a.received_at,
  a.id IN (SELECT id FROM global_rows) AS global_row,a.id IN (SELECT id FROM device_rows) AS device_row
 FROM chosen c CROSS JOIN network_traffic_samples a ON a.id=c.id ORDER BY a.source_timestamp DESC,a.id DESC`;

const pingQuery=`WITH targets(target_key) AS (VALUES ('gateway'),('google'),('facebook'),('youtube'),('whatsapp'),('imo'),('cloudflare'))
 SELECT p.id,p.router_id,p.target_key,p.source_timestamp,p.received_at,p.latency_ms,p.packet_loss
 FROM json_each(?) s CROSS JOIN targets t JOIN network_router_ping_samples p ON p.id=(
   SELECT n.id FROM network_router_ping_samples n WHERE n.router_id=s.value AND n.target_key=t.target_key
   ORDER BY n.source_timestamp DESC,n.id DESC LIMIT 1)`;

export async function readDashboardNetworkProjection(env:CollectorTelemetryEnv,routers:Router[],devices:Device[],policies:Map<number,CollectionPolicy>){
  const activeRouters=routers.filter(router=>Number(router.is_active)===1);
  if(activeRouters.length>maxRouters)throw Response.json({success:false,error:"Dashboard telemetry scope exceeds the safe read limit."},{status:503,headers:{"Cache-Control":"private, no-store"}});
  const idsFor=(feature:keyof CollectionPolicy)=>[...new Set(activeRouters.filter(router=>policies.get(Number(router.id))?.[feature]).map(router=>Number(router.id)))];
  const graphIds=idsFor("graph"),pingIds=idsFor("ping"),monitorIds=idsFor("monitoring");
  const globalTraffic:Traffic[]=[],deviceTraffic=new Map<number,Traffic>(),pings=new Map<string,Ping>(),snapshots:Snapshot[]=[];
  // Sequential chunks bound parallelism; no unbounded IN parameters or
  // per-router network requests. The legacy status view remains unchanged.
  const graph=async()=>{for(const ids of chunks(graphIds)){
    const {results}=await env.DB.prepare(trafficQuery).bind(JSON.stringify(ids)).all<MarkedTraffic>();
    for(const {global_row,device_row,...sample} of results){
      if(global_row)globalTraffic.push(sample);
      if(device_row)deviceTraffic.set(sample.id,sample);
    }
  }};
  const ping=async()=>{for(const ids of chunks(pingIds)){
    const {results}=await env.DB.prepare(pingQuery).bind(JSON.stringify(ids)).all<Ping>();
    for(const sample of results){
      const key=sample.target_key,previous=pings.get(key);
      if(!previous||pingOrder(sample,previous)<0)pings.set(key,sample);
    }
  }};
  const monitor=async()=>{for(const ids of chunks(monitorIds)){
    const rows=env.COLLECTOR_TELEMETRY_MODE
      ?await readDeviceSnapshots<Snapshot>(env,"router_snapshot",ids)
      :(await env.DB.prepare("SELECT router_id,uptime,received_at FROM network_router_telemetry WHERE router_id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ids)).all<Snapshot>()).results;
    const allowed=new Set(ids);
    for(const row of rows)if(allowed.has(row.router_id))snapshots.push({router_id:row.router_id,uptime:row.uptime,received_at:row.received_at});
  }};
  await Promise.all([graph(),ping(),monitor()]);
  for(const sample of globalTraffic.sort(recentOrder).slice(0,30))deviceTraffic.set(sample.id,sample);
  return {success:true,routers:activeRouters.map(({id,name,is_active,last_seen_at})=>({id,name,is_active,last_seen_at})),
    devices:devices.map(({id,name,type,device_type,status})=>({id,name,type,device_type,status})),
    trafficSamples:[...deviceTraffic.values()].sort(recentOrder),pingSamples:[...pings.values()],telemetry:snapshots};
}
