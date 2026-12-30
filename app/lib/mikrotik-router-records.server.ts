import {privateAddress} from "./router-tunnel-connection.server";
import {routerConfigStamp} from "./router-connection-evidence.server";
import {inventoryCollectionSql,validCollection,parseCollection,collectionKeyPrefix} from "./mikrotik-collection.server";
import {deviceOverrides} from "./device-visibility.server";
import {hardwareAccess} from "./hardware-permissions.server";
import {hardwareAllowed} from "./hardware-permissions";
import {hasPermission,isSameOrigin,type AuthEnv,type StaffSession} from "./auth.server";
import {featureEnabled} from "./enterprise-controls.server";
import {routerAccess,tenantForWorkspace,unavailable,workspacePolicy} from "./mikrotik-workspace.server";
import {endpointUrl,modesFor,type CascadeEnv} from "./mikrotik-cascade.server";
import {encryptRouterPassword,decryptRouterPassword,routerEndpointHostValid,routerEndpointCredentialScope,routerCredentialEnvelopePresent} from "./mikrotik-credentials.server";
import {validPolicy,transports} from "./mikrotik-workspace";
import {emptyRouter,routerRoles,type EndpointKey,type RouterDraft,type EndpointDraft} from "./mikrotik-router-form";
import {createMikrotikAgentToken,hashMikrotikToken} from "../../workers/lib/mikrotik-agent";

type Env=AuthEnv & CascadeEnv;
type Endpoint=Omit<EndpointDraft,"password"|"community"|"hasSecret">&{cipher:string};
type Endpoints=Partial<Record<EndpointKey,Endpoint>>;
type Inventory={id:number;name:string;branch_id:number|null;pop_id:number|null;host:string;port:number;username:string;password_ciphertext:string;timeout_seconds:number;connection_mode:string};
type Meta={role:RouterDraft["role"];endpoints_json:string;revision:number;created_operation:string|null};
const headers={"Cache-Control":"private, no-store"};
const json=(value:unknown,status=200)=>Response.json(value,{status,headers});
const secure=(k:EndpointKey)=>["api_ssl","cf_direct","direct_rest","tunnel_rest"].includes(k);
const clean=(s:unknown,length:number)=>typeof s==="string"&&s.length<=length&&!/[\u0000-\u001f\u007f]/.test(s);
const own="EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?)";
async function existing(env:Env,tenant:string,id:number){
  const db=env.DB;
  const router=await db.prepare("SELECT id,name,branch_id,pop_id,host,port,username,password_ciphertext,timeout_seconds,connection_mode FROM erp_mikrotik_routers WHERE id=? AND is_active=1 AND "+own)
    .bind(id,tenant).first<Inventory>();
  if(!router)return unavailable(403,"Router outside this installation.");
  const meta=await db.prepare("SELECT role,endpoints_json,revision,created_operation FROM mikrotik_managed_routers WHERE tenant_id=? AND router_id=?").bind(tenant,id).first<Meta>();
  const endpoints:Endpoints=meta?JSON.parse(meta.endpoints_json):{};
  // Read existing canonical direct credentials when adopting an inventory record.
  const legacyMode=["api","direct_api"].includes(router.connection_mode)?"api":["api_ssl","direct_api_ssl","router_agent"].includes(router.connection_mode)?"api_ssl":null;
  if(!meta&&legacyMode&&router.port>0&&routerEndpointHostValid(router.host)&&router.username.trim()&&routerCredentialEnvelopePresent(router.password_ciphertext)){
    const key=legacyMode;
    endpoints[key]={host:router.host,port:String(router.port),username:router.username,cipher:router.password_ciphertext,tlsVerify:key==="api_ssl"};
  }
  if(!meta){for(const mode of await modesFor(db,id)){
    if(mode.mode_key==="outbound_agent"||!mode.endpoint_url)continue;
    const url=new URL(mode.endpoint_url);
    endpoints[mode.mode_key]={host:url.hostname,port:url.port,username:mode.rest_username??router.username,
      cipher:mode.rest_ciphertext??(url.hostname===router.host?router.password_ciphertext:""),tlsVerify:true};
  }}
  const collectionVersion=await db.prepare(`SELECT ${inventoryCollectionSql} AS value FROM erp_mikrotik_routers r WHERE r.id=?`).bind(id).first<string>("value");
  const pref=await workspacePolicy(db,tenant,id);
  return {router,meta,endpoints,pref,collectionVersion};
}
function publicEndpoints(endpoints:Endpoints){
  return Object.fromEntries(Object.entries(endpoints).map(([k,e])=>[k,{host:e.host,port:e.port,username:e.username,tlsVerify:e.tlsVerify,protocol:e.protocol,password:"",community:"",hasSecret:routerCredentialEnvelopePresent(e.cipher)}]));
}
async function persistEndpoints(env:Env,input:RouterDraft,previous:Endpoints,tenant:string,id:number|null,createdOperation:string|null,off:string[]=[]){
  if(!input.endpoints||typeof input.endpoints!=="object"||Array.isArray(input.endpoints))return unavailable(400,"Invalid connection settings.");
  const out={...previous};
  for(const {key,enabled} of input.policy.routes){
    if(key==="outbound_agent"||!enabled||off.includes("mode."+key))continue;
    const v=input.endpoints[key];
    // Open/selectable is not the same as configured. A new mode can await
    // credentials without blocking unrelated configured paths or enrollment.
    if(!v)continue;
    if(!previous[key]&&[v.host,v.port,v.username,v.password,v.community].every(value=>typeof value==="string"&&!value.trim()))continue;
    if(!v||typeof v.host!=="string"||!routerEndpointHostValid(v.host.trim())||!/^\d{1,5}$/.test(String(v.port))||Number(v.port)<1||Number(v.port)>65535)return unavailable(400,"Enter a host and port for "+transports[key]+".");
    const host=v.host.trim().toLowerCase(),port=String(Number(v.port));
    const direct=key==="cf_direct",plain=direct&&v.protocol==="api",publicApi=direct&&v.protocol==="direct_api";
    if(direct&&v.protocol!==undefined&&!publicApi&&v.protocol!=="api"&&v.protocol!=="api_ssl")return unavailable(400,"Select API or API-SSL.");
    if(plain&&!privateAddress(host))return unavailable(400,"Use this router’s private tunnel IP for API, or select API-SSL.");
    if(publicApi&&privateAddress(host))return unavailable(400,"Direct API needs a reachable public address.");
    if(secure(key)&&!publicApi&&!plain&&v.tlsVerify!==true)return unavailable(400,"Certificate verification is required for encrypted transports.");
    if(key!=="snmp"&&(!clean(v.username,128)||!v.username.trim()))return unavailable(400,"Enter a RouterOS username for "+transports[key]+".");
    const username=key==="snmp"?"":v.username.trim(),secret=key==="snmp"?v.community:v.password;
    if(!clean(secret,512))return unavailable(400,"Invalid credential.");
    const old=previous[key],reuse=old&&(!direct||(old.protocol??"api_ssl")===(v.protocol??"api_ssl"))&&old.host.toLowerCase()===host&&old.port===port&&old.username===username;
    if(!secret&&(!reuse||!routerCredentialEnvelopePresent(old.cipher)))return unavailable(400,"A new credential is required for "+transports[key]+".");
    const scope=key==="snmp"?undefined:routerEndpointCredentialScope(tenant,id,createdOperation,publicApi?"cf_public_api":plain?"cf_private_api":key);
    if(!secret){try{await decryptRouterPassword(old!.cipher,env.NID_ENCRYPTION_KEY,scope);}catch{return unavailable(409,"Saved credential is unavailable for this router and transport. Enter it again.");}}
    out[key]={host,port,username,...(direct?{protocol:v.protocol??"api_ssl"}:{}),tlsVerify:secure(key)&&!plain&&!publicApi,cipher:secret?await encryptRouterPassword(secret,env.NID_ENCRYPTION_KEY,scope):old!.cipher};
  }
  return out;
}
async function location(env:Env,staff:StaffSession,input:RouterDraft,edit:boolean){
  const {branch_id:branch,pop_id:pop}=input;
  if([branch,pop].some(v=>v!==null&&(!Number.isSafeInteger(v)||Number(v)<1)))return unavailable(400,"Invalid location.");
  const access=await hardwareAccess(env.DB,staff);
  if(!hardwareAllowed(access,edit?"mikrotik.edit":"mikrotik.add",branch,pop))return unavailable(403,"No management access to this location.");
  if(!access.head&&!await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND (pop_id IS NULL OR pop_id IS ?) AND access_level IN ('write','full') UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=? AND pop_id=? AND ? IS NULL LIMIT 1")
    .bind(staff.staffId,branch,pop,staff.staffId,pop,branch).first())return unavailable(403,"Location requires write access.");
  if(branch!==null&&!await env.DB.prepare("SELECT 1 FROM branches WHERE id=? AND status='active'").bind(branch).first())return unavailable(400,"Branch unavailable.");
  if(pop!==null&&!await env.DB.prepare("SELECT 1 FROM pops WHERE id=? AND branch_id IS ? AND status='active'").bind(pop,branch).first())return unavailable(400,"POP unavailable in this branch.");
}
export async function readRouterEnrollment(env:Env,tenant:string,id:number){
  const row=await env.DB.prepare(`SELECT e.ciphertext,e.telemetry_id,a.token_hash agent_hash,c.token_hash monitor_hash FROM mikrotik_router_enrollment e
    JOIN mikrotik_router_agent_tokens a ON a.router_id=e.router_id AND a.is_active=1
    JOIN network_ingest_routers n ON n.id=e.telemetry_id AND n.mikrotik_router_id=e.router_id AND n.is_active=1
    JOIN network_ingest_credentials c ON c.router_id=n.id WHERE e.tenant_id=? AND e.router_id=?`).bind(tenant,id).first<{ciphertext:string;telemetry_id:number;agent_hash:string;monitor_hash:string}>();
  if(!row)return null;
  const pair=JSON.parse(await decryptRouterPassword(row.ciphertext,env.NID_ENCRYPTION_KEY));
  if(await hashMikrotikToken(pair.agent)!==row.agent_hash||await hashMikrotikToken(pair.monitor)!==row.monitor_hash)return null;
  return {agent:pair.agent,monitor:pair.monitor,telemetryId:row.telemetry_id};
}
export async function routerRecord(request:Request,env:Env,staff:StaffSession,id:number|null,installer=false):Promise<Response>{
 try{
  if(!await featureEnabled(env,"mikrotik_workspace"))return unavailable(404,"Unavailable.");
  if(!hasPermission(staff,"network.mikrotik.manage"))return unavailable(403,"Router management permission required.");
  if(request.method!=="GET"&&!isSameOrigin(request))return unavailable(403,"Same-origin request required.");
  const tenant=await tenantForWorkspace(env),db=env.DB;
  const off=await deviceOverrides(db,tenant,staff.role),action=installer?"installer":id===null?"add":"edit";
  if(off.includes("family.mikrotik")||off.includes("tab.setup")||off.includes("action."+action)||installer&&off.includes("mode.outbound_agent"))return unavailable(403,"Action disabled.");
  if(id!==null)await routerAccess(env,staff,id,true);
  const prev=id!==null?await existing(env,tenant,id):null;
  if(installer){
    if(request.method!=="POST"||!id||!prev?.pref.policy.routes.some(r=>r.key==="outbound_agent"&&r.enabled))return unavailable(403,"Installer unavailable.");
    const tokens=await readRouterEnrollment(env,tenant,id);if(!tokens)return unavailable(409,"This router uses its existing installer credentials.");
    await db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) VALUES(?,'router.installer.read','network','router',?)").bind(staff.staffId,String(id)).run();
    return json(tokens);
  }
  if(request.method==="GET"&&prev){const r=prev.router;return json({...emptyRouter(),collection:parseCollection(prev.collectionVersion),collectionVersion:prev.collectionVersion,name:r.name,role:prev.meta?.role??(r.pop_id?"POP":r.branch_id?"Branch":"Core"),
    branch_id:r.branch_id,pop_id:r.pop_id,revision:prev.meta?.revision??0,policyRevision:prev.pref.revision,timeout:r.timeout_seconds,policy:prev.pref.policy,endpoints:Object.fromEntries(Object.entries(publicEndpoints(prev.endpoints)).filter(([k])=>!off.includes("mode."+k)))});}
  if(request.method!==(id===null?"POST":"PATCH"))return unavailable(405,"Method unavailable.");
  const input=await request.json().catch(()=>null) as RouterDraft&{tenant_id?:unknown;requestId?:string};
  if(!input||Object.hasOwn(input,"tenant_id")||!clean(input.name,80)||!input.name.trim()||!routerRoles.includes(input.role)||!validPolicy(input.policy)||!input.policy.routes.some(r=>r.enabled)||
    !Number.isSafeInteger(input.revision)||input.revision<0||!Number.isSafeInteger(input.policyRevision)||input.policyRevision<0||
    !Number.isSafeInteger(input.timeout)||input.timeout!<1||input.timeout!>300||!input.requestId||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(input.requestId))return unavailable(400,"Check router name, role, connection modes, timeout and settings.");
  const hasCollection=Object.hasOwn(input,"collection");
  if(hasCollection&&(!validCollection(input.collection)||!(input.collectionVersion===null||typeof input.collectionVersion==="string")))return unavailable(400,"Invalid monitoring settings.");
  if(input.role==="Branch"&&input.branch_id===null||input.role==="POP"&&input.pop_id===null)return unavailable(400,"Select the location for this router role.");
  if(prev?.pref.policy.routes.some(r=>r.key==="cf_direct"&&r.enabled)&&!input.policy.routes.some(r=>r.key==="cf_direct"))
    return unavailable(409,"Reload the router settings before saving.");
  for(const route of input.policy.routes.filter(m=>off.includes("mode."+m.key))){
    const old=prev?.pref.policy.routes.find(r=>r.key===route.key)?.enabled??false;
    if(route.enabled!==old||route.key!=="outbound_agent"&&input.endpoints?.[route.key])return unavailable(403,"Transport disabled.");
  }
  await location(env,staff,input,id!==null);
  if(id===null){const commercialBlock=(env as typeof env&{JOSLINK_COMMERCIAL_PROVISIONING?:string}).JOSLINK_COMMERCIAL_PROVISIONING==="true"?await import("./joslink-commercial-provisioning.server").then(m=>m.requireJoslinkProvisioning(env,request)):null;if(commercialBlock)return commercialBlock;}
  const previous=prev?.router;
  if(previous&&(previous.branch_id!==input.branch_id||previous.pop_id!==input.pop_id)){
    if(!(await hardwareAccess(db,staff)).head)return unavailable(403,"Main ISP permission required to move a router.");
    if(await db.prepare(`SELECT 1 FROM customers c LEFT JOIN packages p ON p.id=c.package_id
      WHERE coalesce(c.mikrotik_router_id,p.mikrotik_router_id)=? AND c.archived_at IS NULL AND (c.branch_id IS NOT ? OR (? IS NOT NULL AND c.pop_id IS NOT ?))
      UNION ALL SELECT 1 FROM mikrotik_agent_commands WHERE router_id=? AND status IN ('pending','claimed') LIMIT 1`).bind(id,input.branch_id,input.pop_id,input.pop_id,id).first())return unavailable(409,"Resolve assigned clients and queued tasks before moving this router.");
  }
  const name=input.name.trim(),op=crypto.randomUUID(),requestId=input.requestId;
  const routes=await persistEndpoints(env,input,prev?.endpoints??{},tenant,id,prev?.meta?.created_operation??(id===null?requestId:null),off);
  const ssl=routes.api_ssl,host=ssl?.host??previous?.host??crypto.randomUUID(),port=ssl?Number(ssl.port):previous?.port??0;
  const agent=input.policy.routes.some(r=>r.key==="outbound_agent"&&r.enabled),connection=agent?"router_agent":previous?.connection_mode==="router_agent"?"api_ssl":previous?.connection_mode??"api_ssl";
  const ref="(SELECT router_id FROM mikrotik_managed_routers WHERE tenant_id=? AND last_operation=?)";
  const b=[tenant,op],statements:D1PreparedStatement[]=[],clock=await routerConfigStamp(db);
  if(id===null){
    if(input.revision||input.policyRevision)return unavailable(409,"Invalid new router revision.");
    statements.push(db.prepare(`INSERT INTO erp_mikrotik_routers(name,host,port,username,password_ciphertext,connection_mode,timeout_seconds,branch_id,pop_id${clock.column})
      SELECT ?,?,?,?,?,?,?,?,?${clock.value} WHERE ${own} AND NOT EXISTS(SELECT 1 FROM erp_mikrotik_routers WHERE lower(trim(name))=lower(?))
      AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers WHERE tenant_id=? AND created_operation=?)`)
      .bind(name,host,port,ssl?.username??"",ssl?.cipher??"",connection,input.timeout,input.branch_id,input.pop_id,tenant,name,tenant,requestId),
      db.prepare("INSERT INTO mikrotik_managed_routers(tenant_id,router_id,role,endpoints_json,revision,last_operation,created_operation) SELECT ?,last_insert_rowid(),?,?,1,?,? WHERE changes()=1")
      .bind(tenant,input.role,JSON.stringify(routes),op,requestId));
  }else{
    statements.push(db.prepare(`INSERT INTO mikrotik_managed_routers(tenant_id,router_id,role,endpoints_json,revision,last_operation)
     SELECT ?,?,?,?,1,? WHERE ${own} AND EXISTS(SELECT 1 FROM erp_mikrotik_routers WHERE id=? AND is_active=1 AND branch_id IS ? AND pop_id IS ?)
     AND NOT EXISTS(SELECT 1 FROM erp_mikrotik_routers WHERE id<>? AND lower(trim(name))=lower(?))
     AND (?=0 OR (SELECT ${inventoryCollectionSql} FROM erp_mikrotik_routers r WHERE r.id=?) IS ?)
     AND coalesce((SELECT revision FROM mikrotik_sync_policy WHERE tenant_id=? AND router_id=?),0)=?
     AND coalesce((SELECT revision FROM mikrotik_managed_routers WHERE tenant_id=? AND router_id=?),0)=?
     ON CONFLICT(tenant_id,router_id) DO UPDATE SET role=excluded.role,endpoints_json=excluded.endpoints_json,last_operation=excluded.last_operation,revision=revision+1`)
      .bind(tenant,id,input.role,JSON.stringify(routes),op,tenant,id,previous!.branch_id,previous!.pop_id,id,name,Number(hasCollection),id,input.collectionVersion??null,tenant,id,input.policyRevision,tenant,id,input.revision),
      db.prepare(`UPDATE erp_mikrotik_routers SET name=?,host=?,port=?,username=?,password_ciphertext=?,connection_mode=?,timeout_seconds=?,branch_id=?,pop_id=?,updated_at=datetime('now')${clock.update} WHERE id=${ref}`)
      .bind(name,host,port,ssl?.username??previous!.username,ssl?.cipher??previous!.password_ciphertext,connection,input.timeout,input.branch_id,input.pop_id,...b));
  }
  statements.push(db.prepare(`INSERT INTO mikrotik_sync_policy(tenant_id,router_id,config_json,revision) SELECT tenant_id,router_id,?,1 FROM mikrotik_managed_routers WHERE tenant_id=? AND last_operation=?
    ON CONFLICT(tenant_id,router_id) DO UPDATE SET revision=revision+1,config_json=excluded.config_json`).bind(JSON.stringify(input.policy),...b));
  if(hasCollection){
    statements.push(db.prepare(`INSERT INTO settings(key,value) SELECT ?||router_id,? FROM mikrotik_managed_routers WHERE tenant_id=? AND last_operation=?
      ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP`).bind(collectionKeyPrefix+"inventory.",JSON.stringify(input.collection),...b));
  }
  const mapped=input.policy.routes.filter(r=>["direct_rest","tunnel_rest","outbound_agent"].includes(r.key));
  for(const [i,m] of mapped.entries()){
    const endpoint=m.key==="outbound_agent"?null:routes[m.key as EndpointKey],url=endpoint?endpointUrl("https://"+(endpoint.host.includes(":")&&!endpoint.host.startsWith("[")?"["+endpoint.host+"]":endpoint.host)+":"+endpoint.port+"/rest"):null;
    statements.push(db.prepare(`INSERT INTO mikrotik_router_connection_modes(router_id,mode_key,enabled,priority,endpoint_url,rest_username,rest_ciphertext)
      SELECT router_id,?,?,?,?,?,? FROM mikrotik_managed_routers WHERE tenant_id=? AND last_operation=? ON CONFLICT(router_id,mode_key) DO UPDATE SET
      enabled=excluded.enabled,priority=excluded.priority,endpoint_url=coalesce(excluded.endpoint_url,endpoint_url),rest_username=coalesce(excluded.rest_username,rest_username),
      rest_ciphertext=coalesce(excluded.rest_ciphertext,rest_ciphertext),
      updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
      health_status=CASE WHEN enabled<>excluded.enabled OR endpoint_url IS NOT coalesce(excluded.endpoint_url,endpoint_url) OR rest_username IS NOT coalesce(excluded.rest_username,rest_username) OR rest_ciphertext IS NOT coalesce(excluded.rest_ciphertext,rest_ciphertext) THEN 'not_tested' ELSE health_status END,
      is_active_route=CASE WHEN enabled<>excluded.enabled OR endpoint_url IS NOT coalesce(excluded.endpoint_url,endpoint_url) OR rest_username IS NOT coalesce(excluded.rest_username,rest_username) OR rest_ciphertext IS NOT coalesce(excluded.rest_ciphertext,rest_ciphertext) THEN 0 ELSE is_active_route END,
      last_checked_at=CASE WHEN enabled<>excluded.enabled OR endpoint_url IS NOT coalesce(excluded.endpoint_url,endpoint_url) OR rest_username IS NOT coalesce(excluded.rest_username,rest_username) OR rest_ciphertext IS NOT coalesce(excluded.rest_ciphertext,rest_ciphertext) THEN NULL ELSE last_checked_at END,
      latency_ms=CASE WHEN enabled<>excluded.enabled OR endpoint_url IS NOT coalesce(excluded.endpoint_url,endpoint_url) OR rest_username IS NOT coalesce(excluded.rest_username,rest_username) OR rest_ciphertext IS NOT coalesce(excluded.rest_ciphertext,rest_ciphertext) THEN NULL ELSE latency_ms END,
      last_error=CASE WHEN enabled<>excluded.enabled OR endpoint_url IS NOT coalesce(excluded.endpoint_url,endpoint_url) OR rest_username IS NOT coalesce(excluded.rest_username,rest_username) OR rest_ciphertext IS NOT coalesce(excluded.rest_ciphertext,rest_ciphertext) THEN NULL ELSE last_error END`)
      .bind(m.key,Number(m.enabled),i+1,url,endpoint?.username??null,endpoint?.cipher??null,...b));
  }
  let issued=false;
  if(agent&&id===null){
    const agentKey=createMikrotikAgentToken(),monitor=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,"0")).join("");
    const [ah,mh,wrapped]=await Promise.all([hashMikrotikToken(agentKey),hashMikrotikToken(monitor),encryptRouterPassword(JSON.stringify({agent:agentKey,monitor}),env.NID_ENCRYPTION_KEY)]);
    statements.push(db.prepare("INSERT INTO network_ingest_routers(name,mikrotik_router_id,created_by) SELECT ?,router_id,? FROM mikrotik_managed_routers WHERE tenant_id=? AND last_operation=?").bind(name,staff.staffId,...b),
      db.prepare(`INSERT INTO network_ingest_credentials(router_id,token_hash,created_by) SELECT id,?,? FROM network_ingest_routers WHERE mikrotik_router_id=${ref}`).bind(mh,staff.staffId,...b),
      db.prepare("INSERT INTO mikrotik_router_agent_tokens(router_id,token_hash,is_active,created_at) SELECT router_id,?,1,datetime('now') FROM mikrotik_managed_routers WHERE tenant_id=? AND last_operation=?").bind(ah,...b),
      db.prepare(`INSERT INTO mikrotik_router_enrollment(tenant_id,router_id,telemetry_id,ciphertext) SELECT ?,mikrotik_router_id,id,? FROM network_ingest_routers WHERE mikrotik_router_id=${ref}`).bind(tenant,wrapped,...b));
    issued=true;
  }
  statements.push(db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) SELECT ?,?,'network','router',router_id FROM mikrotik_managed_routers WHERE tenant_id=? AND last_operation=?")
    .bind(staff.staffId,id?"router.record.update":"router.record.create",...b),db.prepare("SELECT router_id id,revision FROM mikrotik_managed_routers WHERE tenant_id=? AND last_operation=?").bind(...b));
  const results=await db.batch(statements),record=results.at(-1)?.results[0];
  if(!record)return unavailable(409,"Name already exists or settings changed. Refresh the router list.");
  return json({success:true,...record,enrolled:issued},id===null?201:200);
 }catch(e){if(e instanceof Response)return e;const message=String(e);
  if(/UNIQUE constraint failed/i.test(message))return json({error:"A router already uses that name or endpoint."},409);
  return json({error:"Could not save or load this router. Check the installation migrations."},503);}
}
