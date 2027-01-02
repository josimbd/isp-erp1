import {readPaymentPolicy,permitsGateway,permitsFeature,type PaymentPolicyEnv} from "./payment-tenant-policy.server";
import {resolvePaybillCustomerCode,PaymentSettlementEngine,SettlementError} from "./payment-settlement.server";
import {verifyProviderPayment,type InquiryAdapter,type MerchantIdentity,type PaymentClaim} from "./payment-provider-verification.server";

/**
 * Server-only unmatched PayBill intake. The caller must supply the isolated
 * tenant DB, authenticated merchant identity and a server-owned inquiry adapter.
 * Never expose this function as a route or accept its arguments from raw JSON.
 * Existing status 'unmatched' is the UI's Attention Required state.
 */
export async function saveVerifiedUnmatchedPaybill(
 env:PaymentPolicyEnv,
 input:{claim:PaymentClaim;merchant:MerchantIdentity;authorization:string;inquiry:InquiryAdapter}
):Promise<
 | {kind:"unmatched";receiptNumber:string}
 | {kind:"matched";customerId:number}
 | {kind:"duplicate"}
 | {kind:"rejected";status:number;reason:string}
>{
 const db=env.DB;
 const {claim,merchant}=input;
 const policy=await readPaymentPolicy(env);
 const allowed=permitsGateway(policy,claim.provider==="bkash"?"BKASH_PAYBILL":"NAGAD_PAYBILL")&&permitsFeature(policy,"live_mode")&&permitsFeature(policy,"auto_settlement_renewal");
 if(!allowed)return {kind:"rejected",status:403,reason:"Central policy denied"};
 if(merchant.environment!=="live")return {kind:"rejected",status:403,reason:"Live evidence required"};
 const verification=await verifyProviderPayment({...input,mode:"inquiry"});
 if(verification.kind!=="live_verified"||verification.transactionId!==claim.transaction_id)
  return {kind:"rejected",status:verification.kind==="rejected"?verification.status:503,reason:"Independent live verification required"};
 const provider=claim.provider==="bkash"?"BKASH_PAYBILL":"NAGAD_PAYBILL";
 const account=await db.prepare("SELECT id FROM payment_merchant_accounts WHERE id=? AND provider=? AND environment='live' AND status='verified' AND activation_at_ms<=? AND (expiry_at_ms IS NULL OR expiry_at_ms>?)")
  .bind(merchant.merchantId,provider,Date.now(),Date.now()).first<{id:number}>();
 if(!account)return {kind:"rejected",status:403,reason:"Merchant unavailable"};
 const tx=claim.transaction_id.trim(),reference=tx.toLowerCase();
 const existing=await db.prepare("SELECT id FROM payment_reference_registry WHERE normalized_reference=?").bind(reference).first();
 if(existing)return {kind:"duplicate"};
 // Older rows may predate the shared reference registry.
 const previous=await db.prepare("SELECT id FROM payments WHERE lower(trim(transaction_id))=? OR lower(trim(reference))=? LIMIT 1").bind(reference,reference).first();
 if(previous)return {kind:"duplicate"};
 const match=await resolvePaybillCustomerCode(db,claim.client_code);
 if(match.matched)return {kind:"matched",customerId:match.customerId};
 const receipt="UNM-"+crypto.randomUUID();
 const amount=Number(claim.amount);
 const notes=JSON.stringify({merchant_account_id:merchant.merchantId,verification_source:verification.verificationSource,match_reason:match.reason});
 try{
  // No INSERT OR IGNORE: a concurrent reference reservation must abort the
  // entire D1 batch, not create a second unmatched receipt.
  await db.batch([
   db.prepare("INSERT INTO payment_reference_registry(normalized_reference,source_type,source_id) VALUES(?,'unmatched_payment',?)").bind(reference,receipt),
   db.prepare("INSERT INTO unmatched_payments(receipt_number,entered_customer_code,amount,payment_method,transaction_reference,notes,status,created_by) VALUES(?,?,?,?,?,?,'unmatched',NULL)")
    .bind(receipt,claim.client_code,amount,claim.provider,tx,notes),
   db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(NULL,'payment.unmatched.provider_verified','payments','unmatched_payment',?,?)")
    .bind(receipt,JSON.stringify({gateway:claim.provider,amount,verification_source:verification.verificationSource,merchant_account_id:merchant.merchantId,match_reason:match.reason}))
  ]);
  return {kind:"unmatched",receiptNumber:receipt};
 }catch{
  // Confirm a duplicate against durable state; do not mislabel unrelated
  // database errors or acknowledge a failed write as a received payment.
  const conflict=await db.prepare("SELECT id FROM payment_reference_registry WHERE normalized_reference=?").bind(reference).first();
  if(conflict)return {kind:"duplicate"};
  throw new Error("Verified unmatched payment could not be recorded");
 }
}

/** Delegate only independently verified, pre-bound live orders to the existing
 * settlement engine. No invoice selection from callback-controlled IDs.
 * The engine currently rejects posting until its atomic order boundary is ready.
 */
export async function settleMatchedProviderPayment(
 env:PaymentPolicyEnv,
 input:{claim:PaymentClaim;merchant:MerchantIdentity;authorization:string;inquiry:InquiryAdapter;internalOrderId:string}
){
 const db=env.DB;
 const {claim,merchant}=input;
 const policy=await readPaymentPolicy(env);
 const allowed=permitsGateway(policy,claim.provider==="bkash"?"BKASH_PAYBILL":"NAGAD_PAYBILL")&&permitsFeature(policy,"live_mode")&&permitsFeature(policy,"auto_settlement_renewal");
 if(!allowed)throw new SettlementError("Central policy denied",403);
 if(merchant.environment!=="live")throw new SettlementError("Live evidence required",403);
 const verification=await verifyProviderPayment({...input,mode:"inquiry"});
 if(verification.kind!=="live_verified"||verification.transactionId!==claim.transaction_id)
  throw new SettlementError("Independent live verification required",503);
 const provider=claim.provider==="bkash"?"BKASH_PAYBILL":"NAGAD_PAYBILL";
 const account=await db.prepare("SELECT id FROM payment_merchant_accounts WHERE id=? AND provider=? AND environment='live' AND status='verified' AND activation_at_ms<=? AND (expiry_at_ms IS NULL OR expiry_at_ms>?)").bind(merchant.merchantId,provider,Date.now(),Date.now()).first();
 if(!account)throw new SettlementError("Merchant unavailable",403);
 const match=await resolvePaybillCustomerCode(db,claim.client_code);
 if(!match.matched)throw new SettlementError("Customer requires unmatched review",409);
 const order=await db.prepare("SELECT invoice_id,customer_id,amount_minor,currency,provider_transaction_id FROM payment_checkout_attempts WHERE internal_order_id=? AND merchant_account_id=? AND gateway=? AND environment='live' AND status='verified'").bind(input.internalOrderId,merchant.merchantId,claim.provider).first<{invoice_id:number;customer_id:number;amount_minor:number;currency:string;provider_transaction_id:string}>();
 if(!order||order.customer_id!==match.customerId||order.amount_minor!==Math.round(Number(claim.amount)*100)||order.currency!=="BDT"||order.provider_transaction_id!==claim.transaction_id)
  throw new SettlementError("Verified order binding required",409);
 return PaymentSettlementEngine.processIncomingPayment(env,{
 gateway:claim.provider,invoiceId:order.invoice_id,customerId:match.customerId,
 amount:Number(claim.amount),transactionId:claim.transaction_id,
 verificationSource:verification.verificationSource,verifiedByServer:true,
 currency:"BDT",internalOrderId:input.internalOrderId
 });
}
/** Owner-approved 2027-01-02: one verified bKash PayBill payment that pays
 * every open bill of one customer, oldest first. The provider proof is checked
 * once for the whole amount; each bill then needs its own verified order row,
 * and the first part keeps the provider TrxId so it stays globally unique. */
export async function settleMatchedProviderPaymentParts(
 env:PaymentPolicyEnv,
 input:{claim:PaymentClaim;merchant:MerchantIdentity;authorization:string;inquiry:InquiryAdapter;internalOrderId:string},
 parts:{internalOrderId:string;transactionId:string;invoiceId:number;amountMinor:number}[]
){
 const db=env.DB;
 const {claim,merchant}=input;
 if(claim.provider!=="bkash"||parts.length<2||parts.length>12)throw new SettlementError("Multi-bill settlement is bKash PayBill only",403);
 const policy=await readPaymentPolicy(env);
 if(!permitsGateway(policy,"BKASH_PAYBILL")||!permitsFeature(policy,"live_mode")||!permitsFeature(policy,"auto_settlement_renewal"))throw new SettlementError("Central policy denied",403);
 if(merchant.environment!=="live")throw new SettlementError("Live evidence required",403);
 if(parts[0].internalOrderId!==input.internalOrderId||parts[0].transactionId!==claim.transaction_id)throw new SettlementError("First part must carry the provider transaction",409);
 if(parts.reduce((t,x)=>t+x.amountMinor,0)!==Math.round(Number(claim.amount)*100))throw new SettlementError("Parts must add up to the verified amount",409);
 const verification=await verifyProviderPayment({...input,mode:"inquiry"});
 if(verification.kind!=="live_verified"||verification.transactionId!==claim.transaction_id)
  throw new SettlementError("Independent live verification required",503);
 const account=await db.prepare("SELECT id FROM payment_merchant_accounts WHERE id=? AND provider='BKASH_PAYBILL' AND environment='live' AND status='verified' AND activation_at_ms<=? AND (expiry_at_ms IS NULL OR expiry_at_ms>?)").bind(merchant.merchantId,Date.now(),Date.now()).first();
 if(!account)throw new SettlementError("Merchant unavailable",403);
 const match=await resolvePaybillCustomerCode(db,claim.client_code);
 if(!match.matched)throw new SettlementError("Customer requires unmatched review",409);
 for(const part of parts){
  const order=await db.prepare("SELECT invoice_id,customer_id,amount_minor,currency,provider_transaction_id FROM payment_checkout_attempts WHERE internal_order_id=? AND merchant_account_id=? AND gateway='bkash' AND environment='live' AND status='verified'")
   .bind(part.internalOrderId,merchant.merchantId).first<{invoice_id:number;customer_id:number;amount_minor:number;currency:string;provider_transaction_id:string}>();
  if(!order||order.customer_id!==match.customerId||order.invoice_id!==part.invoiceId||order.amount_minor!==part.amountMinor||order.currency!=="BDT"||order.provider_transaction_id!==part.transactionId)
   throw new SettlementError("Verified order binding required",409);
 }
 return PaymentSettlementEngine.processIncomingPaymentParts(env,parts.map(part=>({
  gateway:"bkash" as const,invoiceId:part.invoiceId,customerId:match.customerId,
  amount:part.amountMinor/100,transactionId:part.transactionId,
  verificationSource:verification.verificationSource,verifiedByServer:true as const,
  currency:"BDT" as const,internalOrderId:part.internalOrderId
 })));
}
