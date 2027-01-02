import type {StaffSession} from "./auth.server";
import {agentOnline,dispatchLeaseSeconds,dispatchPppoe,modesFor,queueCascade,routerFor,routerOperationFailure,routerTransportTenant,withCustomerDispatch,withRest,type CascadeEnv,type Rest} from "./mikrotik-cascade.server";
import {withNativeApi} from "./mikrotik-native.server";
import {orderedPaths,transports,type SyncPolicy} from "./mikrotik-workspace";
import {routerMaintenance} from "./router-maintenance.server";

export type DirectTransport="api"|"api_ssl"|"cf_direct"|"direct_rest"|"tunnel_rest";
export type DirectSession={session_id:string;proof:string;observed_at:string;transport:DirectTransport};
export type DirectOperations={available:boolean;transport:DirectTransport|null;reason?:string};
type Client={id:number;name:string;control_version?:number;[key:string]:unknown};
type SessionProof={version:1;tenant:string;router:number;customer:number;actor:number;username:string;controlVersion:number;
  transport:DirectTransport;recordId:string;sessionId:string;uptime:number;observedAt:number;expiresAt:number};
const directModes=["api","api_ssl","cf_direct","direct_rest","tunnel_rest"] as const;
const activeFields=".id,name,service,session-id,uptime";
const headers={"Cache-Control":"private, no-store"};
function reject(status:number,error:string):never{throw Response.json({success:false,error},{status,headers});}
const uuid=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const rowId=(v:unknown):v is string=>typeof v==="string"&&/^\*[0-9a-f]+$/i.test(v);
const sessionId=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9:._-]{1,128}$/.test(v);
const encoder=new TextEncoder();
const hex=(bytes:ArrayBuffer)=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");
const base64=(bytes:Uint8Array)=>btoa(Array.from(bytes,b=>String.fromCharCode(b)).join("")).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
function unbase64(value:string){
  if(!/^[A-Za-z0-9_-]+$/.test(value)||value.length%4===1)throw Error("Invalid session proof.");
  const bytes=Uint8Array.from(atob(value.replaceAll("-","+").replaceAll("_","/")+"=".repeat((4-value.length%4)%4)),c=>c.charCodeAt(0));
  // Exact proof identity is required by the existing one-use receipt.
  if(base64(bytes)!==value)throw Error("Invalid session proof.");
  return bytes;
}

// Router API uptime is independently parsed here: the frozen Agent parser is a
// private protocol declaration and must not be exported or changed for API work.
export function directSessionUptime(value:unknown):number|null{
  if(typeof value!=="string"||value.length>80)return null;
  const raw=value.trim(),clock=/^(?:(\d+)w)?(?:(\d+)d)?(?:(\d+):)?(\d+):(\d{2})(?:\.\d+)?$/.exec(raw);
  let seconds:number;
  if(clock){
    if(Number(clock[4])>=60||Number(clock[5])>=60||Number(clock[3]??0)>=24)return null;
    seconds=Number(clock[1]??0)*604800+Number(clock[2]??0)*86400+Number(clock[3]??0)*3600+Number(clock[4])*60+Number(clock[5]);
  }else{
    const parts=/^(?:(\d+)w)?(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d{1,9})?)s)?(?:(\d+)ms)?(?:(\d+)us)?(?:(\d+)ns)?$/.exec(raw);
    if(!parts||!parts.slice(1).some(v=>v!==undefined))return null;
    seconds=Math.floor([604800,86400,3600,60,1,.001,.000001,.000000001].reduce((n,unit,i)=>n+unit*Number(parts[i+1]??0),0));
  }
  return Number.isSafeInteger(seconds)&&seconds>=0&&seconds<=315576000?seconds:null;
}
async function proofKey(env:CascadeEnv){
  if(!env.NID_ENCRYPTION_KEY||!/^[a-f0-9]{64}$/i.test(env.NID_ENCRYPTION_KEY))throw Error("API session signing unavailable.");
  const root=await crypto.subtle.importKey("raw",Uint8Array.from(env.NID_ENCRYPTION_KEY.match(/../g)!,v=>parseInt(v,16)),"HKDF",false,["deriveKey"]);
  return crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:encoder.encode("mikrotik-direct-session:v1"),info:encoder.encode("signed-api-session-proof:v1")},root,{name:"HMAC",hash:"SHA-256",length:256},false,["sign","verify"]);
}
async function sign(env:CascadeEnv,value:SessionProof){
  const body=base64(encoder.encode(JSON.stringify(value)));
  return "mas1."+body+"."+base64(new Uint8Array(await crypto.subtle.sign("HMAC",await proofKey(env),encoder.encode("mas1."+body))));
}
async function decodeProof(env:CascadeEnv,value:unknown):Promise<SessionProof>{
  if(typeof value!=="string"||value.length>3000)reject(400,"Refresh the exact API session before requesting a kick.");
  const parts=(value as string).split(".");
  try{
    if(parts.length!==3||parts[0]!=="mas1"||!await crypto.subtle.verify("HMAC",await proofKey(env),unbase64(parts[2]),encoder.encode("mas1."+parts[1])))throw Error("invalid");
    const p=JSON.parse(new TextDecoder().decode(unbase64(parts[1]))) as SessionProof,now=Date.now();
    if(p.version!==1||!directModes.includes(p.transport)||![p.router,p.customer,p.actor].every(v=>Number.isSafeInteger(v)&&v>0)||
      typeof p.tenant!=="string"||typeof p.username!=="string"||!p.username||p.username.length>255||!rowId(p.recordId)||!sessionId(p.sessionId)||
      !Number.isSafeInteger(p.controlVersion)||p.controlVersion<0||!Number.isSafeInteger(p.uptime)||p.uptime<3||p.uptime>315576000||
      !Number.isSafeInteger(p.observedAt)||!Number.isSafeInteger(p.expiresAt)||p.observedAt>now||p.expiresAt<=now||p.expiresAt-p.observedAt!==120000)throw Error("invalid");
    return p;
  }catch{reject(409,"The exact API session proof expired or changed. Refresh before requesting a kick.");}
}
export async function withDirectTransport<T>(env:CascadeEnv,tenant:string,id:number,transport:DirectTransport,work:(call:Rest)=>Promise<T>,options:{signal?:AbortSignal}={}){
  await routerTransportTenant(env,id,tenant);
  if(transport==="api"||transport==="api_ssl"||transport==="cf_direct")return withNativeApi(env,id,work,{mode:transport,tenantId:tenant,verifyIdentity:true,signal:options.signal});
  const router=await routerFor(env.DB,id,tenant),mode=(await modesFor(env.DB,id,tenant)).find(r=>r.enabled&&r.mode_key===transport);
  if(!router||!mode)throw Error("Configured direct API route unavailable.");
  return withRest(env,router,mode,work,tenant,{verifyIdentity:true,signal:options.signal});
}

/** Read-only capability discovery. This never enrolls identity, writes Agent
 * observations, or treats a configured endpoint as a successful connection. */
export async function directClientSessions(env:CascadeEnv,tenant:string,id:number,policy:SyncPolicy,actorId:number,clients:Client[]){
  const unavailable:DirectOperations={available:false,transport:null,reason:"No enabled API route returned a verified active-session list."};
  if(!policy.push)return {directOperations:{...unavailable,reason:"ERP-to-router sync is off."},rows:clients};
  const router=await routerFor(env.DB,id,tenant);
  if(!router)return {directOperations:unavailable,rows:clients};
  const failures:string[]=[];
  for(const mode of orderedPaths(policy,[...directModes,"outbound_agent"])){
    if(mode==="outbound_agent"){
      if(agentOnline(router.agent_last_seen))return {directOperations:{...unavailable,reason:"The preferred Router Agent handles current operations."},rows:clients};
      continue;
    }
    const transport=mode as DirectTransport;
    try{
      const active=await withDirectTransport(env,tenant,id,transport,async call=>{
        const rows:unknown=await call("/ppp/active?.proplist="+activeFields+"&service=pppoe");
        if(!Array.isArray(rows)||rows.length>50000)throw Error("Invalid active API sessions.");
        return rows as Record<string,unknown>[];
      });
      const observedAt=Date.now(),names=new Map<string,Record<string,unknown>[] >();
      for(const row of active){if(typeof row?.name!=="string"||row.service!=="pppoe")continue;
        const rows=names.get(row.name)??[];rows.push(row);names.set(row.name,rows);}
      const unique=new Map<string,number>();for(const row of clients)unique.set(row.name,(unique.get(row.name)??0)+1);
      const rows=await Promise.all(clients.map(async row=>{
        const matches=names.get(row.name),current=matches?.length===1&&unique.get(row.name)===1?matches[0]:null;
        const uptime=current?directSessionUptime(current.uptime):null;
        if(!current||!rowId(current[".id"])||!sessionId(current["session-id"])||uptime===null||uptime<3)return row;
        const p:SessionProof={version:1,tenant,router:id,customer:row.id,actor:actorId,username:row.name,controlVersion:row.control_version??0,
          transport,recordId:current[".id"],sessionId:current["session-id"],uptime,observedAt,expiresAt:observedAt+120000};
        return {...row,api_session:{session_id:p.sessionId,transport,observed_at:new Date(observedAt).toISOString(),proof:await sign(env,p)} satisfies DirectSession};
      }));
      return {directOperations:{available:true,transport} as DirectOperations,rows};
    }catch(error){
      // Retain safe diagnostics without granting capability or exposing raw
      // trap text; later enabled paths may still satisfy this read-only probe.
      failures.push(`${transports[transport]}: ${routerOperationFailure(error)}`);
    }
  }
  return {directOperations:{...unavailable,reason:failures.length?failures.join("; "):unavailable.reason},rows:clients};
}

/** One audited request for one previously observed session. The signed proof
 * is bound to actor, tenant, router, client, control version and session start.
 * A transport failure after a possible write is never sent to another route. */
export async function kickDirectSession(env:CascadeEnv,tenant:string,id:number,policy:SyncPolicy,actor:StaffSession,head:boolean,input:Record<string,unknown>){
  const proof=await decodeProof(env,input.api_session_proof),customer=Number(input.customer_id),version=Number(input.expected_version);
  if(!policy.push||!policy.routes.some(r=>r.enabled&&r.key===proof.transport))reject(403,"The observed API route is disabled.");
  if(!uuid(input.request_id)||!Number.isSafeInteger(customer)||customer<1||!Number.isSafeInteger(version)||version<0)reject(400,"Invalid API operation identity.");
  if(proof.tenant!==tenant||proof.router!==id||proof.customer!==customer||proof.actor!==actor.staffId||proof.controlVersion!==version)reject(403,"This API session belongs to another request scope.");
  await routerTransportTenant(env,id,tenant);
  return withCustomerDispatch(env.DB,customer,async assertLease=>{
    const subject=await env.DB.prepare(`SELECT trim(c.username) username,coalesce(s.version,0) version FROM customers c
      LEFT JOIN packages p ON p.id=c.package_id JOIN erp_mikrotik_routers r ON r.id=coalesce(c.mikrotik_router_id,p.mikrotik_router_id)
      LEFT JOIN customer_connection_control s ON s.customer_id=c.id
      WHERE c.id=? AND c.archived_at IS NULL AND lower(trim(c.protocol_type))='pppoe' AND r.id=? AND r.is_active=1
      AND (?=1 OR (c.branch_id IS r.branch_id AND (r.pop_id IS NULL OR c.pop_id IS r.pop_id)))
      AND (SELECT count(*) FROM customers same WHERE same.archived_at IS NULL AND lower(trim(same.username))=lower(trim(c.username)))=1`)
      .bind(customer,id,Number(head)).first<{username:string;version:number}>();
    if(!subject||subject.username!==proof.username||subject.version!==version)reject(409,"The client mapping or connection setting changed. Refresh before retrying.");
    const key="mikrotik.direct.operation.v1."+hex(await crypto.subtle.digest("SHA-256",encoder.encode(JSON.stringify([tenant,id,input.request_id]))));
    const fingerprint=hex(await crypto.subtle.digest("SHA-256",encoder.encode(JSON.stringify([tenant,id,customer,actor.staffId,version,input.api_session_proof]))));
    const read=()=>env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key).first<string>("value");
    const previous=await read();
    if(previous){
      let value;try{value=JSON.parse(previous)}catch{reject(409,"Existing API operation is not verifiable.");}
      if(value.fingerprint!==fingerprint)reject(409,"This request identifier is already in use.");
      return Response.json({success:value.outcome==="verified",message:value.outcome==="verified"?"This exact session was already disconnected.":"API outcome remains unconfirmed. Refresh the session before a new request.",transport:proof.transport},{status:value.outcome==="verified"?200:409,headers});
    }
    const pending=JSON.stringify({fingerprint,outcome:"pending",at:new Date().toISOString()});
    const once="mikrotik.direct.session-proof.v1."+hex(await crypto.subtle.digest("SHA-256",encoder.encode(String(input.api_session_proof))));
    const [claim,proofClaim]=await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)").bind(key,pending),
      env.DB.prepare("INSERT OR IGNORE INTO settings(key,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)")
        .bind(once,key,key,pending),
    ]);
    if(!claim.meta.changes||!proofClaim.meta.changes)reject(409,"This API session proof was already used. Refresh the exact session before another request.");
    let mutationStarted=false,phase="transport";
    try{
      await withDirectTransport(env,tenant,id,proof.transport,async call=>{
        const path="/ppp/active?.proplist="+activeFields+"&name="+encodeURIComponent(proof.username)+"&service=pppoe";
        const readSession=async()=>{const rows:unknown=await call(path);if(!Array.isArray(rows))throw Error("Invalid active session readback.");return rows as Record<string,unknown>[];};
        phase="session-read";
        const rows=await readSession(),match=rows.filter(r=>r.name===proof.username&&r.service==="pppoe"&&r["session-id"]===proof.sessionId);
        const live=match.length===1?match[0]:null,uptime=live?directSessionUptime(live.uptime):null;
        const elapsed=Math.floor((Date.now()-proof.observedAt)/1000);
        phase="session-match";
        if(!live||live[".id"]!==proof.recordId||uptime===null||uptime<proof.uptime||Math.abs(uptime-proof.uptime-elapsed)>3||Date.now()>=proof.expiresAt)
          throw Error("The observed PPPoE session changed.");
        phase="lease";
        await assertLease();
        phase="delete";
        mutationStarted=true;
        await call("/ppp/active/"+encodeURIComponent(proof.recordId),"DELETE");
        phase="readback";
        // RouterOS may acknowledge remove before PPP teardown finishes. Only
        // repeat the read: this request can never send another DELETE.
        const confirmationDelays=[100,200,400];
        for(let attempt=0;;attempt++){
          const present=(await readSession()).some(r=>r.name===proof.username&&r.service==="pppoe"&&r["session-id"]===proof.sessionId);
          if(!present)break;
          if(attempt===confirmationDelays.length)throw Error("The session removal was not confirmed.");
          await new Promise<void>(resolve=>setTimeout(resolve,confirmationDelays[attempt]));
        }
      });
      await env.DB.batch([
        env.DB.prepare("UPDATE settings SET value=? WHERE key=? AND value=?").bind(JSON.stringify({fingerprint,outcome:"verified",at:new Date().toISOString()}),key,pending),
        env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'router.api.kick.verified','network','customer',?,?)")
          .bind(actor.staffId,String(customer),JSON.stringify({router_id:id,transport:proof.transport,request_id:input.request_id,session_id:proof.sessionId})),
      ]);
      return Response.json({success:true,message:"Router confirmed the exact PPPoE session was disconnected.",transport:proof.transport},{headers});
    }catch(error){
      const detail=routerOperationFailure(error);
      await env.DB.batch([
        env.DB.prepare("UPDATE settings SET value=? WHERE key=? AND value=?").bind(JSON.stringify({fingerprint,outcome:mutationStarted?"unknown":"rejected",at:new Date().toISOString()}),key,pending),
        env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'router.api.kick.unconfirmed','network','customer',?,?)")
          .bind(actor.staffId,String(customer),JSON.stringify({router_id:id,transport:proof.transport,request_id:input.request_id,mutation_started:mutationStarted,phase,error:detail})),
      ]);
      const outcome=mutationStarted?"API outcome unknown. No fallback or replay was attempted; refresh the session.":"The API route or exact session could not be verified. Run Test Connection and refresh.";
      return Response.json({success:false,phase,transport:proof.transport,error:`${transports[proof.transport]}: ${detail} ${outcome}`},{status:409,headers});
    }
  },await dispatchLeaseSeconds(env,id,{...policy,routes:policy.routes.map(route=>({...route,enabled:route.key===proof.transport&&route.enabled}))}));
}

type SecretSource={username:string;status:string;ciphertext:string|null;profile:string|null;desired_enabled:number|null;
  manual_override:number|null;desired_reason:string|null;control_state:string|null;control_version:number;control_username:string|null;
  control_actor:number|null;pending_agent:number;package_id:number|null;branch_id:number|null;pop_id:number|null};
async function secretSource(env:CascadeEnv,tenant:string,id:number,customer:number,head:boolean){
  return env.DB.prepare(`SELECT trim(c.username) username,c.status,c.pppoe_secret_ciphertext ciphertext,
    coalesce(nullif(trim(c.mikrotik_profile),''),CASE WHEN p.mikrotik_router_id=r.id THEN nullif(trim(p.mikrotik_profile_name),'') END) profile,
    d.desired_enabled,d.manual_override,d.last_error desired_reason,ctrl.desired_state control_state,coalesce(ctrl.version,0) control_version,
    ctrl.requested_pppoe_username control_username,ctrl.requested_by_staff_id control_actor,c.package_id,c.branch_id,c.pop_id,
    EXISTS(SELECT 1 FROM mikrotik_agent_commands q WHERE q.router_id=r.id AND q.customer_id=c.id AND q.status IN ('pending','claimed')) pending_agent
    FROM customers c LEFT JOIN packages p ON p.id=c.package_id
    JOIN erp_mikrotik_routers r ON r.id=coalesce(c.mikrotik_router_id,p.mikrotik_router_id)
    JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=?
    LEFT JOIN customer_connection_control ctrl ON ctrl.customer_id=c.id
    LEFT JOIN customer_mikrotik_service_desired d ON d.customer_id=c.id
    WHERE c.id=? AND c.archived_at IS NULL AND lower(trim(c.protocol_type))='pppoe' AND r.id=? AND r.is_active=1
    AND (?=1 OR (c.branch_id IS r.branch_id AND (r.pop_id IS NULL OR c.pop_id IS r.pop_id)))
    AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>i.tenant_id)
    AND NOT EXISTS(SELECT 1 FROM customers other WHERE other.id<>c.id AND other.archived_at IS NULL AND lower(trim(other.username))=lower(trim(c.username)))`)
    .bind(tenant,customer,id,Number(head)).first<SecretSource>();
}
function secretEnabled(row:SecretSource){
  if(!row.username||row.username.length>255||/[\u0000-\u001f\u007f]/.test(row.username)||row.pending_agent)
    reject(409,"The client username is invalid or an Agent command is still pending.");
  const currentControl=row.control_version>0&&row.control_username===row.username&&["on","off"].includes(String(row.control_state));
  // Scheduled billing OFF retains its existing delivery and eligibility checks.
  // This selected API sync must never turn an old automatic decision into a new write.
  if(currentControl&&row.control_state==="off"&&row.control_actor===null||
    !currentControl&&row.desired_enabled===0&&!row.manual_override)
    reject(409,"An automatic OFF decision requires its existing billing delivery checks. Use the client controls to resolve it before selected API sync.");
  return currentControl?row.control_state==="on":row.desired_enabled===null?row.status.toLowerCase()==="active":row.desired_enabled===1;
}

/** Explicit selected-client provisioning shares the canonical dispatch path.
 * Existing secrets keep their credentials/profile; only missing secrets use
 * the saved encrypted PPPoE password and a router-confirmed profile. */
export async function synchronizeDirectSecrets(env:CascadeEnv,tenant:string,id:number,policy:SyncPolicy,actor:StaffSession,head:boolean,input:Record<string,unknown>){
  if(!policy.push||!policy.routes.some(r=>r.enabled&&directModes.includes(r.key as DirectTransport)))reject(403,"No enabled API sync route.");
  if(!uuid(input.request_id)||!Array.isArray(input.ids)||!input.ids.length||input.ids.length>25||
    !input.ids.every(n=>Number.isSafeInteger(n)&&Number(n)>0))reject(400,"Select up to 25 clients and provide a new sync request identifier.");
  const ids=[...new Set(input.ids as number[])];
  await routerTransportTenant(env,id,tenant);
  const router=await routerFor(env.DB,id,tenant);if(!router)reject(409,"Router unavailable.");
  const routes=await modesFor(env.DB,id,tenant),lease=await dispatchLeaseSeconds(env,id,policy);
  // Reject a foreign or remapped selection before any selected client is sent.
  for(const customer of ids)if(!await secretSource(env,tenant,id,customer,head))reject(409,"A selected client is no longer uniquely assigned to this router and location.");
  const outcomes:{customer_id:number;outcome:string}[]=[];
  for(const customer of ids){
    const result=await withCustomerDispatch(env.DB,customer,async assertLease=>{
      const key="mikrotik.direct.sync.v1."+hex(await crypto.subtle.digest("SHA-256",encoder.encode(JSON.stringify([tenant,id,input.request_id,customer]))));
      const fingerprint=hex(await crypto.subtle.digest("SHA-256",encoder.encode(JSON.stringify([tenant,id,actor.staffId,ids]))));
      const prior=await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key).first<string>("value");
      if(prior){
        let stored:{fingerprint?:string;outcome?:string};try{stored=JSON.parse(prior)}catch{reject(409,"Previous sync receipt is unavailable.");}
        if(stored.fingerprint!==fingerprint)reject(409,"This sync request identifier is already in use.");
        return Response.json({outcome:stored.outcome??"unknown"});
      }
      const source=await secretSource(env,tenant,id,customer,head);if(!source)reject(409,"Client mapping changed.");
      const enabled=secretEnabled(source),snapshot=JSON.stringify(source);
      const pending=JSON.stringify({fingerprint,outcome:"pending",at:new Date().toISOString()});
      if(!(await env.DB.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)").bind(key,pending).run()).meta.changes)
        reject(409,"This sync request is already processing.");
      let outcome:"applied"|"queued"|"failed"="failed";
      try{
        const beforeWrite=async(transport:string)=>{
          await assertLease();
          await routerTransportTenant(env,id,tenant);
          if((await routerMaintenance(env.DB,id)).paused)throw Error("Router maintenance started.");
          const workspace=await import("./mikrotik-workspace.server");
          const access=await workspace.routerAccess(env,actor,id,true);
          if(access.tenant!==tenant||access.access.head!==head)throw Error("Router access changed.");
          const current=(await workspace.workspacePolicy(env.DB,tenant,id)).policy;
          if(!current.push||!current.routes.some(route=>route.key===transport&&route.enabled))throw Error("The selected sync route was disabled.");
          const latest=await secretSource(env,tenant,id,customer,head);
          if(!latest||JSON.stringify(latest)!==snapshot||secretEnabled(latest)!==enabled)throw Error("Client sync source changed.");
        };
        outcome=await dispatchPppoe(env,router,routes,{customerId:customer,username:source.username,enabled,create:false,
          provisionMissing:true,profile:source.profile??undefined,ciphertext:source.ciphertext},()=>queueCascade(env.DB,id,customer),policy,{beforeWrite});
      }catch{/* A failed or ambiguous request is recorded and never replayed automatically. */}
      await env.DB.batch([
        env.DB.prepare("UPDATE settings SET value=? WHERE key=? AND value=?")
          .bind(JSON.stringify({fingerprint,outcome,at:new Date().toISOString()}),key,pending),
        env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'router.api.secret-sync','network','customer',?,?)")
          .bind(actor.staffId,String(customer),JSON.stringify({router_id:id,request_id:input.request_id,outcome,enabled})),
      ]);
      return Response.json({outcome});
    },lease);
    if(!result.ok){outcomes.push({customer_id:customer,outcome:"busy"});continue;}
    outcomes.push({customer_id:customer,outcome:(await result.json() as {outcome:string}).outcome});
  }
  const count=(outcome:string)=>outcomes.filter(row=>row.outcome===outcome).length;
  return Response.json({success:outcomes.every(row=>["applied","queued"].includes(row.outcome)),outcomes,
    message:`${count("applied")} client secrets verified, ${count("queued")} queued through the preferred Agent, ${outcomes.filter(row=>!["applied","queued"].includes(row.outcome)).length} unconfirmed. Existing secret passwords and profiles were preserved.`},{headers});
}

/** Onboarding reuses the same saved transport priority and guarded provisioning
 * as a selected sync. The route supplies fresh staff/form-network authority;
 * this helper owns the customer/router/configuration snapshot and dispatch. */
export async function provisionCreatedPppoeCustomer(env:CascadeEnv,customer:number,actor:StaffSession,authorize:(routerId:number,packageId:number|null)=>Promise<void>){
  const target=await env.DB.prepare(`SELECT r.id FROM customers c LEFT JOIN packages p ON p.id=c.package_id
    JOIN erp_mikrotik_routers r ON r.id=coalesce(c.mikrotik_router_id,p.mikrotik_router_id) AND r.is_active=1
    WHERE c.id=? AND c.archived_at IS NULL AND lower(trim(c.protocol_type))='pppoe'`).bind(customer).first<{id:number}>();
  if(!target)return "skipped";
  const id=target.id,tenant=await routerTransportTenant(env,id);
  const workspace=await import("./mikrotik-workspace.server"),{policy}=await workspace.workspacePolicy(env.DB,tenant,id);
  if(!policy.push)return "failed";
  const router=await routerFor(env.DB,id,tenant);if(!router)return "failed";
  const head=await import("./package-network.server").then(m=>m.headquarters(env.DB,actor));
  let outcome:"applied"|"queued"|"failed"="failed";
  const result=await withCustomerDispatch(env.DB,customer,async assertLease=>{
    const source=await secretSource(env,tenant,id,customer,head);
    if(!source)return Response.json({outcome:"failed"});
    const enabled=secretEnabled(source),snapshot=JSON.stringify(source),savedPolicy=JSON.stringify(policy);
    const beforeWrite=async()=>{
      await assertLease();
      await routerTransportTenant(env,id,tenant);
      await authorize(id,source.package_id);
      if(JSON.stringify((await workspace.workspacePolicy(env.DB,tenant,id)).policy)!==savedPolicy)throw Error("Router policy changed during customer provisioning.");
      const latest=await secretSource(env,tenant,id,customer,head);
      if(!latest||JSON.stringify(latest)!==snapshot||secretEnabled(latest)!==enabled)throw Error("Customer provisioning source changed.");
    };
    const direct=orderedPaths(policy,directModes).length>0;
    if(!direct&&policy.routes.some(route=>route.key==="outbound_agent"&&route.enabled)){
      // Preserve offline Agent onboarding: its current authenticated poll owns
      // delivery and this is only the existing durable pending intent.
      await beforeWrite();
      await env.DB.prepare("INSERT OR IGNORE INTO mikrotik_agent_commands(router_id,customer_id,operation,status) VALUES(?,?,'sync','pending')")
        .bind(id,customer).run();
      return Response.json({outcome:"queued"});
    }
    return Response.json({outcome:await dispatchPppoe(env,router,await modesFor(env.DB,id,tenant),{
      customerId:customer,username:source.username,enabled,create:true,provisionMissing:true,
      profile:source.profile??undefined,ciphertext:source.ciphertext},()=>queueCascade(env.DB,id,customer),policy,{beforeWrite})});
  },await dispatchLeaseSeconds(env,id,policy));
  if(result.ok)outcome=(await result.json() as {outcome:"applied"|"queued"|"failed"}).outcome;
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'router.customer.provision','network','customer',?,?)")
    .bind(actor.staffId,String(customer),JSON.stringify({router_id:id,outcome})).run();
  return outcome;
}
