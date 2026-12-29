import {routerTransportTenant,type CascadeEnv,type Rest} from "./mikrotik-cascade.server";

export type RouterTransportIdentity={
  kind:"routerboard"|"software-id"|"system-id";
  value:string;
  identity:string;
  version:string;
  boardName:string|null;
};
type Binding=RouterTransportIdentity&{versionSchema:1;tenantId:string;routerId:number;actorId:number;confirmedAt:string};
const text=(value:unknown,max:number):value is string=>typeof value==="string"&&value.trim()!==""&&value.length<=max&&!/[\u0000-\u001f\u007f]/.test(value);
// CHR System IDs use an opaque, case-sensitive alphabet that includes '+' and
// '/'; do not reject or normalize a valid ID as if it were a RouterBOARD serial.
const serial=(value:unknown):value is string=>typeof value==="string"&&/^[A-Za-z0-9_+/-]{4,64}={0,2}$/.test(value)&&!/^(unknown|none|null|0+)$/i.test(value);
const modes=new Set(["api","api_ssl","cf_direct","direct_rest","tunnel_rest"]);
const own=`EXISTS(SELECT 1 FROM reseller_wallet_installation i JOIN erp_mikrotik_routers r ON r.id=?
  WHERE i.singleton=1 AND i.tenant_id=? AND r.is_active=1
  AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>i.tenant_id))`;
class HardwareIdentityUnavailable extends Error {
  constructor(){super("Router hardware identity could not be verified.");}
}
const unavailable=()=>new HardwareIdentityUnavailable();
const mismatch=()=>new Error("Router hardware identity does not match the confirmed router.");

function one(value:unknown):Record<string,unknown>{
  const rows=Array.isArray(value)?value:[value];
  if(rows.length!==1||!rows[0]||typeof rows[0]!=="object"||Array.isArray(rows[0]))throw new Error("Router identity response is invalid.");
  return rows[0];
}
const metadataRefused=(error:unknown)=>error instanceof Error&&/^(?:Router API rejected the request\.|Router REST HTTP (?:400|403|404))$/.test(error.message);

/** Read identity on this authenticated connection, never from posted form data.
 * RouterBOARD, x86 software ID and CHR system ID are distinct identity kinds. */
export async function readTransportIdentity(call:Rest):Promise<RouterTransportIdentity>{
  const resource=one(await call("/system/resource?.proplist=version,board-name"));
  const identity=one(await call("/system/identity?.proplist=name")).name;
  if(!text(resource.version,80)||!/^\d+\.\d/.test(resource.version)||!text(identity,64))throw new Error("Router identity response is invalid.");
  let boards:unknown;
  try{boards=await call("/system/routerboard?.proplist=serial-number")}catch(error){if(!metadataRefused(error))throw error;boards=null;}
  let kind:RouterTransportIdentity["kind"],value:string;
  if(boards!==null&&!(Array.isArray(boards)&&boards.length===0)){
    const board=one(boards);
    if(serial(board["serial-number"]))return {kind:"routerboard",value:board["serial-number"],identity,version:resource.version,boardName:text(resource["board-name"],80)?resource["board-name"]:null};
  }
  let license:Record<string,unknown>;
  try{const result=await call("/system/license?.proplist=software-id,system-id");
    if(Array.isArray(result)&&result.length===0)throw unavailable();
    license=one(result);
  }catch(error){if(error instanceof HardwareIdentityUnavailable||metadataRefused(error))throw unavailable();throw error;}
  const software=serial(license["software-id"])?license["software-id"]:null;
  const system=serial(license["system-id"])?license["system-id"]:null;
  if(software!==null&&system!==null)throw new Error("Router identity response is ambiguous.");
  if(software===null&&system===null)throw unavailable();
  if(software!==null){kind="software-id";value=software}else{kind="system-id";value=system!}
  return {kind,value,identity,version:resource.version,boardName:text(resource["board-name"],80)?resource["board-name"]:null};
}

async function digest(value:string){
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value))),b=>b.toString(16).padStart(2,"0")).join("");
}
export async function routerTransportIdentityKeys(tenantId:string,routerId:number,identity:Pick<RouterTransportIdentity,"kind"|"value">){
  return {
    router:"mikrotik.transport.identity.v1."+await digest(tenantId)+"."+routerId,
    serial:"mikrotik.transport.identity.serial.v1."+await digest(JSON.stringify([tenantId,identity.kind,identity.value])),
  };
}
function binding(raw:string|undefined,tenantId:string,routerId:number):Binding|null{
  if(!raw)return null;
  try{
    const value=JSON.parse(raw) as Binding;
    return value&&value.versionSchema===1&&value.tenantId===tenantId&&value.routerId===routerId&&
      ["routerboard","software-id","system-id"].includes(value.kind)&&serial(value.value)&&
      text(value.identity,64)&&text(value.version,80)&&Number.isSafeInteger(value.actorId)&&value.actorId>0&&
      typeof value.confirmedAt==="string"&&Number.isFinite(Date.parse(value.confirmedAt))?value:null;
  }catch{return null;}
}

/** Read an already-confirmed binding for a one-time configuration download.
 * This never enrolls, changes or relaxes a router's existing identity. */
export async function readConfirmedRouterIdentity(env:CascadeEnv,tenantId:string,routerId:number):Promise<RouterTransportIdentity|null>{
  await routerTransportTenant(env,routerId,tenantId);
  const key="mikrotik.transport.identity.v1."+await digest(tenantId)+"."+routerId;
  const row=await env.DB.prepare("SELECT value FROM settings WHERE key=? AND "+own).bind(key,routerId,tenantId).first<{value:string}>();
  if(!row)return null;
  const saved=binding(row.value,tenantId,routerId);
  if(!saved)throw unavailable();
  return {kind:saved.kind,value:saved.value,identity:saved.identity,version:saved.version,boardName:saved.boardName};
}

/** Only the server-authorized Test Connection branch may pass enrollActorId.
 * Credentials and tenant/router scope authorize operations without mandatory
 * manual enrollment. Existing hardware bindings add conflict protection; an
 * ordinary read or write never silently enrolls or rebinds a router. */
export async function verifyTransportIdentity(
  env:CascadeEnv,tenantId:string,routerId:number,mode:string,call:Rest,
  options:{enrollActorId?:number}={},
):Promise<RouterTransportIdentity|null>{
  if(!modes.has(mode))throw unavailable();
  await routerTransportTenant(env,routerId,tenantId);
  const routerKey="mikrotik.transport.identity.v1."+await digest(tenantId)+"."+routerId;
  const prior=await env.DB.prepare("SELECT value FROM settings WHERE key=? AND "+own)
    .bind(routerKey,routerId,tenantId).first<{value:string}>();
  // No address, serial enrollment or source-IP allowlist is an authentication
  // prerequisite. The authenticated adapter still requires the exact saved,
  // tenant/router-scoped credential and validates each actual API operation.
  if(!prior&&options.enrollActorId===undefined)return null;
  if(prior&&!binding(prior.value,tenantId,routerId))throw unavailable();
  let observed:RouterTransportIdentity;
  try{observed=await readTransportIdentity(call);}catch(error){
    // Only a typed absence of optional hardware metadata is non-blocking for a
    // first explicit Test Connection. Known bindings and ordinary connection
    // failures never become a successful verification by this fallback.
    if(!prior&&options.enrollActorId!==undefined&&error instanceof HardwareIdentityUnavailable)return null;
    throw error;
  }
  const keys=await routerTransportIdentityKeys(tenantId,routerId,observed);
  const read=()=>env.DB.prepare("SELECT key,value FROM settings WHERE key IN (?,?) AND "+own)
    .bind(keys.router,keys.serial,routerId,tenantId).all<{key:string;value:string}>();
  const expectedReverse=JSON.stringify({versionSchema:1,tenantId,routerId,kind:observed.kind,value:observed.value});
  const check=(rows:{key:string;value:string}[])=>{
    const raw=rows.find(row=>row.key===keys.router)?.value,existing=binding(raw,tenantId,routerId);
    const reverse=rows.find(row=>row.key===keys.serial)?.value;
    if(raw!==undefined&&!existing)throw unavailable();
    if(existing&&(existing.kind!==observed.kind||existing.value!==observed.value))throw mismatch();
    if(reverse!==undefined&&reverse!==expectedReverse)throw mismatch();
    if(existing&&reverse===expectedReverse)return true;
    if(existing||reverse!==undefined)throw unavailable();
    return false;
  };
  if(check((await read()).results))return observed;
  const actorId=options.enrollActorId;
  if(!Number.isSafeInteger(actorId)||!actorId||actorId<1)throw unavailable();
  const value=JSON.stringify({...observed,versionSchema:1,tenantId,routerId,actorId,confirmedAt:new Date().toISOString()});
  // The reverse claim and router binding are one atomic D1 batch. Conflicting
  // concurrent claims cannot leave a second router or a second serial bound.
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO settings(key,value)
      SELECT ?,? WHERE ${own} AND NOT EXISTS(SELECT 1 FROM settings WHERE key=? AND value<>?)`)
      .bind(keys.serial,expectedReverse,routerId,tenantId,keys.router,value),
    env.DB.prepare(`INSERT OR IGNORE INTO settings(key,value)
      SELECT ?,? WHERE ${own} AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)`)
      .bind(keys.router,value,routerId,tenantId,keys.serial,expectedReverse),
    env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
      SELECT ?,'router.transport.identity.confirmed','network','router',?,? WHERE changes()=1`)
      .bind(actorId,String(routerId),JSON.stringify({mode,kind:observed.kind,identity:observed.identity,version:observed.version})),
  ]);
  if(!check((await read()).results))throw unavailable();
  return observed;
}
