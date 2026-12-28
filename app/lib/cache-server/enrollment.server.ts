import {digestHex} from "../auth.server";
import {cacheFail,requireCacheSchema,type CacheScope,type CacheInstallation} from "./identity.server";
// Enrollment is intentionally restricted to the authorized, current owner
// installation. The separate central registry must issue managed credentials;
// there is no authenticated cross-D1 provisioning transaction here.
function localOnly(scope:CacheInstallation){
 if(scope.env.PAYMENT_POLICY_MODE!=="owner_standalone"||scope.env.PAYMENT_POLICY_DB)throw cacheFail(403,"Enrollment unavailable for centrally managed installations");
 requireCacheSchema(scope);
}
async function installed(scope:CacheInstallation){
 localOnly(scope);
 const table=await scope.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='cache_enrollment_intents'").first();
 if(!table)throw cacheFail(503,"Enrollment schema not installed");
}
const known=(raw:Record<string,unknown>,fields:string[])=>{if(Object.keys(raw).some(k=>!fields.includes(k)))throw cacheFail(400,"Unsupported enrollment field");};
const uuid=(raw:unknown)=>{if(typeof raw!=="string"||! /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(raw))throw cacheFail(400,"Canonical installation/node ID required");return raw;};
function iso(raw:unknown){
 if(typeof raw!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(raw))throw cacheFail(400,"UTC expiry required");
 const ms=Date.parse(raw);
 if(!Number.isSafeInteger(ms)||new Date(ms).toISOString().slice(0,19)!==raw.slice(0,19))throw cacheFail(400,"UTC expiry required");
 return ms;
}
const randomSecret=(prefix:string)=>prefix+Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,"0")).join("");
const noUnreleasedLicense="NOT EXISTS(SELECT 1 FROM cache_licenses l WHERE l.isp_id=n.isp_id AND l.node_id=n.id AND l.revoked_at IS NULL)";
const eligibleNodeSql=`SELECT 1 FROM cache_nodes n WHERE n.isp_id=? AND n.id=? AND n.enabled=1 AND ${noUnreleasedLicense}`;
// Recheck the stored issuing master's actual current DB identity, rather than
// treating a previously issued grant as permission to act after owner removal.
// Mirrors platformSettingsOwner's read-only role/account/scoping predicate.
const eligibleIssuerSql=`SELECT 1 FROM staff s LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE s.id=? AND s.role='super_admin' AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1
 AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes e WHERE e.staff_id=s.id)
 AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes b WHERE b.staff_id=s.id)
 AND NOT EXISTS(SELECT 1 FROM staff_direct_pop_scopes p WHERE p.staff_id=s.id)`;
const noEnrollment=()=>cacheFail(401,"Enrollment grant unavailable");
const changed=(r:D1Result)=>{if(r.meta.changes!==1)throw cacheFail(409,"Enrollment changed; request a new owner-approved grant");};
function audit(db:D1Database,tenant:string,nodeId:string,event:string,actor:number){
 return db.prepare("INSERT INTO cache_system_logs(isp_id,id,node_id,event_type,actor_staff_id,status) VALUES(CASE WHEN changes()=1 THEN ? ELSE NULL END,?,?,?,?,'SUCCESS')").bind(tenant,crypto.randomUUID(),nodeId,event,actor);
}
type Intent={intent_id:string;node_id:string;license_mode:"erp_addon"|"standalone";issued_by:number;created_at_ms:number;expires_at_ms:number;license_expires_at_ms:number;consumed_at_ms:number|null;revoked_at_ms:number|null;revision:number;stage_key_id:string|null;fingerprint_digest:string|null};
const projection="intent_id,node_id,license_mode,issued_by,created_at_ms,expires_at_ms,license_expires_at_ms,consumed_at_ms,revoked_at_ms,revision,stage_key_id,fingerprint_digest";
export async function enrollmentMetadata(scope:CacheScope){
 await installed(scope);
 const rows=await scope.db.prepare("SELECT intent_id,node_id,license_mode,issued_by,created_at_ms,expires_at_ms,license_expires_at_ms,consumed_at_ms,revoked_at_ms,revision,stage_key_id,CASE WHEN fingerprint_digest IS NULL THEN 0 ELSE 1 END AS fingerprint_registered FROM cache_enrollment_intents WHERE isp_id=? ORDER BY created_at_ms DESC LIMIT 100").bind(scope.ispId).all();
 return rows.results;
}
export async function manageEnrollment(scope:CacheScope,input:Record<string,unknown>){
 await installed(scope);const {db,ispId,actor}=scope;
 if(input.operation==="issue"){
  known(input,["operation","node_id","expires_at","license_expires_at","license_mode"]);
  const nodeId=uuid(input.node_id),now=Date.now(),expires=iso(input.expires_at),licenseExpiry=iso(input.license_expires_at),mode=input.license_mode;
  if(expires<=now||expires-now>900000||licenseExpiry<=expires)throw cacheFail(400,"Enrollment expires within 15 minutes; license expiry must be later");
  if(mode!=="erp_addon"&&mode!=="standalone")throw cacheFail(400,"Invalid license mode");
  if(!await db.prepare(eligibleNodeSql).bind(ispId,nodeId).first())throw cacheFail(409,"Enable the authorized node and explicitly revoke any unreleased license first");
  const secret=randomSecret("enroll_"),hash=await digestHex(secret),id=crypto.randomUUID();
  // Retire an unused previous grant atomically; used/revoked intents stay audit history.
  const rs=await db.batch([
   db.prepare("UPDATE cache_enrollment_intents SET revoked_at_ms=?,revision=revision+1 WHERE isp_id=? AND node_id=? AND consumed_at_ms IS NULL AND revoked_at_ms IS NULL").bind(now,ispId,nodeId),
   db.prepare(`INSERT INTO cache_enrollment_intents(isp_id,intent_id,node_id,grant_hash,license_mode,issued_by,created_at_ms,expires_at_ms,license_expires_at_ms)
    VALUES(CASE WHEN EXISTS(${eligibleNodeSql}) THEN ? ELSE NULL END,?,?,?,?,?,?,?,?)`).bind(ispId,nodeId,ispId,id,nodeId,hash,mode,actor.staffId,now,expires,licenseExpiry),
   audit(db,ispId,nodeId,"ENROLLMENT_ISSUED",actor.staffId),
  ]);changed(rs[1]);return {success:true,enrollment_grant:secret,intent_id:id,node_id:nodeId,expires_at:new Date(expires).toISOString()};
 }
 if(input.operation==="revoke"){
  known(input,["operation","intent_id","revision"]);const id=uuid(input.intent_id);
  const row=await db.prepare(`SELECT ${projection} FROM cache_enrollment_intents WHERE isp_id=? AND intent_id=? AND consumed_at_ms IS NULL AND revoked_at_ms IS NULL`).bind(ispId,id).first<Intent>();
  if(!row)throw cacheFail(404,"Open enrollment not found");
  if(input.revision!==row.revision)throw cacheFail(409,"Enrollment changed; reload");
  const rs=await db.batch([
   db.prepare("UPDATE cache_enrollment_intents SET revoked_at_ms=?,revision=revision+1 WHERE isp_id=? AND intent_id=? AND revision=? AND consumed_at_ms IS NULL AND revoked_at_ms IS NULL").bind(Date.now(),ispId,id,row.revision),
   audit(db,ispId,row.node_id,"ENROLLMENT_REVOKED",actor.staffId),
  ]);changed(rs[0]);return {success:true};
 }
 throw cacheFail(400,"Unsupported enrollment operation");
}
export async function enrollAgent(scope:CacheInstallation,request:Request,input:Record<string,unknown>){
 await installed(scope);
 known(input,["device_id"]);const device=uuid(input.device_id);
 const grant=/^Bearer (enroll_[a-f0-9]{64})$/.exec(request.headers.get("Authorization")??"")?.[1];
 if(!grant)throw noEnrollment();
 const {db,ispId}=scope,hash=await digestHex(grant);
 const previous=()=>db.prepare(`SELECT ${projection} FROM cache_enrollment_intents WHERE isp_id=? AND grant_hash=?`).bind(ispId,hash).first<Intent>();
 const row=await previous(),now=Date.now();
 if(!row||row.revoked_at_ms!==null||row.expires_at_ms<=now||row.license_expires_at_ms<=now)throw noEnrollment();
 if(row.consumed_at_ms!==null)throw cacheFail(409,"Enrollment already consumed; contact owner for credential recovery");
 if(!await db.prepare(eligibleIssuerSql).bind(row.issued_by).first())throw noEnrollment();
 if(!await db.prepare(eligibleNodeSql).bind(ispId,row.node_id).first())throw cacheFail(409,"Node unavailable or has an unreleased license; contact owner");
 // Device ID is random UUIDv4 chosen by the installer. Only a tenant-scoped
 // high-entropy digest is retained as a registration hint, never an auth key.
 const fingerprint=await digestHex(JSON.stringify(["cache-enrollment-device-v1",ispId,device]));
 const stage=randomSecret("cache_"),keyHash=await digestHex(stage),keyId=crypto.randomUUID(),writeAt=Date.now();
 try{
  const admission=`SELECT 1 FROM cache_enrollment_intents e JOIN cache_nodes n ON n.isp_id=e.isp_id AND n.id=e.node_id WHERE e.isp_id=? AND e.intent_id=? AND e.grant_hash=? AND e.revision=? AND e.consumed_at_ms IS NULL AND e.revoked_at_ms IS NULL AND e.expires_at_ms>? AND e.license_expires_at_ms>? AND n.enabled=1 AND ${noUnreleasedLicense} AND EXISTS(${eligibleIssuerSql})`;
  const writes=await db.batch([
   db.prepare(`INSERT INTO cache_licenses(isp_id,key_id,node_id,key_hash,enabled,license_mode,expires_at_ms,issued_by)
    VALUES(CASE WHEN EXISTS(${admission}) THEN ? ELSE NULL END,?,?,?,1,?,?,?)`)
    .bind(ispId,row.intent_id,hash,row.revision,writeAt,writeAt,row.issued_by,ispId,keyId,row.node_id,keyHash,row.license_mode,row.license_expires_at_ms,row.issued_by),
   db.prepare("UPDATE cache_enrollment_intents SET consumed_at_ms=?,fingerprint_digest=?,stage_key_id=?,revision=revision+1 WHERE isp_id=? AND intent_id=? AND revision=? AND consumed_at_ms IS NULL AND revoked_at_ms IS NULL AND expires_at_ms>?")
    .bind(writeAt,fingerprint,keyId,ispId,row.intent_id,row.revision,writeAt),
   audit(db,ispId,row.node_id,"ENROLLMENT_CONSUMED",row.issued_by),
  ]);
  changed(writes[0]);changed(writes[1]);
 }catch(error){
  const current=await previous();
  if(!current||current.revoked_at_ms!==null||current.expires_at_ms<=Date.now())throw noEnrollment();
  if(current.consumed_at_ms!==null)throw cacheFail(409,"Enrollment already consumed; contact owner for credential recovery");
  if(!await db.prepare(eligibleIssuerSql).bind(row.issued_by).first())throw noEnrollment();
  if(!await db.prepare(eligibleNodeSql).bind(ispId,row.node_id).first())throw cacheFail(409,"Node already has an unreleased license; contact owner");
  throw error;
 }
 // Only the first successful call receives the stage key. On a lost response
 // no secret can be reconstructed from either hash or the device ID.
 return {success:true,stage_key:stage,node_id:row.node_id,license_expires_at:new Date(row.license_expires_at_ms).toISOString()};
}
