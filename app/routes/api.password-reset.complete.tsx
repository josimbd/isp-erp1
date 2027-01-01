import type { ActionFunctionArgs } from "react-router";
import { digestHex,hashPassword,isSameOrigin } from "../lib/auth.server";
import { completeClientReset, type ClientRecoveryEnv } from "../lib/client-recovery.server";
type Env={DB:D1Database;CACHE:KVNamespace};
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed"},{status:405});
 if(!isSameOrigin(request))return Response.json({success:false,error:"Invalid request origin"},{status:403});
 const env=context.cloudflare.env as Env;let body:any;try{body=await request.json();}catch{return Response.json({success:false,error:"Invalid request"},{status:400});}
 const password=typeof body?.password==="string"?body.password:"";
 if(password.length<12||password.length>256)return Response.json({success:false,error:"Use a password of at least 12 characters."},{status:400});
 if(body?.account==="client")return completeClientReset(env as unknown as ClientRecoveryEnv,request,String(body.identity??""),String(body.otp??"").trim(),password);
 let reset:{id:number;staff_id:number}|null=null;
 if(body?.channel==="mobile"){
  const phone=typeof body?.identity==="string"?body.identity.trim().slice(0,30):"";
  const otp=typeof body?.otp==="string"?body.otp.trim():"";
  if(!/^\+?[0-9]{8,16}$/.test(phone)||!/^\d{6}$/.test(otp))return Response.json({success:false,error:"Enter the registered mobile number and six-digit OTP."},{status:400});
  const digits=phone.replace(/\D/g,"");const local=digits.startsWith("00880")?"0"+digits.slice(5):digits.startsWith("880")?"0"+digits.slice(3):digits;const intl=local.startsWith("0")?"880"+local.slice(1):local;
  const ip=request.headers.get("CF-Connecting-IP")||"unknown";
  const attemptKeys=await Promise.all(["phone|"+local,"ip|"+ip].map(async value=>"auth:otp-complete:"+await digestHex(value)));
  const attempts=await Promise.all(attemptKeys.map(async key=>Number(await env.CACHE.get(key)||0)));
  if(attempts[0]>=5||attempts[1]>=20)return Response.json({success:false,error:"Too many OTP attempts. Request a new code later."},{status:429,headers:{"Retry-After":"300","Cache-Control":"no-store"}});
  await Promise.all(attemptKeys.map((key,i)=>env.CACHE.put(key,String(attempts[i]+1),{expirationTtl:300})));
  const staff=await env.DB.prepare("SELECT id FROM staff WHERE replace(replace(replace(phone,'+',''),' ',''),'-','') IN (?,?,?) AND is_active=1 LIMIT 1").bind(digits,local,intl).first<{id:number}>();
  if(!staff)return Response.json({success:false,error:"This reset link or OTP is invalid or expired."},{status:400});
  const otpHash=await digestHex("mobile-reset|"+staff.id+"|"+otp);
  reset=await env.DB.prepare("SELECT id,staff_id FROM staff_password_resets WHERE staff_id=? AND channel='mobile' AND token_hash=? AND used_at IS NULL AND expires_at>datetime('now') ORDER BY id DESC LIMIT 1").bind(staff.id,otpHash).first<{id:number;staff_id:number}>();
 }else{
  const token=typeof body?.token==="string"?body.token:"";
  if(!/^[0-9a-f]{64}$/i.test(token))return Response.json({success:false,error:"This reset link is invalid or expired."},{status:400});
  const tokenHash=await digestHex(token);
  reset=await env.DB.prepare("SELECT id,staff_id FROM staff_password_resets WHERE token_hash=? AND channel='email' AND used_at IS NULL AND expires_at>datetime('now') LIMIT 1").bind(tokenHash).first<{id:number;staff_id:number}>();
 }
 if(!reset)return Response.json({success:false,error:"This reset link or OTP is invalid or expired."},{status:400});
 const hashed=await hashPassword(password);
 const result=await env.DB.prepare("UPDATE staff_password_resets SET used_at=datetime('now') WHERE id=? AND used_at IS NULL AND expires_at>datetime('now')").bind(reset.id).run();
 if(!result.meta.changes)return Response.json({success:false,error:"This reset link or OTP has already been used."},{status:400});
 // Advance the canonical account revocation fence with the password change.
 // Both D1-authoritative and legacy KV sessions check this fence on every use.
 await env.DB.batch([
  env.DB.prepare("UPDATE staff_auth SET password_hash=?,password_salt=?,iterations=? WHERE staff_id=?").bind(hashed.passwordHash,hashed.passwordSalt,hashed.iterations,reset.staff_id),
  env.DB.prepare("INSERT INTO hrm_staff_account_controls(staff_id,revoked_after_ms,password_created_at) VALUES(?,?,datetime('now')) ON CONFLICT(staff_id) DO UPDATE SET revoked_after_ms=max(revoked_after_ms,excluded.revoked_after_ms),password_created_at=excluded.password_created_at,changed_at=datetime('now')").bind(reset.staff_id,Date.now()),
  env.DB.prepare("UPDATE staff_password_resets SET used_at=datetime('now') WHERE staff_id=? AND used_at IS NULL").bind(reset.staff_id)
 ]);
 let cursor:string|undefined;
 do{const page=await env.CACHE.list({prefix:"auth:session:",cursor});cursor=page.list_complete?undefined:page.cursor;for(const item of page.keys){const raw=await env.CACHE.get(item.name);if(!raw)continue;try{if(Number(JSON.parse(raw).staffId)===Number(reset.staff_id))await env.CACHE.delete(item.name);}catch{await env.CACHE.delete(item.name);}}}while(cursor);
 await env.DB.prepare("INSERT INTO staff_login_activity(staff_id,event_type,ip_address,user_agent) VALUES(?,'password_reset',?,?)").bind(reset.staff_id,request.headers.get("CF-Connecting-IP")||"unknown",(request.headers.get("User-Agent")||"").slice(0,512)).run();
 return Response.json({success:true,message:"Password updated. Please sign in again."},{headers:{"Cache-Control":"no-store"}});
}
