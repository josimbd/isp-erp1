import {subscriptionTermEnd} from '../../apps/control-plane/subscription-terms.mjs';
import type {AuthEnv} from "./auth.server";
import {getSettlementMode} from "./payment-settlement.server";
import type {MerchantIdentity,PaymentClaim,VerificationResult} from "./payment-provider-verification.server";

// Commercial settlement shares the existing merchant authentication boundary,
// but never manufactures an ISP customer, invoice, or payment row. No HTTP
// request can supply these bindings, merchant IDs, or verification result.
export type CommercialPaybillEnv=AuthEnv&{
 SAAS_PAYBILL_MODE?:string;SAAS_CATALOG_TENANT_ID?:string;SAAS_COMMERCE_DB?:D1Database;
 SAAS_PAYBILL_BKASH_MERCHANT_ID?:string;SAAS_PAYBILL_NAGAD_MERCHANT_ID?:string;
};
type Provider="bkash"|"nagad";
type Gateway={issuer_tenant_id:string;provider:Provider;merchant_account_id:number;biller_label:string;verification_contract:string};
type Order={order_code:string;tenant_id:string;invoice_id:string;issuer_tenant_id:string;provider:Provider;merchant_account_id:number;amount_minor:number;currency:string;created_at_ms:number;status:string;due_at_ms:number;period_start_ms:number;billing_cycle:string;valid_until_ms:number|null;subscription_status:string;business_label:string;service_label:string};
type Evidence={receipt_id:string;order_code:string;tenant_id:string;invoice_id:string;issuer_tenant_id:string;provider:Provider;merchant_account_id:number;transaction_id:string;normalized_reference:string;amount_minor:number;currency:string;evidence_kind:"live_verified"|"callback_authenticated";paid_at_ms:number;previous_valid_until_ms:number|null;valid_until_ms:number};
export type CommercialResult={status:number;message:string;fields?:Record<string,string>};
const slug=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const codePattern=/^SAAS-[0-9A-F]{32}$/;
const positive=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0;
const fail=(status:number,message:string):CommercialResult=>({status,message});
const providerName=(provider:Provider)=>provider==="bkash"?"BKASH_PAYBILL":"NAGAD_PAYBILL";
function dedicatedId(env:CommercialPaybillEnv,provider:Provider):number|null{
 if(env.SAAS_PAYBILL_MODE!=="explicit-merchant-v1")return null;
 const value=provider==="bkash"?env.SAAS_PAYBILL_BKASH_MERCHANT_ID:env.SAAS_PAYBILL_NAGAD_MERCHANT_ID;
 if(typeof value!=="string"||!/^[1-9]\d{0,14}$/.test(value))return null;
 const id=Number(value);return positive(id)?id:null;
}
export function isCommercialMerchant(env:CommercialPaybillEnv,provider:Provider,merchantId:number){
 return dedicatedId(env,provider)===merchantId;
}
async function admittedGateway(env:CommercialPaybillEnv,provider:Provider,merchantId:number){
 const db=env.SAAS_COMMERCE_DB,issuer=env.SAAS_CATALOG_TENANT_ID;
 if(!isCommercialMerchant(env,provider,merchantId)||!db||db===env.DB||!issuer||!slug.test(issuer)||
   !(env.PAYMENT_POLICY_MODE==="owner_standalone"&&!env.PAYMENT_POLICY_TENANT_ID&&!env.PAYMENT_POLICY_DB||
     env.PAYMENT_POLICY_MODE==="central_managed"&&env.PAYMENT_POLICY_TENANT_ID===issuer&&!!env.PAYMENT_POLICY_DB))return null;
 // A dedicated commercial account must not also serve any existing ISP portal.
 // Check the current verified live row and its activation window, not caller
 // supplied merchant metadata. The old merchant flow stays untouched if disabled.
 const now=Date.now();
 const merchant=await env.DB.prepare("SELECT m.id FROM payment_merchant_accounts m WHERE m.id=? AND m.provider=? AND m.environment='live' AND m.status='verified' AND m.activation_at_ms IS NOT NULL AND m.activation_at_ms<=? AND (m.expiry_at_ms IS NULL OR m.expiry_at_ms>?) AND NOT EXISTS(SELECT 1 FROM payment_gateway_scopes s WHERE s.provider=m.provider AND s.branch_id=m.branch_id AND s.enabled=1) AND NOT EXISTS(SELECT 1 FROM payment_gateway_extended_scopes s WHERE s.merchant_account_id=m.id AND s.is_enabled=1)").bind(merchantId,providerName(provider),now,now).first();
 if(!merchant||await getSettlementMode(env.DB,provider)!=="auto")return null;
 const gateway=await db.prepare("SELECT g.issuer_tenant_id,g.provider,g.merchant_account_id,g.biller_label,g.verification_contract FROM saas_paybill_gateways g JOIN saas_tenants t ON t.tenant_id=g.issuer_tenant_id WHERE g.issuer_tenant_id=? AND g.provider=? AND g.merchant_account_id=? AND g.enabled=1 AND t.state='active'").bind(issuer,provider,merchantId).first<Gateway>();
 if(!gateway)return null;
 return {db,gateway,issuer};
}
async function getOrder(db:D1Database,issuer:string,provider:Provider,merchantId:number,code:string){
 if(!codePattern.test(code))return null;
 return db.prepare("SELECT o.*,i.status,i.due_at_ms,i.period_start_ms,i.billing_cycle,s.status AS subscription_status,s.valid_until_ms,b.display_name AS business_label,sv.name_en AS service_label FROM saas_paybill_orders o JOIN saas_invoices i ON i.tenant_id=o.tenant_id AND i.invoice_id=o.invoice_id JOIN saas_subscriptions s ON s.tenant_id=i.tenant_id AND s.subscription_id=i.subscription_id JOIN saas_client_businesses b ON b.tenant_id=s.tenant_id AND b.business_id=s.business_id JOIN saas_services sv ON sv.tenant_id=s.catalog_tenant_id AND sv.service_id=s.service_id WHERE o.issuer_tenant_id=? AND s.catalog_tenant_id=o.issuer_tenant_id AND o.provider=? AND o.merchant_account_id=? AND o.order_code=? AND o.amount_minor=i.amount_minor AND o.currency=i.currency").bind(issuer,provider,merchantId,code).first<Order>();
}
function amountMinor(value:string):number|null{
 if(!/^\d{1,8}(?:\.\d{1,2})?$/.test(value))return null;
 const [whole,part=""]=value.split(".");
 const amount=Number(whole)*100+Number(part.padEnd(2,"0"));
 return positive(amount)?amount:null;
}
export function commercialRenewalEnd(start:number,cycle:string):number{
 if(!positive(start)||start>8640000000000000||!["monthly","yearly"].includes(cycle))throw Error("Invalid renewal");
 return subscriptionTermEnd(start,cycle==="yearly"?"year":"month",1);
}
// Called only after existing authenticated PayBill query resolves the merchant.
export async function queryCommercialPaybill(env:CommercialPaybillEnv,provider:Provider,merchantId:number,code:string):Promise<CommercialResult|null>{
 if(!isCommercialMerchant(env,provider,merchantId))return null;
 const admitted=await admittedGateway(env,provider,merchantId);
 if(!admitted)return fail(503,"Commercial merchant not admitted");
 const order=await getOrder(admitted.db,admitted.issuer,provider,merchantId,code);
 if(!order||order.status!=="unpaid"||order.subscription_status==="cancelled"||!positive(order.amount_minor))return fail(404,"Commercial invoice unavailable");
 // Do not expose a customer name, phone, or account identity in provider lookup.
 return {status:200,message:"Bill found",fields:{ConsumerCode:order.order_code,ConsumerName:admitted.gateway.biller_label,BillAmount:(order.amount_minor/100).toFixed(2),BillMonth:new Date(order.period_start_ms).toISOString().slice(0,7),BillDueDate:new Date(order.due_at_ms).toISOString().slice(0,10),PartialPayment:"No"}};
}
const sameEvidence=(a:Evidence,b:Evidence)=>Object.keys(b).every(key=>a[key as keyof Evidence]===b[key as keyof Evidence]);
const evidenceColumns="receipt_id,order_code,tenant_id,invoice_id,issuer_tenant_id,provider,merchant_account_id,transaction_id,normalized_reference,amount_minor,currency,evidence_kind,paid_at_ms,previous_valid_until_ms,valid_until_ms";
const evidenceValues=(v:Evidence)=>[v.receipt_id,v.order_code,v.tenant_id,v.invoice_id,v.issuer_tenant_id,v.provider,v.merchant_account_id,v.transaction_id,v.normalized_reference,v.amount_minor,v.currency,v.evidence_kind,v.paid_at_ms,v.previous_valid_until_ms,v.valid_until_ms];
async function findOutbox(db:D1Database,reference:string,code:string){
 return db.prepare("SELECT "+evidenceColumns+" FROM saas_verified_paybill_outbox WHERE normalized_reference=? OR order_code=? LIMIT 2").bind(reference,code).all<Evidence>();
}
// The server-side verifier must already have authenticated the callback with
// the existing merchant vault. Mode A is allowed only on a separately admitted
// commercial contract; it is NOT represented as independent inquiry evidence.
export async function settleCommercialPaybill(env:CommercialPaybillEnv,identity:MerchantIdentity,claim:PaymentClaim,verification:VerificationResult):Promise<CommercialResult|null>{
 if(!isCommercialMerchant(env,identity.provider,identity.merchantId))return null;
 const admitted=await admittedGateway(env,identity.provider,identity.merchantId);
 if(!admitted)return fail(503,"Commercial merchant not admitted");
 if(identity.environment!=="live"||identity.provider!==claim.provider||claim.currency!=="BDT"||
   !/^[A-Za-z0-9._/-]{4,100}$/.test(claim.transaction_id)||claim.transaction_id.startsWith("TEST-")||
   !["Completed","Success"].includes(claim.transaction_status)||
   !(verification.kind==="live_verified"||verification.kind==="callback_authenticated"&&admitted.gateway.verification_contract==="approved_authenticated_callback")||
   verification.transactionId!==claim.transaction_id)return fail(403,"Approved live payment evidence required");
 const amount=amountMinor(claim.amount),reference=claim.transaction_id.toLowerCase();
 if(amount===null)return fail(400,"Invalid commercial payment amount");
 const order=await getOrder(admitted.db,admitted.issuer,identity.provider,identity.merchantId,claim.client_code);
 if(!order||amount!==order.amount_minor||order.currency!=="BDT")return fail(409,"Commercial order or amount mismatch; reconciliation required");
 const prior=await findOutbox(env.DB,reference,order.order_code);
 let evidence:Evidence;
 if(prior.results.length){
  const saved=prior.results[0];
  if(prior.results.length!==1||saved.normalized_reference!==reference||saved.transaction_id!==claim.transaction_id||saved.order_code!==order.order_code||saved.issuer_tenant_id!==admitted.issuer||saved.tenant_id!==order.tenant_id||saved.invoice_id!==order.invoice_id||saved.provider!==identity.provider||saved.merchant_account_id!==identity.merchantId||saved.amount_minor!==amount||saved.currency!=="BDT")return fail(409,"Commercial payment reference conflict");
  evidence=saved;
 }else{
  if(order.status!=="unpaid"||order.subscription_status==="cancelled")return fail(409,"Commercial invoice is not payable");
  const now=Date.now();
  evidence={receipt_id:crypto.randomUUID(),order_code:order.order_code,tenant_id:order.tenant_id,invoice_id:order.invoice_id,issuer_tenant_id:admitted.issuer,provider:identity.provider,merchant_account_id:identity.merchantId,transaction_id:claim.transaction_id,normalized_reference:reference,amount_minor:amount,currency:"BDT",evidence_kind:verification.kind,paid_at_ms:now,previous_valid_until_ms:order.valid_until_ms,valid_until_ms:commercialRenewalEnd(Math.max(now,order.period_start_ms,order.valid_until_ms||0),order.billing_cycle)};
  try{
   await env.DB.prepare("INSERT INTO saas_verified_paybill_outbox("+evidenceColumns+") VALUES("+evidenceValues(evidence).map(()=>"?").join(",")+")").bind(...evidenceValues(evidence)).run();
  }catch{
   // An identical retry can resume a commit interrupted between the two DBs.
   // Never overwrite evidence or accept a different reference/order.
   const race=await findOutbox(env.DB,reference,order.order_code);
   const saved=race.results[0];
   if(race.results.length!==1||!saved||saved.normalized_reference!==reference||saved.transaction_id!==evidence.transaction_id||saved.order_code!==evidence.order_code||saved.tenant_id!==evidence.tenant_id||saved.invoice_id!==evidence.invoice_id||saved.issuer_tenant_id!==evidence.issuer_tenant_id||saved.provider!==evidence.provider||saved.merchant_account_id!==evidence.merchant_account_id||saved.amount_minor!==evidence.amount_minor||saved.currency!==evidence.currency)return fail(409,"Commercial reference already used; reconciliation required");
   evidence=saved;
  }
 }
 // Receipt insertion triggers atomically mark the exact invoice Paid, renew
 // the exact subscription and append its audit entry. The issuer evidence
 // remains durable if the control DB is temporarily unavailable.
 try{
  await admitted.db.prepare("INSERT INTO saas_payment_receipts("+evidenceColumns+",business_label,service_label) VALUES("+[...evidenceValues(evidence),order.business_label,order.service_label].map(()=>"?").join(",")+")").bind(...evidenceValues(evidence),order.business_label,order.service_label).run();
 }catch{
  const existing=await admitted.db.prepare("SELECT "+evidenceColumns+" FROM saas_payment_receipts WHERE issuer_tenant_id=? AND tenant_id=? AND invoice_id=? AND order_code=?").bind(evidence.issuer_tenant_id,evidence.tenant_id,evidence.invoice_id,evidence.order_code).first<Evidence>();
  if(!existing||!sameEvidence(existing,evidence))return fail(503,"Verified payment retained; commercial reconciliation pending");
 }
 return {status:200,message:"Payment Received Successfully"};
}
