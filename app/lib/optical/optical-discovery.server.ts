import { digestHex } from "../auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../customer-branch-scope.server";
import { VERIFIED_CUSTOMER_ONU_SQL } from "../verified-customer-onu.server";
import { hardwareAllowed } from "../hardware-permissions";
import { opticalDevice,opticalFail,opticalPort,uuidRequest,requirePlace,scheduledOpticalScope,type OpticalEnv,type OpticalScope,type OpticalDevice,type Place } from "./optical-identity.server";

const sourcePage=12; // bounded query size, not a hardware limit
type DeviceMeta=Place&{id:string|number;name:string;kind:"olt"|"switch"};
type AvailablePort={olt_id:string;pon_port:string;olt_name:string;branch_id:number|null;pop_id:number|null};
type Observation={source_namespace:string;source_record_id:string;onu_index:string;pon_port:string;serial:string|null;mac:string|null;state:string|null;rx:number|null;tx:number|null;distance:number|null;last:string|null;legacyId?:number};
const status=(raw:string|null)=>{const s=(raw??"").trim().toUpperCase().replace(/[\s-]+/g,"_");return s==="ONLINE"||s==="UP"?"ONLINE":s==="LOS"?"LOS":s==="DYINGGASP"||s==="DYING_GASP"?"DYING_GASP":s==="OFFLINE"||s==="DOWN"?"OFFLINE":"UNKNOWN";};
const num=(v:unknown)=>typeof v==="number"&&Number.isFinite(v)?v:null;
export const normalizeOpticalMac=(v:unknown)=>{if(typeof v!=="string")return null;const x=v.replace(/[:\-\.\s]/g,"").toUpperCase();return /^[0-9A-F]{12}$/.test(x)&&x!=="000000000000"&&x!=="FFFFFFFFFFFF"?x:null;};
export const normalizeOpticalSerial=(v:unknown)=>{if(typeof v!=="string")return null;const x=v.trim().toUpperCase();return /^[A-Z0-9][A-Z0-9-]{3,119}$/.test(x)&&!["UNKNOWN","NONE","NULL","N/A"].includes(x)&&!/^0+$/.test(x)?x:null;};
export function observationKey(serial:unknown,mac:unknown){const sn=normalizeOpticalSerial(serial),m=normalizeOpticalMac(mac);return sn?"sn:"+sn:m?"mac:"+m:null;}
function normalizedStamp(raw:unknown){if(typeof raw!=="string")return null;const normalized=raw.includes("T")?raw:raw.replace(" ","T")+"Z";const time=Date.parse(normalized);return Number.isFinite(time)&&time<=Date.now()+60000?new Date(time).toISOString():null;}
export async function visibleOpticalDevices(s:OpticalScope,kind:"olt"|"switch"="olt"){
 const [legacy,modern]=await Promise.all([
 s.db.prepare(`SELECT d.id,d.name,d.branch_id,d.pop_id,lower(coalesce(d.device_type,d.type)) kind
   FROM network_devices d JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=?
   WHERE lower(coalesce(d.device_type,d.type))=? AND lower(coalesce(d.status,'')) NOT IN ('archived','inactive','disabled','retired')
   AND NOT EXISTS(SELECT 1 FROM network_workspace_devices w WHERE w.device_id=d.id AND w.tenant_id<>?) ORDER BY d.id`).bind(s.tenant,kind,s.tenant).all<DeviceMeta>(),
 s.db.prepare("SELECT id,name,branch_id,pop_id,lower(device_category) kind FROM network_olt_switches WHERE tenant_id=? AND device_category=? AND archived_at IS NULL ORDER BY id").bind(s.tenant,kind.toUpperCase()).all<DeviceMeta>()
 ]);
 const visible=(r:DeviceMeta)=>hardwareAllowed(s.access,kind==="olt"?"olt.view":"switch.view",r.branch_id,r.pop_id);
 return [...legacy.results.filter(visible).map(d=>({...d,id:"legacy:"+d.id,sourceId:String(d.id),namespace:"legacy" as const})),...modern.results.filter(visible).map(d=>({...d,id:"inventory:"+d.id,sourceId:String(d.id),namespace:"inventory" as const}))] as OpticalDevice[];
}
export async function availableOpticalPorts(s:OpticalScope){
 const devices=await visibleOpticalDevices(s),lookup=new Map(devices.map(d=>[d.id,d]));
 const [legacy,modern]=await Promise.all([
 s.db.prepare(`SELECT DISTINCT CAST(o.olt_device_id AS TEXT) source_id,o.pon_port_key AS pon_port FROM nms_olt_onus o JOIN network_devices d ON d.id=o.olt_device_id
 JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=? WHERE o.olt_device_id IN(SELECT value FROM json_each(?))
 AND NOT EXISTS(SELECT 1 FROM network_workspace_devices owner WHERE owner.device_id=d.id AND owner.tenant_id<>?) ORDER BY source_id,pon_port`).bind(s.tenant,JSON.stringify(devices.filter(d=>d.namespace==="legacy").map(d=>Number(d.sourceId))),s.tenant).all<{source_id:string;pon_port:string}>(),
 s.db.prepare(`SELECT device_id AS source_id,port_key AS pon_port FROM network_olt_ports WHERE tenant_id=? AND kind='pon' AND device_id IN(SELECT value FROM json_each(?))
 UNION SELECT device_id,pon_key FROM network_olt_onus WHERE tenant_id=? AND pon_key IS NOT NULL AND device_id IN(SELECT value FROM json_each(?)) ORDER BY source_id,pon_port`).bind(s.tenant,JSON.stringify(devices.filter(d=>d.namespace==="inventory").map(d=>d.sourceId)),s.tenant,JSON.stringify(devices.filter(d=>d.namespace==="inventory").map(d=>d.sourceId))).all<{source_id:string;pon_port:string}>()
 ]);
 const ret:AvailablePort[]=[];
 for(const [ns,rows] of [["legacy",legacy.results],["inventory",modern.results]] as const)for(const p of rows){
  const d=lookup.get(ns+":"+p.source_id);if(d&&p.pon_port&&p.pon_port.length<=180)ret.push({olt_id:d.id,pon_port:p.pon_port,olt_name:d.name,branch_id:d.branch_id,pop_id:d.pop_id});
 }
 return ret;
}
async function observations(s:OpticalScope,d:OpticalDevice,pon:string,offset:number):Promise<{rows:Observation[];more:boolean}>{
 if(d.namespace==="legacy"){
 const r=await s.db.prepare(`SELECT o.id,o.onu_key,o.serial_number,o.learned_mac,o.status,o.rx_power_dbm,o.tx_power_dbm,o.distance_m,o.last_seen_at
 FROM nms_olt_onus o JOIN network_devices d ON d.id=o.olt_device_id JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=?
 WHERE o.olt_device_id=? AND o.pon_port_key=? AND NOT EXISTS(SELECT 1 FROM network_workspace_devices owner WHERE owner.device_id=d.id AND owner.tenant_id<>?)
 ORDER BY o.id LIMIT ? OFFSET ?`).bind(s.tenant,Number(d.sourceId),pon,s.tenant,sourcePage+1,offset).all<{id:number;onu_key:string;serial_number:string|null;learned_mac:string|null;status:string|null;rx_power_dbm:number|null;tx_power_dbm:number|null;distance_m:number|null;last_seen_at:string|null}>();
 return {more:r.results.length>sourcePage,rows:r.results.slice(0,sourcePage).map(o=>({source_namespace:"nms_olt_onus",source_record_id:String(o.id),onu_index:o.onu_key,pon_port:pon,serial:o.serial_number,mac:o.learned_mac,state:o.status,rx:num(o.rx_power_dbm),tx:num(o.tx_power_dbm),distance:num(o.distance_m),last:normalizedStamp(o.last_seen_at),legacyId:o.id}))};
 }
 const r=await s.db.prepare("SELECT onu_key,serial,mac_address,oper_status,rx_power_dbm,tx_power_dbm,last_sample FROM network_olt_onus WHERE tenant_id=? AND device_id=? AND pon_key=? ORDER BY onu_key LIMIT ? OFFSET ?").bind(s.tenant,d.sourceId,pon,sourcePage+1,offset).all<{onu_key:string;serial:string|null;mac_address:string|null;oper_status:string|null;rx_power_dbm:number|null;tx_power_dbm:number|null;last_sample:number|null}>();
 return {more:r.results.length>sourcePage,rows:r.results.slice(0,sourcePage).map(o=>({source_namespace:"network_olt_onus",source_record_id:JSON.stringify([d.sourceId,o.onu_key]),onu_index:o.onu_key,pon_port:pon,serial:o.serial,mac:o.mac_address,state:o.oper_status,rx:num(o.rx_power_dbm),tx:num(o.tx_power_dbm),distance:null,last:typeof o.last_sample==="number"&&Number.isFinite(o.last_sample)&&o.last_sample*1000<=Date.now()+60000&&o.last_sample>0?new Date(o.last_sample*1000).toISOString():null}))};
}
async function sourceIdentityUnique(s:OpticalScope,identity:string){
 const value=identity.slice(identity.indexOf(":")+1),serial=identity.startsWith("sn:");
 // Both repositories are checked, not just the current page. Overlapping
 // legacy/modern representations remain ambiguous until an approved device
 // identity/alias proof exists; never assume IDs from different tables match.
 const oldExpr=serial?"upper(trim(o.serial_number))":"replace(replace(replace(replace(upper(trim(o.learned_mac)),':',''),'-',''),'.',''),' ','')";
 const newExpr=serial?"upper(trim(serial))":"replace(replace(replace(replace(upper(trim(mac_address)),':',''),'-',''),'.',''),' ','')";
 const [legacy,modern]=await Promise.all([
 s.db.prepare("SELECT COUNT(*) n FROM nms_olt_onus o JOIN network_devices d ON d.id=o.olt_device_id JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=? WHERE "+oldExpr+"=? AND NOT EXISTS(SELECT 1 FROM network_workspace_devices w WHERE w.device_id=d.id AND w.tenant_id<>?)").bind(s.tenant,value,s.tenant).first<{n:number}>(),
 s.db.prepare("SELECT COUNT(*) n FROM network_olt_onus WHERE tenant_id=? AND "+newExpr+"=?").bind(s.tenant,value).first<{n:number}>()
 ]);
 return Number(legacy?.n??0)+Number(modern?.n??0)===1;
}
async function verifiedMatch(s:OpticalScope,o:Observation){
 if(!s.canCustomers||o.legacyId===undefined)return null;
 const r=await s.db.prepare(`SELECT m.customer_id id,m.pppoe_username username,m.confidence
 FROM nms_olt_onus o JOIN nms_onu_pppoe_mappings m ON m.onu_id=o.id JOIN customers c ON c.id=m.customer_id
 LEFT JOIN packages p ON p.id=c.package_id JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)
 JOIN network_devices d ON d.id=o.olt_device_id JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=?
 WHERE o.id=? AND NOT EXISTS(SELECT 1 FROM network_workspace_devices w WHERE w.device_id=d.id AND w.tenant_id<>?) AND ${VERIFIED_CUSTOMER_ONU_SQL} AND (?=1 OR ${STAFF_CUSTOMER_SCOPE_SQL}) LIMIT 2`).bind(s.tenant,o.legacyId,s.tenant,Number(s.access.head),s.actor.staffId,Number(s.access.head),s.actor.staffId).all<{id:number;username:string;confidence:string}>();
 return r.results.length===1?r.results[0]:null;
}
export async function syncOptical(s:OpticalScope,body:Record<string,unknown>,namespace="optical_projection"){
 if(!s.settings.auto_sync_enabled)opticalFail("Optical auto-sync is off",409);
 const req=uuidRequest(body.request_id),digest=await digestHex(JSON.stringify([s.actor.staffId,body]));
 const receipt=async()=>await s.db.prepare("SELECT payload_digest,staged_count,unresolved_count FROM optical_sync_receipts WHERE tenant_id=? AND source_namespace=? AND source_event_id=?").bind(s.tenant,namespace,req).first<{payload_digest:string;staged_count:number;unresolved_count:number}>();
 const old=await receipt();if(old){if(old.payload_digest!==digest)opticalFail("Conflicting sync reference",409);return {success:true,replayed:true,staged:old.staged_count,unresolved:old.unresolved_count};}
 // Configuration is deliberately required before physical grouping. Expose all
 // observed port identities in availableOpticalPorts, do not invent capacity.
 const avail=await availableOpticalPorts(s);
 const all=await s.db.prepare("SELECT id,olt_id,pon_port FROM optical_pon_profiles WHERE tenant_id=? ORDER BY olt_id,pon_port").bind(s.tenant).all<{id:string;olt_id:string;pon_port:string}>();
 const permitted=all.results.filter(p=>avail.some(a=>a.olt_id===p.olt_id&&a.pon_port===p.pon_port));
 const unconfigured=avail.filter(a=>!permitted.some(p=>p.olt_id===a.olt_id&&p.pon_port===a.pon_port)).length;
 const requested=body.port_id;
 const selected=typeof requested==="string"?permitted.find(p=>p.id===requested):permitted[0];
 if(!selected){return {success:true,staged:0,unresolved:0,unconfigured_ports:unconfigured,notice:"Configure a discovered PON's actual capacity first; no data guessed."};}
 const offset=body.offset??0;if(typeof offset!=="number"||!Number.isSafeInteger(offset)||offset<0)opticalFail("Invalid sync page");
 const {device}=await opticalPort(s,selected.id,true);
 const {rows,more}=await observations(s,device,selected.pon_port,offset);
 const writes:D1PreparedStatement[]=[];let staged=0,unresolved=0;
 // Stage only collector-confirmed switch port observations; do not guess VLAN
 // or infer physical OLT connectivity simply from a learned client MAC.
 const switches=await visibleOpticalDevices(s,"switch");
 const allowedSwitches:string[]=[];
 for(const sw of switches.filter(x=>x.namespace==="inventory")){
   try{await requirePlace(s,sw,true,"switch");allowedSwitches.push(sw.sourceId);}catch(e){if(!(e instanceof Response)||![403,404].includes(e.status))throw e;}
 }
 if(allowedSwitches.length){
   const ports=await s.db.prepare("SELECT device_id,port_key,last_sample FROM network_olt_ports WHERE tenant_id=? AND kind='uplink' AND device_id IN(SELECT value FROM json_each(?)) ORDER BY last_sample DESC LIMIT ?").bind(s.tenant,JSON.stringify(allowedSwitches),sourcePage).all<{device_id:string;port_key:string;last_sample:number}>();
   for(const p of ports.results)if(Number.isFinite(p.last_sample)&&p.last_sample>0&&p.last_sample*1000<=Date.now()+60000){
    writes.push(s.db.prepare(`INSERT INTO optical_switch_uplinks(id,tenant_id,switch_id,switch_port_key,vlan_key,evidence_status,sync_source,last_seen_at)
     VALUES(?,?,?,?,'','UNVERIFIED','EXISTING_TELEMETRY',?) ON CONFLICT(tenant_id,switch_id,switch_port_key,vlan_key)
     DO UPDATE SET last_seen_at=excluded.last_seen_at WHERE optical_switch_uplinks.last_seen_at IS NULL OR julianday(excluded.last_seen_at)>=julianday(optical_switch_uplinks.last_seen_at)`)
      .bind(crypto.randomUUID(),s.tenant,"inventory:"+p.device_id,p.port_key,new Date(p.last_sample*1000).toISOString()));
   }
 }
 // Same-batch physical identity collision is ambiguous, never mapped.
 const counts=new Map<string,number>();for(const o of rows){const k=observationKey(o.serial,o.mac);if(k)counts.set(k,(counts.get(k)??0)+1);}
 for(const o of rows){
  const identity=observationKey(o.serial,o.mac);if(!identity||!o.last){unresolved++;continue;}
  const existing=await s.db.prepare("SELECT id,canonical_onu_key,is_mapped,identity_verified,match_confidence FROM optical_unassigned_pool WHERE tenant_id=? AND source_namespace=? AND source_record_id=?").bind(s.tenant,o.source_namespace,o.source_record_id).first<{id:string;canonical_onu_key:string|null;is_mapped:number;identity_verified:number;match_confidence:string}>();
  // Cross-source observations are staged but never assumed to be the same physical ONU.
  const other=await s.db.prepare("SELECT 1 FROM optical_unassigned_pool WHERE tenant_id=? AND canonical_onu_key=? AND identity_verified=1 AND NOT(source_namespace=? AND source_record_id=?)").bind(s.tenant,identity,o.source_namespace,o.source_record_id).first();
  const verified=!other&&counts.get(identity)===1&&await sourceIdentityUnique(s,identity);
  if(existing?.is_mapped&&existing.canonical_onu_key!==identity){unresolved++;continue;}
  let m=verified?await verifiedMatch(s,o):null;
  // Preserve manually verified links; canonical source never overwrites manual identity.
  if(existing?.match_confidence==="VERIFIED_MANUAL")m=null;
  const confidence=m?(m.confidence==="manual"?"VERIFIED_MANUAL":"VERIFIED_AUTO"):verified?"UNVERIFIED":"AMBIGUOUS";
  const distance=o.distance===null||o.distance<0?null:Math.round(o.distance);
  const id=existing?.id??crypto.randomUUID();
  writes.push(s.db.prepare(`INSERT INTO optical_unassigned_pool
  (id,tenant_id,olt_id,pon_port,onu_index,onu_mac_or_sn,rx_power_dbm,tx_power_dbm,fiber_distance_m,onu_status,matched_pppoe_username,matched_client_id,match_confidence,sync_source,source_namespace,source_record_id,canonical_onu_key,identity_verified,last_seen_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'EXISTING_TELEMETRY',?,?,?,?,?)
  ON CONFLICT(tenant_id,source_namespace,source_record_id) DO UPDATE SET
   rx_power_dbm=excluded.rx_power_dbm,tx_power_dbm=excluded.tx_power_dbm,fiber_distance_m=excluded.fiber_distance_m,onu_status=excluded.onu_status,last_seen_at=excluded.last_seen_at,
   olt_id=CASE WHEN optical_unassigned_pool.is_mapped=0 THEN excluded.olt_id ELSE optical_unassigned_pool.olt_id END,
   pon_port=CASE WHEN optical_unassigned_pool.is_mapped=0 THEN excluded.pon_port ELSE optical_unassigned_pool.pon_port END,
   canonical_onu_key=CASE WHEN optical_unassigned_pool.is_mapped=0 AND optical_unassigned_pool.match_confidence<>'VERIFIED_MANUAL' THEN excluded.canonical_onu_key ELSE optical_unassigned_pool.canonical_onu_key END,
   identity_verified=CASE WHEN optical_unassigned_pool.is_mapped=0 AND optical_unassigned_pool.match_confidence<>'VERIFIED_MANUAL' THEN excluded.identity_verified ELSE optical_unassigned_pool.identity_verified END,
   matched_client_id=CASE WHEN optical_unassigned_pool.is_mapped=0 AND optical_unassigned_pool.match_confidence<>'VERIFIED_MANUAL' THEN excluded.matched_client_id ELSE optical_unassigned_pool.matched_client_id END,
   matched_pppoe_username=CASE WHEN optical_unassigned_pool.is_mapped=0 AND optical_unassigned_pool.match_confidence<>'VERIFIED_MANUAL' THEN excluded.matched_pppoe_username ELSE optical_unassigned_pool.matched_pppoe_username END,
   match_confidence=CASE WHEN optical_unassigned_pool.is_mapped=0 AND optical_unassigned_pool.match_confidence<>'VERIFIED_MANUAL' THEN excluded.match_confidence ELSE optical_unassigned_pool.match_confidence END
   WHERE optical_unassigned_pool.last_seen_at IS NULL OR julianday(excluded.last_seen_at)>=julianday(optical_unassigned_pool.last_seen_at)`)
   .bind(id,s.tenant,selected.olt_id,selected.pon_port,o.onu_index,identity.slice(identity.indexOf(":")+1),o.rx,o.tx,distance,status(o.state),m?.username??null,m?String(m.id):null,confidence,o.source_namespace,o.source_record_id,identity,Number(verified),o.last));
  staged++;if(!verified)unresolved++;
 }
 try{
  const result=await s.db.batch([s.db.prepare("INSERT INTO optical_sync_receipts(id,tenant_id,source_namespace,source_event_id,payload_digest,staged_count,unresolved_count) VALUES(?,?,?,?,?,?,?)").bind(crypto.randomUUID(),s.tenant,namespace,req,digest,staged,unresolved),...writes]);
  if(result.some(x=>!x.success))opticalFail("Projection not confirmed",409);
 }catch(e){const seen=await receipt();if(seen&&seen.payload_digest===digest) return {success:true,replayed:true,staged:seen.staged_count,unresolved:seen.unresolved_count};if(e instanceof Response)throw e;opticalFail("Concurrent or conflicting observation. Refresh before retrying.",409);}
 return {success:true,port_id:selected.id,staged,unresolved,unconfigured_ports:unconfigured,next_offset:more?offset+sourcePage:null,notice:"Committed observations only; unverified physical links remain unassigned."};
}

/** One bounded existing-snapshot page per existing scheduler wake. Pages are
 * selected by least-recent successful receipt; no new cron, provider calls,
 * credentials or machine-ingest endpoints. OFF is a no-op. */
export async function runOpticalScheduledProjection(env:OpticalEnv){
 const s=await scheduledOpticalScope(env);if(!s)return;
 const avail=await availableOpticalPorts(s);
 const configured=await s.db.prepare("SELECT id,olt_id,pon_port FROM optical_pon_profiles WHERE tenant_id=? ORDER BY id").bind(s.tenant).all<{id:string;olt_id:string;pon_port:string}>();
 const visible=configured.results.filter(p=>avail.some(x=>x.olt_id===p.olt_id&&x.pon_port===p.pon_port));
 if(!visible.length)return;
 const chosen=await s.db.prepare(`SELECT p.id,p.olt_id,p.pon_port,MAX(r.created_at) last
  FROM optical_pon_profiles p LEFT JOIN optical_sync_receipts r ON r.tenant_id=p.tenant_id
  AND substr(r.source_namespace,1,length('scheduled_optical:'||p.id||':'))='scheduled_optical:'||p.id||':'
  WHERE p.tenant_id=? AND p.id IN(SELECT value FROM json_each(?))
  GROUP BY p.id,p.olt_id,p.pon_port ORDER BY last,p.id LIMIT 1`).bind(s.tenant,JSON.stringify(visible.map(p=>p.id))).first<{id:string;olt_id:string;pon_port:string}>();
 if(!chosen)return;
 const d=await opticalDevice(s,chosen.olt_id,true);
 const n=d.namespace==="legacy"?await s.db.prepare("SELECT COUNT(*) n FROM nms_olt_onus o JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=? WHERE o.olt_device_id=? AND o.pon_port_key=?").bind(s.tenant,Number(d.sourceId),chosen.pon_port).first<{n:number}>():
 await s.db.prepare("SELECT COUNT(*) n FROM network_olt_onus WHERE tenant_id=? AND device_id=? AND pon_key=?").bind(s.tenant,d.sourceId,chosen.pon_port).first<{n:number}>();
 const count=Number(n?.n??0),prefix="scheduled_optical:"+chosen.id+":";
 const history=await s.db.prepare("SELECT source_namespace,MAX(created_at) AS last FROM optical_sync_receipts WHERE tenant_id=? AND substr(source_namespace,1,length(?))=? GROUP BY source_namespace").bind(s.tenant,prefix,prefix).all<{source_namespace:string;last:string}>();
 const times=new Map(history.results.map(x=>[x.source_namespace,x.last]));
 let next={offset:0,ns:prefix+"0",last:times.get(prefix+"0")??""};
 for(let offset=sourcePage;offset<count;offset+=sourcePage){const ns=prefix+offset,last=times.get(ns)??"";if(last<next.last)next={offset,ns,last};}
 await syncOptical(s,{request_id:crypto.randomUUID(),port_id:chosen.id,offset:next.offset},next.ns);
}
