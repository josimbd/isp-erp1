import {NAGAD_BASE,type NagadMode} from "./nagad-checkout.constants";
import {NagadError} from "./nagad-checkout-provider.server";
import {suiteSettings,proxyAllowed,type SuiteEnv} from "./payments-suite-policy.server";
import {auditedNagadTransport} from "./nagad-api-audit.server";
import {paymentPortalTenant} from "./payment-tenant-policy.server";
import {loggedTransport} from "./payment-egress-log.server";

export const nagadPoolKey=(tenant:string)=>"payments:nagad:egress:"+tenant;
export function validIPv4(value:string){
 if(!/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(value))return false;
 const a=value.split(".").map(Number);return a.every(x=>x<=255)&&a[0]!==0&&a[0]<224;
}
function publicIPv4(s:string){
 if(!validIPv4(s))return false;const [a,b,c]=s.split(".").map(Number);
 return a!==10&&a!==127&&!(a===169&&b===254)&&!(a===172&&b>=16&&b<=31)&&!(a===192&&(b===168||b===0||b===88&&c===99))&&!(a===100&&b>=64&&b<=127)&&!(a===198&&(b===18||b===19||b===51&&c===100))&&!(a===203&&b===0&&c===113);
}
export function parseNagadPool(raw:string){
 const ips=[...new Set(raw.split(/[\s,;]+/).filter(Boolean))];
 if(!ips.length||ips.length>5||!ips.every(publicIPv4))throw new NagadError("NAGAD_INVALID_PUBLIC_IPV4_POOL");
 return ips;
}
export async function nagadPool(e:SuiteEnv,t:string){
 const row=await e.DB.prepare("SELECT value FROM settings WHERE key=?").bind(nagadPoolKey(t)).first<{value:string}>();
 return row?parseNagadPool(row.value):[];
}
type Proxy={node_id:string;origin:string;secret_cipher:string;secret_iv:string;enabled:number;heartbeat_ms:number|null;last_error:string|null};
function fail(code:string):never{throw new NagadError(code);}
export async function nagadProxyRoute(e:SuiteEnv,t:string,client:string,mode:NagadMode){
 if(paymentPortalTenant(e)!==t)return fail("NAGAD_TENANT_REQUIRED");
 if(mode==="live"){
  const row=await e.DB.prepare("SELECT value FROM settings WHERE key=?").bind("payment-relay:profiles:"+t).first<{value:string}>();
  if(row&&JSON.parse(row.value).some((p:{provider:string;environment:string;enabled:boolean})=>p.provider==="nagad"&&p.environment==="live"&&p.enabled===true)){
   try{
    const relay=await import("./payment-gateway-relay.server"),profile=await relay.enabledRelayProfile(e,t,"nagad","live");
    if(!profile||profile.origin!==new URL(NAGAD_BASE.live).origin)return fail("NAGAD_RELAY_ENDPOINT_MISMATCH");
    const route=await relay.prepareGatewayRelay(e,t,profile,AbortSignal.timeout(26000));
    return {ip:publicIPv4(client)?client:route.ip,transport:auditedNagadTransport(e,t,mode,loggedTransport(e,t,"nagad",mode,{route:"relay",node:route.node,ip:route.ip},route.transport))};
   }catch(error){if(error instanceof NagadError)throw error;return fail("NAGAD_RELAY_UNAVAILABLE");}
  }
 }
 const ips=await nagadPool(e,t);
 // Unconfigured installations keep the old direct path and real IPv4 header.
 if(!ips.length){if(!validIPv4(client))return fail("NAGAD_CLIENT_IPV4_REQUIRED");return {ip:client,transport:mode==="live"?auditedNagadTransport(e,t,mode,loggedTransport(e,t,"nagad",mode,{route:"direct"},fetch)):undefined};}
 const settings=await suiteSettings(e);if(!settings?.primary_proxy)return fail("NAGAD_PROXY_PRIMARY_REQUIRED");
 const nodes=[settings.primary_proxy,...(settings.failover_enabled&&settings.secondary_proxy?[settings.secondary_proxy]:[])];
 let needsUpgrade=false, upstreamUnreachable=false, upstreamDns=false;
 for(const id of nodes){
  const p=await e.DB.prepare("SELECT node_id,origin,secret_cipher,secret_iv,enabled,heartbeat_ms,last_error FROM payment_suite_proxies WHERE tenant_id=? AND node_id=?").bind(t,id).first<Proxy>();
  if(!p?.enabled||!p.heartbeat_ms||Date.now()-p.heartbeat_ms>120000||!proxyAllowed(e,p.origin))continue;
  try{
   const token=await (await import("./payments-suite-control.server")).openSecret(e,t,p.node_id,p.secret_cipher,p.secret_iv),headers={"Authorization":"Bearer "+token,"Content-Type":"application/json"};
   // Health probe only, before any payment request. Never retry an uncertain payment on another address.
   const probe=await fetch(p.origin+"/api/nagad/egress",{method:"POST",headers,body:JSON.stringify({ips,mode}),redirect:"manual",signal:AbortSignal.timeout(25000)});
   if(probe.status===404){needsUpgrade=true;continue;}
   if(!probe.ok){
    const detail=await probe.json().catch(()=>null) as {error?:string;checks?:{reason?:string}[]}|null;
    if(detail?.error==="NAGAD_PROXY_UPSTREAM_UNREACHABLE"){
     upstreamUnreachable=true;
     if(Array.isArray(detail.checks)&&detail.checks.some(c=>c?.reason==="DNS")&&detail.checks.every(c=>["DNS","EGRESS_MISMATCH","SOURCE_BIND","UNREACHABLE"].includes(c?.reason??"")))upstreamDns=true;
    }
    continue;
   }
   const data=await probe.json() as {ip?:string;bind?:string};if(!data.ip||!ips.includes(data.ip)||!["bound","default"].includes(data.bind??""))continue;
   const egress=data.ip,ip=publicIPv4(client)?client:egress;
   const transport:typeof fetch=async(input,init)=>{
    const url=new URL(typeof input==="string"?input:input instanceof URL?input.href:input.url),base=NAGAD_BASE[mode];
    if(!url.href.startsWith(base+"/")||url.username||url.password||url.hash)return fail("NAGAD_UNAPPROVED_ENDPOINT");
    const suffix=url.href.slice(base.length),method=init?.method||"GET";
    if(!["POST","GET"].includes(method)||typeof init?.body!=="string"&&init?.body!=null)return fail("NAGAD_PROXY_INVALID_REQUEST");
    const result=await fetch(p.origin+"/api/nagad/request",{method:"POST",headers,body:JSON.stringify({mode,path:suffix,method,ip,egress,bind:data.bind,body:init?.body??null}),redirect:"manual",signal:init?.signal??AbortSignal.timeout(30000)});
    return result;
   };
   return {ip,transport:auditedNagadTransport(e,t,mode,loggedTransport(e,t,"nagad",mode,{route:"proxy",node:p.node_id,ip:egress},transport))};
  }catch(error){if(error instanceof NagadError)throw error;}
 }
 return fail(needsUpgrade?"NAGAD_PROXY_UPGRADE_REQUIRED":upstreamDns?"NAGAD_PROXY_DNS_UNRESOLVED":upstreamUnreachable?"NAGAD_PROXY_UPSTREAM_UNREACHABLE":"NAGAD_PROXY_EGRESS_UNVERIFIED");
}
