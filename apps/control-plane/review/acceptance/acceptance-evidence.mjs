import {verifiedRenewalTarget} from '../../subscription-terms.mjs';
const require=(ok,message)=>{if(!ok)throw Error(message)};
const same=(actual,expected,keys)=>keys.every(k=>actual[k]===expected[k]);
const hash=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),v=>v.toString(16).padStart(2,'0')).join('');
const identityKeys=['order_code','tenant_id','invoice_id','issuer_tenant_id','provider','merchant_account_id','transaction_id','normalized_reference','amount_minor','currency','evidence_kind'];
const quoteKeys=['receipt_id','quote_id','quote_sha256','verified_at_ms','term_unit','term_quantity','policy_revision'];
/** Review only. Existing merchant verifier MUST authenticate evidence before
 * invocation. trusted server verifiedAt means first acceptance, NOT payment
 * occurrence. Replay from immutable prior issuer outbox+extension only. */
export async function prepareAcceptanceReview(env,{order,quote,verified,verifiedAt,prior}){
 require(env?.SAAS_DYNAMIC_TERMS_MODE==='isolated-review-v1','Default OFF');
 require(verified&&['live_verified','callback_authenticated'].includes(verified.evidence_kind),'Verified receipt required');
 require(order&&quote&&same(order,quote,['tenant_id','invoice_id','issuer_tenant_id','amount_minor','currency'])&&same(order,verified,['order_code','tenant_id','invoice_id','issuer_tenant_id','provider','merchant_account_id','amount_minor','currency']),'Order scope mismatch');
 require(verified.normalized_reference===verified.transaction_id?.toLowerCase()&&/^[a-zA-Z0-9._/-]{4,100}$/.test(verified.transaction_id),'Reference mismatch');
 require(await hash(quote.snapshot_json)===quote.snapshot_sha256,'Quote digest mismatch');
 const snap=JSON.parse(quote.snapshot_json),scope={tenant_id:order.tenant_id,issuer_tenant_id:order.issuer_tenant_id,service_id:quote.service_id,plan_id:quote.plan_id,plan_revision:snap.plan_revision};
 require(snap.amount_minor===quote.amount_minor&&snap.currency===quote.currency&&snap.policy_revision===quote.policy_revision&&snap.quoted_at_ms===quote.quoted_at_ms&&snap.quote_expires_at_ms===quote.expires_at_ms,'Quote snapshot mismatch');
 const acceptedAt=prior?.outbox.paid_at_ms??verifiedAt,previous=prior?prior.outbox.previous_valid_until_ms:order.valid_until_ms;
 require(acceptedAt>=order.created_at_ms,'Acceptance before order');
 const target=verifiedRenewalTarget({scope,snapshot:snap,paid_at_ms:acceptedAt,current_expiry_ms:previous,verified_amount_minor:verified.amount_minor,verified_currency:verified.currency});
 const receiptId=prior?.outbox.receipt_id??crypto.randomUUID();
 const outbox={...Object.fromEntries(identityKeys.map(k=>[k,verified[k]])),receipt_id:receiptId,paid_at_ms:acceptedAt,previous_valid_until_ms:previous,valid_until_ms:target};
 const extension={receipt_id:receiptId,quote_id:quote.quote_id,quote_sha256:quote.snapshot_sha256,verified_at_ms:acceptedAt,term_unit:snap.term_unit,term_quantity:snap.term_quantity,policy_revision:snap.policy_revision};
 if(prior){
  require(same(prior.outbox,outbox,Object.keys(outbox))&&same(prior.extension,extension,quoteKeys),'Immutable replay conflict');
  return prior;
 }
 return {outbox,extension};
}
