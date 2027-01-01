import {loginFix,loginLocationRequired} from "./login-location.server";
import {totpEnabled,verifyTotp} from "./totp.server";
import {checkNetworkGuard} from "./staff-network-guard.server";
import type { ActionFunctionArgs } from "react-router";
import { interactiveStaff,createAdminSession,digestHex,isSameOrigin,sessionCookie,staffGeoPolicyMode,verifyPassword,reserveStaffLoginQuota,retrySessionRead,type AuthEnv } from "./auth.server";
import {assessLoginLocation,geoLoginDecision,type LoginSite} from "./hrm-login-geofence";
import {configuredPasskeyScope,readPasskeyRequirement,loadStaffPasskey,issueNativeChallenge,consumeNativeAssertion,consumeNativeRecoveryCode} from "./staff-webauthn.server";
const LOGIN_WINDOW_SECONDS=900,MAX_EMAIL_IP_ATTEMPTS=8,MAX_IP_ATTEMPTS=40;
export async function handleStaffLogin(args:ActionFunctionArgs){return staffLoginAttempt(args);}
// Server-only fail-closed entry point for an ambiguous unified-mobile ID. Reuse
// the existing throttle, GPS validation and failure audit without ever checking
// credentials or issuing a session. No request field controls this decision.
export async function rejectStaffLoginAttempt(args:ActionFunctionArgs){return staffLoginAttempt(args,true);}
async function staffLoginAttempt({request,context}:ActionFunctionArgs,denyAuthentication=false){
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed"},{status:405});
 if(!(request.headers.get("Content-Type")||"").toLowerCase().includes("application/json"))return Response.json({success:false,error:"JSON request body required"},{status:415});
 if(!isSameOrigin(request))return Response.json({success:false,error:"Invalid request origin"},{status:403});
 const env=context.cloudflare.env as AuthEnv;let body:any;try{body=await request.json();}catch{return Response.json({success:false,error:"Invalid request body"},{status:400});}
 const email=typeof body?.email==="string"?body.email.trim().toLowerCase().slice(0,254):"",password=typeof body?.password==="string"?body.password:"",rememberMe=body?.rememberMe===true||request.headers.get("X-Jupiter-Mobile")==="1";
 if(!email||!password||password.length>256)return Response.json({success:false,error:"Login ID/email and password are required"},{status:400});
 const required=await loginLocationRequired(env).catch(()=>true);
 const fix=loginFix(body);
 if(!fix&&required)return Response.json({success:false,locationRequired:true,error:"Location permission and a valid location fix are required to sign in."},{status:400,headers:{"Cache-Control":"no-store"}});
 // Old clients may still send GPS while OFF. Discard it unless an employee
 // has a mandatory duty area. Never record a missing position as (0,0).
 const auditFix=required?fix:null;
 const lat=auditFix?.lat??null,lon=auditFix?.lon??null,accuracy=auditFix?.accuracy??null;
 const ip=request.headers.get("CF-Connecting-IP")||"unknown",ua=(request.headers.get("User-Agent")||"").slice(0,512);
 const [emailIpDigest,ipDigest]=await Promise.all([digestHex(ip+"|"+email),digestHex(ip)]);
 const throttleKey="auth:login-attempt:"+emailIpDigest,ipThrottleKey="auth:login-ip:"+ipDigest;
 let d1Quota:boolean|null,attempts=0,ipAttempts=0;
 try{
  d1Quota=await reserveStaffLoginQuota(env,emailIpDigest,ipDigest);
  if(d1Quota===null){
   const [a,b]=await Promise.all([retrySessionRead(()=>env.CACHE.get(throttleKey)),retrySessionRead(()=>env.CACHE.get(ipThrottleKey))]);
   attempts=Number(a||0);ipAttempts=Number(b||0);
   if(!Number.isSafeInteger(attempts)||attempts<0||!Number.isSafeInteger(ipAttempts)||ipAttempts<0)throw Error("Invalid login quota");
  }
 }catch{return Response.json({success:false,error:"Login verification temporarily unavailable; retry shortly",retryable:true},{status:503,headers:{"Cache-Control":"no-store","Retry-After":"10"}});}
 if(d1Quota===false||(d1Quota===null&&(attempts>=MAX_EMAIL_IP_ATTEMPTS||ipAttempts>=MAX_IP_ATTEMPTS))){
  await env.DB.prepare("INSERT INTO staff_login_activity(staff_id,event_type,ip_address,user_agent,latitude,longitude,location_accuracy,actor_type,actor_identifier) VALUES(NULL,'login_failed',?,?,?,?,?,'staff',?)").bind(ip,ua,lat,lon,accuracy,email).run();
  return Response.json({success:false,error:"Too many login attempts. Try again in 15 minutes."},{status:429,headers:{"Retry-After":String(LOGIN_WINDOW_SECONDS),"Cache-Control":"no-store"}});
 }
 // Bind the session to the start of the credential check so a concurrent
 // revocation also invalidates an in-flight login.
 const startedAt=Date.now();
 const staff=denyAuthentication?null:await env.DB.prepare("SELECT s.id,s.name,s.email,s.role,s.is_active,COALESCE(c.login_enabled,1) AS login_enabled,COALESCE(c.revoked_after_ms,0) AS revoked_after_ms,a.password_hash,a.password_salt,a.iterations FROM staff s JOIN staff_auth a ON a.staff_id=s.id LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE lower(COALESCE(c.login_id,s.email))=? LIMIT 1").bind(email).first<any>();
 const valid=!!staff&&await verifyPassword(password,staff.password_hash,staff.password_salt,staff.iterations);
 if(!valid||!staff){
  if(d1Quota===null)await Promise.all([env.CACHE.put(throttleKey,String(attempts+1),{expirationTtl:LOGIN_WINDOW_SECONDS}),env.CACHE.put(ipThrottleKey,String(ipAttempts+1),{expirationTtl:LOGIN_WINDOW_SECONDS})]);
  await env.DB.prepare("INSERT INTO staff_login_activity(staff_id,event_type,ip_address,user_agent,latitude,longitude,location_accuracy,actor_type,actor_identifier) VALUES(NULL,'login_failed',?,?,?,?,?,'staff',?)").bind(ip,ua,lat,lon,accuracy,email).run();
  return Response.json({success:false,error:"Login ID/email or password is incorrect"},{status:401,headers:{"Cache-Control":"no-store"}});
 }
 const disabled=async()=>{
  await env.DB.prepare("INSERT INTO staff_login_activity(staff_id,event_type,ip_address,user_agent,latitude,longitude,location_accuracy,actor_type,actor_identifier) VALUES(?,'login_failed',?,?,?,?,?,'staff',?)").bind(staff.id,ip,ua,lat,lon,accuracy,email).run();
  return Response.json({success:false,code:"STAFF_ACCESS_DISABLED",error:"Your account or permissions are disabled. Please contact administrator."},{status:403,headers:{"Cache-Control":"no-store"}});
 };
 // Only a verified password may reveal the account state.
 if(Number(staff.is_active)!==1||Number(staff.login_enabled)!==1||!(startedAt>Number(staff.revoked_after_ms)))return disabled();
 const administrator=staff.role==="admin"||staff.role==="super_admin";
 let identity;
 try{
  const scoped=administrator&&!!await env.DB.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(staff.id).first();
  identity=await interactiveStaff(env,staff,scoped);
 }catch{
  return Response.json({success:false,error:"Access verification unavailable.",retryable:true},{status:503,headers:{"Cache-Control":"no-store"}});
 }
 if(!identity.permissions.length)return disabled();
 const mode=await staffGeoPolicyMode(env,Number(staff.id));
 const admin=identity.role==="admin"||identity.role==="super_admin";
 const enforced=mode==="block"&&!admin;
 const position=required||enforced?fix:null;
 // Challenge only after password verification, before a single-use factor
 // can be consumed. The global switch never removes a staff block policy.
 if(enforced&&!position)return Response.json({success:false,locationRequired:true,error:"Location permission and a valid location fix are required to sign in."},{status:428,headers:{"Cache-Control":"no-store"}});
 // A required factor is checked in the canonical password path shared by web
 // and mobile. A missing runtime origin or D1 authority cannot downgrade it.
 let mfa:{required:boolean;schemaReady:boolean};
 try{mfa=await readPasskeyRequirement(env,Number(staff.id));}catch{return Response.json({success:false,error:"Account security verification unavailable.",retryable:true},{status:503,headers:{"Cache-Control":"no-store"}});}
 if(mfa.required){
  const scope=configuredPasskeyScope(env,Number(staff.id),request);
  if(!scope)return Response.json({success:false,error:"Account security verification unavailable.",retryable:true},{status:503,headers:{"Cache-Control":"no-store"}});
  try{
   const credential=await loadStaffPasskey(env.DB,scope);
   if(!credential||credential.origin!==scope.origin)throw Error("Credential unavailable");
   if(body?.mfa===undefined){
    const challenge=await issueNativeChallenge(env.DB,scope,"authenticate",staff.password_hash);
    return Response.json({success:false,mfaRequired:true,challenge,rpId:scope.rpId,credentialId:credential.credential_id,error:"Passkey or recovery code required."},{status:428,headers:{"Cache-Control":"no-store"}});
   }
   const verified=body.mfa?.method==="recovery"?await consumeNativeRecoveryCode(env.DB,scope,staff.password_hash,body.mfa.code):body.mfa?.method==="passkey"&&typeof body.mfa.challenge==="string"?await consumeNativeAssertion(env.DB,scope,staff.password_hash,body.mfa.challenge,body.mfa.assertion):false;
   if(!verified)throw Error("Factor invalid");
  }catch{
   await env.DB.prepare("INSERT INTO staff_login_activity(staff_id,event_type,ip_address,user_agent,latitude,longitude,location_accuracy,actor_type,actor_identifier) VALUES(NULL,'login_failed',?,?,?,?,?,'staff',?)").bind(ip,ua,lat,lon,accuracy,email).run();
   // This branch is reached only after a verified password and a required factor.
   return Response.json({success:false,code:"MFA_VERIFICATION_FAILED",error:"Passkey or recovery code verification failed. Use your registered passkey or an unused recovery code."},{status:401,headers:{"Cache-Control":"no-store"}});
  }
 }
 // The authenticator app is the second factor of staff who turned it on and
 // have no passkey. The app's code box or the recovery code box both work.
 else{
  let enrolled:boolean;
  try{enrolled=await totpEnabled(env,Number(staff.id));}catch{return Response.json({success:false,error:"Account security verification unavailable.",retryable:true},{status:503,headers:{"Cache-Control":"no-store"}});}
  if(enrolled){
   if(body?.mfa===undefined)return Response.json({success:false,mfaRequired:true,totpRequired:true,error:"Enter the 6-digit code from your authenticator app."},{status:428,headers:{"Cache-Control":"no-store"}});
   if(!await verifyTotp(env,Number(staff.id),body.mfa?.code).catch(()=>false)){
    if(d1Quota===null)await env.CACHE.put(throttleKey,String(attempts+1),{expirationTtl:LOGIN_WINDOW_SECONDS});
    await env.DB.prepare("INSERT INTO staff_login_activity(staff_id,event_type,ip_address,user_agent,latitude,longitude,location_accuracy,actor_type,actor_identifier) VALUES(NULL,'login_failed',?,?,?,?,?,'staff',?)").bind(ip,ua,lat,lon,accuracy,email).run();
    return Response.json({success:false,code:"MFA_VERIFICATION_FAILED",error:"The authenticator code or backup code is not correct."},{status:401,headers:{"Cache-Control":"no-store"}});
   }
  }
 }
 if(d1Quota===null)await env.CACHE.delete(throttleKey);
 // Approved attendance sites double as employee ERP login zones. Default is alert only;
 // blocking is per employee, explicitly enabled by an authorized administrator.
 const networkBlock=await checkNetworkGuard(env,request,Number(staff.id),identity.role,"login");
 if(networkBlock)return networkBlock;
 if(position){
   const {lat,lon,accuracy}=position;
   const sites=mode==="disabled"?[]:(await env.DB.prepare(`SELECT l.id,l.name,l.latitude,l.longitude,l.radius_m
   FROM hrm_attendance_locations l WHERE l.is_active=1 AND
   (l.branch_id IS NULL OR EXISTS (SELECT 1 FROM staff_branch_scopes b WHERE b.staff_id=? AND b.branch_id=l.branch_id))
   ORDER BY l.id LIMIT 300`).bind(Number(staff.id)).all<LoginSite>()).results;
   const assessed=mode==="disabled"?{verdict:"skipped" as const,nearest_location_id:null,nearest_distance_m:null}:assessLoginLocation(lat,lon,accuracy,sites);
   const decision=geoLoginDecision(mode,assessed.verdict,admin);
   await env.DB.prepare(`INSERT INTO staff_geo_login_events
   (staff_id,policy_mode,verdict,decision,latitude,longitude,accuracy_m,nearest_location_id,nearest_distance_m,ip_address)
   VALUES(?,?,?,?,?,?,?,?,?,?)`).bind(Number(staff.id),mode,assessed.verdict,decision,lat,lon,accuracy,assessed.nearest_location_id,assessed.nearest_distance_m,ip).run();
   if(decision==="block")return Response.json({success:false,error:"Login restricted: your location is outside the approved duty area. Contact your administrator."},
    {status:403,headers:{"Cache-Control":"no-store"}});
 }
 let token:string;
 try{token=await createAdminSession(env,Number(staff.id),rememberMe,!!position&&mode!=="disabled"&&!admin,mfa.schemaReady?{passwordHash:staff.password_hash,passkeyRequired:mfa.required}:undefined,startedAt);}
 catch(error){
  if(error instanceof Error&&error.message==="Account changed; sign in again")return disabled();
  throw error;
 }
 await env.DB.prepare("INSERT INTO staff_login_activity(staff_id,event_type,ip_address,user_agent,latitude,longitude,location_accuracy) VALUES(?,'login',?,?,?,?,?)").bind(Number(staff.id),ip,ua,position?.lat??null,position?.lon??null,position?.accuracy??null).run();
 return Response.json({success:true,user:{name:staff.name,email:staff.email,role:identity.role},...(request.headers.get("X-Jupiter-Mobile")==="1"?{mobileToken:token}:{})},{headers:{"Set-Cookie":sessionCookie(token,rememberMe),"Cache-Control":"no-store"}});
}

