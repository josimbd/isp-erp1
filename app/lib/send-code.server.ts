/** Sends a one-time code. Channels are tried in cost order: Telegram is free, email
 * has a free allowance, WhatsApp and SMS are paid per message. */
type OtpEmailMessage={to:string;subject:string;text:string;html?:string};
type OtpMailResult="accepted"|"rejected"|"unknown";
export type CodeEnv={RESEND_API_KEY?:string;EMAIL_FROM?:string;
 DB?:unknown;PAYMENT_POLICY_MODE?:string;PAYMENT_POLICY_TENANT_ID?:string;PAYMENT_POLICY_DB?:unknown;JOSLINK_HOSTED_TENANT?:string;STAFF_SESSION_D1_MODE?:string;OTP_EMAIL_ENABLED?:string;OTP_EMAIL_DAILY_CAP?:string;OTP_EMAIL_FROM_NAME?:string;OTP_RESEND_API_KEY?:string;OTP_RESEND_FROM?:string;
 OTP_EMAIL_CF?:SendEmail;OTP_CLOUDFLARE_ACCOUNT_ID?:string;OTP_CLOUDFLARE_API_TOKEN?:string;OTP_CLOUDFLARE_VERIFIED?:string;OTP_CLOUDFLARE_FROM?:string;OTP_CLOUDFLARE_RECIPIENTS?:string;OTP_WHATSAPP_TOKEN?:string;OTP_WHATSAPP_PHONE_ID?:string;OTP_WHATSAPP_TEMPLATE?:string;SMS_GATEWAY_URL?:string;SMS_GATEWAY_TOKEN?:string;TELEGRAM_BOT_TOKEN?:string;TELEGRAM_BOT_NAME?:string};
export type Channel="telegram"|"email"|"whatsapp"|"sms";

const address=(value:string|undefined)=>!!value&&value.length<=254&&/^[^\s@<>;,]+@[^\s@<>;,]+\.[a-z]{2,}$/i.test(value);
export const managedOtpEmail=(env:CodeEnv)=>env.OTP_EMAIL_ENABLED==="true"&&env.PAYMENT_POLICY_MODE==="owner_standalone"&&!env.PAYMENT_POLICY_TENANT_ID&&!env.PAYMENT_POLICY_DB&&!env.JOSLINK_HOSTED_TENANT;
const policyKey="managed_otp_email_v1";
type ManagedPolicy={enabled:boolean;resendOn:boolean;cloudflareOn:boolean;dailyCap:number;revision:number;senderName:string};
type StoredPolicy=Omit<ManagedPolicy,"senderName">&{senderName?:string};
const validSenderName=(value:unknown):value is string=>typeof value==="string"&&value.length<=100&&value.trim()===value&&/^[\p{L}\p{N}\p{M} .&'()_-]*$/u.test(value);
const defaultSenderName=(env:CodeEnv)=>{const name=env.OTP_EMAIL_FROM_NAME?.trim()??"";return validSenderName(name)?name:"";};
const defaults=(env:CodeEnv):ManagedPolicy=>({enabled:false,resendOn:false,cloudflareOn:false,dailyCap:40,revision:0,senderName:defaultSenderName(env)});
const isPolicy=(p:unknown):p is StoredPolicy=>{
 if(!p||typeof p!=="object")return false;
 const a=p as Record<string,unknown>;
 return typeof a.enabled==="boolean"&&typeof a.resendOn==="boolean"&&typeof a.cloudflareOn==="boolean"&&
  Number.isInteger(a.dailyCap)&&Number(a.dailyCap)>=1&&Number(a.dailyCap)<=40&&
  Number.isSafeInteger(a.revision)&&Number(a.revision)>=0&&(!a.enabled||a.resendOn||a.cloudflareOn)&&
  (a.senderName===undefined||validSenderName(a.senderName));
};
async function readManagedPolicy(env:CodeEnv):Promise<{policy:ManagedPolicy;raw:string|null;valid:boolean}>{
 if(!managedOtpEmail(env)||!env.DB)return {policy:defaults(env),raw:null,valid:false};
 try{
  const row=await (env.DB as D1Database).prepare("SELECT value FROM settings WHERE key=?").bind(policyKey).first<{value:string}>();
  if(!row)return {policy:defaults(env),raw:null,valid:true};
  const p:unknown=JSON.parse(row.value);
  if(!isPolicy(p)||p.revision<1)return {policy:defaults(env),raw:null,valid:false};
  return {policy:{enabled:p.enabled,resendOn:p.resendOn,cloudflareOn:p.cloudflareOn,dailyCap:p.dailyCap,revision:p.revision,senderName:p.senderName??defaultSenderName(env)},raw:row.value,valid:true};
 }catch{return {policy:defaults(env),raw:null,valid:false};}
}

function resendReady(env:CodeEnv){return !!env.OTP_RESEND_API_KEY?.trim()&&address(env.OTP_RESEND_FROM);}
function verifiedCloudflareRecipients(env:CodeEnv){
 return (env.OTP_CLOUDFLARE_RECIPIENTS??"").split(",").map(value=>value.trim().toLowerCase()).filter(address);
}
function cfRestReady(env:CodeEnv){
 return /^[0-9a-f]{32}$/i.test(env.OTP_CLOUDFLARE_ACCOUNT_ID??"")&&
  /^[!-~]{8,200}$/.test(env.OTP_CLOUDFLARE_API_TOKEN??"");
}
function cfReady(env:CodeEnv){return env.OTP_CLOUDFLARE_VERIFIED==="true"&&(!!env.OTP_EMAIL_CF||cfRestReady(env))&&address(env.OTP_CLOUDFLARE_FROM)&&verifiedCloudflareRecipients(env).length>0;}
async function sendCloudflareOtp(env:CodeEnv,message:OtpEmailMessage,senderName:string,transport:typeof fetch):Promise<OtpMailResult>{
 try{
  if(env.OTP_EMAIL_CF){
   const sent=await env.OTP_EMAIL_CF.send({...message,from:senderName?{email:env.OTP_CLOUDFLARE_FROM!,name:senderName}:env.OTP_CLOUDFLARE_FROM!});
   return sent?.messageId?"accepted":"unknown";
  }
  // Private, account-scoped Email Sending Write token. No production account
  // ID or infrastructure configuration is committed to the public source.
  if(!cfRestReady(env))return "rejected";
  const response=await transport("https://api.cloudflare.com/client/v4/accounts/"+env.OTP_CLOUDFLARE_ACCOUNT_ID+"/email/sending/send",{method:"POST",headers:{Authorization:"Bearer "+env.OTP_CLOUDFLARE_API_TOKEN,"Content-Type":"application/json"},body:JSON.stringify({...message,from:senderName?{address:env.OTP_CLOUDFLARE_FROM,name:senderName}:env.OTP_CLOUDFLARE_FROM}),signal:AbortSignal.timeout(8_000),redirect:"error"});
  if(!response.ok)return response.status>=500||response.status===408||response.status===409?"unknown":"rejected";
  const result=await response.json() as {success?:boolean;result?:{message_id?:string;delivered?:string[];queued?:string[];permanent_bounces?:string[];suppressed_recipients?:string[]}};
  const data=result.result,recipient=message.to.toLowerCase();
  if(result.success!==true||!data||typeof data.message_id!=="string"||!data.message_id)return "unknown";
  const match=(xs:unknown)=>Array.isArray(xs)&&xs.some(value=>typeof value==="string"&&value.toLowerCase()===recipient);
  if(match(data.permanent_bounces)||match(data.suppressed_recipients))return "rejected";
  return match(data.delivered)||match(data.queued)?"accepted":"unknown";
 }catch{return "unknown";}
}
export async function managedOtpEmailStatus(env:CodeEnv){
 const state=await readManagedPolicy(env);
 return {...state.policy,resendReady:resendReady(env),cloudflareReady:cfReady(env),valid:state.valid};
}
/** Only the authenticated primary owner route calls this writer. The existing
 * authoritative D1 session and actor must still be valid in the same write. */
export async function saveManagedOtpEmail(env:CodeEnv,actorId:number,sessionDigest:string,value:unknown,now=Date.now()):Promise<200|400|403|409|503>{
 if(!managedOtpEmail(env)||env.STAFF_SESSION_D1_MODE!=="authoritative"||!env.DB||!Number.isSafeInteger(actorId)||actorId<1||!/^[0-9a-f]{64}$/.test(sessionDigest))return 403;
 if(!isPolicy(value)||!validSenderName(value.senderName))return 400;
 const current=await readManagedPolicy(env);
 if(!current.valid)return 503;
 if(value.revision!==current.policy.revision)return 409;
 if(value.revision>=Number.MAX_SAFE_INTEGER)return 409;
 if(value.enabled&&((value.resendOn&&!resendReady(env)&&(!current.policy.enabled||!current.policy.resendOn))||
  (value.cloudflareOn&&!cfReady(env)&&(!current.policy.enabled||!current.policy.cloudflareOn))))return 400;
 const policy:ManagedPolicy={enabled:value.enabled,resendOn:value.resendOn,cloudflareOn:value.cloudflareOn,dailyCap:value.dailyCap,revision:value.revision+1,senderName:value.senderName};
 const raw=JSON.stringify(policy),db=env.DB as D1Database;
 const fence=`EXISTS(SELECT 1 FROM staff s JOIN staff_auth_session_records r ON r.staff_id=s.id
  LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id
  WHERE s.id=? AND s.role='super_admin' AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1
    AND r.tenant_id='owner_standalone' AND r.session_digest=? AND r.revoked_at_ms IS NULL
    AND r.expires_at_ms>? AND r.created_at_ms>COALESCE(c.revoked_after_ms,0))`;
 try{
  const statement=current.raw===null?db.prepare(`INSERT INTO settings(key,value)
   SELECT ?,? WHERE ${fence} ON CONFLICT(key) DO NOTHING`).bind(policyKey,raw,actorId,sessionDigest,now)
   :db.prepare(`UPDATE settings SET value=?,updated_at=CURRENT_TIMESTAMP WHERE key=? AND value=? AND ${fence}`).bind(raw,policyKey,current.raw,actorId,sessionDigest,now);
  const result=await db.batch([statement,db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) SELECT ?,'otp_email.policy.saved','otp_channels','configuration',? WHERE changes()=1").bind(actorId,policyKey)]);
  return Number(result[0].meta?.changes??0)===1?200:409;
 }catch{return 503;}
}

async function reserveOtpEmail(env:CodeEnv,policy:ManagedPolicy,raw:string):Promise<boolean>{
 const ceiling=Number(env.OTP_EMAIL_DAILY_CAP??"40"),cap=Math.min(ceiling,policy.dailyCap);
 if(!Number.isInteger(ceiling)||ceiling<1||ceiling>40||!Number.isInteger(cap)||cap<1||!env.DB)return false;
 const day=new Date().toISOString().slice(0,10);
 try{
  // One atomic fixed-key counter per installation; concurrent requests cannot
  // exceed the free-tier budget, even if provider acceptance is uncertain.
  const reservation=await (env.DB as D1Database).prepare(`INSERT INTO settings(key,value) SELECT 'otp_email_daily_quota_v1',?||':1' WHERE EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)
   ON CONFLICT(key) DO UPDATE SET value=CASE WHEN substr(value,1,10)=? THEN ?||':'||(CAST(substr(value,12) AS INTEGER)+1) ELSE ?||':1' END,updated_at=CURRENT_TIMESTAMP
   WHERE length(value)>=12 AND substr(value,11,1)=':' AND substr(value,12) NOT GLOB '*[^0-9]*'
     AND (substr(value,1,10)<? OR (substr(value,1,10)=? AND CAST(substr(value,12) AS INTEGER)<?))
   RETURNING value`).bind(day,policyKey,raw,day,day,day,day,day,cap).first<{value:string}>();
  return !!reservation;
 }catch{return false;}
}
export function otpEmailConfigured(env:CodeEnv):boolean{
 return managedOtpEmail(env)?resendReady(env)||cfReady(env):!!(env.RESEND_API_KEY&&env.EMAIL_FROM);
}

/** Only deliberate provider rejections can fall through to the verified-address
 * Cloudflare Free lane. An ambiguous send must never generate a second email. */
export async function sendOtpEmail(env:CodeEnv,message:OtpEmailMessage,transport:typeof fetch=fetch):Promise<OtpMailResult>{
 if(!address(message.to))return "rejected";
 if(!managedOtpEmail(env)){
  if(!env.RESEND_API_KEY||!env.EMAIL_FROM)return "rejected";
  try{return (await transport("https://api.resend.com/emails",{method:"POST",headers:{Authorization:"Bearer "+env.RESEND_API_KEY,"Content-Type":"application/json"},body:JSON.stringify({...message,from:env.EMAIL_FROM,to:[message.to]}),signal:AbortSignal.timeout(8_000)})).ok?"accepted":"rejected";}
  catch{return "unknown";}
 }
 const state=await readManagedPolicy(env);
 if(!state.valid||!state.raw||!state.policy.enabled)return "rejected";
 const resendAllowed=state.policy.resendOn&&resendReady(env);
 const cfAllowed=state.policy.cloudflareOn&&cfReady(env)&&verifiedCloudflareRecipients(env).includes(message.to.toLowerCase());
 if((!resendAllowed&&!cfAllowed)||!await reserveOtpEmail(env,state.policy,state.raw))return "rejected";
 if(resendAllowed){
  try{
   const result=await transport("https://api.resend.com/emails",{method:"POST",headers:{Authorization:"Bearer "+env.OTP_RESEND_API_KEY,"Content-Type":"application/json"},body:JSON.stringify({...message,from:state.policy.senderName?state.policy.senderName+" <"+env.OTP_RESEND_FROM+">":env.OTP_RESEND_FROM,to:[message.to]}),signal:AbortSignal.timeout(8_000)});
   if(result.ok)return "accepted";
   // Do not retry invalid recipients, requests in conflict, or provider errors
   // whose acceptance is uncertain. 429 is a documented quota/rate rejection.
   if(result.status!==429)return result.status>=500||result.status===408||result.status===409?"unknown":"rejected";
   if(cfAllowed&&!await reserveOtpEmail(env,state.policy,state.raw))return "rejected";
  }catch{return "unknown";}
 }
 if(!cfAllowed)return "rejected";
 return sendCloudflareOtp(env,message,state.policy.senderName,transport);
}

export function channels(env:CodeEnv):Channel[]{
 return [env.TELEGRAM_BOT_TOKEN?"telegram":null,
  otpEmailConfigured(env)?"email":null,
  env.OTP_WHATSAPP_TOKEN&&/^\d{5,20}$/.test(env.OTP_WHATSAPP_PHONE_ID??"")&&env.OTP_WHATSAPP_TEMPLATE?"whatsapp":null,
  env.SMS_GATEWAY_URL&&env.SMS_GATEWAY_TOKEN?"sms":null].filter((item):item is Channel=>item!==null);
}
export type Recipient={email?:string|null;mobile?:string|null;telegram?:string|null};
async function deliver(env:CodeEnv,channel:Channel,to:Recipient,code:string,transport:typeof fetch,purpose:string){
 if(!(channel==="email"?to.email:channel==="telegram"?to.telegram:to.mobile))return false;
 const mobile=String(to.mobile??"").replace(/\D/g,"").replace(/^(?:00)?88(?=01)/,"");
 const post=async(url:string,token:string,body:unknown)=>(await transport(url,{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(8_000)})).ok;
 const text=purpose+" "+code+". Do not share it.";
 if(channel==="telegram")return (await transport("https://api.telegram.org/bot"+env.TELEGRAM_BOT_TOKEN+"/sendMessage",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({chat_id:to.telegram,text}),signal:AbortSignal.timeout(8_000)})).ok;
 if(channel==="email")return post("https://api.resend.com/emails",env.RESEND_API_KEY!,{from:env.EMAIL_FROM,to:[to.email],subject:"Your verification code: "+code,text});
 if(channel==="whatsapp")return post("https://graph.facebook.com/v22.0/"+env.OTP_WHATSAPP_PHONE_ID+"/messages",env.OTP_WHATSAPP_TOKEN!,{messaging_product:"whatsapp",to:"88"+mobile,type:"template",
  template:{name:env.OTP_WHATSAPP_TEMPLATE,language:{code:"en_US"},components:[{type:"body",parameters:[{type:"text",text:code}]},{type:"button",sub_type:"url",index:"0",parameters:[{type:"text",text:code}]}]}});
 return post(env.SMS_GATEWAY_URL!,env.SMS_GATEWAY_TOKEN!,{to:mobile,message:text});
}
/** Starts at `from` and moves on when a channel fails. */
export async function sendCode(env:CodeEnv,from:number,to:Recipient,code:string,transport:typeof fetch,purpose:string,only?:Channel[]){
 const list=channels(env).filter(item=>!only||only.includes(item));
 for(let step=0;step<list.length;step++){
  const at=(from+step)%list.length;
  if(list[at]==="email"&&managedOtpEmail(env)){
   if(!to.email)continue;
   const result=await sendOtpEmail(env,{to:to.email,subject:"Your verification code",text:purpose+" "+code+". Do not share it."},transport);
   if(result==="accepted")return {channel:"email" as const,next:at+1};
   if(result==="unknown")return null;
   continue;
  }
  try{if(await deliver(env,list[at],to,code,transport,purpose))return {channel:list[at],next:at+1};}catch{}
 }
 return null;
}
