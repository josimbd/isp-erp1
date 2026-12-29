import {getStaffSession,readSessionToken,digestHex,hashPassword,verifyPassword,isSameOrigin,type AuthEnv,type StaffSession} from "./auth.server";
import {platformSettingsOwner} from "./master-settings-access.server";
import {paymentPortalTenant} from "./payment-tenant-policy.server";
import {configuredPasskeyScope,loadStaffPasskey,verifyNativeAssertion,toBase64Url,type AssertionWire,type PasskeyScope} from "./staff-webauthn.server";

export type HubEnv=AuthEnv&{SYSTEM_HUB_PIN_PEPPER?:string;SYSTEM_HUB_RELEASE_TRACKER_URL?:string};
export const hubHeaders={"Cache-Control":"private, no-store","Vary":"Cookie","X-Content-Type-Options":"nosniff"};
const fail=(status:number):never=>{throw Response.json({ok:false},{status,headers:hubHeaders});};
const readTTL=10*60_000, actionTTL=2*60_000, quotaTTL=15*60_000;
const cookieName="__Host-system_hub";
const cookie=(value:string,maxAge:number)=>cookieName+"="+value+"; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age="+maxAge;
const random=()=>toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
const validNonce=(v:unknown):v is string=>typeof v==="string"&&/^[a-zA-Z0-9_-]{22,64}$/.test(v);
const validPin=(v:unknown):v is string=>typeof v==="string"&&/^\d{8,16}$/.test(v)&&!(/^(\d)\1+$/.test(v))&&!["12345678","87654321","0123456789"].includes(v);
type AuthRow={password_hash:string;password_salt:string;iterations:number;staff_passkey_required:number};
type PinRow={revision:number;pin_hash:string;salt:string;iterations:number};
type Credential=NonNullable<Awaited<ReturnType<typeof loadStaffPasskey>>>;
export type HubContext={env:HubEnv;tenant:string;actor:StaffSession;sessionDigest:string;auth:AuthRow;accountFence:string;pin:PinRow|null;scope:PasskeyScope|null;credential:Credential|null};
const readyPepper=(env:HubEnv)=>typeof env.SYSTEM_HUB_PIN_PEPPER==="string"&&/^[a-f0-9]{64}$/i.test(env.SYSTEM_HUB_PIN_PEPPER);
const pepper=(env:HubEnv)=>readyPepper(env)?env.SYSTEM_HUB_PIN_PEPPER!:fail(503);
const ready=(c:HubContext)=>readyPepper(c.env)&&c.auth.staff_passkey_required===1&&!!c.scope&&!!c.credential&&c.credential.origin===c.scope.origin;
const ownerSQL="EXISTS(SELECT 1 FROM staff_auth_session_records ss JOIN staff s ON s.id=ss.staff_id JOIN staff_auth a ON a.staff_id=s.id LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE ss.tenant_id=? AND ss.staff_id=? AND ss.session_digest=? AND ss.revoked_at_ms IS NULL AND ss.expires_at_ms>? AND ss.created_at_ms>COALESCE(c.revoked_after_ms,0) AND s.role='super_admin' AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1 AND a.password_hash=? AND COALESCE(c.staff_passkey_required,0)=1 AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=s.id) AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes WHERE staff_id=s.id) AND NOT EXISTS(SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=s.id) AND EXISTS(SELECT 1 FROM staff_passkey_credentials p WHERE p.tenant_id=ss.tenant_id AND p.staff_id=s.id AND p.credential_id=? AND p.origin=? AND p.public_key_x=? AND p.public_key_y=?))";
const ownerBind=(c:HubContext,now:number)=>[c.tenant,c.actor.staffId,c.sessionDigest,now,c.auth.password_hash,c.credential!.credential_id,c.credential!.origin,c.credential!.public_key_x,c.credential!.public_key_y] as const;
async function hmac(env:HubEnv,value:unknown){
 const key=await crypto.subtle.importKey("raw",Uint8Array.from(pepper(env).match(/../g)!,n=>parseInt(n,16)),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const sig=await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(JSON.stringify(value)));
 return Array.from(new Uint8Array(sig),x=>x.toString(16).padStart(2,"0")).join("");
}
const scoped=(c:HubContext,purpose:string,v:string)=>hmac(c.env,["system-hub-v1",c.tenant,c.actor.staffId,c.sessionDigest,purpose,v]);
const pinMaterial=(c:HubContext,pin:string)=>hmac(c.env,["system-hub-pin-v1",c.tenant,c.actor.staffId,pin]);
export async function hubContext(env:HubEnv,request:Request):Promise<HubContext>{
 const actor=await getStaffSession(env,request,false,{throwOnError:true});
 if(!actor||!await platformSettingsOwner(env,actor))return fail(actor?403:401);
 const tenant=paymentPortalTenant(env),token=readSessionToken(request);
 if(!tenant||env.STAFF_SESSION_D1_MODE!=="authoritative"||!token)return fail(403);
 const sessionDigest=await digestHex(token),now=Date.now();
 // Independently check the canonical authoritative session record even on
 // the entry/configuration surface; never trust an old client role or cache.
 const session=await env.DB.prepare("SELECT 1 FROM staff_auth_session_records ss JOIN staff s ON s.id=ss.staff_id LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE ss.tenant_id=? AND ss.staff_id=? AND ss.session_digest=? AND ss.revoked_at_ms IS NULL AND ss.expires_at_ms>? AND ss.created_at_ms>COALESCE(c.revoked_after_ms,0) AND s.role='super_admin' AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1").bind(tenant,actor.staffId,sessionDigest,now).first();
 if(!session)return fail(403);
 const auth=await env.DB.prepare("SELECT a.password_hash,a.password_salt,a.iterations,COALESCE(c.staff_passkey_required,0) AS staff_passkey_required FROM staff_auth a LEFT JOIN hrm_staff_account_controls c ON c.staff_id=a.staff_id WHERE a.staff_id=?").bind(actor.staffId).first<AuthRow>();
 if(!auth)return fail(403);
 const pin=await env.DB.prepare("SELECT revision,pin_hash,salt,iterations FROM system_hub_pin_credentials WHERE tenant_id=? AND staff_id=?").bind(tenant,actor.staffId).first<PinRow>();
 const scope=auth.staff_passkey_required===1?configuredPasskeyScope(env,actor.staffId,request):null;
 const credential=scope?await loadStaffPasskey(env.DB,scope):null;
 const accountFence=await digestHex(JSON.stringify(["system-hub-account-v1",auth.password_hash,auth.staff_passkey_required,credential?.credential_id,credential?.origin,credential?.public_key_x,credential?.public_key_y]));
 return {env,tenant,actor,sessionDigest,auth,accountFence,pin,scope,credential};
}
function validGrantCookie(request:Request){
 const values=(request.headers.get("Cookie")??"").split(";").map(x=>x.trim()).filter(x=>x.startsWith(cookieName+"="));
 const value=values.length===1?values[0].slice(cookieName.length+1):"";
 return validNonce(value)?value:null;
}
async function entryExpiry(c:HubContext,request:Request){
 if(!c.pin||!ready(c))return null;
 const token=validGrantCookie(request);
 if(!token)return null;
 const digest=await scoped(c,"entry",token),now=Date.now();
 const row=await c.env.DB.prepare("SELECT g.expires_at_ms FROM system_hub_unlock_grants g JOIN system_hub_pin_credentials p ON p.tenant_id=g.tenant_id AND p.staff_id=g.staff_id WHERE g.tenant_id=? AND g.staff_id=? AND g.session_digest=? AND g.grant_digest=? AND g.purpose='entry' AND g.pin_revision=p.revision AND g.account_fence=? AND g.expires_at_ms>? AND g.consumed_at_ms IS NULL AND "+ownerSQL).bind(c.tenant,c.actor.staffId,c.sessionDigest,digest,c.accountFence,now,...ownerBind(c,now)).first<{expires_at_ms:number}>();
 return row?.expires_at_ms??null;
}
export async function hubUnlocked(c:HubContext,request:Request){return (await entryExpiry(c,request))!==null;}
async function reserve(c:HubContext,kind:"pin"|"setup"){
 const bucket="system-hub-"+kind+":"+await hmac(c.env,["hub-quota",c.tenant,c.actor.staffId,kind]),now=Date.now();
 const quota=await c.env.DB.prepare("INSERT INTO staff_auth_login_limits(tenant_id,bucket_key,attempts,expires_at_ms) VALUES(?,?,1,?) ON CONFLICT(tenant_id,bucket_key) DO UPDATE SET attempts=CASE WHEN expires_at_ms<=? THEN 1 ELSE min(attempts+1,6) END,expires_at_ms=CASE WHEN expires_at_ms<=? THEN excluded.expires_at_ms ELSE expires_at_ms END RETURNING attempts").bind(c.tenant,bucket,now+quotaTTL,now,now).first<{attempts:number}>();
 if(!quota||quota.attempts>5)return fail(429);
 return bucket;
}
const clearQuota=(c:HubContext,bucket:string)=>c.env.DB.prepare("DELETE FROM staff_auth_login_limits WHERE tenant_id=? AND bucket_key=?").bind(c.tenant,bucket).run();
async function requirePin(c:HubContext,pin:unknown){
 if(!c.pin||!validPin(pin)||!ready(c))return fail(403);
 const bucket=await reserve(c,"pin");
 if(!await verifyPassword(await pinMaterial(c,pin),c.pin.pin_hash,c.pin.salt,c.pin.iterations))return fail(403);
 await clearQuota(c,bucket);
}
const audit=(c:HubContext,action:string)=>c.env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) SELECT ?,?,'system_hub','staff',? WHERE changes()=1").bind(c.actor.staffId,action,String(c.actor.staffId));
async function boundedBody(request:Request){
 if(!request.body)return fail(400);
 const reader=request.body.getReader(),decoder=new TextDecoder();let size=0,body="",timedOut=false;
 const timer=setTimeout(()=>{timedOut=true;void reader.cancel().catch(()=>{});},8000);
 try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>48000){await reader.cancel();return fail(413);}body+=decoder.decode(part.value,{stream:true});}}finally{clearTimeout(timer);}
 if(timedOut)return fail(408);
 try{const value=JSON.parse(body+decoder.decode());if(!value||typeof value!=="object"||Array.isArray(value))return fail(400);return value as Record<string,unknown>;}catch(e){if(e instanceof Response)throw e;return fail(400);}
}
const currentPinSql="EXISTS(SELECT 1 FROM system_hub_pin_credentials WHERE tenant_id=? AND staff_id=? AND revision=?)";
const revisionBind=(c:HubContext)=>[c.tenant,c.actor.staffId,c.pin?.revision??0] as const;
const capSql="(SELECT count(*) FROM system_hub_unlock_grants WHERE tenant_id=? AND staff_id=? AND expires_at_ms>?)<32";
const grantColumns="tenant_id,staff_id,session_digest,grant_digest,purpose,pin_revision,account_fence,issued_at_ms,expires_at_ms";
const grantWhere="tenant_id=? AND staff_id=? AND session_digest=? AND grant_digest=? AND purpose=? AND pin_revision=? AND account_fence=? AND consumed_at_ms IS NULL AND expires_at_ms>?";
export async function hubAction(env:HubEnv,request:Request,readAudit:(c:HubContext)=>Promise<unknown>){
 if(request.method!=="POST")return fail(405);
 if(!isSameOrigin(request))return fail(403);
 if(request.headers.get("Content-Type")?.split(";")[0]!=="application/json")return fail(415);
 const c=await hubContext(env,request),v=await boundedBody(request),now=Date.now();
 if(!ready(c))return fail(503);
 await env.DB.prepare("DELETE FROM system_hub_unlock_grants WHERE rowid IN (SELECT rowid FROM system_hub_unlock_grants WHERE tenant_id=? AND staff_id=? AND expires_at_ms<=? LIMIT 32)").bind(c.tenant,c.actor.staffId,now-readTTL).run();
 if(v.op==="setup-begin"||v.op==="setup-finish"){
  const purpose=c.pin?"reset":"enroll",scope=c.scope!,credential=c.credential!;
  const bucket=await reserve(c,"setup");
  if(typeof v.password!=="string"||v.password.length>256||!await verifyPassword(v.password,c.auth.password_hash,c.auth.password_salt,c.auth.iterations))return fail(403);
  if(v.op==="setup-begin"){
   const challenge=random(),digest=await scoped(c,purpose,challenge);
   const result=await env.DB.prepare("INSERT INTO system_hub_unlock_grants("+grantColumns+") SELECT ?,?,?,?,?,?,?,?,? WHERE "+ownerSQL+" AND "+capSql).bind(c.tenant,c.actor.staffId,c.sessionDigest,digest,purpose,c.pin?.revision??0,c.accountFence,now,now+actionTTL,...ownerBind(c,now),c.tenant,c.actor.staffId,now).run();
   if(result.meta.changes!==1)return fail(409);
   return Response.json({ok:true,challenge,rpId:scope.rpId,credentialId:credential.credential_id},{headers:hubHeaders});
  }
  if(!validNonce(v.challenge)||!validPin(v.pin)||v.pin!==v.confirmPin||v.password===v.pin||!v.assertion)return fail(400);
  const digest=await scoped(c,purpose,v.challenge);
  const grantBind=[c.tenant,c.actor.staffId,c.sessionDigest,digest,purpose,c.pin?.revision??0,c.accountFence] as const;
  if(!await env.DB.prepare("SELECT 1 FROM system_hub_unlock_grants WHERE "+grantWhere).bind(...grantBind,now).first())return fail(409);
  const nextCounter=await verifyNativeAssertion(scope,v.challenge,{credentialId:credential.credential_id,x:credential.public_key_x,y:credential.public_key_y,signCount:credential.sign_count},v.assertion as AssertionWire).catch(()=>fail(403));
  const hashed=await hashPassword(await pinMaterial(c,v.pin)),commitNow=Date.now();
  const pinUpdate=c.pin?env.DB.prepare("UPDATE system_hub_pin_credentials SET revision=revision+1,pin_hash=?,salt=?,iterations=?,updated_at_ms=? WHERE tenant_id=? AND staff_id=? AND revision=? AND changes()=1").bind(hashed.passwordHash,hashed.passwordSalt,hashed.iterations,commitNow,c.tenant,c.actor.staffId,c.pin.revision)
    :env.DB.prepare("INSERT OR IGNORE INTO system_hub_pin_credentials(tenant_id,staff_id,revision,pin_hash,salt,iterations,updated_at_ms) SELECT ?,?,1,?,?,?,? WHERE changes()=1").bind(c.tenant,c.actor.staffId,hashed.passwordHash,hashed.passwordSalt,hashed.iterations,commitNow);
  const results=await env.DB.batch([
   env.DB.prepare("UPDATE system_hub_unlock_grants SET consumed_at_ms=? WHERE "+grantWhere+" AND "+ownerSQL+" AND EXISTS(SELECT 1 FROM staff_passkey_credentials WHERE tenant_id=? AND staff_id=? AND credential_id=? AND sign_count=?)").bind(commitNow,...grantBind,commitNow,...ownerBind(c,commitNow),c.tenant,c.actor.staffId,credential.credential_id,credential.sign_count),
   env.DB.prepare("UPDATE staff_passkey_credentials SET sign_count=? WHERE tenant_id=? AND staff_id=? AND credential_id=? AND sign_count=? AND changes()=1").bind(nextCounter,c.tenant,c.actor.staffId,credential.credential_id,credential.sign_count),
   pinUpdate,audit(c,"system_hub.pin."+purpose)
  ]);
  if(results.some(x=>x.meta.changes!==1))return fail(409);
  await clearQuota(c,bucket);
  return Response.json({ok:true},{headers:{...hubHeaders,"Set-Cookie":cookie("",0)}});
 }
 if(v.op==="unlock"){
  await requirePin(c,v.pin);
  const token=random(),digest=await scoped(c,"entry",token),commitNow=Date.now();
  const [result]=await env.DB.batch([
   env.DB.prepare("INSERT INTO system_hub_unlock_grants("+grantColumns+") SELECT ?,?,?,?,'entry',?,?,?,? WHERE "+ownerSQL+" AND "+currentPinSql+" AND "+capSql).bind(c.tenant,c.actor.staffId,c.sessionDigest,digest,c.pin!.revision,c.accountFence,commitNow,commitNow+readTTL,...ownerBind(c,commitNow),...revisionBind(c),c.tenant,c.actor.staffId,commitNow),
   audit(c,"system_hub.unlock")
  ]);
  if(result.meta.changes!==1)return fail(409);
  return Response.json({ok:true},{headers:{...hubHeaders,"Set-Cookie":cookie(token,readTTL/1000)}});
 }
 if(v.op==="lock"){
  // Revoke Hub grants for this session only. No ERP login is changed.
  await env.DB.prepare("UPDATE system_hub_unlock_grants SET consumed_at_ms=? WHERE tenant_id=? AND staff_id=? AND session_digest=? AND consumed_at_ms IS NULL").bind(now,c.tenant,c.actor.staffId,c.sessionDigest).run();
  return Response.json({ok:true},{headers:{...hubHeaders,"Set-Cookie":cookie("",0)}});
 }
 if(v.op==="audit-review"){
  if(!await hubUnlocked(c,request)||v.confirm!==true||!validNonce(v.nonce))return fail(403);
  await requirePin(c,v.pin);
  const digest=await scoped(c,"audit-review",v.nonce),commitNow=Date.now(),entry=await scoped(c,"entry",validGrantCookie(request)!);
  const [inserted,consumed]=await env.DB.batch([
   env.DB.prepare("INSERT OR IGNORE INTO system_hub_unlock_grants("+grantColumns+") SELECT ?,?,?,?,'audit-review',?,?,?,? WHERE "+ownerSQL+" AND "+currentPinSql+" AND EXISTS(SELECT 1 FROM system_hub_unlock_grants WHERE "+grantWhere+") AND "+capSql).bind(c.tenant,c.actor.staffId,c.sessionDigest,digest,c.pin!.revision,c.accountFence,commitNow,commitNow+actionTTL,...ownerBind(c,commitNow),...revisionBind(c),c.tenant,c.actor.staffId,c.sessionDigest,entry,"entry",c.pin!.revision,c.accountFence,commitNow,c.tenant,c.actor.staffId,commitNow),
   env.DB.prepare("UPDATE system_hub_unlock_grants SET consumed_at_ms=? WHERE "+grantWhere+" AND changes()=1").bind(commitNow,c.tenant,c.actor.staffId,c.sessionDigest,digest,"audit-review",c.pin!.revision,c.accountFence,commitNow),
   audit(c,"system_hub.audit.review")
  ]);
  if(inserted.meta.changes!==1||consumed.meta.changes!==1||!await hubUnlocked(c,request))return fail(409);
  return Response.json({ok:true,audit:await readAudit(c)},{headers:hubHeaders});
 }
 return fail(400);
}
export async function hubStatus(env:HubEnv,request:Request){
 const c=await hubContext(env,request),expiresAt=await entryExpiry(c,request);
 return {c,status:{ready:ready(c),pinConfigured:!!c.pin,unlocked:expiresAt!==null,passkeyReady:!!c.scope&&!!c.credential&&c.credential.origin===c.scope.origin,expiresAt}};
}

/** A direct native owner route may only be used with the existing, current
 * session-bound PIN grant. Unlock/setup endpoints themselves remain outside
 * this fence, so an owner can recover access through the normal Hub flow. */
export async function requireHubEntry(env:HubEnv,request:Request){
 const c=await hubContext(env,request);
 if(!await hubUnlocked(c,request))return fail(403);
 return c;
}
/** Exact current entry cookie + authoritative account fence, reusable inside
 * native SQL writes; optional fresh PIN is verified for each sensitive
 * license mutation and never returned or logged. */
export async function hubNativeFence(c:HubContext,request:Request,pin?:unknown,confirmPin=false){
 if(!await hubUnlocked(c,request))return fail(403);
 if(confirmPin)await requirePin(c,pin);
 const token=validGrantCookie(request);if(!token||!c.pin||!ready(c))return fail(403);
 const now=Date.now(),digest=await scoped(c,"entry",token);
 if(!await hubUnlocked(c,request))return fail(403);
 return {sql:"("+ownerSQL+" AND "+currentPinSql+" AND EXISTS(SELECT 1 FROM system_hub_unlock_grants WHERE "+grantWhere+"))",
  args:[...ownerBind(c,now),...revisionBind(c),c.tenant,c.actor.staffId,c.sessionDigest,digest,"entry",c.pin.revision,c.accountFence,now]};
}
