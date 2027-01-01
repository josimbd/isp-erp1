import type { CollectorTelemetryEnv } from "../lib/collector-telemetry.server";
import {canManageCollector,canOperateCollector} from "../lib/collector-profiles.server";
import {hardwareAccess} from "../lib/hardware-permissions.server";
import {hardwareAllowed,deviceRight} from "../lib/hardware-permissions";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { digestHex, getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { encryptNmsSnmpCredential, oracleSyncAdmin, oracleRouterAdmin } from "../lib/nms-snmp-secret.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { loadClientNetworkObservations } from "../lib/online-client-monitoring.server";
import { VERIFIED_CUSTOMER_ONU_SQL } from "../lib/verified-customer-onu.server";
import { moduleAccess } from "../lib/module-access.server";

const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
// Splitters, cable routes and ONU paths belong to the Fiber module, not to monitoring.
const fiberOperation=/^(?:gis_|(?:create_splitter|delete_splitter|save_fiber_route|save_onu_path)$)/;
const fiberOff=()=>json({success:false,error:"Fiber management is off for this ISP"},403);
const admin=(s:any)=>s.role==="admin"||s.role==="super_admin";
const can=(s:any,p:string)=>admin(s)||hasPermission(s,p);
const int=(v:unknown)=>{const n=Number(v);return Number.isSafeInteger(n)&&n>0?n:null;};
const text=(v:unknown,max=160)=>typeof v==="string"&&v.trim()?v.trim().slice(0,max):null;
const operationalDeviceFields=["id","name","type","brand","model","vendor","device_type","mikrotik_router_id","status","branch_id","pop_id","latitude","longitude"];
const operationalAgentFields=["id","router_device_id","router_name","is_active","last_seen_at","created_at"];
const snapshotFields=["serial_number","learned_mac","status","rx_power_dbm","tx_power_dbm","client_code","user_name","client_name","client_mac_address","ip_address","olt_port","last_deregister_time","distance_m","last_deregister_reason","description","olt_label","last_seen_at","pon_port_key","onu_key","synced_at"];
function pickFields(row:Record<string,unknown>,keys:string[]){
 return Object.fromEntries(keys.filter(key=>Object.hasOwn(row,key)).map(key=>[key,row[key]]));
}
function previousSnapshot(raw:unknown){
 try{
  const row=typeof raw==="string"?JSON.parse(raw):null;
  if(!row||typeof row!=="object"||Array.isArray(row))return null;
  return JSON.stringify(Object.fromEntries(Object.entries(pickFields(row,snapshotFields)).filter(([,v])=>v===null||typeof v==="string"||typeof v==="number"&&Number.isFinite(v))));
 }catch{return null;}
}
function alertSummary(rule:unknown,kind:unknown){
 if(kind==="support_pon")return "PON connection alert";
 if(rule==="device_down"||kind==="interface"||kind==="collector_host")return "Device connection alert";
 if(rule==="high_temperature"||kind==="sensor")return "High device temperature";
 if(rule==="onu_power"||kind==="onu")return "ONU optical power alert";
 if(rule==="group_power_drop"||kind==="splitter")return "Group optical power alert";
 return "Network alert";
}
function alertTimestamp(value:unknown){
 return typeof value==="string"&&value.length<=40&&/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/.test(value)&&Number.isFinite(Date.parse(value))?value:null;
}
function alertPayload(row:Record<string,unknown>,technical:boolean,deviceName:unknown,knownPon=false){
 const kind=typeof row.entity_kind==="string"&&["device","interface","sensor","onu","splitter","collector_host","support_pon"].includes(row.entity_kind)?row.entity_kind:null;
 const delivery=typeof row.delivery_status==="string"&&["pending","sent","failed","disabled","claimed","unknown","skipped"].includes(row.delivery_status)?row.delivery_status:null;
 return {
  ...pickFields(row,["id","device_id","severity"]),detected_at:alertTimestamp(row.detected_at),resolved_at:alertTimestamp(row.resolved_at),device_name:deviceName,
  entity_kind:kind,
  entity_key:typeof row.entity_key==="string"&&(technical||(knownPon&&kind==="support_pon"))?row.entity_key:null,
  message:technical&&typeof row.message==="string"?row.message:alertSummary(row.rule_type,kind),
  ...(technical?{delivery_status:delivery}:{})
 };
}
const routerSnmpLink=`lower(coalesce(d.device_type,d.type,'')) IN ('router','mikrotik') AND lower(coalesce(d.status,''))<>'archived'
 AND EXISTS(SELECT 1 FROM erp_mikrotik_routers r WHERE r.id=d.mikrotik_router_id AND r.is_active=1 AND r.branch_id IS d.branch_id AND r.pop_id IS d.pop_id)
 AND (SELECT count(*) FROM network_devices same WHERE same.mikrotik_router_id=d.mikrotik_router_id AND lower(coalesce(same.status,''))<>'archived')=1`;
async function audit(db:D1Database,staffId:number,action:string,entity:string,id:string|number|null,after:unknown){await db.prepare("INSERT INTO nms_audit_logs(actor_staff_id,action,entity_type,entity_id,after_json) VALUES(?,?,?,?,?)").bind(staffId,action,entity,id==null?null:String(id),JSON.stringify(after)).run();}
async function deviceInScope(db:D1Database,session:any,id:number){
 const d=await db.prepare("SELECT lower(coalesce(device_type,type)) kind,branch_id,pop_id FROM network_devices WHERE id=?").bind(id).first<{kind:string;branch_id:number|null;pop_id:number|null}>();
 const right=d&&deviceRight(d.kind,"edit");return !!(d&&right&&hardwareAllowed(await hardwareAccess(db,session),right,d.branch_id,d.pop_id));
}

export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv & CollectorTelemetryEnv, session=await getStaffSession(env,request);
 if(!session)return json({success:false,error:"Authentication required"},401);
 if(!can(session,"network.nms.view"))return json({success:false,error:"NMS view permission required"},403);
 // A row popover receives only this authorized customer's measurements. Keep
 // this branch before the existing whole-network dashboard reads.
 const query=new URL(request.url);
 if(query.searchParams.get("view")==="fiber_gis")return (await moduleAccess(env)).has("fiber")?(await import("../lib/fiber-gis.server")).gisView(env,session):fiberOff();
 if(query.searchParams.get("view")==="customer"){
  if(!can(session,"customers.view"))return json({success:false,error:"Customer view permission required"},403);
  const customerId=int(query.searchParams.get("customer_id"));
  if(!customerId)return json({success:false,error:"Valid customer_id is required"},400);
  const access=await hardwareAccess(env.DB,session);
  const allBranches=access.head,customerScope=allBranches?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL;
  const customer=await env.DB.prepare("SELECT c.id FROM customers c WHERE c.id=? AND c.archived_at IS NULL"+customerScope)
    .bind(customerId,...(allBranches?[]:[session.staffId])).first<{id:number}>();
  if(!customer)return json({success:false,error:"Customer not found"},404);
  let optical:any=null,opticalState="unmapped";
  try{
   const count=await env.DB.prepare("SELECT COUNT(*) AS count FROM nms_onu_pppoe_mappings WHERE customer_id=? AND confidence IN ('manual','auto_mac')").bind(customerId).first<{count:number}>();
   if(Number(count?.count)>1)opticalState="ambiguous";
   else if(Number(count?.count)===1){
    const record=await env.DB.prepare(`SELECT d.name AS olt_name,o.pon_port_key,o.onu_key,o.serial_number,
      o.learned_mac AS mac_address,o.distance_m,o.rx_power_dbm,o.tx_power_dbm,o.status,o.last_seen_at,m.confidence
      FROM nms_onu_pppoe_mappings m JOIN customers c ON c.id=m.customer_id AND c.archived_at IS NULL
      LEFT JOIN packages p ON p.id=c.package_id
      JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id) AND r.is_active=1
      JOIN nms_olt_onus o ON o.id=m.onu_id JOIN network_devices d ON d.id=o.olt_device_id
      WHERE m.customer_id=? AND ${VERIFIED_CUSTOMER_ONU_SQL}
      LIMIT 1`).bind(customerId,allBranches?1:0,session.staffId).first<any>();
    if(record){
     const timestamp=String(record.last_seen_at||"").replace(" ","T"),seen=Date.parse(/(?:Z|[+-]\d\d:\d\d)$/i.test(timestamp)?timestamp:timestamp+"Z"),now=Date.now();
     opticalState=!Number.isFinite(seen)||seen>now?"unknown":seen<now-300_000?"stale":"fresh";
     const numeric=(value:unknown)=>value!==null&&value!==undefined&&Number.isFinite(Number(value))?Number(value):null;
     optical={...record,distance_m:numeric(record.distance_m),rx_power_dbm:numeric(record.rx_power_dbm),tx_power_dbm:numeric(record.tx_power_dbm)};
    }else opticalState="unverified";
   }
  }catch{opticalState="unavailable";}
  const network=await loadClientNetworkObservations(env.DB,[customerId],{staffId:session.staffId,allBranches},false,Date.now(),true);
  const observation=network.observations.get(customerId);
  return json({success:true,customer_id:customerId,optical_state:opticalState,optical,
    traffic:{download_bps:observation?.download_bps??null,upload_bps:observation?.upload_bps??null,sampled_at:observation?.rate_sampled_at??null,history:observation?.rate_history||[],state:observation?.ip_state||"unavailable"}});
 }
 const access=await hardwareAccess(env.DB,session);
 const operational=query.searchParams.get("view")==="operations";
 const connectionDetails=!operational&&(can(session,"network.nms.devices.manage")||can(session,"network.nms.snmp.manage"));
 const agentDetails=!operational&&can(session,"network.nms.devices.manage");
 const alertDetails=!operational&&can(session,"network.nms.alerts.manage");
 const auditDetails=!operational&&can(session,"network.nms.audit.view");
 const restricted=!access.head, scope=`(?=1 OR EXISTS(SELECT 1 FROM enterprise_staff_scopes sc LEFT JOIN scope_hardware_permissions hp
 ON hp.scope=CASE WHEN sc.pop_id IS NULL THEN 'branch:'||sc.branch_id ELSE 'pop:'||sc.pop_id END
 WHERE sc.staff_id=? AND sc.branch_id IS d.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=d.pop_id)
 AND (hp.scope IS NULL OR EXISTS(SELECT 1 FROM json_each(hp.grants_json) j WHERE j.value=(CASE lower(coalesce(d.device_type,d.type)) WHEN 'router' THEN 'mikrotik' ELSE lower(coalesce(d.device_type,d.type)) END)||'.view'))))`;
 const bindScope=restricted?[0,session.staffId]:[1,session.staffId];
 if(env.COLLECTOR_TELEMETRY_MODE&&query.searchParams.has("metric")){
  if(!can(session,"network.nms.graphs.view"))return json({success:false,error:"NMS graph permission required"},403);
  const device=int(query.searchParams.get("device_id")),metric=text(query.searchParams.get("metric"),80);
  const entity=text(query.searchParams.get("entity_key"),120)||"",range=query.searchParams.get("range")||"24h";
  if(!device||!metric)return json({success:false,error:"Device and metric required"},400);
  const visible=await env.DB.prepare(`SELECT d.id FROM network_devices d WHERE d.id=? AND ${scope}`).bind(device,...bindScope).first();
  if(!visible)return json({success:false,error:"Device is outside your assigned Branch/POP scope."},403);
  const canExport=can(session,"network.graphs.export"),format=query.searchParams.get("format");
  if(format&&!canExport)return json({success:false,error:"Graph export permission required"},403);
  if(format&&!["csv","json"].includes(format))return json({success:false,error:"Invalid export format"},400);
  let start="",end="",bucket="raw";
  if(range==="custom"){
   const from=query.searchParams.get("from")||"",to=query.searchParams.get("to")||"";
   const day=(d:string)=>{const stamp=Date.parse(d+"T00:00:00Z");return /^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(stamp)&&new Date(stamp).toISOString().slice(0,10)===d?stamp:NaN;};
   const first=day(from),last=day(to);
   if(!Number.isFinite(first)||!Number.isFinite(last)||first>last)return json({success:false,error:"Invalid custom graph dates"},400);
   start=new Date(first).toISOString();end=new Date(last+86400000).toISOString();
   if(last-first>=7*86400000)bucket="day";
  }else if(range==="lifetime")bucket="day";
  else{
   const hours:Record<string,number>={"1h":1,"24h":24,"7d":168,"30d":720,"1y":8760};
   if(!Object.hasOwn(hours,range))return json({success:false,error:"Invalid graph range"},400);
   start=new Date(Date.now()-hours[range]*3600000).toISOString();
   if(range==="1y"||range==="30d")bucket="day";
   else if(range==="7d")bucket="hour";
  }
  try{
   const {readNmsHistory}=await import("../lib/collector-telemetry.server");
   const graph=await readNmsHistory(env,device,{metric,entity,start,end,bucket});
   const headers={"Cache-Control":"private, no-store"};
   if(format==="csv"){
    const cell=(v:unknown)=>{const value=String(v??"");return '"'+(/^\s*[=@+-]/.test(value)?"'":"")+value.replaceAll('"','""')+'"';};
    const csv=["source_timestamp,metric_value,metric_text",...graph.map(row=>[row.source_timestamp,row.metric_value,row.metric_text].map(cell).join(","))].join("\r\n");
    return new Response(csv,{headers:{...headers,"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="nms-history.csv"'}});
   }
   return Response.json({success:true,graph,canExport},{headers:format==="json"
     ? {...headers,"Content-Disposition":'attachment; filename="nms-history.json"'}:headers});
  }catch{return json({success:false,error:"Collector NMS history unavailable."},503);}
 }
 const fiber=(await moduleAccess(env)).has("fiber");
 const [devices,agents,onus,alerts,splitters,fiberRoutes,auditLogs,interfaces]=await Promise.all([
  env.DB.prepare(`SELECT d.id,d.name,d.type,d.brand,d.model,d.vendor,d.management_host,d.management_port,d.firmware_version,d.device_type,d.mikrotik_router_id,d.ip_address,d.status,d.branch_id,d.pop_id,loc.latitude,loc.longitude,COALESCE(s.connection_mode,'outbound_agent') connection_mode,s.snmp_version,s.snmp_port,s.polling_enabled,s.updated_at,CASE WHEN ${routerSnmpLink} THEN 1 ELSE 0 END AS router_snmp_linked FROM network_devices d LEFT JOIN nms_device_settings s ON s.device_id=d.id LEFT JOIN device_locations loc ON loc.device_id=d.id WHERE ${scope} ORDER BY d.name LIMIT 500`).bind(...bindScope).all(),
  env.DB.prepare(`SELECT a.id,a.router_device_id,d.name router_name,a.agent_name,a.is_active,a.last_seen_at,a.last_error,a.created_at FROM nms_agent_registrations a JOIN network_devices d ON d.id=a.router_device_id WHERE ${scope} ORDER BY a.created_at DESC LIMIT 100`).bind(...bindScope).all(),
  env.DB.prepare(`SELECT o.id,o.olt_device_id,COALESCE(d.model,d.name) olt_name,o.olt_label,CASE WHEN COALESCE(d.management_host,d.ip_address) IS NULL THEN NULL WHEN d.management_port IS NULL THEN COALESCE(d.management_host,d.ip_address) ELSE COALESCE(d.management_host,d.ip_address)||':'||d.management_port END olt_ip_address,o.pon_port_key,o.onu_key,o.client_code,o.user_name,o.client_name,o.client_mac_address,o.ip_address,o.olt_port,o.serial_number,o.learned_mac,o.status,o.rx_power_dbm,o.tx_power_dbm,o.last_deregister_time,o.distance_m,o.last_deregister_reason,o.description,o.last_seen_at,m.customer_id,COALESCE(c.client_code,CAST(m.customer_id AS TEXT),o.client_code) resolved_client_code,COALESCE(m.pppoe_username,o.user_name) resolved_user_name,COALESCE(c.name,o.client_name) resolved_client_name,COALESCE(m.caller_id_mac,o.client_mac_address) resolved_client_mac,o.olt_label resolved_olt_label,prev.snapshot_at previous_synced_at,prev.snapshot_json previous_snapshot,m.pppoe_username,m.confidence,m.router_bridge_interface,m.router_vlan_id,p.leaf_splitter_id,p.expected_rx_dbm FROM nms_olt_onus o JOIN network_devices d ON d.id=o.olt_device_id LEFT JOIN nms_onu_pppoe_mappings m ON m.onu_id=o.id LEFT JOIN customers c ON c.id=m.customer_id LEFT JOIN nms_onu_paths p ON p.onu_id=o.id LEFT JOIN nms_olt_onu_previous_snapshots prev ON prev.onu_id=o.id WHERE ${scope} ORDER BY o.last_seen_at DESC LIMIT 300`).bind(...bindScope).all(),
  env.COLLECTOR_TELEMETRY_MODE?Promise.resolve({results:[]}):env.DB.prepare(`SELECT e.id,e.device_id,e.entity_kind,e.entity_key,e.severity,e.message,e.detected_at,e.resolved_at,e.delivery_status,d.name device_name,r.rule_type,CASE WHEN e.entity_kind='support_pon' AND (EXISTS(SELECT 1 FROM nms_olt_onus onu WHERE onu.olt_device_id=d.id AND onu.pon_port_key=e.entity_key) OR EXISTS(SELECT 1 FROM nms_splitters sp WHERE sp.parent_olt_device_id=d.id AND sp.parent_pon_key=e.entity_key)) THEN 1 ELSE 0 END known_pon FROM nms_alert_events e LEFT JOIN network_devices d ON d.id=e.device_id LEFT JOIN nms_alert_rules r ON r.id=e.rule_id WHERE ((d.id IS NULL AND ?=1) OR (d.id IS NOT NULL AND ${scope})) ORDER BY e.detected_at DESC LIMIT 100`).bind(Number(access.head),...bindScope).all(),
  !fiber?Promise.resolve({results:[]}):env.DB.prepare(`WITH RECURSIVE visible_splitters(id,branch_id,pop_id) AS (
   SELECT root.id,root.branch_id,root.pop_id FROM nms_splitters root JOIN network_devices d ON d.id=root.parent_olt_device_id
   WHERE root.parent_splitter_id IS NULL AND root.branch_id IS d.branch_id AND root.pop_id IS d.pop_id AND ${scope}
   UNION
   SELECT child.id,child.branch_id,child.pop_id FROM nms_splitters child JOIN visible_splitters parent ON parent.id=child.parent_splitter_id
   WHERE child.branch_id IS parent.branch_id AND child.pop_id IS parent.pop_id
  ) SELECT s.id,s.name,s.split_ratio,s.parent_olt_device_id,s.parent_pon_key,s.parent_splitter_id,s.fiber_length_m,s.fusion_splice_count,s.latitude,s.longitude,max(0,cast(substr(s.split_ratio,3) AS INTEGER)-(SELECT COUNT(*) FROM nms_onu_paths path WHERE path.leaf_splitter_id=s.id)-(SELECT COUNT(*) FROM nms_splitters child WHERE child.parent_splitter_id=s.id)) AS free_ports FROM nms_splitters s WHERE (?=1 OR s.id IN (SELECT id FROM visible_splitters)) ORDER BY s.name LIMIT 300`).bind(...bindScope,Number(access.head)).all(),
  !fiber?Promise.resolve({results:[]}):env.DB.prepare(`SELECT fr.id,fr.name,fr.from_device_id,fr.to_device_id,fr.core_count,fr.path_coordinates,fr.color,fr.cable_length_m,fr.status FROM fiber_routes fr WHERE (?=1 OR (EXISTS(SELECT 1 FROM network_devices d WHERE d.id=fr.from_device_id AND ${scope}) AND EXISTS(SELECT 1 FROM network_devices d WHERE d.id=fr.to_device_id AND ${scope}))) ORDER BY fr.name LIMIT 500`).bind(Number(access.head),...bindScope,...bindScope).all(),
  auditDetails?env.DB.prepare("SELECT l.id,l.actor_staff_id,st.name actor_name,l.action,l.entity_type,l.entity_id,CASE WHEN ?=1 THEN l.after_json ELSE NULL END AS after_json,l.created_at FROM nms_audit_logs l LEFT JOIN staff st ON st.id=l.actor_staff_id WHERE (?=1 OR l.actor_staff_id=?) ORDER BY l.created_at DESC LIMIT 100").bind(Number(access.head),Number(access.head),session.staffId).all():Promise.resolve({results:[]})
  ,env.DB.prepare(`SELECT i.device_id,d.name device_name,i.if_index,i.if_name,i.if_descr,i.if_type,i.oper_status,i.last_sample_at FROM nms_discovered_interfaces i JOIN network_devices d ON d.id=i.device_id WHERE ${scope} ORDER BY d.name,i.if_index LIMIT 2000`).bind(...bindScope).all()
 ]);
 const url=new URL(request.url), deviceId=int(url.searchParams.get("device_id")), metricKey=text(url.searchParams.get("metric"),80), entityKey=text(url.searchParams.get("entity_key"),120), range=text(url.searchParams.get("range"),20)||"24h",customFrom=url.searchParams.get("from")||"",customTo=url.searchParams.get("to")||"";
 let graph:any[]=[];
 if(deviceId&&metricKey){if(!can(session,"network.nms.graphs.view"))return json({success:false,error:"NMS graph permission required"},403);const visible=(devices.results||[]).some((d:any)=>Number(d.id)===deviceId);if(!visible)return json({success:false,error:"Device is outside your assigned Branch/POP scope."},403);const match="device_id=? AND metric_key=? AND (? IS NULL OR entity_key=?)";let rows:any;if(range==="custom"){const valid=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v+"T00:00:00Z"))&&new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v;if(!valid(customFrom)||!valid(customTo)||customFrom>customTo)return json({success:false,error:"Custom graph range needs valid from/to dates"},400);rows=await env.DB.prepare(`SELECT source_timestamp,metric_value,metric_text FROM nms_metric_samples WHERE ${match} AND source_timestamp>=? AND source_timestamp<datetime(?,'+1 day') AND source_timestamp>=datetime('now','-30 days') UNION ALL SELECT bucket_at AS source_timestamp,avg_value AS metric_value,NULL AS metric_text FROM nms_metric_hourly WHERE ${match} AND bucket_at>=? AND bucket_at<datetime(?,'+1 day') AND bucket_at>=datetime('now','-365 days') AND bucket_at<datetime('now','-30 days') UNION ALL SELECT bucket_date AS source_timestamp,avg_value AS metric_value,NULL AS metric_text FROM nms_metric_daily WHERE ${match} AND bucket_date>=? AND bucket_date<=? AND bucket_date<date('now','-365 days') ORDER BY source_timestamp LIMIT 2000`).bind(deviceId,metricKey,entityKey,entityKey,customFrom,customTo,deviceId,metricKey,entityKey,entityKey,customFrom,customTo,deviceId,metricKey,entityKey,entityKey,customFrom,customTo).all();}else if(range==="1y"){rows=await env.DB.prepare(`SELECT source_timestamp,metric_value,metric_text FROM nms_metric_samples WHERE ${match} AND source_timestamp>=datetime('now','-30 days') UNION ALL SELECT bucket_at AS source_timestamp,avg_value AS metric_value,NULL AS metric_text FROM nms_metric_hourly WHERE ${match} AND bucket_at>=datetime('now','-365 days') AND bucket_at<datetime('now','-30 days') ORDER BY source_timestamp LIMIT 2000`).bind(deviceId,metricKey,entityKey,entityKey,deviceId,metricKey,entityKey,entityKey).all();}else if(range==="lifetime"){rows=await env.DB.prepare(`SELECT source_timestamp,metric_value,metric_text FROM nms_metric_samples WHERE ${match} AND source_timestamp>=datetime('now','-30 days') UNION ALL SELECT bucket_at AS source_timestamp,avg_value AS metric_value,NULL AS metric_text FROM nms_metric_hourly WHERE ${match} AND bucket_at>=datetime('now','-365 days') AND bucket_at<datetime('now','-30 days') UNION ALL SELECT bucket_date AS source_timestamp,avg_value AS metric_value,NULL AS metric_text FROM nms_metric_daily WHERE ${match} AND bucket_date<date('now','-365 days') ORDER BY source_timestamp LIMIT 2000`).bind(deviceId,metricKey,entityKey,entityKey,deviceId,metricKey,entityKey,entityKey,deviceId,metricKey,entityKey,entityKey).all();}else{const duration:Record<string,string>={"1h":"-1 hour","24h":"-1 day","7d":"-7 days","30d":"-30 days"};const since=duration[range]||duration["24h"];rows=await env.DB.prepare(`SELECT source_timestamp,metric_value,metric_text FROM nms_metric_samples WHERE ${match} AND source_timestamp>=datetime('now',?) ORDER BY source_timestamp LIMIT 2000`).bind(deviceId,metricKey,entityKey,entityKey,since).all();}graph=rows.results||[];}
 let displayOnus=onus.results||[];
 if(env.COLLECTOR_TELEMETRY_MODE&&displayOnus.length){
  displayOnus=displayOnus.map(onu=>onu.confidence==="manual"||onu.confidence==="unlinked"?onu:{
   ...onu,confidence:null,customer_id:null,pppoe_username:null,resolved_user_name:null,
   resolved_client_name:null,resolved_client_code:null,resolved_client_mac:null});
  try{
   const ids=[...new Set(displayOnus.map(onu=>Number(onu.olt_device_id)))];
   const links=await env.DB.prepare(`SELECT DISTINCT d.id AS device_id,r.id AS router_id
       FROM network_device_router_links link JOIN network_devices d ON d.id=link.device_id
       JOIN erp_mikrotik_routers m ON m.id=link.router_id AND m.is_active=1
       JOIN network_ingest_routers r ON r.mikrotik_router_id=m.id AND r.is_active=1
       WHERE d.id IN (SELECT value FROM json_each(?)) AND link.removed_at IS NULL
          AND d.branch_id IS m.branch_id AND d.pop_id IS m.pop_id LIMIT 251`)
     .bind(JSON.stringify(ids)).all<{device_id:number;router_id:number}>();
   if(links.results.length<=250){
    const {readCollectorOnuMatches}=await import("../lib/collector-telemetry.server");
    const matches=await readCollectorOnuMatches(env,links.results);
    const linked=new Set(links.results.map(link=>link.device_id+":"+link.router_id));
    const candidates=matches.filter(row=>linked.has(row.device_id+":"+row.router_id));
    const verified=await env.DB.prepare(`SELECT json_extract(h.value,'$.device_id') AS device_id,
        json_extract(h.value,'$.pon') AS pon,json_extract(h.value,'$.onu') AS onu,
        json_extract(h.value,'$.mac') AS mac,c.id,c.name,c.client_code,c.username
      FROM json_each(?) h
      JOIN customers c ON c.id=json_extract(h.value,'$.customer_id') AND c.archived_at IS NULL
      LEFT JOIN packages p ON p.id=c.package_id
      JOIN network_ingest_routers r ON r.id=json_extract(h.value,'$.router_id') AND r.is_active=1
        AND r.mikrotik_router_id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)
      WHERE lower(c.protocol_type)='pppoe'`).bind(JSON.stringify(candidates)).all<{
       device_id:number;pon:string;onu:string;mac:string;id:number;name:string;client_code:string|null;username:string;
      }>();
    const key=(device:unknown,pon:unknown,onu:unknown)=>JSON.stringify([Number(device),pon,onu]);
    const auto=new Map(verified.results.map(row=>[key(row.device_id,row.pon,row.onu),row]));
    displayOnus=displayOnus.map(onu=>{
     if(onu.confidence==="manual"||onu.confidence==="unlinked")return onu;
     const match=auto.get(key(onu.olt_device_id,onu.pon_port_key,onu.onu_key));
     return {...onu,confidence:match?"auto_mac":null,customer_id:match?.id??null,
      pppoe_username:match?.username??null,resolved_user_name:match?.username??null,
      resolved_client_name:match?.name??null,resolved_client_code:match?.client_code??null,
      resolved_client_mac:match?.mac??null};
    });
   }
  }catch{return json({success:false,error:"Collector ONU matches unavailable."},503);}
 }
 const deviceRows=devices.results||[];
 const deviceById=new Map(deviceRows.map(row=>[Number(row.id),row]));
 function mayEditDevice(id:unknown){
  const row=deviceById.get(Number(id));
  const right=row&&deviceRight(String(row.device_type||row.type||"").toLowerCase(),"edit");
  return !!(row&&right&&hardwareAllowed(access,right,row.branch_id as number|null,row.pop_id as number|null));
 }
 const displayDevices=deviceRows.map(row=>connectionDetails&&mayEditDevice(row.id)?row:pickFields(row,operationalDeviceFields));
 const displayAgents=(agents.results||[]).map(row=>agentDetails&&mayEditDevice(row.router_device_id)?row:pickFields(row,operationalAgentFields));
 const safeOnus=displayOnus.map(row=>{
  const {olt_ip_address,previous_snapshot,...rest}=row;
  return {...rest,...(connectionDetails&&mayEditDevice(row.olt_device_id)?{olt_ip_address}:{}),previous_snapshot:previousSnapshot(previous_snapshot)};
 });
 let displayAlerts:unknown[]=(alerts.results||[]).map(row=>alertPayload(row,alertDetails,row.device_name,Number(row.known_pon)===1));
 if(env.COLLECTOR_TELEMETRY_MODE){
  try{
   const {readNmsSampleAlerts}=await import("../lib/collector-telemetry.server");
   const names=new Map((devices.results||[]).map(d=>[Number(d.id),String(d.name)]));
   const rules=await env.DB.prepare(`SELECT r.id FROM nms_alert_rules r WHERE r.is_enabled=1 AND EXISTS(
     SELECT 1 FROM network_devices d WHERE d.id IN (SELECT value FROM json_each(?))
       AND (r.branch_id IS NULL OR r.branch_id=d.branch_id) AND (r.pop_id IS NULL OR r.pop_id=d.pop_id)
    ) ORDER BY r.id LIMIT 500`).bind(JSON.stringify([...names.keys()])).all<{id:number}>();
   displayAlerts=(await readNmsSampleAlerts(env,[...names.keys()],rules.results.map(rule=>rule.id)))
     .filter(row=>row&&Number.isSafeInteger(row.id)&&Number(row.id)>0&&names.has(row.device_id)&&(row.severity==="critical"||row.severity==="warning")&&alertTimestamp(row.detected_at)!==null&&(row.resolved_at===null||alertTimestamp(row.resolved_at)!==null))
     .map(row=>alertPayload(row,alertDetails,names.get(row.device_id)));
  }catch{return json({success:false,error:"Collector NMS alerts unavailable."},503);}
 }
 return json({success:true,devices:displayDevices,agents:displayAgents,onus:safeOnus,alerts:displayAlerts,splitters:splitters.results||[],fiberRoutes:fiberRoutes.results||[],auditLogs:auditLogs.results||[],interfaces:interfaces.results||[],graph,permissions:{fiber,enrollInventory:admin(session),manageOracleSync:canManageCollector(env,session),manageDevices:can(session,"network.nms.devices.manage"),manageTopology:can(session,"network.nms.topology.manage"),manageSnmp:can(session,"network.nms.snmp.manage"),viewGraphs:can(session,"network.nms.graphs.view"),viewAudit:can(session,"network.nms.audit.view"),manageAlerts:can(session,"network.nms.alerts.manage")}});
}

export async function action({request,context}:ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv, session=await getStaffSession(env,request);
 if(!session)return json({success:false,error:"Authentication required"},401);
 if(!isSameOrigin(request))return json({success:false,error:"Cross-origin request blocked"},403);
 let body:any;try{body=await request.json();}catch{return json({success:false,error:"Malformed JSON"},400);}
 const operation=text(body?.operation,50);
 if(operation&&fiberOperation.test(operation)&&!(await moduleAccess(env)).has("fiber"))return fiberOff();
 if(operation?.startsWith("gis_"))return (await import("../lib/fiber-gis.server")).gisWrite(env,session,body);
 if(operation?.startsWith("oracle_router_")){
   if(!admin(session)||!hasPermission(session,"network.mikrotik.manage"))return json({success:false,error:"Administrator MikroTik management permission required"},403);
   if(operation==="oracle_router_stage"&&!canManageCollector(env,session)){
     const state=await oracleSyncAdmin(env,session.staffId,{operation:"oracle_sync_status"});
     if(!state.ok||!((await state.json()) as {registered:boolean}).registered)return json({success:false,error:"The platform Super Admin must enroll the Collector first."},403);
   }
   return oracleRouterAdmin(env as AuthEnv&{NID_ENCRYPTION_KEY?:string},session.staffId,body);
 }
 if(operation?.startsWith("oracle_sync_")){
   if(!canManageCollector(env,session)&&!(["oracle_sync_installer","oracle_sync_status","oracle_sync_bootstrap"].includes(operation)&&body.device_id===undefined&&await canOperateCollector(env,session)))return json({success:false,error:"Collector Super Admin permission required."},403);
   if(operation==="oracle_sync_bootstrap")body={...body,origin:new URL(request.url).origin};
   return oracleSyncAdmin(env as AuthEnv&{NID_ENCRYPTION_KEY?:string},session.staffId,body);
 }
 if(operation==="register_monitor_device"){
  if(!can(session,"network.nms.devices.manage"))return json({success:false,error:"Administrator required"},403);
  const kind=text(body.kind,20),name=text(body.name,120),vendor=text(body.vendor,80),host=text(body.host,253)?.toLowerCase(),port=Number(body.port);
  if(!name||!vendor||!kind||!["mikrotik","olt","switch"].includes(kind)||!host||!host.split(".").every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))||!Number.isSafeInteger(port)||port<1||port>65535)
    return json({success:false,error:"Provide a device name, vendor, DNS host or IPv4 address, and management port"},400);
  const branch=body.branch?int(body.branch):null,pop=body.pop?int(body.pop):null;
  const right=deviceRight(kind,"add");
  if(!right||!hardwareAllowed(await hardwareAccess(env.DB,session),right,branch,pop))return json({error:"Device enrollment denied"},403);
  if((body.branch&&!branch)||(body.pop&&!pop)||(branch&&!await env.DB.prepare("SELECT id FROM branches WHERE id=?").bind(branch).first())||(pop&&!await env.DB.prepare("SELECT id FROM pops WHERE id=? AND branch_id IS ?").bind(pop,branch).first()))return json({success:false,error:"Select an existing branch and matching POP"},400);
  const [result]=await env.DB.batch([env.DB.prepare(`INSERT INTO network_devices(type,device_type,name,ip_address,management_host,management_port,branch_id,pop_id,vendor,status,created_by)
    SELECT ?,?,?,?,?,?,?,?,?,'unknown',? WHERE NOT EXISTS(SELECT 1 FROM network_devices WHERE branch_id IS ? AND pop_id IS ?
    AND lower(coalesce(management_host,ip_address))=? AND management_port=? AND lower(coalesce(status,''))<>'archived')`)
    .bind(kind==="mikrotik"?"router":kind,kind,name,host,host,port,branch,pop,vendor,session.staffId,branch,pop,host,port),
    env.DB.prepare("INSERT INTO nms_audit_logs(actor_staff_id,action,entity_type,entity_id,after_json) SELECT ?,'monitor_device_registered','network_devices',last_insert_rowid(),? WHERE changes()=1")
      .bind(session.staffId,JSON.stringify({kind,name,branch,pop}))]);
  if(!result.meta.changes)return json({success:false,error:"Device is already present at this endpoint"},409);
  return json({success:true,id:result.meta.last_row_id},201);
 }
 if(operation==="update_device_inventory"){
  if(!can(session,"network.nms.devices.manage"))return json({success:false,error:"NMS device management permission required"},403);
  const deviceId=int(body.device_id),name=text(body.name,160),vendor=text(body.vendor,100),model=text(body.model,120),host=text(body.management_host,255),managementPort=Number(body.management_port),firmware=text(body.firmware_version,120);
  if(!deviceId||!name||!Number.isInteger(managementPort)||managementPort<1||managementPort>65535)return json({success:false,error:"Device name and valid management port are required"},400);
  const current=await env.DB.prepare("SELECT id FROM network_devices WHERE id=?").bind(deviceId).first();if(!current)return json({success:false,error:"Network device not found"},404);if(!await deviceInScope(env.DB,session,deviceId))return json({success:false,error:"Device is outside your assigned Branch/POP scope"},403);
  await env.DB.prepare("UPDATE network_devices SET name=?,vendor=?,brand=COALESCE(?,brand),model=?,management_host=COALESCE(?,management_host),ip_address=COALESCE(?,ip_address),management_port=?,firmware_version=?,updated_at=datetime('now') WHERE id=?").bind(name,vendor,vendor,model,host,host,managementPort,firmware,deviceId).run();
  await audit(env.DB,session.staffId,"device_inventory_updated","network_devices",deviceId,{name,vendor,model,management_host:host,management_port:managementPort,firmware_version:firmware});return json({success:true});
 }
 if(operation==="save_device_settings"){
  if(!can(session,"network.nms.devices.manage")||!can(session,"network.nms.snmp.manage"))return json({success:false,error:"NMS device and SNMP permissions required"},403);
  const deviceId=int(body.device_id),mode=text(body.connection_mode,30),version=text(body.snmp_version,10),port=body.snmp_port===undefined?161:typeof body.snmp_port==="number"?body.snmp_port:typeof body.snmp_port==="string"&&/^\d{1,5}$/.test(body.snmp_port.trim())?Number(body.snmp_port.trim()):NaN;
  if(!deviceId||!["outbound_agent","direct_snmp","wireguard_snmp"].includes(mode||"")||!["v2c","v3"].includes(version||"")||!Number.isInteger(port)||port<1||port>65535)return json({success:false,error:"Invalid NMS device settings"},400);
  const device=await env.DB.prepare(`SELECT d.id,COALESCE(d.management_host,d.ip_address) AS host,d.mikrotik_router_id,CASE WHEN ${routerSnmpLink} THEN 1 ELSE 0 END AS router_snmp_linked FROM network_devices d WHERE d.id=?`).bind(deviceId).first<{id:number;host:string|null;mikrotik_router_id:number|null;router_snmp_linked:number}>();if(!device)return json({success:false,error:"Network device not found"},404);if(!await deviceInScope(env.DB,session,deviceId))return json({success:false,error:"Device is outside your assigned Branch/POP scope"},403);
  if(device.mikrotik_router_id!==null&&!device.router_snmp_linked)return json({success:false,error:"Resolve the router's unique inventory and Branch/POP mapping before changing its SNMP profile."},409);
  const connectionEdit=body.connection_edit===true;
  const previous=connectionEdit?await env.DB.prepare("SELECT connection_mode,snmp_version,snmp_port,snmp_credential_ciphertext,polling_enabled FROM nms_device_settings WHERE device_id=?").bind(deviceId).first<{connection_mode:string;snmp_version:string;snmp_port:number;snmp_credential_ciphertext:string|null;polling_enabled:number}>():null;
  const host=connectionEdit?text(body.management_host,253):null;
  if(connectionEdit&&(!host||!/^[a-zA-Z0-9.-]+$/.test(host)||host.startsWith(".")||host.endsWith(".")||host.includes("..")||typeof body.polling_enabled!=="boolean"))
    return json({success:false,error:"Valid management IPv4/DNS host and explicit polling preference required"},400);
  let encrypted:string|null=null;const c=body.snmp_credential;
  if(c!=null){let clean:any;if(version==="v2c"){const community=text(c.community,128);if(!community)return json({success:false,error:"SNMP v2c community is required"},400);clean={community};}else{const securityName=text(c.security_name,64),level=text(c.security_level,20),authProtocol=text(c.auth_protocol,10),privacyProtocol=text(c.privacy_protocol,10),authPassword=typeof c.auth_password==="string"?c.auth_password:null,privacyPassword=typeof c.privacy_password==="string"?c.privacy_password:null;if(!securityName||!["noAuthNoPriv","authNoPriv","authPriv"].includes(level||"")||(level!=="noAuthNoPriv"&&(!["MD5","SHA1","SHA256","SHA384","SHA512"].includes(authProtocol||"")||!authPassword||authPassword.length<8||authPassword.length>128))||(level==="authPriv"&&(!["DES","AES"].includes(privacyProtocol||"")||!privacyPassword||privacyPassword.length<8||privacyPassword.length>128)))return json({success:false,error:"Valid SNMPv3 username, security level and required read-only credentials are needed"},400);clean={security_name:securityName,security_level:level,auth_protocol:authProtocol,auth_password:authPassword,privacy_protocol:privacyProtocol,privacy_password:privacyPassword};}
   try{encrypted=await encryptNmsSnmpCredential(clean,(env as AuthEnv&{NID_ENCRYPTION_KEY?:string}).NID_ENCRYPTION_KEY);}catch(e:any){return json({success:false,error:e.message||"SNMP credential encryption is unavailable"},503);}
  }
  if(connectionEdit){
    const pathChanged=host!==device.host||!previous||previous.snmp_version!==version||Number(previous.snmp_port)!==port||previous.connection_mode!==mode;
    if((!previous?.snmp_credential_ciphertext||host!==device.host||previous.snmp_version!==version)&&!encrypted)
      return json({success:false,error:"Enter read-only credentials for a new host or SNMP version."},400);
    if((pathChanged||encrypted)&&body.polling_enabled===true)
      return json({success:false,error:"Save changed connection settings with polling paused; enable only after a verified read-only test."},409);
  }
  const pollingEnabled=mode==="outbound_agent"&&body.polling_enabled!==false?1:0;
  if(pollingEnabled&&!can(session,"network.nms.discovery"))return json({success:false,error:"Read-only NMS discovery permission required to enable polling"},403);
  const settingsWrite=env.DB.prepare("INSERT INTO nms_device_settings(device_id,connection_mode,snmp_version,snmp_port,snmp_credential_ciphertext,polling_enabled,updated_by_staff_id,updated_at) VALUES(?,?,?,?,?,?,?,datetime('now')) ON CONFLICT(device_id) DO UPDATE SET connection_mode=excluded.connection_mode,snmp_version=excluded.snmp_version,snmp_port=excluded.snmp_port,snmp_credential_ciphertext=COALESCE(excluded.snmp_credential_ciphertext,nms_device_settings.snmp_credential_ciphertext),polling_enabled=excluded.polling_enabled,updated_by_staff_id=excluded.updated_by_staff_id,updated_at=datetime('now')").bind(deviceId,mode,version,port,encrypted,pollingEnabled,session.staffId);
  const safeAudit={mode,version,port,polling_enabled:pollingEnabled,credential_updated:Boolean(encrypted),...(connectionEdit?{management_host:host}: {})};
  if(connectionEdit){
    await env.DB.batch([
      env.DB.prepare("UPDATE network_devices SET management_host=?,ip_address=?,updated_at=datetime('now') WHERE id=?").bind(host,host,deviceId),
      settingsWrite,
      env.DB.prepare("INSERT INTO nms_audit_logs(actor_staff_id,action,entity_type,entity_id,after_json) VALUES(?,'device_settings_saved','nms_device_settings',?,?)").bind(session.staffId,String(deviceId),JSON.stringify(safeAudit))
    ]);
  }else{await settingsWrite.run();await audit(env.DB,session.staffId,"device_settings_saved","nms_device_settings",deviceId,safeAudit);}
  return json({success:true,credential_saved:Boolean(encrypted),polling_enabled:pollingEnabled===1,connection_verified:false,oracle_sync_verified:false,message:mode==="outbound_agent"?"Settings saved; agent must report live data to verify connectivity.":"Settings saved; Oracle collector synchronization is not active."});
 }
 if(operation==="sync_mikrotik_inventory"){
  if(!can(session,"network.nms.devices.manage"))return json({success:false,error:"NMS device management permission required"},403);
  const access=await hardwareAccess(env.DB,session),isAdmin=access.head,routers=await env.DB.prepare("SELECT id,name,host,port,routeros_version,board_name,branch_id,pop_id FROM erp_mikrotik_routers r WHERE is_active=1 AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id))) ORDER BY name").bind(isAdmin?1:0,session.staffId).all<any>();let linked=0,created=0;
  for(const router of routers.results||[]){if(!hardwareAllowed(access,"mikrotik.add",router.branch_id,router.pop_id)||!hardwareAllowed(access,"mikrotik.edit",router.branch_id,router.pop_id))continue;let row=await env.DB.prepare("SELECT id FROM network_devices WHERE mikrotik_router_id=? LIMIT 1").bind(router.id).first<any>();if(!row){const matches=await env.DB.prepare("SELECT id FROM network_devices WHERE mikrotik_router_id IS NULL AND lower(COALESCE(device_type,type,'')) IN ('router','mikrotik') AND lower(coalesce(status,''))!='archived' AND lower(trim(COALESCE(management_host,ip_address,'')))=lower(trim(?)) AND management_port=? AND ? BETWEEN 1 AND 65535 AND branch_id IS ? AND pop_id IS ? LIMIT 2").bind(router.host,router.port,router.port,router.branch_id,router.pop_id).all<any>();if(matches.results?.length===1){row=matches.results[0];const association=await env.DB.prepare("UPDATE network_devices SET mikrotik_router_id=?,updated_at=datetime('now') WHERE id=? AND mikrotik_router_id IS NULL AND lower(COALESCE(device_type,type,'')) IN ('router','mikrotik') AND lower(coalesce(status,''))!='archived' AND lower(trim(COALESCE(management_host,ip_address,'')))=lower(trim(?)) AND management_port=? AND ? BETWEEN 1 AND 65535 AND branch_id IS ? AND pop_id IS ?").bind(router.id,row.id,router.host,router.port,router.port,router.branch_id,router.pop_id).run();if(association.meta.changes!==1)continue;linked++;}else{const result=await env.DB.prepare("INSERT INTO network_devices(name,type,brand,model,ip_address,firmware_version,status,device_type,vendor,management_host,management_port,branch_id,pop_id,mikrotik_router_id) VALUES(?, 'router','MikroTik',?,?,?, 'unknown','mikrotik','MikroTik',?,?,?,?,?)").bind(router.name,router.board_name||null,router.host,router.routeros_version||null,router.host,Number(router.port)||8729,router.branch_id,router.pop_id,router.id).run();row={id:Number(result.meta?.last_row_id)};created++;}}
   await env.DB.prepare("INSERT OR IGNORE INTO nms_device_settings(device_id,connection_mode,updated_by_staff_id) VALUES(?,'outbound_agent',?)").bind(row.id,session.staffId).run();
  }
  await audit(env.DB,session.staffId,"mikrotik_inventory_synced","network_devices",null,{linked,created,visible_routers:(routers.results||[]).length});return json({success:true,linked,created,total:(routers.results||[]).length});
 }
 if(operation==="create_agent"){
  if(!can(session,"network.nms.devices.manage"))return json({success:false,error:"NMS device management permission required"},403);
  const deviceId=int(body.router_device_id);if(!deviceId)return json({success:false,error:"Valid router device required"},400);
  const device=await env.DB.prepare("SELECT id,device_type,type,mikrotik_router_id FROM network_devices WHERE id=?").bind(deviceId).first<any>();if(!device)return json({success:false,error:"Router inventory device not found"},404);if(!device.mikrotik_router_id&&String(device.device_type||device.type||"").toLowerCase()!=="mikrotik")return json({success:false,error:"The telemetry agent must be generated for a MikroTik RouterOS device. Switches and OLTs can be assigned to that router agent."},400);if(!await deviceInScope(env.DB,session,deviceId))return json({success:false,error:"Device is outside your assigned Branch/POP scope"},403);
  const token=Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,"0")).join(""),hash=await digestHex(token);
  try{const previous=await env.DB.prepare("SELECT id FROM nms_agent_registrations WHERE router_device_id=? AND agent_name=? AND is_active=1").bind(deviceId,"jos-erp-telemetry-heartbeat").first<any>();if(previous){await env.DB.prepare("UPDATE nms_agent_registrations SET agent_name=? WHERE id=? AND is_active=1").bind("jos-erp-telemetry-heartbeat-legacy-"+previous.id,previous.id).run();await audit(env.DB,session.staffId,"agent_upgrade_started","nms_agent_registrations",previous.id,{preserved_active:true});}const result=await env.DB.prepare("INSERT INTO nms_agent_registrations(router_device_id,token_hash,created_by_staff_id) VALUES(?,?,?)").bind(deviceId,hash,session.staffId).run();const agentId=Number(result.meta?.last_row_id);await env.DB.prepare("INSERT OR IGNORE INTO nms_agent_device_map(agent_id,device_id) VALUES(?,?)").bind(agentId,deviceId).run();if(previous)await env.DB.prepare("INSERT OR IGNORE INTO nms_agent_device_map(agent_id,device_id) SELECT ?,device_id FROM nms_agent_device_map WHERE agent_id=?").bind(agentId,previous.id).run();await audit(env.DB,session.staffId,"agent_created","nms_agent_registrations",agentId,{router_device_id:deviceId,preserved_previous_agent_id:previous?.id||null});const endpoint=new URL("/api/nms/ingest",request.url).toString();const configEndpoint=new URL("/api/nms/agent-config",request.url).toString();const script=`# JOS ERP outbound telemetry; observations only\n:local endpoint "${endpoint}"\n:local configEndpoint "${configEndpoint}"\n:local token "${token}"\n:local deviceId "${deviceId}"\n:local rawDate [/system clock get date]
:local year ""
:local monthText ""
:local day ""
:local dashPos [:find $rawDate "-"]; :if ([:typeof $dashPos] != "nil") do={:set year [:pick $rawDate 0 4]; :set monthText [:pick $rawDate 5 7]; :set day [:pick $rawDate 8 10]}
:local slashPos [:find $rawDate "/"]; :if ([:typeof $slashPos] != "nil") do={:local slash1 [:find $rawDate "/"]; :local first [:pick $rawDate 0 $slash1]; :local rest [:pick $rawDate ($slash1 + 1) [:len $rawDate]]; :local slash2 [:find $rest "/"]; :local second [:pick $rest 0 $slash2]; :local third [:pick $rest ($slash2 + 1) [:len $rest]]; :if ([:len $first] = 3) do={:set monthText $first; :set day $second; :set year $third} else={:set day $first; :set monthText $second; :set year $third}}
:local month "01"
:if ($monthText="jan") do={:set month "01"}; :if ($monthText="feb") do={:set month "02"}; :if ($monthText="mar") do={:set month "03"}; :if ($monthText="apr") do={:set month "04"}; :if ($monthText="may") do={:set month "05"}; :if ($monthText="jun") do={:set month "06"}; :if ($monthText="jul") do={:set month "07"}; :if ($monthText="aug") do={:set month "08"}; :if ($monthText="sep") do={:set month "09"}; :if ($monthText="oct") do={:set month "10"}; :if ($monthText="nov") do={:set month "11"}; :if ($monthText="dec") do={:set month "12"}
:if ([:len $monthText] = 2) do={:set month $monthText}
:if ([:len $day] = 1) do={:set day ("0" . $day)}
:local stamp ($year . "-" . $month . "-" . $day . "T" . [/system clock get time] . "+06:00")\n:local cpu [/system resource get cpu-load]\n:local freeMem [/system resource get free-memory]\n:local totalMem [/system resource get total-memory]\n:local uptime [/system resource get uptime]\n:local eventId ("nms-" . $deviceId . "-" . $stamp)\n:local interfaceMetrics ""
:foreach iface in=[/interface find where running] do={
 :local ifName [/interface get $iface name]
 :local traffic [/interface monitor-traffic $ifName once as-value]
 :local rx ($traffic->"rx-bits-per-second")
 :local tx ($traffic->"tx-bits-per-second")
 :if ([:len $interfaceMetrics] = 0) do={:set interfaceMetrics ","} else={:set interfaceMetrics ($interfaceMetrics . ",")}
 :set interfaceMetrics ($interfaceMetrics . "{\"entity_kind\":\"interface\",\"entity_key\":\"".$ifName."\",\"metric_key\":\"rx_bps\",\"value\":".$rx."},{\"entity_kind\":\"interface\",\"entity_key\":\"".$ifName."\",\"metric_key\":\"tx_bps\",\"value\":".$tx."}")
}:local payload ("{\\\"event_id\\\":\\\"".$eventId."\\\",\\\"event_type\\\":\\\"heartbeat\\\",\\\"timestamp\\\":\\\"".$stamp."\\\",\\\"device_id\\\":".$deviceId.",\\\"metrics\\\":[{\\\"entity_kind\\\":\\\"device\\\",\\\"entity_key\\\":\\\"system\\\",\\\"metric_key\\\":\\\"cpu_percent\\\",\\\"value\\\":".$cpu."},{\\\"entity_kind\\\":\\\"device\\\",\\\"entity_key\\\":\\\"system\\\",\\\"metric_key\\\":\\\"free_memory_bytes\\\",\\\"value\\\":".$freeMem."},{\\\"entity_kind\\\":\\\"device\\\",\\\"entity_key\\\":\\\"system\\\",\\\"metric_key\\\":\\\"total_memory_bytes\\\",\\\"value\\\":".$totalMem."},{\\\"entity_kind\\\":\\\"device\\\",\\\"entity_key\\\":\\\"system\\\",\\\"metric_key\\\":\\\"uptime_text\\\",\\\"text\\\":\\\"".$uptime."\\\"}" . $interfaceMetrics . "]}")\n/tool fetch url=$endpoint http-method=post http-header-field=(\"Authorization: Bearer ".$token.",Content-Type: application/json\") http-data=$payload check-certificate=yes keep-result=no
:local cfgResponse
:onerror nmsConfigError in={:set cfgResponse [/tool fetch url=$configEndpoint http-method=get http-header-field=("Authorization: Bearer ".$token) output=user as-value check-certificate=yes]} do={:log warning "JOS NMS configuration fetch failed"; :return}
:local cfgData ($cfgResponse->"data")
:local cfgJson [:deserialize from=json value=$cfgData]
:local targets ($cfgJson->"devices")
 :local nmsSnmpWalk do={
  :if ($version="v2c") do={:return [/tool/snmp-walk address=$host port=$port oid=$oid version=2c community=($credential->"community") as-value]}
  :local level ($credential->"security_level")
  :if ($level="noAuthNoPriv") do={:return [/tool/snmp-walk address=$host port=$port oid=$oid version=3 community=($credential->"security_name") security=none as-value]}
  :local authProtocol ($credential->"auth_protocol")
  :local authPassword ($credential->"auth_password")
  :if ($level="authNoPriv") do={:return [/tool/snmp-walk address=$host port=$port oid=$oid version=3 community=($credential->"security_name") security=authorized authentication-protocol=$authProtocol authentication-password=$authPassword as-value]}
  :return [/tool/snmp-walk address=$host port=$port oid=$oid version=3 community=($credential->"security_name") security=private authentication-protocol=$authProtocol authentication-password=$authPassword encryption-protocol=($credential->"privacy_protocol") encryption-password=($credential->"privacy_password") as-value]
 }
 :foreach target in=$targets do={
  :local targetId ($target->"device_id")
  :onerror devicePollError in={
   :local targetHost ($target->"host")
   :local targetPort ($target->"port")
   :local snmpVersion ($target->"version")
   :local credential ($target->"credential")
   :local ifNameOid "1.3.6.1.2.1.31.1.1.1.1"
   :local ifInOid "1.3.6.1.2.1.31.1.1.1.6"
   :local ifOutOid "1.3.6.1.2.1.31.1.1.1.10"
   :local ifOperOid "1.3.6.1.2.1.2.2.1.8"
   :local nameRows [$nmsSnmpWalk host=$targetHost port=$targetPort oid=$ifNameOid version=$snmpVersion credential=$credential]
   :local inRows [$nmsSnmpWalk host=$targetHost port=$targetPort oid=$ifInOid version=$snmpVersion credential=$credential]
   :local outRows [$nmsSnmpWalk host=$targetHost port=$targetPort oid=$ifOutOid version=$snmpVersion credential=$credential]
   :local operRows [$nmsSnmpWalk host=$targetHost port=$targetPort oid=$ifOperOid version=$snmpVersion credential=$credential]
   :local inMap ({})
   :local outMap ({})
   :local operMap ({})
   :foreach row in=$inRows do={:local oidValue ($row->"oid"); :local pos [:find $oidValue $ifInOid]; :if ([:typeof $pos] != "nil") do={:local idx [:pick $oidValue ($pos + [:len $ifInOid]) [:len $oidValue]]; :if ([:pick $idx 0 1] = ".") do={:set idx [:pick $idx 1 [:len $idx]]}; :set ($inMap->$idx) [:tonum ($row->"value")]}}
   :foreach row in=$outRows do={:local oidValue ($row->"oid"); :local pos [:find $oidValue $ifOutOid]; :if ([:typeof $pos] != "nil") do={:local idx [:pick $oidValue ($pos + [:len $ifOutOid]) [:len $oidValue]]; :if ([:pick $idx 0 1] = ".") do={:set idx [:pick $idx 1 [:len $idx]]}; :set ($outMap->$idx) [:tonum ($row->"value")]}}
   :foreach row in=$operRows do={:local oidValue ($row->"oid"); :local pos [:find $oidValue $ifOperOid]; :if ([:typeof $pos] != "nil") do={:local idx [:pick $oidValue ($pos + [:len $ifOperOid]) [:len $oidValue]]; :if ([:pick $idx 0 1] = ".") do={:set idx [:pick $idx 1 [:len $idx]]}; :set ($operMap->$idx) [:tonum ($row->"value")]}}
   :local discovered ({})
   :local count 0
   :foreach row in=$nameRows do={
    :if ($count < 128) do={
     :local interfaceName ($row->"value")
     :local oidValue ($row->"oid")
     :local pos [:find $oidValue $ifNameOid]
     :if ([:typeof $pos] != "nil" && [:len $interfaceName] > 0) do={
      :local idx [:pick $oidValue ($pos + [:len $ifNameOid]) [:len $oidValue]]
      :if ([:pick $idx 0 1] = ".") do={:set idx [:pick $idx 1 [:len $idx]]}
      :local ifIndex [:tonum $idx]
      :local rx ($inMap->$idx)
      :local tx ($outMap->$idx)
      :local oper ($operMap->$idx)
      :if ([:typeof $rx] = "nil") do={:set rx 0}
      :if ([:typeof $tx] = "nil") do={:set tx 0}
      :set discovered ($discovered,{"if_index"=$ifIndex;"if_name"=$interfaceName;"if_descr"=$interfaceName;"rx_octets"=$rx;"tx_octets"=$tx;"oper_status"=$oper})
      :set count ($count + 1)
     }
    }
   }
   :local pollEvent ("nms-inventory-".$targetId."-".$stamp)
   :local pollPayload {"event_id"=$pollEvent;"event_type"="inventory";"timestamp"=$stamp;"device_id"=$targetId;"interfaces"=$discovered}
   :local pollJson [:serialize to=json value=$pollPayload options=json.no-string-conversion]
   /tool fetch url=$endpoint http-method=post http-header-field=("Authorization: Bearer ".$token.",Content-Type: application/json") http-data=$pollJson check-certificate=yes keep-result=no
  } do={:log warning ("JOS ERP SNMP read-only poll failed for mapped device ".$targetId)}
 }
}`;return json({success:true,agent_id:agentId,token,script,script_name:"jos-erp-telemetry-heartbeat",scheduler_name:"jos-erp-telemetry-heartbeat",scheduler_command:"/system scheduler add name=jos-erp-telemetry-heartbeat interval=1m start-time=startup on-event=\"/system script run jos-erp-telemetry-heartbeat\" policy=read,test",warning:"Copy this token and script now. Keep the legacy agent and endpoint enabled until the new agent has been installed and verified."},201);}catch{return json({success:false,error:"An NMS agent already exists for this router. Rotate it through an approved future operation instead of creating a duplicate."},409);}
 }
 if(operation==="assign_agent_device"){
  if(!can(session,"network.nms.devices.manage"))return json({success:false,error:"NMS device management permission required"},403);const agentId=int(body.agent_id),deviceId=int(body.device_id);if(!agentId||!deviceId)return json({success:false,error:"Agent and device IDs are required"},400);const agent=await env.DB.prepare("SELECT router_device_id FROM nms_agent_registrations WHERE id=? AND is_active=1").bind(agentId).first<any>();if(!agent)return json({success:false,error:"Active NMS agent not found"},404);if(!await deviceInScope(env.DB,session,Number(agent.router_device_id))||!await deviceInScope(env.DB,session,deviceId))return json({success:false,error:"Agent or target device is outside your assigned Branch/POP scope"},403);const target=await env.DB.prepare("SELECT id FROM network_devices WHERE id=?").bind(deviceId).first<any>();if(!target)return json({success:false,error:"Target device not found"},404);const settings=await env.DB.prepare("SELECT polling_enabled FROM nms_device_settings WHERE device_id=?").bind(deviceId).first<any>();if(Number(settings?.polling_enabled)===1&&!can(session,"network.nms.discovery"))return json({success:false,error:"Read-only NMS discovery permission required to assign a polling target"},403);await env.DB.prepare("INSERT OR IGNORE INTO nms_agent_device_map(agent_id,device_id) VALUES(?,?)").bind(agentId,deviceId).run();await audit(env.DB,session.staffId,"agent_device_assigned","nms_agent_device_map",agentId,{device_id:deviceId});return json({success:true});
 }
 if(operation==="retire_previous_agent"){
  if(!can(session,"network.nms.devices.manage"))return json({success:false,error:"NMS device management permission required"},403);const agentId=int(body.agent_id);if(!agentId)return json({success:false,error:"Valid agent ID required"},400);const previous=await env.DB.prepare("SELECT id,router_device_id,agent_name,is_active FROM nms_agent_registrations WHERE id=?").bind(agentId).first<any>();if(!previous||Number(previous.is_active)!==1||!String(previous.agent_name).startsWith("jos-erp-telemetry-heartbeat-legacy-"))return json({success:false,error:"Active preserved legacy JOS agent not found"},404);if(!await deviceInScope(env.DB,session,Number(previous.router_device_id)))return json({success:false,error:"Agent router is outside your assigned Branch/POP scope"},403);const verified=await env.DB.prepare("SELECT id,last_seen_at FROM nms_agent_registrations WHERE router_device_id=? AND agent_name='jos-erp-telemetry-heartbeat' AND is_active=1 AND last_seen_at IS NOT NULL LIMIT 1").bind(previous.router_device_id).first<any>();if(!verified)return json({success:false,error:"The replacement JOS agent has not sent a successful heartbeat yet"},409);await env.DB.prepare("UPDATE nms_agent_registrations SET is_active=0,rotated_at=datetime('now') WHERE id=? AND is_active=1").bind(agentId).run();await audit(env.DB,session.staffId,"previous_agent_retired","nms_agent_registrations",agentId,{replacement_agent_id:verified.id});return json({success:true});
 }
 if(operation==="create_splitter"){
  if(!can(session,"network.nms.topology.manage"))return json({success:false,error:"NMS topology permission required"},403);
  const name=text(body.name,120),ratio=text(body.split_ratio,10),parentSplitter=int(body.parent_splitter_id),olt=int(body.parent_olt_device_id),pon=text(body.parent_pon_key,80);
  if(!name||!["1:2","1:4","1:8","1:16","1:32"].includes(ratio||"")||(parentSplitter&&olt)||(!parentSplitter&&(!olt||!pon)))return json({success:false,error:"Name, supported ratio, and an OLT/PON or parent splitter are required"},400);
  const latitude=body.latitude==null||body.latitude===""?null:Number(body.latitude),longitude=body.longitude==null||body.longitude===""?null:Number(body.longitude);if((latitude!==null&&(!Number.isFinite(latitude)||latitude < -90||latitude>90))||(longitude!==null&&(!Number.isFinite(longitude)||longitude < -180||longitude>180))||(latitude===null)!==(longitude===null))return json({success:false,error:"Coordinates must include both valid latitude and longitude values"},400);
  let branchId:number|null=null,popId:number|null=null;if(olt){const owner=await env.DB.prepare("SELECT branch_id,pop_id FROM network_devices WHERE id=?").bind(olt).first<any>();if(!owner)return json({success:false,error:"OLT device not found"},404);if(!await deviceInScope(env.DB,session,olt))return json({success:false,error:"OLT is outside your assigned Branch/POP scope"},403);branchId=owner.branch_id==null?null:Number(owner.branch_id);popId=owner.pop_id==null?null:Number(owner.pop_id);}else if(parentSplitter){const owner=await env.DB.prepare("SELECT branch_id,pop_id FROM nms_splitters WHERE id=?").bind(parentSplitter).first<any>();if(!owner)return json({success:false,error:"Parent splitter not found"},404);if(!admin(session)&&!await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND (pop_id IS NULL OR pop_id=?)").bind(session.staffId,owner.branch_id,owner.pop_id).first())return json({success:false,error:"Parent splitter is outside your assigned Branch/POP scope"},403);branchId=owner.branch_id==null?null:Number(owner.branch_id);popId=owner.pop_id==null?null:Number(owner.pop_id);}
  const result=await env.DB.prepare("INSERT INTO nms_splitters(branch_id,pop_id,parent_olt_device_id,parent_pon_key,parent_splitter_id,name,split_ratio,fiber_length_m,fusion_splice_count,latitude,longitude,created_by_staff_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").bind(branchId,popId,olt,pon,parentSplitter,name,ratio,Math.max(0,Number(body.fiber_length_m)||0),Math.max(0,Math.floor(Number(body.fusion_splice_count)||0)),latitude,longitude,session.staffId).run();const id=Number(result.meta?.last_row_id);await audit(env.DB,session.staffId,"splitter_created","nms_splitters",id,{name,ratio,latitude,longitude});return json({success:true,id},201);
 }
 if(operation==="save_fiber_route"){
  if(!can(session,"network.nms.topology.manage"))return json({success:false,error:"NMS topology permission required"},403);
  const name=text(body.name,120),from=int(body.from_device_id),to=int(body.to_device_id),color=text(body.color,20)||"#f59e0b",status=text(body.status,20)||"active";
  let coords:any=body.path_coordinates;try{if(typeof coords==="string")coords=JSON.parse(coords);}catch{coords=null;}
  if(!name||!from||!to||from===to||!Array.isArray(coords)||coords.length<2||coords.length>2000||!/^#[0-9a-f]{6}$/i.test(color)||!['active','planned','faulty','retired'].includes(status))return json({success:false,error:"Route needs a name, two different endpoint devices, and at least two valid map points"},400);
  const points=[] as [number,number][];for(const p of coords){const lat=Number(Array.isArray(p)?p[0]:p?.lat),lon=Number(Array.isArray(p)?p[1]:p?.lng);if(!Number.isFinite(lat)||lat < -90||lat>90||!Number.isFinite(lon)||lon < -180||lon>180)return json({success:false,error:"Route contains an invalid latitude or longitude"},400);points.push([lat,lon]);}
  const endpoints=await env.DB.prepare("SELECT id,branch_id,pop_id FROM network_devices WHERE id IN (?,?)").bind(from,to).all<any>();if(endpoints.results?.length!==2)return json({success:false,error:"Both route endpoint devices must exist"},404);
  for(const d of endpoints.results){if(!await deviceInScope(env.DB,session,Number(d.id)))return json({success:false,error:"A route endpoint is outside your assigned Branch/POP scope"},403);}
  const start=endpoints.results.find((d:any)=>Number(d.id)===from),end=endpoints.results.find((d:any)=>Number(d.id)===to);if(start.branch_id!==end.branch_id||(start.pop_id!=null&&end.pop_id!=null&&Number(start.pop_id)!==Number(end.pop_id)))return json({success:false,error:"Route endpoint devices must be in the same Branch/POP"},400);
  const length=Number(body.cable_length_m);if(!Number.isFinite(length)||length<0||length>10000000)return json({success:false,error:"Cable length must be between 0 and 10,000,000 metres"},400);
  const coreCount=body.core_count==null?4:Number(body.core_count);if(!Number.isSafeInteger(coreCount)||coreCount<1||coreCount>4096)return json({success:false,error:"Invalid fiber core count"},400);
  const geo={type:"LineString",coordinates:points.map(([lat,lon])=>[lon,lat])};const result=await env.DB.prepare("INSERT INTO fiber_routes(name,from_device_id,to_device_id,cable_type,core_count,cable_length_m,path_coordinates,color,status) VALUES(?,?,?,'single_mode',?,?,?,?,?)").bind(name,from,to,coreCount,length,JSON.stringify(geo),color,status).run();const id=Number(result.meta?.last_row_id);await audit(env.DB,session.staffId,"fiber_route_created","fiber_routes",id,{name,from_device_id:from,to_device_id:to,cable_length_m:length,point_count:points.length,status});return json({success:true,id},201);
 }
 if(operation==="save_device_location"){
  if(!can(session,"network.nms.topology.manage"))return json({success:false,error:"NMS topology permission required"},403);const deviceId=int(body.device_id),latitude=Number(body.latitude),longitude=Number(body.longitude);if(!deviceId||!Number.isFinite(latitude)||latitude < -90||latitude>90||!Number.isFinite(longitude)||longitude < -180||longitude>180)return json({success:false,error:"Device and valid latitude/longitude are required"},400);const device=await env.DB.prepare("SELECT id,name FROM network_devices WHERE id=?").bind(deviceId).first<any>();if(!device)return json({success:false,error:"Network device not found"},404);if(!await deviceInScope(env.DB,session,deviceId))return json({success:false,error:"Device is outside your assigned Branch/POP scope"},403);await env.DB.prepare("INSERT INTO device_locations(device_id,latitude,longitude,marker_icon) VALUES(?,?,?,'router') ON CONFLICT(device_id) DO UPDATE SET latitude=excluded.latitude,longitude=excluded.longitude").bind(deviceId,latitude,longitude).run();await audit(env.DB,session.staffId,"device_location_saved","device_locations",deviceId,{latitude,longitude});return json({success:true});
 }
 if(operation==="save_alert_rule"){
  if(!can(session,"network.nms.alerts.manage"))return json({success:false,error:"NMS alert management permission required"},403);
  const rule=text(body.rule_type,40),kind=text(body.webhook_kind,20),url=text(body.webhook_url,500),threshold=body.threshold==null?null:Number(body.threshold),branch=int(body.branch_id),pop=int(body.pop_id);
  if(!["device_down","high_temperature","onu_power","group_power_drop"].includes(rule||"")||(threshold!==null&&!Number.isFinite(threshold))||(url&&!/^https:\/\//i.test(url))||(kind&&!['telegram','whatsapp','generic'].includes(kind)))return json({success:false,error:"Invalid alert configuration"},400);
  if(!admin(session)){if(!branch||!await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND (pop_id IS NULL OR pop_id=?)").bind(session.staffId,branch,pop).first())return json({success:false,error:"Choose a Branch/POP within your assigned scope for this alert rule"},403);}
  const result=await env.DB.prepare("INSERT INTO nms_alert_rules(branch_id,pop_id,rule_type,threshold,webhook_url,webhook_kind,created_by_staff_id) VALUES(?,?,?,?,?,?,?)").bind(branch,pop,rule,threshold,url,kind,session.staffId).run();await audit(env.DB,session.staffId,"alert_rule_created","nms_alert_rules",Number(result.meta?.last_row_id),{rule,threshold,webhook_kind:kind,branch_id:branch,pop_id:pop});return json({success:true,id:Number(result.meta?.last_row_id)},201);
 }
 if(operation==="map_onu"){
  if(!can(session,"network.nms.topology.manage"))return json({success:false,error:"NMS topology permission required"},403);
  const onuId=int(body.onu_id),customerId=int(body.customer_id);if(!onuId||!customerId)return json({success:false,error:"ONU and customer IDs are required"},400);
  const valid=await env.DB.prepare("SELECT o.id FROM nms_olt_onus o JOIN network_devices d ON d.id=o.olt_device_id JOIN customers c ON c.id=? WHERE o.id=? AND (d.branch_id=c.branch_id OR d.branch_id IS NULL OR c.branch_id IS NULL) AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=d.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=d.pop_id)) AND EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=c.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=c.pop_id)))").bind(customerId,onuId,admin(session)?1:0,session.staffId,session.staffId).first();if(!valid)return json({success:false,error:"ONU or customer is outside your assigned Branch/POP scope"},403);
  const customer=await env.DB.prepare("SELECT username FROM customers WHERE id=?").bind(customerId).first<any>();await env.DB.prepare("INSERT INTO nms_onu_pppoe_mappings(onu_id,customer_id,pppoe_username,confidence) VALUES(?,?,?,'manual') ON CONFLICT(onu_id) DO UPDATE SET customer_id=excluded.customer_id,pppoe_username=excluded.pppoe_username,confidence='manual',caller_id_mac=NULL,router_bridge_interface=NULL,router_vlan_id=NULL,linked_at=datetime('now')").bind(onuId,customerId,customer?.username||null).run();await audit(env.DB,session.staffId,"onu_mapped","nms_onu_pppoe_mappings",onuId,{customer_id:customerId});return json({success:true});
 }
 if(operation==="delete_splitter"){
  if(!can(session,"network.nms.topology.manage"))return json({success:false,error:"NMS topology permission required"},403);
  const id=int(body.id);if(!id)return json({success:false,error:"Valid splitter ID required"},400);const splitter=await env.DB.prepare("SELECT id,name,branch_id,pop_id FROM nms_splitters WHERE id=?").bind(id).first<any>();if(!splitter)return json({success:false,error:"Splitter not found"},404);if(!admin(session)&&!await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND (pop_id IS NULL OR pop_id=?)").bind(session.staffId,splitter.branch_id,splitter.pop_id).first())return json({success:false,error:"Splitter is outside your assigned Branch/POP scope"},403);const children=await env.DB.prepare("SELECT COUNT(*) AS n FROM nms_splitters WHERE parent_splitter_id=?").bind(id).first<any>();const onus=await env.DB.prepare("SELECT COUNT(*) AS n FROM nms_onu_paths WHERE leaf_splitter_id=?").bind(id).first<any>();if(Number(children?.n||0)||Number(onus?.n||0))return json({success:false,error:"Splitter still has child splitters or ONU paths. Reassign those paths first."},409);await env.DB.prepare("DELETE FROM nms_splitters WHERE id=?").bind(id).run();await audit(env.DB,session.staffId,"splitter_deleted","nms_splitters",id,{name:splitter.name});return json({success:true});
 }
 if(operation==="save_onu_path"){
  if(!can(session,"network.nms.topology.manage"))return json({success:false,error:"NMS topology permission required"},403);
  const onuId=int(body.onu_id),splitterId=int(body.leaf_splitter_id),dropLength=Number(body.drop_fiber_length_m||0),dropSplices=Number(body.drop_splice_count||0);if(!onuId||!splitterId||!Number.isFinite(dropLength)||dropLength<0||!Number.isInteger(dropSplices)||dropSplices<0)return json({success:false,error:"Valid ONU, splitter, fiber length and splice count are required"},400);
  const onu=await env.DB.prepare("SELECT o.id,o.olt_device_id,o.pon_port_key,o.rx_power_dbm,d.branch_id,d.pop_id FROM nms_olt_onus o JOIN network_devices d ON d.id=o.olt_device_id WHERE o.id=?").bind(onuId).first<any>();const leaf=await env.DB.prepare("SELECT id,branch_id,pop_id FROM nms_splitters WHERE id=?").bind(splitterId).first<any>();if(!onu||!leaf)return json({success:false,error:"ONU or splitter not found"},404);const root=await env.DB.prepare("WITH RECURSIVE chain(id,parent_splitter_id,parent_olt_device_id,parent_pon_key) AS (SELECT id,parent_splitter_id,parent_olt_device_id,parent_pon_key FROM nms_splitters WHERE id=? UNION ALL SELECT s.id,s.parent_splitter_id,s.parent_olt_device_id,s.parent_pon_key FROM nms_splitters s JOIN chain c ON c.parent_splitter_id=s.id) SELECT parent_olt_device_id,parent_pon_key FROM chain WHERE parent_olt_device_id IS NOT NULL LIMIT 1").bind(splitterId).first<any>();if(Number(root?.parent_olt_device_id)!==Number(onu.olt_device_id)||String(root?.parent_pon_key)!==String(onu.pon_port_key))return json({success:false,error:"Selected splitter does not belong to this ONU's OLT/PON path"},400);if(!await deviceInScope(env.DB,session,Number(onu.olt_device_id)))return json({success:false,error:"ONU is outside your assigned Branch/POP scope"},403);if(!admin(session)&&!await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND (pop_id IS NULL OR pop_id=?)").bind(session.staffId,leaf.branch_id,leaf.pop_id).first())return json({success:false,error:"Splitter is outside your assigned Branch/POP scope"},403);if((onu.branch_id!=null&&leaf.branch_id!=null&&Number(onu.branch_id)!==Number(leaf.branch_id))||(onu.pop_id!=null&&leaf.pop_id!=null&&Number(onu.pop_id)!==Number(leaf.pop_id)))return json({success:false,error:"ONU and splitter must belong to the same Branch/POP"},400);
  const segments=await env.DB.prepare("WITH RECURSIVE chain(id,parent_splitter_id,split_ratio,fiber_length_m,fusion_splice_count) AS (SELECT id,parent_splitter_id,split_ratio,fiber_length_m,fusion_splice_count FROM nms_splitters WHERE id=? UNION ALL SELECT s.id,s.parent_splitter_id,s.split_ratio,s.fiber_length_m,s.fusion_splice_count FROM nms_splitters s JOIN chain c ON c.parent_splitter_id=s.id) SELECT * FROM chain").bind(splitterId).all<any>();const splitterLoss:Record<string,number>={"1:2":3.5,"1:4":7,"1:8":10,"1:16":13.5,"1:32":17};let totalLoss=dropLength/1000*0.3+dropSplices*0.1;for(const s of segments.results||[])totalLoss+=(splitterLoss[s.split_ratio]||0)+Number(s.fiber_length_m||0)/1000*0.3+Number(s.fusion_splice_count||0)*0.1;
  const tx=await env.DB.prepare("SELECT metric_value FROM nms_metric_samples WHERE device_id=? AND entity_kind='pon' AND entity_key=? AND metric_key='tx_power_dbm' ORDER BY source_timestamp DESC LIMIT 1").bind(onu.olt_device_id,onu.pon_port_key).first<any>();const expected=tx?.metric_value==null?null:Number(tx.metric_value)-totalLoss;await env.DB.prepare("INSERT INTO nms_onu_paths(onu_id,leaf_splitter_id,drop_fiber_length_m,drop_splice_count,expected_rx_dbm,calculated_at) VALUES(?,?,?,?,?,datetime('now')) ON CONFLICT(onu_id) DO UPDATE SET leaf_splitter_id=excluded.leaf_splitter_id,drop_fiber_length_m=excluded.drop_fiber_length_m,drop_splice_count=excluded.drop_splice_count,expected_rx_dbm=excluded.expected_rx_dbm,calculated_at=datetime('now')").bind(onuId,splitterId,dropLength,dropSplices,expected).run();await audit(env.DB,session.staffId,"onu_path_saved","nms_onu_paths",onuId,{leaf_splitter_id:splitterId,expected_rx_dbm:expected,total_loss_db:totalLoss});return json({success:true,expected_rx_dbm:expected,actual_rx_dbm:onu.rx_power_dbm,excess_loss_db:expected==null||onu.rx_power_dbm==null?null:expected-Number(onu.rx_power_dbm),warning:expected==null?"No live tx_power_dbm sample exists for this OLT PON port; path saved without a theoretical Rx estimate.":null});
 }
 return json({success:false,error:"Unsupported NMS operation"},400);
}
