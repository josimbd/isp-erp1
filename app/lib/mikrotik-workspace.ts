export const transports = {
  api: "API",
  api_ssl: "API-SSL",
  direct_rest: "HTTPS / REST",
  outbound_agent: "Router Agent",
  snmp: "SNMP (read-only)",
  tunnel_rest: "VPN / Tunnel",
  cf_direct: "Cloudflare Direct API",
} as const;
export type Transport = keyof typeof transports;
export const workspaceTabs = {
  routers: "Routers & Setup",
  queue: "Pending Task Queue",
  discovery: "Discovery & Mapping",
  clients: "ERP Clients",
  unmapped: "Unmapped Clients",
} as const;
export type WorkspaceTab = keyof typeof workspaceTabs;
export const metricLabels = {
  version: "RouterOS version", publicIp: "Public IP", tunnelIp: "Tunnel IP",
  cpu: "CPU load", ram: "RAM used / total", uptime: "Uptime",
  active: "Active PPPoE", poll: "Last poll",
} as const;
export type RoutePreference = { key: Transport; enabled: boolean };
export type SyncPolicy = {
  routes: RoutePreference[]; tabs: WorkspaceTab[]; metrics: (keyof typeof metricLabels)[];
  neighbors?:boolean; tunnelInterface?:string; pull: boolean; push: boolean; interval: number | null; retries: number | null;
  ipBinding?:RouterIpBinding;
};
export function validPolicy(value: unknown): value is SyncPolicy {
  if (!value || typeof value !== "object") return false;
  const p = value as SyncPolicy;
  function subset(value: unknown, keys: object) {
    return Array.isArray(value) && new Set(value).size === value.length &&
      value.every(k => typeof k === "string" && Object.hasOwn(keys, k));
  }
  return Array.isArray(p.routes) && (p.routes.length === Object.keys(transports).length ||
    (p.routes.length === Object.keys(transports).length - 1 && !p.routes.some(r=>r?.key==="cf_direct"))) &&
    p.routes.every(r => r && Object.hasOwn(transports, r.key) && typeof r.enabled === "boolean") &&
    new Set(p.routes.map(r => r.key)).size === p.routes.length &&
    subset(p.tabs, workspaceTabs) && p.tabs.includes("routers") && subset(p.metrics, metricLabels) &&
    (p.neighbors===undefined || typeof p.neighbors==="boolean") &&
    (p.tunnelInterface===undefined || typeof p.tunnelInterface==="string" && p.tunnelInterface.length<=64 && !/[\u0000-\u001f]/.test(p.tunnelInterface)) &&
    (p.ipBinding===undefined || validIpBinding(p.ipBinding)) &&
    typeof p.pull === "boolean" && typeof p.push === "boolean" &&
    (p.interval === null || Number.isSafeInteger(p.interval) && p.interval > 0 && p.interval <= 86400) &&
    (p.retries === null || Number.isSafeInteger(p.retries) && p.retries >= 0 && p.retries <= 50);
}
export function legacyPolicy(legacy: {mode_key:string;enabled:number;priority:number}[], nativeMode: boolean|"api"|"api_ssl"): SyncPolicy {
  const routes: RoutePreference[] = [];
  for (const r of [...legacy].sort((a,b) => a.priority-b.priority)) {
    if (Object.hasOwn(transports,r.mode_key)) routes.push({key:r.mode_key as Transport,enabled:!!r.enabled});
  }
  const preferred=nativeMode===true?"api_ssl":nativeMode;
  const defaults=Object.keys(transports) as Transport[];
  if (!routes.length && preferred) defaults.sort((a,b)=>Number(b===preferred)-Number(a===preferred));
  for (const key of defaults) {
    // A selectable mode is independent of endpoint readiness. Preserve an
    // operator's explicit OFF choice; absent preferences start open.
    if (!routes.some(r=>r.key===key)) routes.push({key,enabled:key!=="cf_direct"});
  }
  return {routes,tabs:Object.keys(workspaceTabs) as WorkspaceTab[],metrics:Object.keys(metricLabels) as SyncPolicy["metrics"],
    pull:true,push:true,interval:null,retries:null};
}
/** Use only configured adapters for this operation, in the operator's saved order. */
export function orderedPaths(policy: SyncPolicy, supported: readonly Transport[]) {
  return policy.routes.filter(r => r.enabled && supported.includes(r.key)).map(r=>r.key);
}

/** Optional operator-selected static destination binding. It is not a source-IP
 * authentication mechanism; absent/disabled bindings allow any valid route. */
export type RouterIpBinding={enabled:boolean;cidrs:string[]};
type Ip={bits:32|128;value:bigint};
type Network=Ip&{prefix:number};

function ipv4(value:string):bigint|null{
  if(!/^(?:0|[1-9][0-9]{0,2})(?:\.(?:0|[1-9][0-9]{0,2})){3}$/.test(value))return null;
  const parts=value.split(".").map(Number);
  return parts.every(part=>part<=255)?parts.reduce((out,part)=>(out<<8n)|BigInt(part),0n):null;
}
function ip(value:string):Ip|null{
  if(typeof value!=="string"||!value||value.length>64||value.trim()!==value||/[\s%/?#@]/.test(value))return null;
  if(!value.includes(":")){const address=ipv4(value);return address===null?null:{bits:32,value:address};}
  let raw=value;
  if(raw.startsWith("[")&&raw.endsWith("]"))raw=raw.slice(1,-1);
  if(raw.includes(".")){
    const at=raw.lastIndexOf(":"),tail=ipv4(raw.slice(at+1));
    if(tail===null)return null;
    raw=raw.slice(0,at+1)+(tail>>16n).toString(16)+":"+(tail&65535n).toString(16);
  }
  const halves=raw.split("::");if(halves.length>2)return null;
  const left=halves[0]?halves[0].split(":"):[],right=halves.length===2&&halves[1]?halves[1].split(":"):[];
  if(![...left,...right].every(part=>/^[a-f0-9]{1,4}$/i.test(part)))return null;
  const count=left.length+right.length;
  if(halves.length===1?count!==8:count>=8)return null;
  const parts=[...left,...Array(8-count).fill("0"),...right];
  return {bits:128,value:parts.reduce((out,part)=>(out<<16n)|BigInt("0x"+part),0n)};
}
function network(value:string):Network|null{
  if(typeof value!=="string"||value.length>80)return null;
  const pieces=value.split("/");if(pieces.length>2)return null;
  const address=ip(pieces[0]);if(!address)return null;
  let prefix:number=address.bits;
  if(pieces.length===2){if(!/^(?:0|[1-9][0-9]{0,2})$/.test(pieces[1]))return null;prefix=Number(pieces[1]);}
  if(prefix>address.bits)return null;
  if(address.bits===128&&(address.value>>32n)===65535n){
    // IPv4-mapped IPv6 is the same destination as its IPv4 form. Narrow mapped
    // CIDRs normalize to IPv4; broader mixed-family ranges are ambiguous.
    if(prefix<96)return null;
    return {bits:32,value:address.value&4294967295n,prefix:prefix-96};
  }
  return {...address,prefix};
}
function destination(value:string):Ip|null{
  const address=ip(value);if(!address)return null;
  return address.bits===128&&(address.value>>32n)===65535n?{bits:32,value:address.value&4294967295n}:address;
}
export function validIpBinding(value:unknown):value is RouterIpBinding|undefined{
  if(value===undefined)return true;
  if(!value||typeof value!=="object"||Array.isArray(value))return false;
  const binding=value as Record<string,unknown>;
  return Object.keys(binding).length===2&&typeof binding.enabled==="boolean"&&Array.isArray(binding.cidrs)&&
    binding.cidrs.length<=32&&(!binding.enabled||binding.cidrs.length>0)&&binding.cidrs.every(row=>typeof row==="string"&&network(row)!==null);
}
export function assertRouterIpBinding(binding:RouterIpBinding|undefined,configuredHost:string):void{
  if(!validIpBinding(binding))throw new Error("Invalid optional router IP binding.");
  if(!binding?.enabled)return;
  const address=destination(configuredHost);
  if(!address)throw new Error("IP binding requires a configured literal static IP. Use a static IP or disable optional IP binding for a dynamic hostname.");
  if(!binding.cidrs.some(value=>{const allowed=network(value)!;
    if(allowed.bits!==address.bits)return false;
    const shift=BigInt(address.bits-allowed.prefix);
    return (address.value>>shift)===(allowed.value>>shift);
  }))throw new Error("The configured router destination is outside its optional IP binding. Update the binding or disable it for a dynamic route.");
}
