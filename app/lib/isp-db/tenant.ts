/** Runs the ERP for one ISP on the shared JOSLink Worker: its own database, its
 * own slice of every store, and none of the central or other ISPs' bindings.
 * Off unless the installation sets ISP_HOSTING_MODE; unknown names get nothing. */
import {normalizeLicenseDomain} from "../commercial-license-config.server";
import {ispStatus} from "../isp-packages/price";
import {savedChannels,type OtpEnv} from "../otp-settings.server";
import {ispDatabase,type IspDatabaseStub} from "./client";

type Bindings=Record<string,unknown>;
const stores=["CUSTOMER_DOCUMENTS","BRAND_ASSETS","BACKUPS"] as const;
// Never handed to an ISP: central data, platform authority and installer settings.
const platformOnly=["ISP_DATABASE","SAAS_COMMERCE_DB","SAAS_CATALOG_TENANT_ID","ISP_HOSTING_MODE","MASTER_INSTALLATION","LICENSE_SIGNING_SECRET","PAYMENT_POLICY_DB","PAYMENT_POLICY_TENANT_ID","ADMIN_SETUP_TOKEN","ERP_INSTALL_MODE","OTP_EMAIL_ENABLED","OTP_EMAIL_DAILY_CAP","OTP_EMAIL_FROM_NAME","OTP_RESEND_API_KEY","OTP_RESEND_FROM","OTP_EMAIL_CF","OTP_CLOUDFLARE_ACCOUNT_ID","OTP_CLOUDFLARE_API_TOKEN","OTP_CLOUDFLARE_VERIFIED","OTP_CLOUDFLARE_FROM","OTP_CLOUDFLARE_RECIPIENTS","BILLING_EMAIL_RESEND_KEY","BILLING_EMAIL_FROM","BILLING_EMAIL_ENABLED","BILLING_EMAIL_START_AT","BILLING_EMAIL_FROM_NAME","BILLING_EMAIL_DAILY_CAP"];
// The platform's sending accounts. An ISP gets them only as the default for one-time codes.
const codeAccounts=["RESEND_API_KEY","EMAIL_FROM","OTP_WHATSAPP_TOKEN","OTP_WHATSAPP_PHONE_ID","OTP_WHATSAPP_TEMPLATE","SMS_GATEWAY_URL","SMS_GATEWAY_TOKEN","TELEGRAM_BOT_TOKEN","TELEGRAM_BOT_NAME"];

export function tenantStore(bucket:R2Bucket,tenant:string):R2Bucket{
 const prefix="isp/"+tenant+"/",add=(key:string)=>prefix+key;
 const strip=<T>(object:T):T=>object&&typeof object==="object"?new Proxy(object as object,{get(target,name){
  const value=Reflect.get(target,name,target);
  if(name==="key"&&typeof value==="string")return value.slice(prefix.length);
  return typeof value==="function"?value.bind(target):value;
 }}) as T:object;
 return {
  get:async(key:string,options?:R2GetOptions)=>strip(await bucket.get(add(key),options)),
  head:async(key:string)=>strip(await bucket.head(add(key))),
  put:async(key:string,value:Parameters<R2Bucket["put"]>[1],options?:R2PutOptions)=>strip(await bucket.put(add(key),value,options)),
  delete:(keys:string|string[])=>bucket.delete(Array.isArray(keys)?keys.map(add):add(keys)),
  list:async(options:R2ListOptions={})=>{
   const found=await bucket.list({...options,prefix:add(options.prefix??""),...options.startAfter?{startAfter:add(options.startAfter)}:{}});
   return {...found,objects:found.objects.map(strip),delimitedPrefixes:(found.delimitedPrefixes??[]).map(item=>item.slice(prefix.length))};
  }
 } as unknown as R2Bucket;
}
export function tenantCache(kv:KVNamespace,tenant:string):KVNamespace{
 const prefix="isp/"+tenant+"/",add=(key:string)=>prefix+key;
 const call=kv as unknown as Record<string,(...args:unknown[])=>Promise<unknown>>;
 return {
  get:(key:string|string[],options?:unknown)=>{if(Array.isArray(key))throw TypeError("Bulk cache reads are not available");return call.get(add(key),options);},
  getWithMetadata:(key:string,options?:unknown)=>call.getWithMetadata(add(key),options),
  put:(key:string,value:unknown,options?:unknown)=>call.put(add(key),value,options),
  delete:(key:string)=>call.delete(add(key)),
  list:async(options:KVNamespaceListOptions={})=>{
   const found=await kv.list({...options,prefix:add(options.prefix??"")});
   return {...found,keys:found.keys.map(item=>({...item,name:item.name.slice(prefix.length)}))};
  }
 } as unknown as KVNamespace;
}
export function tenantEnv<E extends object>(env:E,tenant:string,origin:string,database:IspDatabaseStub):E{
 const own:Bindings={...env as Bindings};
 for(const name of platformOnly)delete own[name];
 for(const name of codeAccounts)delete own[name];
 // Set only here: the central register, not a licence key, decides whether a hosted ISP runs.
 own.JOSLINK_HOSTED_TENANT=tenant;
 own.DB=ispDatabase(database);
 for(const name of stores)if(own[name])own[name]=tenantStore(own[name] as R2Bucket,tenant);
 if(own.CACHE)own.CACHE=tenantCache(own.CACHE as KVNamespace,tenant);
 // The app download is one public file for every ISP, so it stays shared.
 own.ERP_INSTALL_ORIGIN=origin;own.STAFF_WEBAUTHN_ORIGIN=origin;own.PAYMENT_POLICY_MODE="owner_standalone";
 return own as E;
}

export type HostingEnv={ISP_HOSTING_MODE?:string;JOSLINK_BASE_DOMAIN?:string;ERP_INSTALL_ORIGIN?:string;SAAS_COMMERCE_DB?:D1Database;DB?:unknown;
 ISP_DATABASE?:{idFromName(name:string):unknown;get(id:unknown):IspDatabaseStub}};
const refused=(status:number)=>new Response(status===404?"Not found":"This ISP software is not switched on.",{status,headers:{"Cache-Control":"private, no-store","Content-Type":"text/plain; charset=utf-8","X-Content-Type-Options":"nosniff"}});

type Prepare=(own:D1Database,tenant:string)=>Promise<void>;
/** The env to serve this request with, or the refusal to send instead. */
export async function hostedEnv<E extends HostingEnv>(env:E,request:Request,prepare?:Prepare):Promise<E|Response>{
 if(env.ISP_HOSTING_MODE!=="shared-v1")return env;
 const host=new URL(request.url).hostname,base=normalizeLicenseDomain(env.JOSLINK_BASE_DOMAIN);
 // The installation's own address and the base domain keep the installation's data.
 let own="";try{own=new URL(env.ERP_INSTALL_ORIGIN??"").hostname;}catch{}
 if(!base||host===own||host===base||host==="www."+base||!host.endsWith("."+base))return env;
 const db=env.SAAS_COMMERCE_DB,spaces=env.ISP_DATABASE;
 if(!db||db===env.DB||!spaces)return refused(503);
 const row=await db.prepare("SELECT t.tenant_id,t.state,l.term,l.expires_at_ms FROM saas_domains d JOIN saas_tenants t ON t.tenant_id=d.tenant_id LEFT JOIN saas_licenses l ON l.tenant_id=t.tenant_id WHERE d.hostname=?")
  .bind(host).first<{tenant_id:string;state:string;term:string|null;expires_at_ms:number|null}>();
 if(!row)return refused(404);
 const status=ispStatus(row.state,row.term,row.expires_at_ms,Date.now());
 if(status!=="free"&&status!=="active")return refused(403);
 const scoped=tenantEnv(env,row.tenant_id,"https://"+host,spaces.get(spaces.idFromName(row.tenant_id)));
 if(prepare)await prepare((scoped as {DB:D1Database}).DB,row.tenant_id);
 // The platform's accounts and saved channels are this ISP's default for codes only.
 const platform=Object.fromEntries(codeAccounts.flatMap(name=>name in env?[[name,(env as Bindings)[name]]]:[]));
 return Object.assign(scoped,{OTP_DEFAULT:{...platform,...await savedChannels(env as unknown as OtpEnv)}});
}
