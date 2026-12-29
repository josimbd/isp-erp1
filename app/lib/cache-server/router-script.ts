/**
 * Offline RouterOS script preview. Never executes, enables or remotely connects
 * to a router. Only structured and validated values are emitted into syntax.
 * Reference: https://help.mikrotik.com/docs/spaces/ROS/pages/3211299/NAT
 * Netwatch advanced TCP probe was introduced in RouterOS 7.4:
 * https://manual.mikrotik.com/docs/diagnostics-monitoring-and-troubleshooting/netwatch/
 */
export type RouterPreviewVersion = "v6"|"v7";
export type RouterScriptInput = {
  ispId:string; nodeId:string; routerId:number; nodeAddress:unknown;
  version:unknown; ingressInterfaceList:unknown; clientCidrs:unknown;
  bypassAddresses?:unknown; dnsPort?:unknown; boostPlan?:unknown;
};
export type RouterScriptPreview = {
  setup:string; rollback:string; failSafe:string; healthMonitor:string;
  version:RouterPreviewVersion; monitorKind:"icmp-reachability-only"|"tcp-handshake-only-v7.4+";
  warnings:string[]; scopeTag:string; bypassList:string; boostPlan:CacheBoostPlan;
};
export class RouterScriptInputError extends Error {}
function invalid(message:string):never {throw new RouterScriptInputError(message)}
const IPV4=/^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/;
function parseIp(value:unknown){
  if(typeof value!=="string" || value!==value.trim() || !IPV4.test(value))return invalid("A canonical IPv4 address is required.");
  const octets=value.split(".").map(Number);
  if(octets.some(n=>n>255))return invalid("Invalid IPv4 octet.");
  const value32=octets.reduce((n,o)=>n*256+o,0);
  return {text:octets.join("."),value32};
}
function fmt(value32:number){return [24,16,8,0].map(s=> (value32>>>s)&255).join(".")}
const forbidden:[[number,number],...Array<[number,number]>]=[
 [0,0x00ffffff],             // 0.0.0.0/8 (this network)
 [0x7f000000,0x7fffffff],     // loopback
 [0xa9fe0000,0xa9feffff],     // link-local
 [0xe0000000,0xffffffff]      // multicast, reserved, broadcast
];
function isUnicast(start:number,end=start){return !forbidden.some(([a,b])=>start<=b&&end>=a)}
export function cacheNodeIpv4(value:unknown){
  const ip=parseIp(value);
  if(!isUnicast(ip.value32))return invalid("Cache node must use a routed, non-local unicast IPv4 address.");
  return ip.text;
}
function network(value:unknown){
  if(typeof value!=="string" || value!==value.trim() || value.length>18)return invalid("Canonical IPv4 CIDR is required.");
  const parts=value.split("/");
  if(parts.length!==2||!/^(0|[1-9]\d?)$/.test(parts[1]))return invalid("Use an explicit IPv4 CIDR.");
  const ip=parseIp(parts[0]),bits=Number(parts[1]);
  // Subscriber scope and bypass never permit a global or near-global range.
  if(bits<8||bits>32)return invalid("IPv4 CIDR prefix must be /8 through /32.");
  const size=2**(32-bits),start=Math.floor(ip.value32/size)*size,end=start+size-1;
  if(ip.value32!==start)return invalid("Use the canonical network address for the IPv4 CIDR.");
  if(!isUnicast(start,end))return invalid("CIDR overlaps non-unicast IPv4 space.");
  return {text:fmt(start)+"/"+bits,start,end};
}
export type CacheBoostPlan={
  status:"HOLD"; decision:"INPUT_REQUIRED"|"WITHIN_ESTIMATE"|"CLAMPED_ESTIMATE"|"BASE_EXCEEDS_ESTIMATE";
  testClientCidr:string|null; requiredFields:string[];
  bottleneckMbps:number|null; estimatedUsableMbps:number|null;
  basePlanMbps:number|null; requestedExtraMbps:number|null; estimatedMaxExtraMbps:number|null;
  estimatedTotalMbps:number|null; explanation:string[];
};
const capacityFields=["test_client_cidr","base_plan_mbps","requested_extra_mbps","link_capacity_mbps","olt_capacity_mbps","parent_queue_capacity_mbps","reserved_other_mbps"] as const;
function milliMbps(value:unknown,key:string,allowZero=false){
  if(typeof value!=="number"||!Number.isFinite(value)||value<0||(!allowZero&&value===0)||value>Number.MAX_SAFE_INTEGER/1000)
    return invalid("Provide a finite "+key+" capacity in Mbps.");
  const result=Math.round(value*1000);
  if(Math.abs(result-value*1000)>1e-6||(!allowZero&&result===0))return invalid("Capacity precision is at most three decimals in Mbps.");
  return result;
}
/**
 * Advisory only. A DNS redirect rule cannot distinguish web cache hits or bypass
 * existing subscriber/parent queues. No queue command is generated or executed:
 * a separately reviewed classifier, topology, policy and isolated trial are
 * prerequisites, regardless of the arithmetic result.
 */
export function planCacheBoost(value:unknown,clientCidrs:string[],bypassCidrs:string[]):CacheBoostPlan{
 const explanation=[
   "HOLD: arithmetic estimate only. The supplied capacity values are owner inputs, not verified measurements. No queue or packet mark is created.",
   "Required before a real cache-hit-only boost: verified content-cache source/hit marking (not plaintext DNS), current queue/parent hierarchy and service-plan ceilings, port/OLT/link capacity under load, management/other-subscriber reserve, verified isolated test scope, owner review and rollback.",
   "An extra RouterOS queue does not guarantee throughput through a more restrictive parent or existing subscriber queue. DNS hit counts do not establish content cache hits. Never classify all traffic as cache traffic."
 ];
 const incomplete:CacheBoostPlan={status:"HOLD",decision:"INPUT_REQUIRED",testClientCidr:null,requiredFields:[...capacityFields],
   bottleneckMbps:null,estimatedUsableMbps:null,basePlanMbps:null,requestedExtraMbps:null,estimatedMaxExtraMbps:null,estimatedTotalMbps:null,explanation};
 if(value===undefined||value===null)return incomplete;
 if(!value||typeof value!=="object"||Array.isArray(value))return invalid("Boost plan must be a structured capacity object.");
 const data=value as Record<string,unknown>;
 if(Object.keys(data).some(key=>!(capacityFields as readonly string[]).includes(key)))return invalid("Unknown boost plan field.");
 const missing=capacityFields.filter(key=>data[key]===undefined||data[key]===null||data[key]==="");
 if(missing.length)return {...incomplete,requiredFields:missing};
 const test=network(data.test_client_cidr);
 if(test.end-test.start+1>16)return invalid("Select a small isolated /28 through /32 test client scope.");
 if(!clientCidrs.map(network).some(c=>test.start>=c.start&&test.end<=c.end))return invalid("Boost test scope must be contained in selected subscriber CIDRs.");
 if(bypassCidrs.map(network).some(c=>test.start<=c.end&&test.end>=c.start))return invalid("Boost test scope overlaps a configured cache or bypass address.");
 const base=milliMbps(data.base_plan_mbps,"base plan"),extra=milliMbps(data.requested_extra_mbps,"requested extra speed"),
       link=milliMbps(data.link_capacity_mbps,"link"),olt=milliMbps(data.olt_capacity_mbps,"OLT"),parent=milliMbps(data.parent_queue_capacity_mbps,"parent queue"),
       reserve=milliMbps(data.reserved_other_mbps,"reserved other load",true);
 const bottleneck=Math.min(link,olt,parent),usable=Math.max(0,bottleneck-reserve);
 const planned=Math.min(extra,Math.max(0,usable-base));
 const decision=base>usable?"BASE_EXCEEDS_ESTIMATE":planned<extra?"CLAMPED_ESTIMATE":"WITHIN_ESTIMATE";
 if(base>usable)explanation.push("The existing base plan already exceeds the entered available ceiling; do not apply a boost or alter the base plan.");
 return {status:"HOLD",decision,testClientCidr:test.text,requiredFields:[],bottleneckMbps:bottleneck/1000,estimatedUsableMbps:usable/1000,
  basePlanMbps:base/1000,requestedExtraMbps:extra/1000,estimatedMaxExtraMbps:planned/1000,estimatedTotalMbps:(base+planned)/1000,explanation};
}
function listName(value:unknown){
  if(typeof value!=="string"||value!==value.trim()||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/.test(value))return invalid("Enter the existing, explicitly managed subscriber interface list (letters, digits, dot, dash or underscore).");
  if(["all","none","dynamic","static","wan","internet"].includes(value.toLowerCase()))return invalid("Built-in/global/WAN interface list cannot be subscriber scope.");
  return value;
}
function normalizedNetworks(value:unknown,client:boolean){
  if(!Array.isArray(value)||value.length>(client?32:64)||(client&&!value.length))return invalid(client?"At least one and at most 32 subscriber IPv4 CIDRs are required.":"At most 64 bypass addresses are permitted.");
  const items=value.map(x=>{
    if(!client&&typeof x==="string"&&!x.includes("/"))return network(x+"/32");
    return network(x)
  });
  const ordered=[...new Map(items.map(x=>[x.text,x])).values()].sort((a,b)=>a.start-b.start||b.end-a.end);
  if(client&&ordered.some((r,i)=>ordered.slice(0,i).some(other=>r.start<=other.end)))return invalid("Subscriber CIDRs must not overlap.");
  return ordered.map(x=>x.text);
}
function port(value:unknown){
  if(value===undefined)return 53;
  if(typeof value!=="number"||!Number.isInteger(value)||value<1||value>65535)return invalid("DNS cache listening port must be an integer from 1 to 65535.");
  return value;
}
// The only strings allowed into script syntax are the values above, or derived
// lowercase hexadecimal identifiers. Escaping is still required for nested
// string literals such as the Netwatch down-script.
function quote(value:string){return '"'+value.replace(/\\/g,'\\\\').replace(/"/g,'\\"').replace(/\$/g,'\\$')+'"'}
async function namespace(input:RouterScriptInput){
  if(!input.ispId||!input.nodeId||input.ispId.length>160||input.nodeId.length>160||!Number.isSafeInteger(input.routerId)||input.routerId<1)return invalid("Stored tenant/node/router identity is invalid.");
  const bytes=new TextEncoder().encode(JSON.stringify(["jupiterbd-cache-script-v1",input.ispId,input.nodeId,input.routerId]));
  // 128 bits; avoid directly embedding tenant/node credentials or display names.
  const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
  return "JBDC_"+Array.from(digest.slice(0,16),n=>n.toString(16).padStart(2,"0")).join("");
}
export async function renderRouterScript(input:RouterScriptInput):Promise<RouterScriptPreview>{
  if(input.version!=="v6"&&input.version!=="v7")return invalid("Choose RouterOS v6 or v7 (7.4+).");
  const version:RouterPreviewVersion=input.version,interfaceList=listName(input.ingressInterfaceList);
  const address=cacheNodeIpv4(input.nodeAddress),cidrs=normalizedNetworks(input.clientCidrs,true),nodePort=port(input.dnsPort);
  const bypass=normalizedNetworks(input.bypassAddresses===undefined?[]:input.bypassAddresses,false);
  const nodeCidr=address+"/32";
  if(!bypass.includes(nodeCidr))bypass.unshift(nodeCidr);
  const boostPlan=planCacheBoost(input.boostPlan,cidrs,bypass);
  const scopeTag=await namespace(input),bypassList="jbc-bypass-"+scopeTag.slice(5).toLowerCase();
  const natPrefix=scopeTag+"_NAT_",bypassPrefix=scopeTag+"_BYP_",probeComment=scopeTag+"_PROBE";
  // Full anchored, protocol-specific ownership pattern, limited to owned
  // comments; does not select user-authored/global rules or unrelated lists.
  const ownedNat="comment~"+quote("^"+natPrefix+"(UDP|TCP)_[0-9]+$");
  const ownedBypass="list="+quote(bypassList)+" and comment~"+quote("^"+bypassPrefix+"[0-9]+$");
  const ownedProbe="comment="+quote(probeComment);
  const ownedAction=(menu:string,verb:string,where:string)=>":foreach entry in=["+menu+" find where "+where+"] do={ "+menu+" "+verb+" $entry }";
  const disableNat=ownedAction("/ip firewall nat","disable",ownedNat);
  const failSafe=[
    "# Disable ONLY this node/router's scoped DNS redirect rules.",
    disableNat,
    ":log warning "+quote(scopeTag+" DNS redirect disabled; inspect cache service before any manual activation."),
  ].join("\n")+"\n";
  const setup=[
    "# JupiterBD PREVIEW ONLY - no activation; review backup and rules before importing.",
    "# Existing rules of this exact managed scope are first disabled, then rebuilt disabled.",
    "# IPv4 subscriber traffic only; a designated ingress list AND a CIDR are required.",
    ":if ([:len [/interface list find where name="+quote(interfaceList)+"]] != 1) do={ :error \"Managed subscriber interface list missing or ambiguous\" }",
    ":if ([:len [/interface list member find where list="+quote(interfaceList)+"]] = 0) do={ :error \"Managed subscriber interface list needs explicit members\" }",
    // Do not treat a router's own address as an upstream caching host.
    ':foreach a in=[/ip address find] do={ :local addr [:tostr [/ip address get $a address]]; :if ([:pick $addr 0 [:find $addr "/"]] = '+quote(address)+') do={ :error "Cache node address belongs to this router" } }',
    disableNat,
    ownedAction("/tool netwatch","disable",ownedProbe),
    ownedAction("/ip firewall nat","remove",ownedNat),
    ownedAction("/ip firewall address-list","remove",ownedBypass),
    ...bypass.map((network,i)=>"/ip firewall address-list add list="+quote(bypassList)+" address="+network+" comment="+quote(bypassPrefix+(i+1))),
    ...cidrs.flatMap((cidr,i)=>(["udp","tcp"] as const).map(protocol=>
      "/ip firewall nat add chain=dstnat action=dst-nat disabled=yes protocol="+protocol+
      " in-interface-list="+quote(interfaceList)+" src-address="+cidr+" src-address-type=!local dst-address-type=!local"+
      " src-address-list=!"+bypassList+" dst-address-list=!"+bypassList+
      " dst-port=53 to-addresses="+address+" to-ports="+nodePort+" comment="+quote(natPrefix+protocol.toUpperCase()+"_"+(i+1))
    )),
    ":log info "+quote(scopeTag+" DNS redirect preview installed disabled. No activation performed."),
  ].join("\n")+"\n";
  const rollback=[
    "# Remove ONLY this node/router's owned preview rules and entries.",
    disableNat,
    ownedAction("/tool netwatch","disable",ownedProbe),
    ownedAction("/tool netwatch","remove",ownedProbe),
    ownedAction("/ip firewall nat","remove",ownedNat),
    ownedAction("/ip firewall address-list","remove",ownedBypass),
  ].join("\n")+"\n";
  const monitorKind=version==="v7"?"tcp-handshake-only-v7.4+" as const:"icmp-reachability-only" as const;
  // The probe is also disabled when created. Down transitions only disable
  // this owned NAT group; an up transition never activates anything.
  const healthMonitor=[
    "# Optional disabled fail-safe probe; separate from setup.",
    version==="v7"?"# RouterOS 7.4+ only; TCP handshake is NOT DNS/HTTP service proof.":"# RouterOS v6/early v7 ICMP reachability ONLY; ping success is NOT service health.",
    disableNat,
    ownedAction("/tool netwatch","remove",ownedProbe),
    "/tool netwatch add host="+address+(version==="v7"?" type=tcp-conn port="+nodePort+" ignore-initial-down=no":"")+
      " interval=10s timeout=3s disabled=yes comment="+quote(probeComment)+" down-script="+quote(disableNat)+" up-script="+quote(""),
  ].join("\n")+"\n";
  return {setup,rollback,failSafe,healthMonitor,version,monitorKind,scopeTag,bypassList,boostPlan,warnings:[
    "Preview only. Do not import or activate without a confirmed maintenance window, configuration backup, tested recovery, and authorization. The selected router and subscriber interface list/CIDRs must match the actual network. No script is executed by ERP.",
    "Both UDP and TCP client destination port 53 are captured only in the selected ingress/CIDR scope. The configured port is the cache resolver's listening port. Local router traffic, cache node and configured bypass sources/destinations are excluded. No IPv6 interception; no global DNS setting or queues changed.",
    "Before activation independently test UDP and TCP DNS answers using this exact node from an eligible subscriber, ACL/return path, fallback resolver, bypass and rule order. Keep every cache-host interface out of the subscriber ingress list and include all cache-host source IPv4 aliases in the bypass input. Client DNS to local router is intentionally not intercepted.",
    "Setup and rollback disable/rebuild/remove only this exact tagged scope. Existing connection tracking, DNS TTL and retry behavior can delay recovery or interrupt requests. No zero-downtime guarantee. Save this exact rollback before reassigning a node/router; old router namespaces must be retired separately. Do not flush global connection tracking.",
    version==="v7"?"v7 means RouterOS 7.4+. TCP handshake is only transport reachability; it does not establish functioning recursive DNS or any HTTP/HTTPS cache. Use the v6 compatibility preview for older versions.":"v6 (and v7 before 7.4) checks ICMP reachability only, not resolver health. A successful ping is not activation authorization.",
    "Optional probe is disabled initially and only disables owned DNS NAT on a down transition. Monitoring may fail or have stale state; it never activates rules. Use the fail-safe/rollback on any real service failure. Re-enable ONLY after independent resolver health verification and explicit operator approval.",
    "DNS caching is not web content caching. This does not intercept HTTPS, DoH, DoT, QUIC, proxy traffic, or strip TLS; no HTTPS cache hit or bandwidth savings is implied."
  ]};
}
