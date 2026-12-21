// Private upay-only settlement path. The legacy payment_settlements.gateway
// CHECK does not admit upay. Do not rewrite it or masquerade as another PGW.
// The existing canonical payment, receipt, reference registry, ledger and
// expiry records are used; the upay verified run is its separate settlement
// evidence, atomically marked settled in the same D1 batch.
import {upayCohortAvailable,upayRunKey,upayControlKey,UPAY_TEST_LEDGER,UPAY_TEST_SOURCE,readUpay,type UpayEnv,type UpayRun} from "./upay-sandbox-model.server";
import {readPaymentPolicy,permitsFeature,permitsGateway} from "./payment-tenant-policy.server";
export async function settleVerifiedUpaySandbox(e:UpayEnv,t:string,id:string,ordinaryFence:string,ordinaryBindings:unknown[]){
 if(!upayCohortAvailable(e,t))throw Error("UPAY_ERP_SANDBOX_DENIED");
 const policy=await readPaymentPolicy(e);if(!permitsGateway(policy,"UPAY_CHECKOUT")||!permitsFeature(policy,"auto_settlement_renewal"))throw Error("UPAY_ERP_SANDBOX_DENIED");
 const stored=await readUpay<UpayRun>(e,upayRunKey(t,id));
 if(!stored||stored.value.kind!=="erp")throw Error("UPAY_ERP_PROOF_REQUIRED");
 const r=stored.value;
 if(r.status==="settled"&&r.paymentKey)return r.paymentKey;
 if(r.status!=="verified"||!Number.isSafeInteger(r.customerId)||!Number.isSafeInteger(r.invoiceId)||!r.customerCode||!r.sessionId||!/^[A-Za-z0-9_-]{1,100}$/.test(r.sessionId)||!Number.isSafeInteger(r.amountMinor)||r.amountMinor<100||r.amountMinor>10000000000)throw Error("UPAY_ERP_PROOF_REQUIRED");
 const account=await e.DB.prepare("SELECT id FROM finance_accounts WHERE account_name=? COLLATE NOCASE AND status='active'").bind(UPAY_TEST_LEDGER).first<{id:number}>();
 if(!account)throw Error("UPAY_ERP_TEST_LEDGER_UNAVAILABLE");
 // Test transaction only; provider session is unique within the authenticated
 // UAT merchant. Prefix prevents collision with real provider references.
 const reference="UPAY-SANDBOX-"+r.sessionId,paymentKey=crypto.randomUUID(),amount=r.amountMinor/100;
 const paymentLookup="(SELECT id FROM payments WHERE transaction_id=?)";
 const next={...r,status:"settled",paymentKey,updatedAt:new Date().toISOString()};
 // Guard the exact persisted proof, active mode, credential revision and
 // explicitly approved client inside the same atomic batch. If the payment
 // insert selects zero rows, the NOT NULL ledger reference causes rollback.
 const scopeFence="EXISTS(SELECT 1 FROM settings ctrl WHERE ctrl.key=? AND json_valid(ctrl.value) AND json_extract(ctrl.value,'$.environment')='sandbox' AND json_extract(ctrl.value,'$.enabled')=1 AND json_extract(ctrl.value,'$.erpEnabled')=1 AND json_extract(ctrl.value,'$.profileId')=? AND json_extract(ctrl.value,'$.revision')=?) AND EXISTS(SELECT 1 FROM settings prof WHERE prof.key=? AND json_valid(prof.value) AND COALESCE(json_extract(prof.value,'$.metadata.updatedAt'),json_extract(prof.value,'$.metadata.createdAt'))=?) AND EXISTS(SELECT 1 FROM bkash_v2_erp_test_customers x WHERE x.tenant_id=? AND x.customer_id=c.id AND x.client_code=c.client_code COLLATE BINARY AND c.client_code=? COLLATE BINARY) AND EXISTS(SELECT 1 FROM settings proof WHERE proof.key=? AND proof.value=?)";
 const profileKey="payments:global-vault:v2:"+t+":UPAY_CHECKOUT:sandbox:"+r.profileId;
 await e.DB.batch([
  e.DB.prepare("INSERT INTO payment_reference_registry(normalized_reference,source_type,source_id) VALUES(?,'payment',?)").bind(reference.toLowerCase(),paymentKey),
  e.DB.prepare("INSERT INTO payments(invoice_id,customer_id,amount,discount_amount,payment_method,transaction_id,reference,payment_status,approved_at) SELECT i.id,i.customer_id,?,0,'upay',?,?,'completed',datetime('now') FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=? AND i.customer_id=? AND i.archived_at IS NULL AND c.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue') AND NOT EXISTS(SELECT 1 FROM payments p WHERE p.invoice_id=i.id AND p.payment_status='pending') AND ROUND((i.amount-COALESCE((SELECT SUM(p.amount+COALESCE(p.discount_amount,0)) FROM payments p WHERE p.invoice_id=i.id AND p.customer_id=i.customer_id AND p.payment_status='completed'),0))*100)=? AND NOT EXISTS(SELECT 1 FROM payments WHERE lower(trim(reference))=? OR lower(trim(transaction_id))=?) AND "+scopeFence+" AND "+ordinaryFence).bind(amount,paymentKey,reference,r.invoiceId,r.customerId,r.amountMinor,reference.toLowerCase(),reference.toLowerCase(),upayControlKey(t),r.profileId,r.revision,profileKey,r.revision,t,r.customerCode,upayRunKey(t,id),stored.raw,...ordinaryBindings),
  e.DB.prepare("INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by) VALUES(?,'in',?,'BDT','customer_payment','payment',CAST("+paymentLookup+" AS TEXT),'UPAY SANDBOX — test money only',NULL)").bind(account.id,amount,paymentKey),
  e.DB.prepare("UPDATE invoices SET status='paid',paid_date=datetime('now') WHERE id=? AND customer_id=? AND EXISTS(SELECT 1 FROM payments WHERE transaction_id=? AND invoice_id=invoices.id AND customer_id=invoices.customer_id AND payment_status='completed')").bind(r.invoiceId,r.customerId,paymentKey),
  e.DB.prepare("UPDATE customers SET expire_date=date(MAX(COALESCE(date(expire_date),date('now','+6 hours')),date('now','+6 hours')),'+'||(SELECT p.duration_days FROM invoices i JOIN packages p ON p.id=i.package_id WHERE i.id=? AND i.customer_id=customers.id)||' days'),updated_at=datetime('now') WHERE id=? AND archived_at IS NULL AND COALESCE(is_vip,0)=0 AND (expire_date IS NULL OR trim(expire_date)='' OR date(expire_date) IS NOT NULL) AND EXISTS(SELECT 1 FROM invoices i JOIN packages p ON p.id=i.package_id WHERE i.id=? AND i.customer_id=customers.id AND i.archived_at IS NULL AND i.status='paid' AND i.package_id=customers.package_id AND typeof(p.duration_days)='integer' AND p.duration_days BETWEEN 1 AND 3650) AND EXISTS(SELECT 1 FROM payments WHERE transaction_id=? AND customer_id=customers.id AND payment_status='completed')").bind(r.invoiceId,r.customerId,r.invoiceId,paymentKey),
  e.DB.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND value=?").bind(JSON.stringify(next),upayRunKey(t,id),stored.raw),
  e.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(NULL,'payment.upay_sandbox.auto_settled','payments','payment',CAST("+paymentLookup+" AS TEXT),?)").bind(paymentKey,JSON.stringify({gateway:"upay",environment:"sandbox",amount,orderId:id,customerId:r.customerId,verificationSource:UPAY_TEST_SOURCE,network:"ERP_SANDBOX_NO_NETWORK"}))
 ]);
 return paymentKey;
}
