import {encryptMerchant,decryptMerchantScoped,type MerchantEnvelope} from "./payment-merchant-vault.server";
import type {AuthEnv} from "./auth.server";
export type ConnectionState={status:"connected"|"not_connected";checkedAt:string;detail:string};
export type GlobalMerchantDraft={id:string;provider:string;accountName:string;environment:string;createdAt:string;updatedAt?:string;desiredEnabled?:boolean;connection?:ConnectionState;configured?:boolean};
export const globalPrefix=(tenant:string)=>"payments:global-draft:v1:"+tenant+":";
type GlobalEnv=AuthEnv & {PAYMENT_CREDENTIAL_ENCRYPTION_KEY?:string};
const scope=(t:string,m:GlobalMerchantDraft)=>["global-draft",t,m.id,m.provider,m.environment,m.accountName];
export function requiredGlobalFields(provider:string):string[]{
 if(["bkash","BKASH_TOKENIZED_CHECKOUT"].includes(provider))return ["apiUsername","apiPassword","apiKey","apiSecret"];
 if(["BKASH_PAYBILL","NAGAD_PAYBILL"].includes(provider))return ["apiKey","authorizationToken","creditShortCode"];
 if(["nagad","NAGAD_CHECKOUT"].includes(provider))return ["merchantId","merchantPrivateKey","gatewayPublicKey"];
 if(provider==="sslcommerz")return ["merchantId","storePassword"];
 if(provider==="UPAY_CHECKOUT")return ["merchantId","apiKey","apiSecret"];
 if(provider==="rocket")return ["merchantId","apiKey","apiPassword"];
 if(provider==="merchant_webhook")return ["merchantId","authorizationToken"];
 return ["merchantId","apiKey","apiSecret"];
}
export function missingGlobalFields(provider:string,values:Record<string,string>){return requiredGlobalFields(provider).filter(k=>!values[k]?.trim());}
export async function loadGlobalProfile(env:GlobalEnv,tenant:string,id:string,provider:string,environment:string){
 if(!/^[a-f0-9-]{36}$/.test(id))throw Error("Invalid saved profile");
 const key=globalPrefix(tenant)+id;
 const row=await env.CACHE.getWithMetadata<GlobalMerchantDraft>(key);
 const m=row.metadata;
 if(!m||!row.value||m.id!==id||m.provider!==provider||m.environment!==environment)throw Error("Saved profile unavailable");
 const secret=env.PAYMENT_CREDENTIAL_ENCRYPTION_KEY;if(!secret)throw Error("Vault unavailable");
 const box=JSON.parse(row.value) as Pick<MerchantEnvelope,"encrypted_credentials"|"encryption_iv">;
 return {metadata:m,values:await decryptMerchantScoped(box,secret,scope(tenant,m)),box,key};
}
export async function saveGlobalProfile(env:GlobalEnv,tenant:string,input:{id:string;provider:string;environment:string;accountName:string;desiredEnabled:boolean;values:Record<string,string>},staffId:number){
 const secret=env.PAYMENT_CREDENTIAL_ENCRYPTION_KEY;if(!secret)throw Error("Vault unavailable");
 const previous=input.id?await loadGlobalProfile(env,tenant,input.id,input.provider,input.environment):null;
 const values={...previous?.values,...Object.fromEntries(Object.entries(input.values).filter(([,v])=>v.trim()))};
 if(missingGlobalFields(input.provider,values).length)throw Error("CREDENTIALS_REQUIRED");
 const now=new Date().toISOString();
 const metadata:GlobalMerchantDraft={id:previous?.metadata.id??crypto.randomUUID(),provider:input.provider,environment:input.environment,accountName:input.accountName,createdAt:previous?.metadata.createdAt??now,updatedAt:now,desiredEnabled:input.desiredEnabled,configured:true};
 const encrypted=await encryptMerchant(values,secret,scope(tenant,metadata));
 // Explicit save only, no merchant activation, scope, settlement or proxy mutation.
 await env.CACHE.put(globalPrefix(tenant)+metadata.id,JSON.stringify(encrypted),{metadata});
 await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.global_profile.saved','payments','global_merchant_profile',?,?)").bind(staffId,metadata.id,JSON.stringify({provider:metadata.provider,environment:metadata.environment,desiredEnabled:metadata.desiredEnabled})).run();
 return metadata;
}
export async function checkGlobalProfile(env:GlobalEnv,tenant:string,id:string,provider:string,environment:string,staffId:number){
 const current=await loadGlobalProfile(env,tenant,id,provider,environment);
 const missing=missingGlobalFields(provider,current.values);
 // No outbound provider API is installed for these global configuration profiles.
 // An inbound PayBill/webhook requires a real authenticated delivery, not a health guess.
 const connection:ConnectionState={status:"not_connected",checkedAt:new Date().toISOString(),detail:missing.length?"আগে Credentials দিন — required fields are missing.":"Configuration saved — provider connection pending. No authenticated remote connection test is available for this profile."};
 const metadata={...current.metadata,configured:!missing.length,connection};
 // Store the observation separately from the encrypted profile; never rewrite the
 // credentials or desired mode based on a test (including a negative result).
 await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.global_profile.connection_test','payments','global_merchant_profile',?,?)").bind(staffId,id,JSON.stringify({provider,environment,connection,revision:current.metadata.updatedAt??current.metadata.createdAt})).run();
 return metadata;
}
