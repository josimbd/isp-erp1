import {installationTenant} from "./installation-identity.server";
import type {AuthEnv} from "./auth.server";

function routerMasterKeyBytes(secret?: string) {
  if (!secret || !/^[0-9a-f]{64}$/i.test(secret)) throw new Error("NID_ENCRYPTION_KEY must be configured as 64 hexadecimal characters.");
  const out = new Uint8Array(32);
  for (let i=0;i<32;i++) out[i]=parseInt(secret.slice(i*2,i*2+2),16);
  return out;
}
export type RouterCredentialScope = Readonly<{tenantId:string;routerBinding:string;purpose:string}>;
/** Bind credentials to the immutable managed-router creation identity. Legacy
 * adopted inventory rows retain their numeric identity; no credential rotates. */
export function routerEndpointCredentialScope(tenantId:string,routerId:number|null,createdOperation:string|null|undefined,mode:string):RouterCredentialScope {
  if(!["api","api_ssl","cf_direct","cf_private_api","cf_public_api","direct_rest","tunnel_rest","snmp"].includes(mode))throw new Error("Invalid router credential purpose.");
  const created=createdOperation==null?null:createdOperation;
  if(created!==null&&!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(created))throw new Error("Invalid router credential identity.");
  if(created===null&&(!Number.isSafeInteger(routerId)||Number(routerId)<1))throw new Error("Verified router identity required.");
  const scope={tenantId,routerBinding:created===null?"router:"+routerId:"created:"+created.toLowerCase(),purpose:"endpoint:"+mode};
  routerCredentialData(scope);
  return scope;
}
/** Separate AAD purpose for a read-only Oracle test grant. A copied grant
 * cannot become an ERP management password or follow another router/session. */
export function oracleRouterCredentialScope(tenantId:string,routerId:number,telemetryId:number,generation:string,transport:"api"|"api-ssl"):RouterCredentialScope {
  if(!Number.isSafeInteger(telemetryId)||telemetryId<1||!/^[a-f0-9]{64}$/.test(generation)||!["api","api-ssl"].includes(transport))throw Error("Invalid Oracle router credential scope.");
  const base=routerEndpointCredentialScope(tenantId,routerId,null,transport==="api"?"api":"api_ssl");
  return {...base,purpose:"oracle-readonly:"+transport+":"+telemetryId+":"+generation};
}
/** Tunnel material is isolated from API passwords and every other tunnel
 * revision. The existing v1/v2 endpoint envelopes remain unchanged. */
export function routerTunnelCredentialScope(tenantId:string,routerId:number,createdOperation:string|null|undefined,generation:string):RouterCredentialScope {
  if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(generation))throw Error("Invalid tunnel credential generation.");
  const base=routerEndpointCredentialScope(tenantId,routerId,createdOperation,"tunnel_rest");
  return {...base,purpose:"tunnel:"+generation};
}
/** Legacy Worker adapters must validate installation ownership before opening
 * their saved credential, including when they still read an inventory column. */
export async function savedRouterEndpointCredentialScope(env:AuthEnv,routerId:number,mode:string):Promise<RouterCredentialScope>{
  const tenant=await installationTenant(env);
  if(!Number.isSafeInteger(routerId)||routerId<1)throw new Error("Verified router identity required.");
  const record=await env.DB.prepare(`SELECT r.id,m.created_operation FROM erp_mikrotik_routers r
    LEFT JOIN mikrotik_managed_routers m ON m.router_id=r.id AND m.tenant_id=?
    WHERE r.id=? AND r.is_active=1
    AND EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?)
    AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers foreign_owner WHERE foreign_owner.router_id=r.id AND foreign_owner.tenant_id<>?)`)
    .bind(tenant,routerId,tenant,tenant).first<{id:number;created_operation:string|null}>();
  if(!record)throw new Error("Router credential outside this installation.");
  return routerEndpointCredentialScope(tenant,routerId,record.created_operation,mode);
}
function routerCredentialData(scope?:RouterCredentialScope):Uint8Array<ArrayBuffer> {
  if(!scope)return new TextEncoder().encode("jupiterbd:mikrotik-api-credential:v1");
  if(typeof scope.tenantId!=="string"||! /^[a-z0-9][a-z0-9_-]{0,127}$/.test(scope.tenantId)||
     typeof scope.routerBinding!=="string"||! /^(?:router:[1-9][0-9]{0,15}|created:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/.test(scope.routerBinding)||
     typeof scope.purpose!=="string"||! /^(?:endpoint:(?:api|api_ssl|cf_direct|cf_private_api|cf_public_api|direct_rest|tunnel_rest|snmp)|oracle-readonly:(?:api|api-ssl):[1-9][0-9]{0,15}:[a-f0-9]{64}|tunnel:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.test(scope.purpose))throw new Error("Invalid router credential scope.");
  return new TextEncoder().encode(JSON.stringify(["mikrotik-api-credential:v2",scope.tenantId,scope.routerBinding,scope.purpose]));
}
async function routerCredentialKey(secret?: string, usage: KeyUsage[]=["encrypt"], scoped=false): Promise<CryptoKey> {
  const root=await crypto.subtle.importKey("raw",routerMasterKeyBytes(secret),"HKDF",false,["deriveKey"]);
  return crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:new TextEncoder().encode("jupiterbd:erp:key-derivation:v1"),info:new TextEncoder().encode(scoped?"mikrotik-api-credential:v2":"mikrotik-api-credential:v1")},root,{name:"AES-GCM",length:256},false,usage);
}
function routerHex(bytes: Uint8Array): string { return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join(""); }
export async function encryptRouterPassword(value:string, secret?:string,scope?:RouterCredentialScope):Promise<string> {
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const additionalData=routerCredentialData(scope),key=await routerCredentialKey(secret,["encrypt"],!!scope);
  const ciphertext=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData},key,new TextEncoder().encode(value)));
  return (scope?"v2.":"v1.")+routerHex(iv)+"."+routerHex(ciphertext);
}
/** Validate an operator-saved endpoint's syntax only. Network address ranges
 * are routing details, never authentication or tenant identity. */
export function routerEndpointHostValid(host:string):boolean {
  if(typeof host!=="string"||!host||host.length>253||host.trim()!==host||/[\s\/\\?#@%]/.test(host))return false;
  if(host.includes(":")){
    const bracketed=host.startsWith("[")?host:"["+host+"]";
    try{const url=new URL("https://"+bracketed+"/");return url.hostname.startsWith("[")&&url.port===""&&url.pathname==="/";}catch{return false;}
  }
  if(/^[0-9.]+$/.test(host))return /^(?:0|[1-9][0-9]{0,2})(?:\.(?:0|[1-9][0-9]{0,2})){3}$/.test(host)&&host.split(".").every(v=>Number(v)<=255);
  const value=host.endsWith(".")?host.slice(0,-1):host;
  return value.split(".").every(label=>label.length>=1&&label.length<=63&&/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label));
}
export function routerHostIsPublic(host:string):boolean {
  const value=host.toLowerCase();
  if(!value||value==="localhost"||value.endsWith(".local")||value.endsWith(".localhost")||value.includes(":"))return false;
  if(/^\d{1,3}(\.\d{1,3}){3}$/.test(value)){
    const octets=value.split(".").map(Number); if(octets.some(x=>x<0||x>255))return false;
    const [a,b,c]=octets;
    if(a===0||a===10||a===127||a>=224||(a===169&&b===254)||(a===172&&b>=16&&b<=31)||(a===192&&(b===168||(b===0&&c===0)))||(a===100&&b>=64&&b<=127)||(a===198&&(b===18||b===19||b===51))||(a===203&&b===0&&c===113))return false;
    return true;
  }
  return /^[a-z0-9.-]+$/.test(value)&&value.includes(".")&&!value.startsWith(".")&&!value.endsWith(".");
}
export function routerCredentialEnvelopePresent(value:unknown):value is string {
  return typeof value==="string"&&/^v[12]\.[a-f0-9]{24}\.(?:[a-f0-9]{2}){16,}$/i.test(value);
}
export async function decryptRouterPassword(value:string,secret?:string,scope?:RouterCredentialScope):Promise<string>{
  const parts=value.split(".");if(parts.length!==3||!["v1","v2"].includes(parts[0]))throw new Error("Unsupported encrypted router credential.");
  const scoped=parts[0]==="v2";
  if(scoped&&!scope)throw new Error("Verified router credential scope required.");
  if(!/^[a-f0-9]{24}$/i.test(parts[1])||! /^(?:[a-f0-9]{2}){16,}$/i.test(parts[2]))throw new Error("Invalid encrypted router credential.");
  const fromHex=(s:string)=>{if(!/^(?:[0-9a-f]{2})+$/i.test(s))throw new Error("Invalid encrypted router credential.");const out=new Uint8Array(s.length/2);for(let i=0;i<out.length;i++)out[i]=parseInt(s.slice(i*2,i*2+2),16);return out;};
  const additionalData=routerCredentialData(scoped?scope:undefined),key=await routerCredentialKey(secret,["decrypt"],scoped);
  const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:fromHex(parts[1]),additionalData},key,fromHex(parts[2]));
  return new TextDecoder().decode(plain);
}
