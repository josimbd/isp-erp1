import {quoteSubscriptionRenewal,verifiedRenewalTarget} from '../subscription-terms.mjs';

const enabled=env=>env?.SAAS_DYNAMIC_TERMS_MODE==='isolated-review-v1';
const fail=message=>{throw Error(message)};
const hash=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),v=>v.toString(16).padStart(2,'0')).join('');
/** Review-only quote preparation. Not a router or auth boundary. Caller must
 * supply an existing authenticated tenant scope verified by the control-plane
 * Access membership, never request fields. No write/provider interaction. */
export async function prepareReviewQuote(env,{principalTenant,issuer,subscriptionId,unit,quantity,now,expires}){
 if(!enabled(env))fail('Dynamic terms default OFF');
 const db=env.CONTROL_DB;
 if(!db||!principalTenant||!issuer||!subscriptionId)fail('Qualified control-plane scope required');
 const p=await db.prepare(`SELECT p.*,s.tenant_id subscription_tenant FROM saas_subscriptions s
 JOIN saas_service_plans sp ON sp.tenant_id=s.catalog_tenant_id AND sp.service_id=s.service_id AND sp.plan_id=s.plan_id
 JOIN saas_services sv ON sv.tenant_id=sp.tenant_id AND sv.service_id=sp.service_id
 JOIN saas_tenants t ON t.tenant_id=s.tenant_id JOIN saas_tenants c ON c.tenant_id=sp.tenant_id
 JOIN saas_subscription_terms_versions p ON p.issuer_tenant_id=sp.tenant_id AND p.service_id=sp.service_id AND p.plan_id=sp.plan_id
 WHERE s.tenant_id=? AND s.catalog_tenant_id=? AND s.subscription_id=? AND s.status<>'cancelled'
 AND t.state='active' AND c.state='active' AND sp.enabled=1 AND sv.enabled=1
 AND p.subject_tenant_id IN(s.tenant_id,s.catalog_tenant_id)
 ORDER BY (p.subject_tenant_id=s.tenant_id) DESC,p.revision DESC LIMIT 1`).bind(principalTenant,issuer,subscriptionId).first();
 if(!p||p.enabled!==1)fail('Qualified pricing policy unavailable');
 const plan=await db.prepare('SELECT revision FROM saas_service_plans WHERE tenant_id=? AND service_id=? AND plan_id=? AND enabled=1').bind(issuer,p.service_id,p.plan_id).first();
 if(!plan||plan.revision!==p.plan_revision)fail('Stale policy plan revision');
 const scope={tenant_id:principalTenant,issuer_tenant_id:issuer,service_id:p.service_id,plan_id:p.plan_id,plan_revision:p.plan_revision};
 const snapshot=quoteSubscriptionRenewal({scope,policy:{...scope,enabled:true,policy_revision:p.revision,currency:p.currency,monthly_price_minor:p.monthly_price_minor,discount_rules:JSON.parse(p.discount_rules_json)},unit,quantity,quoted_at_ms:now,quote_expires_at_ms:expires});
 const snapshot_json=JSON.stringify(snapshot);
 return Object.freeze({snapshot_json,snapshot_sha256:await hash(snapshot_json),subject_tenant_id:p.subject_tenant_id,status:'REVIEW_ONLY',payment_available:false});
}
/** Only compare existing immutable quote to a separately authenticated receipt.
 * A caller must pass independently VERIFIED provider evidence and prior expiry
 * from the existing receipt/outbox authority. Current provider API lacks a
 * verified paid timestamp, so this helper is not dispatched by any live route. */
export async function reviewReceiptTarget(env,{principalTenant,issuer,invoiceId,receipt,previousExpiry}){
 if(!enabled(env))fail('Dynamic terms default OFF');
 if(!receipt||!['live_verified','callback_authenticated'].includes(receipt.evidence_kind)||receipt.tenant_id!==principalTenant||receipt.issuer_tenant_id!==issuer||receipt.invoice_id!==invoiceId)fail('Receipt scope mismatch');
 const q=await env.CONTROL_DB.prepare('SELECT * FROM saas_subscription_renewal_quotes WHERE tenant_id=? AND issuer_tenant_id=? AND invoice_id=?').bind(principalTenant,issuer,invoiceId).first();
 if(!q||await hash(q.snapshot_json)!==q.snapshot_sha256)fail('Quote integrity unavailable');
 const snapshot=JSON.parse(q.snapshot_json);
 if(snapshot.policy_revision!==q.policy_revision||snapshot.amount_minor!==q.amount_minor||snapshot.currency!==q.currency||snapshot.quoted_at_ms!==q.quoted_at_ms||snapshot.quote_expires_at_ms!==q.expires_at_ms)fail('Quote snapshot mismatch');
 const scope={tenant_id:principalTenant,issuer_tenant_id:issuer,service_id:q.service_id,plan_id:q.plan_id,plan_revision:snapshot.plan_revision};
 return {status:'REVIEW_ONLY',valid_until_ms:verifiedRenewalTarget({scope,snapshot,paid_at_ms:receipt.paid_at_ms,current_expiry_ms:previousExpiry,verified_amount_minor:receipt.amount_minor,verified_currency:receipt.currency})};
}
