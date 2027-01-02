import {resolveKioskDevice,kioskMembershipGuard,kioskGuardBindings,type KioskContext} from "./hrm-shared-kiosk.server";
import type {AuthEnv} from "./auth.server";

export const KIOSK_PIN=/^\d{4,8}$/;
const MAX_FAILED=8,WINDOW_MS=5*60000;
const hex=(bytes:Uint8Array)=>Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
type Policy={pin_salt:string;pin_required:number};
export type KioskMember={id:number;name:string;role:string;has_pin:boolean};

/** One tenant salt lets a PIN alone identify its owner with a single slow hash. */
async function pinDigest(pin:string,salt:string){
 const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(pin),{name:"PBKDF2"},false,["deriveBits"]);
 const bytes=Uint8Array.from(salt.match(/../g)!,v=>parseInt(v,16));
 return hex(new Uint8Array(await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:bytes,iterations:100000},key,256)));
}
const readPolicy=(env:AuthEnv,tenant:string)=>env.DB.prepare("SELECT pin_salt,pin_required FROM hrm_kiosk_pin_policies WHERE tenant_id=?").bind(tenant).first<Policy>();
async function ensurePolicy(env:AuthEnv,tenant:string,actor:number){
 await env.DB.prepare("INSERT OR IGNORE INTO hrm_kiosk_pin_policies(tenant_id,pin_salt,updated_by,updated_at_ms) VALUES(?,?,?,?)").bind(tenant,hex(crypto.getRandomValues(new Uint8Array(16))),actor,Date.now()).run();
 const policy=await readPolicy(env,tenant);
 if(!policy)throw Error("Kiosk PIN policy unavailable");
 return policy;
}
// The PIN itself is never logged or returned.
const audit=(env:AuthEnv,actor:number,action:string,entity:string,details:object)=>env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,?,'hrm','kiosk_pin',?,? WHERE changes()=1").bind(actor,action,entity,JSON.stringify(details));

export async function kioskPinSettings(env:AuthEnv,tenant:string){
 const [policy,pins]=await Promise.all([readPolicy(env,tenant),env.DB.prepare("SELECT staff_id FROM hrm_kiosk_pins WHERE tenant_id=?").bind(tenant).all<{staff_id:number}>()]);
 return {required:policy?.pin_required===1,staff:pins.results.map(p=>p.staff_id)};
}
export async function setKioskPin(env:AuthEnv,tenant:string,staffId:number,pin:string,actor:number){
 if(!KIOSK_PIN.test(pin)||/^(\d)\1+$/.test(pin))return {error:"Use a 4 to 8 digit PIN that is not one repeated digit."};
 const {pin_salt}=await ensurePolicy(env,tenant,actor),digest=await pinDigest(pin,pin_salt);
 const taken=await env.DB.prepare("SELECT 1 AS taken FROM hrm_kiosk_pins WHERE tenant_id=? AND pin_digest=? AND staff_id<>?").bind(tenant,digest,staffId).first();
 if(taken)return {error:"This PIN cannot be used. Choose a different one."};
 const [saved]=await env.DB.batch([
  env.DB.prepare("INSERT INTO hrm_kiosk_pins(tenant_id,staff_id,pin_digest,updated_by,updated_at_ms) SELECT ?,s.id,?,?,? FROM staff s WHERE s.id=? AND s.is_active=1 ON CONFLICT(tenant_id,staff_id) DO UPDATE SET pin_digest=excluded.pin_digest,updated_by=excluded.updated_by,updated_at_ms=excluded.updated_at_ms").bind(tenant,digest,actor,Date.now(),staffId),
  audit(env,actor,"hrm.kiosk_pin.set",String(staffId),{staff_id:staffId})
 ]);
 return Number(saved.meta?.changes||0)===1?{}:{error:"Only active staff may have a kiosk PIN."};
}
export async function clearKioskPin(env:AuthEnv,tenant:string,staffId:number,actor:number){
 await env.DB.batch([env.DB.prepare("DELETE FROM hrm_kiosk_pins WHERE tenant_id=? AND staff_id=?").bind(tenant,staffId),audit(env,actor,"hrm.kiosk_pin.clear",String(staffId),{staff_id:staffId})]);
}
export async function requireKioskPin(env:AuthEnv,tenant:string,required:boolean,actor:number){
 await ensurePolicy(env,tenant,actor);
 await env.DB.batch([env.DB.prepare("UPDATE hrm_kiosk_pin_policies SET pin_required=?,updated_by=?,updated_at_ms=? WHERE tenant_id=?").bind(required?1:0,actor,Date.now(),tenant),audit(env,actor,"hrm.kiosk_pin.require",tenant,{required})]);
}

/** Allow-listed, active employees of this registered browser. */
export async function kioskRoster(env:AuthEnv,kiosk:KioskContext){
 const [members,settings]=await Promise.all([
  env.DB.prepare("SELECT DISTINCT s.id,s.name,s.role FROM hrm_device_employee_mappings m JOIN staff s ON s.id=m.staff_id LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE m.device_id=? AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1 ORDER BY s.name,s.id LIMIT 500").bind(kiosk.deviceId).all<{id:number;name:string;role:string}>(),
  kioskPinSettings(env,kiosk.tenantId)
 ]);
 const pins=new Set(settings.staff);
 return {pinRequired:settings.required,members:members.results.map(m=>({...m,has_pin:pins.has(m.id)})) as KioskMember[]};
}
const denied=(error:string,status=403)=>Response.json({success:false,error},{status,headers:{"Cache-Control":"no-store"}});

/** Selected name, PIN, or both. A staff member who has a PIN must always enter it. */
export async function identifyKioskStaff(env:AuthEnv,request:Request,staffValue:unknown,pinValue:unknown):Promise<{kiosk:KioskContext;staffId:number;name:string;role:string}|Response>{
 const kiosk=await resolveKioskDevice(env,request).catch(()=>null);
 if(!kiosk)return denied("This browser is not a registered attendance kiosk. Ask Admin.");
 const pin=String(pinValue??"").trim(),chosen=Number(staffValue||0),{tenantId,deviceId}=kiosk;
 const {pinRequired,members}=await kioskRoster(env,kiosk);
 let staffId=chosen;
 if(pin){
  const now=Date.now();
  // Count before checking so parallel guesses share one limit.
  const counted=await env.DB.prepare("INSERT INTO hrm_kiosk_pin_attempts(tenant_id,device_id,failed,window_ends_ms) VALUES(?,?,1,?) ON CONFLICT(tenant_id,device_id) DO UPDATE SET failed=CASE WHEN window_ends_ms<=? THEN 1 ELSE failed+1 END,window_ends_ms=CASE WHEN window_ends_ms<=? THEN excluded.window_ends_ms ELSE window_ends_ms END RETURNING failed").bind(tenantId,deviceId,now+WINDOW_MS,now,now).first<{failed:number}>();
  if(!counted||counted.failed>MAX_FAILED)return denied("Too many wrong PIN attempts. Please wait five minutes.",429);
  const policy=KIOSK_PIN.test(pin)?await readPolicy(env,tenantId):null;
  const owner=policy?await env.DB.prepare("SELECT staff_id FROM hrm_kiosk_pins WHERE tenant_id=? AND pin_digest=?").bind(tenantId,await pinDigest(pin,policy.pin_salt)).first<{staff_id:number}>():null;
  if(!owner||(chosen&&owner.staff_id!==chosen)||!members.some(m=>m.id===owner.staff_id))return denied("PIN did not match. Please try again.",401);
  await env.DB.prepare("UPDATE hrm_kiosk_pin_attempts SET failed=MAX(0,failed-1) WHERE tenant_id=? AND device_id=?").bind(tenantId,deviceId).run();
  staffId=owner.staff_id;
 }
 const member=members.find(m=>m.id===staffId);
 if(!member)return denied(chosen?"You are not on this kiosk's access list. Ask Admin.":"Choose your name or enter your PIN.",chosen?403:400);
 if(!pin&&(pinRequired||member.has_pin))return denied(member.has_pin?"Enter your PIN to continue.":"Your kiosk PIN is not set yet. Ask Admin.",401);
 if(!await env.DB.prepare("SELECT 1 AS allowed WHERE "+kioskMembershipGuard).bind(...kioskGuardBindings(kiosk,staffId)).first())return denied("This kiosk is not authorized for you. Ask Admin.");
 return {kiosk,staffId,name:member.name,role:member.role};
}
