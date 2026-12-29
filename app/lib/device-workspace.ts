import {transports,type Transport} from "./mikrotik-workspace";
import type {CollectionPolicy} from "./mikrotik-collection";
import {vpnNodeControlKeys} from "./vpn-node-controls";
export const families={mikrotik:"MikroTik",switch:"Switches / routers",olt:"OLTs",collector:"Collectors"} as const;
export type Family=keyof typeof families;
export type InventoryView="active"|"hidden"|"archived";
export function normalizeInventoryView(value:unknown):InventoryView{
 return value==="hidden"||value==="archived"?value:"active";
}
export const tabs={setup:"Devices & Setup",queue:"Pending Task Queue",discovery:"Discovery & Mapping",clients:"ERP Clients Import/Export",unmapped:"Unmapped Clients / ONUs"} as const;
export type Tab=keyof typeof tabs;
export const deviceModes:Record<string,string>={...transports,
 ssh:"SSH / CLI",netconf:"NETCONF",restconf:"RESTCONF",snmp2:"SNMP v2c (read-only)",snmp3:"SNMP v3 (read-only)",tunnel:"VPN / Tunnel",telnet:"Telnet CLI",olt_web:"OLT API / Web",heartbeat:"Outbound agent heartbeat",radius:"RADIUS accounting",ssh_tunnel:"SSH key / tunnel"};
export type Mode={key:string;host:string;port:string;username:string;secret?:string;hasSecret?:boolean;verify:boolean;enabled:boolean;profile?:string};
export type Vendor={key:string;label:string;family:Family;modes:string[];commonDrivers?:Partial<Record<Transport,string>>};
export const commonModes=Object.keys(transports).filter(k=>k!=="cf_direct") as Transport[];
const compatible:Record<string,Transport>={snmp2:"snmp",snmp3:"snmp",restconf:"direct_rest",olt_web:"direct_rest",tunnel:"tunnel_rest"};
export function connectionMode(key:string):Transport|undefined{
 return Object.hasOwn(transports,key)?key as Transport:Object.hasOwn(compatible,key)?compatible[key]:undefined;
}
export function deviceModeAllowed(disabled:string[],key:string){
 const mode=connectionMode(key);
 return !disabled.includes("mode."+key)&&(!mode||!disabled.includes("mode."+mode));
}
export function commonDriver(v:Vendor,mode:Transport,disabled:string[]){
 if(mode==="cf_direct"||!deviceModeAllowed(disabled,mode))return undefined;
 if(v.commonDrivers)return v.commonDrivers[mode];
 const drivers=v.modes.filter(k=>connectionMode(k)===mode);
 if(drivers.length)return drivers.find(k=>deviceModeAllowed(disabled,k));
 if(v.key.startsWith("custom_"))return undefined;
 return mode==="snmp"&&!deviceModeAllowed(disabled,"snmp2")?undefined:mode;
}
export const actions=["add","edit","probe","sync","map","retry","cancel","import","export","enable","disable","remove","installer","vendor_profiles"] as const;
export const rightsKeys=[...Object.keys(families).map(x=>"family."+x),...Object.keys(tabs).map(x=>"tab."+x),...Object.keys(deviceModes).map(x=>"mode."+x),...actions.map(x=>"action."+x),...vpnNodeControlKeys.map(x=>"vpn."+x)];
export const allowed=(off:string[],key:string)=>!off.includes(key);
export function modeOrder(modes:Pick<Mode,"enabled"|"key">[],supported:string[],disabled:string[]=[]){
 return modes.filter(m=>m.enabled&&supported.includes(m.key)&&deviceModeAllowed(disabled,m.key)).map(m=>m.key);
}
export type Device={inactive?:boolean;card?:import("./router-card").RouterCardData;id:number;family:Family;name:string;vendor:string;vendorKey:string|null;role:string;branch_id:number|null;pop_id:number|null;location:string;
 modes:Mode[];collection?:CollectionPolicy;timeout?:number|null;interval:number|null;retries:number|null;direction:string;revision:number;seen:string|null;online:boolean|null;canEdit:boolean;metrics:Record<string,string|number|null>};
export type Inventory={inventoryView?:InventoryView;devices:Device[];vendors:Vendor[];disabled:string[];canAdmin:boolean;canClients:boolean;canUpdateClients:boolean;canAdd:Family[];roles:string[];
 branches:{id:number;name:string}[];pops:{id:number;branch_id:number|null;name:string}[]};
