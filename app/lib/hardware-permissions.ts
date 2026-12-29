export const hardwareRights={
 "mikrotik.view":"MikroTik · View","mikrotik.add":"MikroTik · Add","mikrotik.edit":"MikroTik · Edit","mikrotik.profiles":"MikroTik · Manage profiles / pools",
 "olt.view":"OLT · View","olt.add":"OLT · Add","olt.edit":"OLT · Edit","olt.authorize":"ONU · Authorize","olt.reboot":"ONU · Reboot","olt.optical":"ONU · Optical check",
 "collector.view":"Collector - View","collector.add":"Collector - Add","collector.edit":"Collector - Edit",
 "switch.view":"Switch · View","switch.add":"Switch · Add","switch.edit":"Switch · Edit"
} as const;
export type HardwareRight=keyof typeof hardwareRights;
type Grant={branch_id:number|null;pop_id:number|null;grants_json:string|null};
export type HardwareAccess={head:boolean;grants:Grant[]};
export function hardwareAllowed(access:HardwareAccess,right:HardwareRight,branch?:number|null,pop?:number|null){
 if(access.head)return true;
 return access.grants.some(g=>(branch===undefined||(g.branch_id===branch&&(g.pop_id===null||g.pop_id===pop)))&&
 (g.grants_json===null||JSON.parse(g.grants_json).includes(right)));
}
export function hardwareRouteRights(path:string):HardwareRight[]{
 if(path==="/network/olt-switch"||/^\/api\/olt-switches(?:\/|$)/.test(path))return ["olt.view","switch.view","mikrotik.view"];
 if(path==="/network#olt-topology-details")return ["olt.view"];
 path=path.split(/[?#]/)[0];
 if(path==="/modules/network"||path==="/network/olt-router-discovery"||path==="/network/router-topology")return ["olt.view","switch.view"];
 if(path==="/network/olt-snmp-monitoring"||path==="/api/olt-pon-power"||path==="/api/universal-olt")return ["olt.optical"];
 if(/^\/(?:modules\/olts|network\/olt-|api\/olt-)/.test(path))return ["olt.view"];
 if(/^\/(?:modules\/switches|network\/switch(?:-|\/)|api\/switch-)/.test(path))return ["switch.view"];
 if(path==="/api/mikrotik/ppp-profiles")return ["mikrotik.profiles"];
 if(/^\/(?:modules\/mikrotik|network\/packet-loss|api\/mikrotik\/)/.test(path))return ["mikrotik.view"];
 return [];
}
export function deviceRight(kind:string,action:"view"|"add"|"edit"):HardwareRight|null{
 const normalized=kind==="router"?"mikrotik":kind;
 return ["mikrotik","olt","switch"].includes(normalized)?(normalized+"."+action) as HardwareRight:null;
}
