import {parseValidity,dateValue,type PaymentValidity} from "./payment-validity.ts";
import {encryptMerchant,decryptMerchantScoped,type MerchantEnvelope} from "./payment-merchant-vault.server";
import {normalizedNagadKeys,nagadCredentials,NagadError,type NagadMode} from "./nagad-checkout-provider.server";
import type {AuthEnv} from "./auth.server";
export type ConnectionState={status:"connected"|"not_connected";checkedAt:string;detail:string;report?:unknown};
export type GlobalMerchantDraft=Partial<PaymentValidity>&{id:string;provider:string;accountName:string;environment:string;createdAt:string;updatedAt?:string;desiredEnabled?:boolean;connection?:ConnectionState;configured?:boolean;fieldConfigured?:Record<string,boolean>};
export const globalPrefix=(tenant:string)=>"payments:global-draft:v1:"+tenant+":";
export type GlobalEnv=AuthEnv & {PAYMENT_CREDENTIAL_ENCRYPTION_KEY?:string};
const vaultPrefix=(t:string)=>"payments:global-vault:v2:"+t+":";
const vaultKey=(t:string,id:string,provider:string,environment:string)=>vaultPrefix(t)+provider+":"+environment+":"+id;
const modeKey=(t:string,p:string)=>"payments:global-mode:v2:"+t+":"+p;
type StoredProfile={metadata:GlobalMerchantDraft;box:Pick<MerchantEnvelope,"encrypted_credentials"|"encryption_iv">};
export async function globalMode(env:GlobalEnv,tenant:string,provider:string){
 const row=await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(modeKey(tenant,provider)).first<{value:string}>();
 if(!row)return null;
 const value=JSON.parse(row.value) as {environment:string;updatedAt:string;profileId?:string};
 return value.environment==="sandbox"||value.environment==="live"?value:null;
}
export async function useGlobalMode(env:GlobalEnv,tenant:string,id:string,provider:string,environment:string,staffId:number){
 const profile=await loadGlobalProfile(env,tenant,id,provider,environment);
 if(missingGlobalFields(provider,profile.values).length)throw Error("CREDENTIALS_REQUIRED");
 const value={environment,updatedAt:new Date().toISOString(),...(["nagad","NAGAD_CHECKOUT"].includes(provider)?{profileId:id}:{})};
 await env.DB.batch([env.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(modeKey(tenant,provider),JSON.stringify(value)),env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.global_profile.mode_selected','payments','global_merchant_profile',?,?)").bind(staffId,id,JSON.stringify({provider,environment,activation:false}))]);
 return value;
}
export async function listGlobalProfiles(env:GlobalEnv,tenant:string,withPresence=false){
 const [saved,legacy]=await Promise.all([env.DB.prepare("SELECT value FROM settings WHERE substr(key,1,?)=? ORDER BY updated_at DESC LIMIT 250").bind(vaultPrefix(tenant).length,vaultPrefix(tenant)).all<{value:string}>(),env.CACHE.list<GlobalMerchantDraft>({prefix:globalPrefix(tenant),limit:100}).catch(()=>({keys:[] as {metadata?:GlobalMerchantDraft}[]}))]);
 const rows=new Map<string,GlobalMerchantDraft>();
 for(const k of legacy.keys)if(k.metadata)rows.set(k.metadata.id,k.metadata);
 for(const r of saved.results){const stored=JSON.parse(r.value) as StoredProfile,m=stored.metadata;if(m?.id){
  if(withPresence){try{if(!env.PAYMENT_CREDENTIAL_ENCRYPTION_KEY)throw Error();const values=await decryptMerchantScoped(stored.box,env.PAYMENT_CREDENTIAL_ENCRYPTION_KEY,scope(tenant,m));rows.set(m.id,{...m,...presence(m.provider,values)});}catch{rows.set(m.id,{...m,configured:false,fieldConfigured:{}});}}
  else rows.set(m.id,m);
 }} 
 if(withPresence)for(const [id,m] of rows)if(!m.fieldConfigured)rows.set(id,{...m,...await globalProfilePresence(env,tenant,m)});
 return [...rows.values()];
}
const scope=(t:string,m:GlobalMerchantDraft)=>["global-draft",t,m.id,m.provider,m.environment,m.accountName];
export function requiredGlobalFields(provider:string):string[]{
 if(["bkash","BKASH_TOKENIZED_CHECKOUT"].includes(provider))return ["apiUsername","apiPassword","apiKey","apiSecret"];
 if(["BKASH_PAYBILL","NAGAD_PAYBILL"].includes(provider))return ["apiKey","authorizationToken","creditShortCode"];
 if(["nagad","NAGAD_CHECKOUT"].includes(provider))return ["merchantId","merchantPrivateKey","gatewayPublicKey"];
 if(provider==="sslcommerz")return ["merchantId","storePassword"];
 if(provider==="UPAY_CHECKOUT")return ["merchantId","apiKey"]; // upay v1.1.1 authenticates with merchant_id + merchant_key only
 if(provider==="rocket")return ["merchantId","apiKey","apiPassword"];
 if(provider==="merchant_webhook")return ["merchantId","authorizationToken"];
 return ["merchantId","apiKey","apiSecret"];
}
export function missingGlobalFields(provider:string,values:Record<string,string>){return requiredGlobalFields(provider).filter(k=>!values[k]?.trim());}
export async function loadGlobalProfile(env:GlobalEnv,tenant:string,id:string,provider:string,environment:string){
 if(!/^[a-f0-9-]{36}$/.test(id))throw Error("Invalid saved profile");
 const key=vaultKey(tenant,id,provider,environment);
 const saved=await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key).first<{value:string}>();
 let m:GlobalMerchantDraft|undefined,box:StoredProfile["box"]|undefined;
 if(saved){const row=JSON.parse(saved.value) as StoredProfile;m=row.metadata;box=row.box;}
 else{const row=await env.CACHE.getWithMetadata<GlobalMerchantDraft>(globalPrefix(tenant)+id);m=row.metadata??undefined;box=row.value?JSON.parse(row.value):undefined;}
 if(!m||!box||m.id!==id||m.provider!==provider||m.environment!==environment)throw Error("Saved profile unavailable");
 const secret=env.PAYMENT_CREDENTIAL_ENCRYPTION_KEY;if(!secret)throw Error("Vault unavailable");
 return {metadata:m,values:await decryptMerchantScoped(box,secret,scope(tenant,m)),box,key};
}
function presence(provider:string,values:Record<string,string>){return {configured:!missingGlobalFields(provider,values).length,fieldConfigured:Object.fromEntries(Object.entries(values).map(([key,value])=>[key,!!value?.trim()]))};}
// Only presence booleans cross the loader boundary; no ciphertext or plaintext.
export async function globalProfilePresence(env:GlobalEnv,tenant:string,profile:GlobalMerchantDraft){
 try{const {values}=await loadGlobalProfile(env,tenant,profile.id,profile.provider,profile.environment);
  return presence(profile.provider,values);
 }catch{return {configured:false,fieldConfigured:{}};}
}
export async function saveGlobalProfile(env:GlobalEnv,tenant:string,input:{id:string;provider:string;environment:string;accountName:string;desiredEnabled:boolean;values:Record<string,string>;validity?:PaymentValidity},staffId:number){
 const secret=env.PAYMENT_CREDENTIAL_ENCRYPTION_KEY;if(!secret)throw Error("Vault unavailable");
 const previous=input.id?await loadGlobalProfile(env,tenant,input.id,input.provider,input.environment):null;
 const values={...previous?.values,...Object.fromEntries(Object.entries(input.values).filter(([,v])=>v.trim()))};
 if(missingGlobalFields(input.provider,values).length)throw Error("CREDENTIALS_REQUIRED");
 if(["nagad","NAGAD_CHECKOUT"].includes(input.provider))Object.assign(values,normalizedNagadKeys(values,input.environment as NagadMode));
 if(input.validity&&!parseValidity(dateValue(input.validity.activationAtMs),dateValue(input.validity.expiryAtMs)))throw Error("INVALID_MERCHANT_VALIDITY_DATES");
 const validity=input.validity??(previous?{activationAtMs:previous.metadata.activationAtMs??null,expiryAtMs:previous.metadata.expiryAtMs??null}:undefined);
 // A switch alone doesn't change the credential revision verified by Nagad.
 const prior=previous?.metadata;
 const unchanged=!!previous&&!!prior&&prior.accountName===input.accountName&&
  (prior.activationAtMs??null)===(validity?.activationAtMs??null)&&(prior.expiryAtMs??null)===(validity?.expiryAtMs??null)&&
  Object.keys(previous.values).length===Object.keys(values).length&&Object.entries(values).every(([k,v])=>previous.values[k]===v);
 const stamp=prior?.updatedAt??prior?.createdAt;
 const now=unchanged&&stamp?stamp:new Date(Math.max(Date.now(),(Date.parse(stamp??"")||0)+1)).toISOString();
 const metadata:GlobalMerchantDraft={id:previous?.metadata.id??crypto.randomUUID(),provider:input.provider,environment:input.environment,accountName:input.accountName,createdAt:previous?.metadata.createdAt??now,updatedAt:now,desiredEnabled:input.desiredEnabled,configured:true,...(unchanged?{connection:prior?.connection}:{}),...validity};
 const encrypted=await encryptMerchant(values,secret,scope(tenant,metadata));
 // Explicit save only, no merchant activation, scope, settlement or proxy mutation.
 await env.DB.batch([env.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(vaultKey(tenant,metadata.id,metadata.provider,metadata.environment),JSON.stringify({metadata,box:encrypted})),env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.global_profile.saved','payments','global_merchant_profile',?,?)").bind(staffId,metadata.id,JSON.stringify({provider:metadata.provider,environment:metadata.environment,desiredEnabled:metadata.desiredEnabled}))]);
 const saved=await loadGlobalProfile(env,tenant,metadata.id,metadata.provider,metadata.environment);
 if(saved.metadata.updatedAt!==now||saved.metadata.desiredEnabled!==input.desiredEnabled||JSON.stringify(saved.values)!==JSON.stringify(values))throw Error("Profile save not confirmed");
 return metadata;
}
export async function checkGlobalProfile(env:GlobalEnv,tenant:string,id:string,provider:string,environment:string,staffId:number,clientIPv4?:string){
 const current=await loadGlobalProfile(env,tenant,id,provider,environment);
 const missing=missingGlobalFields(provider,current.values);
 // No outbound provider API is installed for these global configuration profiles.
 // An inbound PayBill/webhook requires a real authenticated delivery, not a health guess.
 const connection:ConnectionState={status:"not_connected",checkedAt:new Date().toISOString(),detail:missing.length?"আগে Credentials দিন — required fields are missing.":"Configuration saved — provider connection pending. No authenticated remote connection test is available for this profile."};
 if(!missing.length&&["nagad","NAGAD_CHECKOUT"].includes(provider)){
  try{
   const c=nagadCredentials(current.values,environment as NagadMode);
   await (await import("./nagad-api-audit.server")).nagadConnectionCheck(env,tenant,environment as NagadMode,c,clientIPv4??"");
   Object.assign(connection,{status:"connected",detail:"Nagad signed Initialize response verified. No amount submitted and no payment initiated."});
  }catch(error){connection.detail=error instanceof NagadError?error.display:"NAGAD_CONNECTION_FAILED";}
 }
 if(!missing.length&&provider==="sslcommerz"){
  const ssl=await import("./sslcommerz-sandbox.server");
  const {report}=await ssl.sslProbe(env,tenant,environment as "sandbox"|"live",current.values,ssl.sslReference(),"query");
  connection.report=report;
  if(report.status==="connection_verified"){connection.status="connected";connection.detail="Authenticated SSLCOMMERZ transaction query acknowledged; no payment initiated.";}
  else connection.detail="SSLCommerz authenticated query not confirmed. See connection JSON.";
 }
 const metadata={...current.metadata,configured:!missing.length,connection};
 // Store the observation separately from the encrypted profile; never rewrite the
 // credentials or desired mode based on a test (including a negative result).
 await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.global_profile.connection_test','payments','global_merchant_profile',?,?)").bind(staffId,id,JSON.stringify({provider,environment,connection,revision:current.metadata.updatedAt??current.metadata.createdAt})).run();
 return metadata;
}
