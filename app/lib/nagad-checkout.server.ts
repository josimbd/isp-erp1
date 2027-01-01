import {nagadCredentials,nagadInitialize,nagadComplete,nagadVerify,nagadOrderId,NagadError} from "./nagad-checkout-provider.server";
import {globalMode,loadGlobalProfile,type GlobalEnv} from "./payment-global-profile.server";
import {decryptMerchant,type MerchantEnvelope} from "./payment-merchant-vault.server";
import {paymentPortalTenant,readPaymentPolicy,permitsGateway,permitsFeature,permitsMerchantPortal} from "./payment-tenant-policy.server";
import {getPaymentSettlementScope,merchantReceivesCustomer,getSettlementMode,permitsV2OrdinaryInvoice,processIncomingPayment} from "./payment-settlement.server";
import {suiteChannelAllowed} from "./payments-suite-policy.server";
type Env=GlobalEnv;
type Merchant=MerchantEnvelope & {id:number;api_base_url:string|null};
type Order={id:number;internal_order_id:string;merchant_account_id:number;customer_id:number;invoice_id:number;amount_minor:number;status:string;provider_transaction_id:string|null};
type Detail={merchantId:string;paymentReferenceId:string;credentialDigest:string;clientIPv4:string;nonce:string;checkoutUrl?:string};
const error=(code:string):never=>{throw new NagadError(code);};
const orderKey=(tenant:string,id:string)=>"payments:nagad-checkout-order:v1:"+tenant+":"+id;
const nonce=()=>crypto.randomUUID().replace(/-/g,"")+crypto.randomUUID().replace(/-/g,"");
const sha=async(s:string)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,"0")).join("");
async function merchantDigest(row:Merchant){return sha(JSON.stringify([row.id,row.provider,row.environment,row.encrypted_credentials,row.encryption_iv,row.api_base_url]));}
async function getMerchant(e:Env,id:number){
 const row=await e.DB.prepare("SELECT id,provider,branch_id,pop_id,environment,account_name,encrypted_credentials,encryption_iv,api_base_url FROM payment_merchant_accounts WHERE id=? AND provider IN ('nagad','NAGAD_CHECKOUT') AND environment='live' AND status='verified' AND activation_at_ms<=? AND (expiry_at_ms IS NULL OR expiry_at_ms>?)").bind(id,Date.now(),Date.now()).first<Merchant>();
 if(!row||!e.PAYMENT_CREDENTIAL_ENCRYPTION_KEY)return error("NAGAD_VERIFIED_MERCHANT_REQUIRED");
 const values=await decryptMerchant(row,e.PAYMENT_CREDENTIAL_ENCRYPTION_KEY);
 return {row,c:nagadCredentials({...values,apiBase:row.api_base_url??""},"live")};
}
const equalBytes=(a:Uint8Array,b:Uint8Array)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
function sameCredentials(a:ReturnType<typeof nagadCredentials>,b:ReturnType<typeof nagadCredentials>){
 return a.merchantId===b.merchantId&&a.merchantNumber===b.merchantNumber&&equalBytes(a.privateKey.export({type:"pkcs8",format:"der"}),b.privateKey.export({type:"pkcs8",format:"der"}))&&equalBytes(a.publicKey.export({type:"spki",format:"der"}),b.publicKey.export({type:"spki",format:"der"}));
}
async function liveProfile(e:Env,t:string){
 const policy=await readPaymentPolicy(e);
 if(!permitsGateway(policy,"NAGAD_CHECKOUT")||!permitsFeature(policy,"live_mode")||!permitsFeature(policy,"auto_settlement_renewal"))return error("NAGAD_POLICY_DENIED");
 for(const provider of ["nagad","NAGAD_CHECKOUT"]){
  const mode=await globalMode(e,t,provider);
  if(!mode)continue;
  if(mode.environment!=="live"||!mode.profileId)return error("NAGAD_LIVE_NOT_SELECTED");
  const profile=await loadGlobalProfile(e,t,mode.profileId,provider,"live");
  if(!profile.metadata.desiredEnabled)return error("NAGAD_DISABLED");
  const check=await e.DB.prepare("SELECT after_json FROM erp_audit_logs WHERE action='payments.global_profile.connection_test' AND entity_type='global_merchant_profile' AND entity_id=? AND json_valid(after_json) AND json_extract(after_json,'$.revision')=? ORDER BY id DESC LIMIT 1").bind(mode.profileId,profile.metadata.updatedAt??profile.metadata.createdAt).first<{after_json:string}>();
  if(!check||JSON.parse(check.after_json)?.connection?.status!=="connected")return error("NAGAD_CONNECTION_REQUIRED");
  return nagadCredentials(profile.values,"live");
 }
 return error("NAGAD_LIVE_NOT_SELECTED");
}
async function eligibleMerchant(e:Env,t:string,customer:number){
 const selected=await liveProfile(e,t);
 if(await getSettlementMode(e.DB,"nagad")!=="auto"||!await suiteChannelAllowed(e,customer,"checkout"))return error("NAGAD_AUTO_SETTLEMENT_REQUIRED");
 const scope=await getPaymentSettlementScope(e.DB,customer,null);
 const rows=(await e.DB.prepare("SELECT id FROM payment_merchant_accounts WHERE provider IN ('nagad','NAGAD_CHECKOUT') AND environment='live' AND status='verified' AND activation_at_ms<=? AND (expiry_at_ms IS NULL OR expiry_at_ms>?) ORDER BY id LIMIT 250").bind(Date.now(),Date.now()).all<{id:number}>()).results;
 const eligible:Array<Awaited<ReturnType<typeof getMerchant>>>=[];
 for(const candidate of rows){
  const branch=await merchantReceivesCustomer(e.DB,candidate.id,scope.branch_id,scope.pop_id);
  if(!branch||!await permitsMerchantPortal(e,candidate.id,"customer_portal",branch,scope.pop_id,null))continue;
  const merchant=await getMerchant(e,candidate.id);
  const grant=await e.DB.prepare("SELECT enabled FROM payment_gateway_scopes WHERE provider=? AND branch_id=? AND portal='customer' AND (pop_id IS NULL OR pop_id=?) ORDER BY CASE WHEN pop_id IS NULL THEN 1 ELSE 0 END LIMIT 1").bind(merchant.row.provider,branch,scope.pop_id).first<{enabled:number}>();
  if(grant?.enabled===1&&sameCredentials(selected,merchant.c))eligible.push(merchant);
 }
 if(eligible.length!==1)return error("NAGAD_UNIQUE_SCOPED_MERCHANT_REQUIRED");
 return {...eligible[0],scope};
}
export async function nagadAvailable(e:Env,customer:number){
 try{const t=paymentPortalTenant(e);return !!t&&!!await eligibleMerchant(e,t,customer);}catch{return false;}
}
export async function nagadInvoices(e:Env,customer:number){
 return (await e.DB.prepare("SELECT i.id,ROUND((i.amount-COALESCE((SELECT SUM(p.amount+COALESCE(p.discount_amount,0)) FROM payments p WHERE p.invoice_id=i.id AND p.payment_status='completed'),0))*100) AS due FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.customer_id=? AND i.archived_at IS NULL AND c.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue') AND NOT EXISTS(SELECT 1 FROM payments p WHERE p.invoice_id=i.id AND p.payment_status='pending') ORDER BY i.id DESC LIMIT 100").bind(customer).all<{id:number;due:number}>()).results.filter(i=>Number.isSafeInteger(i.due)&&i.due>0);
}
export async function startNagad(e:Env,customer:number,invoice:number,clientIPv4:string,origin:string){
 const t=paymentPortalTenant(e);if(!t)return error("NAGAD_TENANT_REQUIRED");
 const {row,c,scope}=await eligibleMerchant(e,t,customer);
 const due=(await nagadInvoices(e,customer)).find(i=>i.id===invoice)?.due;
 if(!due||!await permitsV2OrdinaryInvoice(e.DB,row.id,invoice,customer,scope.branch_id,scope.pop_id))return error("NAGAD_INVOICE_NOT_ELIGIBLE");
 const id=nagadOrderId(),callbackNonce=nonce(),key=orderKey(t,id);
 // Serialize the attempt before making any remote call; a timeout never
 // automatically creates a second charge. Existing open provider attempts block.
 const reserved=await e.DB.prepare("INSERT INTO payment_checkout_attempts(internal_order_id,merchant_account_id,gateway,customer_id,invoice_id,amount_minor,currency,environment,status) SELECT ?,?,'nagad',i.customer_id,i.id,?,'BDT','live','draft' FROM invoices i WHERE i.id=? AND i.customer_id=? AND i.archived_at IS NULL AND i.status IN('unpaid','partial','overdue') AND ROUND((i.amount-COALESCE((SELECT SUM(p.amount+COALESCE(p.discount_amount,0)) FROM payments p WHERE p.invoice_id=i.id AND p.payment_status='completed'),0))*100)=? AND NOT EXISTS(SELECT 1 FROM payments p WHERE p.invoice_id=i.id AND p.payment_status='pending') AND NOT EXISTS(SELECT 1 FROM payment_checkout_attempts a WHERE a.invoice_id=i.id AND a.environment='live' AND a.status IN('draft','initiated','pending','verified','review'))").bind(id,row.id,due,invoice,customer,due).run();
 if(reserved.meta.changes!==1)return error("NAGAD_EXISTING_PAYMENT_OR_DUE_CHANGED");
 let completeSent=false;
 try{
  const route=await (await import("./nagad-proxy.server")).nagadProxyRoute(e,t,clientIPv4,"live");
  const initialized=await nagadInitialize(c,route.ip,id,route.transport);
  const detail:Detail={merchantId:c.merchantId,paymentReferenceId:initialized.paymentReferenceId,credentialDigest:await merchantDigest(row),clientIPv4,nonce:callbackNonce};
  await e.DB.batch([
   e.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now'))").bind(key,JSON.stringify(detail)),
   e.DB.prepare("UPDATE payment_checkout_attempts SET status='pending',updated_at=datetime('now') WHERE internal_order_id=? AND status='draft'").bind(id)
  ]);
  completeSent=true;
  const checkoutUrl=await nagadComplete(c,route.ip,id,due,initialized,origin+"/api/payments/nagad/callback/"+callbackNonce,route.transport);
  await e.DB.prepare("UPDATE payment_checkout_attempts SET status='initiated',updated_at=datetime('now') WHERE internal_order_id=? AND status='pending'").bind(id).run();
  return checkoutUrl;
 }catch(error){
  // Initialize alone cannot collect money. Once Place Order is sent, an uncertain result remains reserved.
  await e.DB.prepare("UPDATE payment_checkout_attempts SET status=?,updated_at=datetime('now') WHERE internal_order_id=? AND status IN('draft','pending','initiated')").bind(completeSent?"review":"failed",id).run().catch(()=>{});
  throw error;
 }
}
export async function finishNagad(e:Env,callback:URL,providedNonce:string){
 const t=paymentPortalTenant(e),id=callback.searchParams.get("order_id")??"";
 if(!t||! /^[A-Za-z0-9]{5,20}$/.test(id)||! /^[a-f0-9]{64}$/.test(providedNonce))return error("NAGAD_INVALID_CALLBACK");
 const saved=await e.DB.prepare("SELECT value FROM settings WHERE key=?").bind(orderKey(t,id)).first<{value:string}>();
 if(!saved)return error("NAGAD_ORDER_NOT_FOUND");
 const detail=JSON.parse(saved.value) as Detail;
 if(detail.nonce!==providedNonce||callback.searchParams.get("payment_ref_id")!==detail.paymentReferenceId||callback.searchParams.get("merchant")!==detail.merchantId)return error("NAGAD_CALLBACK_MISMATCH");
 return verifyOrder(e,t,id,detail);
}
// One verify path for the browser callback and scheduled recovery. Only the
// independent HTTPS Verify answer can settle or release an attempt.
async function verifyOrder(e:Env,t:string,id:string,detail:Detail,recovery=false):Promise<{settled:boolean}>{
 const order=await e.DB.prepare("SELECT id,internal_order_id,merchant_account_id,customer_id,invoice_id,amount_minor,status,provider_transaction_id FROM payment_checkout_attempts WHERE internal_order_id=? AND gateway='nagad' AND environment='live'").bind(id).first<Order>();
 if(!order)return error("NAGAD_ORDER_NOT_FOUND");
 if(order.status==="settled")return {settled:true};
 if(!["pending","initiated","review","verified"].includes(order.status))return error("NAGAD_ORDER_NOT_VERIFIABLE");
 if(recovery){
  const scope=await getPaymentSettlementScope(e.DB,order.customer_id,null);
  const branch=await merchantReceivesCustomer(e.DB,order.merchant_account_id,scope.branch_id,scope.pop_id);
  if(!branch||!await permitsMerchantPortal(e,order.merchant_account_id,"customer_portal",branch,scope.pop_id,null)||!await suiteChannelAllowed(e,order.customer_id,"checkout"))return error("NAGAD_SCOPE_DISABLED");
 }
 const {row,c}=await getMerchant(e,order.merchant_account_id);
 if(await merchantDigest(row)!==detail.credentialDigest||c.merchantId!==detail.merchantId)return error("NAGAD_MERCHANT_CHANGED_REVIEW");
 // The callback status is never evidence of payment. Only the independent
 // HTTPS verify endpoint can promote a live attempt.
 let result:Awaited<ReturnType<typeof nagadVerify>>;
 try{const route=await (await import("./nagad-proxy.server")).nagadProxyRoute(e,t,detail.clientIPv4,"live");result=await nagadVerify(c,route.ip,{orderId:id,paymentReferenceId:detail.paymentReferenceId,amountMinor:order.amount_minor},route.transport);}
 catch(err){
  // Only a matching HTTPS Verify response proving Cancelled/Aborted may
  // release an unverified attempt. Never downgrade a verified or settled one.
  if(err instanceof NagadError&&["NAGAD_PAYMENT_TERMINAL_Cancelled","NAGAD_PAYMENT_TERMINAL_Aborted"].includes(err.code)&&(!recovery||order.status!=="pending")){
   await e.DB.prepare("UPDATE payment_checkout_attempts SET status='cancelled',updated_at=datetime('now') WHERE id=? AND status IN('pending','initiated','review') AND provider_transaction_id IS NULL").bind(order.id).run();
  }
  throw err;
 }
 if(order.provider_transaction_id&&order.provider_transaction_id!==result.transactionId)return error("NAGAD_TRANSACTION_MISMATCH");
 if(!await suiteChannelAllowed(e,order.customer_id,"checkout"))return error("NAGAD_SCOPE_DISABLED");
 const changed=await e.DB.prepare("UPDATE payment_checkout_attempts SET status='verified',provider_transaction_id=?,verified_at=datetime('now'),updated_at=datetime('now') WHERE id=? AND status IN('pending','initiated','review','verified') AND (provider_transaction_id IS NULL OR provider_transaction_id=?)").bind(result.transactionId,order.id,result.transactionId).run();
 if(changed.meta.changes!==1){const current=await e.DB.prepare("SELECT status FROM payment_checkout_attempts WHERE id=?").bind(order.id).first<{status:string}>();if(current?.status==="settled")return {settled:true};return error("NAGAD_ORDER_CHANGED");}
 try{await processIncomingPayment(e,{gateway:"nagad",checkoutProvider:"NAGAD_CHECKOUT",invoiceId:order.invoice_id,customerId:order.customer_id,amount:order.amount_minor/100,transactionId:result.transactionId,internalOrderId:id,verificationSource:"provider-server-verify:nagad-checkout",verifiedByServer:true,currency:"BDT"});return {settled:true};}
 catch{const current=await e.DB.prepare("SELECT status FROM payment_checkout_attempts WHERE id=?").bind(order.id).first<{status:string}>();return {settled:current?.status==="settled"};}
}
// Bounded reconciliation, only for attempts backed by this installation's saved order.
export const NAGAD_RECOVERY_BATCH=10;
export async function recoverNagad(e:Env){
 const t=paymentPortalTenant(e);if(!t)return;
 const policy=await readPaymentPolicy(e);
 if(!permitsGateway(policy,"NAGAD_CHECKOUT")||!permitsFeature(policy,"live_mode")||!permitsFeature(policy,"auto_settlement_renewal")||await getSettlementMode(e.DB,"nagad")!=="auto")return;
 const prefix=orderKey(t,"");
 const rows=(await e.DB.prepare("SELECT a.id,a.internal_order_id,a.updated_at,s.value FROM payment_checkout_attempts a JOIN settings s ON s.key=?||a.internal_order_id WHERE a.gateway='nagad' AND a.environment='live' AND a.status IN('pending','initiated','review','verified') AND a.updated_at<datetime('now','-2 minutes') ORDER BY a.updated_at,a.id LIMIT ?").bind(prefix,NAGAD_RECOVERY_BATCH).all<{id:number;internal_order_id:string;updated_at:string;value:string}>()).results??[];
 for(const row of rows){
  try{
   const detail=JSON.parse(row.value) as Detail;
   if(!/^[A-Za-z0-9]{5,20}$/.test(row.internal_order_id)||!detail||typeof detail.paymentReferenceId!=="string"||typeof detail.merchantId!=="string"||! /^[a-f0-9]{64}$/.test(detail.credentialDigest)||! /^[a-f0-9]{64}$/.test(detail.nonce))continue;
   // Claim the stale attempt once; another overlapping recovery must not re-query it.
   const claim=await e.DB.prepare("UPDATE payment_checkout_attempts SET updated_at=datetime('now') WHERE id=? AND internal_order_id=? AND gateway='nagad' AND environment='live' AND status IN('pending','initiated','review','verified') AND updated_at=? AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)").bind(row.id,row.internal_order_id,row.updated_at,orderKey(t,row.internal_order_id),row.value).run();
   if(claim.meta.changes!==1)continue;
   await verifyOrder(e,t,row.internal_order_id,detail,true);
  }catch{/* uncertain results stay held */}
 }
}
