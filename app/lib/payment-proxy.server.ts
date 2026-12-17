import { decryptMerchant, encryptMerchant } from "./payment-merchant-vault.server";
import { installationTenant } from "./installation-identity.server";
import { paymentPortalTenant, type PaymentPolicyEnv } from "./payment-tenant-policy.server";

export type ProxyEnv = PaymentPolicyEnv & {
  PAYMENT_PROXY_VAULT_KEY?:string;
  PAYMENT_PROXY_ALLOWED_ORIGINS?:string;
  PAYMENT_PROXY_PROVIDER_ROUTES?:string;
};
export function paymentProxyProvisioned(env:{PAYMENT_PROXY_VAULT_KEY?:string}){return /^[a-f0-9]{64}$/i.test(env.PAYMENT_PROXY_VAULT_KEY||"");}
export type Slot = "primary"|"backup";
export type Gateway = "bkash"|"nagad";
type Event = "health_online"|"health_offline"|"failover"|"outcome_unknown";
export type ProxyRow = {
  tenant_id:string;slot:Slot;label:string;endpoint:string;port:number|null;collector_id:string|null;
  enabled:number;revision:string;updated_ms:number;encrypted_credentials:string;encryption_iv:string;
};
const healthPath = "/_jupiter/payment-proxy/health";
const egressPath = "/_jupiter/payment-proxy/egress";
const asObject=(x:unknown):Record<string,unknown>=>x&&typeof x==="object"&&!Array.isArray(x)?x as Record<string,unknown>:{};
const json=(s?:string):unknown=>{try{return JSON.parse(s||"null");}catch{return null;}};
function originOnly(s:string){
  try{
    const u=new URL(s);
    if(u.protocol!=="https:"||u.username||u.password||u.pathname!=="/"||u.hash||u.search||!u.hostname.includes(".")||u.hostname.endsWith("."))return null;
    if(/^[0-9.]+$/.test(u.hostname)){
      if(!outboundIp(u.hostname))return null;
    }else if(!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(u.hostname)||/\.(?:local|localhost|internal|home|lan)$/.test(u.hostname))return null;
    return u.origin;
  }catch{return null;}
}
export function approvedProxyOrigin(env:ProxyEnv,address:string,port:number|null){
  const origin=originOnly(address);
  if(!origin)return null;
  const u=new URL(origin);
  if(port!==null&&(!Number.isInteger(port)||port<1||port>65535||(u.port!==""&&Number(u.port)!==port)))return null;
  if(port!==null)u.port=String(port);
  const configured=json(env.PAYMENT_PROXY_ALLOWED_ORIGINS);
  return Array.isArray(configured)&&configured.some(s=>typeof s==="string"&&originOnly(s)===u.origin)?u.origin:null;
}
export function parseProviderRoute(env:ProxyEnv,gateway:Gateway,path:string,method:string){
  if(gateway!=="bkash"&&gateway!=="nagad")return null;
  if(!/^\/[A-Za-z0-9._~/-]{1,190}$/.test(path)||path.startsWith("//")||path.split("/").some((seg,index)=>index>0&&(!seg||seg==="."||seg==="..")))return null;
  const entry=asObject(asObject(json(env.PAYMENT_PROXY_PROVIDER_ROUTES))[gateway]);
  const origin=typeof entry.origin==="string"?originOnly(entry.origin):null;
  const paths=asObject(entry.paths);
  const slash=path.lastIndexOf("/"),id=path.slice(slash+1);
  const operation=Object.hasOwn(paths,path)?paths[path]:
    /^[A-Za-z0-9_-]{4,100}$/.test(id)?paths[path.slice(0,slash)+"/:id"]:undefined;
  const op=asObject(operation);
  if(!origin||!["GET","POST"].includes(method)||op.method!==method)return null;
  return {origin,readOnly:op.readOnly===true};
}
export async function readProxyRows(env:ProxyEnv,tenant:string){
  return (await env.DB.prepare("SELECT * FROM payment_proxy_configs WHERE tenant_id=? ORDER BY CASE slot WHEN 'primary' THEN 0 ELSE 1 END").bind(tenant).all<ProxyRow>()).results??[];
}
export async function proxyTimeout(env:ProxyEnv,tenant:string){
  const value=(await env.DB.prepare("SELECT timeout_ms FROM payment_proxy_preferences WHERE tenant_id=?").bind(tenant).first<{timeout_ms:number}>())?.timeout_ms;
  return value??4000;
}
const envelope=(row:Pick<ProxyRow,"tenant_id"|"slot">)=>({
 provider:"payment-static-ip-proxy-v1",branch_id:0,pop_id:null,environment:row.slot,account_name:row.tenant_id
});
export async function sealProxySecret(env:ProxyEnv,tenant:string,slot:Slot){
  const secret=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,"0")).join("");
  const e=envelope({tenant_id:tenant,slot});
  return {secret,...await encryptMerchant({secret},env.PAYMENT_PROXY_VAULT_KEY||"",[e.provider,e.branch_id,e.pop_id,e.environment,e.account_name])};
}
async function requestProxy(env:ProxyEnv,row:ProxyRow,path:string,options:RequestInit,ms:number,send:typeof fetch){
  const origin=approvedProxyOrigin(env,row.endpoint,row.port);
  if(!origin)throw Error("Proxy origin unavailable");
  const {secret}=await decryptMerchant({...envelope(row),encrypted_credentials:row.encrypted_credentials,encryption_iv:row.encryption_iv},env.PAYMENT_PROXY_VAULT_KEY||"");
  if(!/^[0-9a-f]{64}$/.test(secret||""))throw Error("Proxy key unavailable");
  const headers=new Headers(options.headers);
  for(const h of ["host","cookie","proxy-authorization","connection","transfer-encoding"])headers.delete(h);
  headers.set("X-Proxy-Secret",secret);
  const deadline=AbortSignal.timeout(ms);
  return send(origin+path,{...options,headers,redirect:"error",cache:"no-store",signal:options.signal?AbortSignal.any([deadline,options.signal]):deadline});
}
export async function proxyEvent(env:ProxyEnv,row:ProxyRow,kind:Event,latency:number|null=null,ip:string|null=null){
  const now=Date.now();
  await env.DB.prepare("INSERT INTO payment_proxy_events (tenant_id,slot,revision,kind,bucket,occurred_ms,latency_ms,outbound_ip) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT DO UPDATE SET occurred_ms=excluded.occurred_ms,latency_ms=excluded.latency_ms,outbound_ip=excluded.outbound_ip")
    .bind(row.tenant_id,row.slot,row.revision,kind,Math.floor(now/900000),now,latency,ip).run();
}
export async function pruneProxyEvents(env:ProxyEnv){
  const tenant=paymentPortalTenant(env);
  if(tenant)await env.DB.prepare("DELETE FROM payment_proxy_events WHERE tenant_id=? AND occurred_ms<?").bind(tenant,Date.now()-90*86400000).run();
}
function outboundIp(v:unknown):string|null {
  if(typeof v!=="string"||v.length>45)return null;
  const ip=v.split(".").map(Number);
  // Only report a public IPv4 explicitly returned by the authenticated probe.
  if(/^\d{1,3}(?:\.\d{1,3}){3}$/.test(v)&&ip.length===4&&ip.every(x=>x>=0&&x<256)){
    const [a,b,c]=ip;
    if(a>0&&a<224&&![10,127].includes(a)&&!(a===100&&b>=64&&b<=127)&&!(a===169&&b===254)&&!(a===172&&b>=16&&b<=31)&&!(a===192&&[0,168].includes(b))&&!(a===192&&b===88&&c===99)&&!(a===198&&[18,19,51].includes(b))&&!(a===203&&b===0&&c===113))return ip.join(".");
  }
  return null;
}
async function boundedProbeJson(response:Response){
  const length=Number(response.headers.get("content-length"));
  if(!response.ok||length>2048){await response.body?.cancel();return {};}
  const reader=response.body?.getReader(),decoder=new TextDecoder();
  if(!reader)return {};
  let body="",bytes=0;
  for(;;){
    const chunk=await reader.read();if(chunk.done)break;
    bytes+=chunk.value.byteLength;
    if(bytes>2048){await reader.cancel();return {};}
    body+=decoder.decode(chunk.value,{stream:true});
  }
  return asObject(json(body+decoder.decode()));
}
export async function testPaymentProxy(env:ProxyEnv,row:ProxyRow,timeout:number,send:typeof fetch=fetch){
  const start=Date.now();
  let kind:Event="health_offline",ip:string|null=null;
  try{
    const response=await requestProxy(env,row,healthPath,{method:"GET"},timeout,send);
    if((await boundedProbeJson(response)).ready===true)kind="health_online";
  }catch{/* Do not return network/secret details. */}
  const latency=Math.max(0,Date.now()-start);
  if(kind==="health_online"){
    try{
      const response=await requestProxy(env,row,egressPath,{method:"GET"},timeout,send);
      ip=outboundIp((await boundedProbeJson(response)).ip);
    }catch{/* A ready host without an egress canary does not establish an IP. */}
  }
  await proxyEvent(env,row,kind,latency,ip);
  return {state:kind==="health_online"?"online" as const:"offline" as const,outboundIp:ip,latencyMs:latency,checkedAt:Date.now()};
}
export class PaymentProxyOutcomeUnknown extends Error{
  constructor(){super("Payment outcome unknown; verify with the provider before retrying.");}
}
/** Instance-scoped outbound helper for a separately approved server provider adapter.
 * Never accept path, method, tenant or replay-safety declarations from a browser.
 */
export function createPaymentProxyFetcher(env:ProxyEnv,send:typeof fetch=fetch){
 return async function fetchWithPaymentProxy(tenantId:string,gateway:Gateway,targetPath:string,requestOptions:RequestInit={}){
  if(paymentPortalTenant(env)!==tenantId||await installationTenant(env)!==tenantId)throw Error("Payment proxy tenant mismatch");
  const method=(requestOptions.method||"GET").toUpperCase(),route=parseProviderRoute(env,gateway,targetPath,method);
  if(!route)throw Error("Payment route unavailable");
  if(requestOptions.body!=null&&typeof requestOptions.body!=="string")throw Error("Payment body must be a replayable serialized string");
  const enabled=(await readProxyRows(env,tenantId)).filter(row=>row.enabled===1);
  if(!enabled.length){
    const headers=new Headers(requestOptions.headers);
    for(const h of ["X-Proxy-Secret","host","cookie","proxy-authorization","connection","transfer-encoding"])headers.delete(h);
    return send(route.origin+targetPath,{...requestOptions,headers,redirect:"error",cache:"no-store"});
  }
  const candidates:ProxyRow[]=[];
  for(const row of enabled){
    if(row.slot==="primary"||row.collector_id&&await env.DB.prepare("SELECT 1 AS ok FROM collector_hosts WHERE tenant_id=? AND id=? AND enabled=1 AND token_hash IS NOT NULL").bind(tenantId,row.collector_id).first())
      candidates.push(row);
  }
  const timeout=await proxyTimeout(env,tenantId);
  for(let i=0;i<candidates.length;i++){
    const row=candidates[i];
    try{
      const response=await requestProxy(env,row,"/"+gateway+targetPath,requestOptions,timeout,send);
      if(![500,502,503,504].includes(response.status))return response;
      await response.body?.cancel().catch(()=>{});
    }catch{/* The request may already have reached the provider. */}
    if(!route.readOnly||requestOptions.signal?.aborted){
      await proxyEvent(env,row,"outcome_unknown").catch(()=>{});
      throw new PaymentProxyOutcomeUnknown();
    }
    if(i+1<candidates.length)await proxyEvent(env,row,"failover").catch(()=>{});
  }
  throw Error("Enabled payment proxies unavailable");
 };
}
