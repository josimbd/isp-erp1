import type {AuthEnv,StaffSession} from "./auth.server";
import {getStaffSession,hasPermission,isSameOrigin} from "./auth.server";
import {paymentBranchScope} from "./payment-settings-access.server";
import {paymentPortalTenant,readPaymentPolicy,permitsFeature,permitsGateway} from "./payment-tenant-policy.server";
import {isLicenseAuthority,normalizeLicenseDomain,readLicenseJSON} from "./commercial-license-config.server";
import {installationTenant} from "./installation-identity.server";
import {tenantSettingsAdmin} from "./master-settings-access.server";
import {encryptMerchant,decryptMerchantScoped} from "./payment-merchant-vault.server";

export type JoslinkEnv=AuthEnv&{
 JOSLINK_COMMERCIAL_PROVISIONING?:string; JOSLINK_API_ORIGIN?:string; LICENSE_SERVER_URL?:string;
 LICENSE_KEY?:string; JOSLINK_LICENSE_STORAGE_KEY?:string; ERP_INSTALL_ORIGIN?:string;
 JOSLINK_INSTALLATION_ID?:string; JOSLINK_FIRST_PARTY_INSTALLATION?:string; JOSLINK_FIRST_PARTY_DOMAINS?:string;
};
type Scope={tenant_id:string;installation_id:string;domain_or_ip:string;origin:string;api:string};
type Payment={bkash_number:string;nagad_number:string;gateway_url:string;hello_email:string;support_email:string;support_phone:string};
type Result={active:true;expires_at:number}|{active:false;payment:Payment|null;submissionToken?:string};
const storageKey="security.joslink.provisioning.v1";
const id=/^[a-zA-Z0-9_-]{1,80}$/;
const keyFormat=/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const json=(body:object,status=200)=>Response.json(body,{status,headers});
const unavailable=()=>json({ok:false,error:"Commercial verification unavailable. No action started."},503);
const required=()=>Response.json({ok:false,error:"JOSLink license activation required. Open the activation page or contact your ISP administrator.",activation_path:"/joslink-license/activate"},{status:402,headers:{...headers,"X-JOSLink-Activation":"required"}});
const enabled=(env:JoslinkEnv)=>env.JOSLINK_COMMERCIAL_PROVISIONING==="true";
function httpsOrigin(value:unknown){
 if(typeof value!=="string")throw Error("Missing canonical deployment origin");
 const u=new URL(value);
 if(u.protocol!=="https:"||u.origin!==value||u.port||u.username||u.password)throw Error("Invalid canonical deployment origin");
 return u;
}
function hostName(host:string){
 if(normalizeLicenseDomain(host))return host;
 if(/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)&&host.split(".").every(s=>String(Number(s))===s&&Number(s)<=255))return host;
 throw Error("Invalid installation hostname");
}
async function scope(env:JoslinkEnv,request:Request):Promise<Scope|null>{
 if(!enabled(env))return null;
 if(isLicenseAuthority(env,request))return null; // Existing primary authority unchanged.
 const own=httpsOrigin(env.ERP_INSTALL_ORIGIN);
 if(new URL(request.url).origin!==own.origin)throw Error("Installation origin mismatch");
 const host=hostName(own.hostname);
 const tenant=await installationTenant(env);
 // Trusted deployment variables only, never request Host, forwarded headers or client tenant data.
 if(env.JOSLINK_FIRST_PARTY_INSTALLATION==="true"){
  const roots=(env.JOSLINK_FIRST_PARTY_DOMAINS??"").split(",").map(x=>x.trim());
  if(roots.length>0&&roots.every(x=>normalizeLicenseDomain(x)===x)&&roots.some(x=>host===x||host.endsWith("."+x)))return null;
  throw Error("First-party deployment not qualified");
 }
 if(!id.test(env.JOSLINK_INSTALLATION_ID??"")||!id.test(tenant))throw Error("Installation identity unavailable");
 const api=httpsOrigin(env.JOSLINK_API_ORIGIN);
 if(httpsOrigin(env.LICENSE_SERVER_URL).origin!==api.origin||api.origin===own.origin)throw Error("Invalid authority configuration");
 return {tenant_id:tenant,installation_id:env.JOSLINK_INSTALLATION_ID!,domain_or_ip:host,origin:own.origin,api:api.origin};
}
const bind=(s:Scope)=>({domain_or_ip:s.domain_or_ip,installation_id:s.installation_id,tenant_id:s.tenant_id});
const scopeKey=(s:Scope)=>["JOSLink-provisioning-v1",s.origin,s.installation_id,s.tenant_id];
function nonce(){return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");}
async function remote(s:Scope,path:string,body:object){
 const response=await fetch(s.api+path,{method:"POST",redirect:"error",cache:"no-store",credentials:"omit",headers:{"Content-Type":"application/json","Accept":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
 if(response.redirected)throw Error("Redirect denied");
 return {status:response.status,data:await readLicenseJSON(response,8192)};
}
function scopedResponse(data:Record<string,unknown>,s:Scope,challenge:string){
 return data.domain_or_ip===s.domain_or_ip&&data.installation_id===s.installation_id&&data.tenant_id===s.tenant_id&&data.nonce===challenge;
}
function projectPayment(value:unknown):Payment {
 if(!value||typeof value!=="object"||Array.isArray(value))throw Error("Invalid payment settings");
 const v=value as Record<string,unknown>,out={} as Payment;
 for(const k of ["bkash_number","nagad_number","gateway_url","hello_email","support_email","support_phone"] as const){
  if(typeof v[k]!=="string"||v[k].length>254||/[\x00-\x1f\x7f]/.test(v[k]))throw Error("Invalid payment setting");
  out[k]=v[k];
 }
 for(const k of ["bkash_number","nagad_number","support_phone"] as const)if(out[k]&&!/^\+?[0-9 ]{8,20}$/.test(out[k]))throw Error("Invalid number");
 for(const k of ["hello_email","support_email"] as const)if(out[k]&&!/^[^@\s]+@[^@\s]+\.[a-zA-Z]{2,63}$/.test(out[k]))throw Error("Invalid email");
 if(out.gateway_url){
  const u=new URL(out.gateway_url);
  if(u.protocol!=="https:"||u.username||u.password||u.port||u.hash||/\s/.test(out.gateway_url))throw Error("Invalid gateway");
 }
 return out;
}
async function verify(s:Scope,key:string):Promise<Result>{
 if(!keyFormat.test(key))return {active:false,payment:null};
 const challenge=nonce(),issued=Date.now();
 const r=await remote(s,"/api/v1/verify",{...bind(s),license_key:key,nonce:challenge,issued_at:issued});
 if(r.status===403)return {active:false,payment:null};
 if(!scopedResponse(r.data,s,challenge))throw Error("Wrong authority response scope");
 if(r.status===200){
  const expires=r.data.expires_at,limit=r.data.license_expires_at,token=r.data.token;
  if(r.data.active!==true||typeof expires!=="number"||typeof limit!=="number"||!Number.isSafeInteger(expires)||!Number.isSafeInteger(limit)||
    expires<=Date.now()||expires>issued+86400000||limit<expires||typeof token!=="string"||token.length<32||token.length>4096)throw Error("Invalid signed lease");
  // Trust the direct fixed HTTPS authority for this single request. HMAC secret and opaque token never enter browser or buyer config.
  return {active:true,expires_at:expires};
 }
 if(r.status===402&&r.data.active===false&&typeof r.data.submission_token==="string"&&r.data.submission_token.length>=32&&r.data.submission_token.length<=4096)
  return {active:false,payment:projectPayment(r.data.payment),submissionToken:r.data.submission_token};
 throw Error("Authority unavailable");
}
async function saved(env:JoslinkEnv,s:Scope){
 const row=await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(storageKey).first<{value:string}>();
 if(!row)return {key:env.LICENSE_KEY??"",before:null};
 if(!env.JOSLINK_LICENSE_STORAGE_KEY)throw Error("Missing local encrypted license storage");
 const opened=await decryptMerchantScoped(JSON.parse(row.value),env.JOSLINK_LICENSE_STORAGE_KEY,scopeKey(s));
 if(!keyFormat.test(opened.licenseKey??""))throw Error("Invalid local license");
 return {key:opened.licenseKey,before:row.value};
}
async function save(env:JoslinkEnv,s:Scope,key:string,before:string|null){
 if(!env.JOSLINK_LICENSE_STORAGE_KEY)throw Error("Local encrypted license storage unavailable");
 const envelope=JSON.stringify(await encryptMerchant({licenseKey:key},env.JOSLINK_LICENSE_STORAGE_KEY,scopeKey(s)));
 const r=before===null?await env.DB.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)").bind(storageKey,envelope).run():
 await env.DB.prepare("UPDATE settings SET value=?,updated_at=CURRENT_TIMESTAMP WHERE key=? AND value=?").bind(envelope,storageKey,before).run();
 if(r.meta.changes!==1)throw Error("Concurrent activation");
}
/** Invoke only after the original same-origin, RBAC, tenant and operation guards. */
export async function requireJoslinkProvisioning(env:JoslinkEnv,request?:Request):Promise<Response|null>{
 if(!enabled(env))return null;
 if(!request)return unavailable();
 try{
  const s=await scope(env,request);if(!s)return null;
  const {key}=await saved(env,s);return (await verify(s,key)).active?null:required();
 }catch{return unavailable();}
}
/** Shared native authorization boundary for NEW global merchant drafts only. */
export async function requireJoslinkNewGlobalMerchant(env:JoslinkEnv,request:Request,provider:string,environment:string){
 if(!enabled(env))return null;
 try{
  const actor=await getStaffSession(env,request);
  if(!actor)return json({ok:false,error:"Login required"},401);
  if(!["admin","super_admin"].includes(actor.role)||!hasPermission(actor,"payment.configure")||!hasPermission(actor,"payments.settlement.settings"))return json({ok:false,error:"Admin settlement settings permission required"},403);
  const policy=await readPaymentPolicy(env);
  if(!paymentPortalTenant(env)||await paymentBranchScope(env,actor)!==null||!permitsFeature(policy,"configure_credentials")||!permitsGateway(policy,provider)||!["sandbox","live"].includes(environment)||environment==="live"&&!permitsFeature(policy,"live_mode"))return json({ok:false,error:"Global merchant configuration unavailable"},403);
  return await requireJoslinkProvisioning(env,request);
 }catch{return unavailable();}
}
function publicResult(r:Result){return r.active?{ok:true,active:true,expires_at:r.expires_at}:{ok:true,active:false,payment:r.payment};}
export async function joslinkLicenseAction(env:JoslinkEnv,request:Request,actor:StaffSession){
 if(!enabled(env)||!["admin","super_admin"].includes(actor.role)||!await tenantSettingsAdmin(env,actor))return json({ok:false},404);
 try{
  const s=await scope(env,request);if(!s)return json({ok:false},404);
  if(new URL(request.url).search)return json({ok:false},400);
  const existing=await saved(env,s);
  if(request.method==="GET")return json(publicResult(await verify(s,existing.key)));
  if(request.method!=="POST"||!isSameOrigin(request))return json({ok:false},403);
  const body=await readLicenseJSON(request,4096),op=body.operation;
  if(op==="activate"&&Object.keys(body).length===2&&typeof body.license_key==="string"&&keyFormat.test(body.license_key)){
   const r=await verify(s,body.license_key);
   if(!r.active&&!r.submissionToken)return json({ok:false,error:"Activation key not recognized."},403);
   await save(env,s,body.license_key,existing.before);return json(publicResult(r));
  }
  if(op==="submit"&&Object.keys(body).length===4&&typeof body.trx_id==="string"&&/^[a-zA-Z0-9_-]{5,80}$/.test(body.trx_id)&&
      typeof body.method==="string"&&["bkash","nagad","gateway"].includes(body.method)&&typeof body.contact==="string"&&body.contact.length<=120&&
      (/^[^\s@]+@[^\s@]+\.[a-zA-Z]{2,63}$/.test(body.contact)||/^\+?[0-9]{8,20}$/.test(body.contact))){
   const r=await verify(s,existing.key);
   if(r.active||!r.submissionToken||!r.payment)return json({ok:false,error:"No pending payment request available."},409);
   if(!r.payment[body.method==="gateway"?"gateway_url":body.method==="nagad"?"nagad_number":"bkash_number"])return json({ok:false},400);
   const submitted=await remote(s,"/api/v1/submit-payment",{...bind(s),submission_token:r.submissionToken,trx_id:body.trx_id.toUpperCase(),method:body.method,contact:body.contact});
   if(![200,201].includes(submitted.status)||!["pending","approved"].includes(String(submitted.data.status)))return json({ok:false,error:"Payment receipt not confirmed. Check status before retrying."},submitted.status===409?409:503);
   return json({ok:true,status:submitted.data.status}); // never treat receipt as license activation
  }
  return json({ok:false,error:"Invalid activation request."},400);
 }catch{return unavailable();}
}
