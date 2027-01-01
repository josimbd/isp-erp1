/** One-time codes for staff, admins and clients (password recovery, profile
 * checks). The installation's own channels go first; the platform default is used
 * only when those are missing or fail. */
import {channels,managedOtpEmail,managedOtpEmailStatus,sendCode,sendOtpEmail,type Channel,type CodeEnv,type Recipient} from "./send-code.server";
import {canKeepChannels,savedChannels} from "./otp-settings.server";
import {sendSmsViaVault,type SmsVaultContext} from "./sms-vault.server";
import {SMS_GATEWAY_PRESETS,type SmsGatewayProvider} from "./sms";

export type RecoveryEnv=CodeEnv&{OTP_DEFAULT?:CodeEnv;DB:D1Database;PAYMENT_POLICY_MODE?:string;PAYMENT_POLICY_TENANT_ID?:string;PAYMENT_POLICY_DB?:unknown;
 SMS_VAULT_ROOT_KEY?:string;SMS_APPROVED_ENDPOINTS_JSON?:string;SMS_VAULT_LIVE_ENABLED?:string};

// The same conditions the SMS screen requires before it opens the vault.
function gateway(env:RecoveryEnv):SmsVaultContext|null{
 if(env.PAYMENT_POLICY_MODE!=="owner_standalone"||env.PAYMENT_POLICY_TENANT_ID||env.PAYMENT_POLICY_DB||!/^[a-f0-9]{64}$/i.test(env.SMS_VAULT_ROOT_KEY??""))return null;
 let approvedEndpoints:SmsVaultContext["approvedEndpoints"]={};
 try{const parsed=JSON.parse(env.SMS_APPROVED_ENDPOINTS_JSON||"{}");if(parsed&&typeof parsed==="object")approvedEndpoints=parsed;}catch{return null;}
 return {db:env.DB,tenantId:"owner_standalone",rootSecret:env.SMS_VAULT_ROOT_KEY!,approvedEndpoints,deploymentLiveSetting:env.SMS_VAULT_LIVE_ENABLED};
}
export const canSendCode=(env:RecoveryEnv)=>channels(env).length>0||channels(env.OTP_DEFAULT??{}).length>0||gateway(env)!==null||canKeepChannels(env);

/** What a person can really choose now: a gateway counts only when it is switched on. */
export async function recoveryWays(env:RecoveryEnv){
 const ready=new Set([...channels(await savedChannels(env)),...channels(env.OTP_DEFAULT??env)]);
 if(managedOtpEmail(env)){
  // A configured key is not proof the owner enabled this installation's email.
  ready.delete("email");
  const p=await managedOtpEmailStatus(env);
  if(p.valid&&p.enabled&&((p.resendOn&&p.resendReady)||(p.cloudflareOn&&p.cloudflareReady)))ready.add("email");
 }
 const on=gateway(env)?(await env.DB.prepare("SELECT key,value FROM settings WHERE key IN ('sms_module_enabled','sms_vault_live_enabled') OR (key GLOB 'sms_vault:owner_standalone:*:enabled' AND value='1')").all<{key:string;value:string}>()).results:[];
 const has=(key:string)=>on.some(r=>r.key===key&&r.value==="1");
 return {sms:ready.has("sms")||ready.has("whatsapp")||has("sms_module_enabled")&&has("sms_vault_live_enabled")&&on.some(r=>r.key.startsWith("sms_vault:")),email:ready.has("email"),telegram:ready.has("telegram")};
}

export type RecoveryDelivery="accepted"|"rejected"|"unknown";
const permits=(only:Channel[]|undefined,channel:Channel)=>!only||only.includes(channel);

export async function sendRecoveryCodeResult(env:RecoveryEnv,to:Recipient,code:string,purpose="Your password reset code (5 minutes) is",transport:typeof fetch=fetch,only?:Channel[]):Promise<RecoveryDelivery>{
 const own=await savedChannels(env),fallback=env.OTP_DEFAULT??env,managed=managedOtpEmail(env);
 if(managed){
  // Replace only the primary installation's legacy email lane. Retain free
  // Telegram priority and the existing own non-email gateway order.
  if(permits(only,"telegram")){
   if(await sendCode(own,0,to,code,transport,purpose,["telegram"]))return "accepted";
   if(fallback.TELEGRAM_BOT_TOKEN!==own.TELEGRAM_BOT_TOKEN&&await sendCode(fallback,0,to,code,transport,purpose,["telegram"]))return "accepted";
  }
  if(to.email&&permits(only,"email")){
   const result=await sendOtpEmail(env,{to:to.email,subject:"Account recovery",text:purpose+" "+code+". Do not share it."},transport);
   // Unknown provider acceptance may still deliver a valid challenge. It
   // must stop this attempt instead of sending another email or SMS.
   if(result!=="rejected")return result;
  }
  const other:Channel[]=(["sms","whatsapp"] as const).filter(channel=>permits(only,channel));
  if(await sendCode(own,0,to,code,transport,purpose,other))return "accepted";
 }else if(await sendCode(own,0,to,code,transport,purpose,only))return "accepted";
 const ctx=gateway(env);
 if(ctx&&to.mobile&&(permits(only,"sms")||permits(only,"whatsapp"))){
  const first:SmsGatewayProvider[]=["whatsapp_qr_api","android_sim_gateway"];
  const rest=(Object.keys(SMS_GATEWAY_PRESETS) as SmsGatewayProvider[]).filter(key=>!first.includes(key)&&key!=="telegram_bot"&&key!=="viber");
  for(const provider of [...first,...rest]){
   const channel:Channel=provider==="whatsapp_qr_api"||provider==="meta_whatsapp_cloud"?"whatsapp":"sms";
   if(!permits(only,channel))continue;
   try{if((await sendSmsViaVault(ctx,provider,to.mobile,purpose+" "+code+". Do not share it.")).success)return "accepted";}catch{}
  }
 }
 const allowed=managed?(["sms","whatsapp"] as const).filter(channel=>permits(only,channel)):only;
 return await sendCode(fallback,0,to,code,transport,purpose,allowed)?"accepted":"rejected";
}

export async function sendRecoveryCode(env:RecoveryEnv,to:Recipient,code:string,purpose="Your password reset code (5 minutes) is",transport:typeof fetch=fetch,only?:Channel[]):Promise<boolean>{
 return await sendRecoveryCodeResult(env,to,code,purpose,transport,only)==="accepted";
}
