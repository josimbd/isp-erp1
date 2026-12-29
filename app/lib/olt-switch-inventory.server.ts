import {getStaffSession,hasPermission,type AuthEnv} from "./auth.server";
import {deviceContext,deviceInventory} from "./device-workspace.server";
import {unavailable} from "./mikrotik-workspace.server";
import {categories,snmpAccessKey,stale,type Category,type Device,type Detail,type Inventory,type Operation,type Profile,type Reading} from "./olt-switch";

export type OltEnv=AuthEnv&{NID_ENCRYPTION_KEY?:string};
export type Scope=Awaited<ReturnType<typeof deviceContext>>;
export const cols="id,name,device_category,branch_id,pop_id,host,snmp_version,snmp_port,polling_interval_sec,snmp_ro_enabled,snmp_rw_enabled,revision,high_temp_c,rx_warning_dbm,rx_critical_dbm,uptime_text,cpu_usage_pct,ram_usage_pct,temperature_c,oper_status,last_sample";
export const family=(cat:Category)=>cat==="OLT"?"olt":cat==="SWITCH"?"switch":"mikrotik";
export async function staffScope(env:OltEnv,req:Request){
 const actor=await getStaffSession(env,req,false,{throwOnError:true});
 if(!actor)return unavailable(401,"Please sign in.");
 const s=await deviceContext(env,actor);
 if(!categories.some(c=>s.grant(family(c),"view")))return unavailable(403,"Device access is required.");
 return s;
}
export async function writable(db:D1Database,s:Scope,cat:Category,op:"edit"|"add",branch:number|null,pop:number|null){
 const place={branch_id:branch,pop_id:pop};
 if(!s.grant(family(cat),"view",place)||!s.grant(family(cat),op,place)||s.disabled.includes("action."+op))return false;
 if(s.access.head)return true;
 return !!await db.prepare(`SELECT 1 FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND (pop_id IS NULL OR pop_id IS ?) AND access_level IN ('write','full')
 UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=? AND pop_id=? AND ? IS NULL`).bind(s.actor.staffId,branch,pop,s.actor.staffId,pop,branch).first();
}
export async function ownDevice(db:D1Database,s:Scope,id:string){
 const d=await db.prepare("SELECT "+cols+",oid_profile,(collector_hash IS NOT NULL) enrolled FROM network_olt_switches WHERE tenant_id=? AND id=? AND archived_at IS NULL").bind(s.tenant,id).first<Omit<Device,"enrolled">&{oid_profile:string;enrolled:number}>();
 if(!d||!s.grant(family(d.device_category),"view",d))return unavailable(404,"Device unavailable.");
 const path=await db.prepare("SELECT value FROM settings WHERE key=?").bind(snmpAccessKey(s.tenant,id)).first<string>("value");
 const {oid_profile,...safe}=d,canEdit=await writable(db,s,d.device_category,"edit",d.branch_id,d.pop_id);
 return {...safe,snmp_access:path==="dst_nat"?"dst_nat":"private",readonly:false,canEdit,enrolled:!!d.enrolled,profile:canEdit?JSON.parse(oid_profile) as Profile:undefined,oper_status:stale(d)} as Device;
}
export async function legacyInventory(env:OltEnv,s:Scope){
 const old=await deviceInventory(env,s);
 const devices:Device[]=old.devices.filter(d=>d.family!=="collector").map(d=>{
 const numeric=(...keys:string[])=>{for(const k of keys){const v=d.metrics[k];if(v!=null&&v!==""&&Number.isFinite(Number(v)))return Number(v)}return null};
 return {id:(d.family==="mikrotik"?"router:":"inventory:")+d.id,name:d.name,inactive:!!d.inactive,
 canSync:!d.inactive&&d.canEdit&&["pull","both"].includes(d.direction)&&d.collection?.discovery!==false&&d.modes.some(m=>m.enabled)&&!s.disabled.includes("action.sync"),source:d.seen&&d.online===true?"Collector":null,device_category:d.family==="olt"?"OLT":d.family==="mikrotik"||d.role.toLowerCase()==="router"?"ROUTER":"SWITCH",
 branch_id:d.branch_id,pop_id:d.pop_id,host:String(d.metrics["Public IP"]??d.modes.find(x=>x.host)?.host??""),snmp_port:null,snmp_version:"",polling_interval_sec:d.interval,
 snmp_ro_enabled:Number(d.modes.some(m=>m.enabled&&["snmp","snmp2","snmp3"].includes(m.key))),snmp_rw_enabled:0,revision:0,high_temp_c:null,rx_warning_dbm:null,rx_critical_dbm:null,uptime_text:d.metrics.Uptime==null?null:String(d.metrics.Uptime),
 cpu_usage_pct:numeric("CPU %","cpu_usage_pct","cpu_load"),ram_usage_pct:numeric("ram_usage_pct"),temperature_c:numeric("temperature_c"),oper_status:d.inactive?"inactive":d.online===null?"unknown":d.online?"online":"stale",last_sample:d.seen&&Number.isFinite(Date.parse(d.seen))?Date.parse(d.seen)/1000:null,readonly:true,canEdit:d.family!=="mikrotik"&&d.family!=="collector"&&d.canEdit};
 });
 return {devices,branches:old.branches,pops:old.pops,canAdd:categories.filter(c=>old.canAdd.includes(family(c)))};
}
export async function inventory(env:OltEnv,s:Scope):Promise<Inventory>{
 const old=await legacyInventory(env,s),db=env.DB;
 const rows=await db.prepare("SELECT "+cols+" FROM network_olt_switches WHERE tenant_id=? AND archived_at IS NULL ORDER BY name").bind(s.tenant).all<Device>();
 const owned=rows.results.filter(d=>s.grant(family(d.device_category),"view",d)&&(!d.id.startsWith("inventory:")||old.devices.some(o=>o.id===d.id&&o.device_category===d.device_category&&o.branch_id===d.branch_id&&o.pop_id===d.pop_id)));
 const overlay=await Promise.all(owned.map(async d=>({...d,inactive:old.devices.find(o=>o.id===d.id)?.inactive??false,source:d.last_sample!=null?"SNMP":null,readonly:false,oper_status:old.devices.find(o=>o.id===d.id)?.inactive?"inactive":stale(d),canEdit:await writable(db,s,d.device_category,"edit",d.branch_id,d.pop_id)})));
 const overlayIds=new Set(overlay.map(d=>d.id));
 const devices=[...old.devices.filter(d=>!overlayIds.has(d.id)),...overlay].sort((a,b)=>a.name.localeCompare(b.name));
 const ids=JSON.stringify(owned.map(d=>d.id)),legacyIds=JSON.stringify(old.devices.filter(d=>d.id.startsWith("inventory:")).map(d=>Number(d.id.slice(10))));
 const [ports,onus,oldPorts,oldOnus]=await db.batch<Record<string,number>>([
 db.prepare("SELECT count(*) total,coalesce(sum(lower(oper_status) IN ('online','up')),0) online FROM network_olt_ports WHERE tenant_id=? AND device_id IN (SELECT value FROM json_each(?))").bind(s.tenant,ids),
 db.prepare("SELECT count(*) n FROM network_olt_onus WHERE tenant_id=? AND device_id IN(SELECT value FROM json_each(?)) AND lower(oper_status) IN ('offline','los','dyinggasp')").bind(s.tenant,ids),
 db.prepare(`WITH ports AS (SELECT device_id,if_index AS k,status s FROM switch_snmp_ports_latest UNION ALL SELECT device_id,pon_number,status FROM olt_pon_ports)
 SELECT count(*) total,coalesce(sum(lower(s) IN ('online','up','active')),0) online FROM ports JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=? WHERE device_id IN (SELECT value FROM json_each(?)) AND NOT EXISTS(SELECT 1 FROM network_olt_ports np WHERE np.tenant_id=i.tenant_id AND np.device_id='inventory:'||ports.device_id AND np.port_key=CAST(ports.k AS TEXT))`).bind(s.tenant,legacyIds),
 db.prepare("SELECT count(*) n FROM nms_olt_onus JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=? WHERE olt_device_id IN(SELECT value FROM json_each(?)) AND status IN ('offline','los') AND NOT EXISTS(SELECT 1 FROM network_olt_onus n WHERE n.tenant_id=i.tenant_id AND n.device_id='inventory:'||olt_device_id AND n.onu_key=nms_olt_onus.onu_key AND n.pon_key IS nms_olt_onus.pon_port_key)").bind(s.tenant,legacyIds)]);
 return {...old,devices,groups:{SWITCH:devices.filter(d=>d.device_category==="SWITCH"),ROUTER:devices.filter(d=>d.device_category==="ROUTER"),OLT:devices.filter(d=>d.device_category==="OLT")},
 kpis:{total_devices:devices.length,online_ports:Number(ports.results[0].online)+Number(oldPorts.results[0].online),total_ports:Number(ports.results[0].total)+Number(oldPorts.results[0].total),offline_los_onus:Number(onus.results[0].n)+Number(oldOnus.results[0].n),high_temp_alerts:devices.filter(d=>d.temperature_c!=null&&d.high_temp_c!=null&&d.temperature_c>=d.high_temp_c).length}};
}
export async function inspect(env:OltEnv,s:Scope,id:string):Promise<Detail>{
 const db=env.DB,isLegacy=/^(router|inventory):[1-9]\d*$/.test(id);
 const source=isLegacy?(await legacyInventory(env,s)).devices.find(d=>d.id===id):null;
 if(isLegacy&&!source)return unavailable(404,"Device unavailable.");
 const overlay=(!isLegacy||id.startsWith("inventory:")&&await db.prepare("SELECT 1 FROM network_olt_switches WHERE tenant_id=? AND id=? AND archived_at IS NULL").bind(s.tenant,id).first())?await ownDevice(db,s,id):null;
 const d=overlay?{...overlay,inactive:source?.inactive??false,source:overlay.last_sample!=null?"SNMP":source?.source??null,canSync:source?.canSync??false,oper_status:source?.inactive?"inactive":overlay.oper_status}:source;
 if(!d)return unavailable(404,"Device unavailable.");
 const detail:Detail={device:d,pon_ports:[],interfaces:[],uplink_interfaces:[],connected_onus:[],operations:[]};
 if(id.startsWith("router:"))return detail;
 const legacy=id.startsWith("inventory:"),key=legacy?Number(id.slice(10)):id;
 const stmt=(sql:string)=>db.prepare(sql).bind(s.tenant,key);
 if(legacy){
 const join=" JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=? ";
 const [ports,ifs,onus]=await db.batch<Reading>([
 stmt("SELECT cast(pon_number AS text) key,pon_name name,status oper_status,rx_power_dbm,tx_power_dbm FROM olt_pon_ports"+join+"WHERE device_id=? ORDER BY pon_number"),
 stmt("SELECT cast(if_index AS text) key,if_name name,status oper_status,if_alias description FROM switch_snmp_ports_latest"+join+"WHERE device_id=? ORDER BY if_index"),
 stmt("SELECT onu_key key,pon_port_key pon_key,serial_number serial,learned_mac mac_address,user_name pppoe_username,status oper_status,rx_power_dbm,tx_power_dbm,description FROM nms_olt_onus"+join+"WHERE olt_device_id=? ORDER BY pon_port_key,onu_key")]);
 detail.pon_ports=ports.results;detail.interfaces=ifs.results;detail.connected_onus=onus.results;
 }
 if(overlay){
 const managed=(sql:string)=>db.prepare(sql).bind(s.tenant,id);
 const rows=await managed("SELECT port_key key,kind,name,description,admin_status,oper_status,rx_power_dbm,tx_power_dbm FROM network_olt_ports WHERE tenant_id=? AND device_id=? ORDER BY length(port_key),port_key").all<Reading>();
 const keys=new Set(rows.results.map(p=>p.key));
 detail.pon_ports=[...rows.results.filter(p=>p.kind==="pon"),...detail.pon_ports.filter(p=>!keys.has(p.key))];
 detail.interfaces=[...rows.results.filter(p=>p.kind==="interface"),...detail.interfaces.filter(p=>!keys.has(p.key))];
 detail.uplink_interfaces=rows.results.filter(p=>p.kind==="uplink");
 const managedOnus=(await managed("SELECT onu_key key,pon_key,serial,mac_address,pppoe_username,description,admin_status,oper_status,rx_power_dbm,tx_power_dbm FROM network_olt_onus WHERE tenant_id=? AND device_id=? ORDER BY length(onu_key),onu_key").all<Reading>()).results;
 const onuKeys=new Set(managedOnus.map(o=>JSON.stringify([o.pon_key,o.key])));
 detail.connected_onus=[...managedOnus,...detail.connected_onus.filter(o=>!onuKeys.has(JSON.stringify([o.pon_key,o.key])))];
 detail.operations=(await managed("SELECT id,operation,status,result_text FROM network_olt_operations WHERE tenant_id=? AND device_id=? ORDER BY requested_at DESC,rowid DESC LIMIT 10").all<Operation>()).results;
 }
 if(hasPermission(s.actor,"customers.view")&&detail.connected_onus.length){
 const matches=await db.prepare(`WITH o AS (SELECT cast(key AS INTEGER) idx,json_extract(value,'$.pppoe_username') u,upper(replace(json_extract(value,'$.mac_address'),'-',':')) mac FROM json_each(?))
 SELECT o.idx,min(c.name) name FROM o JOIN customers c ON (nullif(o.u,'') IN (c.pppoe_username,c.username) OR nullif(o.mac,'')=upper(replace(c.mac_address,'-',':')))
 JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=? WHERE c.branch_id IS ? AND c.pop_id IS ? GROUP BY o.idx HAVING count(*)=1`).bind(JSON.stringify(detail.connected_onus.map(({pppoe_username,mac_address})=>({pppoe_username,mac_address}))),s.tenant,d.branch_id,d.pop_id).all<{idx:number;name:string}>();
 for(const row of matches.results)detail.connected_onus[row.idx].customer_name=row.name;
 }else if(!hasPermission(s.actor,"customers.view"))for(const o of detail.connected_onus)delete o.pppoe_username;
 return detail;
}
