import {ConfiguredField,providerStatus,UniformPaymentTestPanel} from "../components/UniformPaymentTestPanel";
import {UpayPaymentPanel} from "../components/UpayPaymentPanel";
import {NagadSandboxRunner} from "../components/NagadSandboxRunner";
import {paymentBranchScope,canViewPaymentSettings,canManageMfs} from "../lib/payment-settings-access.server";
import {nagadCredentials,NagadError} from "../lib/nagad-checkout-provider.server";
import {NAGAD_BASE,type NagadMode} from "../lib/nagad-checkout.constants";
import {parseProviderObject} from "../lib/payment-provider-transport.server";
import type {V2ConnectionObservation} from "../lib/bkash-v2-vault.server";
import {PaymentProviderLogo} from "../lib/payment-provider-logo";
import {logoSources,changePaymentLogo} from "../lib/payment-logo.server";
import {readPaymentPolicy,permitsGateway,permitsFeature,paymentPortalTenant,parseMerchantPortalGrants,type MerchantPortalGrant} from "../lib/payment-tenant-policy.server";
import {dateValue,parseValidity,emptyValidity,type PaymentValidity} from "../lib/payment-validity";
import {updateMerchantValidity,type ValidityMerchant} from "../lib/payment-merchant-validity.server";
import {listGlobalProfiles,globalMode,useGlobalMode,loadGlobalProfile,saveGlobalProfile,checkGlobalProfile,type GlobalMerchantDraft} from "../lib/payment-global-profile.server";
import {encryptMerchant,decryptMerchant,type MerchantEnvelope} from "../lib/payment-merchant-vault.server";
import { useUiLanguage } from "../lib/use-ui-language";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {Form,Link,Navigate,Outlet,useActionData,useLoaderData,useLocation,useNavigate,useSearchParams,useFetcher,useRevalidator} from "react-router";
import {NagadEgressPanel,ChannelAccessDialog,availableSuiteModules,ModuleIcon,moduleEnabled,PaymentsSuitePanels,suitePanelStyles,type SuiteModule,type SuiteSnapshot} from "../components/PaymentsSuitePanels";
import {useEffect,useRef,useState} from "react";
import {getStaffSession,hasPermission,isSameOrigin,verifyPassword,type AuthEnv} from "../lib/auth.server";
import {SETTLEMENT_GATEWAYS,SETTLEMENT_GATEWAY_LABELS,type SettlementGateway,type SettlementMode} from "../lib/payment-settlement.constants";

const labels=SETTLEMENT_GATEWAY_LABELS;
const PAYBILL_PROVIDERS=["BKASH_PAYBILL","SSL_COMMERZ_PAYBILL","NAGAD_PAYBILL","ROCKET_PAYBILL","FOSTER_PAYMENT_PAYBILL","WALLETMIX_PAYBILL","BKASH_VFCP","SHURJOPAY_WEBHOOK","OTT_HUB"] as const;
// Configuration catalog only: a saved merchant is always an inactive draft until
// its provider-specific verification adapter passes the activation gate.
const CHECKOUT_PROVIDERS=["BKASH_TOKENIZED_CHECKOUT","NAGAD_CHECKOUT","ROCKET_CHECKOUT","UPAY_CHECKOUT","SHURJOPAY_CHECKOUT","AAMARPAY_CHECKOUT","BANGLA_QR"] as const;
const PROVIDERS:readonly string[]=[...SETTLEMENT_GATEWAYS,...PAYBILL_PROVIDERS,...CHECKOUT_PROVIDERS,"merchant_webhook"];
const LEGACY_PAYBILL_PATHS:Readonly<Record<string,readonly string[]>>={
 BKASH_PAYBILL:["/api/bkash-billquery","/api/bkash-billpayment"],
 NAGAD_PAYBILL:["/api/nagad-billquery","/api/nagad-billpayment"],
};
function paymentScopeAllows(assigned:Awaited<ReturnType<typeof paymentBranchScope>>,branch:number,pop:number|null){
 return assigned===null||assigned.some(a=>a.branch_id===branch&&(a.pop_id===null||a.pop_id===pop));
}
// Normalize only supported DER containers; never reinterpret an invalid key as valid.
function normalizePaymentPem(value:string,label:"PUBLIC KEY"|"PRIVATE KEY"){
 const clean=value.trim();
 if(!clean)return "";
 const begin="-----BEGIN "+label+"-----",end="-----END "+label+"-----";
 const body=(clean.startsWith(begin)&&clean.endsWith(end)?clean.slice(begin.length,-end.length):clean).replace(/\s/g,"");
 if(body.length>8192||! /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(body)||!body)throw Error("Invalid PEM encoding");
 const bytes=Uint8Array.from(atob(body),c=>c.charCodeAt(0));
 if(btoa(String.fromCharCode(...bytes))!==body)throw Error("Invalid base64");
 return begin+"\n"+(body.match(/.{1,64}/g)||[]).join("\n")+"\n"+end;
}
async function validatePaymentPem(value:string,label:"PUBLIC KEY"|"PRIVATE KEY"){
 const pem=normalizePaymentPem(value,label);
 if(!pem)return "";
 const der=Uint8Array.from(atob(pem.split("\n").slice(1,-1).join("")),c=>c.charCodeAt(0));
 const privateKey=label==="PRIVATE KEY";
 const key=await crypto.subtle.importKey(privateKey?"pkcs8":"spki",der,{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,privateKey?["sign"]:["verify"]);
 if((key.algorithm as RsaKeyAlgorithm).modulusLength<2048)throw Error("RSA key too short");
 return pem;
}

type ExtendedScopeRow=MerchantPortalGrant & {merchant_account_id:number};
// Use the authorized stored account's branch/POP, never posted branch IDs.
async function validateMerchantPortalGrants(env:AuthEnv,assigned:Awaited<ReturnType<typeof paymentBranchScope>>,branch:number,pop:number|null,grants:MerchantPortalGrant[]){
 for(const g of grants){
  if(g.pop_id!==null){
   if((pop!==null&&g.pop_id!==pop)||!paymentScopeAllows(assigned,branch,g.pop_id)||!await env.DB.prepare("SELECT id FROM pops WHERE id=? AND branch_id=? AND status='active' AND archived_at IS NULL").bind(g.pop_id,branch).first())return false;
  }
  // The existing BW reseller registry has no branch assignment. Only an
  // installation-wide authorized administrator may configure its grants.
  if(g.reseller_id!==null&&(assigned!==null||pop!==null||!await env.DB.prepare("SELECT id FROM bw_resellers WHERE id=? AND status='active'").bind(g.reseller_id).first()))return false;
 }
 return true;
}
// Shared atomic write for new encrypted drafts and saved accounts. A NULL
// merchant identity aborts the batch if the stored scope no longer matches.
function merchantPortalGrantWrite(db:D1Database,selector:{id:number}|{iv:string;ciphertext:string},tenant:string,branch:number,pop:number|null,staffId:number,grants:MerchantPortalGrant[]){
 const match="id" in selector?"m.id=?":"m.encryption_iv=? AND m.encrypted_credentials=?";
 const matchArgs="id" in selector?[selector.id]:[selector.iv,selector.ciphertext];
 const sql=`INSERT INTO payment_gateway_extended_scopes(merchant_account_id,tenant_id,portal_type,pop_id,reseller_id,is_enabled,updated_by)
 SELECT (SELECT m.id FROM payment_merchant_accounts m JOIN branches b ON b.id=m.branch_id AND b.status='active'
  WHERE ${match} AND m.branch_id=? AND m.pop_id IS ? AND NOT EXISTS(SELECT 1 FROM payment_gateway_extended_scopes x WHERE x.merchant_account_id=m.id AND x.tenant_id<>?)
  AND (json_extract(g.value,'$.pop_id') IS NULL OR EXISTS(SELECT 1 FROM pops p WHERE p.id=json_extract(g.value,'$.pop_id') AND p.branch_id=m.branch_id AND p.status='active' AND p.archived_at IS NULL AND (m.pop_id IS NULL OR m.pop_id=p.id)))
  AND (json_extract(g.value,'$.reseller_id') IS NULL OR (m.pop_id IS NULL AND EXISTS(SELECT 1 FROM bw_resellers r WHERE r.id=json_extract(g.value,'$.reseller_id') AND r.status='active')))),
  ?,json_extract(g.value,'$.portal_type'),json_extract(g.value,'$.pop_id'),json_extract(g.value,'$.reseller_id'),json_extract(g.value,'$.is_enabled'),?
 FROM json_each(?) g WHERE 1
 ON CONFLICT DO UPDATE SET is_enabled=excluded.is_enabled,updated_by=excluded.updated_by,updated_at=datetime('now') WHERE payment_gateway_extended_scopes.tenant_id=excluded.tenant_id`;
 return db.prepare(sql).bind(...matchArgs,branch,pop,tenant,tenant,staffId,JSON.stringify(grants));
}

// Mirror explicit extended mappings into the legacy visibility gate. The
// extended mapping still narrows access to the exact POP/reseller and merchant.
function legacyGrantWrites(db:D1Database,tenant:string,provider:string,branch:number,accountPop:number|null,staff:number,grants:MerchantPortalGrant[]){
 const touched=new Map<string,{portal:string;pop:number|null}>();
 for(const g of grants){const portal=g.portal_type==="pop_portal"?"pop":g.portal_type==="bw_reseller_portal"?"reseller":"customer";const pop=g.pop_id??accountPop;touched.set(portal+":"+pop,{portal,pop});}
 return [...touched.values()].map(({portal,pop})=>db.prepare(`INSERT INTO payment_gateway_scopes(provider,branch_id,pop_id,portal,enabled,updated_by)
 VALUES(?,?,?,?,EXISTS(SELECT 1 FROM payment_gateway_extended_scopes es JOIN payment_merchant_accounts m ON m.id=es.merchant_account_id WHERE es.tenant_id=? AND m.provider=? AND m.branch_id=? AND es.is_enabled=1 AND COALESCE(es.pop_id,m.pop_id) IS ? AND (CASE es.portal_type WHEN 'pop_portal' THEN 'pop' WHEN 'bw_reseller_portal' THEN 'reseller' ELSE 'customer' END)=?),?)
 ON CONFLICT DO UPDATE SET enabled=excluded.enabled,updated_by=excluded.updated_by,updated_at=datetime('now')`).bind(provider,branch,pop,portal,tenant,provider,branch,pop,portal,staff));
}
const response=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return response({success:false,error:"Staff login required"},401);
 if(!canViewPaymentSettings(s))
  return response({success:false,error:"Settlement settings permission required"},403);
 const policy=await readPaymentPolicy(env);
 const allowedProviders=PROVIDERS.filter(p=>permitsGateway(policy,p));
 const modes=(await env.DB.prepare(
  "SELECT gateway,settlement_mode,updated_at FROM payment_gateway_settlement_modes ORDER BY gateway"
 ).all<{gateway:string;settlement_mode:string;updated_at:string}>()).results||[];
 const [branches,pops,scopes,merchants]=await Promise.all([env.DB.prepare("SELECT id,name,branch_code FROM branches WHERE status='active' ORDER BY name").all<{id:number;name:string;branch_code:string}>(),env.DB.prepare("SELECT id,name,branch_id FROM pops WHERE status='active' AND branch_id IS NOT NULL ORDER BY name").all<{id:number;name:string;branch_id:number}>(),env.DB.prepare("SELECT provider,branch_id,pop_id,portal,enabled FROM payment_gateway_scopes ORDER BY branch_id,pop_id").all<{provider:string;branch_id:number;pop_id:number|null;portal:string;enabled:number}>(),env.DB.prepare("SELECT id,provider,account_name,branch_id,pop_id,environment,status,created_at,activation_at_ms,expiry_at_ms FROM payment_merchant_accounts ORDER BY id DESC LIMIT 100").all<{id:number;provider:string;account_name:string;branch_id:number;pop_id:number|null;environment:string;status:string;created_at:string;activation_at_ms:number|null;expiry_at_ms:number|null}>()]);
 // Never expose unassigned branch/POP merchant metadata to a tenant-local admin.
 const assigned=await paymentBranchScope(env,s);
 const allowed=(branch:number,pop:number|null)=>paymentScopeAllows(assigned,branch,pop);
 const visibleMerchants=(merchants.results||[]).filter(m=>allowed(m.branch_id,m.pop_id)&&permitsGateway(policy,m.provider));
 const evidence=visibleMerchants.length?(await env.DB.prepare("SELECT entity_id,MAX(created_at) AS verified_at FROM erp_audit_logs WHERE action='payments.merchant.connection_test' AND entity_type='merchant_account' AND json_valid(after_json) AND json_extract(after_json,'$.result') IN ('grant_token_verified','nagad_signed_initialize_verified') GROUP BY entity_id").all<{entity_id:string;verified_at:string}>()).results||[]:[];
 const evidenceById=new Map(evidence.map(r=>[String(r.entity_id),r.verified_at]));
 // Receipt evidence is distinct from successful provider verification.
 const callbacks=visibleMerchants.length?(await env.DB.prepare("SELECT a.merchant_account_id,MAX(e.created_at) AS callback_at FROM payment_checkout_events e JOIN payment_checkout_attempts a ON a.id=e.attempt_id WHERE e.event_type IN ('callback_received','webhook_received','ipn_received') GROUP BY a.merchant_account_id").all<{merchant_account_id:number;callback_at:string}>()).results||[]:[];
 const callbackById=new Map(callbacks.map(r=>[r.merchant_account_id,r.callback_at]));

 const effectiveFeatures=["configure_credentials","live_mode","auto_settlement_renewal","paybill_webhook","manual_approval"].map(key=>({key,allowed:policy.has("feature."+key)}));
 const roleMappings=["admin","super_admin"].includes(s.role)?(await env.DB.prepare("SELECT r.role_key,r.role_name,p.permission_key,COALESCE(rp.allowed,0) AS allowed FROM roles r CROSS JOIN permissions p LEFT JOIN role_permissions rp ON rp.role_id=r.id AND rp.permission_id=p.id WHERE p.permission_key IN (\'payment.view\',\'payment.configure\',\'payment.approve_settlement\',\'payment.reveal_secret\') AND r.role_key NOT IN (\'admin\',\'super_admin\') ORDER BY r.role_name,p.permission_key").all<{role_key:string;role_name:string;permission_key:string;allowed:number}>()).results:[];
 const masterOrigin=(env as AuthEnv & {MASTER_ORIGIN?:string}).MASTER_ORIGIN;let masterLink:string|null=null;try{const u=new URL(masterOrigin||"");if(u.protocol==="https:"&&u.origin===masterOrigin)masterLink=u.origin;}catch{}
 const paymentLogos=await logoSources(env,allowedProviders);
 let extendedScopes:ExtendedScopeRow[]=[],resellers:Array<{id:number;name:string}>=[],extendedScopesReady=false;
 const scopeTenant=paymentPortalTenant(env);
 if(scopeTenant){
  try{
   const rows=await env.DB.prepare("SELECT merchant_account_id,portal_type,pop_id,reseller_id,is_enabled FROM payment_gateway_extended_scopes WHERE tenant_id=? ORDER BY merchant_account_id,portal_type,pop_id,reseller_id").bind(scopeTenant).all<ExtendedScopeRow>();
   const visibleIds=new Set(visibleMerchants.map(m=>m.id));
   extendedScopes=(rows.results||[]).filter(r=>visibleIds.has(r.merchant_account_id)&&(assigned===null||r.reseller_id===null));
   if(assigned===null)resellers=(await env.DB.prepare("SELECT id,name FROM bw_resellers WHERE status='active' ORDER BY name,id").all<{id:number;name:string}>()).results||[];
   extendedScopesReady=true;
  }catch{/* Migration not ready; keep the existing configuration readable. */}
 }
 const globalAllowed=assigned===null&&!!scopeTenant&&["admin","super_admin"].includes(s.role)&&hasPermission(s,"payment.configure")&&hasPermission(s,"payments.settlement.settings")&&permitsFeature(policy,"configure_credentials");
 let globalDrafts:GlobalMerchantDraft[]=[],globalReady=false;
 const globalModes:Record<string,string>={};
 let paybillReceiverConfigured=false,upayActiveProfileId="";
 let v2Connection:{environment:string;validity:Record<"sandbox"|"live",PaymentValidity>;profiles:Record<string,{configured:boolean}>;observations:Record<"sandbox"|"live",V2ConnectionObservation|null>}|null=null;
 if(globalAllowed&&scopeTenant&&permitsGateway(policy,"BKASH_TOKENIZED_CHECKOUT")){
  try{const {activeMode,configuredProfiles,v2ConnectionObservations,readV2Validity}=await import("../lib/bkash-v2-vault.server");v2Connection={environment:await activeMode(env,scopeTenant),validity:{sandbox:await readV2Validity(env,scopeTenant,"sandbox"),live:await readV2Validity(env,scopeTenant,"live")},profiles:await configuredProfiles(env,scopeTenant),observations:await v2ConnectionObservations(env,scopeTenant)};}catch{}
 }
 if(globalAllowed&&scopeTenant){try{
  globalDrafts=(await listGlobalProfiles(env,scopeTenant,true)).filter(m=>permitsGateway(policy,m.provider));
  if(permitsGateway(policy,"BKASH_PAYBILL"))paybillReceiverConfigured=(await (await import("../lib/bkash-paybill-v14.server")).bkashV14SettingsStatus(env,scopeTenant).catch(()=>({configured:false}))).configured;
  await Promise.all([...new Set(globalDrafts.map(m=>m.provider))].map(async p=>{const mode=await globalMode(env,scopeTenant,p);if(mode)globalModes[p]=mode.environment;}));
  if(globalDrafts.length){
   const checks=(await env.DB.prepare(`SELECT entity_id,after_json FROM erp_audit_logs WHERE action='payments.global_profile.connection_test' AND entity_type='global_merchant_profile' AND entity_id IN (SELECT value FROM json_each(?)) AND json_valid(after_json) ORDER BY id DESC LIMIT 500`).bind(JSON.stringify(globalDrafts.map(x=>x.id))).all<{entity_id:string;after_json:string}>()).results||[];
   globalDrafts=globalDrafts.map(m=>{const found=checks.find(r=>r.entity_id===m.id&&JSON.parse(r.after_json).revision===(m.updatedAt??m.createdAt));return {...m,connection:found?JSON.parse(found.after_json).connection:undefined};});
  }
  if(permitsGateway(policy,"UPAY_CHECKOUT")){
   const {upayControl}=await import("../lib/upay-sandbox-model.server");const upay=await upayControl(env,scopeTenant);
   if(upay.profileId){globalModes.UPAY_CHECKOUT=upay.environment;upayActiveProfileId=upay.profileId;}
  }
  globalReady=true;
 }catch{/* fail closed, keep legacy settings readable */}}
 return response({success:true,globalAllowed,globalReady,globalDrafts,globalModes,v2Connection,paybillReceiverConfigured,upayActiveProfileId,paymentLogos,extendedScopes,resellers,extendedScopesReady,effectiveFeatures,roleMappings,masterLink,allowedProviders,modes:modes.filter(m=>permitsGateway(policy,m.gateway)),branches:(branches.results||[]).filter(b=>assigned===null||assigned.some(a=>a.branch_id===b.id)),pops:(pops.results||[]).filter(p=>allowed(p.branch_id,p.id)),scopes:(scopes.results||[]).filter(x=>allowed(x.branch_id,x.pop_id)&&permitsGateway(policy,x.provider)),merchants:visibleMerchants.map(m=>({...m,last_verification_at:evidenceById.get(String(m.id))||null,last_callback_at:callbackById.get(m.id)||null})),
  callbackOrigin:new URL(request.url).origin,
  credentialStorageReady:/^[0-9a-f]{64}$/i.test((env as AuthEnv & {PAYMENT_CREDENTIAL_ENCRYPTION_KEY?:string}).PAYMENT_CREDENTIAL_ENCRYPTION_KEY||""),
  canManageMfs:canManageMfs(s,scopeTenant,assigned===null,policy),
  canEdit:permitsFeature(policy,"configure_credentials")&&hasPermission(s,"payment.configure")&&hasPermission(s,"payments.settlement.settings")&&(s.role==="admin"||s.role==="super_admin"),
  note:"Auto applies only after server-to-server merchant verification; it never trusts a redirect or customer-entered TrxID."});
}
export async function action({context,request,profileForm}:ActionFunctionArgs & {profileForm?:FormData}){
 if(request.method!=="POST")return response({success:false,error:"POST required"},405);
 if(!isSameOrigin(request))return response({success:false,error:"Same origin required"},403);
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return response({success:false,error:"Login required"},401);
 if(!hasPermission(s,"payment.configure")||!hasPermission(s,"payments.settlement.settings")||!["admin","super_admin"].includes(s.role))
  return response({success:false,error:"Admin settlement settings permission required"},403);
 if(Number(request.headers.get("content-length")||0)>3*1024*1024)return response({success:false,error:"Request too large"},413);
 const form=profileForm??await request.formData();
 const intent=String(form.get("intent")||"settlement");
 const policy=await readPaymentPolicy(env);
 if(!permitsFeature(policy,"configure_credentials"))return response({success:false,error:"Central payment configuration permission required"},403);
 if(intent==="logo_upload"||intent==="logo_remove"){
  const provider=String(form.get("provider")||"");
  if(!PROVIDERS.includes(provider)||!permitsGateway(policy,provider))return response({success:false,error:"Gateway denied"},403);
  try{await changePaymentLogo(env,provider,form.get("logo"),intent==="logo_remove",s.staffId);return response({success:true,message:"Payment logo updated"});}
  catch{return response({success:false,error:"Logo update failed; use a supported image or simple safe SVG up to 2 MB"},400);}
 }
 if(intent==="merchant"||intent==="scope"||intent==="settlement"){
  const provider=String(form.get(intent==="settlement"?"gateway":"provider")||"");
  if(!permitsGateway(policy,provider))return response({success:false,error:"Gateway denied by central policy"},403);
  if(form.get("environment")==="live"&&!permitsFeature(policy,"live_mode"))return response({success:false,error:"Live mode denied by central policy"},403);
  if(form.get("settlement_mode")==="auto"&&!permitsFeature(policy,"auto_settlement_renewal"))return response({success:false,error:"Auto settlement denied by central policy"},403);
 }

 if(intent==="global_connection"){
  const tenant=paymentPortalTenant(env),provider=String(form.get("provider")||""),environment=String(form.get("environment")||""),id=String(form.get("global_id")||"");
  if(!tenant||await paymentBranchScope(env,s)!==null||!PROVIDERS.includes(provider)||!permitsGateway(policy,provider)||!["sandbox","live"].includes(environment)||environment==="live"&&!permitsFeature(policy,"live_mode"))return response({success:false,error:"Global profile permission required"},403);
  if(!id)return response({success:false,error:"আগে Credentials দিন"},400);
  try{const metadata=await checkGlobalProfile(env,tenant,id,provider,environment,s.staffId,request.headers.get("CF-Connecting-IP")??"");return response({success:true,message:metadata.connection?.detail,connection:metadata.connection});}
  catch{return response({success:false,error:"Connection check unavailable; no credential or payment changes made"},503);}
 }
 if(intent==="global_mode"||intent==="global_reveal"){
  const tenant=paymentPortalTenant(env),provider=String(form.get("provider")||""),environment=String(form.get("environment")||""),id=String(form.get("global_id")||"");
  if(!tenant||await paymentBranchScope(env,s)!==null||!PROVIDERS.includes(provider)||!permitsGateway(policy,provider)||!["sandbox","live"].includes(environment)||environment==="live"&&!permitsFeature(policy,"live_mode"))return response({success:false,error:"Global profile permission required"},403);
  if(!id)return response({success:false,error:"আগে Credentials দিন"},400);
  try{
   if(intent==="global_mode"){await useGlobalMode(env,tenant,id,provider,environment,s.staffId);return response({success:true,message:"Environment saved; provider verification still required."});}
   if(!hasPermission(s,"payment.reveal_secret"))return response({success:false,error:"Reveal permission required"},403);
   const password=String(form.get("admin_password")||"");
   if(!password||password.length>256)return response({success:false,error:"Admin password required"},400);
   const throttle="payments:reveal:"+s.staffId,attempts=Number(await env.CACHE.get(throttle)||0);
   if(!Number.isFinite(attempts)||attempts>=6)return response({success:false,error:"Too many attempts"},429);
   const auth=await env.DB.prepare("SELECT a.password_hash,a.password_salt,a.iterations FROM staff_auth a JOIN staff s ON s.id=a.staff_id LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE a.staff_id=? AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1").bind(s.staffId).first<{password_hash:string;password_salt:string;iterations:number}>();
   if(!auth||!await verifyPassword(password,auth.password_hash,auth.password_salt,auth.iterations)){
    await env.CACHE.put(throttle,String(attempts+1),{expirationTtl:900});
    await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.global_profile.reveal_denied','payments','global_merchant_profile',?,?)").bind(s.staffId,id,JSON.stringify({reason:"reauth_failed"})).run();
    return response({success:false,error:"Password verification failed"},401);
   }
   const profile=await loadGlobalProfile(env,tenant,id,provider,environment);
   await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.global_profile.revealed','payments','global_merchant_profile',?,?)").bind(s.staffId,id,JSON.stringify({provider,environment})).run();
   await env.CACHE.delete(throttle);
   return response({success:true,credentials:profile.values});
  }catch{return response({success:false,error:"Profile unavailable or credentials required"},409);}
 }
 if(intent==="merchant_reveal"){
  if(!hasPermission(s,"payment.reveal_secret"))return response({success:false,error:"Reveal permission required"},403);
  const id=Number(form.get("merchant_account_id")),password=String(form.get("admin_password")||"");
  if(!Number.isSafeInteger(id)||id<1||!password||password.length>256)return response({success:false,error:"Invalid reveal request"},400);
  const throttle="payments:reveal:"+s.staffId;
  try{
   const row=await env.DB.prepare("SELECT id,provider,account_name,branch_id,pop_id,environment,encrypted_credentials,encryption_iv FROM payment_merchant_accounts WHERE id=?").bind(id).first<MerchantEnvelope & {id:number}>();
   if(!row)return response({success:false,error:"Merchant account unavailable"},404);
  if(!permitsGateway(policy,row.provider)||(row.environment==="live"&&!permitsFeature(policy,"live_mode")))return response({success:false,error:"Merchant denied by central policy"},403);
   if(!paymentScopeAllows(await paymentBranchScope(env,s),row.branch_id,row.pop_id))return response({success:false,error:"Branch/POP permission required"},403);
   const attempts=Number(await env.CACHE.get(throttle)||0);
   if(!Number.isFinite(attempts)||attempts>=6)return response({success:false,error:"Too many attempts"},429);
   const auth=await env.DB.prepare("SELECT a.password_hash,a.password_salt,a.iterations FROM staff_auth a JOIN staff s ON s.id=a.staff_id LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE a.staff_id=? AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1").bind(s.staffId).first<{password_hash:string;password_salt:string;iterations:number}>();
   if(!auth||!await verifyPassword(password,auth.password_hash,auth.password_salt,auth.iterations)){
    await env.CACHE.put(throttle,String(attempts+1),{expirationTtl:900});
    await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.merchant.reveal_denied','payments','merchant_account',?,?)").bind(s.staffId,String(id),JSON.stringify({reason:"reauth_failed"})).run();
    return response({success:false,error:"Password verification failed"},401);
   }
   const key=(env as AuthEnv & {PAYMENT_CREDENTIAL_ENCRYPTION_KEY?:string}).PAYMENT_CREDENTIAL_ENCRYPTION_KEY;
   if(!key)return response({success:false,error:"Credential vault unavailable"},503);
   const values=await decryptMerchant(row,key);
   // Existing vault contract forbids returning plaintext.
   const masked=Object.fromEntries(Object.entries(values).filter(([k])=>k!=="verificationMode").map(([k,v])=>[k,v?"****"+(v.length>8?v.slice(-4):""):"Not configured"]));
   await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.merchant.masked_reveal','payments','merchant_account',?,?)").bind(s.staffId,String(id),JSON.stringify({provider:row.provider,environment:row.environment})).run();
   await env.CACHE.delete(throttle);
   return response({success:true,message:"Credential review authenticated. Full secrets remain server-only.",masked});
  }catch{return response({success:false,error:"Credential review unavailable"},503);}
 }
 if(intent==="merchant_check"){
  const id=Number(form.get("merchant_account_id"));
  if(!Number.isSafeInteger(id)||id<1)return response({success:false,error:"Invalid merchant account"},400);
  const row=await env.DB.prepare("SELECT id,provider,account_name,branch_id,pop_id,environment,status,api_base_url,encrypted_credentials,encryption_iv FROM payment_merchant_accounts WHERE id=?").bind(id).first<MerchantEnvelope & {id:number;status:string;api_base_url:string|null}>();
  if(!row)return response({success:false,error:"Merchant account unavailable"},404);
  if(!permitsGateway(policy,row.provider)||(row.environment==="live"&&!permitsFeature(policy,"live_mode")))return response({success:false,error:"Merchant denied by central policy"},403);
  if(!paymentScopeAllows(await paymentBranchScope(env,s),row.branch_id,row.pop_id))return response({success:false,error:"Branch/POP permission required"},403);
  if(row.provider==="BKASH_TOKENIZED_CHECKOUT"){
   if(row.status==="disabled")return response({success:false,error:"Merchant account disabled"},409);
   const {checkV2Connection}=await import("../lib/bkash-v2.server");
   const {V2Error}=await import("../lib/bkash-v2-token.server");
   try{return response(await checkV2Connection(env,row.environment,id));}
   catch(error){return error instanceof V2Error?response({success:false,error:error.code,...error.detail},error.status):response({success:false,error:"V2 connection unavailable"},503);}
  }
  const runtime=context.cloudflare.env as AuthEnv & {PAYMENT_CREDENTIAL_ENCRYPTION_KEY?:string;BKASH_CHECKOUT_SANDBOX_GRANT_URL?:string;BKASH_CHECKOUT_LIVE_GRANT_URL?:string};
  try{
   if(!runtime.PAYMENT_CREDENTIAL_ENCRYPTION_KEY)return response({success:false,error:"Encryption secret unavailable"},503);
   const credentials=await decryptMerchant(row,runtime.PAYMENT_CREDENTIAL_ENCRYPTION_KEY);
   if(row.status==="disabled")return response({success:false,error:"Merchant account disabled"},409);
   if(!["bkash","BKASH_TOKENIZED_CHECKOUT"].includes(row.provider)){
    const paybill=["BKASH_PAYBILL","NAGAD_PAYBILL"].includes(row.provider);
    const nagad=["nagad","NAGAD_CHECKOUT"].includes(row.provider);
    const upay=row.provider==="UPAY_CHECKOUT";
    const ssl=row.provider==="sslcommerz";
    if(!paybill&&!nagad&&!upay&&!ssl)return response({success:false,error:"Provider connection adapter unavailable"},503);
    const required=paybill?["apiKey","authorizationToken","creditShortCode"]:nagad?["merchantId","merchantPrivateKey","gatewayPublicKey"]:ssl?["merchantId","storePassword"]:["merchantId","apiKey","apiSecret"];
    const auditReadiness=async(result:string)=>env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.merchant.connection_test','payments','merchant_account',?,?)").bind(s.staffId,String(id),JSON.stringify({provider:row.provider,environment:row.environment,result,activation:false})).run();
    if(required.some(k=>!credentials[k]?.trim())){await auditReadiness("missing_credentials");return response({success:false,error:"Required merchant credential fields are missing"},400);}
    if(nagad){
     try{
      const c=nagadCredentials({...credentials,apiBase:row.api_base_url??""},row.environment as NagadMode);
      await (await import("../lib/nagad-api-audit.server")).nagadConnectionCheck(runtime,paymentPortalTenant(runtime)??"",row.environment as NagadMode,c,request.headers.get("CF-Connecting-IP")??"");
      // Only a genuine signed response promotes this exact encrypted merchant.
      const result=await env.DB.prepare("UPDATE payment_merchant_accounts SET status='verified',activation_at_ms=COALESCE(activation_at_ms,?),updated_at=datetime('now') WHERE id=? AND provider=? AND environment=? AND encrypted_credentials=? AND encryption_iv=? AND status IN ('draft','verified') AND (expiry_at_ms IS NULL OR expiry_at_ms>?)").bind(Date.now(),id,row.provider,row.environment,row.encrypted_credentials,row.encryption_iv,Date.now()).run();
      if(result.meta.changes!==1)return response({success:false,error:"Merchant changed or expired during verification"},409);
      await auditReadiness("nagad_signed_initialize_verified");
      return response({success:true,message:"Connected — Nagad signed Initialize verified. No payment charged."});
     }catch(error){await auditReadiness("nagad_connection_failed");return response({success:false,error:error instanceof NagadError?error.display:"Nagad verification unavailable"},502);}
    }
    await auditReadiness(paybill?"paybill_credentials_present":nagad?"rsa_key_format_valid":"credential_fields_present");
    return response({success:false,error:"Local credential readiness passed; remote provider verification is not configured. Provider connection pending."},503);
   }
   const approved=row.environment==="sandbox"?runtime.BKASH_CHECKOUT_SANDBOX_GRANT_URL:row.environment==="live"?runtime.BKASH_CHECKOUT_LIVE_GRANT_URL:undefined;
   if(!approved||!row.api_base_url)return response({success:false,error:"Approved environment-specific bKash grant endpoint is not configured"},503);
   const endpoint=new URL(approved),base=new URL(row.api_base_url);
   if(endpoint.protocol!=="https:"||base.protocol!=="https:"||endpoint.origin!==base.origin||endpoint.username||endpoint.password||endpoint.port||endpoint.search||endpoint.hash||base.username||base.password||base.port||base.search||base.hash)return response({success:false,error:"Merchant API URL does not match the approved endpoint"},400);
   if(["apiKey","apiSecret","apiUsername","apiPassword"].some(k=>!credentials[k]?.trim()))return response({success:false,error:"Required bKash credentials are missing"},400);
   const result=await fetch(endpoint.toString(),{method:"POST",redirect:"error",signal:AbortSignal.timeout(30000),headers:{"Content-Type":"application/json",Accept:"application/json",username:credentials.apiUsername,password:credentials.apiPassword},body:JSON.stringify({app_key:credentials.apiKey,app_secret:credentials.apiSecret})});
   const body=parseProviderObject(await result.text()).data;
   if(!result.ok||body.statusCode!=="0000"||typeof body.id_token!=="string"||!body.id_token||!Number.isFinite(Number(body.expires_in))||Number(body.expires_in)<=0)return response({success:false,error:"bKash credential verification failed"},502);
   await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.merchant.connection_test','payments','merchant_account',?,?)").bind(s.staffId,String(id),JSON.stringify({provider:row.provider,environment:row.environment,result:"grant_token_verified",activation:false})).run();
   return response({success:true,message:"bKash grant token verified. No payment initiated. Checkout and settlement verification still required."});
  }catch{return response({success:false,error:"Merchant connection test unavailable; no payment or activation performed"},503);}
 }
 if(intent==="extended_scopes"){
  const tenant=paymentPortalTenant(env),id=Number(form.get("merchant_account_id"));
  const grants=parseMerchantPortalGrants(form.get("extended_portals"));
  if(!tenant||!Number.isSafeInteger(id)||id<1||!grants)return response({success:false,error:"Invalid merchant portal mapping"},400);
  try{
   const account=await env.DB.prepare("SELECT id,provider,branch_id,pop_id,environment FROM payment_merchant_accounts WHERE id=?").bind(id).first<{id:number;provider:string;branch_id:number;pop_id:number|null;environment:string}>();
   if(!account||!permitsGateway(policy,account.provider)||(account.environment==="live"&&!permitsFeature(policy,"live_mode")))return response({success:false,error:"Merchant unavailable"},403);
   const assigned=await paymentBranchScope(env,s);
   if(!paymentScopeAllows(assigned,account.branch_id,account.pop_id)||!await validateMerchantPortalGrants(env,assigned,account.branch_id,account.pop_id,grants))return response({success:false,error:"Portal/POP/Reseller permission required"},403);
   const previous=(await env.DB.prepare("SELECT portal_type,pop_id,reseller_id,is_enabled FROM payment_gateway_extended_scopes WHERE merchant_account_id=? AND tenant_id=? AND (?=1 OR reseller_id IS NULL)").bind(id,tenant,assigned===null?1:0).all<MerchantPortalGrant>()).results||[];
   await env.DB.batch([
    env.DB.prepare("UPDATE payment_gateway_extended_scopes SET is_enabled=0,updated_by=?,updated_at=datetime('now') WHERE merchant_account_id=? AND tenant_id=? AND (?=1 OR reseller_id IS NULL)").bind(s.staffId,id,tenant,assigned===null?1:0),
    merchantPortalGrantWrite(env.DB,{id},tenant,account.branch_id,account.pop_id,s.staffId,grants),
    ...legacyGrantWrites(env.DB,tenant,account.provider,account.branch_id,account.pop_id,s.staffId,[...previous,...grants]),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'payments.merchant.portal_scopes_changed','payments','merchant_account',?,?,?)").bind(s.staffId,String(id),JSON.stringify(previous),JSON.stringify(grants))
   ]);
   return response({success:true,message:"Merchant portal mapping saved. Provider verification and legacy visibility requirements remain unchanged."});
  }catch{return response({success:false,error:"Merchant portal mapping unavailable; verify migration and authorization"},409);}
 }
 if(intent==="merchant_validity"){
  const tenant=paymentPortalTenant(env),id=Number(form.get("merchant_account_id")),validity=parseValidity(form.get("activation_date"),form.get("expiry_date"));
  if(!tenant||!Number.isSafeInteger(id)||id<1||!validity)return response({success:false,error:"Invalid merchant validity dates"},400);
  try{
   const row=await env.DB.prepare("SELECT id,provider,environment,branch_id,pop_id,status,activation_at_ms,expiry_at_ms FROM payment_merchant_accounts WHERE id=?").bind(id).first<ValidityMerchant>();
   if(!row||!permitsGateway(policy,row.provider)||row.environment==="live"&&!permitsFeature(policy,"live_mode")||!paymentScopeAllows(await paymentBranchScope(env,s),row.branch_id,row.pop_id))return response({success:false,error:"Merchant permission required"},403);
   if(!await updateMerchantValidity(env.DB,tenant,row,validity,s.staffId))return response({success:false,error:"Validity not saved: merchant changed or has pending payments"},409);
   return response({success:true,message:"Merchant validity saved. Verification status and settlement settings unchanged."});
  }catch{return response({success:false,error:"Merchant validity update unavailable"},409);}
 }
 if(intent==="merchant_activate")return response({success:false,error:"Live activation requires verified provider checkout and settlement adapters"},409);
 if(intent==="merchant") {
  const provider=String(form.get("provider")||"");const accountName=String(form.get("account_name")||"").trim();const merchantId=String(form.get("merchant_id")||(!form.get("global_id")&&["bkash","BKASH_TOKENIZED_CHECKOUT","BKASH_PAYBILL","NAGAD_PAYBILL"].includes(provider)?accountName:"")).trim();
  const branch=Number(form.get("branch_id"));const rawPop=String(form.get("pop_id")||"");const pop=rawPop?Number(rawPop):null;
  const hasValidity=form.has("activation_date")||form.has("expiry_date"),activationRaw=String(form.get("activation_date")||""),expiryRaw=String(form.get("expiry_date")||"");
  const validity=parseValidity(activationRaw,expiryRaw);
  if(!validity)return response({success:false,error:"Invalid merchant validity dates"},400);
  const {activationAtMs:activation,expiryAtMs:expiry}=validity;
  const environment=String(form.get("environment")||"");const isNagad=["nagad","NAGAD_CHECKOUT"].includes(provider);const merchantNumber=isNagad?String(form.get("merchant_number")||"").trim():"";const apiBase=String(form.get("api_base_url")||"").trim()||(isNagad&&["sandbox","live"].includes(environment)?NAGAD_BASE[environment as NagadMode]:"");
  const verificationMode=String(form.get("verification_mode")||"inquiry");
  if(!["callback","inquiry"].includes(verificationMode))return response({success:false,error:"Invalid verification preference"},400);
  const authorizationToken=String(form.get("authorization_token")||"");const creditShortCode=String(form.get("credit_short_code")||"");const apiKey=String(form.get("api_key")||"");const apiSecret=String(form.get("api_secret")||"");const apiUsername=String(form.get("api_username")||"");const apiPassword=String(form.get("api_password")||"");let merchantPrivateKey=String(form.get("merchant_private_key")||"");let gatewayPublicKey=String(form.get("gateway_public_key")||"");const storePassword=String(form.get("store_password")||"");let merchantPublicKey=String(form.get("merchant_public_key")||"");
  if(branch===0&&!merchantId&&!form.get("global_id"))return response({success:false,error:"আগে Credentials দিন — Merchant ID required"},400);
  if(!PROVIDERS.includes(provider)||!accountName||accountName.length>100||(!merchantId&&!form.get("global_id"))||merchantId.length>150||!Number.isSafeInteger(branch)||branch<0||(branch===0&&pop!==null)||(pop!==null&&(!Number.isSafeInteger(pop)||pop<1))||!["sandbox","live"].includes(environment)||[authorizationToken,creditShortCode,apiKey,apiSecret,apiUsername,apiPassword,merchantPrivateKey,gatewayPublicKey,storePassword,merchantPublicKey].some(v=>v.length>8192))return response({success:false,error:"Invalid merchant account fields"},400);
  if(["nagad","NAGAD_CHECKOUT"].includes(provider)){try{merchantPrivateKey=await validatePaymentPem(merchantPrivateKey,"PRIVATE KEY");merchantPublicKey=await validatePaymentPem(merchantPublicKey,"PUBLIC KEY");gatewayPublicKey=await validatePaymentPem(gatewayPublicKey,"PUBLIC KEY");}catch{return response({success:false,error:"Invalid RSA key: use PKCS#8 private or SPKI public key, minimum 2048 bits."},400);}}
  if(isNagad&&merchantNumber&&!/^01\d{9}$/.test(merchantNumber))return response({success:false,error:"Invalid Merchant Number"},400);
  if(isNagad&&apiBase!==NAGAD_BASE[environment as NagadMode]&&!(environment==="sandbox"&&apiBase==="http://sandbox.mynagad.com:10080"))return response({success:false,error:"Nagad API endpoint must match the selected provider environment"},400);
  if(apiBase.length>2048)return response({success:false,error:"API base URL is too long"},400);
  if(apiBase){try{const u=new URL(apiBase);if(!(environment==="sandbox"&&isNagad&&u.origin==="http://sandbox.mynagad.com:10080"&&["/","/remote-payment-gateway-1.0/api/dfs"].includes(u.pathname)&&!u.username&&!u.password&&!u.search&&!u.hash)&&(u.protocol!=="https:"||u.username||u.password||u.hash||u.search||u.port||u.hostname==="localhost"||u.hostname.endsWith(".local")||u.hostname.endsWith(".internal")||/^(?:127|10|192\.168|169\.254)\./.test(u.hostname)))return response({success:false,error:"Use a public HTTPS API base URL without credentials, query, or custom port"},400);}catch{return response({success:false,error:"Invalid HTTPS API base URL"},400);}}
  if(branch===0){
   const tenant=paymentPortalTenant(env);
   if(!tenant||await paymentBranchScope(env,s)!==null||form.get("extended_portals")!==null)return response({success:false,error:"Installation-wide permission required; global draft cannot grant portal access"},403);
   // bKash V2 Sandbox uses the already established tenant vault and token cache.
   // The explicit Save action is the only way to change credentials.
   if(["bkash","BKASH_TOKENIZED_CHECKOUT"].includes(provider)&&["sandbox","live"].includes(environment)){
    if(!await (async()=>{const {settingsTabAccess}=await import("../lib/payment-settings-access.server");return (await settingsTabAccess(env,s)).mfs;})())return response({success:false,error:"V2 credential permission required"},403);
    const {activeMode,saveCredentials,saveCredentialsFromForm,saveV2Validity,saveLiveEndpoint}=await import("../lib/bkash-v2-vault.server");
    const {V2Error}=await import("../lib/bkash-v2-token.server");
    const venv=env as import("../lib/bkash-v2-vault.server").VaultEnv;
    try{
     const mode=await activeMode(venv,tenant);
     const master=await env.DB.prepare("SELECT enabled FROM bkash_v2_mode_control WHERE tenant_id=?").bind(tenant).first<{enabled:number}>();
     const settings=await env.DB.prepare("SELECT enabled FROM bkash_v2_settings WHERE tenant_id=? AND environment=?").bind(tenant,mode).first<{enabled:number}>();
     const formPause=form.get("form_pause")==="1",target=environment as "sandbox"|"live",fields={username:apiUsername,password:apiPassword,appKey:apiKey,appSecret:apiSecret};
     const entered=Object.values(fields).some(v=>v.trim()),allFields=Object.values(fields).every(v=>v.trim());
     if(entered&&!allFields)return response({success:false,error:"All four credential fields are required when updating V2 credentials"},400);
     if((master?.enabled??settings?.enabled??0)===1&&!formPause&&entered)return response({success:false,error:"Turn V2 Master OFF before saving credentials"},409);
     let paused=false;
     if(apiBase&&target==="live"){const saved=await saveLiveEndpoint(venv,tenant,apiBase,s.staffId,formPause);paused="paused" in saved&&saved.paused===true;}
     if(entered){const saved=formPause?await saveCredentialsFromForm(venv,tenant,target,fields,s.staffId):await saveCredentials(venv,tenant,target,fields,s.staffId);paused=paused||("paused" in saved&&saved.paused===true);}
     if(hasValidity)await saveV2Validity(venv,tenant,target,activationRaw,expiryRaw,s.staffId);
     if(!entered&&!apiBase&&!hasValidity)return response({success:false,error:"Enter credentials, endpoint or validity dates to save"},400);
     return response({success:true,message:"Global V2 configuration saved securely. "+(paused?"Checkout paused; re-enable only after verification. ":"")+"Use the dedicated V2 panel for connection testing and activation."});
    }catch(err){return response({success:false,error:err instanceof V2Error?err.code:"V2 credential save unavailable"},err instanceof V2Error?err.status:503);}
   }
   const secret=(env as AuthEnv & {PAYMENT_CREDENTIAL_ENCRYPTION_KEY?:string}).PAYMENT_CREDENTIAL_ENCRYPTION_KEY;
   if(!secret||!/^[0-9a-f]{64}$/i.test(secret))return response({success:false,error:"Server encryption secret is not configured"},503);
   try{
    const webhookUrl=String(form.get("webhook_url")||"").trim();
    if(webhookUrl){const u=new URL(webhookUrl);if(u.protocol!=="https:"||u.username||u.password||u.hash||u.search||u.port)return response({success:false,error:"Use a valid HTTPS webhook URL"},400);}
    const metadata=await saveGlobalProfile(env,tenant,{id:String(form.get("global_id")||""),provider,environment,accountName,desiredEnabled:form.get("desired_enabled")==="1",...(hasValidity?{validity}:{}),values:{merchantId,apiKey,apiSecret,apiUsername,apiPassword,merchantPrivateKey,merchantPublicKey,gatewayPublicKey,storePassword,authorizationToken,creditShortCode,verificationMode,apiBase,webhookUrl,...(isNagad?{merchantNumber}:{})}},s.staffId);
    return response({success:true,message:metadata.desiredEnabled?"Configuration saved — provider connection pending. No settlement is activated.":"Configuration saved — payment preference disabled."});
   }catch(err){if(err instanceof NagadError)return response({success:false,error:err.code},400);return err instanceof Error&&err.message==="CREDENTIALS_REQUIRED"?response({success:false,error:"আগে Credentials দিন — required credentials missing"},400):response({success:false,error:"Global merchant profile could not be saved; check saved profiles before retrying"},503);}
  }
  if(form.get("global_id"))return response({success:false,error:"Switch to Global / All Branches to edit this profile"},400);
  if(!paymentScopeAllows(await paymentBranchScope(env,s),branch,pop))return response({success:false,error:"Branch/POP permission required"},403);
  if(!await env.DB.prepare("SELECT id FROM branches WHERE id=? AND status='active'").bind(branch).first())return response({success:false,error:"Select an active Branch"},400);
  if(pop!==null&&!await env.DB.prepare("SELECT id FROM pops WHERE id=? AND branch_id=? AND status='active'").bind(pop,branch).first())return response({success:false,error:"POP must belong to selected Branch"},400);
  const rawGrants=form.get("extended_portals"),grants=rawGrants===null?null:parseMerchantPortalGrants(rawGrants),scopeTenant=paymentPortalTenant(env);
  if(rawGrants!==null&&(!grants||!scopeTenant||!await validateMerchantPortalGrants(env,await paymentBranchScope(env,s),branch,pop,grants)))return response({success:false,error:"Invalid or unauthorized portal mapping"},403);
  // Never permit account creation to enable live payments; provider adapters must be verified separately.
  const encryptionKey=(context.cloudflare.env as AuthEnv & {PAYMENT_CREDENTIAL_ENCRYPTION_KEY?:string}).PAYMENT_CREDENTIAL_ENCRYPTION_KEY;
  if(!encryptionKey||!/^[0-9a-f]{64}$/i.test(encryptionKey))return response({success:false,error:"Server encryption secret is not configured. No credentials saved."},503);
  try{
   const encrypted=await encryptMerchant({merchantId,apiKey,apiSecret,apiUsername,apiPassword,merchantPrivateKey,merchantPublicKey,gatewayPublicKey,storePassword,authorizationToken,creditShortCode,verificationMode,...(isNagad?{merchantNumber}:{})},encryptionKey,[provider,branch,pop,environment,accountName]);
   const insert=env.DB.prepare("INSERT INTO payment_merchant_accounts(provider,account_name,branch_id,pop_id,environment,merchant_id,api_base_url,encrypted_credentials,encryption_iv,updated_by,activation_at_ms,expiry_at_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").bind(provider,accountName,branch,pop,environment,"[encrypted]",apiBase||null,encrypted.encrypted_credentials,encrypted.encryption_iv,s.staffId,activation,expiry);
   const auditDraft=env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.merchant.created','payments','merchant_account',CAST((SELECT id FROM payment_merchant_accounts WHERE encryption_iv=? AND encrypted_credentials=?) AS TEXT),?)").bind(s.staffId,encrypted.encryption_iv,encrypted.encrypted_credentials,JSON.stringify({provider,account_name:accountName,branch_id:branch,pop_id:pop,environment,status:"draft",portal_scopes:grants}));
   if(grants&&scopeTenant)await env.DB.batch([insert,merchantPortalGrantWrite(env.DB,{iv:encrypted.encryption_iv,ciphertext:encrypted.encrypted_credentials},scopeTenant,branch,pop,s.staffId,grants),...legacyGrantWrites(env.DB,scopeTenant,provider,branch,pop,s.staffId,grants),auditDraft]);
   else await env.DB.batch([insert,auditDraft]);
   return response({success:true,message:"Encrypted merchant account saved as inactive draft. Existing live payment flows unchanged."});
  }catch{return response({success:false,error:"Merchant account could not be saved"},500);}
 }
 if(intent==="scope"){
  const provider=String(form.get("provider")||"");const branch=Number(form.get("branch_id"));const rawPop=String(form.get("pop_id")||"");const pop=rawPop?Number(rawPop):null;
  const portal=String(form.get("portal")||"");const enabled=String(form.get("enabled"))==="1"?1:0;
  if(!PROVIDERS.includes(provider)||!Number.isSafeInteger(branch)||branch<=0||(pop!==null&&(!Number.isSafeInteger(pop)||pop<=0))||!["customer","pop","reseller","admin"].includes(portal))return response({success:false,error:"Invalid provider or Branch/POP selection"},400);
  if(!paymentScopeAllows(await paymentBranchScope(env,s),branch,pop))return response({success:false,error:"Branch/POP permission required"},403);
  if(!await env.DB.prepare("SELECT id FROM branches WHERE id=? AND status='active'").bind(branch).first())return response({success:false,error:"Active Branch required"},400);
  if(pop!==null&&!await env.DB.prepare("SELECT id FROM pops WHERE id=? AND branch_id=? AND status='active'").bind(pop,branch).first())return response({success:false,error:"POP does not belong to selected Branch"},400);
  const existing=await env.DB.prepare("SELECT id,enabled FROM payment_gateway_scopes WHERE provider=? AND branch_id=? AND pop_id IS ? AND portal=?").bind(provider,branch,pop,portal).first<{id:number;enabled:number}>();
  if(existing?.enabled===enabled)return response({success:true,message:"No change"});
  const statement=existing?env.DB.prepare("UPDATE payment_gateway_scopes SET enabled=?,updated_by=?,updated_at=datetime('now') WHERE id=?").bind(enabled,s.staffId,existing.id):env.DB.prepare("INSERT INTO payment_gateway_scopes(provider,branch_id,pop_id,portal,enabled,updated_by) VALUES(?,?,?,?,?,?)").bind(provider,branch,pop,portal,enabled,s.staffId);
  await env.DB.batch([statement,env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(? ,'payments.gateway.scope_changed','payments','gateway_scope',?,?,?)").bind(s.staffId,provider,JSON.stringify(existing||{}),JSON.stringify({provider,branch_id:branch,pop_id:pop,portal,enabled}))]);
  return response({success:true,message:"Branch/POP gateway visibility preference saved (not live payment activation)"});
 }
 const gateway=String(form.get("gateway")||"") as SettlementGateway;
 const mode=String(form.get("settlement_mode")||"") as SettlementMode;
 if(!SETTLEMENT_GATEWAYS.includes(gateway)||!["auto","manual"].includes(mode))
  return response({success:false,error:"Invalid gateway/mode"},400);
 const old=await env.DB.prepare("SELECT settlement_mode FROM payment_gateway_settlement_modes WHERE gateway=?")
  .bind(gateway).first<{settlement_mode:string}>();
 if(old?.settlement_mode===mode)return response({success:true,message:"No change"});
 await env.DB.batch([
  env.DB.prepare("INSERT INTO payment_gateway_settlement_modes(gateway,settlement_mode,updated_by) VALUES(?,?,?) "+
    "ON CONFLICT(gateway) DO UPDATE SET settlement_mode=excluded.settlement_mode,updated_by=excluded.updated_by,updated_at=datetime('now')")
   .bind(gateway,mode,s.staffId),
  env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'payments.settlement.mode_changed','payments','gateway',?,?,?)")
   .bind(s.staffId,gateway,JSON.stringify({mode:old?.settlement_mode||"manual"}),JSON.stringify({mode}))
 ]);
 return response({success:true,message:labels[gateway]+" set to "+(mode==="auto"?"Auto Settlement":"Manual Settlement")});
}

type PortalSelection={customer:boolean;pops:number[];resellers:number[];popClients:number[]};
type ScopeListKey="pops"|"resellers"|"popClients";
type ScopeOption={id:number;name:string;branch_id?:number};
function ApplicablePortals({rows,options,resellers,branches,accountId,canEdit,ready}:{
 rows:MerchantPortalGrant[];options:ScopeOption[];resellers:ScopeOption[];branches:ScopeOption[];accountId:number|null;canEdit:boolean;ready:boolean;
}){
 const [selection,setSelection]=useState<PortalSelection>(()=>({customer:rows.some(r=>r.portal_type==="customer_portal"&&r.is_enabled===1),pops:rows.filter(r=>r.portal_type==="pop_portal"&&r.is_enabled===1&&r.pop_id!==null).map(r=>r.pop_id!),resellers:rows.filter(r=>r.portal_type==="bw_reseller_portal"&&r.is_enabled===1&&r.reseller_id!==null).map(r=>r.reseller_id!),popClients:rows.filter(r=>r.portal_type==="pop_client_portal"&&r.is_enabled===1&&r.pop_id!==null).map(r=>r.pop_id!)}));
 const [modal,setModal]=useState<ScopeListKey|null>(null),[search,setSearch]=useState(""),[branchFilter,setBranchFilter]=useState(""),[pending,setPending]=useState<number[]>([]);
 const dialog=useRef<HTMLDialogElement>(null),scopeRefresh=useRevalidator();
 useEffect(()=>{if(modal&&dialog.current&&!dialog.current.open)dialog.current.showModal();},[modal]);
 const labels:Record<ScopeListKey,string>={pops:"POP (Portal)",resellers:"Bandwidth POP (Portal)",popClients:"POP Client (Portal)"};
 const list=modal==="resellers"?resellers:options;
 const filtered=list.filter(o=>(!branchFilter||modal==="resellers"||String(o.branch_id)===branchFilter)&&(o.name.toLowerCase().includes(search.toLowerCase())||String(o.id).includes(search)));
 const close=()=>{dialog.current?.close();setModal(null);};
 const open=(key:ScopeListKey)=>{setSearch("");setBranchFilter("");setPending(selection[key]);setModal(key);if(scopeRefresh.state==="idle")void scopeRefresh.revalidate();};
 const enabled=canEdit&&ready;
 const total=selection.pops.length+selection.popClients.length+selection.resellers.length;
 const remaining=modal?100-(total-selection[modal].length):0;
 const allVisible=Array.from(new Set([...pending,...filtered.map(x=>x.id)]));
 const exceedsLimit=Boolean(modal)&&pending.length>remaining;
 const toggle=(key:ScopeListKey,checked:boolean)=>{if(checked)open(key);else setSelection(s=>({...s,[key]:[]}));};
 return <div className="pg-applicable">
  {accountId!==null?<Form method="post" action="/payments" id="payment-portal-scopes"><input type="hidden" name="intent" value="extended_scopes"/><input type="hidden" name="merchant_account_id" value={accountId}/><input type="hidden" name="extended_portals" value={JSON.stringify(selection)}/></Form>:ready?<input type="hidden" form="payment-merchant-draft" name="extended_portals" value={JSON.stringify(selection)}/>:null}
  {!ready&&<small role="status">Scope mapping unavailable · Legacy visibility unchanged</small>}
  {ready&&rows.length===0&&accountId!==null&&<small>Legacy account · Save to apply explicit restrictions</small>}
  <div className="pg-portal-checks"><label><input type="checkbox" checked={selection.customer} disabled={!enabled} onChange={e=>setSelection(s=>({...s,customer:e.target.checked}))}/>Admin Customer (Portal)</label>
  {(["pops","resellers","popClients"] as const).map(key=><div className="pg-portal-check" key={key}><label><input type="checkbox" checked={selection[key].length>0} disabled={!enabled} onChange={e=>toggle(key,e.target.checked)}/>{labels[key]} ({selection[key].length})</label><button type="button" aria-label={"Select "+labels[key]} aria-haspopup="dialog" title={key==="resellers"?"Bandwidth POP list":"Branch / POP list"} disabled={!enabled} onClick={()=>open(key)}><span aria-hidden="true" style={{fontSize:22,lineHeight:1,display:"inline-block",minWidth:32}}>⋯</span></button></div>)}</div>
  <small className="pg-muted" title="Merchant restrictions do not override provider verification, Branch/POP permissions or legacy gateway visibility. POP/reseller checkout requires verified authenticated adapters.">Provider visibility required · Checkout verification pending · Max 100 selections</small>
  {modal&&<dialog className="pg-scope-dialog" ref={dialog} aria-label={labels[modal]} onCancel={e=>{e.preventDefault();close();}}><h3>{labels[modal]}</h3>
<UnifiedSearchBar value={search} onQuery={setSearch} autoFocus placeholder="Search name or ID"/><button type="button" disabled={scopeRefresh.state!=="idle"} onClick={()=>void scopeRefresh.revalidate()}>{scopeRefresh.state==="idle"?"Refresh list":"Refreshing…"}</button>{modal!=="resellers"&&<fieldset className="pg-scope-tools"><legend>Branch · শাখা বাছুন</legend> <button type="button" aria-pressed={!branchFilter} className={!branchFilter?"pg-primary":undefined} onClick={()=>setBranchFilter("")}>All authorized branches</button> {branches.filter(b=>list.some(o=>o.branch_id===b.id)).map(b=><button type="button" key={b.id} aria-pressed={branchFilter===String(b.id)} className={branchFilter===String(b.id)?"pg-primary":undefined} onClick={()=>setBranchFilter(String(b.id))}>{b.name}</button>)} </fieldset>}
    <div className="pg-scope-tools"><button type="button" disabled={allVisible.length>remaining||!filtered.length} onClick={()=>setPending(allVisible)}>Select visible POPs</button><small role="status">{pending.length} selected · {Math.max(0,remaining)} available in this scope</small><button type="button" onClick={()=>setPending(s=>s.filter(id=>!filtered.some(x=>x.id===id)))}>Clear visible</button>{modal!=="resellers"?<Link to="/pop/list">Manage POP</Link>:<small>Reseller registry management is not exposed in this ERP build.</small>}</div>
    <div className="pg-scope-options pg-sv-table"><table><thead><tr><th scope="col">Select</th><th scope="col">Name / ID</th><th scope="col">Branch</th></tr></thead><tbody>{filtered.map(item=><tr key={item.id}><td><input type="checkbox" checked={pending.includes(item.id)} disabled={!pending.includes(item.id)&&pending.length>=remaining} onChange={e=>setPending(s=>e.target.checked&&s.length<remaining?Array.from(new Set([...s,item.id])):e.target.checked?s:s.filter(id=>id!==item.id))} aria-label={"Select "+item.name}/></td><td>{item.name} · {item.id}</td><td>{branches.find(b=>b.id===item.branch_id)?.name??"—"}</td></tr>)}{!filtered.length&&<tr><td colSpan={3}>No authorized entries</td></tr>}</tbody></table></div>
    <div className="pg-scope-tools"><button type="button" onClick={close}>Cancel</button><button type="button" className="pg-primary" disabled={exceedsLimit} onClick={()=>{setSelection(s=>({...s,[modal]:pending}));close();}}>Apply &amp; Close</button></div></dialog>}
 </div>;
}


type MfsConfigRow={id:number;provider:string;receiver_number:string;allowed_senders:string;environment:string;auto_renew_enabled:number;is_enabled:number};
type MfsDeviceRow={device_uuid:string;device_name:string;assigned_providers:string;is_active:number;revoked_at:string|null;last_seen_at:string|null};
type MfsLogRow={id:number;provider:string;parsed_trx_id:string|null;parsed_amount:number|null;payer_mask:string|null;parsed_reference:string|null;matched_customer_id:number|null;match_method:string;status:string;audit_note:string;created_at:string};
type MfsSnapshot={mode:string;providers:string[];configs:MfsConfigRow[];devices:MfsDeviceRow[];logs:MfsLogRow[]};
function isMfsRecord(value:unknown):value is Record<string,unknown>{return typeof value==="object"&&value!==null&&!Array.isArray(value);}
function mfsString(value:unknown):value is string{return typeof value==="string";}
function mfsNumber(value:unknown):value is number{return typeof value==="number"&&Number.isFinite(value);}
function mfsNullableString(value:unknown):value is string|null{return value===null||mfsString(value);}
function mfsNullableNumber(value:unknown):value is number|null{return value===null||mfsNumber(value);}
function isMfsConfig(value:unknown):value is MfsConfigRow{
 return isMfsRecord(value)&&mfsNumber(value.id)&&mfsString(value.provider)&&mfsString(value.receiver_number)&&mfsString(value.allowed_senders)&&mfsString(value.environment)&&mfsNumber(value.auto_renew_enabled)&&mfsNumber(value.is_enabled);
}
function isMfsDevice(value:unknown):value is MfsDeviceRow{
 return isMfsRecord(value)&&mfsString(value.device_uuid)&&mfsString(value.device_name)&&mfsString(value.assigned_providers)&&mfsNumber(value.is_active)&&mfsNullableString(value.revoked_at)&&mfsNullableString(value.last_seen_at);
}
function isMfsLog(value:unknown):value is MfsLogRow{
 return isMfsRecord(value)&&mfsNumber(value.id)&&mfsString(value.provider)&&mfsNullableString(value.parsed_trx_id)&&mfsNullableNumber(value.parsed_amount)&&mfsNullableString(value.payer_mask)&&mfsNullableString(value.parsed_reference)&&mfsNullableNumber(value.matched_customer_id)&&mfsString(value.match_method)&&mfsString(value.status)&&mfsString(value.audit_note)&&mfsString(value.created_at);
}
function isMfsSnapshot(value:unknown):value is MfsSnapshot & {success:true}{
 return isMfsRecord(value)&&value.success===true&&mfsString(value.mode)&&Array.isArray(value.providers)&&value.providers.every(mfsString)&&Array.isArray(value.configs)&&value.configs.every(isMfsConfig)&&Array.isArray(value.devices)&&value.devices.every(isMfsDevice)&&Array.isArray(value.logs)&&value.logs.every(isMfsLog);
}
type MfsMutationResponse={success:true;message?:string;webhookSecret?:string};
function isMfsMutationResponse(value:unknown):value is MfsMutationResponse{
 return isMfsRecord(value)&&value.success===true&&(value.message===undefined||mfsString(value.message))&&(value.webhookSecret===undefined||mfsString(value.webhookSecret));
}
function mfsResponseError(value:unknown,fallback:string):string{
 return isMfsRecord(value)&&mfsString(value.error)&&value.error?value.error:fallback;
}
const mfsProviderLabels:Record<string,string>={bkash_personal:"bKash Personal",bkash_merchant_sms:"bKash Merchant SMS",nagad_personal:"Nagad Personal",nagad_merchant_sms:"Nagad Merchant SMS",rocket_personal:"Rocket Personal",upay_personal:"upay Personal"};
function PersonalMfsPanel(){
 const [data,setData]=useState<MfsSnapshot|null>(null);
 const [notice,setNotice]=useState("");
 const [provider,setProvider]=useState("");
 const [receiver,setReceiver]=useState("");
 const [oneTimeSecret,setOneTimeSecret]=useState("");
 const [busy,setBusy]=useState(false);
 const pending=useRef(false),alive=useRef(false);
 const load=async(signal?:AbortSignal)=>{
  const res=await fetch("/api/mfs-listener-management",{cache:"no-store",credentials:"same-origin",signal});
  const value:unknown=await res.json();
  if(!res.ok||!isMfsSnapshot(value))throw Error(mfsResponseError(value,"MFS settings unavailable"));
  if(alive.current){setData(value);setProvider(p=>value.providers.includes(p)?p:value.providers[0]||"");}
 };
 useEffect(()=>{alive.current=true;const controller=new AbortController();void load(controller.signal).catch(e=>{if(alive.current&&!controller.signal.aborted)setNotice(e instanceof Error?e.message:"MFS settings unavailable");});return ()=>{alive.current=false;controller.abort();};},[]);
 const save=async(payload:Record<string,unknown>)=>{
  if(pending.current)return;
  pending.current=true;setBusy(true);setNotice("");setOneTimeSecret("");
  try{
   const res=await fetch("/api/mfs-listener-management",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
   const value:unknown=await res.json();if(!res.ok||!isMfsMutationResponse(value))throw Error(mfsResponseError(value,"Unable to save"));
   if(!alive.current)return;
   if(typeof value.webhookSecret==="string")setOneTimeSecret(value.webhookSecret);
   setNotice(value.message||"Saved");await load();
  }catch(e){if(alive.current)setNotice(e instanceof Error?e.message:"Check existing settings before retrying.");}
  finally{pending.current=false;if(alive.current)setBusy(false);}
 };
 return <section aria-label="Personal and Merchant SMS Auto-Settlement"><div className="pg-mfs-row"><h2>Personal &amp; Merchant SMS Auto-Settlement</h2><span className="pg-badge">Sandbox / {data?.mode==="review-only"?"Review only":"OFF"}</span><button type="button" disabled={busy} onClick={()=>void load().catch(()=>setNotice("Refresh unavailable"))}>Refresh</button></div>
 <p className="pg-muted">SMS is evidence, not independent proof of payment. Automatic settlement and PPPoE renewal require verified funds; existing manual approval remains mandatory when verification is unavailable.</p>
 {notice&&<p role="status">{notice}</p>}
 {!data?<p role="status">Receiver configuration not available.</p>:<div className="pg-mfs-grid">
 <section className="pg-panel"><h3>Receiver Settings</h3><form className="pg-mfs-form" onSubmit={e=>{e.preventDefault();void save({intent:"create_config",provider,receiver_number:receiver});}}>
 <label>Provider<select value={provider} onChange={e=>setProvider(e.target.value)} required>{data.providers.map(p=><option value={p} key={p}>{mfsProviderLabels[p]||p}</option>)}</select></label>
 <label>Receiver number<input value={receiver} onChange={e=>setReceiver(e.target.value)} required maxLength={16} autoComplete="off" inputMode="tel"/></label>
 <button type="submit" className="pg-primary pg-full-field" disabled={busy||!provider}>Create sandbox receiver (OFF)</button></form>
 <p className="pg-muted">Webhook endpoint: <code>/api/mfs-personal-webhook</code></p>
 {oneTimeSecret&&<section className="pg-panel"><h3>Webhook secret — shown once</h3><p className="pg-mfs-secret">{oneTimeSecret}</p><div className="pg-mfs-row"><button type="button" onClick={()=>void navigator.clipboard.writeText(oneTimeSecret).then(()=>setNotice("Secret copied")).catch(()=>setNotice("Copy manually"))}>Copy</button><button type="button" onClick={()=>setOneTimeSecret("")}>Hide</button></div></section>}
 <div className="pg-mfs-table">{data.configs.map(c=><div key={c.id} className="pg-panel"><strong>{mfsProviderLabels[c.provider]||c.provider} · {c.receiver_number}</strong><p className="pg-muted">Config #{c.id} · {c.environment} · Sender: {c.allowed_senders} · Secret: configured</p><div className="pg-mfs-row">
 <label><input type="checkbox" checked={c.is_enabled===1} disabled={busy||(data.mode!=="review-only"&&c.is_enabled!==1)} onChange={e=>void save({intent:"configure",id:c.id,enabled:e.target.checked,autoRenew:c.auto_renew_enabled===1})}/> Review intake</label>
 <label><input type="checkbox" checked={c.auto_renew_enabled===1} disabled={busy} onChange={e=>void save({intent:"configure",id:c.id,enabled:c.is_enabled===1,autoRenew:e.target.checked})}/> Auto-Renew preference (verification required)</label></div></div>)}</div>
 </section>
 <section className="pg-panel"><h3>Authorized Receiver Devices</h3><p className="pg-muted">Register from an explicitly opted-in administrator Android installation. Approval is separate; revoked devices require new enrollment.</p>
 <div className="pg-mfs-table">{data.devices.length===0?<p>No registered devices.</p>:data.devices.map(d=><div key={d.device_uuid} className="pg-panel"><strong>{d.device_name}</strong><p className="pg-muted">{d.revoked_at?"Revoked":d.is_active?"Approved":"Pending approval"} · {d.assigned_providers}</p><small>Last seen: {d.last_seen_at||"Never"}</small><div className="pg-mfs-row"><button type="button" disabled={busy||!!d.revoked_at||d.is_active===1} onClick={()=>void save({intent:"approve",device_uuid:d.device_uuid})}>Approve</button><button type="button" disabled={busy||!!d.revoked_at} onClick={()=>void save({intent:"revoke",device_uuid:d.device_uuid})}>Revoke</button></div></div>)}</div>
 </section>
 <section className="pg-panel pg-mfs-logs"><h3>Incoming SMS &amp; Manual Review Logs</h3><div className="pg-mfs-table"><table><thead><tr>{["Time","Provider","TrxID","Amount (BDT)","Payer","Reference","Candidate","Status","Action"].map(x=><th key={x}>{x}</th>)}</tr></thead><tbody>{data.logs.map(l=><tr key={l.id}><td>{l.created_at}</td><td>{mfsProviderLabels[l.provider]||l.provider}</td><td>{l.parsed_trx_id||"—"}</td><td>{l.parsed_amount===null?"—":(l.parsed_amount/100).toFixed(2)}</td><td>{l.payer_mask||"—"}</td><td>{l.parsed_reference||"—"}</td><td>{l.matched_customer_id??"—"} · {l.match_method}</td><td><strong>{l.status}</strong><p>{l.audit_note}</p></td><td>{l.status!=="DUPLICATE_TRX"&&l.status!=="REJECTED_SPOOF"&&l.status!=="SETTLED"&&<Link to={l.matched_customer_id?"/billing/collections?customer_id="+encodeURIComponent(String(l.matched_customer_id)):"/billing/collections"}>Verify &amp; manual collection</Link>}</td></tr>)}</tbody></table>{!data.logs.length&&<p>No evidence received.</p>}</div></section></div>}</section>;
}

// Keep the original loader/action (also used by the staff mobile API). The old UI bookmark forwards to the promoted workspace.
export default function PaymentSettings(){
 const location=useLocation();
 return <Navigate replace to={"/payments"+location.search+location.hash}/>;
}
// JSON is used for credential operations so form-encoded PEM/password values
// are not interpreted by intermediate form parsers. Every action is authenticated server-side.
async function profileRequest(op:string,values:Record<string,string>){
 const res=await fetch("/api/payments/provider-profile/"+op,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(values),credentials:"same-origin",cache:"no-store"});
 const result=await res.json() as {success?:boolean;message?:string;error?:string;credentials?:Record<string,string>};
 if(!res.ok||!result.success)throw Error(result.error||"Profile action failed");
 return result;
}
function useProfileControls(provider:string,environment:string,profile:GlobalMerchantDraft|undefined,formId:string,scope=""){
 const revalidator=useRevalidator(),[note,setNote]=useState(""),[busy,setBusy]=useState(false),[password,setPassword]=useState(""),[asking,setAsking]=useState(false),[visible,setVisible]=useState(false);
 const generation=useRef(0),timer=useRef<ReturnType<typeof setTimeout>|null>(null);
 const secretFields=useRef<(HTMLInputElement|HTMLTextAreaElement)[]>([]);
 const clear=()=>{if(timer.current)clearTimeout(timer.current);for(const el of secretFields.current){el.value="";if(el instanceof HTMLTextAreaElement&&el.name==="merchant_private_key")el.style.setProperty("-webkit-text-security","disc");if(el instanceof HTMLInputElement&&el.dataset.profileSecret==="1")el.type="password";}secretFields.current=[];};
 useEffect(()=>{generation.current++;setPassword("");setAsking(false);setVisible(false);setNote("");setBusy(false);return ()=>{generation.current++;clear();};},[provider,environment,profile?.id,profile?.updatedAt,formId,scope]);
 const submit=async(ev:import("react").FormEvent<HTMLFormElement>)=>{
  ev.preventDefault();const form=ev.currentTarget,seq=generation.current;setBusy(true);setNote("");
  try{const values=Object.fromEntries([...new FormData(form)].filter((x):x is [string,string]=>typeof x[1]==="string"));const result=await profileRequest("profile-save",values);clear();form.reset();if(seq===generation.current)setNote(result.message||"Encrypted profile saved");revalidator.revalidate();}
  catch(e){if(seq===generation.current)setNote(e instanceof Error?e.message:"Save failed");}finally{if(seq===generation.current)setBusy(false);}
 };
 const run=async(op:string)=>{
  const seq=generation.current,form=document.getElementById(formId) as HTMLFormElement|null;setBusy(true);setNote("");
  try{
   const result=await profileRequest(op,{provider,environment,global_id:profile?.id??"",admin_password:op==="profile-reveal"?password:""});
   if(seq!==generation.current)return;
   if(op==="profile-reveal"){
    clear();if(!form||!result.credentials)throw Error("Saved profile unavailable");
    const names:Record<string,string>={merchantId:"merchant_id",merchantNumber:"merchant_number",apiBase:"api_base_url",apiKey:"api_key",apiSecret:"api_secret",apiUsername:"api_username",apiPassword:"api_password",merchantPrivateKey:"merchant_private_key",merchantPublicKey:"merchant_public_key",gatewayPublicKey:"gateway_public_key",storePassword:"store_password",authorizationToken:"authorization_token",creditShortCode:"credit_short_code",webhookUrl:"webhook_url"};
    for(const [key,name] of Object.entries(names)){const el=form.elements.namedItem(name);if((el instanceof HTMLInputElement||el instanceof HTMLTextAreaElement)&&typeof result.credentials[key]==="string"){el.value=result.credentials[key];if(el instanceof HTMLTextAreaElement&&el.name==="merchant_private_key")el.style.removeProperty("-webkit-text-security");if(el instanceof HTMLInputElement&&el.type==="password"){el.dataset.profileSecret="1";el.type="text";}secretFields.current.push(el);}}
    setVisible(true);timer.current=setTimeout(()=>{clear();setVisible(false);},60000);setNote("Revealed for 60 seconds; edit and save to retain changes.");
   }else{setNote(result.message||"Profile updated");revalidator.revalidate();}
  }catch(e){if(seq===generation.current)setNote(e instanceof Error?e.message:"Profile operation failed");}
  finally{if(seq===generation.current){setPassword("");setAsking(false);setBusy(false);}}
 };
 const controls=(canEdit:boolean)=> <div className="pg-full-field pg-sv-stack"><div className="flex flex-wrap gap-2"><button type="button" disabled={!canEdit||busy||!profile} onClick={()=>void run("profile-test")}>Test Connection</button><button type="button" disabled={!canEdit||busy||!profile} onClick={()=>void run("profile-mode")}>Use selected environment</button><button type="button" disabled={!canEdit||busy||!profile} onClick={()=>{if(visible){clear();setVisible(false);}else setAsking(!asking);}}>{visible?"Hide saved values":"Reveal saved credentials"}</button></div>{asking&&<div className="flex flex-wrap gap-2"><input type="password" autoComplete="new-password" aria-label="Admin password" placeholder="Admin password" value={password} onChange={e=>setPassword(e.target.value)} maxLength={256}/><button type="button" disabled={!password||busy} onClick={()=>void run("profile-reveal")}>Confirm reveal</button></div>}{profile?.connection&&<button type="button" onClick={()=>void navigator.clipboard.writeText(JSON.stringify({provider,environment,connection:profile.connection},null,2)).then(()=>setNote("Copied connection JSON")).catch(()=>setNote("Copy failed"))}>Copy connection JSON</button>}{note&&<p role="status">{note}</p>}</div>;
 return {submit,controls,busy};
}
const globalFieldKeys:Record<string,string>={merchant_id:"merchantId",merchant_number:"merchantNumber",api_base_url:"apiBase",api_username:"apiUsername",api_password:"apiPassword",api_key:"apiKey",api_secret:"apiSecret",authorization_token:"authorizationToken",credit_short_code:"creditShortCode",merchant_private_key:"merchantPrivateKey",gateway_public_key:"gatewayPublicKey",store_password:"storePassword",webhook_url:"webhookUrl"};
function FieldPresence({profile,name}:{profile?:GlobalMerchantDraft;name:string}){return <ConfiguredField configured={profile?.fieldConfigured?.[globalFieldKeys[name]??name]}/>;}
function EmbeddedPayBillProfiles({profiles,canEdit,activeMode}:{profiles:GlobalMerchantDraft[];canEdit:boolean;activeMode?:string}){
 const latest=(mode?:string)=>profiles.filter(p=>!mode||p.environment===mode).sort((a,b)=>(b.updatedAt??b.createdAt).localeCompare(a.updatedAt??a.createdAt))[0];
 const [mode,setMode]=useState(activeMode??latest()?.environment??"sandbox");
 const selected=latest(mode);
 const [requested,setRequested]=useState(selected?.desiredEnabled===true);
 const profileControls=useProfileControls("BKASH_PAYBILL",mode,selected,"paybill-global-profile");
 useEffect(()=>setRequested(selected?.desiredEnabled===true),[selected?.id,selected?.desiredEnabled,mode]);
 const pending=profileControls.busy;
 return <section className="pg-panel pg-sv-stack"><h3>Sandbox / Live merchant configuration</h3>
  <fieldset className="pg-radio"><legend>Environment</legend>{["sandbox","live"].map(m=><label key={m}><input type="radio" checked={mode===m} onChange={()=>setMode(m)} disabled={!canEdit||pending}/>{m==="sandbox"?"Sandbox":"Live / Production"}</label>)}</fieldset>
  <Form id="paybill-global-profile" key={mode+":"+(selected?.updatedAt??selected?.id??"new")} method="post" action="/payments" onSubmit={profileControls.submit} autoComplete="off" className="pg-field-grid">
   <input type="hidden" name="intent" value="merchant"/><input type="hidden" name="provider" value="BKASH_PAYBILL"/><input type="hidden" name="environment" value={mode}/><input type="hidden" name="branch_id" value=""/><input type="hidden" name="global_id" value={selected?.id??""}/><input type="hidden" name="desired_enabled" value={requested?"1":"0"}/>
   <label>Account Name<input name="account_name" maxLength={100} required defaultValue={selected?.accountName??""} autoComplete="off"/></label>
   {([["api_key","API Key / Username"],["authorization_token","Authorization Token / Password"],["credit_short_code","Prefix / Short Code"],["api_username","Username"],["api_password","Password"],["api_secret","App Secret"]] as const).map(([n,l])=><label key={n}>{l}<FieldPresence profile={selected} name={n}/><input type="password" name={n} maxLength={4096} autoComplete="new-password" spellCheck={false}/></label>)}
   <label>Webhook URL<FieldPresence profile={selected} name="webhook_url"/><input name="webhook_url" type="url" autoComplete="off"/></label>
   <fieldset className="pg-radio pg-full-field"><legend>Requested payment status</legend><label><input type="radio" checked={requested} onChange={()=>setRequested(true)}/>Payment Enabled</label><label><input type="radio" checked={!requested} onChange={()=>setRequested(false)}/>Payment Disabled</label></fieldset>
   <p className="pg-full-field pg-muted">{selected?"Saved global profile — leave unchanged secrets blank.":"All branches · আগে Credentials দিন"} Provider connection must be verified before activation.</p>
   <button className="pg-primary" disabled={!canEdit||pending}>Save &amp; Update</button>
  </Form>
  <strong style={{color:selected?.connection?.status==="connected"?"#15803d":"#b91c1c"}}>{providerStatus(selected?.configured,selected?.connection?.status==="connected")}</strong>
  <small>{selected?.connection?.checkedAt?"Last checked: "+new Date(selected.connection.checkedAt).toLocaleString():"Not checked yet"}</small><p className="pg-muted">{selected?.connection?.detail??"PayBill is an inbound API. Profile configuration alone is not proof of provider connectivity."}</p>
  <small>Active environment: {activeMode??"Not selected"} · Editing: {mode}</small>{profileControls.controls(canEdit)}<UniformPaymentTestPanel key={mode+":"+selected?.id+":"+selected?.updatedAt} provider="BKASH_PAYBILL" profileId={selected?.id} environment={mode} canEdit={canEdit}/>
  </section>;
}
export function PaymentGatewaysWorkspace({suite}:{suite?:SuiteSnapshot|null}){
 const {t}=useUiLanguage();
 const navigate=useNavigate(),{pathname}=useLocation();
 const embeddedProvider=pathname.replace(/\/$/,"")==="/payments/bkash-v2"?"bkash":pathname.replace(/\/$/,"")==="/payments/bkash-paybill-v14"?"BKASH_PAYBILL":null;
 const [params, setParams] = useSearchParams();
 const tab = params.get("tab");
 const setActiveTab = (next: "gateways" | "permissions" | "mfs") => {
  const updated = new URLSearchParams(params);
  if (next === "gateways") updated.delete("tab"); else updated.set("tab", next);
  if(embeddedProvider)navigate({pathname:"/payments",search:updated.toString()?("?"+updated.toString()):""},{preventScrollReset:true});else setParams(updated, {preventScrollReset:true});
 };
 const [category,setCategory]=useState("All");
 const [activeModule,setActiveModule]=useState<SuiteModule|null>(null);
 const modules=availableSuiteModules(suite);
 const selectedModule=modules.find(m=>m.id===activeModule);
 const [filterBranch,setFilterBranch]=useState("");
 const [filterPop,setFilterPop]=useState("");
 
 const [merchantBranchChoice,setMerchantBranch]=useState<string|null>(null);
 const [chosenProvider,setMerchantProvider]=useState("bkash");
 
 const [copyNotice,setCopyNotice]=useState("");
 const [selectedAccount,setSelectedAccount]=useState("");
 const [portalAccountChoice,setPortalAccountChoice]=useState("");
 const [accountPopup,setAccountPopup]=useState<"test"|"reveal"|null>(null);
 const accountDialogRef=useRef<HTMLDialogElement>(null);
 const [merchantPop,setMerchantPop]=useState("");
 const [draftEnvironment,setDraftEnvironment]=useState("sandbox");
 const [desiredEnabled,setDesiredEnabled]=useState(false);
  const data=useLoaderData<typeof loader>() as {success:boolean;globalAllowed:boolean;globalReady:boolean;globalDrafts:GlobalMerchantDraft[];globalModes:Record<string,string>;v2Connection:{environment:string;validity:Record<"sandbox"|"live",PaymentValidity>;profiles:Record<string,{configured:boolean}>;observations:Record<"sandbox"|"live",V2ConnectionObservation|null>}|null;paybillReceiverConfigured?:boolean;upayActiveProfileId?:string;paymentLogos:Record<string,string>;extendedScopes:ExtendedScopeRow[];resellers:ScopeOption[];extendedScopesReady:boolean;effectiveFeatures:Array<{key:string;allowed:boolean}>;roleMappings:Array<{role_key:string;role_name:string;permission_key:string;allowed:number}>;masterLink:string|null;allowedProviders:string[];branches:Array<{id:number;name:string;branch_code:string}>;pops:Array<{id:number;name:string;branch_id:number}>;scopes:Array<{provider:string;branch_id:number;pop_id:number|null;portal:string;enabled:number}>;merchants:Array<{id:number;provider:string;account_name:string;branch_id:number;pop_id:number|null;environment:string;status:string;created_at:string;activation_at_ms:number|null;expiry_at_ms:number|null;last_verification_at?:string|null;last_callback_at?:string|null}>;modes:Array<{gateway:string;settlement_mode:string;updated_at:string}>;canEdit:boolean;canManageMfs?:boolean;credentialStorageReady:boolean;callbackOrigin:string;error?:string;note:string};
 useEffect(()=>{if(pathname.replace(/\/$/,"")==="/payments"&&!params.toString()&&!activeModule&&data.success&&data.canManageMfs&&data.allowedProviders.includes("bkash"))navigate("/payments/bkash-v2",{replace:true,preventScrollReset:true});},[pathname,params,activeModule,data.success,data.canManageMfs,data.allowedProviders,navigate]);
 const profileProvider=embeddedProvider??params.get("provider")??chosenProvider;
 const initialProfile=(data.globalDrafts??[]).filter(p=>p.provider===profileProvider&&(!data.globalModes?.[profileProvider]||p.environment===data.globalModes[profileProvider])).sort((a,b)=>(b.updatedAt??b.createdAt).localeCompare(a.updatedAt??a.createdAt))[0];
 useEffect(()=>{setDraftEnvironment(data.globalModes?.[profileProvider]??initialProfile?.environment??"sandbox");setDesiredEnabled(initialProfile?.desiredEnabled===true);},[profileProvider,data.globalModes?.[profileProvider],initialProfile?.id,initialProfile?.updatedAt]);
 const activeTab = !embeddedProvider&&(tab === "permissions" || (tab === "mfs" && data.canManageMfs)) ? tab : "gateways";
 useEffect(()=>{if(accountPopup&&accountDialogRef.current&&!accountDialogRef.current.open)accountDialogRef.current.showModal();},[accountPopup,activeTab]);
 const profileForForm=(data.globalDrafts??[]).filter(p=>p.provider===profileProvider&&p.environment===draftEnvironment).sort((a,b)=>(b.updatedAt??b.createdAt).localeCompare(a.updatedAt??a.createdAt))[0];
 const globalControls=useProfileControls(profileProvider,draftEnvironment,profileForForm,"payment-merchant-draft",merchantBranchChoice??"");
 const actionData=useActionData<typeof action>() as {success?:boolean;message?:string;error?:string;masked?:Record<string,string>}|undefined;

 if(!data.success)return <p role="alert">{data.error}</p>;
 const defaultBranch=data.globalAllowed?"":data.branches.length===1?String(data.branches[0].id):"";
 const merchantBranch=merchantBranchChoice??defaultBranch;
 const scopeBranch=merchantBranch;
 const scopePop=data.pops.some(p=>String(p.id)===merchantPop&&String(p.branch_id)===merchantBranch)?merchantPop:"";

 const known=[{id:"bkash",name:"bKash",category:"Mobile Banking",accent:"#E2136E",mark:"bK"},
 {id:"BKASH_PAYBILL",name:"bKash PayBill",category:"PayBill",accent:"#E2136E",mark:"bK"},
 {id:"nagad",name:"Nagad",category:"Mobile Banking",accent:"#F6921E",mark:"N"},
 {id:"NAGAD_PAYBILL",name:"Nagad PayBill",category:"PayBill",accent:"#F6921E",mark:"N"},
 {id:"UPAY_CHECKOUT",name:"upay",category:"Mobile Banking",accent:"#0054A6",mark:"U"},
 {id:"sslcommerz",name:"SSLCommerz",category:"Cards & International",accent:"#2563EB",mark:"SSL"},
 {id:"rocket",name:"Rocket",category:"Mobile Banking",accent:"#8C3494",mark:"R"},
 {id:"merchant_webhook",name:"Merchant Webhook",category:"Webhook",accent:"#0D9488",mark:"API"}];
 const providers=data.allowedProviders||[];
 const cards=known.filter(c=>providers.includes(c.id));
 const legacyAliases:Record<string,string[]>={bkash:["bkash","BKASH_TOKENIZED_CHECKOUT"],nagad:["nagad","NAGAD_CHECKOUT"],rocket:["rocket","ROCKET_CHECKOUT"]};
 const matchesProvider=(stored:string,card:string)=>(legacyAliases[card]||[card]).includes(stored)&&providers.includes(stored);
 const requestedProvider=embeddedProvider??params.get("provider")??chosenProvider;
 const merchantProvider=cards.some(c=>c.id===requestedProvider)?requestedProvider:cards[0]?.id||"";
 const selected=cards.find(c=>c.id===merchantProvider);
 const latestGlobal=(provider:string,environment?:string)=>data.globalDrafts.filter(p=>p.provider===provider&&(!environment||p.environment===environment)).sort((a,b)=>(b.updatedAt??b.createdAt).localeCompare(a.updatedAt??a.createdAt))[0];
 const savedGlobal=!merchantBranch?latestGlobal(merchantProvider,draftEnvironment):undefined;

 const gateway=SETTLEMENT_GATEWAYS.find(g=>g===merchantProvider||g==="bkash"&&["BKASH_PAYBILL","BKASH_TOKENIZED_CHECKOUT"].includes(merchantProvider)||g==="nagad"&&["NAGAD_PAYBILL","NAGAD_CHECKOUT"].includes(merchantProvider)||g==="rocket"&&["ROCKET_PAYBILL","ROCKET_CHECKOUT"].includes(merchantProvider)||g==="sslcommerz"&&merchantProvider==="SSL_COMMERZ_PAYBILL");
 const row=data.modes.find(x=>x.gateway===gateway);
 const withinScope=(r:{branch_id:number;pop_id:number|null})=>(!filterBranch||String(r.branch_id)===filterBranch)&&(!filterPop||r.pop_id===null||String(r.pop_id)===filterPop);
 const drawerRows=data.merchants.filter(m=>matchesProvider(m.provider,merchantProvider)&&(!merchantBranch||String(m.branch_id)===merchantBranch)&&(!filterPop||m.pop_id===null||String(m.pop_id)===filterPop));
 const [upayBranchSettings,setUpayBranchSettings]=useState(false);
 const open=(id:string,popup:"test"|"reveal"|null=null)=>{setUpayBranchSettings(false);setActiveModule(null);setMerchantProvider(id);setMerchantBranch(filterBranch||null);setMerchantPop(filterPop);setDraftEnvironment(data.globalModes?.[id]??latestGlobal(id)?.environment??"sandbox");setDesiredEnabled(latestGlobal(id)?.desiredEnabled===true);setSelectedAccount("");setPortalAccountChoice("");setAccountPopup(popup);setCopyNotice("");
  if(data.canManageMfs&&!popup&&(id==="bkash"||id==="BKASH_PAYBILL")){
   navigate(id==="bkash"?"/payments/bkash-v2":"/payments/bkash-paybill-v14",{preventScrollReset:true});
  }else navigate("/payments?provider="+encodeURIComponent(id),{preventScrollReset:true});
 };
 const copy=async(value:string)=>{try{await navigator.clipboard.writeText(value);setCopyNotice("URL copied");}catch{setCopyNotice("Copy unavailable; select the URL manually.");}};
 
 const current=drawerRows.find(m=>String(m.id)===selectedAccount)||(drawerRows.length===1?drawerRows[0]:undefined);
 const portalAccount=drawerRows.find(m=>String(m.id)===portalAccountChoice);
 const portalBranch=portalAccount?String(portalAccount.branch_id):merchantBranch;
 const portalPop=portalAccount?(portalAccount.pop_id===null?"":String(portalAccount.pop_id)):scopePop;
 const validityDisplay=portalAccount?{activationAtMs:portalAccount.activation_at_ms,expiryAtMs:portalAccount.expiry_at_ms}:merchantBranch?emptyValidity:merchantProvider==="bkash"?(data.v2Connection?.validity?.[draftEnvironment as "sandbox"|"live"]??emptyValidity):{activationAtMs:savedGlobal?.activationAtMs??null,expiryAtMs:savedGlobal?.expiryAtMs??null};
 const portalRows=(data.extendedScopes||[]).filter(r=>r.merchant_account_id===portalAccount?.id);
 const portalOptions=data.pops.filter(p=>String(p.branch_id)===portalBranch&&(!portalPop||String(p.id)===portalPop));
 return <main className="pg-page">
 <style>{`
 .j-shell .j-content:has(> .pg-page){width:100%;max-width:none;margin:0;padding:0;box-sizing:border-box}
 .pg-page{width:100%;max-width:none;min-width:0;box-sizing:border-box;margin:0;padding:8px 16px;color:#1e293b;--pg-bg:#fff;--pg-border:#dbe4ed;--pg-muted:#64748b;--pg-blue:#0088cc;--pg-purple:#7a2382;--pg-tint:#e6f4fa;font-size:12px}
 .pg-page *{box-sizing:border-box}.dark .pg-page,.j-shell[data-theme="dark"] .pg-page{color:#e2e8f0;--pg-bg:#172334;--pg-border:#405065;--pg-muted:#a9b7c8;--pg-tint:#18374a}
 .pg-page h1{font-size:18px;line-height:1.2;margin:0;white-space:nowrap}.pg-page h2{font-size:15px;line-height:1.2;margin:0}.pg-page h3{font-size:13px;line-height:1.2;margin:0 0 7px}.pg-page p{margin:4px 0}.pg-muted{font-size:11px;color:var(--pg-muted)}.pg-page small{font-size:10px;line-height:1.3}
 .pg-page button,.pg-page select,.pg-page input:not([type=hidden]):not([type=checkbox]):not([type=radio]),.pg-page textarea{border:1px solid var(--pg-border);background:var(--pg-bg);color:inherit;border-radius:6px;min-width:0;max-width:100%;font:inherit;font-size:12px;padding:4px 8px}
 .pg-page select,.pg-page input:not([type=hidden]):not([type=checkbox]):not([type=radio]){height:32px}.pg-page input[type=checkbox],.pg-page input[type=radio]{accent-color:var(--pg-blue);margin:0;flex:none}.pg-page button{min-height:30px;cursor:pointer}.pg-page button:disabled{opacity:.45;cursor:not-allowed}.pg-page :focus-visible{outline:2px solid var(--pg-blue);outline-offset:2px}
 .pg-page .pg-primary{background:var(--pg-blue);color:#fff;border:1px solid var(--pg-blue);font-weight:700}.pg-page .pg-primary:hover{filter:brightness(.95)}
 .pg-workspace>.pg-applicable-card,.pg-workspace>.pg-advanced,.pg-workspace>.pg-actions{grid-column:1/-1}.pg-page .pg-panel{padding:14px}.pg-page .pg-validity-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.pg-page .pg-scope-options{display:block}.pg-page .pg-scope-dialog{width:min(92vw,680px)}.pg-page .pg-v2-workspace{padding:0;max-width:none}.pg-page .pg-v2-workspace>section{border-color:var(--pg-border)}.pg-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;width:100%;padding:7px 8px;margin:0 0 10px;background:var(--pg-bg);border:1px solid var(--pg-border);border-radius:9px;min-width:0}
 .pg-toolbar-title,.pg-toolbar-actions,.pg-filters{display:flex;align-items:center;gap:6px;flex:none}.pg-toolbar-actions{margin-left:auto}.pg-toolbar-actions a{font-size:11px;line-height:1.2;white-space:nowrap;padding:8px;border-radius:6px;text-decoration:none}.pg-toolbar-actions button{font-size:11px;white-space:nowrap;padding:4px 7px}
 .pg-filters label{display:flex;align-items:center;gap:4px;white-space:nowrap;font-size:11px}.pg-filters select{width:clamp(82px,9vw,136px);height:30px;padding:3px 5px}
 .pg-pills{display:flex;align-items:center;gap:3px;flex:1 1 100%;min-width:0;overflow-x:auto;max-width:100%;padding:2px}.pg-pills button{flex:none;min-height:28px;font-size:11px;white-space:nowrap;padding:3px 7px;border-color:transparent;font-weight:600}
 .pg-pills button[aria-pressed=true],.pg-toolbar-actions button[aria-pressed=true]{background:var(--pg-tint);color:var(--pg-blue);border-color:var(--pg-blue)}
 .pg-feedback{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:0 0 6px;color:var(--pg-muted);font-size:11px}.pg-feedback:empty{display:none}.pg-feedback p{margin:0}
 .pg-split{display:flex;flex-direction:column;gap:12px;width:100%;min-width:0;align-items:stretch}.pg-master{background:var(--pg-bg);border:1px solid var(--pg-border);border-radius:10px;overflow:hidden;min-width:0}.pg-master-title{padding:8px 10px;border-bottom:1px solid var(--pg-border);display:flex;align-items:center;justify-content:space-between;gap:6px}
 .pg-page .pg-list-item{width:100%;display:flex;align-items:center;gap:7px;text-align:left;border:0;border-bottom:1px solid var(--pg-border);border-left:3px solid transparent;border-radius:0;padding:8px 10px;min-width:0;min-height:42px}.pg-page .pg-list-item:last-child{border-bottom:0}.pg-page .pg-list-item[aria-pressed=true]{border-left-color:var(--pg-blue);background:var(--pg-tint)}.pg-list-item:hover{background:var(--pg-tint)}.pg-list-item img,.pg-list-item svg{width:28px;height:28px;flex:none}.pg-list-name{flex:1;min-width:0;overflow-wrap:anywhere}.pg-list-name strong,.pg-list-name small{display:block}.pg-list-name strong{font-size:12px;line-height:1.2}.pg-status{font-size:9px;display:flex;align-items:center;gap:4px;white-space:nowrap;font-weight:700} .pg-page .pg-list-logo{display:grid;place-items:center;flex:0 0 40px;width:40px;height:40px;border:1px solid var(--pg-border);border-radius:9px;background:var(--pg-bg)} .pg-page .pg-list-logo img,.pg-page .pg-list-logo svg{width:32px;height:32px;object-fit:contain} .pg-page .pg-list-item:has(.pg-list-logo){gap:10px;min-height:58px} @media(max-width:600px){.pg-page .pg-list-item:has(.pg-list-logo){display:grid;grid-template-columns:40px minmax(0,1fr) auto;row-gap:4px}.pg-list-logo{grid-row:1/3}.pg-list-logo~.pg-status{grid-column:2;grid-row:2}.pg-list-logo~span:last-child{grid-column:3;grid-row:1/3}}
 .pg-detail{flex:1;min-width:0;background:var(--pg-bg);border:1px solid var(--pg-border);border-radius:10px;padding:10px;overflow:visible}.pg-workspace{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;align-items:start;min-width:0}.pg-left,.pg-right{min-width:0;display:grid;align-content:start;gap:8px}.pg-panel,.pg-subsection,.pg-card{min-width:0;border:1px solid var(--pg-border);background:var(--pg-bg);border-radius:8px;padding:9px;margin:0}.pg-card{border-top:3px solid var(--pg-blue)}.pg-panel h3,.pg-card h3{margin:0 0 7px}
 .pg-detail-head{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;padding:0 0 6px;border-bottom:1px solid var(--pg-border)}.pg-provider-identity{display:flex;align-items:center;gap:7px;min-width:0}.pg-logo-inline,.pg-logo-inline form{display:flex;align-items:center;gap:4px;flex-wrap:wrap}.pg-logo-inline button{border:0;color:var(--pg-purple);padding:3px 4px;font-size:10px;min-height:24px}.pg-upload{position:relative;cursor:pointer;color:var(--pg-blue);overflow:hidden;display:block;padding:3px 5px;font-weight:600;font-size:11px}.pg-upload input{position:absolute;opacity:0;inset:0;cursor:pointer;width:100%}
 .pg-evidence{display:flex;align-items:center;gap:4px;flex-wrap:wrap}.pg-badge{font-size:10px;line-height:1.3;background:var(--pg-tint);color:inherit;border:1px solid var(--pg-border);border-radius:5px;padding:2px 5px;white-space:normal}.pg-vault{display:inline-block;font-weight:600;color:var(--pg-blue);background:var(--pg-tint);border-radius:4px;padding:1px 4px}
 .pg-mode-row{display:flex;align-items:flex-end;gap:7px;flex-wrap:wrap}.pg-radio{display:flex;align-items:center;gap:4px;flex-wrap:wrap;border:0;padding:0;margin:0;min-width:0}.pg-radio legend{font-size:10px;color:var(--pg-muted);margin:0 0 3px;padding:0}.pg-radio label{display:flex!important;align-items:center;gap:4px;border:1px solid var(--pg-border);padding:4px 6px;border-radius:6px;font-size:11px;white-space:nowrap;min-height:26px}.pg-mode-form{display:flex;align-items:flex-end;gap:5px;flex-wrap:wrap}.pg-mode-form button{min-height:26px;font-size:11px;padding:3px 6px}.pg-mode-note{font-size:10px;color:var(--pg-muted)}
 .pg-detail label{font-size:11px;line-height:1.2;min-width:0}.pg-field-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px 10px;align-items:start}.pg-field-grid>label,.pg-validity-grid>label,.pg-account-select,.pg-scope-dialog>label{display:grid;gap:3px;min-width:0}.pg-field-grid>label input,.pg-field-grid>label select,.pg-field-grid>label textarea,.pg-validity-grid>label input,.pg-account-select select,.pg-scope-dialog>label select,.pg-scope-dialog>label input{width:100%;min-width:0;padding:4px 7px!important}.pg-field-grid>small,.pg-field-grid>.pg-full-field{grid-column:1/-1}.pg-field-grid textarea{height:36px;min-height:32px;resize:vertical}.pg-advanced{font-size:11px;min-width:0;border:1px solid var(--pg-border);border-radius:6px;padding:5px 7px;margin:0}.pg-advanced summary{cursor:pointer;font-weight:600;color:var(--pg-muted)}.pg-advanced-body{margin-top:5px;max-height:145px;overflow:auto;overflow-wrap:anywhere}.pg-advanced-body code{font-size:10px;overflow-wrap:anywhere}.pg-advanced-body .pg-radio{margin:3px 0}
 .pg-validity-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;align-items:start}.pg-validity-grid .pg-radio{align-items:flex-start}.pg-validity-grid .pg-radio label{padding:3px 4px;min-height:24px;font-size:10px}.pg-validity-grid input[type=date]{font-size:11px!important;padding:3px 4px!important}.pg-validity-note{margin-top:6px;display:block}
 .pg-portal-checks{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px;margin:7px 0}.pg-portal-checks>label,.pg-portal-check{border:1px solid var(--pg-border);padding:5px 6px;border-radius:6px;display:flex;gap:5px;align-items:center;justify-content:space-between;min-width:0;min-height:33px}.pg-portal-checks label{display:flex;align-items:center;gap:5px;min-width:0;overflow-wrap:anywhere}.pg-portal-checks>label{justify-content:flex-start}.pg-portal-check button{color:var(--pg-purple);font-weight:700;flex:none;padding:2px 6px;min-height:25px}.pg-applicable small{display:block}.pg-applicable-card .pg-account-select{margin:0}
 .pg-actions{display:flex;align-items:center;justify-content:flex-end;gap:5px;flex-wrap:wrap;padding-top:8px;border-top:1px solid var(--pg-border)}.pg-actions button{min-height:32px;font-size:11px;padding:5px 8px;white-space:nowrap}.pg-actions .pg-primary{flex:1 1 auto}.pg-footer-hint{flex:1 1 100%;margin:0!important}
 .pg-scope-dialog{background:var(--pg-bg);color:inherit;border:1px solid var(--pg-border);border-radius:12px;width:min(92vw,520px);max-height:80vh;padding:14px;overflow:auto;margin:auto}.pg-scope-dialog::backdrop{background:#0f172a80}.pg-scope-dialog form:not(#payment-portal-scopes){display:grid;gap:7px;margin:7px 0}.pg-scope-dialog form label{display:grid;gap:4px}.pg-scope-options{max-height:40vh;overflow:auto;display:grid;gap:7px;margin:10px 0}.pg-scope-options label{display:flex;align-items:center;gap:8px}.pg-scope-tools{display:flex;align-items:center;gap:7px;flex-wrap:wrap;margin:6px 0}.pg-masked{display:grid;gap:3px;overflow-wrap:anywhere}
 .pg-meta{display:grid;gap:6px;font-size:12px;border-top:1px solid var(--pg-border);padding-top:8px}.pg-meta>div{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.3fr);gap:8px}.pg-meta b{overflow-wrap:anywhere}
 @media(min-width:1024px){.pg-split{flex-direction:row;align-items:flex-start}.pg-master{flex:0 0 20%;min-width:210px;max-width:250px}}
 @media(min-width:1280px){.pg-toolbar{flex-wrap:nowrap}.pg-pills{flex:1 1 0}.pg-workspace{grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}}
 .j-shell .j-content .pg-page form>span[data-page-help]{display:none}.j-shell .j-content .pg-page button.page-help-button{font-size:0;gap:0;min-height:18px;width:18px;padding:0;margin-inline-start:4px;border-radius:50%}.j-shell .j-content .pg-page button.page-help-button span{font-size:11px;line-height:1}.j-shell .j-content:has(> .pg-page)>span[data-page-help]:empty{display:none}
 @media(min-width:1280px) and (max-width:1439px){.pg-toolbar{gap:6px}.pg-toolbar h1{font-size:16px}.pg-filters select{width:80px}.pg-pills button{padding-inline:4px}.pg-toolbar-actions button{padding-inline:5px}}
 @media(max-width:600px){.pg-page{padding:8px}.pg-toolbar-actions{margin-left:0}.pg-filters{flex-wrap:wrap}.pg-filters select{width:110px}.pg-pills{flex-basis:100%}.pg-validity-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.pg-validity-grid>fieldset{grid-column:1/-1}.pg-portal-checks{grid-template-columns:1fr}.pg-actions .pg-primary{flex-basis:100%}}
 @media(max-width:360px){.pg-field-grid{grid-template-columns:minmax(0,1fr)}}
 /* Preserve #902 geometry and compact control heights. Only typography/ink,
    responsive toolbar capacity, and the separate MFS settings panel change. */
 .pg-page{--pg-ink:#0f172a;--pg-label:#1e293b;--pg-secondary:#334155;color:var(--pg-ink)}
 .dark .pg-page,.j-shell[data-theme="dark"] .pg-page{--pg-ink:#fff;--pg-label:#f1f5f9;--pg-secondary:#cbd5e1}
 .pg-page h2,.pg-page h3,.pg-page .pg-master-title strong{font-size:16px;line-height:1.25;font-weight:700;color:var(--pg-ink)}
 .pg-page label,.pg-page fieldset legend,.pg-detail label,.pg-radio label,.pg-portal-checks label,.pg-validity-grid .pg-radio label{font-size:12px;line-height:1.25;font-weight:600;color:var(--pg-label)}
 .pg-page input:not([type=hidden]):not([type=checkbox]):not([type=radio]),.pg-page select,.pg-page textarea{font-size:14px;font-weight:600;color:var(--pg-ink)}
 .pg-page button:not(.page-help-button),.pg-toolbar-actions a,.pg-page .pg-primary{font-size:14px;font-weight:700;line-height:1.2}
 .pg-page .pg-list-name strong,.pg-pills button{font-size:14px;font-weight:700;color:var(--pg-ink)}
 .pg-page .pg-list-name small,.pg-page .pg-muted,.pg-page .pg-mode-note,.pg-page .pg-advanced summary,.pg-page .pg-vault{font-size:12px;font-weight:600;color:var(--pg-secondary)}
 .pg-page .pg-badge,.pg-page .pg-status{font-size:11px;font-weight:700}
 .pg-page .pg-primary,.pg-page .pg-primary:hover{color:white;background:#006ba1;border-color:#006ba1}
 .pg-page .pg-toolbar-actions{gap:4px}.pg-page .pg-toolbar-actions a{padding:6px}
 .pg-page .pg-toolbar-actions button{font-size:12px;padding:4px 6px}
 .pg-page .pg-pills button{padding:3px 6px}
 .pg-page .pg-validity-grid input[type=date]{font-size:14px!important}
 .pg-page .pg-filters select{width:clamp(76px,8vw,124px)}
 .pg-mfs-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;align-items:start}
 .pg-mfs-table{overflow:auto;max-height:360px}
 .pg-mfs-table table{width:100%;border-collapse:collapse;font-size:12px}
 .pg-mfs-table td,.pg-mfs-table th{text-align:left;border-bottom:1px solid var(--pg-border);padding:7px;vertical-align:top;overflow-wrap:anywhere}
 .pg-mfs-form{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
 .pg-mfs-form label{display:grid;gap:4px}
 .pg-mfs-form .pg-full-field{grid-column:1/-1}
 .pg-mfs-row{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:6px 0}
 .pg-mfs-secret{overflow-wrap:anywhere;word-break:break-all}
 @media(min-width:1280px){.pg-mfs-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.pg-mfs-logs{grid-column:1/-1}}
 @media(max-width:600px){.pg-mfs-form{grid-template-columns:minmax(0,1fr)}}

`}</style>
 {suite&&<style>{suitePanelStyles}</style>}
 {suite===null&&<p role="status" className="pg-muted">Additional payment modules are temporarily unavailable. Existing gateway settings remain available.</p>}
 <header className="pg-toolbar"><div className="pg-toolbar-title"><h1>{t("Payment Gateways")}</h1></div>{activeTab==="gateways"&&<><div className="pg-filters"><label>Branch <select value={filterBranch} onChange={e=>{setFilterBranch(e.target.value);setMerchantBranch(e.target.value||null);setFilterPop("");setMerchantPop("");setSelectedAccount("");setAccountPopup(null);}}><option value="">All branches</option>{data.branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label><label>POP <select value={filterPop} onChange={e=>{setFilterPop(e.target.value);setMerchantPop(e.target.value);setSelectedAccount("");setAccountPopup(null);}}><option value="">All POPs</option>{data.pops.filter(p=>!filterBranch||String(p.branch_id)===filterBranch).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label></div><div className="pg-pills">{["All","Mobile Banking","PayBill","Cards & International","Webhook"].map(c=><button key={c} className="pg-tab" aria-pressed={category===c} onClick={()=>setCategory(c)}>{c}</button>)}</div></>}<div className="pg-toolbar-actions">{data.canManageMfs&&<button type="button" aria-label="Personal & Merchant SMS Auto-Settlement" aria-pressed={activeTab==="mfs"} onClick={()=>{setAccountPopup(null);setActiveTab(activeTab==="mfs"?"gateways":"mfs")}}>MFS SMS</button>}<button type="button" aria-pressed={activeTab==="permissions"} onClick={()=>{setAccountPopup(null);setActiveTab(activeTab==="permissions"?"gateways":"permissions")}}>{activeTab==="permissions"?"Back":"ISP & Roles"}</button><Link className="pg-primary" to="/billing/payment-settlements">{t("View Payment Settlements")}</Link></div></header>
 <div className="pg-feedback">{actionData?.message&&<p role="status">{actionData.message}</p>}{actionData?.error&&<p role="alert" style={{color:"#b42318"}}>{actionData.error}</p>}{copyNotice&&<p role="status">{copyNotice}</p>}</div>
 {activeTab==="mfs"&&data.canManageMfs?<PersonalMfsPanel/>:activeTab==="permissions"?<div style={{display:"grid",gap:16}}><section className="pg-card" style={{borderTopColor:"#7A2382"}}><h2>ISP / Tenant Gateway &amp; Feature Access</h2><p className="pg-muted">Effective access for this installation. Only the authenticated Central Master Admin can edit ISP grants.</p><div className="pg-meta">{known.map(c=><div key={c.id}><span>{c.name}</span><b>{providers.includes(c.id)?"Allowed":"Blocked"}</b></div>)}{data.effectiveFeatures.map(f=><div key={f.key}><span>{f.key.replaceAll("_"," ")}</span><b>{f.allowed?"Allowed":"Blocked"}</b></div>)}</div>{data.masterLink?<a href={data.masterLink}>Manage ISP permissions in Master Admin</a>:<p className="pg-muted">Master Admin origin has not been configured for this installation.</p>}</section><section className="pg-card" style={{borderTopColor:"#0088cc"}}><h2>Staff Role Payment Permissions</h2><div style={{overflowX:"auto"}}><table style={{width:"100%",fontSize:12,textAlign:"left"}}><thead><tr><th>Role</th><th>Permission</th><th>Mapping</th></tr></thead><tbody>{data.roleMappings.map(r=><tr key={r.role_key+r.permission_key}><td>{r.role_name}</td><td>{r.permission_key}</td><td>{r.allowed?"Allowed":"Blocked"}</td></tr>)}</tbody></table></div><p className="pg-muted">Stored custom-role grants; effective access also depends on Central Policy and existing server checks. Built-in administrator roles remain protected.</p>{data.roleMappings.length>0&&<Link to="/staff-permissions">Manage staff roles</Link>}<h3>Manual collection settings</h3>{SETTLEMENT_GATEWAYS.filter(g=>["cash","manual_send_money"].includes(g)&&providers.includes(g)).map(g=><Form method="post" key={g}><input type="hidden" name="gateway" value={g}/><label>{labels[g]} <select name="settlement_mode" defaultValue={data.modes.find(m=>m.gateway===g)?.settlement_mode||"manual"} disabled={!data.canEdit}><option value="manual">Manual</option><option value="auto">Auto</option></select></label><button disabled={!data.canEdit}>Save Mode</button></Form>)}</section></div>:<>
 {!data.branches.length&&<p role="status" className="pg-muted">No authorized branches · Ask Super Admin for Branch/POP access.</p>}
 <div className="pg-split"><nav className="pg-master" aria-label="Payment providers"><div className="pg-master-title"><strong>Payment providers</strong><small className="pg-muted">{cards.length} allowed</small></div>{cards.filter(c=>category==="All"||c.category===category).map(c=>{
 const rows=data.merchants.filter(m=>matchesProvider(m.provider,c.id)&&withinScope(m));
 const now=Date.now();
 const live=rows.some(m=>m.environment==="live"&&m.status==="verified"&&m.activation_at_ms!==null&&m.activation_at_ms<=now&&(m.expiry_at_ms===null||m.expiry_at_ms>now));
 const status=c.id==="bkash"&&data.v2Connection?data.v2Connection.environment.toUpperCase():data.globalModes?.[c.id]?data.globalModes[c.id].toUpperCase():live?"LIVE":rows.length&&rows.every(m=>m.status==="disabled")?"DISABLED":(latestGlobal(c.id)?.environment==="live"||rows.some(m=>m.environment==="live"))?"LIVE":"SANDBOX";
 const activeProfile=c.id==="UPAY_CHECKOUT"&&data.upayActiveProfileId?data.globalDrafts.find(p=>p.id===data.upayActiveProfileId&&p.environment===data.globalModes?.[c.id]):latestGlobal(c.id,data.globalModes?.[c.id]);
 const configured=c.id==="bkash"&&data.v2Connection?data.v2Connection.profiles[data.v2Connection.environment==="live"?"live":"sandbox"]?.configured===true: activeProfile?.configured===true||c.id==="BKASH_PAYBILL"&&data.paybillReceiverConfigured===true||c.id==="merchant_webhook"&&suite?.webhookSecretReady===true||rows.length>0;
 const observation=c.id==="bkash"&&data.v2Connection?data.v2Connection.observations[data.v2Connection.environment==="live"?"live":"sandbox"]:activeProfile?.connection;
 const color=live?"#15803d":status==="DISABLED"?"#64748b":"#b45309";
 return <button type="button" className="pg-list-item" key={c.id} aria-pressed={(!!embeddedProvider||!selectedModule)&&merchantProvider===c.id} style={{"--accent":c.accent} as import("react").CSSProperties} onClick={()=>open(c.id)}>
 <span className="pg-list-logo" aria-hidden="true"><PaymentProviderLogo provider={c.id} src={data.paymentLogos?.[c.id]} size={32}/></span>
 <span className="pg-list-name"><strong>{c.name}</strong><small className="pg-muted">{c.category}</small><small className={configured&&observation?.status==="connected"?"pg-sv-good":"pg-muted"}>{providerStatus(configured,observation?.status==="connected"&&(c.id==="bkash"||activeProfile?.configured===true))}</small>{observation?.checkedAt&&<small className="pg-muted">{new Date(observation.checkedAt).toLocaleString()}</small>}</span><span className="pg-status" style={{color}}><span aria-hidden="true" style={{width:7,height:7,borderRadius:8,background:color}}/>{status}</span><span aria-hidden="true" style={{fontSize:20,color:"var(--pg-muted)"}}>›</span></button>})}{!cards.length&&<p style={{padding:14}}>No gateways permitted for this installation.</p>}{suite&&modules.length>0&&<><div className="pg-suite-module-heading">Payment modules</div>{modules.map(m=><button key={m.id} type="button" className="pg-list-item pg-module-item" aria-pressed={!embeddedProvider&&selectedModule?.id===m.id} onClick={()=>{setActiveModule(m.id);setAccountPopup(null);setCopyNotice("");if(embeddedProvider)navigate("/payments",{preventScrollReset:true});}}><ModuleIcon path={m.icon}/><span className="pg-list-name"><strong>{m.title}</strong><small className="pg-muted">{m.subtitle}</small></span><span className={"pg-status "+(moduleEnabled(suite,m.id)?"pg-sv-good":"pg-muted")}><span aria-hidden="true" style={{width:7,height:7,borderRadius:8,background:"currentColor"}}/>{moduleEnabled(suite,m.id)?"ON":"OFF"}</span><span aria-hidden="true" style={{fontSize:20,color:"var(--pg-muted)"}}>›</span></button>)}</>}</nav>
 {embeddedProvider?<section className="pg-detail" aria-label={embeddedProvider==="bkash"?"bKash Tokenized Checkout V2":"bKash PayBill v1.4"}><div className="flex flex-wrap justify-end gap-2"><Link className="pg-sv-link" to={"/payments?provider="+encodeURIComponent(embeddedProvider)} onClick={()=>{setActiveModule(null);setMerchantProvider(embeddedProvider);}}>Merchant accounts &amp; portal access</Link></div>{embeddedProvider==="BKASH_PAYBILL"&&data.globalAllowed&&<EmbeddedPayBillProfiles activeMode={data.globalModes?.BKASH_PAYBILL} profiles={data.globalDrafts.filter(p=>p.provider==="BKASH_PAYBILL")} canEdit={data.canEdit&&data.globalReady}/>}<section className="pg-panel pg-applicable-card"><h3>Payment Gateway Applicable For · কারা পেমেন্ট করতে পারবেন</h3><p className="pg-muted">Select a saved merchant, choose portals and save access. এই নির্বাচন দিয়ে Live checkout চালু হয় না।</p><label className="pg-account-select">Merchant account<select value={portalAccount?String(portalAccount.id):""} onChange={e=>setPortalAccountChoice(e.target.value)}><option value="">Select saved merchant · মার্চেন্ট বাছুন</option>{drawerRows.map(m=><option value={m.id} key={m.id}>{m.account_name} · {m.environment} · {m.status}</option>)}</select></label><ApplicablePortals key={merchantProvider+":"+portalBranch+":"+portalPop+":"+(portalAccount?.id??"new")+":"+JSON.stringify(portalRows)} rows={portalRows} options={portalOptions} branches={data.branches} resellers={portalPop?[]:data.resellers||[]} accountId={portalAccount?.id??null} canEdit={data.canEdit} ready={data.extendedScopesReady&&!!portalAccount}/>{suite&&<ChannelAccessDialog d={suite} channel={selected?.category==="PayBill"?"paybill":selected?.category==="Webhook"?"webhook":"checkout"}/>}{portalAccount&&<button className="pg-primary" type="submit" form="payment-portal-scopes" disabled={!data.canEdit||!data.extendedScopesReady}>Save &amp; Update Portal Access</button>}</section><Outlet/></section>:suite&&selectedModule?<PaymentsSuitePanels key={selectedModule.id} d={suite} selected={selectedModule.id}/>:selected?.id==="UPAY_CHECKOUT"&&data.globalAllowed&&data.canEdit&&!upayBranchSettings?<UpayPaymentPanel onBranchSettings={()=>setUpayBranchSettings(true)}/>:selected?<section className="pg-detail" aria-label={selected.name+" configuration"} key={selected.id}>{selected.id==="UPAY_CHECKOUT"&&data.globalAllowed&&upayBranchSettings&&<button type="button" className="pg-sv-link" onClick={()=>setUpayBranchSettings(false)}>← Back to upay Payment Gateway</button>}{suite?.manage&&["nagad","NAGAD_CHECKOUT"].includes(merchantProvider)&&<NagadEgressPanel d={suite}/>}<div className="pg-workspace"><div className="pg-left"><section className="pg-panel"><h3>Gateway Information</h3><div className="pg-detail-head"><div className="pg-provider-identity"><PaymentProviderLogo provider={selected.id} src={data.paymentLogos?.[selected.id]} size={28}/><div><h2 style={{margin:0}}>{selected.name}</h2><small className="pg-vault">Vault: {data.credentialStorageReady?"Configured":"Unavailable"}</small>{suite&&data.canManageMfs&&["bkash","BKASH_PAYBILL"].includes(merchantProvider)&&<p><Link className="pg-sv-link" to={merchantProvider==="bkash"?"/payments/bkash-v2":"/payments/bkash-paybill-v14"}>{merchantProvider==="bkash"?"Tokenized Checkout V2 · Run Sandbox S-3 Tests":"PayBill v1.4 setup"} →</Link></p>}</div></div><div className="pg-logo-inline"><Form method="post" encType="multipart/form-data" className="pg-logo-form"><input type="hidden" name="intent" value="logo_upload"/><input type="hidden" name="provider" value={merchantProvider}/><label className="pg-upload">Upload Logo<input type="file" name="logo" accept="image/png,image/jpeg,image/webp,image/svg+xml" required disabled={!data.canEdit} onChange={e=>{if(e.currentTarget.files?.length)e.currentTarget.form?.requestSubmit();}}/></label></Form>{data.paymentLogos?.[merchantProvider]&&<Form method="post"><input type="hidden" name="intent" value="logo_remove"/><input type="hidden" name="provider" value={merchantProvider}/><button disabled={!data.canEdit}>Remove</button></Form>}</div></div><div className="pg-evidence"><span className="pg-badge">Verified: {drawerRows.map(m=>m.last_verification_at).filter(Boolean).sort().at(-1)||"Not Verified"}</span><span className="pg-badge">Callback: {drawerRows.map(m=>m.last_callback_at).filter(Boolean).sort().at(-1)||"Not Verified"}</span></div><div className="pg-mode-row"><div className="pg-env"><fieldset className="pg-radio"><legend>Environment</legend><label><input type="radio" checked={draftEnvironment==="sandbox"} onChange={()=>{setDraftEnvironment("sandbox");setDesiredEnabled(latestGlobal(merchantProvider,"sandbox")?.desiredEnabled===true);}} disabled={!data.canEdit}/>Sandbox</label><label><input type="radio" checked={draftEnvironment==="live"} onChange={()=>{setDraftEnvironment("live");setDesiredEnabled(latestGlobal(merchantProvider,"live")?.desiredEnabled===true);}} disabled={!data.canEdit}/>Live</label></fieldset></div>
 {gateway&&providers.includes(gateway)&&<div className="pg-settlement"><Form method="post" className="pg-mode-form">
      <input type="hidden" name="gateway" value={gateway}/>
      <fieldset className="pg-radio" key={gateway+":"+(row?.settlement_mode||"manual")}><legend className="pg-muted">Settlement mode</legend><label><input type="radio" name="settlement_mode" value="manual" defaultChecked={row?.settlement_mode!=="auto"} disabled={!data.canEdit}/>Manual</label><label><input type="radio" name="settlement_mode" value="auto" defaultChecked={row?.settlement_mode==="auto"} disabled={!data.canEdit}/>Auto</label></fieldset>
      <button type="submit" disabled={!data.canEdit}>{t("Save Mode")}</button>
     </Form>
</div>}
</div><small className="pg-mode-note">Environment profile · Actual provider verification required</small><h3 id="merchant-accounts" style={{marginTop:12}}>Credentials</h3><Form key={merchantProvider+":"+draftEnvironment+":"+(savedGlobal?.id??"new")+":"+(savedGlobal?.updatedAt??"")} id="payment-merchant-draft" method="post" onSubmit={!merchantBranch&&merchantProvider!=="bkash"?globalControls.submit:undefined} autoComplete="off" className="pg-field-grid"><input type="hidden" name="intent" value="merchant"/><input type="hidden" name="provider" value={merchantProvider}/><input type="hidden" name="environment" value={draftEnvironment}/><input type="hidden" name="global_id" value={savedGlobal?.id??""}/><input type="hidden" name="desired_enabled" value={desiredEnabled?"1":"0"}/>{!merchantBranch&&merchantProvider==="bkash"&&<input type="hidden" name="form_pause" value="1"/>}<label className="pg-full-field">Account Name<input name="account_name" defaultValue={savedGlobal?.accountName??""} required maxLength={100} autoComplete="off" style={{display:"block",width:"100%",padding:10}}/></label><label>Branch<select name="branch_id" required={!data.globalAllowed} value={merchantBranch} onChange={e=>{setMerchantBranch(e.target.value);setMerchantPop("");}} style={{display:"block",width:"100%",padding:10}}><option value="">{data.globalAllowed?"All Branches (Main / Global)":"Select Branch"}</option>{data.branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label><label>POP<select name="pop_id" disabled={!merchantBranch} value={scopePop} onChange={e=>setMerchantPop(e.target.value)} style={{display:"block",width:"100%",padding:10}}><option value="">Whole Branch</option>{data.pops.filter(p=>String(p.branch_id)===merchantBranch).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>{["BKASH_PAYBILL","NAGAD_PAYBILL"].includes(merchantProvider)&&<label className="pg-full-field">Verification Mode (draft)<select name="verification_mode" defaultValue="inquiry" style={{display:"block",width:"100%",padding:10}}><option value="callback">Mode A: Callback Token + ShortCode (authentication only)</option><option value="inquiry">Mode B: Provider Inquiry API</option></select><small>Independent verification required.</small></label>}{([{name:"merchant_id",label:"Merchant ID",required:true},{name:"api_base_url",label:"HTTPS API Base URL"},{name:"api_username",label:"API Username"},{name:"api_password",label:"API Password",secret:true},{name:"api_key",label:"API Key",secret:true},{name:"api_secret",label:"API Secret",secret:true},{name:"authorization_token",label:"Authorization Token",secret:true},{name:"credit_short_code",label:"Credit Short Code",secret:true}] as const).filter(field=>{
 const fields:Record<string,string[]>={bkash:["api_base_url","api_username","api_password","api_key","api_secret"],BKASH_PAYBILL:["api_key","authorization_token","credit_short_code"],NAGAD_PAYBILL:["api_key","authorization_token","credit_short_code"],nagad:["merchant_id","api_base_url"],UPAY_CHECKOUT:["merchant_id","api_base_url","api_key","api_secret"],sslcommerz:["merchant_id","api_base_url"],rocket:["merchant_id","api_base_url","api_key","api_password"],merchant_webhook:["merchant_id","api_base_url","authorization_token","api_key"]};
 if(["nagad","NAGAD_CHECKOUT"].includes(merchantProvider))return field.name==="merchant_id";
 return (fields[merchantProvider]||[]).includes(field.name)||["api_username","api_password","api_key","api_secret"].includes(field.name);
 }).map(field=><label key={field.name} className={field.name==="api_base_url"?"pg-full-field":undefined}>{(["BKASH_PAYBILL","NAGAD_PAYBILL"].includes(merchantProvider)?({api_key:"API Key / Username",authorization_token:"Authorization Token / Password",credit_short_code:"Prefix / Short Code"} as Record<string,string>)[field.name]:merchantProvider==="bkash"?({api_key:"App Key",api_secret:"App Secret",api_username:"Username",api_password:"Password"} as Record<string,string>)[field.name]:merchantProvider==="sslcommerz"&&field.name==="merchant_id"?"Store ID":undefined)||field.label}<FieldPresence profile={savedGlobal} name={field.name}/><input name={field.name} type={"secret" in field&&field.secret?"password":"text"} required={!savedGlobal&&"required" in field&&field.required&&!(merchantProvider==="bkash"&&!merchantBranch&&field.name==="merchant_id")} maxLength={field.name==="api_base_url"?1000:field.name==="merchant_id"?150:4096} autoComplete={field.name==="api_username"||"secret" in field&&field.secret?"new-password":"off"} spellCheck={false} autoCapitalize="none" style={{display:"block",width:"100%",padding:10}}/></label>)}{merchantProvider==="nagad"||merchantProvider==="NAGAD_CHECKOUT"?<><label>Merchant Number (optional)<FieldPresence profile={savedGlobal} name="merchant_number"/><input name="merchant_number" inputMode="numeric" maxLength={11} autoComplete="off"/></label><label className="pg-full-field">API endpoint<input readOnly value={NAGAD_BASE[draftEnvironment as NagadMode]}/></label><label className="pg-full-field">Merchant Private Key (RSA PEM)<FieldPresence profile={savedGlobal} name="merchant_private_key"/><textarea name="merchant_private_key" rows={3} maxLength={8192} autoComplete="off" spellCheck={false} placeholder="Paste RSA private key" style={{WebkitTextSecurity:"disc"} as import("react").CSSProperties}/></label><label className="pg-full-field">Nagad Gateway Public Key (RSA PEM)<FieldPresence profile={savedGlobal} name="gateway_public_key"/><textarea name="gateway_public_key" rows={3} maxLength={8192} autoComplete="off" spellCheck={false} placeholder="Paste gateway RSA public key"/></label></>:null}{merchantProvider==="sslcommerz"||merchantProvider==="SSL_COMMERZ_PAYBILL"?<label>Store Password<FieldPresence profile={savedGlobal} name="store_password"/><input name="store_password" type="password" autoComplete="new-password" style={{display:"block",width:"100%",padding:10}}/></label>:null}{merchantProvider==="bkash"?<small className="pg-muted">Provider verification required.</small>:null}<label className="pg-full-field">Webhook URL<FieldPresence profile={savedGlobal} name="webhook_url"/><input name="webhook_url" type="url" autoComplete="off" placeholder="https://…"/></label>{savedGlobal&&<p className="pg-full-field pg-muted">Saved profile · leave secret fields empty to retain existing values. New values replace only the fields you enter.</p>}<button type="submit" hidden={!["nagad","NAGAD_CHECKOUT"].includes(merchantProvider)} disabled={!data.canEdit||(!merchantBranch&&!data.globalReady)}>Save Encrypted Profile</button></Form>{!merchantBranch&&data.globalAllowed&&<div className="pg-panel pg-sv-stack"><span style={{color:savedGlobal?.connection?.status==="connected"?"#15803d":"#b91c1c",fontWeight:700}}>{providerStatus(savedGlobal?.configured,savedGlobal?.connection?.status==="connected")}</span><small>{savedGlobal?.connection?.checkedAt?"Last checked: "+new Date(savedGlobal.connection.checkedAt).toLocaleString():"Not checked yet"}</small><small>{savedGlobal?.connection?.detail??(savedGlobal?"Configuration saved — provider connection pending":"আগে Credentials দিন")}</small><small>Active environment: {data.globalModes?.[merchantProvider]??"Not selected"} · Editing: {draftEnvironment}</small>{["nagad","NAGAD_CHECKOUT"].includes(merchantProvider)&&<small>Live checkout requires a verified branch merchant with the same credentials, Customer Portal access and Auto Settlement. Sandbox Test Connection initializes a test order only.</small>}{globalControls.controls(data.canEdit)}{["sslcommerz","rocket","NAGAD_PAYBILL","merchant_webhook"].includes(merchantProvider)&&<UniformPaymentTestPanel key={merchantProvider+":"+draftEnvironment+":"+savedGlobal?.id+":"+savedGlobal?.updatedAt} provider={merchantProvider} profileId={savedGlobal?.id} environment={draftEnvironment} canEdit={data.canEdit}/>}</div>}<details className="pg-advanced"><summary>Saved merchant accounts ({drawerRows.length})</summary><div className="pg-advanced-body">{drawerRows.map(m=><div key={m.id} style={{fontSize:13,borderBottom:"1px solid #e2e8f0",padding:8}}><p>{m.account_name} — {m.provider} — {m.environment} — {m.status} (Branch {m.branch_id}{m.pop_id?", POP "+m.pop_id:""})</p></div>)}</div></details>{data.globalAllowed&&<details className="pg-advanced"><summary>Global merchant profiles ({data.globalDrafts.filter(m=>matchesProvider(m.provider,merchantProvider)).length})</summary><div className="pg-advanced-body">{data.globalDrafts.filter(m=>matchesProvider(m.provider,merchantProvider)).map(m=><p key={m.id}>{m.accountName} · {m.environment} · Encrypted profile · All Branches</p>)}<small>Global profiles do not authorize settlement. bKash V2 Sandbox uses its dedicated credential vault.</small></div></details>}</section> {LEGACY_PAYBILL_PATHS[merchantProvider]&&<details className="pg-advanced"><summary>PayBill callback URLs</summary><div className="pg-advanced-body">{LEGACY_PAYBILL_PATHS[merchantProvider].map(p=><div key={p}><code>{data.callbackOrigin+p}</code><button type="button" onClick={()=>void copy(data.callbackOrigin+p)}>Copy</button></div>)}<small>Verify tenant payment domain before registration.</small>{copyNotice&&<p role="status">{copyNotice}</p>}</div></details>}
</div><div className="pg-right"><section className="pg-panel pg-validity-card"><h3>Payment Enabling/Disabling Status</h3><fieldset className="pg-radio"><legend>Gateway Status</legend><label><input type="radio" checked={desiredEnabled} onChange={()=>setDesiredEnabled(true)} disabled={!data.canEdit}/>ON · Payment Enabled</label><label><input type="radio" checked={!desiredEnabled} onChange={()=>setDesiredEnabled(false)} disabled={!data.canEdit}/>OFF · Payment Disabled</label></fieldset><p className="pg-muted">Saved enable preference. Actual checkout / settlement starts only after provider verification.</p></section><section className="pg-panel pg-validity-card"><h3>Activation and Expiry Date</h3>{portalAccount&&<Form method="post" action="/payments" id="payment-merchant-validity"><input type="hidden" name="intent" value="merchant_validity"/><input type="hidden" name="merchant_account_id" value={portalAccount.id}/></Form>}<div className="pg-validity-grid" key={merchantProvider+":"+draftEnvironment+":"+(portalAccount?.id??savedGlobal?.id??merchantBranch)+":"+validityDisplay.activationAtMs+":"+validityDisplay.expiryAtMs}><label>Activation date (UTC)<input type="date" name="activation_date" form={portalAccount?"payment-merchant-validity":"payment-merchant-draft"} defaultValue={dateValue(validityDisplay.activationAtMs)} disabled={!data.canEdit}/></label><label>Expiry date (exclusive UTC)<input type="date" name="expiry_date" form={portalAccount?"payment-merchant-validity":"payment-merchant-draft"} defaultValue={dateValue(validityDisplay.expiryAtMs)} disabled={!data.canEdit}/></label></div>{portalAccount&&<button type="submit" form="payment-merchant-validity" disabled={!data.canEdit}>Save validity dates</button>}<small className="pg-badge pg-validity-note">{portalAccount||merchantBranch?"Merchant verification is separate":"Global validity metadata; verified branch validity controls settlement"}</small></section></div><section className="pg-panel pg-applicable-card"><h3>Payment Gateway Applicable For · কারা পেমেন্ট করতে পারবেন</h3><p className="pg-muted">Select a saved merchant, choose portals and save access. এই নির্বাচন দিয়ে Live checkout চালু হয় না।</p><label className="pg-account-select">Merchant account<select value={portalAccount?String(portalAccount.id):""} onChange={e=>setPortalAccountChoice(e.target.value)}><option value="">Select saved merchant · মার্চেন্ট বাছুন</option>{drawerRows.map(m=><option value={m.id} key={m.id}>{m.account_name} · {m.environment} · {m.status}</option>)}</select></label><ApplicablePortals key={merchantProvider+":"+portalBranch+":"+portalPop+":"+(portalAccount?.id??"new")+":"+JSON.stringify(portalRows)} rows={portalRows} options={portalOptions} branches={data.branches} resellers={portalPop?[]:data.resellers||[]} accountId={portalAccount?.id??null} canEdit={data.canEdit} ready={data.extendedScopesReady&&!!(portalAccount||merchantBranch)}/>{suite&&<ChannelAccessDialog d={suite} channel={selected?.category==="PayBill"?"paybill":selected?.category==="Webhook"?"webhook":"checkout"}/>}</section>   <details className="pg-advanced"><summary>Provider visibility (required)</summary><div className="pg-advanced-body">
 <div className="pg-visibility"><div className="pg-radio">{(["customer","pop","reseller","admin"] as const).map(portal=>{const enabled=data.scopes.find(x=>x.provider===merchantProvider&&String(x.branch_id)===scopeBranch&&(x.pop_id===null?"":String(x.pop_id))===scopePop&&x.portal===portal)?.enabled===1;return <Form key={merchantProvider+scopeBranch+scopePop+portal+enabled} method="post"><input type="hidden" name="intent" value="scope"/><input type="hidden" name="provider" value={merchantProvider}/><input type="hidden" name="branch_id" value={scopeBranch}/><input type="hidden" name="pop_id" value={scopePop}/><input type="hidden" name="portal" value={portal}/><label><input type="checkbox" name="enabled" value="1" defaultChecked={enabled} disabled={!data.canEdit||!scopeBranch} onChange={e=>e.currentTarget.form?.requestSubmit()}/>{portal==="customer"?"Customer Portal":portal==="pop"?"POP Portal":portal==="reseller"?"Reseller Portal":"Admin Portal"}</label></Form>})}</div></div></div></details><footer className="pg-actions">{!drawerRows.length&&<p className="pg-muted pg-footer-hint">Save encrypted draft first.</p>}<button type="button" onClick={()=>setAccountPopup("reveal")} disabled={!data.canEdit||!drawerRows.length}>Reveal Keys</button><button type="button" onClick={()=>setAccountPopup("test")} disabled={!data.canEdit||!drawerRows.length}>Test Connection</button>{data.canEdit&&(portalAccount?!data.extendedScopesReady:!data.credentialStorageReady)&&<p className="pg-muted pg-footer-hint" role="status">{portalAccount?"Scope storage is not ready. Existing settings are preserved.":"Encrypted credential storage is not ready. Configure the vault before saving."}</p>}<button className="pg-primary" type="submit" form={portalAccount?"payment-portal-scopes":"payment-merchant-draft"} disabled={!data.canEdit||(portalAccount?!data.extendedScopesReady:(!data.credentialStorageReady||(!merchantBranch&&!data.globalReady)))}>{!merchantBranch&&merchantProvider==="bkash"&&!portalAccount?"Save & Update (pause checkout if changed)":portalAccount?"Save portal access · অনুমতি সেভ করুন":"Save & Update"}</button></footer></div> {accountPopup&&<dialog className="pg-scope-dialog" ref={accountDialogRef} aria-label={accountPopup==="reveal"?"Reveal masked keys":"Test connection"} onCancel={e=>{e.preventDefault();setAccountPopup(null);}}><h3>{accountPopup==="reveal"?"Reveal masked keys":"Test connection"}</h3><label>Saved merchant account<select value={current?String(current.id):""} onChange={e=>setSelectedAccount(e.target.value)}><option value="">Select account</option>{drawerRows.map(m=><option key={m.id} value={m.id}>{m.account_name} · {m.environment} · {m.branch_id}/{m.pop_id??"All"}</option>)}</select></label>{current&&<Form key={accountPopup+current.id} method="post"><input type="hidden" name="intent" value={accountPopup==="reveal"?"merchant_reveal":"merchant_check"}/><input type="hidden" name="merchant_account_id" value={current.id}/>{accountPopup==="reveal"&&<label>Admin password<input name="admin_password" type="password" required maxLength={256} autoComplete="current-password"/></label>}<button type="submit" disabled={!data.canEdit||accountPopup==="test"&&current.status==="disabled"}>{accountPopup==="reveal"?"Verify password":"Run connection test"}</button></Form>}<small>Local readiness is not remote verification. Full secrets remain server-only.</small>{actionData?.message&&<p role="status">{actionData.message}</p>}{actionData?.error&&<p role="alert">{actionData.error}</p>}{actionData?.masked&&accountPopup==="reveal"&&<section className="pg-masked" aria-label="Masked credentials">{Object.entries(actionData.masked).map(([k,v])=><p key={k}>{k}: {v}</p>)}</section>}<div className="pg-scope-tools"><button type="button" onClick={()=>setAccountPopup(null)}>Close</button></div></dialog>}
{data.globalAllowed&&data.canEdit&&["nagad","NAGAD_CHECKOUT"].includes(merchantProvider)&&<NagadSandboxRunner/>}
</section>:<section className="pg-card"><h2>Select a gateway</h2><p>Choose an allowed provider from the list to configure it.</p></section>}</div></>}
 </main>;
}
