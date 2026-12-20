import {getStaffSession,hasPermission,isSameOrigin} from "./auth.server";
import {paymentBranchScope} from "./payment-settings-access.server";
import {paymentPortalTenant,permitsFeature,permitsGateway,readPaymentPolicy} from "./payment-tenant-policy.server";
import {encryptMerchant,decryptMerchant} from "./payment-merchant-vault.server";
import {openSecret} from "./payments-suite-control.server";
import {suiteSettings,proxyAllowed,minorAmount,type SuiteEnv} from "./payments-suite-policy.server";
import {nagadChallenge,normalizeNagadKey,sealNagad,openNagad} from "./nagad-sandbox-crypto.server";
const headers={"Cache-Control":"private, no-store"};
const scope=(t:string)=>["nagad-sandbox",0,null,"sandbox",t] as const;
const officialOrigin="http://sandbox.mynagad.com:10080"; // Provider-issued sandbox-only security allowlist, never used for production.
type Profile={encrypted_credentials:string;encryption_iv:string;updated_at_ms:number};
type Credentials={merchantId:string;merchantPrivateKey:string;gatewayPublicKey:string;apiOrigin:string;apiVersion:string};
type Order={order_id:string;merchant_id:string;amount_minor:number;status:string;payment_ref:string|null;checkout_url:string|null;profile_updated_at_ms:number;created_at_ms:number};
type Proxy={node_id:string;origin:string;enabled:number;secret_cipher:string;secret_iv:string;heartbeat_ms:number|null;last_error:string|null};
const reply=(body:unknown,status=200)=>Response.json(body,{status,headers});
const fail=(message:string,status=400):never=>{throw reply({ok:false,error:message},status);};
const getProfile=(e:SuiteEnv,t:string)=>e.DB.prepare("SELECT * FROM nagad_sandbox_profiles WHERE tenant_id=?").bind(t).first<Profile>();
const getOrder=(e:SuiteEnv,t:string,id:string)=>e.DB.prepare("SELECT * FROM nagad_sandbox_orders WHERE tenant_id=? AND order_id=?").bind(t,id).first<Order>();
function root(e:SuiteEnv){const k=e.PAYMENT_CREDENTIAL_ENCRYPTION_KEY;if(!k||!/^[0-9a-f]{64}$/i.test(k))return fail("Payment credential vault unavailable",503);return k;}
async function admin(e:SuiteEnv,r:Request){
 const t=paymentPortalTenant(e),s=await getStaffSession(e,r),policy=await readPaymentPolicy(e);
 if(!t||!s||!["admin","super_admin"].includes(s.role)||!hasPermission(s,"payment.configure")||!hasPermission(s,"payments.settlement.settings")||await paymentBranchScope(e,s)!==null||!permitsFeature(policy,"configure_credentials")||!permitsGateway(policy,"nagad"))return fail("Installation-wide payment administrator required",403);
 return {t,s};
}
async function creds(e:SuiteEnv,t:string,p:Profile){
 const c=await decryptMerchant({provider:"nagad-sandbox",branch_id:0,pop_id:null,environment:"sandbox",account_name:t,...p},root(e)) as Credentials;
 if(c.apiOrigin!==officialOrigin||!/^\d{15}$/.test(c.merchantId)||!/^v-\d+\.\d+\.\d+$/.test(c.apiVersion))return fail("Sandbox profile invalid",409);return c;
}
async function chooseProxy(e:SuiteEnv,t:string){
 const settings=await suiteSettings(e);if(!settings)return fail("Proxy settings unavailable",503);
 for(const id of [settings.primary_proxy,settings.failover_enabled?settings.secondary_proxy:null]){
  if(!id)continue;
  const p=await e.DB.prepare("SELECT node_id,origin,enabled,secret_cipher,secret_iv,heartbeat_ms,last_error FROM payment_suite_proxies WHERE tenant_id=? AND node_id=?").bind(t,id).first<Proxy>();
  if(p?.enabled&&p.heartbeat_ms&&Date.now()-p.heartbeat_ms<120000&&!p.last_error&&proxyAllowed(e,p.origin))return p;
 }
 return fail("No healthy approved proxy. Configure an existing proxy with Nagad Sandbox support.",503);
}
function sanitized(value:unknown):unknown{
 if(Array.isArray(value))return value.slice(0,50).map(sanitized);
 if(value&&typeof value==="object"){
  const result:Record<string,unknown>={};
  for(const [k,v] of Object.entries(value as Record<string,unknown>)){
   if(/key|secret|password|signature|sensitiveData|challenge|random|pin|otp|mobile|accountNumber|callbackURL|clientIp|authorization/i.test(k)){result[k]="[redacted]";continue;}
   result[k]=sanitized(v);
  }
  return result;
 }
 return typeof value==="string"?value.slice(0,512):value;
}
async function log(e:SuiteEnv,t:string,id:string,op:string,req:unknown,res:unknown,status:number|null){
 await e.DB.prepare("INSERT INTO nagad_sandbox_api_logs(tenant_id,order_id,operation,request_json,response_json,http_status,created_at_ms) VALUES(?,?,?,?,?,?,?)").bind(t,id,op,JSON.stringify(sanitized(req)),JSON.stringify(sanitized(res)),status,Date.now()).run();
}
async function provider(e:SuiteEnv,t:string,id:string,op:string,body:Record<string,unknown>,proxy?:Proxy){
 const p=proxy??await chooseProxy(e,t);let status:number|null=null,raw:Record<string,unknown>;
 try{
  const out=await fetch(p.origin+"/nagad-sandbox/api",{method:"POST",redirect:"manual",signal:AbortSignal.timeout(30000),headers:{"Authorization":"Bearer "+await openSecret(e,t,p.node_id,p.secret_cipher,p.secret_iv),"Content-Type":"application/json"},body:JSON.stringify({operation:op,...body})});
  status=out.status;
  if(status>=300&&status<400){await out.body?.cancel();throw Error("Redirect rejected");}
  const content=await out.text();if(content.length>65536)throw Error("Oversize response");
  raw=JSON.parse(content);if(!raw||typeof raw!=="object"||Array.isArray(raw))throw Error("Invalid provider JSON");
 }catch{
  await log(e,t,id,op,body,{error:"Proxy timeout/connection/invalid response; outcome uncertain"},status);
  return fail("Nagad proxy response not confirmed. Do not repeat an uncertain order.",502);
 }
 await log(e,t,id,op,body,raw,status);
 if(status!==200)return fail("Nagad "+op+" returned HTTP "+status+"; inspect evidence",502);
 return raw;
}
const refOk=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9+/_=-]{8,120}$/.test(v);
function safeCheckout(v:unknown){try{const u=new URL(String(v));if(u.protocol==="https:"&&!u.username&&!u.password&&!u.port&&(u.hostname==="mynagad.com"||u.hostname.endsWith(".mynagad.com")))return u.href;}catch{}return null;}
function dateTime(){const p=new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Dhaka",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).formatToParts(new Date());return ["year","month","day","hour","minute","second"].map(k=>p.find(x=>x.type===k)?.value).join("");}
export async function nagadSummary(e:SuiteEnv,r:Request){
 const {t}=await admin(e,r);try{
  const p=await getProfile(e,t);
  const orders=(await e.DB.prepare("SELECT order_id,merchant_id,amount_minor,status,payment_ref,checkout_url,profile_updated_at_ms,created_at_ms FROM nagad_sandbox_orders WHERE tenant_id=? ORDER BY created_at_ms DESC LIMIT 30").bind(t).all<Order>()).results;
  return {ready:true,vaultReady:!!e.PAYMENT_CREDENTIAL_ENCRYPTION_KEY,configured:!!p,orders,liveLocked:true};
 }catch{return {ready:false,vaultReady:false,configured:false,orders:[] as Order[],liveLocked:true};}
}
export async function handleNagadSandbox(e:SuiteEnv,r:Request){
 try{
  const {t}=await admin(e,r);
  if(r.method!=="POST"||!isSameOrigin(r))return fail("Same-origin POST required",403);
  if(Number(r.headers.get("content-length")||0)>24000)return fail("Payload too large",413);
  const text=await r.text();if(text.length>24000)return fail("Payload too large",413);
  const b=JSON.parse(text) as Record<string,unknown>,op=b.operation;
  if(op==="save"){
   const merchantId=String(b.merchantId??"").trim(),apiOrigin=String(b.apiOrigin??"").trim().replace(/\/$/,""),apiVersion=String(b.apiVersion??"").trim();
   if(!/^\d{15}$/.test(merchantId)||apiOrigin!==officialOrigin||!/^v-\d+\.\d+\.\d+$/.test(apiVersion))return fail("Use Nagad-issued Sandbox merchant ID, origin and API version");
   const active=await e.DB.prepare("SELECT 1 FROM nagad_sandbox_orders WHERE tenant_id=? AND status IN ('initializing','completing','checkout_ready','uncertain') LIMIT 1").bind(t).first();
   if(active)return fail("Resolve pending Sandbox orders before changing the credential profile",409);
   const c={merchantId,apiOrigin,apiVersion,merchantPrivateKey:normalizeNagadKey(String(b.merchantPrivateKey??""),"PRIVATE"),gatewayPublicKey:normalizeNagadKey(String(b.gatewayPublicKey??""),"PUBLIC")};
   const encrypted=await encryptMerchant(c,root(e),scope(t));
   await e.DB.prepare("INSERT INTO nagad_sandbox_profiles(tenant_id,encrypted_credentials,encryption_iv,updated_at_ms) VALUES(?,?,?,?) ON CONFLICT(tenant_id) DO UPDATE SET encrypted_credentials=excluded.encrypted_credentials,encryption_iv=excluded.encryption_iv,updated_at_ms=excluded.updated_at_ms").bind(t,encrypted.encrypted_credentials,encrypted.encryption_iv,Date.now()).run();
   return reply({ok:true,configured:true});
  }
  if(op==="history"){
   const id=String(b.orderId??"");if(!await getOrder(e,t,id))return fail("Sandbox order not found",404);
   const logs=(await e.DB.prepare("SELECT operation,request_json,response_json,http_status,created_at_ms FROM nagad_sandbox_api_logs WHERE tenant_id=? AND order_id=? ORDER BY id LIMIT 100").bind(t,id).all()).results;
   const row=await getOrder(e,t,id);return reply({ok:true,environment:"sandbox",order:row?{...row,checkout_url:undefined}:null,logs});
  }
  if(op==="abandon"){
   const id=String(b.orderId??"");if(b.confirmation!=="ABANDON SYNTHETIC ORDER")return fail("Explicit confirmation required");
   const order=await getOrder(e,t,id);if(!order||!["uncertain","checkout_ready"].includes(order.status))return fail("Unresolved synthetic order required",409);
   const change=await e.DB.prepare("UPDATE nagad_sandbox_orders SET status='sandbox_abandoned' WHERE tenant_id=? AND order_id=? AND status IN ('uncertain','checkout_ready')").bind(t,id).run();
   if(change.meta.changes!==1)return fail("Order state changed",409);
   await log(e,t,id,"abandon",{orderId:id},{notice:"Local synthetic order abandoned; not a provider cancellation"},null);
   return reply({ok:true,notice:"Sandbox record abandoned locally. Provider cancellation not claimed."});
  }
  const p=await getProfile(e,t);if(!p)return fail("Save Sandbox credentials first",409);
  const c=await creds(e,t,p);const proxy=await chooseProxy(e,t);
  const base={apiOrigin:c.apiOrigin,apiVersion:c.apiVersion,clientIp:r.headers.get("CF-Connecting-IP")??""};
  if(op==="connection"){
   const response=await provider(e,t,"connection","health",base,proxy);
   return reply({ok:true,proxyReady:response.ok===true,notice:"Proxy capability only; run Sandbox order for provider authentication."});
  }
  if(op==="start"){
   const minor=minorAmount(b.amount);if(!minor||minor<100||minor>100000)return fail("Synthetic Sandbox amount must be BDT 1–1000");
   const id="N"+crypto.randomUUID().replace(/-/g,"").slice(0,19),dt=dateTime(),amount=(minor/100).toFixed(2);
   await e.DB.prepare("INSERT INTO nagad_sandbox_orders(tenant_id,order_id,merchant_id,amount_minor,status,profile_updated_at_ms,created_at_ms) VALUES(?,?,?,?,'initializing',?,?)").bind(t,id,c.merchantId,minor,p.updated_at_ms,Date.now()).run();
   try{
    const init=sealNagad({merchantId:c.merchantId,dateTime:dt,orderId:id,challenge:nagadChallenge()},c.merchantPrivateKey,c.gatewayPublicKey);
    const a=await provider(e,t,id,"initialize",{...base,merchantId:c.merchantId,orderId:id,data:{dateTime:dt,...init}},proxy);
    const signed=openNagad(a,c.merchantPrivateKey,c.gatewayPublicKey);if(!refOk(signed.paymentReferenceId)||typeof signed.random!=="string"||!/^[0-9a-f]{40}$/i.test(signed.random))throw Error("Authenticated initialize fields invalid");
    const ref=signed.paymentReferenceId;
    await e.DB.prepare("UPDATE nagad_sandbox_orders SET payment_ref=?,status='completing' WHERE tenant_id=? AND order_id=? AND status='initializing'").bind(ref,t,id).run();
    const sealed=sealNagad({merchantId:c.merchantId,orderId:id,currencyCode:"050",amount,challenge:signed.random},c.merchantPrivateKey,c.gatewayPublicKey);
    const result=await provider(e,t,id,"complete",{...base,paymentRef:ref,data:{...sealed,merchantCallbackURL:new URL("/api/payments/nagad-sandbox/callback",r.url).href}},proxy);
    const checkout=safeCheckout(result.callBackUrl);if(!checkout)throw Error("Nagad returned an unapproved or non-HTTPS checkout URL");
    await e.DB.prepare("UPDATE nagad_sandbox_orders SET checkout_url=?,status='checkout_ready' WHERE tenant_id=? AND order_id=? AND status='completing'").bind(checkout,t,id).run();
    return reply({ok:true,orderId:id,checkoutUrl:checkout});
   }catch(err){await e.DB.prepare("UPDATE nagad_sandbox_orders SET status='uncertain' WHERE tenant_id=? AND order_id=? AND status IN ('initializing','completing')").bind(t,id).run();return reply({ok:false,orderId:id,error:err instanceof Error?err.message:"Sandbox response uncertain. Inspect history before retrying."},502);}
  }
  if(op==="verify"){
   const id=String(b.orderId??""),order=await getOrder(e,t,id);
   if(!order||!order.payment_ref||order.profile_updated_at_ms!==p.updated_at_ms)return fail("Matching Sandbox order/profile required",409);
   const result=await provider(e,t,id,"verify",{...base,paymentRef:order.payment_ref},proxy);
   const amount=minorAmount(String(result.amount??""));
   const match=result.merchantId===order.merchant_id&&result.orderId===id&&result.paymentRefId===order.payment_ref&&amount===order.amount_minor;
   const success=match&&result.status==="Success"&&/^00_000_00(?:0)?$/.test(String(result.statusCode??""));
   if(success)await e.DB.prepare("UPDATE nagad_sandbox_orders SET status='sandbox_verified' WHERE tenant_id=? AND order_id=?").bind(t,id).run();
   else if(match&&["Cancelled","Aborted","UnknownFailed","InvalidRequest","Fraud"].includes(String(result.status)))await e.DB.prepare("UPDATE nagad_sandbox_orders SET status='sandbox_failed' WHERE tenant_id=? AND order_id=? AND status!='sandbox_verified'").bind(t,id).run();
   return reply({ok:match,sandboxVerified:success,status:String(result.status??"unknown"),notice:"Sandbox evidence only. No ERP settlement or customer data change."},match?200:409);
  }
  return fail("Unknown Sandbox operation");
 }catch(err){return err instanceof Response?err:reply({ok:false,error:"Nagad Sandbox operation unavailable; check migration, vault, proxy and credentials."},503);}
}
