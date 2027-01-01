/** One-time codes for staff, admins and clients (password recovery, profile checks). Uses whatever the
 * installation has, cheapest first: its email allowance, then the ISP's own
 * WhatsApp and SMS gateways, then the platform's paid channels. */
import {channels,sendCode,type CodeEnv,type Recipient} from "./send-code.server";
import {sendSmsViaVault,type SmsVaultContext} from "./sms-vault.server";
import {SMS_GATEWAY_PRESETS,type SmsGatewayProvider} from "./sms";

export type RecoveryEnv=CodeEnv&{DB:D1Database;PAYMENT_POLICY_MODE?:string;PAYMENT_POLICY_TENANT_ID?:string;PAYMENT_POLICY_DB?:unknown;
 SMS_VAULT_ROOT_KEY?:string;SMS_APPROVED_ENDPOINTS_JSON?:string;SMS_VAULT_LIVE_ENABLED?:string};

// The same conditions the SMS screen requires before it opens the vault.
function gateway(env:RecoveryEnv):SmsVaultContext|null{
 if(env.PAYMENT_POLICY_MODE!=="owner_standalone"||env.PAYMENT_POLICY_TENANT_ID||env.PAYMENT_POLICY_DB||!/^[a-f0-9]{64}$/i.test(env.SMS_VAULT_ROOT_KEY??""))return null;
 let approvedEndpoints:SmsVaultContext["approvedEndpoints"]={};
 try{const parsed=JSON.parse(env.SMS_APPROVED_ENDPOINTS_JSON||"{}");if(parsed&&typeof parsed==="object")approvedEndpoints=parsed;}catch{return null;}
 return {db:env.DB,tenantId:"owner_standalone",rootSecret:env.SMS_VAULT_ROOT_KEY!,approvedEndpoints,deploymentLiveSetting:env.SMS_VAULT_LIVE_ENABLED};
}
export const canSendCode=(env:RecoveryEnv)=>channels(env).length>0||gateway(env)!==null;

export async function sendRecoveryCode(env:RecoveryEnv,to:Recipient,code:string,purpose="Your password reset code (5 minutes) is",transport:typeof fetch=fetch):Promise<boolean>{
 if(await sendCode(env,0,to,code,transport,purpose,["email"]))return true;
 const ctx=gateway(env);
 if(ctx&&to.mobile){
  const own:SmsGatewayProvider[]=["whatsapp_qr_api","android_sim_gateway"];
  const rest=(Object.keys(SMS_GATEWAY_PRESETS) as SmsGatewayProvider[]).filter(key=>!own.includes(key)&&key!=="telegram_bot"&&key!=="viber");
  for(const provider of [...own,...rest]){
   try{if((await sendSmsViaVault(ctx,provider,to.mobile,purpose+" "+code+". Do not share it.")).success)return true;}catch{}
  }
 }
 return await sendCode(env,0,to,code,transport,purpose,["whatsapp","sms"])!==null;
}
