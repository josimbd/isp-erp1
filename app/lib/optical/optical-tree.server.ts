import { opticalFail,cleanText,positiveInt,finite,enumValue,uuidRequest,mutationReceipt,opticalPort,opticalBox,opticalDevice,loadOpticalEntityScope,type OpticalScope } from "./optical-identity.server";
import { availableOpticalPorts,visibleOpticalDevices } from "./optical-discovery.server";
import { hardwareAllowed } from "../hardware-permissions";
import { VERIFIED_CUSTOMER_ONU_SQL } from "../verified-customer-onu.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../customer-branch-scope.server";
import { opticalBudget } from "./optical-budget";

const id=(v:unknown,label:string)=>cleanText(v,label,200)!;
const opt=(v:unknown,label:string)=>cleanText(v,label,500,true);
type Port={id:string;olt_id:string;pon_port:string;max_onus:number|null;max_splitter_outputs:number;[key:string]:unknown};
type Splitter={id:string;tenant_id:string;olt_id:string;pon_port:string;tj_box_id:string|null;parent_type:string;parent_id:string;name:string;split_ratio:string;total_outputs:number;insertion_loss_db:number;loss_configured:number;status:string};
type Output={id:string;splitter_id:string;output_port_no:number;allocation_type:string;allocated_id:string|null;core_color:string|null;custom_loss_db:number|null;custom_loss_evidence:string|null;status:string};
type Pool={id:string;olt_id:string;pon_port:string;onu_mac_or_sn:string;onu_status:string|null;rx_power_dbm:number|null;tx_power_dbm:number|null;fiber_distance_m:number|null;matched_client_id:string|null;matched_pppoe_username:string|null;identity_verified:number;is_mapped:number;[key:string]:unknown};
const limitRows=12000; // transport protection, not a device/ratio limit; require narrower port
export async function treeView(s:OpticalScope,selected:string|null){
 const [devices,available,portsRaw,boxesRaw,profiles,switches]=await Promise.all([
  visibleOpticalDevices(s),availableOpticalPorts(s),
  s.db.prepare("SELECT * FROM optical_pon_profiles WHERE tenant_id=? ORDER BY olt_id,pon_port").bind(s.tenant).all<Port>(),
  s.db.prepare("SELECT id,box_code,box_name,area_zone,branch_id,pop_id,pole_number,latitude,longitude,gps_accuracy_m,incoming_cable_info,status,(photo_url IS NOT NULL) has_photo FROM optical_tj_boxes WHERE tenant_id=? ORDER BY box_name").bind(s.tenant).all<Record<string,unknown>&{branch_id:number|null;pop_id:number|null}>(),
  s.db.prepare("SELECT id,name,manufacturer,split_ratio,custom_ratio_label,total_outputs,default_loss_db,loss_evidence FROM optical_splitter_profiles WHERE tenant_id=? ORDER BY name").bind(s.tenant).all(),
  visibleOpticalDevices(s,"switch")
 ]);
 const dev=new Map(devices.map(d=>[d.id,d]));
 const ports=portsRaw.results.filter(p=>dev.has(p.olt_id)).map(p=>({...p,olt_name:dev.get(p.olt_id)!.name,branch_id:dev.get(p.olt_id)!.branch_id,pop_id:dev.get(p.olt_id)!.pop_id}));
 const boxes=boxesRaw.results.filter(b=>hardwareAllowed(s.access,"olt.view",b.branch_id,b.pop_id));
 if(selected&&!ports.some(p=>p.id===selected))opticalFail("PON not available",404);
 const portIds=selected?[selected]:ports.map(p=>p.id);
 const [splittersRaw,outputsRaw,poolRaw,uplinks]=await Promise.all([
 s.db.prepare(`SELECT z.* FROM optical_splitters z JOIN optical_pon_profiles p ON p.tenant_id=z.tenant_id AND p.olt_id=z.olt_id AND p.pon_port=z.pon_port
  WHERE z.tenant_id=? AND p.id IN(SELECT value FROM json_each(?)) ORDER BY z.name LIMIT ?`).bind(s.tenant,JSON.stringify(portIds),limitRows+1).all<Splitter>(),
 s.db.prepare(`SELECT o.* FROM optical_splitter_outputs o JOIN optical_splitters z ON z.tenant_id=o.tenant_id AND z.id=o.splitter_id
  JOIN optical_pon_profiles p ON p.tenant_id=z.tenant_id AND p.olt_id=z.olt_id AND p.pon_port=z.pon_port WHERE o.tenant_id=? AND p.id IN(SELECT value FROM json_each(?)) ORDER BY o.splitter_id,o.output_port_no LIMIT ?`).bind(s.tenant,JSON.stringify(portIds),limitRows+1).all<Output>(),
 s.db.prepare(`SELECT u.* FROM optical_unassigned_pool u JOIN optical_pon_profiles p ON p.tenant_id=u.tenant_id AND p.olt_id=u.olt_id AND p.pon_port=u.pon_port
  WHERE u.tenant_id=? AND p.id IN(SELECT value FROM json_each(?)) ORDER BY u.is_mapped,u.first_seen_at,u.id LIMIT ?`).bind(s.tenant,JSON.stringify(portIds),limitRows+1).all<Pool>(),
 s.db.prepare("SELECT id,switch_id,switch_port_key,vlan_key,olt_id,olt_uplink_port,evidence_status,evidence_ref,last_seen_at FROM optical_switch_uplinks WHERE tenant_id=? AND switch_id IN(SELECT value FROM json_each(?)) ORDER BY switch_id,switch_port_key").bind(s.tenant,JSON.stringify(switches.map(x=>x.id))).all<Record<string,unknown>>()
 ]);
 if([splittersRaw,outputsRaw,poolRaw].some(x=>x.results.length>limitRows))opticalFail("Select a single smaller PON view; complete topology exceeds this response.",413);
 const visibleBoxIds=new Set(boxes.map(b=>b.id));
 // Even if a stale imported tree contains a cross-scope TJ reference, do not leak it.
 const splitters=splittersRaw.results.filter(z=>!z.tj_box_id||visibleBoxIds.has(z.tj_box_id));
 const zs=new Map(splitters.map(z=>[z.id,z])),outputs=outputsRaw.results.filter(o=>zs.has(o.splitter_id));
 const edgeById=new Map(outputs.map(o=>[o.id,o]));
 const mapTo=new Map(outputs.filter(o=>o.allocation_type==="CLIENT_ONU"&&o.allocated_id).map(o=>[o.allocated_id!,o]));
 const pByKey=new Map(ports.map(p=>[JSON.stringify([p.olt_id,p.pon_port]),p]));
 const verifiedCustomers=new Map<string,{customer_id:string;username:string}>();
 if(s.canCustomers){
  const matches=await s.db.prepare(`SELECT CAST(o.id AS TEXT) source_record_id,CAST(c.id AS TEXT) customer_id,c.username
   FROM optical_unassigned_pool u JOIN nms_olt_onus o ON u.source_namespace='nms_olt_onus' AND u.source_record_id=CAST(o.id AS TEXT)
   JOIN nms_onu_pppoe_mappings m ON m.onu_id=o.id JOIN customers c ON c.id=m.customer_id
   LEFT JOIN packages p ON p.id=c.package_id JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)
   JOIN network_devices d ON d.id=o.olt_device_id JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=u.tenant_id
   JOIN optical_pon_profiles pp ON pp.tenant_id=u.tenant_id AND pp.olt_id=u.olt_id AND pp.pon_port=u.pon_port
   WHERE u.tenant_id=? AND pp.id IN(SELECT value FROM json_each(?)) AND u.olt_id='legacy:'||d.id
   AND u.pon_port=o.pon_port_key AND u.matched_client_id=CAST(c.id AS TEXT) AND lower(trim(u.matched_pppoe_username))=lower(trim(c.username))
   AND NOT EXISTS(SELECT 1 FROM network_workspace_devices w WHERE w.device_id=d.id AND w.tenant_id<>u.tenant_id)
   AND ${VERIFIED_CUSTOMER_ONU_SQL} AND (?=1 OR ${STAFF_CUSTOMER_SCOPE_SQL})`)
   .bind(s.tenant,JSON.stringify(portIds),Number(s.access.head),s.actor.staffId,Number(s.access.head),s.actor.staffId).all<{source_record_id:string;customer_id:string;username:string}>();
  for(const m of matches.results)verifiedCustomers.set(m.source_record_id,m);
 }
 const pool=poolRaw.results.map(u=>{
  const out=mapTo.get(u.id);const path:Output[]=[];const seen=new Set<string>();let edge=out,valid=true;
  while(edge){if(seen.has(edge.id)){valid=false;break;}seen.add(edge.id);path.push(edge);const z=zs.get(edge.splitter_id);
   if(!z){valid=false;break;}if(z.parent_type==="PON_PORT")break;edge=edgeById.get(z.parent_id);if(!edge){valid=false;break;}}
  const p=pByKey.get(JSON.stringify([u.olt_id,u.pon_port]));
  const config=p as unknown as Parameters<typeof opticalBudget>[0];
  const budget=p&&valid&&path.length?opticalBudget(config,path.map(o=>({...zs.get(o.splitter_id)!,custom_loss_db:o.custom_loss_db,custom_loss_evidence:o.custom_loss_evidence})),u.fiber_distance_m,u.rx_power_dbm):null;
  // Do not expose customer mappings without authorization; recheck current
  // Branch/POP permissions on the matched customer for any later detail/export.
  const m=u.source_namespace==="nms_olt_onus"?verifiedCustomers.get(String(u.source_record_id)):null;
  return {...u,new_discovery:u.acknowledged_at==null,matched_client_id:m?.customer_id??null,matched_pppoe_username:m?.username??null,budget};
 });
 const visibleUplinks=uplinks.results.filter(u=>!u.olt_id||dev.has(String(u.olt_id)));
 return {success:true,ports,available_ports:available,boxes,splitters,outputs,pool,profiles:profiles.results,switch_uplinks:visibleUplinks,settings:s.settings,canWrite:s.canWrite,canConfigure:s.canConfigure};
}
export async function treeMutation(s:OpticalScope,b:Record<string,unknown>){
 uuidRequest(b.request_id);const operation=enumValue(b.operation,["splitter_create","map","unmap","move","move_onu","mark_fault","bulk_map","ack","pon_config","profile_create"] as const,"operation");
 const db=s.db,t=s.tenant;let entity:string;const writes:D1PreparedStatement[]=[];
 const guardEntity=async(table:"optical_splitters"|"optical_splitter_outputs"|"optical_unassigned_pool",value:unknown)=>{const key=id(value,"record");await loadOpticalEntityScope(s,table,key,true);return key;};
 const checkedBox=async(raw:unknown,device:{branch_id:number|null;pop_id:number|null})=>{const key=opt(raw,"TJ Box");if(key){const box=await opticalBox(s,key,true);if(box.branch_id!==device.branch_id||box.pop_id!==device.pop_id)opticalFail("TJ and OLT must share the authorized service area",409);}return key;};
 if(operation==="pon_config"){
  if(!s.canConfigure)opticalFail("Tenant configuration permission required",403);
  const old=opt(b.port_id,"PON profile");
  const available=old?null:(await availableOpticalPorts(s)).find(p=>p.olt_id===b.olt_id&&p.pon_port===b.pon_port);
  if(!old&&!available)opticalFail("Choose a discovered PON",404);
  const scope=old?await opticalPort(s,old,true):null;
  if(available)await opticalDevice(s,available.olt_id,true);
  const max=positiveInt(b.max_onus,"hardware ONU capacity",true),outputs=positiveInt(b.max_splitter_outputs,"maximum supported splitter outputs")!;
  const capEvidence=opt(b.capacity_evidence,"capacity evidence");
  if(max!==null&&!capEvidence)opticalFail("Hardware capacity evidence required");
  const tx=finite(b.olt_sfp_tx_dbm,"OLT TX"),atten=finite(b.fiber_loss_db_per_km,"fiber loss"),connector=finite(b.connector_loss_db,"connector loss"),warning=finite(b.warning_rx_dbm,"warning threshold"),critical=finite(b.critical_rx_dbm,"critical threshold"),evidence=opt(b.optical_config_evidence,"optical evidence");
  if((atten!==null&&atten<0)||(connector!==null&&connector<0)||(warning!==null||critical!==null)&&(warning===null||critical===null||warning<=critical))opticalFail("Invalid optical thresholds/loss parameters");
  if([tx,atten,connector,warning,critical].some(v=>v!==null)&&!evidence)opticalFail("Optical configuration evidence required");
  entity=old??crypto.randomUUID();
  if(old)writes.push(db.prepare("UPDATE optical_pon_profiles SET max_onus=?,max_splitter_outputs=?,capacity_evidence=?,olt_sfp_tx_dbm=?,fiber_loss_db_per_km=?,connector_loss_db=?,warning_rx_dbm=?,critical_rx_dbm=?,optical_config_evidence=?,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND id=?").bind(max,outputs,capEvidence,tx,atten,connector,warning,critical,evidence,t,old));
  else writes.push(db.prepare("INSERT INTO optical_pon_profiles(id,tenant_id,olt_id,pon_port,max_onus,max_splitter_outputs,capacity_evidence,olt_sfp_tx_dbm,fiber_loss_db_per_km,connector_loss_db,warning_rx_dbm,critical_rx_dbm,optical_config_evidence) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(entity,t,available!.olt_id,available!.pon_port,max,outputs,capEvidence,tx,atten,connector,warning,critical,evidence));
 }else if(operation==="profile_create"){
  if(!s.canConfigure)opticalFail("Tenant configuration permission required",403);
  entity=crypto.randomUUID();const outputs=positiveInt(b.total_outputs,"output count")!,ratio=id(b.split_ratio,"ratio"),label=opt(b.custom_ratio_label,"custom ratio label"),loss=finite(b.default_loss_db,"loss"),evidence=opt(b.loss_evidence,"manufacturer evidence");
  if(ratio!=="CUSTOM"&&ratio!==`1:${outputs}`||ratio==="CUSTOM"&&!label||loss!==null&&(loss<0||!evidence))opticalFail("Ratio/loss requires actual manufacturer profile");
  writes.push(db.prepare("INSERT INTO optical_splitter_profiles(id,tenant_id,name,manufacturer,split_ratio,custom_ratio_label,total_outputs,default_loss_db,loss_evidence) VALUES(?,?,?,?,?,?,?,?,?)").bind(entity,t,id(b.name,"profile name"),opt(b.manufacturer,"manufacturer"),ratio,label,outputs,loss,evidence));
 }else if(operation==="splitter_create"){
  const parentType=enumValue(b.parent_type,["PON_PORT","SPLITTER_OUTPUT"] as const,"parent type"),parentId=id(b.parent_id,"parent");
  const {port,device}=parentType==="PON_PORT"?await opticalPort(s,parentId,true):await loadOpticalEntityScope(s,"optical_splitter_outputs",parentId,true);
  if(b.olt_id!==undefined&&b.olt_id!==port.olt_id||b.pon_port!==undefined&&b.pon_port!==port.pon_port)opticalFail("Parent PON mismatch",409);
  const box=await checkedBox(b.tj_box_id,device);
  const outputs=positiveInt(b.total_outputs,"output count")!;
  if(outputs>Number(port.max_splitter_outputs))opticalFail("Output count exceeds configured supported capacity",409);
  const profileId=opt(b.profile_id,"profile"),ratio=id(b.split_ratio,"ratio"),label=opt(b.custom_ratio_label,"custom ratio label");
  const profile=profileId?await db.prepare("SELECT id,default_loss_db,loss_evidence FROM optical_splitter_profiles WHERE tenant_id=? AND id=? AND total_outputs=? AND split_ratio=? AND custom_ratio_label IS ?").bind(t,profileId,outputs,ratio,label).first<{id:string;default_loss_db:number|null;loss_evidence:string|null}>():null;
  if(profileId&&!profile)opticalFail("Profile mismatch",409);
  const explicit=finite(b.insertion_loss_db,"insertion loss"),loss=explicit??profile?.default_loss_db??null,evidence=opt(b.loss_evidence,"loss evidence")??(explicit===null?profile?.loss_evidence??null:null);
  if(loss!==null&&(loss<0||!evidence))opticalFail("Configured loss needs evidence");
  entity=crypto.randomUUID();writes.push(db.prepare("INSERT INTO optical_splitters(id,tenant_id,olt_id,pon_port,tj_box_id,profile_id,parent_type,parent_id,name,split_ratio,custom_ratio_label,total_outputs,insertion_loss_db,loss_configured,loss_evidence,cable_core_info,incoming_core_color,location_note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(entity,t,port.olt_id,port.pon_port,box,profileId,parentType,parentId,id(b.name,"splitter name"),ratio,label,outputs,loss??0,Number(loss!==null),evidence,opt(b.cable_core_info,"cable core"),opt(b.incoming_core_color??b.core_color,"core color"),opt(b.location_note,"location")));
 }else if(operation==="move"){
  entity=await guardEntity("optical_splitters",b.splitter_id);
  const type=enumValue(b.parent_type,["PON_PORT","SPLITTER_OUTPUT"] as const,"parent type"),parent=id(b.parent_id,"parent");
  const a=await loadOpticalEntityScope(s,"optical_splitters",entity,true),z=type==="PON_PORT"?await opticalPort(s,parent,true):await loadOpticalEntityScope(s,"optical_splitter_outputs",parent,true);
  if(a.port.id!==z.port.id)opticalFail("Cannot move a splitter across PON identities",409);
  writes.push(db.prepare("UPDATE optical_splitters SET parent_type=?,parent_id=?,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND id=?").bind(type,parent,t,entity));
 }else if(operation==="map"||operation==="bulk_map"||operation==="move_onu"){
  const list=operation==="bulk_map"?b.assignments:[{output_id:b.output_id,onu_pool_id:b.onu_pool_id}];
  // Transaction/request protection, not a PON or splitter hardware cap.
  if(!Array.isArray(list)||!list.length||list.length>30)opticalFail("Select a bounded assignment batch");
  const outSeen=new Set(),onuSeen=new Set();
  entity=operation==="bulk_map"?String(b.request_id):id(b.output_id,"output");
  if(operation==="move_onu"){
   const from=await guardEntity("optical_splitter_outputs",b.from_output_id),onu=await guardEntity("optical_unassigned_pool",b.onu_pool_id);
   if(from===entity)opticalFail("Select a different output");
   writes.push(db.prepare("UPDATE optical_splitter_outputs SET allocation_type='FREE',allocated_id=NULL,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND id=? AND allocation_type='CLIENT_ONU' AND allocated_id=?").bind(t,from,onu));
  }
  for(const r of list){
   if(!r||typeof r!=="object"||Array.isArray(r))opticalFail("Invalid assignment");
   const output=await guardEntity("optical_splitter_outputs",r.output_id),onu=await guardEntity("optical_unassigned_pool",r.onu_pool_id);
   if(outSeen.has(output)||onuSeen.has(onu))opticalFail("Duplicate assignment",409);
   outSeen.add(output);onuSeen.add(onu);
   writes.push(db.prepare("UPDATE optical_splitter_outputs SET allocation_type='CLIENT_ONU',allocated_id=?,core_color=coalesce(?,core_color),updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND id=? AND allocation_type='FREE' AND status='OK'").bind(onu,opt(r.core_color??b.core_color,"core color"),t,output));
  }
 }else if(operation==="unmap"){
  entity=await guardEntity("optical_splitter_outputs",b.output_id);
  const onu=await guardEntity("optical_unassigned_pool",b.onu_pool_id);
  writes.push(db.prepare("UPDATE optical_splitter_outputs SET allocation_type='FREE',allocated_id=NULL,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND id=? AND allocation_type='CLIENT_ONU' AND allocated_id=?").bind(t,entity,onu));
 }else if(operation==="ack"){
  entity=await guardEntity("optical_unassigned_pool",b.onu_pool_id);
  writes.push(db.prepare("UPDATE optical_unassigned_pool SET acknowledged_at=coalesce(acknowledged_at,CURRENT_TIMESTAMP) WHERE tenant_id=? AND id=?").bind(t,entity));
 }else{
  const kind=enumValue(b.entity_type,["tj","splitter","output"] as const,"entity type");
  const table=kind==="tj"?"optical_tj_boxes":kind==="splitter"?"optical_splitters":"optical_splitter_outputs";
  if(kind==="tj"){entity=id(b.entity_id,"TJ Box");await opticalBox(s,entity,true);}else entity=await guardEntity(table as "optical_splitters"|"optical_splitter_outputs",b.entity_id);
  const st=kind==="output"?enumValue(b.status,["OK","FAULT"] as const,"status"):kind==="tj"?enumValue(b.status,["ACTIVE","DAMAGED","MAINTENANCE","FAULT"] as const,"status"):enumValue(b.status,["ACTIVE","FAULT","MAINTENANCE"] as const,"status");
  // Fixed table allowlist; no dynamic user SQL identifier.
  writes.push(db.prepare(`UPDATE ${table} SET status=?,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND id=?`).bind(st,t,entity));
 }
 return mutationReceipt(s,b,entity,writes,operation);
}
