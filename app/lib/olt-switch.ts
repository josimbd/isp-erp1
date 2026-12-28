export const categories=["SWITCH","ROUTER","OLT"] as const;
export type Category=typeof categories[number];
export const fields={
 "health.description":"Device description (sysDescr)", "health.uptime":"Uptime (sysUpTime)", "health.cpu":"CPU usage", "health.ram":"RAM usage","health.temperature":"Temperature",
 "port.name":"Port name","port.kind":"Port type","port.oper":"Port operational state","port.admin":"Port administrative state","port.description":"Port description","port.rx":"Port Rx","port.tx":"Port Tx",
 "onu.pon":"ONU parent PON","onu.serial":"ONU serial","onu.mac":"ONU MAC","onu.username":"ONU PPPoE username","onu.oper":"ONU operational state","onu.admin":"ONU administrative state","onu.description":"ONU description","onu.rx":"ONU Rx","onu.tx":"ONU Tx"
} as const;
export type Binding={oid:string;scale?:number;values?:Record<string,string>};
export type Profile=Partial<Record<keyof typeof fields,Binding>>;
// SNMPv2-MIB scalars used by an explicit read-only connectivity test.
export const probeDefaults:Profile={
 "health.description":{oid:"1.3.6.1.2.1.1.1.0"},
 "health.uptime":{oid:"1.3.6.1.2.1.1.3.0"},
};
// Types with the same vendor name can use different optical MIBs.
// A null template uses only standard system and interface objects.
export const oltTypeTemplates:Record<string,string|null>={
 BDCOM_EPON:"BDCOM", BDCOM_GPON:null, VSOL_EPON:"VSOL", VSOL_GPON:null,
 ECOM_EPON:"ECOM_EPON", ECOM_GPON:"ECOM_GPON", DBC_EPON:null, DBC_GPON:null,
 CDATA_EPON:"CDATA_EPON", CDATA_GPON:"CDATA_GPON", VSOL_EPON_TYPE_2:null,
 AVEIS_EPON:null, AVEIS_GPON:null, ATOP_EPON:null, ITLINK_EPON:null,
 PHOTON_EPON:null, PHOTON_GPON:null, AURORA_EPON:null, CoreLink_EPON:null,
 KingType_EPON:null, HUAWEI_EPON:null, HUAWEI_GPON:"HUAWEI"
};
export const snmpTestWaitSeconds=150;
export type SnmpAccess="private"|"dst_nat";
export const snmpAccessKey=(tenant:string,id:string)=>`nms.snmp.path.${tenant}.${id}`;
// Missing path is the legacy private collector configuration. An explicit
// public or invalid value must never authorize standalone polling.
export const standaloneSnmpPathSql="NOT EXISTS(SELECT 1 FROM settings WHERE key=? AND value IS NOT 'private')";
export type Device={
 snmp_access?:SnmpAccess;inactive?:boolean;canSync?:boolean;source?:string|null;
 id:string;name:string;device_category:Category;branch_id:number|null;pop_id:number|null;host:string;snmp_port:number|null;snmp_version:string;polling_interval_sec:number|null;
 snmp_ro_enabled:number;snmp_rw_enabled:number;revision:number;high_temp_c:number|null;rx_warning_dbm:number|null;rx_critical_dbm:number|null;
 uptime_text:string|null;cpu_usage_pct:number|null;ram_usage_pct:number|null;temperature_c:number|null;oper_status:string|null;last_sample:number|null;
 canEdit:boolean;readonly:boolean;profile?:Profile;enrolled?:boolean;
};
export type Reading={key:string;name?:string;kind?:string;pon_key?:string;serial?:string;mac_address?:string;pppoe_username?:string;customer_name?:string;description?:string;admin_status?:string;oper_status?:string;rx_power_dbm?:number|null;tx_power_dbm?:number|null};
export type Operation={id:string;operation:string;status:string;result_text:string|null};
export type InspectorOracle={access?:"private"|"dst_nat";probe?:{id:string;requestedAt?:number;completedAt?:number;result?:string|null;ticks?:number|null}|null;active:boolean;registered:boolean;needsReview:boolean;host:string;port:number|null;sysName:string;sysObject:string;lastResult?:string|null;lastRead?:number|null};
export type Detail={oracle?:InspectorOracle;device:Device;pon_ports:Reading[];interfaces:Reading[];connected_onus:Reading[];uplink_interfaces:Reading[];operations:Operation[]};
export type Place={id:number;name:string;branch_id?:number|null};
export type Inventory={devices:Device[];groups:Record<Category,Device[]>;kpis:{total_devices:number;online_ports:number;total_ports:number;offline_los_onus:number;high_temp_alerts:number};branches:Place[];pops:Place[];canAdd:Category[]};
export function validProfile(x:unknown):x is Profile {
 if(!x||typeof x!=="object"||Array.isArray(x))return false;
 return Object.entries(x).every(([k,b])=>Object.hasOwn(fields,k)&&b&&typeof b==="object"&&
   typeof b.oid==="string"&&/^\.?[0-2](?:\.(?:0|[1-9]\d{0,9})){2,100}$/.test(b.oid)&&b.oid.length<=220&&
   (b.scale===undefined||typeof b.scale==="number"&&Number.isFinite(b.scale)&&b.scale!==0)&&
   (b.values===undefined||b.values&&typeof b.values==="object"&&!Array.isArray(b.values)&&Object.entries(b.values).length<=64&&
    Object.entries(b.values).every(([raw,value])=>raw.length>0&&raw.length<=64&&typeof value==="string"&&value.length>0&&value.length<=64)));
}
export const objectIndex=(v:unknown):v is string=>typeof v==="string"&&v.length<=150&&/^(?:0|[1-9]\d{0,9})(?:\.(?:0|[1-9]\d{0,9}))*$/.test(v);
export function stale(d:Pick<Device,"last_sample"|"polling_interval_sec"|"oper_status">,now=Date.now()/1000){
 if(d.last_sample===null||!Number.isFinite(d.last_sample)||d.last_sample>now)return "unknown";
 return d.polling_interval_sec!==null&&now-d.last_sample>d.polling_interval_sec*2?"stale":d.oper_status??"unknown";
}
