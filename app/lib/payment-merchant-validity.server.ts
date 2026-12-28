import type {PaymentValidity} from "./payment-validity.ts";
export type ValidityMerchant={id:number;provider:string;environment:string;branch_id:number;pop_id:number|null;status:string;activation_at_ms:number|null;expiry_at_ms:number|null};
// The caller verifies staff, central policy and branch/POP scope. Only metadata
// changes; merchant status, keys, active settings and payment records are fixed.
export async function updateMerchantValidity(db:D1Database,t:string,row:ValidityMerchant,validity:PaymentValidity,staffId:number){
 const isV2=row.provider==="BKASH_TOKENIZED_CHECKOUT";
 const v2Guard=isV2?" AND NOT EXISTS(SELECT 1 FROM bkash_v2_transactions WHERE tenant_id=? AND merchant_account_id=? AND status IN('creating','create_unknown','initiated','executing','query_pending','cancel_review','mismatch','verified'))":"";
 const update=db.prepare("UPDATE payment_merchant_accounts SET activation_at_ms=?,expiry_at_ms=?,updated_by=?,updated_at=datetime('now') WHERE id=? AND provider=? AND environment=? AND branch_id=? AND pop_id IS ? AND status=? AND activation_at_ms IS ? AND expiry_at_ms IS ? AND NOT EXISTS(SELECT 1 FROM payment_gateway_extended_scopes WHERE merchant_account_id=? AND tenant_id<>?) AND NOT EXISTS(SELECT 1 FROM payment_checkout_attempts WHERE merchant_account_id=? AND status IN('draft','pending','initiated','verified','review'))"+v2Guard).bind(validity.activationAtMs,validity.expiryAtMs,staffId,row.id,row.provider,row.environment,row.branch_id,row.pop_id,row.status,row.activation_at_ms,row.expiry_at_ms,row.id,t,row.id,...(isV2?[t,row.id]:[]));
 const audit=db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) SELECT ?,'payments.merchant.validity_saved','payments','merchant_account',?,?,? WHERE changes()=1").bind(staffId,String(row.id),JSON.stringify({activationAtMs:row.activation_at_ms,expiryAtMs:row.expiry_at_ms}),JSON.stringify(validity));
 const result=await db.batch([update,audit]);
 return result[0].meta.changes===1&&result[1].meta.changes===1;
}
