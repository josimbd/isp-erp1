import {joslinkSmsLink,type SmsVaultContext} from "./sms-vault.server";
import {SMS_GATEWAY_PRESETS,type SmsGatewayProvider} from "./sms";

/** Client ISP side of JOSLink SMS. The ISP's own saved custom HTTP gateway
 * (pointing at the owner's host) holds its account token; this module uses it
 * only for server-to-server calls and returns plain balance and report data. */
export type ClientEnv={DB:D1Database;PAYMENT_POLICY_MODE?:string;PAYMENT_POLICY_TENANT_ID?:string;PAYMENT_POLICY_DB?:unknown;SMS_VAULT_ROOT_KEY?:string;SMS_APPROVED_ENDPOINTS_JSON?:string;SMS_VAULT_LIVE_ENABLED?:string};
export type HostView={ok:boolean;error?:string;account_id?:string;label?:string;balance_paisa?:number;low_balance?:boolean;rates?:{sms_type:string;rate_paisa:number}[];report?:Record<string,unknown>[];topups?:Record<string,unknown>[];children?:{account_id:string;label:string;enabled:number;balance_paisa:number}[];token?:string};
const TIMEOUT_MS=8000;

function vaultContext(e:ClientEnv):SmsVaultContext|null{
 if(e.PAYMENT_POLICY_MODE!=="owner_standalone"||e.PAYMENT_POLICY_TENANT_ID||e.PAYMENT_POLICY_DB||!/^[a-f0-9]{64}$/i.test(e.SMS_VAULT_ROOT_KEY||""))return null;
 let parsed:unknown;try{parsed=JSON.parse(e.SMS_APPROVED_ENDPOINTS_JSON||"{}");}catch{return null;}
 if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))return null;
 const approvedEndpoints:Partial<Record<SmsGatewayProvider,string>>={};
 for(const key of Object.keys(SMS_GATEWAY_PRESETS) as SmsGatewayProvider[]){const v=(parsed as Record<string,unknown>)[key];if(typeof v==="string")approvedEndpoints[key]=v;}
 return {db:e.DB,tenantId:"owner_standalone",rootSecret:e.SMS_VAULT_ROOT_KEY!,approvedEndpoints,deploymentLiveSetting:e.SMS_VAULT_LIVE_ENABLED};
}
export async function clientLink(e:ClientEnv){
 const ctx=vaultContext(e);if(!ctx)return null;
 try{return await joslinkSmsLink(ctx);}catch{return null;}
}
async function call(e:ClientEnv,method:"GET"|"POST",op:string,body?:Record<string,unknown>,query?:Record<string,string>,fetcher:typeof fetch=fetch):Promise<HostView>{
 const link=await clientLink(e);if(!link)return {ok:false,error:"NOT_LINKED"};
 const url=new URL("/api/joslink-sms/"+op,link.origin);for(const [k,v] of Object.entries(query??{}))url.searchParams.set(k,v);
 try{
  const r=await fetcher(url,{method,redirect:"error",signal:AbortSignal.timeout(TIMEOUT_MS),headers:{"Accept":"application/json","Content-Type":"application/json","X-JOSLink-Account":link.account,"Authorization":"Bearer "+link.token},body:body?JSON.stringify(body):undefined});
  const v=await r.json() as HostView;
  return v&&typeof v==="object"?v:{ok:false,error:"BAD_RESPONSE"};
 }catch{return {ok:false,error:"HOST_UNREACHABLE"};}
}
export const clientView=(e:ClientEnv,child?:string,fetcher?:typeof fetch)=>call(e,"GET","account",undefined,child?{account_id:child}:undefined,fetcher);
/** ISP manages its own branches and POPs: create, rate, add balance. */
export async function clientChange(e:ClientEnv,input:Record<string,unknown>,fetcher?:typeof fetch){
 const op=String(input.op??"");
 if(op==="child-create")return call(e,"POST","child-create",{account_id:input.account_id,label:input.label},undefined,fetcher);
 if(op==="child-rate")return call(e,"POST","child-rate",{account_id:input.account_id,sms_type:input.sms_type,rate_paisa:input.rate_paisa},undefined,fetcher);
 if(op==="child-credit")return call(e,"POST","child-credit",{account_id:input.account_id,amount_paisa:input.amount_paisa,reference:input.reference},undefined,fetcher);
 return {ok:false,error:"UNKNOWN_OPERATION"};
}

export type RelayMail={to:string;subject:string;text:string;requestId:string};
type SendReply={ok:boolean;error?:string;status?:string};
/** An ISP on the owner's Email setup sends through the JOSLink relay. null
 * means it is not (no JOSLink link, or Email is on its own setup): send as
 * usual. An unreachable host is a failure, not a fallback, because the relay
 * may already have sent; a retry with the same request ID sends only once. */
export async function relayEmail(e:ClientEnv,mail:RelayMail,fetcher:typeof fetch=fetch):Promise<{success:boolean;error?:string}|null>{
 const link=await clientLink(e);if(!link)return null;
 let v:SendReply;
 try{
  const r=await fetcher(new URL("/api/joslink-shared/send",link.origin),{method:"POST",redirect:"error",signal:AbortSignal.timeout(TIMEOUT_MS),
   headers:{"Accept":"application/json","Content-Type":"application/json","X-JOSLink-Account":link.account,"Authorization":"Bearer "+link.token},
   body:JSON.stringify({channel:"email",request_id:mail.requestId,to:mail.to,subject:mail.subject,message:mail.text})});
  // No relay on this host (or shared channels off there): nothing was sent.
  if(r.status===404){await r.body?.cancel();return null;}
  v=await r.json() as SendReply;
 }catch{return {success:false,error:"JOSLink email relay unreachable"};}
 if(!v||typeof v!=="object")return {success:false,error:"JOSLink email relay gave no answer"};
 if(!v.ok&&v.error==="CHANNEL_NOT_SHARED")return null;
 if(!v.ok)return {success:false,error:"JOSLink email relay: "+String(v.error??"ERROR")};
 return v.status==="accepted"?{success:true}:{success:false,error:v.status==="rejected"?"JOSLink email relay: rejected":"JOSLink email relay: not confirmed"};
}
