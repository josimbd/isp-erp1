import {digestHex,type AuthEnv} from "./auth.server";
import {paymentPortalTenant} from "./payment-tenant-policy.server";

const COOKIE="__Host-erp-attendance-kiosk";
export const sharedKioskVendorLabel="Shared Kiosk";
export type KioskContext={tenantId:string;deviceId:number;tokenDigest:string};
export const kioskMembershipGuard="EXISTS(SELECT 1 FROM hrm_shared_browser_kiosks k JOIN hrm_attendance_devices d ON d.id=k.device_id JOIN hrm_device_employee_mappings m ON m.device_id=d.id JOIN staff s ON s.id=m.staff_id LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE k.tenant_id=? AND k.device_id=? AND k.token_digest=? AND k.enabled=1 AND k.expires_at_ms>? AND d.vendor='Other' AND d.vendor_label=? AND d.status<>'disabled' AND d.ingest_enabled=0 AND m.staff_id=? AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1)";
export function kioskGuardBindings(kiosk:KioskContext,staffId:number,now=Date.now()){return [kiosk.tenantId,kiosk.deviceId,kiosk.tokenDigest,now,sharedKioskVendorLabel,staffId] as const;}
export function kioskTenant(env:AuthEnv){return paymentPortalTenant(env);}
/** The registered browser itself, before any employee is identified. */
export async function resolveKioskDevice(env:AuthEnv,request:Request):Promise<KioskContext|null>{
 const cookies=(request.headers.get("Cookie")||"").split(";").map(s=>s.trim()).filter(s=>s.startsWith(COOKIE+"="));
 if(!cookies.length)return null;
 const token=cookies[0].slice(COOKIE.length+1),tenantId=kioskTenant(env);
 if(cookies.length!==1||!tenantId||!/^[a-f0-9]{64}$/.test(token)||new URL(request.url).protocol!=="https:")throw Error("Kiosk not authorized");
 const tokenDigest=await digestHex(token);
 const row=await env.DB.prepare("SELECT device_id FROM hrm_shared_browser_kiosks WHERE tenant_id=? AND token_digest=? AND enabled=1 AND expires_at_ms>?").bind(tenantId,tokenDigest,Date.now()).first<{device_id:number}>();
 if(!row||!Number.isSafeInteger(row.device_id)||row.device_id<=0)throw Error("Kiosk not authorized");
 return {tenantId,deviceId:row.device_id,tokenDigest};
}
export async function resolveSharedKiosk(env:AuthEnv,request:Request,staffId:number):Promise<KioskContext|null>{
 const kiosk=await resolveKioskDevice(env,request);
 if(!kiosk)return null;
 if(!await env.DB.prepare("SELECT 1 AS allowed WHERE "+kioskMembershipGuard).bind(...kioskGuardBindings(kiosk,staffId)).first())throw Error("Kiosk not authorized");
 return kiosk;
}
// Only called by the existing authenticated, admin-only enrollment route.
// The opaque device secret goes into a host-only HttpOnly browser cookie,
// not the JavaScript response, and never grants an employee login.
export async function bindSharedKiosk(env:AuthEnv,request:Request,deviceId:number,actor:number){
 const tenant=kioskTenant(env);
 if(!tenant||new URL(request.url).protocol!=="https:")throw Error("Verified installation required");
 const token=Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,"0")).join(""),digest=await digestHex(token),now=Date.now(),ttl=30*86400;
 const result=await env.DB.batch([
  env.DB.prepare("INSERT INTO hrm_shared_browser_kiosks(tenant_id,device_id,token_digest,expires_at_ms,enabled,updated_by,updated_at_ms) SELECT ?,?,?,?,1,?,? WHERE EXISTS(SELECT 1 FROM hrm_attendance_devices d WHERE d.id=? AND d.vendor='Other' AND d.vendor_label=? AND d.status<>'disabled' AND d.ingest_enabled=0 AND EXISTS(SELECT 1 FROM hrm_device_employee_mappings m JOIN staff s ON s.id=m.staff_id WHERE m.device_id=d.id AND s.is_active=1)) ON CONFLICT(tenant_id,device_id) DO UPDATE SET token_digest=excluded.token_digest,expires_at_ms=excluded.expires_at_ms,enabled=1,updated_by=excluded.updated_by,updated_at_ms=excluded.updated_at_ms").bind(tenant,deviceId,digest,now+ttl*1000,actor,now,deviceId,sharedKioskVendorLabel),
  env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) SELECT ?,'hrm.kiosk.bind','hrm','attendance_device',? WHERE EXISTS(SELECT 1 FROM hrm_shared_browser_kiosks WHERE tenant_id=? AND device_id=? AND token_digest=?)").bind(actor,String(deviceId),tenant,deviceId,digest)
 ]);
 if(result.length!==2||result.some(r=>Number(r.meta?.changes||0)!==1))throw Error("Add authorized employees and register an eligible kiosk first");
 return COOKIE+"="+token+"; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age="+ttl;
}
export async function disableSharedKiosk(env:AuthEnv,deviceId:number,actor:number){
 const tenant=kioskTenant(env);if(!tenant)throw Error("Verified installation required");
 const now=Date.now();
 await env.DB.batch([
  env.DB.prepare("UPDATE hrm_shared_browser_kiosks SET enabled=0,updated_by=?,updated_at_ms=? WHERE tenant_id=? AND device_id=?").bind(actor,now,tenant,deviceId),
  env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) VALUES(?,'hrm.kiosk.disable','hrm','attendance_device',?)").bind(actor,String(deviceId))
 ]);
}
