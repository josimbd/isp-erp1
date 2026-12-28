import {installationTenant} from "./installation-identity.server";
import {featureEnabled} from "./enterprise-controls.server";
import {hardwareAccess} from "./hardware-permissions.server";
import {hardwareAllowed} from "./hardware-permissions";
import {deviceOverrides} from "./device-visibility.server";
import {collectionAllowedSql,collectionDeviceSql} from "./collector-policy.server";
import {readCollectorTelemetry,readDeviceSnapshots,type CollectorTelemetryEnv} from "./collector-telemetry.server";

type Kind="olt"|"switch";
type State="online"|"offline"|"unknown"|"inactive"|"stale";
type Source="SNMP"|"Collector"|"Recorded";
type Legacy={id:number;name:string;kind:Kind;branch_id:number|null;pop_id:number|null;status:string|null;last_seen:string|null;polling:number;interval:number|null;threshold:number|null;connection_status:string|null;last_success_at:string|null;last_attempt_at:string|null;switch_seen:string|null;nms_seen:string|null;monitored_at:string|null;monitored_status:string|null};
type Managed={id:string;name:string;kind:Kind;branch_id:number|null;pop_id:number|null;last_sample:number|null;polling_interval_sec:number|null;oper_status:string|null;rx_warning_dbm:number|null;polling:number;snmp_ro_enabled:number};
export type DeviceHealth={id:string;legacyId:number|null;name:string;kind:Kind;branch_id:number|null;pop_id:number|null;state:State;seen:string|null;source:Source|null;threshold:number|null;polling:boolean;optical:boolean};
export type OpticalReading={device_id:string;pon:string|null;onu:string;serial:string|null;mac:string|null;pppoe:string|null;rx:number|null;tx:number|null;stamp:string;source:Source;threshold:number};
export const inactiveDevice=(s:unknown)=>["archived","inactive","disabled","retired"].includes(String(s??"").trim().toLowerCase());
const timestamp=(s:unknown)=>typeof s==="string"?Date.parse(s.replace(" ","T")+(/(?:Z|[+-]\d{2}:\d{2})$/i.test(s)?"":"Z")):NaN;
const iso=(s:unknown)=>{const n=timestamp(s);return Number.isFinite(n)?new Date(n).toISOString():null};
const validNumber=(n:unknown):n is number=>typeof n==="number"&&Number.isFinite(n);
const fresh=(stamp:string|null,seconds:number,now:number)=>{const n=timestamp(stamp);return Number.isFinite(n)&&n<=now&&now-n<=seconds*1000};
const stateFor=(value:unknown):State=>value==="online"?"online":value==="offline"?"offline":"unknown";
const defaultFresh=300; // Existing five-minute telemetry freshness contract, not a connection setting.
type View={olt:boolean;switch:boolean;optical:boolean};
type Inventory={tenant:string;view:View;devices:DeviceHealth[];optical: boolean;now:number;customersVisible:boolean};
export async function readHardwareHealth(env:CollectorTelemetryEnv,actor:Parameters<typeof hardwareAccess>[1],allow:(permission:string)=>boolean):Promise<Inventory>{
 const now=Date.now(),view:View={olt:false,switch:false,optical:false},tenant=await installationTenant(env);
 const empty={tenant,view,devices:[] as DeviceHealth[],optical:false,now,customersVisible:false};
 if(!await featureEnabled(env,"network_device_workspace"))return empty;
 const db=env.DB,owner=await db.prepare("SELECT tenant_id FROM reseller_wallet_installation WHERE singleton=1").first<{tenant_id:string}>();
 if(owner?.tenant_id!==tenant)throw Error("Device installation unavailable");
 const [access,disabled]=await Promise.all([hardwareAccess(db,actor),deviceOverrides(db,tenant,actor.role)]);
 // An unexpectedly stale UNION view must not promote a scoped administrator
 // to installation-wide access. A missing underlying grant fails closed.
 if(access.head&&await db.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId,actor.staffId).first())access.head=false;
 const grant=(kind:Kind,b?:number|null,p?:number|null)=>!disabled.includes("family."+kind)&&hardwareAllowed(access,kind==="olt"?"olt.view":"switch.view",b,p)&&(access.head||allow("network."+kind+".view"));
 view.olt=grant("olt");view.switch=grant("switch");view.optical=view.olt&&hardwareAllowed(access,"olt.optical");
 if(!view.olt&&!view.switch)return empty;
 const kinds=(["olt","switch"] as const).filter(k=>view[k]);
 const [legacy,managed]=await Promise.all([
 db.prepare(`SELECT d.id,d.name,lower(coalesce(d.device_type,d.type)) kind,d.branch_id,d.pop_id,d.status,d.last_seen,
   CASE WHEN ${collectionAllowedSql("device","d.id")} THEN 1 ELSE 0 END polling,
   CASE WHEN json_valid(w.config_json) THEN json_extract(w.config_json,'$.interval') END interval,
   (SELECT MAX(r.threshold) FROM nms_alert_rules r WHERE r.rule_type='onu_power' AND r.is_enabled=1
     AND (r.branch_id IS NULL OR r.branch_id=d.branch_id) AND (r.pop_id IS NULL OR r.pop_id=d.pop_id)) threshold,
   c.connection_status,c.last_success_at,c.last_attempt_at,
   (SELECT checked_at FROM network_monitoring n WHERE n.device_id=d.id ORDER BY julianday(n.checked_at) DESC,n.id DESC LIMIT 1) monitored_at,
   (SELECT status FROM network_monitoring n WHERE n.device_id=d.id ORDER BY julianday(n.checked_at) DESC,n.id DESC LIMIT 1) monitored_status,
   (SELECT max(source_timestamp) FROM switch_snmp_ports_latest p WHERE p.device_id=d.id) switch_seen,
   (SELECT source_timestamp FROM nms_metric_samples m WHERE m.device_id=d.id AND m.agent_id IS NOT NULL
    AND julianday(m.source_timestamp)<=julianday('now') ORDER BY julianday(m.source_timestamp) DESC,m.id DESC LIMIT 1) nms_seen
   FROM network_devices d JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=?
   LEFT JOIN network_workspace_devices w ON w.device_id=d.id LEFT JOIN olt_connector_configs c ON c.device_id=d.id
   WHERE (w.tenant_id IS NULL OR w.tenant_id=i.tenant_id) AND lower(trim(coalesce(d.status,'')))<>'archived'
   AND lower(coalesce(d.device_type,d.type)) IN (SELECT value FROM json_each(?))`).bind(tenant,JSON.stringify(kinds)).all<Legacy>(),
 db.prepare(`SELECT d.id,d.name,lower(d.device_category) kind,d.branch_id,d.pop_id,d.last_sample,d.polling_interval_sec,d.oper_status,d.rx_warning_dbm,d.snmp_ro_enabled,
    CASE WHEN ${collectionAllowedSql("inspector","d.id")} AND (d.id NOT LIKE 'inventory:%' OR ${collectionDeviceSql("device","substr(d.id,11)")}) THEN 1 ELSE 0 END polling
    FROM network_olt_switches d WHERE d.tenant_id=? AND d.archived_at IS NULL AND lower(d.device_category) IN (SELECT value FROM json_each(?))`).bind(tenant,JSON.stringify(kinds)).all<Managed>()
 ]);
 const devices=new Map<string,DeviceHealth>();
 const observedLegacy=new Map(legacy.results.map(d=>["inventory:"+d.id,d]));
 const evidence=(d:DeviceHealth,stamp:unknown,state:State,source:Source,seconds:number)=>{
   const seen=iso(stamp);if(!seen||timestamp(seen)>now)return;
   if(d.seen&&timestamp(d.seen)>=timestamp(seen))return;
   d.seen=seen;d.source=source;d.state=d.polling?(fresh(seen,seconds,now)?state:"stale"):"inactive";
 };
 for(const d of legacy.results){
   if(!grant(d.kind,d.branch_id,d.pop_id))continue;
   const polling=!!d.polling&&!inactiveDevice(d.status),interval=validNumber(d.interval)&&d.interval>0?d.interval*2:defaultFresh;
   const row:DeviceHealth={id:"inventory:"+d.id,legacyId:d.id,name:d.name,kind:d.kind,branch_id:d.branch_id,pop_id:d.pop_id,state:polling?"unknown":"inactive",seen:null,source:null,threshold:validNumber(d.threshold)?d.threshold:null,polling,optical:view.optical&&hardwareAllowed(access,"olt.optical",d.branch_id,d.pop_id)};
   if(d.kind==="olt"&&d.connection_status==="online"&&d.last_success_at)evidence(row,d.last_success_at,"online","Collector",interval);
   if(d.kind==="olt"&&d.connection_status==="offline")evidence(row,d.last_attempt_at,"offline","Collector",interval);
   if(d.kind==="switch")evidence(row,d.switch_seen,"online","SNMP",interval);
   evidence(row,d.nms_seen,"online","Collector",interval);
   evidence(row,d.monitored_at,stateFor(d.monitored_status),"Collector",interval);
   // A stored inventory label is not a verified online observation.
   if(!row.seen&&d.last_seen)evidence(row,d.last_seen,"unknown","Recorded",interval);
   devices.set(row.id,row);
 }
 for(const d of managed.results){
   if(!grant(d.kind,d.branch_id,d.pop_id))continue;
   const underlying=observedLegacy.get(d.id),old=devices.get(d.id);
   // Never resurrect an archived/foreign inventory device via its old overlay.
   if(d.id.startsWith("inventory:")&&(!underlying||!old||underlying.kind!==d.kind||underlying.branch_id!==d.branch_id||underlying.pop_id!==d.pop_id))continue;
   const row=old??{id:d.id,legacyId:null,name:d.name,kind:d.kind,branch_id:d.branch_id,pop_id:d.pop_id,state:"unknown",seen:null,source:null,threshold:null,polling:true,optical:view.optical&&hardwareAllowed(access,"olt.optical",d.branch_id,d.pop_id)};
   if(validNumber(d.rx_warning_dbm))row.threshold=d.rx_warning_dbm;
   const enabled=d.polling===1&&d.snmp_ro_enabled===1;
   if(!old)row.polling=enabled;
   if(enabled&&validNumber(d.last_sample)&&d.last_sample>0&&d.last_sample<=now/1000)evidence(row,new Date(d.last_sample*1000).toISOString(),stateFor(d.oper_status),"SNMP",d.polling_interval_sec?d.polling_interval_sec*2:defaultFresh);
   if(!row.polling)row.state="inactive";
   devices.set(row.id,row);
 }
 // When raw port history is routed to the receiver, query the same bounded
 // authenticated snapshot as Switch Details. Do not duplicate it into D1.
 if(env.COLLECTOR_TELEMETRY_MODE){
   const checks=[...devices.values()].filter(d=>d.kind==="switch"&&d.polling&&d.legacyId!==null);
   // The Worker must not fan out unbounded external requests: large fleets
   // retain known D1 evidence and display Unknown for unqueried sources.
   await Promise.allSettled(checks.slice(0,8).map(async d=>{
     const response=await readCollectorTelemetry(env,new URLSearchParams({telemetry:"switch",limit:"1"}),"device:"+d.legacyId);
     if(!response.ok)return;
     const reply=await response.json<{rows?:{payload?:{device_id?:number;source_timestamp?:string;ports?:unknown[]}}[]}>();
     const payload=reply.rows?.[0]?.payload;
     if(payload?.device_id===d.legacyId&&Array.isArray(payload.ports)&&payload.ports.length>0)evidence(d,payload.source_timestamp,"online","Collector",defaultFresh);
   }));
 }
 return {tenant,view,devices:[...devices.values()],optical:view.optical,now,customersVisible:allow("customers.view")};
}

type RawOptical={device_id:string;pon:string|null;onu:string;serial:string|null;mac:string|null;pppoe:string|null;rx:number|null;tx:number|null;stamp:string;source:Source;status:string|null};
type ConnectorSample={device_id:number;sample_type:string;item_key:string;status:string|null;rx_power_dbm:number|null;tx_power_dbm:number|null;source_timestamp:string;received_at:string;payload_json:string|null};
export async function readWeakOptics(env:CollectorTelemetryEnv,inventory:Inventory,details=false){
 if(!inventory.view.optical)return null;
 const enabled=inventory.devices.filter(d=>d.kind==="olt"&&d.optical&&d.polling&&d.threshold!==null);
 if(!enabled.length)return {sampled:0,weak:null as number|null,rows:[] as OpticalReading[],configured:false};
 const db=env.DB,map=new Map(enabled.map(d=>[d.id,d])),legacyIds=enabled.flatMap(d=>d.legacyId==null?[]:[d.legacyId]),ids=JSON.stringify(legacyIds);
 const [legacy,managed,connector]=await Promise.all([
  // Only a verified mapped, non-archived customer in the same device location can contribute PPPoE identity.
  db.prepare(`SELECT 'inventory:'||o.olt_device_id device_id,o.pon_port_key pon,o.onu_key onu,o.serial_number serial,o.learned_mac mac,
    CASE WHEN ?=1 AND c.id IS NOT NULL AND c.archived_at IS NULL AND c.branch_id IS d.branch_id AND (d.pop_id IS NULL OR c.pop_id IS d.pop_id) THEN c.username END pppoe,
    o.rx_power_dbm rx,o.tx_power_dbm tx,o.last_seen_at stamp,'Collector' source,o.status
    FROM nms_olt_onus o JOIN network_devices d ON d.id=o.olt_device_id LEFT JOIN nms_onu_pppoe_mappings m ON m.onu_id=o.id
    LEFT JOIN customers c ON c.id=m.customer_id WHERE o.olt_device_id IN(SELECT value FROM json_each(?)) LIMIT 10001`)
    .bind(Number(details&&inventory.customersVisible),ids).all<RawOptical>(),
  db.prepare(`SELECT device_id,pon_key pon,onu_key onu,serial,mac_address mac,NULL pppoe,rx_power_dbm rx,tx_power_dbm tx,
    datetime(last_sample,'unixepoch') stamp,'SNMP' source,oper_status status FROM network_olt_onus
    WHERE tenant_id=? AND device_id IN (SELECT value FROM json_each(?)) LIMIT 10001`).bind(inventory.tenant,JSON.stringify(enabled.map(d=>d.id))).all<RawOptical>(),
  env.COLLECTOR_TELEMETRY_MODE?readDeviceSnapshots<ConnectorSample>(env,"olt",legacyIds):
  db.prepare(`SELECT s.device_id,s.sample_type,s.item_key,s.status,s.rx_power_dbm,s.tx_power_dbm,s.source_timestamp,s.received_at,s.payload_json
   FROM olt_connector_samples s WHERE s.sample_type='onu' AND s.device_id IN (SELECT value FROM json_each(?))
    AND s.id=(SELECT t.id FROM olt_connector_samples t WHERE t.device_id=s.device_id AND t.sample_type=s.sample_type AND t.item_key=s.item_key ORDER BY julianday(t.source_timestamp) DESC,t.id DESC LIMIT 1) LIMIT 10001`).bind(ids).all<ConnectorSample>().then(r=>r.results)
 ]);
 if(legacy.results.length>10000||managed.results.length>10000||connector.length>10000||(env.COLLECTOR_TELEMETRY_MODE&&connector.length>=5000))throw Error("Optical summary exceeds bounded read");
 const normalized:RawOptical[]=connector.filter(s=>s.sample_type==="onu"&&fresh(s.received_at,defaultFresh,inventory.now)).map(s=>{
   let pon:string|null=null;try{const payload=JSON.parse(s.payload_json??"{}");if(typeof payload.pon_key==="string")pon=payload.pon_key}catch{/* legacy reading */}
   return {device_id:"inventory:"+s.device_id,pon,onu:s.item_key,serial:null,mac:null,pppoe:null,rx:s.rx_power_dbm,tx:s.tx_power_dbm,stamp:s.source_timestamp,source:"Collector",status:s.status};
 });
 const latest=new Map<string,RawOptical>();
 for(const value of [...legacy.results,...managed.results,...normalized]){
   if(!map.has(value.device_id)||!fresh(value.stamp,defaultFresh,inventory.now))continue;
   const key=JSON.stringify([value.device_id,value.pon,value.onu]),prior=latest.get(key);
   if(!prior||timestamp(value.stamp)>timestamp(prior.stamp))latest.set(key,{...value,serial:value.serial??prior?.serial??null,mac:value.mac??prior?.mac??null,pppoe:prior?.pppoe??value.pppoe});
   else if(prior){prior.serial??=value.serial;prior.mac??=value.mac;prior.pppoe??=value.pppoe;}
 }
 const measured=[...latest.values()].filter(r=>validNumber(r.rx)&&String(r.status).toLowerCase()==="online");
 const weak=measured.filter(r=>r.rx!<=map.get(r.device_id)!.threshold!);
 return {sampled:measured.length,weak:measured.length?weak.length:null,configured:true,rows:details?weak.map(r=>({...r,threshold:map.get(r.device_id)!.threshold!})).sort((a,b)=>a.rx!-b.rx!):[]};
}
export function healthCounts(devices:DeviceHealth[],kind:Kind){
 const rows=devices.filter(d=>d.kind===kind);
 return {total:rows.length,online:rows.filter(d=>d.state==="online").length,offline:rows.filter(d=>d.state==="offline").length,stale:rows.filter(d=>d.state==="stale").length,unknown:rows.filter(d=>d.state==="unknown"||d.state==="inactive").length,inactive:rows.filter(d=>d.state==="inactive").length};
}
