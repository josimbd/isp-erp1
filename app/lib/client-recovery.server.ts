/** A client who forgot the portal password proves it with a code sent to the
 * phone or email the ISP already holds. Answers never say whether an account exists. */
import {digestHex,type AuthEnv} from "./auth.server";
import {setClientPassword} from "./client-auth.server";
import {sendRecoveryCode,type RecoveryEnv} from "./recovery-code.server";
import {managedOtpEmail,sendOtpEmail} from "./send-code.server";

export type ClientRecoveryEnv=RecoveryEnv&AuthEnv;
const ttl=300,headers={"Cache-Control":"no-store"};
const reply=(success:boolean,text:string,status=200)=>Response.json(success?{success,message:text}:{success,error:text},{status,headers});
const account=(env:ClientRecoveryEnv,code:string)=>env.DB.prepare(
 "SELECT c.id,c.phone,c.email FROM customers c JOIN customer_portal_auth a ON a.customer_id=c.id WHERE upper(c.client_code)=upper(?) AND c.status='active' AND a.is_enabled=1 LIMIT 1"
).bind(code).first<{id:number;phone:string|null;email:string|null}>();
async function limited(env:ClientRecoveryEnv,key:string,max:number){
 const count=Number(await env.CACHE.get(key)||0);
 if(count>=max)return true;
 await env.CACHE.put(key,String(count+1),{expirationTtl:900});
 return false;
}
const codeKey=(id:number)=>"auth:client-reset:"+id;
const codeHash=(id:number,code:string)=>digestHex("client-reset|"+id+"|"+code);

export async function requestClientCode(env:ClientRecoveryEnv,request:Request,identity:string){
 const code=identity.trim().slice(0,40),ip=request.headers.get("CF-Connecting-IP")||"unknown";
 if(!code)return reply(false,"Enter your user ID.",400);
 if(await limited(env,"auth:client-reset-ask:"+await digestHex(code.toUpperCase()),3)||await limited(env,"auth:client-reset-ip:"+await digestHex(ip),10))
  return reply(false,"Too many requests. Try again later.",429);
 const found=await account(env,code);
 if(found){
  const otp=String(crypto.getRandomValues(new Uint32Array(1))[0]%1_000_000).padStart(6,"0");
  await env.CACHE.put(codeKey(found.id),await codeHash(found.id,otp),{expirationTtl:ttl});
  // The owner has enabled a separate email account for registered addresses.
  // A provider timeout may still deliver the same code, so keep its expiry and
  // do not send another email or SMS for this attempt.
  const mail=managedOtpEmail(env)&&found.email
   ?await sendOtpEmail(env,{to:found.email,subject:"Password reset code",text:"Your password reset code (5 minutes) is "+otp+". Do not share it."})
   :null;
  if(mail!=="accepted"&&mail!=="unknown"&&!await sendRecoveryCode(env,{email:mail===null?found.email:null,mobile:found.phone},otp))await env.CACHE.delete(codeKey(found.id));
 }
 return reply(true,"If the account details match, a code has been sent.");
}
export async function completeClientReset(env:ClientRecoveryEnv,request:Request,identity:string,otp:string,password:string){
 const code=identity.trim().slice(0,40),ip=request.headers.get("CF-Connecting-IP")||"unknown";
 const wrong=()=>reply(false,"This code is invalid or expired.",400);
 if(!code||!/^\d{6}$/.test(otp))return wrong();
 if(await limited(env,"auth:client-reset-try:"+await digestHex(code.toUpperCase()),5)||await limited(env,"auth:client-reset-try-ip:"+await digestHex(ip),20))
  return reply(false,"Too many OTP attempts. Request a new code later.",429);
 const found=await account(env,code);
 if(!found||await env.CACHE.get(codeKey(found.id))!==await codeHash(found.id,otp))return wrong();
 await env.CACHE.delete(codeKey(found.id));
 // Also ends every open portal session for this client.
 await setClientPassword(env,found.id,password);
 return reply(true,"Password updated. Please sign in again.");
}
