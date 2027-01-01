import type { ActionFunctionArgs } from "react-router";
import { digestHex, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { canSendCode, sendRecoveryCode, type RecoveryEnv } from "../lib/recovery-code.server";
import { managedOtpEmail, otpEmailConfigured, sendOtpEmail } from "../lib/send-code.server";
import { telegramChat } from "../lib/telegram-link.server";
import { requestClientCode } from "../lib/client-recovery.server";
type Env = RecoveryEnv & AuthEnv & { APP_BASE_URL?:string };
const generic={success:true,message:"If the account details match, recovery instructions will be sent."};
function hex(bytes:Uint8Array){return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST") return Response.json({success:false,error:"Method not allowed"},{status:405});
 if(!isSameOrigin(request)) return Response.json({success:false,error:"Invalid request origin"},{status:403});
 const env=context.cloudflare.env as Env;
 let body:any; try{body=await request.json();}catch{return Response.json({success:false,error:"Invalid request"},{status:400});}
 if(body?.account==="client") return requestClientCode(env,request,typeof body.identity==="string"?body.identity:"");
 const channel=body?.channel==="mobile"?"mobile":"email";
 const identity=typeof body?.identity==="string"?body.identity.trim().slice(0,254):"";
 if(!identity) return Response.json({success:false,error:"Enter your email or mobile number."},{status:400});
 if(channel==="mobile"&&!canSendCode(env)) return Response.json({success:false,error:"Mobile recovery needs a connected WhatsApp or SMS gateway. Please use Email recovery for now."},{status:503,headers:{"Cache-Control":"no-store"}});
 const mail=managedOtpEmail(env)||otpEmailConfigured(env)?env:env.OTP_DEFAULT;
 if(channel==="email"&&(!mail||!otpEmailConfigured(mail))) return Response.json({success:false,error:"Email recovery is not configured yet. Please contact the system administrator."},{status:503,headers:{"Cache-Control":"no-store"}});
 const ip=request.headers.get("CF-Connecting-IP")||"unknown";
 const identityHash=await digestHex(channel+"|"+identity.toLowerCase());
 const ipHash=await digestHex("reset-ip|"+ip);
 const key="auth:reset:"+ipHash+":"+identityHash;
 const count=Number(await env.CACHE.get(key)||0);
 if(count>=5) return Response.json({success:false,error:"Too many requests. Try again later."},{status:429,headers:{"Retry-After":"900","Cache-Control":"no-store"}});
 await env.CACHE.put(key,String(count+1),{expirationTtl:900});
 const staff=channel==="email"
  ? await env.DB.prepare("SELECT id,name,email,phone FROM staff WHERE lower(email)=lower(?) AND is_active=1 LIMIT 1").bind(identity).first<any>()
  : await (async()=>{const digits=identity.replace(/\D/g,"");const local=digits.startsWith("00880")?"0"+digits.slice(5):digits.startsWith("880")?"0"+digits.slice(3):digits;const intl=local.startsWith("0")?"880"+local.slice(1):local;return env.DB.prepare("SELECT id,name,email,phone FROM staff WHERE replace(replace(replace(phone,'+',''),' ',''),'-','') IN (?,?,?) AND is_active=1 LIMIT 1").bind(digits,local,intl).first<any>();})();
 if(!staff) return Response.json(generic,{headers:{"Cache-Control":"no-store"}});
 const raw=hex(crypto.getRandomValues(new Uint8Array(32)));
 const tokenHash=await digestHex(raw);
 await env.DB.prepare("UPDATE staff_password_resets SET used_at=datetime('now') WHERE staff_id=? AND used_at IS NULL").bind(staff.id).run();
 await env.DB.prepare("INSERT INTO staff_password_resets(staff_id,channel,token_hash,expires_at) VALUES(?,?,?,datetime('now','+5 minutes'))").bind(staff.id,channel,tokenHash).run();
 const base=(managedOtpEmail(env)?new URL(request.url).origin:env.APP_BASE_URL||new URL(request.url).origin).replace(/\/$/,"");
 if(channel==="email"){
  const url=base+"/forgot-password?token="+encodeURIComponent(raw);
  const name=String(staff.name||"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]!));
  const sent=await sendOtpEmail(mail!,{to:staff.email,subject:"Password reset",text:"Use this secure link to reset your password in the next 5 minutes: "+url+"\nIf you did not request this, ignore this email.",html:"<p>Hello "+name+",</p><p>Use this secure link to reset your password. It expires in 5 minutes and works once.</p><p><a href=\""+url+"\">Reset password</a></p><p>If you did not request this, ignore this email.</p>"});
  if(sent==="rejected"){await env.DB.prepare("UPDATE staff_password_resets SET used_at=datetime('now') WHERE token_hash=?").bind(tokenHash).run();return Response.json(generic,{headers:{"Cache-Control":"no-store"}});}
 }else{
  const otp=String(crypto.getRandomValues(new Uint32Array(1))[0]%1000000).padStart(6,"0");
  const otpHash=await digestHex("mobile-reset|"+staff.id+"|"+otp);
  await env.DB.prepare("UPDATE staff_password_resets SET token_hash=? WHERE token_hash=?").bind(otpHash,tokenHash).run();
  if(!await sendRecoveryCode(env,{email:staff.email,mobile:staff.phone,telegram:await telegramChat(env,staff.id)},otp)){await env.DB.prepare("UPDATE staff_password_resets SET used_at=datetime('now') WHERE token_hash=?").bind(otpHash).run();return Response.json({success:false,error:"The code could not be sent. Please try Email recovery."},{status:503});}
 }
 return Response.json(generic,{headers:{"Cache-Control":"no-store"}});
}
