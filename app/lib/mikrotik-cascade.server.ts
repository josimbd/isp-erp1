import {managedPatch,ownedComment,customerMarker} from "./managed-pppoe-comment.server";
import {orderedPaths,validPolicy,type SyncPolicy} from "./mikrotik-workspace";
import {routerMaintenance} from "./router-maintenance.server";
import { decryptRouterPassword, routerEndpointHostValid, routerEndpointCredentialScope } from "./mikrotik-credentials.server";
import { decryptPppoeSecret } from "./pppoe-secret.server";
import {installationTenant} from "./installation-identity.server";
import type {PaymentPolicyEnv} from "./payment-tenant-policy.server";
import {assertRouterIpBinding} from "./mikrotik-ip-binding";
import {RouterApiCommandError,routerCommandRejectionReason} from "./mikrotik-wire.server";
import {privateGatewayMessages,isPrivateGatewayError} from "./router-tunnel-bridge.server";
import {privateRouterTunnel} from "./router-tunnel-connection.server";

export const modeKeys = ["direct_rest", "tunnel_rest", "outbound_agent"] as const;
export type ModeKey = typeof modeKeys[number];
export type RouteMode = {
  mode_key: ModeKey; enabled: number; priority: number; endpoint_url: string | null;
  rest_username: string | null; rest_ciphertext: string | null; health_status: string;
  updated_at:string; last_checked_at: string | null; last_error: string | null; latency_ms: number | null; is_active_route: number;
};
export type Router = {id:number; name:string; host:string; username:string; password_ciphertext:string;
  connection_mode:string; agent_last_seen:string | null};
export type CascadeEnv = PaymentPolicyEnv & {NID_ENCRYPTION_KEY?:string; PPPOE_ENCRYPTION_KEY?:string};

/** Resolve transport ownership from server configuration before reading secrets.
 * The optional expected identity is a server-resolved context, never a form value. */
export async function routerTransportTenant(env:CascadeEnv,id:number,expected?:string){
  const tenant=await installationTenant(env);
  if(expected!==undefined&&expected!==tenant)throw Error("Router tenant mismatch.");
  if(!Number.isSafeInteger(id)||id<1||!await env.DB.prepare(`SELECT 1 FROM erp_mikrotik_routers r
    JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=? WHERE r.id=? AND r.is_active=1
    AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>i.tenant_id)`)
    .bind(tenant,id).first())throw Error("Router outside this installation.");
  return tenant;
}

export function endpointUrl(value:unknown) {
  if (typeof value !== "string" || value.length > 300) return null;
  try {
    const u = new URL(value);
    if (u.protocol !== "https:" || u.username || u.password || u.hash || u.search ||
        !routerEndpointHostValid(u.hostname) || !/^\/rest\/?$/.test(u.pathname)) return null;
    return u.origin + "/rest";
  } catch { return null; }
}
export function agentOnline(seen:string | null, now=Date.now()) {
  if (!seen) return false;
  const age=now-Date.parse(seen.includes("T") ? seen : seen.replace(" ","T")+"Z");
  return age>=0 && age<=45000;
}
export async function modesFor(db:D1Database,routerId:number,tenant?:string):Promise<RouteMode[]> {
  try {
    const owned=tenant===undefined?"":` AND EXISTS(SELECT 1 FROM erp_mikrotik_routers r JOIN reseller_wallet_installation i
      ON i.singleton=1 AND i.tenant_id=? WHERE r.id=mikrotik_router_connection_modes.router_id AND r.is_active=1
      AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers foreign_owner WHERE foreign_owner.router_id=r.id AND foreign_owner.tenant_id<>i.tenant_id))`;
    return (await db.prepare("SELECT * FROM mikrotik_router_connection_modes WHERE router_id=?"+owned+" ORDER BY priority")
      .bind(routerId,...(tenant===undefined?[]:[tenant])).all<RouteMode>()).results;
  } catch(error) {
    if (/no such table: (?:main\.)?mikrotik_router_connection_modes/i.test(String(error))) return [];
    throw error;
  }
}
export async function routerFor(db:D1Database,id:number,tenant?:string) {
  const owned=tenant===undefined?"":` AND EXISTS(SELECT 1 FROM reseller_wallet_installation i WHERE i.singleton=1 AND i.tenant_id=?)
    AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers foreign_owner WHERE foreign_owner.router_id=r.id AND foreign_owner.tenant_id<>?)`;
  return db.prepare(`SELECT r.id,r.name,r.host,r.username,r.password_ciphertext,r.connection_mode,
    t.last_seen_at AS agent_last_seen FROM erp_mikrotik_routers r LEFT JOIN mikrotik_router_agent_tokens t
    ON t.router_id=r.id AND t.is_active=1 WHERE r.is_active=1 AND r.id=?`+owned).bind(id,...(tenant===undefined?[]:[tenant,tenant])).first<Router>();
}
export function exposedModes(rows:RouteMode[], router:Router) {
  return modeKeys.map((key,index)=>{
    const row=rows.find(r=>r.mode_key===key);
    const agent=key==="outbound_agent";
    const enabled=row?.enabled ?? 1;
    const endpoint=row?.endpoint_url ?? (key==="direct_rest"?endpointUrl("https://"+router.host+"/rest"):null);
    const stale=row?.last_checked_at && Date.now()-Date.parse(row.last_checked_at.includes("T")?row.last_checked_at:row.last_checked_at.replace(" ","T")+"Z")>90000;
    const status=agent ? (agentOnline(router.agent_last_seen)?"connected":"disconnected") : stale?"stale":row?.health_status || "not_tested";
    return {mode_key:key,enabled,priority:row?.priority ?? index+1,endpoint_url:endpoint,health_status:status,
      last_seen_at:agent?router.agent_last_seen:null,last_checked_at:row?.last_checked_at ?? null,
      latency_ms:row?.latency_ms ?? null,last_error:row?.last_error ?? null,
      is_active_route:Number(Boolean(enabled && row?.is_active_route && status==="connected"))};
  });
}
export type Rest = (path:string,method?:string,body?:Record<string,string>)=>Promise<any>;
class RouterRestCommandError extends Error{
  constructor(readonly status:number,readonly reason:RouterApiCommandError["reason"]){super("Router REST HTTP "+status);}
}
async function restRejection(response:Response){
  let reason:RouterApiCommandError["reason"]=response.status===403?"permission":response.status===401?"authentication":"rejected";
  if(response.body){
    const reader=response.body.getReader();let size=0,body="";const decoder=new TextDecoder();
    try{
      for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>2048){await reader.cancel();body="";break;}body+=decoder.decode(part.value,{stream:true});}
      const parsed=JSON.parse(body+decoder.decode()),detail=routerCommandRejectionReason(parsed?.detail??parsed?.message);
      if(detail!=="rejected")reason=detail;
    }catch{/* Status alone remains available when the bounded error body is invalid. */}
    finally{reader.releaseLock();}
  }
  return new RouterRestCommandError(response.status,reason);
}
function restMutation(path:string,method:string,body?:Record<string,string>){
  if(path.includes("?")||path.includes("#")||path.length>2048||body!==undefined&&(!body||typeof body!=="object"||Array.isArray(body)))throw Error("Unsupported router operation.");
  const attrs=Object.entries(body??{});
  if(!attrs.every(([,value])=>typeof value==="string"&&value.length<=512&&!/[\u0000-\u001f\u007f]/.test(value)))throw Error("Unsupported router operation.");
  const pieces=path.split("/");let record:string;try{record=decodeURIComponent(pieces.at(-1)??"")}catch{throw Error("Unsupported router operation.");}
  const base=pieces.slice(0,-1).join("/"),id=/^\*[0-9a-f]+$/i.test(record);
  if(id&&method==="PATCH"&&base==="/ppp/secret"&&managedPatch(body))return;
  if(id&&method==="DELETE"&&["/ppp/secret","/ip/hotspot/user","/ppp/active"].includes(base)&&attrs.length===0)return;
  if(id&&method==="PATCH"&&["/ppp/secret","/ip/hotspot/user"].includes(base)&&attrs.length===1&&["true","false"].includes(body?.disabled??""))return;
  if(path==="/ppp/secret"&&method==="PUT"&&body?.service==="pppoe"&&body.name&&body.name.length<=255&&body.password&&body.profile&&body.profile.length<=128&&
    ["true","false"].includes(body.disabled)&&attrs.every(([key])=>["name","password","service","profile","comment","disabled"].includes(key)))return;
  throw Error("Unsupported router operation.");
}
export async function withRest<T>(env:CascadeEnv,router:Router,mode:RouteMode,work:(call:Rest)=>Promise<T>,expectedTenant?:string,options:{verifyIdentity?:boolean;signal?:AbortSignal}={}) {
  if(options.signal?.aborted)throw Error("Router request cancelled.");
  const tenant=await routerTransportTenant(env,router.id,expectedTenant);
  const freshRouter=await routerFor(env.DB,router.id,tenant);
  if(!freshRouter||freshRouter.host!==router.host||freshRouter.username!==router.username||freshRouter.password_ciphertext!==router.password_ciphertext)
    throw Error("Router credentials changed. Refresh before retrying.");
  if(!["direct_rest","tunnel_rest"].includes(mode.mode_key)||!mode.enabled)throw Error("REST route disabled.");
  const current=(await modesFor(env.DB,router.id,tenant)).find(row=>row.mode_key===mode.mode_key);
  if(!current||!current.enabled||current.endpoint_url!==mode.endpoint_url||current.rest_ciphertext!==mode.rest_ciphertext||
    current.rest_username!==mode.rest_username||current.updated_at!==mode.updated_at)throw Error("REST route changed. Refresh before retrying.");
  const endpoint=endpointUrl(mode.endpoint_url);
  if (!endpoint) throw Error("Invalid REST endpoint");
  const policyRow=await env.DB.prepare("SELECT config_json FROM mikrotik_sync_policy WHERE tenant_id=? AND router_id=?")
    .bind(tenant,router.id).first<{config_json:string}>();
  if(policyRow){
    const policy:unknown=JSON.parse(policyRow.config_json);
    if(!validPolicy(policy)||!policy.routes.some(route=>route.key===mode.mode_key&&route.enabled))throw Error("REST route disabled.");
    assertRouterIpBinding(policy.ipBinding,new URL(endpoint).hostname);
  }
  const useInventory=!mode.rest_ciphertext && endpoint===endpointUrl("https://"+router.host+"/rest");
  if (!useInventory && !mode.rest_ciphertext) throw Error("REST credentials required for this endpoint");
  const managed=await env.DB.prepare("SELECT created_operation FROM mikrotik_managed_routers WHERE tenant_id=? AND router_id=?")
    .bind(tenant,router.id).first<{created_operation:string|null}>();
  const endpointParts=new URL(endpoint),tunnel=await privateRouterTunnel(env,tenant,router.id,endpointParts.hostname,managed?.created_operation??null);
  const secret=await decryptRouterPassword(useInventory?router.password_ciphertext:mode.rest_ciphertext!,env.NID_ENCRYPTION_KEY,
    routerEndpointCredentialScope(tenant,router.id,managed?.created_operation??null,useInventory?"api_ssl":mode.mode_key));
  const username=useInventory?router.username:mode.rest_username;
  const bytes=new TextEncoder().encode(username+":"+secret);
  const headers={Authorization:"Basic "+btoa(Array.from(bytes,b=>String.fromCharCode(b)).join("")),
    Accept:"application/json","Content-Type":"application/json"};
  const setting=await env.DB.prepare("SELECT timeout_seconds FROM erp_mikrotik_routers WHERE id=? AND is_active=1")
    .bind(router.id).first<{timeout_seconds:number}>();
  if(!setting||!Number.isFinite(setting.timeout_seconds)||setting.timeout_seconds<1||setting.timeout_seconds>300)throw Error("Configure a valid router timeout.");
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),setting.timeout_seconds*1000);
  const abort=()=>controller.abort();options.signal?.addEventListener("abort",abort,{once:true});
  if(options.signal?.aborted)abort();
  try {
    const raw:Rest=async(path,method="GET",body)=>{
      if(options.signal?.aborted)throw Error("Router request cancelled.");
      if(typeof path!=="string"||path.length>2048||path.includes("#")||path.split("?").length>2)throw Error("Unsupported router resource.");
      let requestPath=path,requestMethod=method,requestBody=body;
      const [base,query]=path.split("?"),params=new URLSearchParams(query);
      if(new Set(params.keys()).size!==params.size)throw Error("Unsupported router lookup.");
      const ping=base==="/ping",traffic=base==="/interface/monitor-traffic";
      let responseFields:readonly string[]|undefined,maximumRows:number|undefined;
      if(ping||traffic){
        if(method!=="GET"||body!==undefined||params.size!==2)throw Error("Unsupported read-only router probe.");
        if(ping){
          const address=params.get("address"),count=params.get("count");
          if(!address||!routerEndpointHostValid(address)||!count||!/^[1-4]$/.test(count))throw Error("Unsupported read-only router probe.");
          requestBody={address:address.startsWith("[")?address.slice(1,-1):address,count};maximumRows=Number(count)+1;
          responseFields=["sent","received","packet-loss","min-rtt","avg-rtt","max-rtt","time","host","seq","size","ttl","status"];
        }else{
          const name=params.get("interface");
          if(!name||name.length>128||/[\u0000-\u001f\u007f,]/.test(name)||/^(?:all|\*)$/i.test(name)||params.get("once")!=="true")throw Error("Unsupported bounded interface sample.");
          requestBody={interface:name,once:"true"};maximumRows=1;
          responseFields=["name","rx-bits-per-second","tx-bits-per-second","rx-packets-per-second","tx-packets-per-second"];
        }
        await routerTransportTenant(env,router.id,tenant);
        const active=(await modesFor(env.DB,router.id,tenant)).find(row=>row.mode_key===mode.mode_key);
        if(!active||!active.enabled||active.endpoint_url!==mode.endpoint_url||active.rest_ciphertext!==mode.rest_ciphertext||
          active.rest_username!==mode.rest_username||active.updated_at!==mode.updated_at)throw Error("REST route changed. Refresh before retrying.");
        const saved=await env.DB.prepare("SELECT config_json FROM mikrotik_sync_policy WHERE tenant_id=? AND router_id=?")
          .bind(tenant,router.id).first<{config_json:string}>();
        if(saved){
          const policy:unknown=JSON.parse(saved.config_json);
          if(!validPolicy(policy)||!policy.pull||!policy.routes.some(route=>route.key===mode.mode_key&&route.enabled))throw Error("Router collection is off.");
          assertRouterIpBinding(policy.ipBinding,new URL(endpoint).hostname);
        }
        // RouterOS exposes this bounded, read-only API command as HTTP POST.
        // The ERP command remains GET, so it never requires write/push authority.
        requestPath=base;requestMethod="POST";
      }else if(method==="GET"){
        if(body!==undefined)throw Error("Unsupported router lookup.");
        // Share the native adapter's resource/field contract so REST cannot
        // expose script source, passwords or arbitrary RouterOS commands.
        const {routerApiReadFields}=await import("./mikrotik-native.server");
        const allowed=routerApiReadFields[base],fields=(params.get(".proplist")??"").split(",");
        if(!allowed||new Set(fields).size!==fields.length||!fields.every(field=>allowed.includes(field)))throw Error("Unsupported router fields.");
        for(const [key,value] of params){
          if(key===".proplist")continue;
          if(base==="/ip/route"?key!=="dst-address"||value!=="0.0.0.0/0":!["name","service","interface",".id","session-id"].includes(key)||
            !value||value.length>255||/[\u0000-\u001f\u007f]/.test(value))throw Error("Unsupported router lookup.");
        }
        if(base==="/ip/route"&&params.get("dst-address")!=="0.0.0.0/0")throw Error("Default-route lookup requires its bounded destination filter.");
        responseFields=fields;
      }else{
        restMutation(path,method,body);
      }
      let r:Response;
      try {
        r=tunnel?await tunnel.rest(Number(endpointParts.port||443),"/rest"+requestPath,requestMethod,headers.Authorization,requestBody?JSON.stringify(requestBody):null,setting.timeout_seconds*1000,controller.signal):
          await fetch(endpoint+requestPath,{method:requestMethod,headers,body:requestBody?JSON.stringify(requestBody):undefined,redirect:"error",signal:controller.signal});
      } catch(error) {if(isPrivateGatewayError(error))throw error;throw Error(options.signal?.aborted?"Router request cancelled.":controller.signal.aborted?"REST timed out.":"REST endpoint unreachable");}
      if (!r.ok) throw await restRejection(r);
      // A partial active-session list cannot establish an absent subscriber.
      if(method==="GET"&&base==="/ppp/active"&&(r.status!==200||r.headers.has("Content-Range")))
        throw Error("Incomplete PPPoE session response.");
      if (r.status===204 || method==="DELETE")return null;
      if(!r.body)throw Error("Invalid RouterOS response.");
      const reader=r.body.getReader(),decoder=new TextDecoder();let bytes=0,bodyText="";
      try{for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;
        if(bytes>16*1024*1024){await reader.cancel();throw Error("Router REST response exceeds the supported limit.");}
        bodyText+=decoder.decode(part.value,{stream:true});
      }}finally{reader.releaseLock();}
      const parsed:unknown=JSON.parse(bodyText+decoder.decode());
      if(!responseFields)return parsed;
      const records=Array.isArray(parsed)?parsed:[parsed];
      if(maximumRows!==undefined&&records.length>maximumRows)throw Error("Router read-only command response exceeds the supported limit.");
      const filtered=records.map(row=>{
        if(!row||typeof row!=="object"||Array.isArray(row))throw Error("Invalid RouterOS response.");
        return Object.fromEntries(responseFields!.filter(field=>Object.hasOwn(row,field)).map(field=>[field,(row as Record<string,unknown>)[field]]));
      });
      return Array.isArray(parsed)?filtered:filtered[0];
    };
    let identityVerified=false;
    if(options.verifyIdentity){
      const {verifyTransportIdentity}=await import("./mikrotik-transport-identity.server");
      await verifyTransportIdentity(env,tenant,router.id,mode.mode_key,raw);
      identityVerified=true;
    }
    return await work(async(path,method="GET",body)=>{
      if(method!=="GET"){
        restMutation(path,method,body);
        await routerTransportTenant(env,router.id,tenant);
        const latest=(await modesFor(env.DB,router.id,tenant)).find(row=>row.mode_key===mode.mode_key);
        if(!latest||!latest.enabled||latest.endpoint_url!==mode.endpoint_url||latest.rest_ciphertext!==mode.rest_ciphertext||
          latest.rest_username!==mode.rest_username||latest.updated_at!==mode.updated_at)throw Error("REST route changed. Refresh before retrying.");
        const stored=await env.DB.prepare("SELECT config_json FROM mikrotik_sync_policy WHERE tenant_id=? AND router_id=?")
          .bind(tenant,router.id).first<{config_json:string}>();
        if(stored){const policy:unknown=JSON.parse(stored.config_json);
          if(!validPolicy(policy)||!policy.push||!policy.routes.some(route=>route.key===mode.mode_key&&route.enabled))throw Error("REST write route disabled.");
          assertRouterIpBinding(policy.ipBinding,new URL(endpoint).hostname);}
        if(!identityVerified){
          const {verifyTransportIdentity}=await import("./mikrotik-transport-identity.server");
          await verifyTransportIdentity(env,tenant,router.id,mode.mode_key,raw);
          identityVerified=true;
        }
      }
      return raw(path,method,body);
    });
  } finally {clearTimeout(timer);options.signal?.removeEventListener("abort",abort);}
}
/** Safe operator diagnostics, never a raw RouterOS response or credential. */
export function routerOperationFailure(error:unknown) {
  if(error instanceof RouterRestCommandError){
    const reason={permission:"permission denied",authentication:"authentication failed",missing_record:"record or command unavailable",interrupted:"command interrupted",rejected:"command rejected"}[error.reason];
    return `Router REST HTTP ${error.status}: ${reason}.`;
  }
  if(error instanceof RouterApiCommandError){
    const reason={permission:"permission denied",authentication:"authentication failed",missing_record:"record or command unavailable",interrupted:"command interrupted",rejected:"command rejected"}[error.reason];
    return `Router API ${reason}: ${error.operation}${error.category===null?"":` (category ${error.category})`}.`;
  }
  const message=error instanceof Error?error.message:"";
  if(Object.values(privateGatewayMessages).includes(message)||[
    "The private router gateway is not configured.","The private router gateway could not be verified. Check the tunnel connection.",
    "The private router tunnel configuration is invalid.","The private router tunnel is not ready for management.",
    "The private router tunnel changed during the operation.",
  ].includes(message))return message;
  return /^(Router REST HTTP \d{3}|REST timed out\.|REST endpoint unreachable|REST credentials required for this endpoint|Router tenant mismatch\.|Router outside this installation\.|REST route disabled\.|REST route changed\. Refresh before retrying\.|Router credentials changed\. Refresh before retrying\.|Configure a valid router timeout\.|No verified native API endpoint configured\.|API(?:-SSL)? (?:connection failed|timed out)\.|Router (?:connection or permissions changed during the operation|hardware identity does not match the confirmed router|hardware identity could not be verified|API rejected the request|API login was not confirmed|closed the API connection)\.|Ambiguous secret|Invalid secret|Missing provisioning data|Existing account does not match the provisioning request|The provisioning profile is not present on this router|Invalid active sessions|Invalid session|Readback mismatch|PPPoE session changed before disconnect\.|PPPoE sessions remain after disable\.)$/.test(message)
    ?message:"Router did not confirm the requested operation";
}
async function recordHealth(db:D1Database,tenant:string,id:number,mode:RouteMode,started:number,error:string|null,latency:number|null,applied=false) {
  const status=error ? (/unreachable|timed out/.test(error)?"unreachable":"disconnected") : "connected";
  const same=`router_id=? AND mode_key=? AND endpoint_url IS ? AND updated_at=? AND enabled=1
    AND rest_username IS ? AND rest_ciphertext IS ? AND priority=?
    AND (last_checked_at IS NULL OR julianday(last_checked_at)<julianday(?)
      OR (julianday(last_checked_at)=julianday(?) AND ? IS NOT NULL))
    AND EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?)
    AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=mikrotik_router_connection_modes.router_id AND m.tenant_id<>?)`;
  const checkedAt=new Date(started).toISOString().replace("T"," ").slice(0,-1);
  const config=[id,mode.mode_key,mode.endpoint_url,mode.updated_at,mode.rest_username,mode.rest_ciphertext,mode.priority,checkedAt,checkedAt,error,tenant,tenant];
  const update=db.prepare(`UPDATE mikrotik_router_connection_modes SET health_status=?,last_error=?,latency_ms=?,
    last_checked_at=?,is_active_route=CASE WHEN ? THEN 1 WHEN ? IS NOT NULL THEN 0 ELSE is_active_route END WHERE ${same}`)
    .bind(status,error,latency,checkedAt,applied?1:0,error,...config);
  if(applied) await db.batch([db.prepare(`UPDATE mikrotik_router_connection_modes SET is_active_route=0 WHERE router_id=?
      AND EXISTS(SELECT 1 FROM mikrotik_router_connection_modes WHERE ${same})`).bind(id,...config),update]);
  else await update.run();
}
export async function probeModes(env:CascadeEnv,router:Router,rows:RouteMode[],enrollActorId?:number) {
  const tenant=await routerTransportTenant(env,router.id);
  await Promise.all(rows.filter(m=>m.enabled&&m.mode_key!=="outbound_agent").map(async mode=>{
    const start=Date.now();let error:string|null=null;
    try {
      await withRest(env,router,mode,async call=>{
        const result=await call("/system/resource?.proplist=version");
        if(typeof (Array.isArray(result)?result[0]:result)?.version!=="string")throw Error("Invalid RouterOS resource");
        if(enrollActorId!==undefined){
          const {verifyTransportIdentity}=await import("./mikrotik-transport-identity.server");
          await verifyTransportIdentity(env,tenant,router.id,mode.mode_key,call,{enrollActorId});
        }
      });
    } catch(e){error=routerOperationFailure(e);}
    await recordHealth(env.DB,tenant,router.id,mode,start,error,error?null:Date.now()-start);
  }));
}
class AccountConflict extends Error {}
type Subject={customerId:number;username:string;enabled:boolean;create:boolean;provisionMissing?:boolean;profile?:string; ciphertext?:string|null};
async function applyPppoe(call:Rest,subject:Subject,env:CascadeEnv,tenant:string,routerId:number) {
  const marker=customerMarker(subject.customerId);
  const fields="?.proplist=.id,name,service,disabled,profile,comment&name="+encodeURIComponent(subject.username);
  const list=()=>call("/ppp/secret"+fields);
  const initial=await list();
  if(!Array.isArray(initial)||initial.length>1)throw new AccountConflict("Ambiguous secret");
  const existing=initial[0],disabled=subject.enabled?"false":"true",requestedProfile=subject.profile||(subject.provisionMissing?"default":undefined);
  let createdProfile:string|undefined;
  if(existing){
    if(existing.name!==subject.username || !["pppoe","any"].includes(existing.service) || !/^\*[0-9a-f]+$/i.test(existing[".id"]))throw new AccountConflict("Invalid secret");
    if(subject.create && (existing.profile!==requestedProfile || !await ownedComment(env,{tenant,routerId,customerId:subject.customerId,username:subject.username},existing.comment)))throw new AccountConflict("Existing account does not match the provisioning request");
    if(String(existing.disabled)!==disabled)await call("/ppp/secret/"+encodeURIComponent(existing[".id"]),"PATCH",{disabled});
  } else {
    if((!subject.create&&!subject.provisionMissing)||!subject.ciphertext)throw Error("Missing provisioning data");
    const profile=requestedProfile;
    if(!profile)throw Error("Missing provisioning data");
    if(subject.provisionMissing){
      const profiles=await call("/ppp/profile?.proplist=name&name="+encodeURIComponent(profile));
      if(!Array.isArray(profiles)||profiles.length!==1||profiles[0]?.name!==profile)throw new AccountConflict("The provisioning profile is not present on this router");
    }
    const password=await decryptPppoeSecret(subject.ciphertext,env.PPPOE_ENCRYPTION_KEY);
    await call("/ppp/secret","PUT",{name:subject.username,password,service:"pppoe",profile,comment:marker,disabled});
    createdProfile=profile;
  }
  if(!subject.enabled){
    const sessionPath="/ppp/active?.proplist=.id,name,service,session-id&name="+encodeURIComponent(subject.username)+"&service=pppoe";
    const sessions=await call(sessionPath);
    if(!Array.isArray(sessions))throw Error("Invalid active sessions");
    for(const session of sessions){
      if(session.name!==subject.username || session.service!=="pppoe" || !/^\*[0-9a-f]+$/i.test(session[".id"]) ||
        typeof session["session-id"]!=="string" || !/^[A-Za-z0-9:._-]{1,128}$/.test(session["session-id"]))throw Error("Invalid session");
      // The native record ID can be reused. Match its current session identity
      // immediately before remove; never kick a replacement based on a stale row.
      const current=await call(sessionPath+"&.id="+encodeURIComponent(session[".id"]));
      if(!Array.isArray(current)||current.length>1)throw Error("Invalid active sessions");
      if(!current.length)continue;
      if(current[0][".id"]!==session[".id"]||current[0].name!==subject.username||current[0].service!=="pppoe"||
        current[0]["session-id"]!==session["session-id"])throw Error("PPPoE session changed before disconnect.");
      await call("/ppp/active/"+encodeURIComponent(session[".id"]),"DELETE");
    }
    // RouterOS can acknowledge remove before the PPP teardown finishes. Only
    // retry these bounded reads, never the mutation or another transport.
    const delays=[100,200,400];
    for(let attempt=0;;attempt++){
      const remaining=await call(sessionPath);
      if(!Array.isArray(remaining))throw Error("Invalid active sessions");
      if(remaining.length===0)break;
      if(attempt===delays.length)throw Error("PPPoE sessions remain after disable.");
      await new Promise<void>(resolve=>setTimeout(resolve,delays[attempt]));
    }
  }
  const verified=await list();
  if(!Array.isArray(verified)||verified.length!==1||verified[0].name!==subject.username||
     !["pppoe","any"].includes(verified[0].service)||String(verified[0].disabled)!==disabled||
     (subject.create&&verified[0].profile!==requestedProfile)||(createdProfile!==undefined&&verified[0].profile!==createdProfile))throw Error("Readback mismatch");
}
export type PppoeDispatchFailure={transport:string;message:string;mutationStarted:boolean};
export async function dispatchPppoe(env:CascadeEnv,router:Router,rows:RouteMode[],subject:Subject,queue:()=>Promise<boolean>,policy?:SyncPolicy,options:{beforeWrite?:(transport:string)=>Promise<void>;onFailure?:(failure:PppoeDispatchFailure)=>void}={}) {
  if(policy&&!policy.push){options.onFailure?.({transport:"policy",message:"ERP-to-router sync is off.",mutationStarted:false});return "failed";}
  const tenant=await routerTransportTenant(env,router.id);
  const paths=policy?orderedPaths(policy,["direct_rest","tunnel_rest","outbound_agent","api","api_ssl","cf_direct"]):
    [...rows].filter(m=>m.enabled).sort((a,b)=>a.priority-b.priority).map(m=>m.mode_key);
  if((await routerMaintenance(env.DB,router.id)).paused){
    // A pause must never turn an explicitly disabled Agent into a command path.
    // Only an enabled Agent route may retain intent for its later poll cycle.
    if(!paths.includes("outbound_agent")){
      options.onFailure?.({transport:"maintenance",message:"Router is paused for maintenance. No enabled Router Agent route can retain this command.",mutationStarted:false});
      return "failed";
    }
    await options.beforeWrite?.("outbound_agent");
    await dbQueueMaintenance(env.DB,router.id,subject.customerId);
    return "queued";
  }
  if(!paths.length)options.onFailure?.({transport:"policy",message:"No command route is enabled.",mutationStarted:false});
  for(const path of paths){
    const mode=rows.find(m=>m.mode_key===path);
    if(path==="outbound_agent"){
      if(agentOnline(router.agent_last_seen)){
        await options.beforeWrite?.(path);
        if(await queue())return "queued";
      }
      options.onFailure?.({transport:path,message:"Router Agent did not accept this command.",mutationStarted:false});
      continue;
    }
    if(path!=="api"&&path!=="api_ssl"&&path!=="cf_direct"&&!mode?.enabled)continue;
    const start=Date.now();let error:string|null=null,wrote=false,authorizationFailed=false;
    const apply=(call:Rest)=>applyPppoe(async(resource,method,body)=>{
      if(method&&method!=="GET"){
        try{await options.beforeWrite?.(path)}catch(e){authorizationFailed=true;throw e;}
        wrote=true;
      }
      return call(resource,method,body);
    },subject,env,tenant,router.id);
    try{
      if(path==="api"||path==="api_ssl"||path==="cf_direct"){
        const {withNativeApi}=await import("./mikrotik-native.server");
        await withNativeApi(env,router.id,apply,{mode:path,tenantId:tenant,verifyIdentity:true});
      }else await withRest(env,router,mode!,apply,tenant,{verifyIdentity:true});
    }catch(e){if(authorizationFailed)throw e;error=routerOperationFailure(e);options.onFailure?.({transport:path,message:error,mutationStarted:wrote});if(e instanceof AccountConflict)return "failed";}
    if(mode)await recordHealth(env.DB,tenant,router.id,mode,start,error,error?null:Date.now()-start,!error);
    if(!error)return "applied";
    // After a possible write, a different path cannot establish whether it is safe to replay.
    if(wrote)return "failed";
  }
  return "failed";
}

async function dbQueueMaintenance(db:D1Database,routerId:number,customerId:number){
  await db.prepare(`INSERT INTO mikrotik_agent_commands(router_id,customer_id,operation,status)
   SELECT ?,?,'sync','pending' WHERE NOT EXISTS(SELECT 1 FROM mikrotik_agent_commands
   WHERE router_id=? AND customer_id=? AND status IN ('pending','claimed'))
   ON CONFLICT(router_id,customer_id) WHERE status IN ('pending','claimed') DO NOTHING`).bind(routerId,customerId,routerId,customerId).run();
}
export async function queueCascade(db:D1Database,routerId:number,customerId:number) {
  const results=await db.batch([
    db.prepare(`INSERT OR IGNORE INTO mikrotik_agent_commands(router_id,customer_id,operation,status)
      SELECT ?,?,'sync','pending' WHERE EXISTS(SELECT 1 FROM mikrotik_router_agent_tokens WHERE router_id=?
      AND is_active=1 AND last_seen_at>=datetime('now','-45 seconds')) AND NOT EXISTS(SELECT 1 FROM
      mikrotik_agent_commands WHERE router_id=? AND customer_id=? AND status IN ('pending','claimed'))`)
      .bind(routerId,customerId,routerId,routerId,customerId),
    db.prepare("SELECT id FROM mikrotik_agent_commands WHERE router_id=? AND customer_id=? AND status IN ('pending','claimed') LIMIT 1")
      .bind(routerId,customerId)
  ]);
  return results[1].results.length===1;
}
export async function dispatchLeaseSeconds(env:CascadeEnv,id:number,policy:SyncPolicy){
  await routerTransportTenant(env,id);
  const timeout=await env.DB.prepare("SELECT timeout_seconds FROM erp_mikrotik_routers WHERE id=? AND is_active=1")
    .bind(id).first<number>("timeout_seconds");
  if(!Number.isSafeInteger(timeout)||!timeout||timeout<1||timeout>300)throw Error("Configure a valid router timeout.");
  const attempts=orderedPaths(policy,["api","api_ssl","cf_direct","direct_rest","tunnel_rest"]).length;
  return Math.max(60,timeout*attempts+30);
}
export async function withCustomerDispatch(db:D1Database,customerId:number,work:(assertLease:()=>Promise<void>)=>Promise<Response>,leaseSeconds=60) {
  if(!Number.isSafeInteger(leaseSeconds)||leaseSeconds<60||leaseSeconds>3600)throw Error("Invalid dispatch lease.");
  const token=crypto.randomUUID();
  const lock=await db.prepare(`INSERT INTO mikrotik_dispatch_locks(customer_id,token,expires_at) VALUES(?,?,datetime('now',?))
    ON CONFLICT(customer_id) DO UPDATE SET token=excluded.token,expires_at=excluded.expires_at
    WHERE mikrotik_dispatch_locks.expires_at<=datetime('now')`).bind(customerId,token,"+"+leaseSeconds+" seconds").run();
  if(!lock.meta.changes)return Response.json({success:false,error:"A router operation for this customer is in progress"},{status:409});
  const assertLease=async()=>{
    if(!await db.prepare("SELECT 1 FROM mikrotik_dispatch_locks WHERE customer_id=? AND token=? AND expires_at>datetime('now')").bind(customerId,token).first())
      throw Error("The customer operation lease expired or changed.");
  };
  try{return await work(assertLease);}finally{await db.prepare("DELETE FROM mikrotik_dispatch_locks WHERE customer_id=? AND token=?").bind(customerId,token).run();}
}
