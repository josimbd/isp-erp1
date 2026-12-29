import {isSameOrigin,type AuthEnv,type StaffSession} from "./auth.server";
import {installationTenant} from "./installation-identity.server";
import {customerGraceSql} from "./customer-grace";
import {linkedCustomerRouter,requestConnection} from "./customer-connection.server";
import {routerMaintenance} from "./router-maintenance.server";
import {validPolicy,legacyPolicy,orderedPaths,type SyncPolicy} from "./mikrotik-workspace";
import {modesFor,routerFor,exposedModes,dispatchPppoe,queueCascade,withCustomerDispatch,dispatchLeaseSeconds} from "./mikrotik-cascade.server";
import {readNmsIngestBody} from "./nms-ingest-body.server.mjs";

// These are the existing System API key/event tables. The installation-owned
// settings grant adds isolation without changing the live Agent schema.
const grantPrefix="mikrotik.webhook-key.";
const actions=["sync_customer","set_service","set_profile"] as const;
type Action=typeof actions[number];
type Grant={version:1;tenant_id:string;router_ids:number[];actions:Action[];created_by_staff_id:number};
type Key={id:number;key_hash:string;created_by_staff_id:number;grant_raw:string};
type Receipt={version:1;payload_digest:string;request_id:string;router_id:number;state:"pending"|"queued"|"synced"|"failed";control_version?:number};
const response=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
const fail=(status:number,error:string):never=>{throw response({success:false,error},status);};
const positive=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0;
const nonnegative=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
const bounded=(v:unknown,max:number):v is string=>typeof v==="string"&&v.length>0&&v.length<=max&&v.trim()===v&&!/[\u0000-\u001f\u007f]/.test(v);
const hex=(bytes:Uint8Array)=>Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
const digest=async(text:string)=>hex(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text))));
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==="object"&&!Array.isArray(value);
function parseGrant(raw:unknown):Grant|null{
  if(typeof raw!=="string")return null;
  try{
    const v:unknown=JSON.parse(raw);
    if(!object(v)||Object.keys(v).length!==5||v.version!==1||!bounded(v.tenant_id,80)||!positive(v.created_by_staff_id)||
      !Array.isArray(v.router_ids)||v.router_ids.length<1||v.router_ids.length>100||!v.router_ids.every(positive)||new Set(v.router_ids).size!==v.router_ids.length||
      !Array.isArray(v.actions)||v.actions.length<1||!v.actions.every(a=>actions.includes(a as Action))||new Set(v.actions).size!==v.actions.length)return null;
    return v as Grant;
  }catch{return null;}
}
const actorSql=`EXISTS(SELECT 1 FROM staff actor LEFT JOIN hrm_staff_account_controls ac ON ac.staff_id=actor.id
  WHERE actor.id=? AND actor.is_active=1 AND actor.role IN ('admin','super_admin') AND COALESCE(ac.login_enabled,1)=1)`;
const tenantSql="EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?)";
async function tenantIdentity(env:AuthEnv){
  const tenant=await installationTenant(env);
  if(!await env.DB.prepare("SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?").bind(tenant).first())fail(403,"Installation identity mismatch.");
  return tenant;
}
async function adminActor(db:D1Database,staffId:unknown){
  if(!positive(staffId)||!await db.prepare("SELECT 1 WHERE "+actorSql).bind(staffId).first())fail(403,"An active administrator is required.");
  return staffId as number;
}
async function adminGrant(db:D1Database,id:number,tenant:string){
  const row=await db.prepare(`SELECT k.id,k.key_hash,k.created_by_staff_id,s.value AS grant_raw
    FROM mikrotik_webhook_api_keys k JOIN settings s ON s.key=?||k.id WHERE k.id=?`).bind(grantPrefix,id).first<Key>();
  const grant=parseGrant(row?.grant_raw);
  if(!row||!grant||grant.tenant_id!==tenant||grant.created_by_staff_id!==row.created_by_staff_id)fail(404,"Scoped API key unavailable.");
  return {key:row!,grant:grant!};
}
function unavailable(error:unknown){
  return error instanceof Response?error:response({success:false,error:"System API unavailable. The requested outcome could not be confirmed."},503);
}

/** Administrator-only UI management. Tokens are returned once; only hashes persist. */
export async function handleSystemApiKeyAdmin(request:Request,env:AuthEnv,session:StaffSession):Promise<Response>{
  try{
    if(!["GET","POST"].includes(request.method))fail(405,"Method not allowed.");
    if(request.method==="POST"&&!isSameOrigin(request))fail(403,"Cross-origin request blocked.");
    const tenant=await tenantIdentity(env),actor=await adminActor(env.DB,session?.staffId);
    if(request.method==="GET"){
      const rows=await env.DB.prepare(`SELECT k.id,k.name,k.is_active,k.created_at,k.last_used_at,k.created_by_staff_id,s.value AS grant_raw
        FROM mikrotik_webhook_api_keys k JOIN settings s ON s.key=?||k.id ORDER BY k.id DESC`).bind(grantPrefix).all<{
          id:number;name:string;is_active:number;created_at:string;last_used_at:string|null;created_by_staff_id:number;grant_raw:string;
        }>();
      const keys=rows.results.flatMap(({grant_raw,created_by_staff_id,...row})=>{
        const grant=parseGrant(grant_raw);
        return grant?.tenant_id===tenant&&grant.created_by_staff_id===created_by_staff_id?
          [{...row,router_ids:grant.router_ids,actions:grant.actions,scope_available:true}]:[];
      });
      return response({success:true,keys,endpoint:"/api/integrations/mikrotik/webhook"});
    }
    const form=await request.formData(),action=form.get("action");
    if(action==="revoke"){
      const id=Number(form.get("id"));if(!positive(id))fail(400,"Select a scoped API key.");
      const {key}=await adminGrant(env.DB,id,tenant);
      const result=await env.DB.batch([
        env.DB.prepare(`UPDATE mikrotik_webhook_api_keys SET is_active=0 WHERE id=? AND key_hash=? AND ${tenantSql} AND ${actorSql}
          AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)`).bind(id,key.key_hash,tenant,actor,grantPrefix+id,key.grant_raw),
        env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'mikrotik.system-api.revoke','network','api_key',?,? WHERE changes()=1")
          .bind(actor,String(id),JSON.stringify({tenant_id:tenant,is_active:false})),
      ]);
      if(!result[0].meta.changes)fail(409,"API key authority changed. Reload before retrying.");
      return response({success:true,message:"API key revoked."});
    }
    if(action!=="create")fail(400,"Unsupported API key action.");
    const name=form.get("name");if(!bounded(name,80))fail(400,"Enter an API key name of at most 80 characters.");
    let routerIds:unknown,allowedActions:unknown;
    try{routerIds=JSON.parse(String(form.get("router_ids")));allowedActions=JSON.parse(String(form.get("actions")));}catch{fail(400,"Select allowed routers and API actions.");}
    const grant=parseGrant(JSON.stringify({version:1,tenant_id:tenant,router_ids:routerIds,actions:allowedActions,created_by_staff_id:actor}));
    if(!grant)fail(400,"Select 1–100 unique routers and supported API actions.");
    grant!.router_ids.sort((a,b)=>a-b);grant!.actions.sort();
    const ids=JSON.stringify(grant!.router_ids),raw=JSON.stringify(grant);
    const routerGate=`(SELECT COUNT(*) FROM erp_mikrotik_routers r WHERE r.id IN (SELECT value FROM json_each(?)) AND r.is_active=1
      AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>?))=?`;
    const token="joshook_"+hex(crypto.getRandomValues(new Uint8Array(32))),hash=await digest(token);
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO mikrotik_webhook_api_keys(name,key_hash,is_active,created_by_staff_id)
        SELECT ?,?,1,? WHERE ${tenantSql} AND ${actorSql} AND ${routerGate}`)
        .bind(name,hash,actor,tenant,actor,ids,tenant,grant!.router_ids.length),
      env.DB.prepare(`INSERT INTO settings(key,value) SELECT ?||id,? FROM mikrotik_webhook_api_keys WHERE changes()=1 AND key_hash=?`)
        .bind(grantPrefix,raw,hash),
      env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
        SELECT ?,'mikrotik.system-api.create','network','api_key',CAST(id AS TEXT),? FROM mikrotik_webhook_api_keys WHERE changes()=1 AND key_hash=?`)
        .bind(actor,JSON.stringify({tenant_id:tenant,router_ids:grant!.router_ids,actions:grant!.actions}),hash),
    ]);
    const key=await env.DB.prepare(`SELECT k.id FROM mikrotik_webhook_api_keys k JOIN settings s ON s.key=?||k.id AND s.value=? WHERE k.key_hash=?`)
      .bind(grantPrefix,raw,hash).first<{id:number}>();
    if(!key)fail(403,"Selected routers or administrator authority are unavailable in this installation.");
    return response({success:true,id:key!.id,token,router_ids:grant!.router_ids,actions:grant!.actions,endpoint:"/api/integrations/mikrotik/webhook",message:"Copy this API key now; it will not be shown again."});
  }catch(error){return unavailable(error);}
}

type ApiInput={event_id:string;customer_id:number;action:Action;enabled?:boolean;expected_version?:number;profile_name?:string;expected_profile?:string|null};
function apiInput(value:unknown):ApiInput{
  if(!object(value)||!bounded(value.event_id,120)||!positive(value.customer_id)||!actions.includes(value.action as Action))fail(400,"event_id, numeric customer_id and a supported action are required.");
  const v=value as Record<string,unknown>,action=v.action as Action;
  const fields=["event_id","customer_id","action",...(action==="set_service"?["enabled","expected_version"]:action==="set_profile"?["profile_name","expected_profile"]:[])];
  if(Object.keys(v).some(key=>!fields.includes(key)))fail(400,"Unexpected API fields are not accepted.");
  if(action==="set_service"&&(typeof v.enabled!=="boolean"||!nonnegative(v.expected_version)))fail(400,"set_service requires enabled and the current expected_version.");
  if(action==="set_profile"&&(!bounded(v.profile_name,128)||!(v.expected_profile===null||bounded(v.expected_profile,128))))fail(400,"set_profile requires profile_name and the current expected_profile (or null).");
  return {event_id:v.event_id as string,customer_id:v.customer_id as number,action,
    ...(action==="set_service"?{enabled:v.enabled as boolean,expected_version:v.expected_version as number}:{}),
    ...(action==="set_profile"?{profile_name:v.profile_name as string,expected_profile:v.expected_profile as string|null}:{})};
}
function readReceipt(raw:string|null|undefined):Receipt|null{
  try{const r=JSON.parse(raw??"");return r?.version===1&&typeof r.payload_digest==="string"&&typeof r.request_id==="string"&&["pending","queued","synced","failed"].includes(r.state)?r:null;}catch{return null;}
}
const receiptResponse=(r:Receipt,duplicate:boolean)=>response({success:r.state!=="failed",accepted:true,queued:r.state==="pending"||r.state==="queued",duplicate,
  result:r.state,sync_state:r.state==="queued"?"pending":r.state,router_id:r.router_id,
  ...(r.control_version===undefined?{}:{version:r.control_version}),billing_changed:false,
  ...(r.state==="failed"?{error:"The router did not confirm this accepted request. Read current connection state before sending a new event; this event is never replayed automatically."}:{}),
  message:r.state==="synced"?"The selected router confirmed the requested Internet state.":r.state==="queued"?"Request accepted in the router's existing secure command queue.":
    r.state==="pending"?"Request recorded; router confirmation is pending.":"Request recorded, but router confirmation failed."},r.state==="failed"?502:r.state==="synced"||duplicate?200:202);

/** Authenticated, strictly scoped System API. Service control uses the saved
 * transport order; profile/secret sync uses the existing typed Agent queue. */
export async function handleSystemApiWebhook(request:Request,env:AuthEnv):Promise<Response>{
  try{
    if(request.method!=="POST")fail(405,"Method not allowed.");
    if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get("Content-Type")??""))fail(415,"JSON request body required.");
    const auth=(request.headers.get("Authorization")??"").match(/^Bearer (joshook_[0-9a-f]{64})$/);
    if(!auth)fail(401,"A System API bearer key is required.");
    const tenant=await tenantIdentity(env),keyHash=await digest(auth![1]);
    const key=await env.DB.prepare(`SELECT k.id,k.key_hash,k.created_by_staff_id,s.value AS grant_raw FROM mikrotik_webhook_api_keys k
      JOIN settings s ON s.key=?||k.id WHERE k.key_hash=? AND k.is_active=1`).bind(grantPrefix,keyHash).first<Key>();
    const grant=parseGrant(key?.grant_raw);
    if(!key||!grant||grant.tenant_id!==tenant||grant.created_by_staff_id!==key.created_by_staff_id)fail(401,"API key is revoked or lacks an installation-scoped grant.");
    const actor=await adminActor(env.DB,key!.created_by_staff_id);
    const decoded=await readNmsIngestBody(request,16384);
    if(!decoded.ok)fail(decoded.reason==="too_large"?413:400,decoded.reason==="too_large"?"API body exceeds 16 KiB.":"Malformed JSON.");
    const input=apiInput(decoded.ok?decoded.body:null);
    if(!grant!.actions.includes(input.action))fail(403,"This API key does not allow that action.");
    const mapping=await linkedCustomerRouter(env.DB,input.customer_id);
    if(!mapping||!grant!.router_ids.includes(mapping.router_id))fail(403,"Customer router is outside this API key's scope.");
    const routerId=mapping!.router_id;
    const policy=await env.DB.prepare("SELECT config_json FROM mikrotik_sync_policy WHERE tenant_id=? AND router_id=?").bind(tenant,routerId).first<{config_json:string}>();
    const router=await routerFor(env.DB,routerId,tenant),routes=await modesFor(env.DB,routerId,tenant);
    if(!router)fail(403,"Router unavailable in this installation.");
    let dispatchPolicy:SyncPolicy;
    if(policy){let parsed:unknown;try{parsed=JSON.parse(policy.config_json);}catch{fail(409,"Saved router policy is invalid.");}
      if(!validPolicy(parsed))fail(409,"Saved router policy is invalid.");dispatchPolicy=parsed as SyncPolicy;
    }else dispatchPolicy=legacyPolicy(exposedModes(routes,router!),router!.connection_mode==="direct_api"?"api":["api_ssl","direct_api_ssl"].includes(router!.connection_mode)?"api_ssl":false);
    const execute=async(assertLease:()=>Promise<void>=async()=>{}):Promise<Response>=>{
    const customer=await env.DB.prepare(`SELECT c.id,trim(c.username) AS username,c.mikrotik_profile,c.expire_date,${customerGraceSql} AS grace_until,
        COALESCE(NULLIF(c.mikrotik_router_id,0),NULLIF(p.mikrotik_router_id,0)) AS agent_router_id
      FROM customers c LEFT JOIN packages p ON p.id=c.package_id WHERE c.id=? AND c.archived_at IS NULL
        AND lower(trim(c.protocol_type))='pppoe' AND length(trim(COALESCE(c.username,'')))>0
        AND NOT EXISTS(SELECT 1 FROM customers other WHERE other.id<>c.id AND lower(trim(other.username))=lower(trim(c.username)))`)
      .bind(input.customer_id).first<{id:number;username:string;mikrotik_profile:string|null;expire_date:string|null;grace_until:string|null;agent_router_id:number|null}>();
    if(!customer||customer.agent_router_id!==routerId)fail(409,"PPPoE customer mapping or username is ambiguous.");
    if(await env.DB.prepare("SELECT 1 FROM mikrotik_managed_routers WHERE router_id=? AND tenant_id<>?").bind(routerId,tenant).first())fail(403,"Router belongs to a different installation.");
    const payloadDigest=await digest(JSON.stringify(input));
    const eventId="v1."+await digest(JSON.stringify([tenant,key!.id,input.event_id]));
    const previous=await env.DB.prepare("SELECT result FROM mikrotik_webhook_events WHERE event_id=?").bind(eventId).first<{result:string}>();
    if(previous){const receipt=readReceipt(previous.result);if(!receipt||receipt.payload_digest!==payloadDigest)fail(409,"event_id was already used with a different request.");return receiptResponse(receipt!,true);}
    if(!dispatchPolicy.push||!orderedPaths(dispatchPolicy,["api","api_ssl","cf_direct","direct_rest","tunnel_rest","outbound_agent"]).length)fail(409,"All ERP-to-router command routes are disabled.");
    if(input.action!=="set_service"){
      if(!dispatchPolicy.routes.some(route=>route.key==="outbound_agent"&&route.enabled))fail(409,"Profile and secret synchronization require an enabled Router Agent route.");
      const agent=await env.DB.prepare(`SELECT 1 FROM erp_mikrotik_routers r JOIN mikrotik_router_agent_tokens t ON t.router_id=r.id AND t.is_active=1
        WHERE r.id=? AND r.is_active=1 AND (EXISTS(SELECT 1 FROM mikrotik_router_connection_modes m WHERE m.router_id=r.id AND m.mode_key='outbound_agent' AND m.enabled=1)
          OR (r.connection_mode='router_agent' AND NOT EXISTS(SELECT 1 FROM mikrotik_router_connection_modes m WHERE m.router_id=r.id AND m.mode_key='outbound_agent')))`)
        .bind(routerId).first();
      if(!agent)fail(409,"An enabled enrolled Router Agent is required for profile or secret synchronization.");
    }
    if((await routerMaintenance(env.DB,routerId)).paused)fail(409,"Router maintenance is paused. Resume it before sending API changes.");
    if(input.action==="set_service"&&await env.DB.prepare("SELECT 1 FROM customer_mikrotik_service_desired WHERE customer_id=? AND manual_override=1").bind(input.customer_id).first())fail(409,"A staff manual override is active. Resolve it in the customer controls first.");
    if(input.action==="set_profile"){
      if(customer!.mikrotik_profile!==input.expected_profile)fail(409,"Customer profile changed. Read its current profile before retrying.");
      if(!await env.DB.prepare("SELECT 1 FROM mikrotik_ppp_profiles WHERE router_id=? AND profile_name=?").bind(routerId,input.profile_name!).first())fail(409,"Profile is absent from this router's synchronized profile list.");
    }
    // Revalidate the exact key grant, current administrator, tenant, customer
    // identity, router mapping, pause/route state and policy in the final write.
    // A concurrent revoke/remap/policy change cannot inherit preflight authority.
    const routeSnapshot=JSON.stringify(routes.map(route=>({mode_key:route.mode_key,enabled:route.enabled,priority:route.priority,
      endpoint_url:route.endpoint_url,rest_username:route.rest_username,rest_ciphertext:route.rest_ciphertext,updated_at:route.updated_at})));
    const condition=`${tenantSql} AND ${actorSql}
      AND EXISTS(SELECT 1 FROM mikrotik_webhook_api_keys k JOIN settings s ON s.key=?||k.id
        WHERE k.id=? AND k.key_hash=? AND k.is_active=1 AND k.created_by_staff_id=? AND s.value=?)
      AND EXISTS(SELECT 1 FROM customers c LEFT JOIN packages p ON p.id=c.package_id
        JOIN erp_mikrotik_routers r ON r.id=? AND r.is_active=1
        WHERE c.id=? AND c.archived_at IS NULL AND trim(c.username)=? AND lower(trim(c.protocol_type))='pppoe' AND r.connection_mode=?
          AND COALESCE(NULLIF(c.mikrotik_router_id,0),NULLIF(p.mikrotik_router_id,0))=r.id
          AND NOT EXISTS(SELECT 1 FROM customers other WHERE other.id<>c.id AND lower(trim(other.username))=lower(trim(c.username)))
          AND NOT EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.customer_id=c.id AND d.router_id IS NOT NULL AND d.status!='retired' AND d.router_id<>r.id)
          AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>?)
          AND NOT EXISTS(SELECT 1 FROM router_maintenance_policies mp WHERE mp.tenant_id=? AND mp.router_id=r.id AND mp.paused=1)
          ${input.action!=="set_service"?`AND EXISTS(SELECT 1 FROM mikrotik_router_agent_tokens t WHERE t.router_id=r.id AND t.is_active=1)
          AND (EXISTS(SELECT 1 FROM mikrotik_router_connection_modes m WHERE m.router_id=r.id AND m.mode_key='outbound_agent' AND m.enabled=1)
            OR (r.connection_mode='router_agent' AND NOT EXISTS(SELECT 1 FROM mikrotik_router_connection_modes m WHERE m.router_id=r.id AND m.mode_key='outbound_agent')))`:""}
          ${input.action==="set_service"?`AND NOT EXISTS(SELECT 1 FROM customer_mikrotik_service_desired d WHERE d.customer_id=c.id AND d.manual_override=1)
          ${input.enabled?`AND (substr(COALESCE(c.expire_date,''),1,10)>=date('now','+6 hours') OR COALESCE(${customerGraceSql},'')>=date('now','+6 hours'))`:""}`:""}
          ${input.action==="set_profile"?"AND c.mikrotik_profile IS ? AND EXISTS(SELECT 1 FROM mikrotik_ppp_profiles pp WHERE pp.router_id=r.id AND pp.profile_name=?)":""})
      AND (SELECT COUNT(*) FROM mikrotik_router_connection_modes WHERE router_id=?)=?
      AND NOT EXISTS(SELECT 1 FROM mikrotik_router_connection_modes m WHERE m.router_id=? AND NOT EXISTS(
        SELECT 1 FROM json_each(?) j WHERE j.value->>'mode_key'=m.mode_key AND j.value->>'enabled'=m.enabled AND j.value->>'priority'=m.priority
          AND j.value->>'endpoint_url' IS m.endpoint_url AND j.value->>'rest_username' IS m.rest_username
          AND j.value->>'rest_ciphertext' IS m.rest_ciphertext AND j.value->>'updated_at' IS m.updated_at))
      AND (SELECT config_json FROM mikrotik_sync_policy WHERE tenant_id=? AND router_id=?) IS ?
      AND NOT EXISTS(SELECT 1 FROM mikrotik_webhook_events WHERE event_id=?)`;
    const bindings:(string|number|null)[]=[tenant,actor,grantPrefix,key!.id,keyHash,actor,key!.grant_raw,routerId,input.customer_id,customer!.username,router!.connection_mode,
      tenant,tenant,...(input.action==="set_profile"?[input.expected_profile!,input.profile_name!]:[]),routerId,routes.length,routerId,routeSnapshot,tenant,routerId,policy?.config_json??null,eventId];
    const requestId=crypto.randomUUID();
    const receipt:Receipt={version:1,payload_digest:payloadDigest,request_id:requestId,router_id:routerId,state:input.action==="set_service"?"pending":"queued",
      ...(input.action==="set_service"?{control_version:input.expected_version!+1}:{})};
    const receiptRaw=JSON.stringify(receipt),owned=`EXISTS(SELECT 1 FROM mikrotik_webhook_events WHERE event_id=? AND result=?)`;
    const followup=()=>[
      env.DB.prepare(`INSERT INTO customer_audit_logs(customer_id,action,changes_json) SELECT ?,?,? WHERE ${owned}`)
        .bind(input.customer_id,"mikrotik-system-api-"+input.action,JSON.stringify({source:"system_api",key_id:key!.id,actor_staff_id:actor,router_id:routerId,
          ...(input.action==="set_service"?{desired_state:input.enabled?"on":"off",control_version:receipt.control_version}:{}),
          ...(input.action==="set_profile"?{profile_name:{old_value:input.expected_profile,new_value:input.profile_name}}:{}),billing_changed:false}),eventId,receiptRaw),
      ...(input.action==="set_service"?[]:[env.DB.prepare(`INSERT OR IGNORE INTO mikrotik_agent_commands(router_id,customer_id,operation,status)
        SELECT ?,?,'sync','pending' WHERE ${owned} AND NOT EXISTS(SELECT 1 FROM mikrotik_agent_commands WHERE router_id=? AND customer_id=? AND status IN ('pending','claimed'))`)
        .bind(routerId,input.customer_id,eventId,receiptRaw,routerId,input.customer_id)]),
      env.DB.prepare(`UPDATE mikrotik_webhook_api_keys SET last_used_at=datetime('now') WHERE id=? AND ${owned}`).bind(key!.id,eventId,receiptRaw),
    ];
    const receiptAfterChange=()=>env.DB.prepare(`INSERT OR IGNORE INTO mikrotik_webhook_events(event_id,action,customer_id,result) SELECT ?,?,?,? WHERE changes()=1`)
      .bind(eventId,input.action,input.customer_id,receiptRaw);
    let accepted:boolean;
    if(input.action==="set_service"){
      const result=await requestConnection(env.DB,input.customer_id,input.enabled?"on":"off",actor,input.expected_version!,{
        condition,bindings,afterAccepted:()=>[receiptAfterChange(),...followup()],
      });
      accepted=result.ok;
    }else{
      const initial=input.action==="set_profile"?
        env.DB.prepare(`UPDATE customers SET mikrotik_profile=?,updated_at=datetime('now') WHERE id=? AND mikrotik_profile IS ? AND (${condition})`)
          .bind(input.profile_name!,input.customer_id,input.expected_profile!,...bindings):
        env.DB.prepare(`INSERT OR IGNORE INTO mikrotik_webhook_events(event_id,action,customer_id,result) SELECT ?,?,?,? WHERE ${condition}`)
          .bind(eventId,input.action,input.customer_id,receiptRaw,...bindings);
      const writes=await env.DB.batch([initial,...(input.action==="set_profile"?[receiptAfterChange()]:[]),...followup()]);
      accepted=Number(writes[0].meta.changes)>0;
    }
    if(input.action==="set_service"&&accepted){
      // The same authority is checked immediately before EACH remote mutation
      // and Agent queue write. Failed/uncertain results keep a terminal receipt;
      // duplicate HTTP delivery never invokes another router write.
      const authorization=condition.slice(0,condition.lastIndexOf("AND NOT EXISTS(SELECT 1 FROM mikrotik_webhook_events"));
      const beforeWrite=async()=>{
        await assertLease();
        const current=await env.DB.prepare(`SELECT 1 WHERE ${authorization}
          AND ${owned} AND EXISTS(SELECT 1 FROM customer_connection_control WHERE customer_id=? AND version=?
            AND desired_state=? AND requested_pppoe_username=? AND requested_by_staff_id=?)`)
          .bind(...bindings.slice(0,-1),eventId,receiptRaw,input.customer_id,receipt.control_version!,input.enabled?"on":"off",customer!.username,actor).first();
        if(!current)throw Error("System API authority or current connection intent changed.");
      };
      let outcome:"queued"|"applied"|"failed"="failed";
      try{outcome=await dispatchPppoe(env,router!,routes,{customerId:input.customer_id,username:customer!.username,enabled:input.enabled!,create:false},
        ()=>queueCascade(env.DB,routerId,input.customer_id),dispatchPolicy,{beforeWrite});}catch{/* No ambiguous write is replayed. */}
      const next=outcome==="queued"?"pending":outcome==="applied"?"synced":"failed";
      const completed:Receipt={...receipt,state:outcome==="queued"?"queued":outcome==="applied"?"synced":"failed"};
      const stale:Receipt={...receipt,state:"failed"};
      await env.DB.batch([
        env.DB.prepare(`UPDATE customer_connection_control SET sync_state=?,last_error=?,last_attempt_at=datetime('now'),
          last_synced_at=CASE WHEN ?='synced' THEN datetime('now') ELSE last_synced_at END,
          last_synced_state=CASE WHEN ?='synced' THEN desired_state ELSE last_synced_state END
          WHERE customer_id=? AND version=? AND desired_state=? AND requested_pppoe_username=? AND requested_by_staff_id=?`)
          .bind(next,outcome==="failed"?"No enabled route confirmed this System API request":null,next,next,input.customer_id,receipt.control_version!,input.enabled?"on":"off",customer!.username,actor),
        env.DB.prepare("UPDATE mikrotik_webhook_events SET result=CASE WHEN changes()=1 THEN ? ELSE ? END WHERE event_id=? AND result=?")
          .bind(JSON.stringify(completed),JSON.stringify(stale),eventId,receiptRaw),
      ]);
    }
    const saved=await env.DB.prepare("SELECT result FROM mikrotik_webhook_events WHERE event_id=?").bind(eventId).first<{result:string}>();
    const result=readReceipt(saved?.result);
    if(!result||result.payload_digest!==payloadDigest)fail(409,"Request was not accepted: state, billing, scope or API authority changed. Refresh before retrying.");
    if(!accepted&&result!.request_id===requestId)fail(409,"Request was not accepted.");
    return receiptResponse(result!,result!.request_id!==requestId);
    };
    return await (input.action==="set_service"?withCustomerDispatch(env.DB,input.customer_id,execute,await dispatchLeaseSeconds(env,routerId,dispatchPolicy)):execute());
  }catch(error){return unavailable(error);}
}
