import { getStaffSession,hasPermission,isSameOrigin,digestHex,currentStaffPermissions,type AuthEnv,type StaffSession } from "../auth.server";
import { installationTenant } from "../installation-identity.server";
import { moduleAccess } from "../module-access.server";
import { cascade } from "../cascade.server";
import { hardwareAccess } from "../hardware-permissions.server";
import { hardwareAllowed,type HardwareAccess } from "../hardware-permissions";
import { tenantSettingsAdmin } from "../master-settings-access.server";

export const opticalJson=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
export function opticalFail(message:string,status=400):never{throw opticalJson({success:false,error:message},status);}
export type OpticalEnv=AuthEnv;
export type OpticalSettings={enabled:number;auto_sync_enabled:number};
export type OpticalScope={env:OpticalEnv;db:D1Database;tenant:string;actor:StaffSession;access:HardwareAccess;canWrite:boolean;canConfigure:boolean;canCustomers:boolean;settings:OpticalSettings};
export type Place={branch_id:number|null;pop_id:number|null};
export type OpticalDevice=Place&{id:string;name:string;kind:"olt"|"switch";namespace:"legacy"|"inventory";sourceId:string};
const manage="network.nms.topology.manage", view="network.nms.view";
export function cleanText(v:unknown,label:string,max=180,optional=false):string|null{
 if((v===undefined||v===null||v==="")&&optional)return null;
 if(typeof v!=="string"||!v.trim()||v.length>max||/[\p{Cc}\p{Cf}]/u.test(v))opticalFail("Invalid "+label);
 return v.trim();
}
export function positiveInt(v:unknown,label:string,optional=false):number|null{
 if((v===null||v===undefined||v==="")&&optional)return null;
 if((typeof v!=="number"&&typeof v!=="string")||!/^\d+$/.test(String(v))||!Number.isSafeInteger(Number(v))||Number(v)<1)opticalFail("Invalid "+label);
 return Number(v);
}
export function finite(v:unknown,label:string,optional=true):number|null{
 if((v===null||v===undefined||v==="")&&optional)return null;
 if((typeof v!=="number"&&typeof v!=="string")||typeof v==="string"&&!/^-?\d+(?:\.\d+)?$/.test(v)||!Number.isFinite(Number(v)))opticalFail("Invalid "+label);
 return Number(v);
}
export function enumValue<T extends string>(v:unknown,values:readonly T[],label:string):T{
 if(typeof v!=="string"||!values.includes(v as T))opticalFail("Invalid "+label);return v as T;
}
export function uuidRequest(v:unknown):string{
 if(typeof v!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v))opticalFail("Valid request_id UUID required");return v.toLowerCase();
}
export async function opticalBody(req:Request):Promise<Record<string,unknown>>{
 if(req.method!=="POST")opticalFail("Method not allowed",405);
 if(!isSameOrigin(req))opticalFail("Cross-origin request blocked",403);
 if(!/^application\/json(?:\s*;|$)/i.test(req.headers.get("Content-Type")??""))opticalFail("JSON required",415);
 const advertised=req.headers.get("Content-Length");
 if(advertised!==null&&(!/^\d+$/.test(advertised)||Number(advertised)>65536))opticalFail("Request too large",413);
 if(!req.body)opticalFail("JSON required");
 const reader=req.body.getReader(),decoder=new TextDecoder("utf-8",{fatal:true});let size=0,raw="";
 try{for(;;){const r=await reader.read();if(r.done)break;size+=r.value.byteLength;if(size>65536){await reader.cancel();opticalFail("Request too large",413);}raw+=decoder.decode(r.value,{stream:true});}raw+=decoder.decode();}
 catch(e){if(e instanceof Response)throw e;opticalFail("Invalid request encoding");}finally{reader.releaseLock();}
 let body:unknown;try{body=JSON.parse(raw);}catch{opticalFail("Malformed JSON");}
 if(!body||typeof body!=="object"||Array.isArray(body))opticalFail("Invalid request");
 return body as Record<string,unknown>;
}
export async function opticalSettings(env:AuthEnv,tenant:string):Promise<OpticalSettings>{
 return await env.DB.prepare("SELECT enabled,auto_sync_enabled FROM optical_workspace_settings WHERE tenant_id=?").bind(tenant).first<OpticalSettings>().catch(()=>null)??{enabled:0,auto_sync_enabled:0};
}
export async function opticalScope(env:OpticalEnv,req:Request,mode:"read"|"write"|"configure"="read"):Promise<OpticalScope>{
 const actor=await getStaffSession(env,req);if(!actor)opticalFail("Authentication required",401);
 return opticalScopeForActor(env,actor,mode);
}
export async function opticalScopeForActor(env:OpticalEnv,actor:StaffSession,mode:"read"|"write"|"configure"="read"):Promise<OpticalScope>{
 const tenant=await installationTenant(env),[access,rights,modules,settings,admin]=await Promise.all([hardwareAccess(env.DB,actor),cascade(env,actor),moduleAccess(env),opticalSettings(env,tenant),tenantSettingsAdmin(env,actor)]);
 if(!modules.has("olt_onu")||!modules.pathAllowed("/network/ftth-gis")||!rights.pathLevel("/network/ftth-gis")||!rights.permission(view)||!hasPermission(actor,view))opticalFail("Optical module unavailable",404);
 const canWrite=rights.pathLevel("/network/ftth-gis")>=3&&rights.permission(manage)&&hasPermission(actor,manage);
 const canConfigure=canWrite&&admin&&access.head;
 const canCustomers=hasPermission(actor,"customers.view")&&rights.permission("customers.view")&&rights.pathLevel("/customers")>=1;
 if(mode==="configure"){if(!canConfigure)opticalFail("Tenant topology settings permission required",403);}
 else if(!settings.enabled)opticalFail("Optical module unavailable",404);
 if(mode==="write"&&!canWrite)opticalFail("Topology management permission required",403);
 return {env,db:env.DB,tenant,actor,access,settings,canWrite,canConfigure,canCustomers};
}
export async function opticalMenuVisible(env:AuthEnv,actor:StaffSession):Promise<boolean>{
 if(!hasPermission(actor,view))return false;
 const tenant=await installationTenant(env),[setting,access,rights,hw]=await Promise.all([opticalSettings(env,tenant),moduleAccess(env),cascade(env,actor),hardwareAccess(env.DB,actor)]);
 return !!setting.enabled&&access.has("olt_onu")&&access.pathAllowed("/network/ftth-gis")&&rights.pathLevel("/network/ftth-gis")>0&&rights.permission(view)&&hardwareAllowed(hw,"olt.view");
}
export async function requirePlace(s:OpticalScope,place:Place,write=false,kind:"olt"|"switch"="olt"){
 if(!hardwareAllowed(s.access,kind==="olt"?"olt.view":"switch.view",place.branch_id,place.pop_id))opticalFail("Device outside your assigned location",404);
 if(write){
  if(!s.canWrite||!hardwareAllowed(s.access,kind==="olt"?"olt.edit":"switch.edit",place.branch_id,place.pop_id))opticalFail("Location requires write permission",403);
  if(!s.access.head&&!await s.db.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND (pop_id IS NULL OR pop_id IS ?) AND access_level IN ('write','full') UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=? AND pop_id=? AND ? IS NULL LIMIT 1").bind(s.actor.staffId,place.branch_id,place.pop_id,s.actor.staffId,place.pop_id,place.branch_id).first())opticalFail("Location requires write permission",403);
 }
}
export async function opticalDevice(s:OpticalScope,id:string,write=false):Promise<OpticalDevice>{
 const delim=id.indexOf(":"),ns=id.slice(0,delim),raw=id.slice(delim+1);
 let row:(Place&{id:string|number;name:string;kind:string})|null=null;
 if(ns==="legacy"&&/^\d+$/.test(raw)&&Number.isSafeInteger(Number(raw))){
  row=await s.db.prepare(`SELECT d.id,d.name,d.branch_id,d.pop_id,lower(coalesce(d.device_type,d.type)) kind
  FROM network_devices d JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=?
  WHERE d.id=? AND lower(coalesce(d.device_type,d.type)) IN ('olt','switch')
    AND lower(coalesce(d.status,'')) NOT IN ('archived','inactive','disabled','retired')
    AND NOT EXISTS(SELECT 1 FROM network_workspace_devices w WHERE w.device_id=d.id AND w.tenant_id<>?)`).bind(s.tenant,Number(raw),s.tenant).first();
 }else if(ns==="inventory"&&raw&&raw.length<=180){
  row=await s.db.prepare("SELECT id,name,branch_id,pop_id,lower(device_category) kind FROM network_olt_switches WHERE tenant_id=? AND id=? AND archived_at IS NULL AND device_category IN ('OLT','SWITCH')").bind(s.tenant,raw).first();
 }
 if(!row||!["olt","switch"].includes(row.kind))opticalFail("Device not available",404);
 const kind=row.kind as "olt"|"switch";await requirePlace(s,row,write,kind);
 return {id,name:row.name,kind,namespace:ns as "legacy"|"inventory",sourceId:String(row.id),branch_id:row.branch_id,pop_id:row.pop_id};
}
export async function opticalPort(s:OpticalScope,id:string,write=false){
 const port=await s.db.prepare("SELECT * FROM optical_pon_profiles WHERE tenant_id=? AND id=?").bind(s.tenant,id).first<{id:string;olt_id:string;pon_port:string;max_onus:number|null;max_splitter_outputs:number|null;[k:string]:unknown}>();
 if(!port)opticalFail("PON not available",404);
 const device=await opticalDevice(s,port.olt_id,write);if(device.kind!=="olt")opticalFail("PON not available",404);
 return {port,device};
}
export async function loadOpticalEntityScope(s:OpticalScope,table:"optical_splitters"|"optical_splitter_outputs"|"optical_unassigned_pool",id:string,write=false){
 const select=table==="optical_splitter_outputs"?"SELECT p.id AS port_id,o.id FROM optical_splitter_outputs o JOIN optical_splitters z ON z.tenant_id=o.tenant_id AND z.id=o.splitter_id JOIN optical_pon_profiles p ON p.tenant_id=z.tenant_id AND p.olt_id=z.olt_id AND p.pon_port=z.pon_port WHERE o.tenant_id=? AND o.id=?":`SELECT p.id AS port_id,x.id FROM ${table} x JOIN optical_pon_profiles p ON p.tenant_id=x.tenant_id AND p.olt_id=x.olt_id AND p.pon_port=x.pon_port WHERE x.tenant_id=? AND x.id=?`;
 const r=await s.db.prepare(select).bind(s.tenant,id).first<{id:string;port_id:string}>();
 if(!r)opticalFail("Optical record not available",404);
 return opticalPort(s,r.port_id,write);
}
export async function opticalBox(s:OpticalScope,id:string,write=false){
 const r=await s.db.prepare("SELECT id,branch_id,pop_id FROM optical_tj_boxes WHERE tenant_id=? AND id=?").bind(s.tenant,id).first<Place&{id:string}>();
 if(!r)opticalFail("TJ Box not available",404);
 await requirePlace(s,r,write);return r;
}
export async function authorizePlace(s:OpticalScope,branch:number|null,pop:number|null){
 if(!branch&&!pop)opticalFail("Select an active Branch or POP");
 if(branch&&!await s.db.prepare("SELECT 1 FROM branches WHERE id=? AND status='active' AND archived_at IS NULL").bind(branch).first())opticalFail("Branch unavailable",404);
 if(pop&&!await s.db.prepare("SELECT 1 FROM pops WHERE id=? AND branch_id IS ? AND status='active' AND archived_at IS NULL").bind(pop,branch).first())opticalFail("POP unavailable",404);
 await requirePlace(s,{branch_id:branch,pop_id:pop},true);
}
export async function mutationReceipt(s:OpticalScope,body:Record<string,unknown>,entity:string,statements:D1PreparedStatement[],operation:string){
 const ref=uuidRequest(body.request_id);const digest=await digestHex(JSON.stringify(body));
 const prior=async()=>await s.db.prepare("SELECT request_digest,entity_ref,actor_ref,operation FROM optical_audit_events WHERE tenant_id=? AND request_id=?").bind(s.tenant,ref).first<{request_digest:string;entity_ref:string;actor_ref:string;operation:string}>();
 const verify=(r:NonNullable<Awaited<ReturnType<typeof prior>>>)=>{if(r.request_digest!==digest||r.actor_ref!=="staff:"+s.actor.staffId||r.operation!==operation)opticalFail("Conflicting request reference",409);return {success:true,replayed:true,entity_id:r.entity_ref};};
 const existing=await prior();if(existing)return verify(existing);
 try{
  const writes:D1PreparedStatement[]=[];
  // Every guarded UPDATE/INSERT must affect exactly one primary record.
  // A NOT NULL guard audit forces rollback on zero/multiple changes, including
  // in bulk mapping. Triggers can update child/output projection in the same transaction.
  for(const [index,statement] of statements.entries()){
   writes.push(statement,s.db.prepare("INSERT INTO optical_audit_events(id,tenant_id,actor_ref,operation,entity_ref,request_id,request_digest) VALUES(CASE WHEN changes()=1 THEN ? ELSE NULL END,?,?,?,?,?,?)")
    .bind(crypto.randomUUID(),s.tenant,"staff:"+s.actor.staffId,"step:"+operation,entity,ref+":"+index,digest));
  }
  writes.push(s.db.prepare("INSERT INTO optical_audit_events(id,tenant_id,actor_ref,operation,entity_ref,request_id,request_digest) VALUES(?,?,?,?,?,?,?)").bind(crypto.randomUUID(),s.tenant,"staff:"+s.actor.staffId,operation,entity,ref,digest));
  const result=await s.db.batch(writes);
  if(result.some(r=>!r.success))opticalFail("Optical update not confirmed",409);
  return {success:true,entity_id:entity};
 }catch(e){const r=await prior();if(r)return verify(r);if(e instanceof Response)throw e;opticalFail("Update rejected; check permissions, allocation or capacity.",409);}
}

/** Existing scheduler may project only while explicitly configured by an active, still-authorized head administrator. Missing schema or revoked user fails closed. */
export async function scheduledOpticalScope(env:OpticalEnv):Promise<OpticalScope|null>{
 const tenant=await installationTenant(env),settings=await opticalSettings(env,tenant);
 if(!settings.enabled||!settings.auto_sync_enabled)return null;
 const a=await env.DB.prepare("SELECT actor_ref FROM optical_audit_events WHERE tenant_id=? AND operation='settings' ORDER BY created_at DESC,rowid DESC LIMIT 1").bind(tenant).first<{actor_ref:string}>();
 if(!a||!/^staff:[1-9]\d*$/.test(a.actor_ref))return null;
 const id=Number(a.actor_ref.slice(6));
 const staff=await env.DB.prepare("SELECT s.id,s.name,s.email,s.role FROM staff s LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE s.id=? AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1").bind(id).first<{id:number;name:string;email:string;role:string}>();
 if(!staff)return null;const actor:StaffSession={staffId:staff.id,name:staff.name,email:staff.email,role:staff.role,permissions:await currentStaffPermissions(env.DB,staff.id,staff.role)};
 const scope=await opticalScopeForActor(env,actor,"write");
 return scope.canConfigure?scope:null;
}
