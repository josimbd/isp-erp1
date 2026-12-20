import {getPaymentSettlementScope} from "./payment-settlement.server";
import {paymentPortalTenant,type PaymentPolicyEnv} from "./payment-tenant-policy.server";
export type SuiteEnv=PaymentPolicyEnv & {
 PAYMENT_CREDENTIAL_ENCRYPTION_KEY?:string;
 PAYMENT_SUITE_LEGACY_ORIGIN?:string;
 PAYMENT_SUITE_LEGACY_ORIGINS?:string;
 PAYMENT_SUITE_PROXY_ORIGINS?:string;
 PAYMENT_SUITE_TUNNEL_PROXY_ORIGINS?:string;
 PAYMENT_SUITE_BACKUP_IMAGE?:string;
 PAYMENT_SUITE_BACKUP_TUNNEL_TOKEN?:string;
 PAYMENT_SUITE_MERCHANT_VERIFIER?:Fetcher;
 BKASH_V14_ENVIRONMENT?:string;
 BKASH_V14_INGRESS?:string;
 BKASH_V14_MERCHANT_ACCOUNT_ID?:string;
};
export type Channel="paybill"|"checkout"|"webhook"|"expired";
export type SuiteSettings={scope_enabled:number;routing_enabled:number;failover_enabled:number;primary_proxy:string|null;secondary_proxy:string|null;expired_enabled:number;partial_enabled:number;min_minor:number;max_minor:number;notice:string;webhook_enabled:number;webhook_mode:"auto"|"manual";webhook_secret_cipher:string|null;webhook_secret_iv:string|null};
export const defaults:SuiteSettings={scope_enabled:0,routing_enabled:0,failover_enabled:0,primary_proxy:null,secondary_proxy:null,expired_enabled:0,partial_enabled:0,min_minor:100,max_minor:10000000,notice:"",webhook_enabled:0,webhook_mode:"manual",webhook_secret_cipher:null,webhook_secret_iv:null};
export async function suiteSettings(env:SuiteEnv):Promise<SuiteSettings|null>{
 const tenant=paymentPortalTenant(env);if(!tenant)return null;
 try{return await env.DB.prepare("SELECT * FROM payment_suite_settings WHERE tenant_id=?").bind(tenant).first<SuiteSettings>()??defaults;}
 catch(error){if(error instanceof Error&&/no such table.*payment_suite_settings/i.test(error.message))return null;throw error;}
}
export async function suiteChannelAllowed(env:SuiteEnv,customerId:number,channel:Channel):Promise<boolean>{
 const tenant=paymentPortalTenant(env);if(!tenant)return false;
 const s=await suiteSettings(env);
 // Existing installations without the additive suite migration retain earlier behavior.
 if(!s||!s.scope_enabled)return true;
 const customer=await env.DB.prepare("SELECT id FROM customers WHERE id=? AND archived_at IS NULL").bind(customerId).first();
 if(!customer)return false;
 const c=await getPaymentSettlementScope(env.DB,customerId,null);
 const affiliate=await env.DB.prepare("SELECT a.reseller_id,r.status FROM expired_portal_reseller_customers a LEFT JOIN bw_resellers r ON r.id=a.reseller_id WHERE a.tenant_id=? AND a.customer_id=?").bind(tenant,customerId).first<{reseller_id:number;status:string}>();
 if(affiliate&&affiliate.status!=="active")return false;
 const scopes:[string,number][]=[];
 if(c.branch_id)scopes.push(["branch",c.branch_id]);
 if(c.pop_id)scopes.push(["pop",c.pop_id]);
 if(affiliate?.reseller_id)scopes.push(["reseller",affiliate.reseller_id]);
 if(!scopes.length)return false;
 for(const [kind,id] of scopes){
  const r=await env.DB.prepare("SELECT enabled,paybill,checkout,webhook,expired FROM payment_suite_access WHERE tenant_id=? AND scope_kind=? AND scope_id=?").bind(tenant,kind,id).first<Record<Channel|"enabled",number>>();
  if(r?.enabled!==1||r[channel]!==1)return false;
 }
 return true;
}
export function approvedOrigin(value:string|null|undefined):string|null{
 try{const u=new URL(value??"");if(u.protocol!=="https:"||u.origin!==value||u.username||u.password||u.port||!/^([a-z0-9-]+\.)+[a-z]{2,63}$/i.test(u.hostname)||/\.(local|internal|localhost)$/i.test(u.hostname))return null;return u.origin;}catch{return null;}
}
export function legacyOptions(e:SuiteEnv){
 return [...new Set([e.PAYMENT_SUITE_LEGACY_ORIGIN,...(e.PAYMENT_SUITE_LEGACY_ORIGINS??"").split(",")].map(x=>approvedOrigin(x?.trim())).filter((x):x is string=>!!x))];
}
export const legacyKey=(tenant:string)=>"payment_suite_legacy_origin:"+tenant;
export async function selectedLegacy(e:SuiteEnv,t:string){
 const options=legacyOptions(e),saved=await e.DB.prepare("SELECT value FROM settings WHERE key=?").bind(legacyKey(t)).first<{value:string}>();
 // An explicitly saved origin removed from the deployment allowlist fails closed.
 return saved?options.includes(saved.value)?saved.value:null:options[0]??null;
}
export function proxyOptions(e:SuiteEnv){return [...new Set((e.PAYMENT_SUITE_PROXY_ORIGINS??"").split(",").map(x=>approvedOrigin(x.trim())).filter((x):x is string=>!!x))];}
export async function routingMerchantReady(e:SuiteEnv){
 const id=Number(e.BKASH_V14_MERCHANT_ACCOUNT_ID),now=Date.now();
 if(e.BKASH_V14_ENVIRONMENT!=="live"||e.BKASH_V14_INGRESS!=="explicit-v1"||!Number.isSafeInteger(id)||id<1)return false;
 return !!await e.DB.prepare("SELECT 1 FROM payment_merchant_accounts WHERE id=? AND provider='BKASH_PAYBILL' AND environment='live' AND status='verified' AND activation_at_ms IS NOT NULL AND activation_at_ms<=? AND (expiry_at_ms IS NULL OR expiry_at_ms>?) LIMIT 1").bind(id,now,now).first();
}
export function tunnelProxyAllowed(e:SuiteEnv,origin:string){return proxyAllowed(e,origin)&&(e.PAYMENT_SUITE_TUNNEL_PROXY_ORIGINS??"").split(",").map(x=>x.trim()).includes(origin);}
export function backupImage(e:SuiteEnv){const image=e.PAYMENT_SUITE_BACKUP_IMAGE??"";if(image==="python:3.11-alpine")return image;return /^ghcr\.io\/[a-z0-9-]+\/[a-z0-9-]+:v[0-9]+\.[0-9]+\.[0-9]+$/.test(image)?image:null;}
export function proxyAllowed(env:SuiteEnv,origin:string){return approvedOrigin(origin)===origin&&(env.PAYMENT_SUITE_PROXY_ORIGINS??"").split(",").map(x=>x.trim()).includes(origin);}
export function minorAmount(value:unknown):number|null{
 if(typeof value!=="string"||!/^\d{1,8}(\.\d{1,2})?$/.test(value))return null;
 const [a,b=""]=value.split(".");const n=Number(a)*100+Number(b.padEnd(2,"0"));return n>0&&Number.isSafeInteger(n)?n:null;
}
