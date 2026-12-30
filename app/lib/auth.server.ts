export type AuthEnv = { DB:D1Database; CACHE:KVNamespace; ADMIN_SETUP_TOKEN?:string; SESSION_GRACE_HMAC_KEY?:string; STAFF_SESSION_D1_MODE?:string; PAYMENT_POLICY_MODE?:string; PAYMENT_POLICY_TENANT_ID?:string; PAYMENT_POLICY_DB?:D1Database; STAFF_WEBAUTHN_ORIGIN?:string };
export type StaffSession = { staffId:number; name:string; email:string; role:string; permissions:string[] };
export type AdminSession = StaffSession;
// Finite, revocable session; no ten-minute inactivity expiry.
export const SESSION_TTL_SECONDS=30*24*60*60;
export const REMEMBER_SESSION_TTL_SECONDS=30*24*60*60;
export class SessionReadUnavailable extends Error {}
export function transientSessionFailure(error:unknown){
 const message=error instanceof Error?error.message:String(error);
 if(/no such (column|table)|syntax error|constraint|unauthorized|forbidden|permission denied/i.test(message))return false;
 return /timeout|timed out|temporar|busy|locked|overload|network|connection (reset|lost)|internal error|D1_ERROR.*(?:reset|unavailable)|(?:KV|D1).*(?:429|503|rate limit)/i.test(message);
}
export async function readSessionPair(store:KVNamespace,key:string,revokedKey:string):Promise<string|null>{
 const [raw,revoked]=await Promise.allSettled([retrySessionRead(()=>store.get(key)),retrySessionRead(()=>store.get(revokedKey))]);
 if(raw.status==="fulfilled"&&!raw.value||revoked.status==="fulfilled"&&revoked.value==="1")return null;
 if(raw.status==="rejected")throw raw.reason;
 if(revoked.status==="rejected")throw revoked.reason;
 return raw.value;
}
// Retry only idempotent reads on transient storage errors. Never retry mutations.
export async function retrySessionRead<T>(read:()=>Promise<T>):Promise<T>{
 for(let attempt=0;;attempt++){
  try{return await read();}catch(error){
   if(!transientSessionFailure(error))throw error;
   if(attempt>=2)throw new SessionReadUnavailable(error instanceof Error?error.message:String(error));
   // D1 reports overload in ten-second windows. Give the final read a fresh
   // window and stagger callers while still checking the authoritative store.
   const overload=sessionVerifyReason(error)==="D1_OVERLOAD";
   const delay=overload&&attempt===1?10_000+Math.floor(Math.random()*1_000):attempt===0?200:500;
   await new Promise<void>(resolve=>setTimeout(resolve,delay));
  }
 }
}
const ACTIVITY_REFRESH_MS=180_000;
type StoredStaffSession={staffId?:number;createdAt?:number;geoEnforced?:boolean;lastActivityAt?:number;rememberMe?:boolean};
type D1StaffSession={staff_id:number;created_at_ms:number;last_activity_at_ms:number;expires_at_ms:number;geo_enforced:number;remember_me:number;revoked_at_ms:number|null};
// Explicit server-owned installation identity. D1-authoritative sessions are
// never copied to legacy KV keys, so a stale cache or rollback cannot resurrect them.
// Do not silently switch stores when D1 is unavailable.
function sessionStoreTenant(env:AuthEnv):string|null{
 if(!env.STAFF_SESSION_D1_MODE||env.STAFF_SESSION_D1_MODE==="kv")return null;
 if(env.STAFF_SESSION_D1_MODE!=="authoritative")throw Error("Invalid session store configuration");
 const id=env.PAYMENT_POLICY_TENANT_ID;
 if(env.PAYMENT_POLICY_MODE==="owner_standalone"&&!id&&!env.PAYMENT_POLICY_DB)return "owner_standalone";
 if(env.PAYMENT_POLICY_MODE==="central_managed"&&env.PAYMENT_POLICY_DB&&env.PAYMENT_POLICY_DB!==env.DB&&typeof id==="string"&&/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(id))return id;
 throw Error("Session tenant identity unavailable");
}
// The D1 mode reserves both rate-limit buckets atomically before password
// verification, including successful attempts. It does not fall back to an
// empty KV counter on error and never stores raw user identifiers or IPs.
export async function reserveStaffLoginQuota(env:AuthEnv,emailIpDigest:string,ipDigest:string,now=Date.now()):Promise<boolean|null>{
 const tenant=sessionStoreTenant(env);
 if(tenant===null)return null;
 if(!/^[0-9a-f]{64}$/.test(emailIpDigest)||!/^[0-9a-f]{64}$/.test(ipDigest)||!Number.isSafeInteger(now)||now<=0)throw Error("Invalid quota key");
 const emailKey="account:"+emailIpDigest,ipKey="ip:"+ipDigest,expiry=now+900000;
 const result=await env.DB.prepare("INSERT INTO staff_auth_login_limits(tenant_id,bucket_key,attempts,expires_at_ms) VALUES(?,?,1,?),(?,?,1,?) ON CONFLICT(tenant_id,bucket_key) DO UPDATE SET attempts=CASE WHEN expires_at_ms<=? THEN 1 ELSE min(attempts+1,41) END,expires_at_ms=CASE WHEN expires_at_ms<=? THEN excluded.expires_at_ms ELSE expires_at_ms END RETURNING bucket_key,attempts").bind(tenant,emailKey,expiry,tenant,ipKey,expiry,now,now).all<{bucket_key:string;attempts:number}>();
 const account=result.results.find(x=>x.bucket_key===emailKey),ip=result.results.find(x=>x.bucket_key===ipKey);
 if(result.results.length!==2||!account||!ip||!Number.isInteger(account.attempts)||!Number.isInteger(ip.attempts))throw Error("Quota reservation unavailable");
 // Expired counters are non-business security housekeeping, bounded to 64
 // rows per successful reservation. Failure cannot relax the current quota.
 if(account.attempts===1)await env.DB.prepare("DELETE FROM staff_auth_login_limits WHERE rowid IN (SELECT rowid FROM staff_auth_login_limits WHERE tenant_id=? AND expires_at_ms<=? LIMIT 64)").bind(tenant,now).run().catch(()=>{});
 return account.attempts<=8&&ip.attempts<=40;
}
async function readStoredStaffSession(env:AuthEnv,token:string,tenant=sessionStoreTenant(env)):Promise<StoredStaffSession|null>{
 if(tenant!==null){
  const digest=await digestHex(token);
  const row=await retrySessionRead(()=>env.DB.prepare("SELECT staff_id,created_at_ms,last_activity_at_ms,expires_at_ms,geo_enforced,remember_me,revoked_at_ms FROM staff_auth_session_records WHERE tenant_id=? AND session_digest=?").bind(tenant,digest).first<D1StaffSession>());
  if(!row||row.revoked_at_ms!==null||!Number.isSafeInteger(row.expires_at_ms)||row.expires_at_ms<=Date.now())return null;
  return {staffId:row.staff_id,createdAt:row.created_at_ms,lastActivityAt:row.last_activity_at_ms,geoEnforced:row.geo_enforced===1,rememberMe:row.remember_me===1};
 }
 const stored=await readSessionPair(env.CACHE,"auth:session:"+token,"auth:revoked:"+token);
 if(!stored)return null;
 try{const parsed=JSON.parse(stored);return parsed&&typeof parsed==="object"&&!Array.isArray(parsed)?parsed:null;}catch{return null;}
}
async function revokeD1StaffSession(env:AuthEnv,tenant:string,token:string){
 const digest=await digestHex(token),now=Date.now();
 await env.DB.batch([
  env.DB.prepare("UPDATE staff_auth_session_records SET revoked_at_ms=max(created_at_ms,?) WHERE tenant_id=? AND session_digest=? AND revoked_at_ms IS NULL").bind(now,tenant,digest),
  env.DB.prepare("DELETE FROM staff_geo_active_sessions WHERE session_digest=?").bind(digest)
 ]);
}
const PASSWORD_ITERATIONS=100_000;
function bytesToHex(bytes:Uint8Array):string{return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");}
function hexToBytes(value:string):Uint8Array<ArrayBuffer>{if(!/^(?:[0-9a-f]{2})+$/i.test(value))throw new Error("Invalid encoded value");const bytes=new Uint8Array(value.length/2);for(let i=0;i<bytes.length;i++)bytes[i]=parseInt(value.slice(i*2,i*2+2),16);return bytes;}
function constantTimeEqual(a:string,b:string):boolean{let diff=a.length^b.length;const length=Math.max(a.length,b.length);for(let i=0;i<length;i++)diff|=(a.charCodeAt(i)||0)^(b.charCodeAt(i)||0);return diff===0;}
export function safeSecretEqual(a:string,b:string):boolean{return constantTimeEqual(a,b);}
export function isSameOrigin(request:Request):boolean{const origin=request.headers.get("Origin");if(!origin)return false;try{return new URL(origin).origin===new URL(request.url).origin;}catch{return false;}}
export async function digestHex(value:string):Promise<string>{return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value))));}
export async function hashPassword(password:string):Promise<{passwordHash:string;passwordSalt:string;iterations:number}>{const salt=crypto.getRandomValues(new Uint8Array(16));const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(password),{name:"PBKDF2"},false,["deriveBits"]);const bits=await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt,iterations:PASSWORD_ITERATIONS},key,256);return{passwordHash:bytesToHex(new Uint8Array(bits)),passwordSalt:bytesToHex(salt),iterations:PASSWORD_ITERATIONS};}
export async function verifyPassword(password:string,expectedHash:string,saltHex:string,iterationsValue:number):Promise<boolean>{try{const iterations=Number(iterationsValue);if(iterations!==PASSWORD_ITERATIONS||!/^[0-9a-f]{64}$/i.test(expectedHash)||!/^[0-9a-f]{32}$/i.test(saltHex))return false;const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(password),{name:"PBKDF2"},false,["deriveBits"]);const bits=await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:hexToBytes(saltHex),iterations},key,256);return constantTimeEqual(bytesToHex(new Uint8Array(bits)),expectedHash);}catch{return false;}}
export function readSessionToken(request:Request):string|null{const authorization=request.headers.get("Authorization")||"";const bearer=/^Bearer\s+([0-9a-f]{64})$/i.exec(authorization)?.[1];if(bearer)return bearer;const cookie=request.headers.get("Cookie")||"";const entry=cookie.split(";").map(p=>p.trim()).find(p=>p.startsWith("jupiter_session="));const token=entry?.slice("jupiter_session=".length);return token&&/^[0-9a-f]{64}$/i.test(token)?token:null;}
export function sessionCookie(token:string,rememberMe=false):string{return "jupiter_session="+token+"; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age="+(rememberMe?REMEMBER_SESSION_TTL_SECONDS:SESSION_TTL_SECONDS)+";"}
export function expiredSessionCookie():string{return "jupiter_session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0";}
export const GEO_VERIFICATION_TTL_MS=60_000;
// The default alert-only policy records GPS without a hard session deadline.
// Only an explicitly configured block policy can enforce GPS-based expiry.
export async function staffGeoPolicyMode(env:AuthEnv,staffId:number):Promise<"disabled"|"alert"|"block">{
 const policy=await retrySessionRead(()=>env.DB.prepare("SELECT mode FROM staff_geo_login_policies WHERE staff_id=?").bind(staffId).first<{mode:string}>());
 return policy?.mode==="block"?"block":policy?.mode==="disabled"?"disabled":"alert";
}
export async function createAdminSession(env:AuthEnv,staffId:number,rememberMe=false,geoEnforced=false,guard?:{passwordHash:string;passkeyRequired:boolean},startedAt=Date.now()):Promise<string>{
 const token=bytesToHex(crypto.getRandomValues(new Uint8Array(32))),tenant=sessionStoreTenant(env);
 if(tenant!==null){
  const now=startedAt,digest=await digestHex(token),ttl=(rememberMe?REMEMBER_SESSION_TTL_SECONDS:SESSION_TTL_SECONDS)*1000;
  const args=[tenant,digest,staffId,now,now,now+ttl,geoEnforced?1:0,rememberMe?1:0];
  const statements=[guard?env.DB.prepare("INSERT INTO staff_auth_session_records(tenant_id,session_digest,staff_id,created_at_ms,last_activity_at_ms,expires_at_ms,geo_enforced,remember_me) SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM staff s JOIN staff_auth a ON a.staff_id=s.id LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE s.id=? AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1 AND COALESCE(c.staff_passkey_required,0)=? AND a.password_hash=? AND COALESCE(c.revoked_after_ms,0)<?)").bind(...args,staffId,guard.passkeyRequired?1:0,guard.passwordHash,now):env.DB.prepare("INSERT INTO staff_auth_session_records(tenant_id,session_digest,staff_id,created_at_ms,last_activity_at_ms,expires_at_ms,geo_enforced,remember_me) VALUES(?,?,?,?,?,?,?,?)").bind(...args)];
  if(geoEnforced)statements.push(env.DB.prepare("INSERT INTO staff_geo_active_sessions(session_digest,staff_id,last_verified_ms) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM staff_auth_session_records WHERE tenant_id=? AND session_digest=?)").bind(digest,staffId,now,tenant,digest));
  const result=await env.DB.batch(statements);
  if(!result.length||result.some(r=>Number(r.meta?.changes||0)!==1))throw Error("Account changed; sign in again");
  return token;
 }
 if(guard?.passkeyRequired)throw Error("Passkey session authority unavailable");
 await env.CACHE.put("auth:session:"+token,JSON.stringify({staffId,createdAt:startedAt,geoEnforced,rememberMe}),{expirationTtl:rememberMe?REMEMBER_SESSION_TTL_SECONDS:SESSION_TTL_SECONDS});
 if(geoEnforced){
  try{await env.DB.prepare("INSERT INTO staff_geo_active_sessions(session_digest,staff_id,last_verified_ms) VALUES(?,?,?)").bind(await digestHex(token),staffId,Date.now()).run();}
  catch(error){await env.CACHE.delete("auth:session:"+token);throw error;}
 }
 return token;
}
export async function isStaffGeoEnforced(env:AuthEnv,request:Request):Promise<boolean>{
 const token=readSessionToken(request);if(!token)return false;
 return (await readStoredStaffSession(env,token))?.geoEnforced===true;
}
// Only a server-checked alert policy may refresh stale monitoring metadata.
// This updates an existing geo row; it never creates or extends an auth session.
export async function refreshStaffGeoVerification(env:AuthEnv,request:Request,options:{allowStale?:boolean}={}):Promise<boolean>{
 const token=readSessionToken(request);if(!token)return false;
 const parsed=await readStoredStaffSession(env,token);
 if(!parsed?.geoEnforced)return false;
 const digest=await digestHex(token),last=await env.DB.prepare("SELECT last_verified_ms FROM staff_geo_active_sessions WHERE session_digest=?").bind(digest).first<{last_verified_ms:number}>();
 if(!last||(!options.allowStale&&Date.now()-Number(last.last_verified_ms)>GEO_VERIFICATION_TTL_MS))return false;
 const verifiedAt=Date.now();
 const updated=options.allowStale
  ?await env.DB.prepare("UPDATE staff_geo_active_sessions SET last_verified_ms=? WHERE session_digest=?").bind(verifiedAt,digest).run()
  :await env.DB.prepare("UPDATE staff_geo_active_sessions SET last_verified_ms=? WHERE session_digest=? AND last_verified_ms>=?").bind(verifiedAt,digest,verifiedAt-GEO_VERIFICATION_TTL_MS).run();
 return Number(updated.meta?.changes||0)===1;
}
export const createStaffSession=createAdminSession;
export async function destroyAdminSession(env:AuthEnv,request:Request):Promise<void>{
 const token=readSessionToken(request);
 if(!token)return;
 // Invalidate any memoized read from this request and its derived requests.
 const scope=verificationScopes.get(request);
 if(scope){scope.invalidated=true;scope.promise=undefined;verificationScopes.delete(request);}
 const tenant=sessionStoreTenant(env);
 if(tenant!==null){await revokeD1StaffSession(env,tenant,token);return;}
 await Promise.all([env.CACHE.put("auth:revoked:"+token,"1",{expirationTtl:Math.max(SESSION_TTL_SECONDS,REMEMBER_SESSION_TTL_SECONDS)}),env.CACHE.delete("auth:session:"+token),env.DB.prepare("DELETE FROM staff_geo_active_sessions WHERE session_digest=?").bind(await digestHex(token)).run()]);
}
export const destroyStaffSession=destroyAdminSession;
// Legacy role assignments predate lifecycle status. The migration defaults existing roles to active.
export async function readActiveRoles<T>(query:(predicate:string)=>Promise<T>, qualified=true):Promise<T>{
 const column=qualified?"r.is_active":"is_active";
 try{return await query(column+"=1");}
 catch(error){
  const missing=String(error).match(/no such column: ([\w.]+)/i)?.[1];
  if(missing!==column)throw error;
  // Recheck absence within the fallback statement so a concurrent migration cannot enable a disabled role.
  return query("NOT EXISTS(SELECT 1 FROM pragma_table_info('roles') WHERE name='is_active')");
 }
}
/** Current database permissions shared by interactive sessions and scheduled work.
 * Scheduled work must separately recheck active/login status and Branch/POP scope.
 */
export async function currentStaffPermissions(db:D1Database,staffId:number,role:string):Promise<string[]>{
 if(role==="admin"||role==="super_admin")return ["*"];
 const [assigned,overrides]=await Promise.all([
  retrySessionRead(()=>readActiveRoles(predicate=>db.prepare(`SELECT DISTINCT p.permission_key FROM staff_role_assignments sra JOIN roles r ON r.id=sra.role_id AND ${predicate} JOIN role_permissions rp ON rp.role_id=r.id JOIN permissions p ON p.id=rp.permission_id WHERE sra.staff_id=? AND rp.allowed=1`).bind(staffId).all<{permission_key:string}>())),
  retrySessionRead(()=>db.prepare("SELECT p.permission_key,o.allowed FROM hrm_staff_permission_overrides o JOIN permissions p ON p.id=o.permission_id WHERE o.staff_id=?").bind(staffId).all<{permission_key:string;allowed:number}>())
 ]);
 const effective=new Set((assigned.results||[]).map(p=>p.permission_key));
 // Resolve legacy wildcard roles into concrete grants before applying denials.
 // Only the built-in unscoped administrators above retain a raw wildcard.
 const rules=overrides.results||[];
 const wildcard=rules.find(rule=>rule.permission_key==="*");
 if(role!=="scoped_admin"&&(wildcard?Number(wildcard.allowed)===1:effective.has("*"))){
  const catalog=await retrySessionRead(()=>db.prepare("SELECT permission_key FROM permissions").all<{permission_key:string}>());
  for(const row of catalog.results)effective.add(row.permission_key);
 }
 for(const rule of rules){if(Number(rule.allowed)===1)effective.add(rule.permission_key);else effective.delete(rule.permission_key);}
 return [...effective].filter(key=>key.trim()!==""&&key!=="*");
}
type StaffIdentity={id:number;name:string;email:string;role:string};
export async function interactiveStaff(env:AuthEnv,staff:StaffIdentity,scoped:boolean):Promise<StaffSession>{
  const staffId=Number(staff.id);
  // Scope takes precedence over legacy administrator wildcards. Recompute
  // on session verification so moving a manager to a POP drops global rights.
  const role=scoped?"scoped_admin":staff.role;
  const current={staffId:Number(staff.id),name:staff.name,email:staff.email,role,permissions:await currentStaffPermissions(env.DB,staffId,role)};
  if(env.PAYMENT_POLICY_MODE&&(env.PAYMENT_POLICY_MODE==="central_managed"||!current.permissions.includes("*"))){
   const rights=await import("./cascade.server").then(m=>m.cascade(env,current));
   current.permissions=await rights.interactivePermissions(current.permissions);
  }
  return current;
}

// Memoize only explicitly registered read-only requests, never cross-request
// authorization. React Router receives a derived Request; the Worker binds
// that request to the original scope before dispatch.
type VerificationScope={db:D1Database;cache:KVNamespace;token:string;mode?:string;policyMode?:string;tenant?:string;policyDb?:D1Database;invalidated?:boolean;promise?:Promise<StaffSession|null>};
const verificationScopes=new WeakMap<Request,VerificationScope>();
export function beginStaffVerification(env:AuthEnv,request:Request):void{
 const token=readSessionToken(request);
 if(token&&request.method==="GET")verificationScopes.set(request,{db:env.DB,cache:env.CACHE,token,mode:env.STAFF_SESSION_D1_MODE,policyMode:env.PAYMENT_POLICY_MODE,tenant:env.PAYMENT_POLICY_TENANT_ID,policyDb:env.PAYMENT_POLICY_DB});
}
export function shareStaffVerification(original:Request,derived:Request):void{
 const scope=verificationScopes.get(original);
 if(scope&&derived.method==="GET"&&readSessionToken(derived)===scope.token)verificationScopes.set(derived,scope);
}
export function sessionVerifyReason(error:unknown):string{
 const message=error instanceof Error?error.message:String(error);
 if(/overload|too many resources/i.test(message))return "D1_OVERLOAD";
 if(/LIKE or GLOB pattern too complex/i.test(message))return "D1_PATTERN_LIMIT";
 if(/subrequest/i.test(message))return "SUBREQUEST_LIMIT";
 if(/cpu time/i.test(message))return "CPU_LIMIT";
 if(/KV.*(?:429|rate limit)|rate limit.*KV/i.test(message))return "KV_RATE_LIMIT";
 if(/timeout|timed out/i.test(message))return "STORE_TIMEOUT";
 if(/no such (?:column|table)/i.test(message))return "D1_SCHEMA";
 if(/D1_ERROR/i.test(message))return "D1_ERROR";
 if(/KV/i.test(message))return "KV_ERROR";
 return "VERIFY_UNAVAILABLE";
}
export async function getStaffSession(env:AuthEnv,request:Request,touchActivity=false,options:{throwOnError?:boolean}={}):Promise<StaffSession|null>{
 try{
  const scope=verificationScopes.get(request);
  if(scope?.invalidated)return null;
  if(!touchActivity&&scope&&scope.db===env.DB&&scope.cache===env.CACHE&&scope.mode===env.STAFF_SESSION_D1_MODE&&scope.policyMode===env.PAYMENT_POLICY_MODE&&scope.tenant===env.PAYMENT_POLICY_TENANT_ID&&scope.policyDb===env.PAYMENT_POLICY_DB&&scope.token===readSessionToken(request)){
   scope.promise??=verifyStaffSession(env,request,false,{throwOnError:true});
   const result=await scope.promise;
   if(scope.invalidated)return null;
   return result?{...result,permissions:[...result.permissions]}:null;
  }
  return await verifyStaffSession(env,request,touchActivity,{throwOnError:true});
 }catch(error){if(options.throwOnError)throw error;return null;}
}
async function verifyStaffSession(env:AuthEnv,request:Request,touchActivity=false,options:{throwOnError?:boolean}={}):Promise<StaffSession|null>{
 const token=readSessionToken(request);if(!token)return null;
 let stage="kv_session";
 try{
  const key="auth:session:"+token,tenant=sessionStoreTenant(env);
  if(tenant!==null)stage="d1_session";
  const parsed=await readStoredStaffSession(env,token,tenant);
  if(!parsed)return null;
  const staffId=Number(parsed.staffId);
  if(!Number.isSafeInteger(staffId)||staffId<=0){
   if(tenant!==null)await revokeD1StaffSession(env,tenant,token);else await env.CACHE.delete(key);
   return null;
  }
  stage="staff_account";
  const staff=await retrySessionRead(()=>env.DB.prepare("SELECT s.id,s.name,s.email,s.role,s.is_active,COALESCE(a.login_enabled,1) AS login_enabled,COALESCE(a.revoked_after_ms,0) AS revoked_after_ms FROM staff s LEFT JOIN hrm_staff_account_controls a ON a.staff_id=s.id WHERE s.id=?").bind(staffId).first<{id:number;name:string;email:string;role:string;is_active:number;login_enabled:number;revoked_after_ms:number}>());
  if(!staff||Number(staff.is_active)!==1||Number(staff.login_enabled)!==1||
   !Number.isFinite(Number(parsed.createdAt))||Number(parsed.createdAt)<=Number(staff.revoked_after_ms)){
   if(tenant!==null)await revokeD1StaffSession(env,tenant,token);else await env.CACHE.delete(key);
   return null;
  }
  const admin=staff.role==="admin"||staff.role==="super_admin";
  // Only an installation-wide administrator is exempt from an assigned geo policy.
  const scoped=admin&&await retrySessionRead(()=>env.DB.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(staffId).first());
  // GPS delays revoke only explicitly blocked employees. The current role and
  // policy take effect immediately; alert/default monitoring is never a login TTL.
  stage="geo_policy";
  const mode=parsed.geoEnforced&&(!admin||scoped)?await staffGeoPolicyMode(env,staffId):"disabled";
  if(mode==="block"){
   const digest=await digestHex(token);
   stage="geo_freshness";
   const lastRecord=await retrySessionRead(()=>env.DB.prepare("SELECT last_verified_ms FROM staff_geo_active_sessions WHERE session_digest=?").bind(digest).first<{last_verified_ms:number}>());
   const last=Number(lastRecord?.last_verified_ms||0);
   if(!last||Date.now()-last>GEO_VERIFICATION_TTL_MS){
    // This is a location-security expiry, not an attendance absence or payroll deduction.
    await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'security.geofence.location_timeout','security','staff',?,?)")
      .bind(staffId,String(staffId),JSON.stringify({seconds_without_verified_location:Math.max(60,Math.floor((Date.now()-last)/1000))})).run().catch(()=>{});
    if(tenant!==null)await revokeD1StaffSession(env,tenant,token);
    else await Promise.all([env.CACHE.delete(key),env.DB.prepare("DELETE FROM staff_geo_active_sessions WHERE session_digest=?").bind(digest).run()]);
    return null;
   }
  }
  stage="permissions";
  const current=await interactiveStaff(env,staff,Boolean(scoped));
  if(!current.permissions.length){
   if(tenant!==null)await revokeD1StaffSession(env,tenant,token);
   else await env.CACHE.delete(key);
   return null;
  }
  // Only the explicit activity heartbeat extends the idle TTL; background API traffic does not.
  stage="activity";
  if(touchActivity&&(!Number.isFinite(parsed.lastActivityAt)||Date.now()-Number(parsed.lastActivityAt)>=ACTIVITY_REFRESH_MS)){
   if(tenant!==null){
    const now=Date.now(),ttl=(parsed.rememberMe?REMEMBER_SESSION_TTL_SECONDS:SESSION_TTL_SECONDS)*1000;
    const updated=await env.DB.prepare("UPDATE staff_auth_session_records SET last_activity_at_ms=?,expires_at_ms=? WHERE tenant_id=? AND session_digest=? AND staff_id=? AND revoked_at_ms IS NULL AND expires_at_ms>? AND last_activity_at_ms<=?").bind(now,now+ttl,tenant,await digestHex(token),staffId,now,now).run();
    if(Number(updated.meta?.changes||0)!==1){
     // A newer heartbeat may have committed; reverify without touching or trusting stale rights.
     const current=await verifyStaffSession(env,request,false,{throwOnError:true});
     return current?.staffId===staffId?current:null;
    }
   }else await env.CACHE.put(key,JSON.stringify({...parsed,staffId,createdAt:parsed.createdAt||Date.now(),lastActivityAt:Date.now()}),{expirationTtl:parsed.rememberMe?REMEMBER_SESSION_TTL_SECONDS:SESSION_TTL_SECONDS});
  }
  return current;
 }catch(error){console.error("staff_session_verify_failed",{stage,reason:sessionVerifyReason(error),ray:request.headers.get("CF-Ray")||undefined});if(options.throwOnError)throw error;return null;}
}
export async function getAdminSession(env:AuthEnv,request:Request):Promise<AdminSession|null>{return getStaffSession(env,request);}
export function hasPermission(session:StaffSession,permission:string):boolean{return session.permissions.includes("*")||session.permissions.includes(permission);}
