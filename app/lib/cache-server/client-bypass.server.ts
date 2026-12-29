import {getStaffSession,hasPermission,type AuthEnv,type StaffSession} from "../auth.server";
import {getClientSession} from "../client-auth.server";
import {cascade} from "../cascade.server";
import {moduleAccess} from "../module-access.server";
import {STAFF_CUSTOMER_SCOPE_SQL} from "../customer-branch-scope.server";
import {cacheInstallation,cacheFail,requireCacheSchema,type CacheInstallation} from "./identity.server";

/** The legacy customer directory is installation-local; never read a tenant ID
 * or a customer ID from a customer request. Staff can identify a customer only
 * under the same Branch/POP predicate used by the customer directory. */
export type BypassState={desired_enabled:boolean;applied_enabled:null;verified:false;state:"PENDING"|"UNKNOWN";revision:number;updated_at:string|null;can_request:boolean;emergency_paused:boolean;};
export type BypassAccess=CacheInstallation&{customerId:number;kind:"STAFF"|"CUSTOMER";staffId:number|null;read:SqlScope;write:SqlScope;canRequest:boolean};
type SqlScope={sql:string;args:(string|number|null)[]};
const positiveId=(raw:unknown)=>typeof raw==="string"&&/^[1-9][0-9]*$/.test(raw)&&Number.isSafeInteger(Number(raw))?Number(raw):null;
const noNewKeys=(actual:Record<string,unknown>,expected:string[])=>Object.keys(actual).every(k=>expected.includes(k));
export function staffCustomerId(request:Request){
 const params=new URL(request.url).searchParams;
 const id=params.getAll("customerId").length===1?positiveId(params.get("customerId")):null;
 if(!id||[...params.keys()].some(key=>key!=="customerId"))throw cacheFail(400,"Valid customer ID required");
 return id;
}
export function parseBypassRequest(input:Record<string,unknown>){
 if(!noNewKeys(input,["enabled","revision"])||typeof input.enabled!=="boolean"||typeof input.revision!=="number"||!Number.isSafeInteger(input.revision)||input.revision<0||input.revision>=Number.MAX_SAFE_INTEGER)throw cacheFail(400,"Boolean enabled and current revision required");
 return {enabled:input.enabled,revision:input.revision};
}
const activeCustomer="c.archived_at IS NULL AND lower(trim(coalesce(c.status,'')))<>'left'";
const clientOwnership={sql:"c.status='active' AND EXISTS(SELECT 1 FROM customer_portal_auth a WHERE a.customer_id=c.id AND a.is_enabled=1)",args:[]};
const unscopedStaff=`NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM staff_branch_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=?)`;
// Require actual write/full branch assignment (or direct POP) as well as the
// shared unambiguous router/customer scope; a legacy read assignment is not
// a bypass-write grant. The same predicate is rechecked on the atomic write.
const scopedWrite=`EXISTS(
 SELECT 1 FROM customers w
 LEFT JOIN packages wp ON wp.id=w.package_id
 JOIN erp_mikrotik_routers wr ON wr.id=COALESCE(NULLIF(w.mikrotik_router_id,0),NULLIF(wp.mikrotik_router_id,0),
  (SELECT d.router_id FROM customer_network_devices d WHERE d.customer_id=w.id AND d.router_id IS NOT NULL AND d.status!='retired' LIMIT 1)) AND wr.is_active=1
 WHERE w.id=c.id AND (EXISTS(SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=? AND s.branch_id IS wr.branch_id AND (s.pop_id IS NULL OR s.pop_id=wr.pop_id) AND s.access_level IN('write','full'))
 OR EXISTS(SELECT 1 FROM staff_direct_pop_scopes s WHERE s.staff_id=? AND s.pop_id=wr.pop_id AND wr.branch_id IS NULL)))`;
export function bypassStaffSql(staff:StaffSession,write:boolean):SqlScope{
 const staffId=staff.staffId;
 return {sql:`EXISTS(SELECT 1 FROM staff WHERE id=? AND role=? AND is_active=1) AND ((?=1 AND ${unscopedStaff}) OR (${STAFF_CUSTOMER_SCOPE_SQL}${write?` AND ${scopedWrite}`:""}))`,
  args:[staffId,staff.role,["admin","super_admin"].includes(staff.role)?1:0,staffId,staffId,staffId,staffId,...(write?[staffId,staffId]:[])]};
}
const available=(scope:CacheInstallation)=>{
 requireCacheSchema(scope);
 if(scope.settings.enabled!==1)throw cacheFail(404,"Cache service unavailable");
};
export async function staffBypassAccess(env:AuthEnv,request:Request,write:boolean):Promise<BypassAccess>{
 const actor=await getStaffSession(env,request);if(!actor)throw cacheFail(401,"Staff login required");
 const installation=await cacheInstallation(env);available(installation);
 const limits=await cascade(env,actor),allow=(key:string)=>hasPermission(actor,key)&&limits.permission(key);
 if(!allow("cache.server.bypass")||!allow("customers.view")||limits.pathLevel("/customers")<1)throw cacheFail(403,"Customer bypass permission required");
 const canRequest=allow("customers.update")&&limits.pathLevel("/customers")>=2&&installation.settings.emergency_paused!==1;
 if(write&&!canRequest)throw cacheFail(403,"Customer update permission required or cache requests paused");
 const customerId=staffCustomerId(request);
 const readScope=bypassStaffSql(actor,false),writeScope=bypassStaffSql(actor,true);
 const access={...installation,customerId,kind:"STAFF" as const,staffId:actor.staffId,read:readScope,write:writeScope,canRequest};
 await requireCustomer(access,write?writeScope:readScope);
 // Assignment may allow viewing but not modifying a customer.
 const allowedWrite=canRequest&&!!await findCustomer(access,writeScope);
 return {...access,canRequest:allowedWrite};
}
export async function clientBypassAccess(env:AuthEnv,request:Request,write:boolean):Promise<BypassAccess>{
 const actor=await getClientSession(env,request);if(!actor)throw cacheFail(401,"Customer login required");
 if(new URL(request.url).search)throw cacheFail(400,"Customer endpoint does not accept query parameters");
 const installation=await cacheInstallation(env);available(installation);
 if(!(await moduleAccess(env)).has("customer_portal"))throw cacheFail(403,"Customer portal unavailable");
 const canRequest=installation.settings.emergency_paused!==1;
 if(write&&!canRequest)throw cacheFail(403,"Cache requests paused");
 const access={...installation,customerId:actor.customerId,kind:"CUSTOMER" as const,staffId:null,read:clientOwnership,write:clientOwnership,canRequest};
 await requireCustomer(access,clientOwnership);return access;
}
async function findCustomer(scope:BypassAccess,policy:SqlScope){
 return scope.db.prepare(`SELECT c.id FROM customers c WHERE c.id=? AND ${activeCustomer} AND ${policy.sql}
  AND EXISTS(SELECT 1 FROM cache_module_settings WHERE isp_id=? AND enabled=1)`)
 .bind(scope.customerId,...policy.args,scope.ispId).first<{id:number}>();
}
async function requireCustomer(scope:BypassAccess,policy:SqlScope){if(!await findCustomer(scope,policy))throw cacheFail(404,"Customer unavailable");}
// Do not invent verified router ACK. Existing RouterOS transports do not
// provide a reviewed cache bypass transaction, ownership proof or ACK receipt.
// Even a legacy/unproven APPLIED value cannot be presented as verified here.
export async function readBypass(scope:BypassAccess):Promise<BypassState>{
 type Row={desired_enabled:number|null;state:string|null;revision:number|null;updated_at:string|null;emergency_paused:number};
 const row=await scope.db.prepare(`SELECT b.desired_enabled,b.state,b.revision,b.updated_at,s.emergency_paused
  FROM customers c JOIN cache_module_settings s ON s.isp_id=? AND s.enabled=1
  LEFT JOIN cache_bypass_clients b ON b.isp_id=s.isp_id AND b.client_id=CAST(c.id AS TEXT)
  WHERE c.id=? AND ${activeCustomer} AND ${scope.read.sql}`)
  .bind(scope.ispId,scope.customerId,...scope.read.args).first<Row>();
 if(!row)throw cacheFail(404,"Customer unavailable");
 return {desired_enabled:row.desired_enabled===1,applied_enabled:null,verified:false,state:row.state==="PENDING"?"PENDING":"UNKNOWN",revision:row.revision??0,updated_at:row.updated_at,can_request:scope.canRequest&&row.emergency_paused!==1,emergency_paused:row.emergency_paused===1};
}
export async function requestBypass(scope:BypassAccess,input:ReturnType<typeof parseBypassRequest>):Promise<BypassState>{
 if(!scope.canRequest)throw cacheFail(403,"Customer update denied or cache requests paused");
 // Creation (revision zero) and updates are compare-and-swap and tenant-scoped.
 // Same desired state returns the same revision, including a retried request.
 // Never copy caller-supplied IP, PPPoE, router, actor, tenant or applied status.
 const result=await scope.db.prepare(`INSERT INTO cache_bypass_clients(isp_id,client_id,desired_enabled,applied_enabled,state,revision,updated_at,actor_staff_id,actor_kind)
  SELECT ?,CAST(c.id AS TEXT),?,NULL,'PENDING',1,CURRENT_TIMESTAMP,?,? FROM customers c
  WHERE c.id=? AND ${activeCustomer} AND ${scope.write.sql}
  AND EXISTS(SELECT 1 FROM cache_module_settings s WHERE s.isp_id=? AND s.enabled=1 AND s.emergency_paused=0)
  AND (?=0 OR EXISTS(SELECT 1 FROM cache_bypass_clients existing WHERE existing.isp_id=? AND existing.client_id=CAST(c.id AS TEXT) AND existing.revision=?))
  ON CONFLICT(isp_id,client_id) DO UPDATE SET desired_enabled=excluded.desired_enabled,applied_enabled=NULL,state='PENDING',
   revision=cache_bypass_clients.revision+1,updated_at=CURRENT_TIMESTAMP,actor_staff_id=excluded.actor_staff_id,actor_kind=excluded.actor_kind
  WHERE cache_bypass_clients.revision=? AND cache_bypass_clients.desired_enabled<>excluded.desired_enabled`)
  .bind(scope.ispId,input.enabled?1:0,scope.staffId,scope.kind,scope.customerId,...scope.write.args,scope.ispId,
    input.revision,scope.ispId,input.revision,input.revision).run();
 if(!result.success)throw cacheFail(503,"Cache bypass request unavailable");
 const current=await readBypass(scope);
 if(!current.can_request)throw cacheFail(409,"Cache request policy changed; refresh");
 await requireCustomer(scope,scope.write);
 if(!current.revision||current.desired_enabled!==input.enabled)throw cacheFail(409,"Cache request changed; refresh and try again");
 return current;
}
