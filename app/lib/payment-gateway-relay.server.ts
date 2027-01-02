// Tenant-scoped, operator-approved transport. It does not implement provider
// authentication, create orders, or settle invoices. Only adapters can send
// payment payloads; the staff API may perform a credential-free GET probe.
import {approvedOrigin,proxyAllowed,type SuiteEnv} from "./payments-suite-policy.server";
import {paymentPortalTenant,permitsFeature,permitsGateway,readPaymentPolicy} from "./payment-tenant-policy.server";
import {access,audit,openSecret,randomToken,jsonHeaders} from "./payments-suite-control.server";
import {parseNagadPool} from "./nagad-proxy.server";

export type RelayProfile={provider:string;environment:"sandbox"|"live";origin:string;prefix:string;healthPath:string;ips:string[];nodes:string[];enabled:boolean;methods:("GET"|"POST")[]};
type RelayHealth={reachable:boolean;checkedAt:number;node?:string;ip?:string;bind?:"bound"|"default";http?:number;latencyMs?:number;error?:string};
type Proxy={node_id:string;origin:string;secret_cipher:string;secret_iv:string;enabled:number;heartbeat_ms:number|null};
type Approval={origin:string;challenge:string;verified:boolean};
const encoder=new TextEncoder();
const fail=(code:string):never=>{throw new Error(code)};
const relayKey=(t:string)=>"payment-relay:profiles:"+t;
const approvalsKey=(t:string)=>"payment-relay:proxy-origins:"+t;
const healthKey=(t:string,p:RelayProfile)=>"payment-relay:health:"+t+":"+p.provider+":"+p.environment;
async function read<T>(e:SuiteEnv,key:string,fallback:T):Promise<T>{
 const row=await e.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key).first<{value:string}>();
 return row?JSON.parse(row.value) as T:fallback;
}
async function write(e:SuiteEnv,key:string,value:unknown){await e.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now')").bind(key,JSON.stringify(value)).run();}
function hostOrigin(v:unknown):string{
 if(typeof v!=="string"||!approvedOrigin(v)||v!==v.toLowerCase()||v.length>261||/\.(test|invalid|onion)$/i.test(new URL(v).hostname))return fail("RELAY_HTTPS_HOST_REQUIRED");
 return v;
}
function safePath(v:unknown,query=false):string{
 if(typeof v!=="string"||v.length>1024||!(query?/^\/(?:[A-Za-z0-9_./~+-]|%2[BbFf]|%3[Dd])*(?:\?[A-Za-z0-9_~.%=&+/-]*)?$/:/^\/[A-Za-z0-9_./~-]*$/).test(v))return fail("RELAY_INVALID_PATH");
 const decoded=decodeURIComponent(v.split("?")[0]);if(decoded.includes("//")||decoded.split("/").some(x=>x==="."||x===".."))return fail("RELAY_INVALID_PATH");
 return v;
}
function within(path:string,prefix:string){const plain=path.split("?")[0];return prefix==="/"||plain===prefix||plain.startsWith(prefix+"/");}
function identity(provider:unknown,environment:unknown){
 if(typeof provider!=="string"||!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(provider)||environment!=="sandbox"&&environment!=="live")return fail("RELAY_INVALID_PROFILE");
 return {provider,environment:environment as RelayProfile["environment"]};
}
function publicV4(s:string){
 try{return parseNagadPool(s).length===1&&s===parseNagadPool(s)[0]&&!s.startsWith("192.0.2.")&&!s.startsWith("192.0.0.");}catch{return false;}
}
async function dns(name:string,type:"A"|"TXT"){
 const url=new URL("https://cloudflare-dns.com/dns-query");url.searchParams.set("name",name);url.searchParams.set("type",type);
 const r=await fetch(url,{headers:{Accept:"application/dns-json"},redirect:"manual",signal:AbortSignal.timeout(5000)});
 if(!r.ok)return fail("PROXY_DNS_LOOKUP_FAILED");
 const data=await r.json() as {Status?:number;Answer?:{type:number;data:string}[]};
 if(data.Status!==0)return fail("PROXY_DNS_LOOKUP_FAILED");
 return (data.Answer??[]).filter(x=>x.type===(type==="A"?1:16)).map(x=>x.data);
}
async function verifyOwnership(a:Approval){
 const host=new URL(a.origin).hostname;
 const [ips,txt]=await Promise.all([dns(host,"A"),dns("_jupiter-payment-proxy."+host,"TXT")]);
 return ips.length>0&&ips.every(publicV4)&&txt.some(x=>x.replace(/^"|"$/g,"")==="jupiter-relay="+a.challenge);
}
export async function relayApprovedOrigins(e:SuiteEnv,t:string){return (await read<Approval[]>(e,approvalsKey(t),[])).filter(x=>x.verified).map(x=>x.origin);}
export async function relayNodeAllowed(e:SuiteEnv,t:string,origin:string,checkDns=true){
 if(proxyAllowed(e,origin))return true;
 if(approvedOrigin(origin)!==origin)return false;
 const a=(await read<Approval[]>(e,approvalsKey(t),[])).find(x=>x.origin===origin&&x.verified);
 return !!a&&(!checkDns||await verifyOwnership(a).catch(()=>false));
}
async function validateProfile(e:SuiteEnv,t:string,data:Record<string,unknown>):Promise<RelayProfile>{
 const id=identity(data.provider,data.environment),origin=hostOrigin(data.origin),prefix=safePath(data.prefix).replace(/\/$/,"")||"/",healthPath=safePath(data.healthPath);
 if(!within(healthPath,prefix))return fail("RELAY_HEALTH_OUTSIDE_PREFIX");
 const ips=parseNagadPool(String(data.ips??""));
 if(!ips.every(publicV4))return fail("RELAY_PUBLIC_IPV4_REQUIRED");
 const nodes=Array.isArray(data.nodes)?[...new Set(data.nodes)]:[];
 if(!nodes.length||nodes.length>3||!nodes.every(x=>typeof x==="string"&&/^[0-9a-f-]{36}$/.test(x)))return fail("RELAY_PROXY_REQUIRED");
 for(const id of nodes){
  const p=await e.DB.prepare("SELECT origin,enabled FROM payment_suite_proxies WHERE tenant_id=? AND node_id=?").bind(t,id).first<{origin:string;enabled:number}>();
  if(!p?.enabled||!await relayNodeAllowed(e,t,p.origin,false))return fail("RELAY_PROXY_NOT_APPROVED");
 }
 const methods=data.methods;
 if(!Array.isArray(methods)||!methods.length||methods.length>2||!methods.every(x=>x==="GET"||x==="POST"))return fail("RELAY_INVALID_METHOD");
 return {...id,origin,prefix,healthPath,ips,nodes:nodes as string[],enabled:data.enabled===true,methods:[...new Set(methods)]};
}
const sameProfile=(p:RelayProfile,id:{provider:string;environment:string})=>p.provider===id.provider&&p.environment===id.environment;
async function signedRequest(p:Proxy,token:string,profile:RelayProfile,details:Record<string,unknown>,signal?:AbortSignal){
 if(!/^[a-f0-9]{64}$/.test(token))return fail("RELAY_INVALID_NODE_KEY");
 const key=await crypto.subtle.importKey("raw",Uint8Array.from(token.match(/../g)!,x=>parseInt(x,16)),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const message=JSON.stringify({v:1,node:p.node_id,issued:Date.now(),nonce:crypto.randomUUID(),origin:profile.origin,prefix:profile.prefix,ips:profile.ips,...details});
 const signature=Array.from(new Uint8Array(await crypto.subtle.sign("HMAC",key,encoder.encode(message))),x=>x.toString(16).padStart(2,"0")).join("");
 const envelope=JSON.stringify({mode:"relay",message,signature});
 if(encoder.encode(envelope).byteLength>16000)return fail("RELAY_REQUEST_TOO_LARGE");
 const response=await fetch(p.origin+"/api/nagad/request",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:envelope,redirect:"manual",signal:signal??AbortSignal.timeout(23000)});
 if(response.status>=300&&response.status<400)return fail("RELAY_REDIRECT_REJECTED");
 if(response.status===404)return fail("RELAY_AGENT_UPGRADE_REQUIRED");
 const raw=await response.text();
 if(raw.length>100000)return fail("RELAY_RESPONSE_TOO_LARGE");
 let result:Record<string,unknown>;try{result=JSON.parse(raw);}catch{return fail("RELAY_INVALID_RESPONSE");}
 if(!response.ok||result.relay!==1)return fail(typeof result.error==="string"&&/^RELAY_[A-Z0-9_]+$/.test(result.error)?result.error:"RELAY_AGENT_UPGRADE_OR_TRANSPORT_REQUIRED");
 return result;
}
async function probe(e:SuiteEnv,t:string,profile:RelayProfile,signal?:AbortSignal){
 let last="RELAY_NO_APPROVED_ONLINE_NODE";
 for(const id of profile.nodes){
  if(signal?.aborted)break;
  const p=await e.DB.prepare("SELECT node_id,origin,secret_cipher,secret_iv,enabled,heartbeat_ms FROM payment_suite_proxies WHERE tenant_id=? AND node_id=?").bind(t,id).first<Proxy>();
  if(!p?.enabled||!p.heartbeat_ms||Date.now()-p.heartbeat_ms>120000||!await relayNodeAllowed(e,t,p.origin))continue;
  try{
   const token=await openSecret(e,t,p.node_id,p.secret_cipher,p.secret_iv);
   const r=await signedRequest(p,token,profile,{action:"probe",path:profile.healthPath},signal);
   if(typeof r.ip!=="string"||!profile.ips.includes(r.ip)||(r.bind!=="default"&&r.bind!=="bound")||typeof r.http!=="number"||r.http<200||r.http>=500||r.http>=300&&r.http<400)return fail("RELAY_UNVERIFIED_PROBE");
   return {p,token,ip:r.ip,bind:r.bind as "default"|"bound",http:r.http,latencyMs:typeof r.latencyMs==="number"?r.latencyMs:0};
  }catch(err){last=err instanceof Error&&/^RELAY_[A-Z0-9_]+$/.test(err.message)?err.message:"RELAY_TRANSPORT_ERROR";}
 }
 return fail(last);
}
// Optional transport called only by the existing trusted provider adapter;
// no override when no enabled profile is configured. Never rewrite the
// adapter's origin or allow profile changes to bypass its own endpoint check.
export async function enabledRelayProfile(e:SuiteEnv,t:string,provider:string,environment:"sandbox"|"live"){
 if(paymentPortalTenant(e)!==t)return fail("RELAY_TENANT_REQUIRED");
 return (await read<RelayProfile[]>(e,relayKey(t),[])).find(p=>sameProfile(p,{provider,environment})&&p.enabled)??null;
}
export async function prepareGatewayRelay(e:SuiteEnv,t:string,profile:RelayProfile,signal?:AbortSignal){
 if(paymentPortalTenant(e)!==t)return fail("RELAY_TENANT_REQUIRED");
 const policy=await readPaymentPolicy(e);
 if(!permitsGateway(policy,profile.provider)||profile.environment==="live"&&!permitsFeature(policy,"live_mode"))return fail("RELAY_PROVIDER_POLICY_DENIED");
 const route=await probe(e,t,profile,signal);
 const transport:typeof fetch=async(input,init)=>{
  const u=new URL(typeof input==="string"?input:input instanceof URL?input.href:input.url),path=safePath(u.pathname+u.search,true),method=init?.method??"GET";
  if(u.origin!==profile.origin||u.username||u.password||u.hash||!within(path,profile.prefix)||!profile.methods.includes(method as "GET"|"POST"))return fail("RELAY_ENDPOINT_NOT_APPROVED");
  const headers=Object.fromEntries(new Headers(init?.headers)),body=init?.body;
  if(typeof body!=="string"&&body!=null)return fail("RELAY_INVALID_BODY");
  // Re-read approval and enabled state before sending, including for an order
  // whose Initialize and Complete are separate calls on the same transport.
  const current=await enabledRelayProfile(e,t,profile.provider,profile.environment);
  if(!current||JSON.stringify(current)!==JSON.stringify(profile)||!await relayNodeAllowed(e,t,route.p.origin))return fail("RELAY_PROFILE_CHANGED");
  const node=await e.DB.prepare("SELECT enabled FROM payment_suite_proxies WHERE tenant_id=? AND node_id=?").bind(t,route.p.node_id).first<{enabled:number}>();
  if(!node?.enabled)return fail("RELAY_NODE_DISABLED");
  const r=await signedRequest(route.p,route.token,profile,{action:"request",path,method,headers,body:body??null,ip:route.ip,bind:route.bind},init?.signal??signal??undefined);
  if(typeof r.http!=="number"||r.http<200||r.http>599||r.http>=300&&r.http<400||typeof r.body!=="string")return fail("RELAY_INVALID_RESPONSE");
  const bytes=Uint8Array.from(atob(r.body),x=>x.charCodeAt(0));
  return new Response([204,205,304].includes(r.http)?null:bytes,{status:r.http,headers:{"Content-Type":"application/json"}});
 };
 return {ip:route.ip,node:route.p.node_id,transport};
}
export async function gatewayRelayFetch(e:SuiteEnv,t:string,provider:string,environment:"sandbox"|"live",url:string,init:RequestInit):Promise<Response>{
 const {loggedTransport}=await import("./payment-egress-log.server");
 const profile=await enabledRelayProfile(e,t,provider,environment);
 if(!profile)return loggedTransport(e,t,provider,environment,{route:"direct"},fetch)(url,init);
 const prepared=await prepareGatewayRelay(e,t,profile,init.signal??undefined);
 return loggedTransport(e,t,provider,environment,{route:"relay",node:prepared.node,ip:prepared.ip},prepared.transport)(url,init);
}

export async function relayAction(e:SuiteEnv,r:Request,op:string){
 const reply=(v:unknown,status=200)=>Response.json(v,{status,headers:jsonHeaders});
 try{
  if(r.method!=="POST")return reply({error:"POST required"},405);
  const ctx=await access(e,r,true),t=ctx.tenant;if(!ctx.manage)return reply({error:"Installation-wide payment administrator required"},403);
  if(!r.headers.get("content-type")?.startsWith("application/json")||!r.body)return reply({error:"JSON required"},400);
  const reader=r.body.getReader();let size=0,raw="";const decoder=new TextDecoder("utf-8",{fatal:true});
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>16384){await reader.cancel();return reply({error:"Payload too large"},413);}raw+=decoder.decode(value,{stream:true});}raw+=decoder.decode();}finally{reader.releaseLock();}
  const data=JSON.parse(raw) as Record<string,unknown>;
  if(!data||typeof data!=="object"||Array.isArray(data))return reply({error:"Invalid request"},400);
  const profiles=await read<RelayProfile[]>(e,relayKey(t),[]),approvals=await read<Approval[]>(e,approvalsKey(t),[]);
  if(op==="relay-list")return reply({ok:true,profiles,approvals,health:await Promise.all(profiles.map(p=>read<RelayHealth|null>(e,healthKey(t,p),null)))});
  if(op==="relay-overview"){
   const {relayOverview}=await import("./payment-relay-center.server");
   return reply({ok:true,profiles,approvals,health:await Promise.all(profiles.map(p=>read<RelayHealth|null>(e,healthKey(t,p),null))),...await relayOverview(e as SuiteEnv&Record<string,unknown>,t,approvals)});
  }
  if(op==="relay-toggle"){
   // Switching ON re-runs the full save checks, so a stale route or an
   // unapproved proxy can never be enabled by the quick switch.
   const id=identity(data.provider,data.environment),current=profiles.find(p=>sameProfile(p,id));if(!current)return fail("RELAY_SAVE_PROFILE_FIRST");
   if(typeof data.enabled!=="boolean")return fail("RELAY_INVALID_PROFILE");
   const next=data.enabled?await validateProfile(e,t,{...current,ips:current.ips.join("\n"),enabled:true}):{...current,enabled:false};
   if(next.enabled&&next.provider==="nagad"&&next.environment==="sandbox")return fail("RELAY_NAGAD_SANDBOX_USES_DEDICATED_HTTP");
   if(next.enabled&&next.provider==="bkash"&&!permitsGateway(ctx.policy,"BKASH_TOKENIZED_CHECKOUT"))return fail("RELAY_PROVIDER_POLICY_DENIED");
   await write(e,relayKey(t),profiles.map(p=>sameProfile(p,id)?next:p));
   await audit(e,ctx.a,"payment_relay",next.provider+":"+next.environment,{origin:next.origin,enabled:next.enabled,was:current.enabled});
   return reply({ok:true,note:next.enabled?"Relay switched ON":"Relay switched OFF"});
  }
  if(op==="relay-node-challenge"||op==="relay-node-verify"){
   const origin=hostOrigin(data.origin),existing=approvals.find(a=>a.origin===origin);
   if(proxyAllowed(e,origin))return reply({ok:true,note:"Already approved by deployment"});
   if(op==="relay-node-challenge"){
    if(existing)return reply({ok:true,approval:existing});
    if(approvals.length>=100)return fail("RELAY_ORIGIN_LIMIT");
    const approval={origin,challenge:randomToken(),verified:false};
    await write(e,approvalsKey(t),[...approvals,approval]);return reply({ok:true,approval});
   }
   if(!existing||!await verifyOwnership(existing))return fail("PROXY_DNS_OWNERSHIP_NOT_VERIFIED");
   existing.verified=true;await write(e,approvalsKey(t),approvals);await audit(e,ctx.a,"payment_relay","proxy-origin",{origin,verified:true});return reply({ok:true,approval:existing,note:"Verified. Add the node using approved HTTPS origin."});
  }
  if(op==="relay-save"){
   const profile=await validateProfile(e,t,data);
   // Known providers retain existing provider/license constraints. An unknown
   // provider may be saved for diagnostics, but cannot process payments until
   // a real authorized adapter calls gatewayRelayFetch.
   if(profile.enabled&&profile.provider==="nagad"&&profile.environment==="sandbox")return fail("RELAY_NAGAD_SANDBOX_USES_DEDICATED_HTTP");
   if(profile.enabled&&profile.provider==="bkash"&&!permitsGateway(ctx.policy,"BKASH_TOKENIZED_CHECKOUT"))return fail("RELAY_PROVIDER_POLICY_DENIED");
   const other=profiles.filter(p=>!sameProfile(p,profile));if(other.length>=100)return fail("RELAY_PROFILE_LIMIT");
   await write(e,relayKey(t),[...other,profile]);await write(e,healthKey(t,profile),null);await audit(e,ctx.a,"payment_relay",profile.provider+":"+profile.environment,{origin:profile.origin,enabled:profile.enabled,nodes:profile.nodes,ips:profile.ips});return reply({ok:true,note:"Relay profile saved"});
  }
  if(op==="relay-test"){
   const id=identity(data.provider,data.environment),profile=profiles.find(p=>sameProfile(p,id));if(!profile)return fail("RELAY_SAVE_PROFILE_FIRST");
   let health:RelayHealth;
   try{const x=await probe(e,t,profile,AbortSignal.timeout(26000));health={reachable:true,checkedAt:Date.now(),node:x.p.node_id,ip:x.ip,bind:x.bind,http:x.http,latencyMs:x.latencyMs};}
   catch(err){health={reachable:false,checkedAt:Date.now(),error:err instanceof Error&&/^RELAY_[A-Z0-9_]+$/.test(err.message)?err.message:"RELAY_PROBE_FAILED"};}
   await write(e,healthKey(t,profile),health);return reply({ok:true,health});
  }
  return reply({error:"Unknown relay operation"},404);
 }catch(err){if(err instanceof Response)return err;return reply({ok:false,error:err instanceof Error&&/^(RELAY_|PROXY_|NAGAD_INVALID_PUBLIC_IPV4_POOL)[A-Z0-9_]*$/.test(err.message)?err.message:"RELAY_OPERATION_FAILED"},400);}
}
