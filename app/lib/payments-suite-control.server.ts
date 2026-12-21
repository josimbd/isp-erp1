import {getStaffSession,hasPermission,isSameOrigin,digestHex,type StaffSession} from "./auth.server";
import {canViewPaymentSettings,paymentBranchScope,canManageMfs} from "./payment-settings-access.server";
import {paymentPortalTenant,readPaymentPolicy,permitsGateway,permitsFeature} from "./payment-tenant-policy.server";
import {encryptMerchant,decryptMerchant} from "./payment-merchant-vault.server";
import {legacyOptions,legacyKey,selectedLegacy,proxyOptions,routingMerchantReady,proxyAllowed,tunnelProxyAllowed,backupImage,suiteSettings,minorAmount,defaults,type SuiteEnv} from "./payments-suite-policy.server";

export type ProxyRow={node_id:string;name:string;origin:string;enabled:number;heartbeat_ms:number|null;exit_ip:string|null;latency_ms:number|null;last_error:string|null;total_hits:number;success_hits:number;failed_hits:number};
type ProxySecret=ProxyRow&{secret_cipher:string;secret_iv:string};
type ScopeRow={kind:"branch"|"pop"|"reseller";id:number;name:string;branch_id:number|null;pop_mode:string|null;enabled:number;paybill:number;checkout:number;webhook:number;expired:number};
export const jsonHeaders={"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"};
const fail=(m:string,status=400):never=>{throw new Response(m,{status,headers:jsonHeaders})};
export function randomToken(){return Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,"0")).join("");}
function rootKey(e:SuiteEnv){const k=e.PAYMENT_CREDENTIAL_ENCRYPTION_KEY;if(!k||! /^[a-f0-9]{64}$/i.test(k))return fail("Payment credential vault unavailable",503);return k;}
export function secretScope(t:string,id:string){return ["payments-suite",0,null,"live",t+":"+id] as const;}
export async function seal(e:SuiteEnv,t:string,id:string,token:string){return encryptMerchant({token},rootKey(e),secretScope(t,id));}
export async function openSecret(e:SuiteEnv,t:string,id:string,cipher:string,iv:string){return (await decryptMerchant({provider:"payments-suite",branch_id:0,pop_id:null,environment:"live",account_name:t+":"+id,encrypted_credentials:cipher,encryption_iv:iv},rootKey(e))).token;}
export async function access(e:SuiteEnv,r:Request,write=false){
 const a=await getStaffSession(e,r,false,{throwOnError:true});if(!a||!canViewPaymentSettings(a))return fail("Payment permission required",403);
 const tenant=paymentPortalTenant(e);if(!tenant)return fail("Tenant unavailable",403);
 const assigned=await paymentBranchScope(e,a),policy=await readPaymentPolicy(e);
 const manage=canManageMfs(a,tenant,assigned===null,policy);
 const edit=hasPermission(a,"payment.configure")&&hasPermission(a,"payments.settlement.settings")&&["admin","super_admin"].includes(a.role)&&permitsFeature(policy,"configure_credentials");
 if(write&&(!edit||!isSameOrigin(r)))return fail("Payment configuration permission required",403);
 return {a,tenant,assigned,manage,edit,policy};
}
const scopeSql=`SELECT 'branch' AS kind,id,name,id AS branch_id,NULL AS pop_mode FROM branches WHERE archived_at IS NULL
 UNION ALL SELECT 'pop',id,name,branch_id,pop_mode FROM pops WHERE archived_at IS NULL
 UNION ALL SELECT 'reseller',id,name,NULL,NULL FROM bw_resellers`;
export async function scopes(e:SuiteEnv,t:string,assigned:Awaited<ReturnType<typeof paymentBranchScope>>){
 const items=(await e.DB.prepare(`SELECT s.*,COALESCE(p.enabled,0) AS enabled,COALESCE(p.paybill,0) AS paybill,COALESCE(p.checkout,0) AS checkout,COALESCE(p.webhook,0) AS webhook,COALESCE(p.expired,0) AS expired FROM (${scopeSql}) s LEFT JOIN payment_suite_access p ON p.tenant_id=? AND p.scope_kind=s.kind AND p.scope_id=s.id ORDER BY s.kind,s.name,s.id`).bind(t).all<ScopeRow>()).results;
 return items.filter(s=>assigned===null||s.branch_id!==null&&assigned.some(a=>a.branch_id===s.branch_id&&(a.pop_id===null||s.kind==="pop"&&a.pop_id===s.id)));
}
export function statusOf(p:ProxyRow,now=Date.now()){
 if(!p.enabled)return {online:false,reason:"Disabled"};
 if(!p.heartbeat_ms||now-p.heartbeat_ms>120000)return {online:false,reason:"Heartbeat missed >2 min"};
 if(p.last_error)return {online:false,reason:p.last_error};
 return {online:true,reason:"Heartbeat current"};
}
export async function suiteDashboard(e:SuiteEnv,r:Request){
 const ctx=await access(e,r),s=await suiteSettings(e);
 const ready=s!==null;
 const rows=ready?await scopes(e,ctx.tenant,ctx.assigned):[];
 const proxies=ready&&ctx.manage?(await e.DB.prepare("SELECT node_id,name,origin,enabled,heartbeat_ms,exit_ip,latency_ms,last_error,total_hits,success_hits,failed_hits FROM payment_suite_proxies WHERE tenant_id=? ORDER BY name,node_id").bind(ctx.tenant).all<ProxyRow>()).results:[];
 const queue=ready&&ctx.manage?(await e.DB.prepare("SELECT trx_id,merchant_id,customer_code,customer_id,invoice_id,amount_minor,status,detail,updated_ms FROM payment_suite_webhook_queue WHERE tenant_id=? ORDER BY updated_ms DESC LIMIT 100").bind(ctx.tenant).all<{trx_id:string;merchant_id:number;customer_code:string;customer_id:number;invoice_id:number;amount_minor:number;status:string;detail:string;updated_ms:number}>()).results:[];
 const routing=ready&&ctx.manage?(await e.DB.prepare("SELECT trx_ref,destination,state,updated_ms FROM paybill_routing_log WHERE tenant_id=? ORDER BY updated_ms DESC LIMIT 50").bind(ctx.tenant).all<{trx_ref:string;destination:string;state:string;updated_ms:number}>()).results:[];
 const biz=(await e.DB.prepare("SELECT id,provider,account_name,branch_id,pop_id,environment,status,activation_at_ms,expiry_at_ms FROM payment_merchant_accounts ORDER BY id DESC LIMIT 100").all<{id:number;provider:string;account_name:string;branch_id:number;pop_id:number|null;environment:string;status:string;activation_at_ms:number|null;expiry_at_ms:number|null}>()).results;
 const allMerchants=biz.filter(m=>permitsGateway(ctx.policy,m.provider)&&(ctx.assigned===null||ctx.assigned.some(x=>x.branch_id===m.branch_id&&(x.pop_id===null||x.pop_id===m.pop_id))));
 const merchants=allMerchants.filter(m=>m.status==="verified"&&m.activation_at_ms!==null&&m.activation_at_ms<=Date.now()&&(m.expiry_at_ms===null||m.expiry_at_ms>Date.now()));
 const nagadEgress=ctx.manage?await (await import("./nagad-proxy.server")).nagadPool(e,ctx.tenant):[];
 const {webhook_secret_cipher,webhook_secret_iv,...safe}=s??defaults;
 return {nagadEgress,ready,manage:ctx.manage,edit:ctx.edit,settings:safe,scopes:rows,proxies:proxies.map(p=>({...p,...statusOf(p),legacyCompatible:proxyAllowed(e,p.origin)})),queue,routing,merchants,webhookSecretReady:!!webhook_secret_cipher&&!!webhook_secret_iv,verifierReady:!!e.PAYMENT_SUITE_MERCHANT_VERIFIER,searchReviewReady:ctx.manage&&await (await import("./payments-suite-webhook.server")).searchReviewAvailable(e,ctx.tenant),legacyOrigin:ctx.manage?await selectedLegacy(e,ctx.tenant):null,legacyOptions:ctx.manage?legacyOptions(e):[],backupImage:ctx.manage?backupImage(e):null,proxyOptions:ctx.manage?[...new Set([...proxyOptions(e),...await (await import("./payment-gateway-relay.server")).relayApprovedOrigins(e,ctx.tenant)])]:[],routingReady:ctx.manage&&permitsFeature(ctx.policy,"live_mode")&&permitsGateway(ctx.policy,"BKASH_PAYBILL")&&await routingMerchantReady(e),excludedMerchants:allMerchants.length-merchants.length,origin:new URL(r.url).origin,gateways:{bkash:permitsGateway(ctx.policy,"BKASH_TOKENIZED_CHECKOUT"),paybill:permitsGateway(ctx.policy,"BKASH_PAYBILL"),nagad:permitsGateway(ctx.policy,"nagad"),ssl:permitsGateway(ctx.policy,"sslcommerz")}};
}
export async function audit(e:SuiteEnv,a:StaffSession,entity:string,id:string,info:unknown){
 await e.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.suite.updated','payments',?,?,?)").bind(a.staffId,entity,id,JSON.stringify(info)).run();
}
export async function mutateSuite(e:SuiteEnv,r:Request){
 const ctx=await access(e,r,true),t=ctx.tenant;
 if(!await suiteSettings(e))return fail("Payments migration required",503);
 if(Number(r.headers.get("content-length")||0)>32768)return fail("Payload too large",413);
 const f=await r.formData(),intent=String(f.get("intent")),flag=(name:string)=>f.get(name)==="on"?1:0;
 const text=(name:string)=>String(f.get(name)??"").trim();
 const db=e.DB;let note="Saved";let install:string|undefined;let ok=true;
 if(intent==="scope"){
  const id=Number(f.get("scope_id")),kind=text("scope_kind");
  if(!Number.isSafeInteger(id)||id<1||!(await scopes(e,t,ctx.assigned)).some(s=>s.id===id&&s.kind===kind))return fail("Scope unavailable",403);
  const values=["enabled","paybill","checkout","webhook","expired"].map(flag);
  await db.prepare("INSERT INTO payment_suite_access(tenant_id,scope_kind,scope_id,enabled,paybill,checkout,webhook,expired) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(tenant_id,scope_kind,scope_id) DO UPDATE SET enabled=excluded.enabled,paybill=excluded.paybill,checkout=excluded.checkout,webhook=excluded.webhook,expired=excluded.expired").bind(t,kind,id,...values).run();
  await audit(e,ctx.a,"payment_suite_scope",kind+":"+id,{values});
 }else{
  if(!ctx.manage)return fail("Installation-wide payment administrator required",403);
  await db.prepare("INSERT OR IGNORE INTO payment_suite_settings(tenant_id) VALUES(?)").bind(t).run();
  if(intent==="routing"){
   const old=await selectedLegacy(e,t),requested=text("legacy_origin")||old;
   if(requested&&!legacyOptions(e).includes(requested))return fail("Choose a deployment-approved HTTPS origin",400);
   if(flag("routing")&&(!requested||!permitsFeature(ctx.policy,"live_mode")||!permitsGateway(ctx.policy,"BKASH_PAYBILL")||!await routingMerchantReady(e)))return fail("An approved origin and verified, currently valid Live PayBill merchant are required",409);
   if(requested&&requested!==old){
    if((await suiteSettings(e))?.routing_enabled||await db.prepare("SELECT 1 FROM payment_suite_proxies WHERE tenant_id=? UNION ALL SELECT 1 FROM paybill_routing_log WHERE tenant_id=? AND destination='legacy' LIMIT 1").bind(t,t).first())return fail("Origin change requires review of existing proxy or legacy payment history",409);
    await db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now')").bind(legacyKey(t),requested).run();
   }
   await db.prepare("UPDATE payment_suite_settings SET routing_enabled=?,updated_at_ms=? WHERE tenant_id=?").bind(flag("routing"),Date.now(),t).run();
  }else if(intent==="scope_master"){
   await db.prepare("UPDATE payment_suite_settings SET scope_enabled=?,updated_at_ms=? WHERE tenant_id=?").bind(flag("scope_enabled"),Date.now(),t).run();
  }else if(intent==="expired"){
   const min=minorAmount(text("min")),max=minorAmount(text("max")),notice=text("notice");
   if(min===null||max===null||min>max||notice.length>1000)return fail("Invalid amount limits or notice");
   await db.prepare("UPDATE payment_suite_settings SET expired_enabled=?,partial_enabled=?,min_minor=?,max_minor=?,notice=?,updated_at_ms=? WHERE tenant_id=?").bind(flag("expired"),flag("partial"),min,max,notice,Date.now(),t).run();
  }else if(intent==="nagad_egress"){
   if(!permitsGateway(ctx.policy,"NAGAD_CHECKOUT"))return fail("Nagad configuration denied",403);
   const {parseNagadPool,nagadPoolKey}=await import("./nagad-proxy.server");
   const ips=parseNagadPool(text("ips"));
   await db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now')").bind(nagadPoolKey(t),ips.join("\n")).run();
   note="Nagad IPv4 pool saved; run Test Connection to verify live egress";
  }else if(intent==="webhook"){
   const mode=text("mode"),secret=text("secret");
   if(!["auto","manual"].includes(mode)||secret&&secret.length<32||secret.length>256)return fail("Invalid mode or minimum 32-character secret");
   if(secret){const box=await seal(e,t,"webhook",secret);await db.prepare("UPDATE payment_suite_settings SET webhook_secret_cipher=?,webhook_secret_iv=? WHERE tenant_id=?").bind(box.encrypted_credentials,box.encryption_iv,t).run();}
   const settings=await suiteSettings(e);
   if(flag("webhook")&&(!settings?.webhook_secret_cipher||(!e.PAYMENT_SUITE_MERCHANT_VERIFIER&&(mode!=="manual"||!await (await import("./payments-suite-webhook.server")).searchReviewAvailable(e,t)))||!permitsFeature(ctx.policy,"paybill_webhook")))return fail("Signing secret and Manual Review Search or independent verifier required",409);
   await db.prepare("UPDATE payment_suite_settings SET webhook_enabled=?,webhook_mode=?,updated_at_ms=? WHERE tenant_id=?").bind(flag("webhook"),mode,Date.now(),t).run();
  }else if(intent==="webhook_ping"){
   const {testWebhookPing}=await import("./payments-suite-webhook.server");
   note=await testWebhookPing(e,t);
  }else if(intent==="proxy_add"){
   const name=text("name"),origin=text("origin");if(!name||name.length>80||!await (await import("./payment-gateway-relay.server")).relayNodeAllowed(e,t,origin)||!await selectedLegacy(e,t))return fail("Choose an approved proxy origin and configured legacy portal",400);
   if(await db.prepare("SELECT 1 FROM payment_suite_proxies WHERE tenant_id=? AND origin=?").bind(t,origin).first())return fail("This origin already has a proxy; use its installer renewal",409);
   if(tunnelProxyAllowed(e,origin)&&(!backupImage(e)||!e.PAYMENT_SUITE_BACKUP_TUNNEL_TOKEN))return fail("Dedicated backup image or tunnel is not configured",503);
   const id=crypto.randomUUID(),secret=randomToken(),enroll=randomToken(),box=await seal(e,t,id,secret);
   await db.prepare("INSERT INTO payment_suite_proxies(tenant_id,node_id,name,origin,enabled,secret_cipher,secret_iv,enrollment_hash,enrollment_until) VALUES(?,?,?,?,1,?,?,?,?)").bind(t,id,name,origin,box.encrypted_credentials,box.encryption_iv,await digestHex(enroll),Date.now()+600000).run();
   install=new URL("/api/proxy-installer/"+id+"?token="+enroll+(tunnelProxyAllowed(e,origin)?"&format=container":""),r.url).href;note="Proxy saved, installer expires in 10 minutes";
  }else if(intent==="proxy_reinstall"||intent==="proxy_nagad_upgrade"){
   const id=text("node_id"),p=await db.prepare("SELECT origin,enabled FROM payment_suite_proxies WHERE tenant_id=? AND node_id=?").bind(t,id).first<{origin:string;enabled:number}>();
   if(!p?.enabled||!await (await import("./payment-gateway-relay.server")).relayNodeAllowed(e,t,p.origin)||!await selectedLegacy(e,t))return fail("Enabled approved proxy required",409);
   if(tunnelProxyAllowed(e,p.origin)&&(!backupImage(e)||!e.PAYMENT_SUITE_BACKUP_TUNNEL_TOKEN))return fail("Dedicated backup image or tunnel is not configured",503);
   if(intent==="proxy_nagad_upgrade"&&(!proxyAllowed(e,p.origin)||tunnelProxyAllowed(e,p.origin)))return fail("Nagad Ubuntu upgrade requires a source-bound Ubuntu proxy",409);
   const enroll=randomToken();
   await db.prepare("UPDATE payment_suite_proxies SET enrollment_hash=?,enrollment_until=? WHERE tenant_id=? AND node_id=?").bind(await digestHex(enroll),Date.now()+600000,t,id).run();
   install=new URL("/api/proxy-installer/"+id+"?token="+enroll+(intent==="proxy_nagad_upgrade"?"&format=nagad-upgrade":tunnelProxyAllowed(e,p.origin)?"&format=container":""),r.url).href;note="New single-use installer expires in 10 minutes";
  }else if(intent==="proxy_rename"){
   const name=text("name"),id=text("node_id");if(!name||name.length>80)return fail("Valid proxy name required");
   await db.prepare("UPDATE payment_suite_proxies SET name=? WHERE tenant_id=? AND node_id=?").bind(name,t,id).run();
  }else if(intent==="proxy_switch"){
   await db.prepare("UPDATE payment_suite_proxies SET enabled=? WHERE tenant_id=? AND node_id=?").bind(flag("enabled"),t,text("node_id")).run();
  }else if(intent==="proxy_route"){
   const primary=text("primary")||null,secondary=text("secondary")||null;
   if(primary&&primary===secondary)return fail("Choose different proxies");
   for(const id of [primary,secondary])if(id){const p=await db.prepare("SELECT origin FROM payment_suite_proxies WHERE tenant_id=? AND node_id=? AND enabled=1").bind(t,id).first<{origin:string}>();if(!p||!proxyAllowed(e,p.origin))return fail("Enabled legacy-compatible proxy required");}
   await db.prepare("UPDATE payment_suite_settings SET primary_proxy=?,secondary_proxy=?,failover_enabled=?,updated_at_ms=? WHERE tenant_id=?").bind(primary,secondary,flag("failover"),Date.now(),t).run();
  }else if(intent==="proxy_test"){
   const p=await db.prepare("SELECT * FROM payment_suite_proxies WHERE tenant_id=? AND node_id=? AND enabled=1").bind(t,text("node_id")).first<ProxySecret>();
   if(!p||!await (await import("./payment-gateway-relay.server")).relayNodeAllowed(e,t,p.origin))return fail("Enabled, approved proxy required",409);
   const started=Date.now();let error:string|null=null;
   try{
    const result=await fetch(p.origin+"/health",{headers:{Authorization:"Bearer "+await openSecret(e,t,p.node_id,p.secret_cipher,p.secret_iv)},redirect:"manual",signal:AbortSignal.timeout(5000)});
    if(result.status>=300&&result.status<400)error="HTTP "+result.status+" Redirect rejected";
    else if(!result.ok)error=result.status===401||result.status===403?"401/403 Invalid Token":result.status+" "+(result.status===502?"Bad Gateway":"HTTP failure");
    else error=null; // A fresh successful check clears any stale connection error.
    await result.body?.cancel();
   }
   catch{error=Date.now()-started>=4900?"Connection Timeout >5s":"Connection/TLS failure";}
   await db.prepare("UPDATE payment_suite_proxies SET latency_ms=?,last_error=? WHERE tenant_id=? AND node_id=?").bind(Date.now()-started,error,t,p.node_id).run();
   note=error??"Connection verified";ok=!error;
  }else if(intent==="webhook_approve"){
   if(!hasPermission(ctx.a,"payment.approve_settlement")||!permitsFeature(ctx.policy,"manual_approval"))return fail("Settlement approval permission required",403);
   const {approveWebhook}=await import("./payments-suite-webhook.server");
   const code=text("customer_code"),invoice=Number(text("invoice_id")||0);
   if(code.length>64||!Number.isSafeInteger(invoice)||invoice<0||(!code&&invoice))return fail("Valid Customer Code and optional invoice required");
   note=await approveWebhook(e,t,text("trx"),ctx.a.staffId,code?{code,invoice}:undefined);
  }else return fail("Unknown operation");
  await audit(e,ctx.a,"payment_suite",intent,{saved:true});
 }
 return {ok,note,install};
}
