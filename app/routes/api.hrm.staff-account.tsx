import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,hashPassword,isSameOrigin,verifyPassword,type AuthEnv} from "../lib/auth.server";
import {normalizeBangladeshMobile} from "../lib/customer-onboarding-otp.server";
const reply=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"private, no-store","Pragma":"no-cache","X-Content-Type-Options":"nosniff"}});
const asId=(v:unknown)=>Number.isSafeInteger(Number(v))&&Number(v)>0?Number(v):null;
type Account={id:number;name:string;email:string;phone:string|null;role:string;is_active:number;login_id:string|null;login_enabled:number;revoked_after_ms:number;password_created_at:string|null;has_password:number};
const secretAlphabet="ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*";
function randomStrongPassword(){
 const bytes=crypto.getRandomValues(new Uint8Array(32));
 return Array.from(bytes,b=>secretAlphabet[b%secretAlphabet.length]).join("");
}
const securityAdmin=(s:{role:string})=>s.role==="admin"||s.role==="super_admin";
const protectedAccount=(role:string)=>role==="admin"||role==="super_admin";
// Only a Super Admin may manage another Admin's sign-in details. A Super Admin account is never managed by someone else.
const mayManage=(actorRole:string,targetRole:string)=>!protectedAccount(targetRole)||(actorRole==="super_admin"&&targetRole==="admin");
const queryAccount="SELECT s.id,s.name,s.email,s.phone,s.role,s.is_active,c.login_id,COALESCE(c.login_enabled,1) AS login_enabled,COALESCE(c.revoked_after_ms,0) AS revoked_after_ms,c.password_created_at,CASE WHEN a.staff_id IS NULL THEN 0 ELSE 1 END AS has_password FROM staff s LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id LEFT JOIN staff_auth a ON a.staff_id=s.id WHERE s.id=?";
async function accountFor(env:AuthEnv,id:number){
 return env.DB.prepare(queryAccount).bind(id).first<Account>();
}
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return reply({success:false,error:"Authentication required"},401);
 if(!securityAdmin(s))return reply({success:false,error:"Only ERP administrators may view login credentials and status"},403);
 const id=asId(new URL(request.url).searchParams.get("staff_id"));
 if(!id)return reply({success:false,error:"Valid staff ID required"},400);
 const account=await accountFor(env,id);
 if(!account)return reply({success:false,error:"Employee not found"},404);
 return reply({success:true,staff:account,canManage:s.staffId!==id&&!protectedAccount(account.role),canManageAdmin:s.staffId!==id&&protectedAccount(account.role)&&mayManage(s.role,account.role),
  note:"Login ID is a unique sign-in alias, not the internal Staff database ID or Employee Code. Email remains unchanged. Passwords are nonreversible and are never displayed."});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return reply({success:false,error:"Invalid method or origin"},403);
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return reply({success:false,error:"Authentication required"},401);
 if(!securityAdmin(s))return reply({success:false,error:"Only ERP administrators can change account security"},403);
 let input:Record<string,unknown>;
 try{const x=await request.json();if(!x||typeof x!=="object"||Array.isArray(x))throw Error();input=x as Record<string,unknown>}
 catch{return reply({success:false,error:"Valid JSON required"},400);}
 const id=asId(input.staff_id),op=String(input.operation||"");
 if(!id||!["set_login_id","clear_login_id","reset_password","set_login_enabled","revoke_sessions","set_email","set_mobile"].includes(op))
  return reply({success:false,error:"Choose employee and valid account security action"},400);
 if(id===s.staffId)return reply({success:false,error:"Cannot modify your own ERP login and security controls"},403);
 const target=await accountFor(env,id);
 if(!target)return reply({success:false,error:"Employee not found"},404);
 if(!mayManage(s.role,target.role))return reply({success:false,error:"Protected administrator account cannot be modified here"},403);
 // Changing an administrator, or anyone's recovery contact, needs the actor's own password again.
 if(protectedAccount(target.role)||op==="set_email"||op==="set_mobile"){
  const key="staff-account:verify:"+s.staffId,attempts=Number((await env.CACHE.get(key))||0);
  if(attempts>=6)return reply({success:false,error:"Too many attempts. Try again in 15 minutes."},429);
  const own=await env.DB.prepare("SELECT password_hash,password_salt,iterations FROM staff_auth WHERE staff_id=?").bind(s.staffId).first<{password_hash:string;password_salt:string;iterations:number}>();
  const password=typeof input.current_password==="string"?input.current_password:"";
  if(!own||!password||password.length>256||!await verifyPassword(password,own.password_hash,own.password_salt,own.iterations)){
   await env.CACHE.put(key,String(attempts+1),{expirationTtl:900});
   return reply({success:false,error:"Enter your own current password correctly"},403);
  }
  await env.CACHE.delete(key);
 }
 const now=Date.now();
 if(op==="set_email"||op==="set_mobile"){
  const email=op==="set_email",raw=typeof input.value==="string"?input.value.trim():"";
  const value=email?raw.toLowerCase():normalizeBangladeshMobile(raw);
  if(!value||(email?value.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value):!/^[+\d ()-]+$/.test(raw)))
   return reply({success:false,error:"Enter a valid email or Bangladesh mobile number"},400);
  const taken=email
   ?await env.DB.prepare("SELECT 1 FROM staff s LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE s.id<>? AND (lower(s.email)=? OR lower(c.login_id)=?) UNION ALL SELECT 1 FROM customers WHERE lower(trim(portal_username))=? LIMIT 1").bind(id,value,value,value).first()
   :await env.DB.prepare("SELECT 1 FROM staff WHERE id<>? AND substr(replace(replace(replace(replace(replace(phone,' ',''),'-',''),'+',''),'(',''),')',''),-10)=? LIMIT 1").bind(id,value.slice(-10)).first();
  if(taken)return reply({success:false,error:"This contact is already in use"},409);
  const column=email?"email":"phone";
  try{
   await env.DB.batch([
    env.DB.prepare("UPDATE staff SET "+column+"=? WHERE id=?").bind(value,id),
    env.DB.prepare("INSERT INTO hrm_staff_account_controls(staff_id,revoked_after_ms,changed_by) VALUES(?,?,?) ON CONFLICT(staff_id) DO UPDATE SET revoked_after_ms=MAX(COALESCE(hrm_staff_account_controls.revoked_after_ms,0),excluded.revoked_after_ms),changed_by=excluded.changed_by,changed_at=datetime('now')").bind(id,now,s.staffId),
    env.DB.prepare("UPDATE staff_password_resets SET used_at=datetime('now') WHERE staff_id=? AND used_at IS NULL").bind(id),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,?,'security','staff',?,?,?)").bind(s.staffId,"hrm.staff."+column+".change",String(id),JSON.stringify({[column]:email?target.email:target.phone}),JSON.stringify({[column]:value,existing_sessions_revoked:true}))
   ]);
   return reply({success:true,message:(email?"Email":"Mobile number")+" updated; prior sessions revoked."});
  }catch{return reply({success:false,error:"Contact update failed or is already in use"},409);}
 }
 if(op==="set_login_id"){
  const loginId=typeof input.login_id==="string"?input.login_id.trim().toLowerCase():"";
  if(!/^[a-z][a-z0-9._-]{3,31}$/.test(loginId)||["admin","root","system","support","superadmin"].includes(loginId))
   return reply({success:false,error:"Login ID must be unique, start with a letter and have 4–32 letters/numbers/dots/underscores/hyphens"},400);
  const collision=await env.DB.prepare("SELECT id FROM staff WHERE lower(email)=? AND id<>?").bind(loginId,id).first();
  if(collision)return reply({success:false,error:"Login ID matches another account"},409);
  const clientCollision=await env.DB.prepare("SELECT id FROM customers WHERE lower(trim(portal_username))=? LIMIT 1").bind(loginId).first();
  if(clientCollision)return reply({success:false,error:"Login ID is already used in Customer Portal"},409);

  const used=await env.DB.prepare("SELECT staff_id FROM hrm_staff_account_controls WHERE lower(login_id)=? AND staff_id<>?").bind(loginId,id).first();
  if(used)return reply({success:false,error:"Login ID is already taken"},409);
  try{
   await env.DB.batch([
    env.DB.prepare("INSERT INTO hrm_staff_account_controls(staff_id,login_id,revoked_after_ms,changed_by) VALUES(?,?,?,?) ON CONFLICT(staff_id) DO UPDATE SET login_id=excluded.login_id,revoked_after_ms=MAX(COALESCE(hrm_staff_account_controls.revoked_after_ms,0),excluded.revoked_after_ms),changed_by=excluded.changed_by,changed_at=datetime('now')").bind(id,loginId,now,s.staffId),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'hrm.staff.login_id.change','security','staff',?,?,?)").bind(s.staffId,String(id),JSON.stringify({login_id:target.login_id}),JSON.stringify({login_id:loginId,existing_sessions_revoked:true}))
   ]);
   return reply({success:true,message:"Unique staff Login ID updated; prior sessions revoked. Existing email and internal Staff ID unchanged.",login_id:loginId});
  }catch{return reply({success:false,error:"Login ID update failed or ID is already in use"},409);}
 }
 if(op==="clear_login_id"){
  await env.DB.batch([
   env.DB.prepare("INSERT INTO hrm_staff_account_controls(staff_id,login_id,revoked_after_ms,changed_by) VALUES(?,NULL,?,?) ON CONFLICT(staff_id) DO UPDATE SET login_id=NULL,revoked_after_ms=MAX(COALESCE(hrm_staff_account_controls.revoked_after_ms,0),excluded.revoked_after_ms),changed_by=excluded.changed_by,changed_at=datetime('now')").bind(id,now,s.staffId),
   env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'hrm.staff.login_id.clear','security','staff',?,?,?)").bind(s.staffId,String(id),JSON.stringify({login_id:target.login_id}),JSON.stringify({login_id:null,existing_sessions_revoked:true}))
  ]);
  return reply({success:true,message:"Login alias cleared. Existing email remains the sign-in identifier."});
 }
 if(op==="reset_password"){
  const password=randomStrongPassword(),hashed=await hashPassword(password);
  try{
   await env.DB.batch([
    env.DB.prepare("INSERT INTO staff_auth(staff_id,password_hash,password_salt,iterations) VALUES(?,?,?,?) ON CONFLICT(staff_id) DO UPDATE SET password_hash=excluded.password_hash,password_salt=excluded.password_salt,iterations=excluded.iterations").bind(id,hashed.passwordHash,hashed.passwordSalt,hashed.iterations),
    env.DB.prepare("INSERT INTO hrm_staff_account_controls(staff_id,revoked_after_ms,password_created_at,changed_by) VALUES(?, ?, datetime('now'), ?) ON CONFLICT(staff_id) DO UPDATE SET revoked_after_ms=MAX(COALESCE(hrm_staff_account_controls.revoked_after_ms,0),excluded.revoked_after_ms),password_created_at=datetime('now'),changed_by=excluded.changed_by,changed_at=datetime('now')").bind(id,now,s.staffId),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'hrm.staff.password.reset','security','staff',?,?)").bind(s.staffId,String(id),JSON.stringify({credential_rotated:true,existing_sessions_revoked:true}))
   ]);
   return reply({success:true,one_time_password:password,message:"A fresh strong password was issued. Copy and deliver securely now; it cannot be displayed again. All earlier sessions are revoked."});
  }catch{return reply({success:false,error:"Password reset failed; no password is revealed"},500);}
 }
 if(op==="set_login_enabled"){
  if(typeof input.enabled!=="boolean")return reply({success:false,error:"Explicit enabled true or false is required"},400);
  if(input.enabled&&target.is_active!==1)return reply({success:false,error:"Employee is not active. Restore approved employment first; login enable cannot override HR lifecycle."},409);
  if(input.enabled&&!target.has_password)return reply({success:false,error:"Generate a unique password before enabling login"},409);
  await env.DB.batch([
   env.DB.prepare("INSERT INTO hrm_staff_account_controls(staff_id,login_enabled,revoked_after_ms,changed_by) VALUES(?,?,?,?) ON CONFLICT(staff_id) DO UPDATE SET login_enabled=excluded.login_enabled,revoked_after_ms=MAX(COALESCE(hrm_staff_account_controls.revoked_after_ms,0),excluded.revoked_after_ms),changed_by=excluded.changed_by,changed_at=datetime('now')").bind(id,input.enabled?1:0,now,s.staffId),
   env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'hrm.staff.login.toggle','security','staff',?,?,?)").bind(s.staffId,String(id),JSON.stringify({login_enabled:target.login_enabled}),JSON.stringify({login_enabled:input.enabled,existing_sessions_revoked:true}))
  ]);
  return reply({success:true,message:input.enabled?"Login enabled. Staff may sign in if employment remains active.":"Login disabled; all existing sessions revoked."});
 }
 await env.DB.batch([
  env.DB.prepare("INSERT INTO hrm_staff_account_controls(staff_id,revoked_after_ms,changed_by) VALUES(?,?,?) ON CONFLICT(staff_id) DO UPDATE SET revoked_after_ms=MAX(COALESCE(hrm_staff_account_controls.revoked_after_ms,0),excluded.revoked_after_ms),changed_by=excluded.changed_by,changed_at=datetime('now')").bind(id,now,s.staffId),
  env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'hrm.staff.sessions.revoke','security','staff',?,?)").bind(s.staffId,String(id),JSON.stringify({existing_sessions_revoked:true}))
 ]);
 return reply({success:true,message:"All existing staff login sessions revoked; active account may sign in again."});
}
