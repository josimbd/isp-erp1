import {erpTestProofSql,requireTest,TEST_SOURCE,TEST_LEDGER,type TestEnv} from "./bkash-v2-erp-test-policy.server";
import {stageScope,STAGE_TENANT,type StageEnv} from "./bkash-v2-stage-policy.server";
import {paymentPortalTenant,readPaymentPolicy,permitsGateway,permitsFeature,permitsMerchantPortal,merchantPortalScopeSql,merchantPortalScopeBindings,type PaymentPolicyEnv} from "./payment-tenant-policy.server";
/**
 * JupiterBD PaymentSettlementEngine.
 *
 * This is the single settlement service for the EXISTING payments and invoices.
 * It does not duplicate the payments ledger, change active gateway URLs or
 * accept unverified callbacks. No private router/PPPoE action is performed.
 */
import {hasPermission,type StaffSession} from "./auth.server";
import {linkedCustomerRouter} from "./customer-connection.server";

import {SETTLEMENT_GATEWAYS,type SettlementGateway,type SettlementMode} from "./payment-settlement.constants";
export const adminSession=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
const validGateway=(v:unknown):v is SettlementGateway=>SETTLEMENT_GATEWAYS.includes(v as SettlementGateway);
export const gatewayFromMethod=(m:string):SettlementGateway|null=>{
 const value=m.toLowerCase().trim().replace(/[\s-]+/g,"_");
 if(value==="manual_send_money"||value==="send_money")return "manual_send_money";
 if(value==="ssl_commerz"||value==="sslcommerz")return "sslcommerz";
 return validGateway(value)?value:null;
};
export const directMerchantFence=`((? IS NOT NULL AND m.branch_id=? AND NOT EXISTS(
 SELECT 1 FROM tariff_direct_pop_merchants x JOIN tariff_merchant_owners o ON o.merchant_id=x.merchant_id WHERE x.merchant_id=m.id AND o.owner='local'))
 OR (? IS NULL AND m.pop_id IS NULL AND EXISTS(SELECT 1 FROM tariff_direct_pop_merchants g JOIN pops h ON h.id=g.pop_id
 WHERE g.merchant_id=m.id AND h.id=? AND h.branch_id IS NULL AND h.status='active' AND h.archived_at IS NULL)))`;
export async function merchantReceivesCustomer(db:D1Database,merchant:number,branch:number|null,pop:number|null){
 const match=await db.prepare("SELECT m.branch_id FROM payment_merchant_accounts m WHERE m.id=? AND (m.pop_id IS NULL OR m.pop_id IS ?) AND "+directMerchantFence)
 .bind(merchant,pop,branch,branch,branch,pop).first<{branch_id:number}>();
 return match?.branch_id??null;
}
export async function getSettlementMode(db:D1Database,gateway:SettlementGateway):Promise<SettlementMode>{
 const row=await db.prepare("SELECT settlement_mode FROM payment_gateway_settlement_modes WHERE gateway=?")
  .bind(gateway).first<{settlement_mode:string}>();
 // Fail closed when migration / configuration is incomplete.
 return row?.settlement_mode==="auto"?"auto":"manual";
}
type PaymentRow={id:number;invoice_id:number;customer_id:number;amount:number;discount_amount:number;payment_method:string;payment_status:string;entry_by:number|null;received_by:number|null;reference:string|null;transaction_id:string|null;payer_phone:string|null;};
const legalId=(n:unknown)=>typeof n==="number"&&Number.isSafeInteger(n)&&n>0;
const money=(n:unknown)=>typeof n==="number"&&Number.isFinite(n)&&n>0&&n<=100_000_000&&Number(n.toFixed(2))===n;
const audit=(data:unknown)=>JSON.stringify(data).slice(0,2000);

export async function getPaymentSettlementScope(db:D1Database,customerId:number,actor:StaffSession|null){
 const link=await linkedCustomerRouter(db,customerId);
 if(!actor)return {allowed:true,branch_id:link?.branch_id??null,pop_id:link?.pop_id??null};
 if(adminSession(actor))return {allowed:true,branch_id:link?.branch_id??null,pop_id:link?.pop_id??null};
 if(!link?.branch_id)return {allowed:false,branch_id:null,pop_id:null};
 const assigned=await db.prepare("SELECT 1 AS ok FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND (pop_id IS NULL OR (? IS NOT NULL AND pop_id=?)) LIMIT 1")
 .bind(actor.staffId,link.branch_id,link.pop_id,link.pop_id).first();
 return {allowed:Boolean(assigned),branch_id:link.branch_id,pop_id:link.pop_id};
}
async function ensurePayment(db:D1Database,paymentId:number){
 const p=await db.prepare(
  "SELECT p.id,p.invoice_id,p.customer_id,(p.amount+p.advance_amount) AS amount,p.advance_amount,p.discount_amount,p.payment_method,p.payment_status,"+
  "p.entry_by,p.received_by,p.reference,p.transaction_id,p.payer_phone "+
  "FROM payments p JOIN invoices i ON i.id=p.invoice_id JOIN customers c ON c.id=p.customer_id "+
  "WHERE p.id=? AND i.customer_id=p.customer_id AND i.archived_at IS NULL AND c.archived_at IS NULL"
 ).bind(paymentId).first<PaymentRow>();
 return p;
}
/**
 * Read-only PayBill customer-code resolution. Never settles from a customer
 * code alone: the provider order and payment must be verified separately.
 * A missing, archived or ambiguous code is treated as unmatched.
 */
export async function resolvePaybillCustomerCode(db:D1Database,rawCode:string,strictKind?:"reference"|"phone"){
 // Strict SMS evidence matching uses the same canonical resolver but never
 // falls through from an explicitly supplied reference to a phone lookup.
 if(strictKind){
  const code=rawCode.trim();
  type Match={id:number;client_code:string;archived_at:string|null};
  const noMatch={matched:false as const,reason:"unknown_code" as const};
  if(!/^[A-Za-z0-9+][A-Za-z0-9._/+ -]{0,63}$/.test(code))return {matched:false as const,reason:"invalid_code" as const};
  let rows:Match[];
  if(strictKind==="reference"){
   rows=(await db.prepare("SELECT DISTINCT id,client_code,archived_at FROM (SELECT id,client_code,archived_at FROM customers WHERE trim(client_code)=? COLLATE NOCASE OR trim(username)=? COLLATE NOCASE UNION ALL SELECT c.id,c.client_code,c.archived_at FROM legacy_client_codes l JOIN customers c ON c.id=l.customer_id WHERE l.client_code=? COLLATE NOCASE) LIMIT 2").bind(code,code,code).all<Match>()).results||[];
  }else{
   const mobile=code.replace(/[ -]/g,"").replace(/^\+/,"").replace(/^88(?=01)/,"");
   if(!/^01[3-9][0-9]{8}$/.test(mobile))return noMatch;
   const normalized="replace(replace(replace(trim(phone),' ',''),'-',''),'+','')";
   rows=(await db.prepare("SELECT id,client_code,archived_at FROM customers WHERE archived_at IS NULL AND "+normalized+" IN (?,?) LIMIT 2").bind(mobile,"88"+mobile).all<Match>()).results||[];
  }
  if(rows.length>1)return {matched:false as const,reason:"ambiguous_code" as const};
  return rows.length===1&&rows[0].archived_at===null&&rows[0].client_code?{matched:true as const,customerId:rows[0].id,customerCode:rows[0].client_code}:noMatch;
 }
 // DB must be the authenticated installation's isolated business binding.
 const code=rawCode.trim();
 if(!/^[A-Za-z0-9+][A-Za-z0-9._/+ -]{0,63}$/.test(code))
  return {matched:false as const,reason:"invalid_code" as const};
 type Match={id:number;client_code:string};
 const result=(rows:Match[])=>rows.length===1
  ? {matched:true as const,customerId:rows[0].id,customerCode:rows[0].client_code}
  : {matched:false as const,reason:rows.length?"ambiguous_code" as const:"unknown_code" as const};
 const current=(await db.prepare("SELECT id,client_code FROM customers WHERE trim(client_code)=? COLLATE NOCASE AND archived_at IS NULL LIMIT 2").bind(code).all<Match>()).results||[];
 if(current.length)return result(current);
 // A reserved code belonging to an archived owner must not fall through.
 const legacy=(await db.prepare("SELECT l.customer_id AS id,c.client_code,c.archived_at FROM legacy_client_codes l LEFT JOIN customers c ON c.id=l.customer_id WHERE l.client_code=? COLLATE NOCASE LIMIT 2").bind(code).all<Match & {archived_at:string|null}>()).results||[];
 if(legacy.length)return legacy.length===1&&legacy[0].archived_at===null&&legacy[0].client_code?result(legacy):{matched:false as const,reason:"unknown_code" as const};
 const usernames=(await db.prepare("SELECT id,client_code FROM customers WHERE username=? COLLATE NOCASE AND archived_at IS NULL LIMIT 2").bind(code).all<Match>()).results||[];
 if(usernames.length)return result(usernames);
 const compact=code.replace(/[ -]/g,"").replace(/^\+/,"");
 const mobile=/^8801[3-9][0-9]{8}$/.test(compact)?"0"+compact.slice(3):compact;
 if(!/^01[3-9][0-9]{8}$/.test(mobile))return result([]);
 const normalized="replace(replace(replace(trim(phone),' ',''),'-',''),'+','')";
 const matches=(await db.prepare("SELECT id,client_code FROM customers WHERE archived_at IS NULL AND "+normalized+" IN (?,?) LIMIT 2").bind(mobile,"88"+mobile).all<Match>()).results||[];
 if(matches.length>1)return {matched:false as const,reason:"ambiguous_code" as const,error:"Ambiguous / Multiple accounts found. Please enter your specific Client Code"};
 return result(matches);
}


/**
 * Resolve an outstanding invoice for a PayBill customer code without posting
 * funds. A verified provider transaction must still bind the selected invoice
 * and amount before the settlement engine can be invoked.
 */
export async function resolvePaybillOutstandingInvoices(db:D1Database,rawCode:string){
 const customer=await resolvePaybillCustomerCode(db,rawCode);
 if(!customer.matched)return {...customer,invoices:[]};
 const rows=await db.prepare(
  "SELECT i.id,i.invoice_number,i.amount,i.status,"+
  "COALESCE((SELECT SUM(p.amount+COALESCE(p.discount_amount,0)) FROM payments p "+
  "WHERE p.invoice_id=i.id AND p.customer_id=i.customer_id AND p.payment_status='completed'),0) AS paid "+
  "FROM invoices i WHERE i.customer_id=? AND i.archived_at IS NULL "+
  "ORDER BY i.id DESC LIMIT 100"
 ).bind(customer.customerId).all<{id:number;invoice_number:string;amount:number;status:string;paid:number}>();
 const invoices=(rows.results||[]).map(i=>({
  invoiceId:i.id,invoiceNumber:i.invoice_number,
  outstandingAmount:Math.max(0,Math.round((i.amount-i.paid)*100)/100)
 })).filter(i=>i.outstandingAmount>0);
 return {...customer,invoices};
}

export class SettlementError extends Error{
 constructor(message:string,readonly status=400){super(message);}
}
async function approveOrReject(
 db:D1Database,paymentId:number,actor:StaffSession|null,decision:"approve"|"reject",
 autoVerified=false,reason=""
){
 if(!legalId(paymentId))throw new SettlementError("Invalid payment id");
 if(actor&&!hasPermission(actor,"billing.collect"))throw new SettlementError("billing.collect permission required",403);
 const p=await ensurePayment(db,paymentId);
 if(!p)throw new SettlementError("Payment/invoice/customer not found",404);
 if(p.payment_status!=="pending")throw new SettlementError("Payment already processed",409);
 if(actor&&(p.entry_by===actor.staffId||p.received_by===actor.staffId))
  throw new SettlementError("Maker/receiver cannot approve own payment",403);
 const gateway=gatewayFromMethod(p.payment_method);
 if(!gateway)throw new SettlementError("Unsupported gateway for settlement",409);
 const scope=await getPaymentSettlementScope(db,p.customer_id,actor);
 if(!scope.allowed)throw new SettlementError("Payment outside assigned branch/POP",403);
 const existing=await db.prepare(
   "SELECT id,status,settlement_mode,verified_at,verification_source FROM payment_settlements WHERE payment_id=?"
 ).bind(p.id).first<{id:number;status:string;settlement_mode:string;verified_at:string|null;verification_source:string|null}>();
 if(existing&&existing.status!=="pending")throw new SettlementError("Settlement is already finalized",409);
 if(autoVerified&&(!existing?.verified_at||!existing.verification_source))
  throw new SettlementError("Verified gateway evidence required for automatic settlement",409);
 if(!autoVerified&&!actor)throw new SettlementError("Staff approval required for manual settlement",403);
 const mode=existing?.settlement_mode==="auto"?"auto":"manual";
 if(autoVerified&&mode!=="auto")
   throw new SettlementError("Gateway is configured for manual approval",409);
 if(decision==="approve"){
  const account=await db.prepare("SELECT id FROM finance_accounts WHERE account_name=? COLLATE NOCASE AND status='active' LIMIT 1")
   .bind(p.payment_method).first<{id:number}>();
  if(!account)throw new SettlementError("Active matching finance account required",409);
  const settlementStatus=autoVerified?"auto_settled":"manual_settled";
  // Only an assigned unmatched receipt may use this additional renewal path.
  // Preserve ordinary cash approvals and the independent maker/checker gate.
  const assigned=await db.prepare("SELECT u.id FROM unmatched_payments u JOIN payment_reference_registry r ON r.source_type='payment' AND r.normalized_reference=lower(trim(u.transaction_reference)) JOIN payments p ON p.transaction_id=r.source_id WHERE p.id=? AND u.status='assigned_pending' AND u.assigned_customer_id=p.customer_id AND u.assigned_invoice_id=p.invoice_id LIMIT 2").bind(p.id).all<{id:number}>();
  const receipt=assigned.results.length===1?assigned.results[0]:null;

  const statements=[
   db.prepare(
    "INSERT OR IGNORE INTO payment_settlements(payment_id,invoice_id,customer_id,branch_id,pop_id,gateway,settlement_mode,status,amount,sender_number,transaction_id,requested_by) "+
    "SELECT ?,?,?,?,?,?,?,'pending',?,?,?,? WHERE EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status='pending')"
   ).bind(p.id,p.invoice_id,p.customer_id,scope.branch_id,scope.pop_id,gateway,"manual",p.amount,p.payer_phone,p.reference||p.transaction_id,p.entry_by,p.id),
   db.prepare(
    "UPDATE payments SET payment_status='completed',approved_by=?,approved_at=datetime('now') "+
    "WHERE id=? AND payment_status='pending' AND (entry_by IS NULL OR entry_by<>?) AND (received_by IS NULL OR received_by<>?) "+
    "AND EXISTS(SELECT 1 FROM payment_settlements WHERE payment_id=? AND status='pending')"
   ).bind(actor?.staffId??null,p.id,actor?.staffId??-1,actor?.staffId??-1,p.id),
   db.prepare(
    "UPDATE invoices SET status=CASE WHEN "+
    "(SELECT COALESCE(SUM(amount+discount_amount),0) FROM payments WHERE invoice_id=? AND payment_status='completed')>=amount THEN 'paid' "+
    "WHEN (SELECT COALESCE(SUM(amount+discount_amount),0) FROM payments WHERE invoice_id=? AND payment_status='completed')>0 THEN 'partial' ELSE 'unpaid' END,"+
    "paid_date=CASE WHEN (SELECT COALESCE(SUM(amount+discount_amount),0) FROM payments WHERE invoice_id=? AND payment_status='completed')>=amount "+
    "THEN datetime('now') ELSE NULL END WHERE id=? AND EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status='completed' AND approved_by IS ?)"
   ).bind(p.invoice_id,p.invoice_id,p.invoice_id,p.invoice_id,p.id,actor?.staffId??null),
   db.prepare(
    "INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by) "+
    "SELECT ?,'in',?,'BDT','customer_payment','payment',?,?,? WHERE EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status='completed' AND approved_by IS ?) "+
    "AND NOT EXISTS(SELECT 1 FROM finance_ledger_entries WHERE reference_type='payment' AND reference_id=? AND entry_type='customer_payment')"
   ).bind(account.id,p.amount,String(p.id),settlementStatus+" via "+gateway,actor?.staffId??null,p.id,actor?.staffId??null,String(p.id)),
   db.prepare(
    "UPDATE payment_settlements SET status=?,approved_by=?,approved_at=datetime('now'),updated_at=datetime('now') "+
    "WHERE payment_id=? AND status='pending' AND EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status='completed' AND approved_by IS ?)"
   ).bind(settlementStatus,actor?.staffId??null,p.id,p.id,actor?.staffId??null),
   db.prepare(
    "INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) "+
    "SELECT ?,'payment.settlement.'||?,'payments','payment',?,? WHERE EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status='completed' AND approved_by IS ?)"
   ).bind(actor?.staffId??null,settlementStatus,String(p.id),audit({gateway,mode,status:settlementStatus,reason:reason.slice(0,500),branch_id:scope.branch_id,pop_id:scope.pop_id}),p.id,actor?.staffId??null)
  ];
  if(receipt){
   // Place expiry before the invoice status change, while the invoice is still
   // open. changes() ties the write to this exact pending->completed transition.
   const installed=await db.prepare("SELECT 1 FROM sqlite_master WHERE type='view' AND name='wallet_client_service_limits'").first();
   const serviceLimit=installed?"AND NOT EXISTS(SELECT 1 FROM wallet_client_service_limits cap WHERE cap.id=customers.id AND cap.balance_minor<0 AND (cap.minus_renew=0 OR cap.balance_minor < -cap.limit_minor))":"";
   statements.splice(2,0,db.prepare(`UPDATE customers SET expire_date=date(MAX(COALESCE(date(expire_date),date('now','+6 hours')),date('now','+6 hours')),
     '+'||(SELECT pkg.duration_days FROM invoices i JOIN packages pkg ON pkg.id=i.package_id WHERE i.id=?)||' days'),updated_at=datetime('now')
     WHERE id=? AND archived_at IS NULL AND COALESCE(is_vip,0)=0 AND changes()=1
     ${serviceLimit}
     AND (expire_date IS NULL OR trim(expire_date)='' OR date(expire_date) IS NOT NULL)
     AND EXISTS(SELECT 1 FROM invoices i JOIN packages pkg ON pkg.id=i.package_id
       WHERE i.id=? AND i.customer_id=customers.id AND i.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue')
       AND i.package_id=customers.package_id AND typeof(pkg.duration_days)='integer' AND pkg.duration_days BETWEEN 1 AND 3650
       AND ROUND((SELECT COALESCE(SUM(amount+COALESCE(discount_amount,0)),0) FROM payments WHERE invoice_id=i.id AND customer_id=i.customer_id AND payment_status='completed')*100)>=ROUND(i.amount*100))`).bind(p.invoice_id,p.customer_id,p.invoice_id));
   statements.push(db.prepare("UPDATE unmatched_payments SET status='resolved',updated_at=datetime('now') WHERE id=? AND status='assigned_pending' AND EXISTS(SELECT 1 FROM payment_settlements WHERE payment_id=? AND status='manual_settled')").bind(receipt.id,p.id));
  }
  const result=await db.batch(statements);
  if(Number(result[1]?.meta?.changes||0)!==1||Number(result[receipt?5:4]?.meta?.changes||0)!==1)
   throw new SettlementError("Concurrent settlement changed; review ledger before retrying",409);
  let renewal:{state:string;version?:number}={state:"NOT_APPLICABLE"};
  if(receipt){
   try{
    const invoice=await db.prepare("SELECT status FROM invoices WHERE id=? AND customer_id=?").bind(p.invoice_id,p.customer_id).first<{status:string}>();
    if(invoice?.status==="paid"&&p.transaction_id)renewal=await queueVerifiedPaymentRenewal(db,p.customer_id,p.invoice_id,p.transaction_id,Number(result[2]?.meta?.changes||0)===1);
    else renewal={state:"NOT_FULLY_PAID"};
   }catch{
    renewal={state:"RENEWAL_REVIEW_REQUIRED"};
    await db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(NULL,'SKIPPED_MANUAL_BLOCK','payments','payment',?,?)").bind(String(p.id),audit({reason:"Manual settlement renewal guard unavailable"})).run().catch(()=>{});
   }
  }
  return {payment_id:p.id,status:settlementStatus,customer_id:p.customer_id,renewal,
   service_restore:"Only authenticated Router Agent ACK confirms service restoration."};
 }
 // Rejection writes no payment to the finance ledger and never changes the router.
 const statements=[
  db.prepare(
    "INSERT OR IGNORE INTO payment_settlements(payment_id,invoice_id,customer_id,branch_id,pop_id,gateway,settlement_mode,status,amount,sender_number,transaction_id,requested_by) "+
    "SELECT ?,?,?,?,?,?,?,'pending',?,?,?,? WHERE EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status='pending')"
  ).bind(p.id,p.invoice_id,p.customer_id,scope.branch_id,scope.pop_id,gateway,mode,p.amount,p.payer_phone,p.reference||p.transaction_id,p.entry_by,p.id),
  db.prepare("UPDATE payments SET payment_status='rejected',approved_by=?,approved_at=datetime('now') "+
    "WHERE id=? AND payment_status='pending' AND (entry_by IS NULL OR entry_by<>?) AND (received_by IS NULL OR received_by<>?) "+
    "AND EXISTS(SELECT 1 FROM payment_settlements WHERE payment_id=? AND status='pending')")
   .bind(actor?.staffId??null,p.id,actor?.staffId??-1,actor?.staffId??-1,p.id),
  db.prepare("UPDATE payment_settlements SET status='rejected',rejected_by=?,rejected_at=datetime('now'),reason=?,updated_at=datetime('now') "+
   "WHERE payment_id=? AND status='pending' AND EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status='rejected' AND approved_by IS ?)")
   .bind(actor?.staffId??null,reason.slice(0,500)||null,p.id,p.id,actor?.staffId??null),
  db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) "+
   "SELECT ?,'payment.settlement.rejected','payments','payment',?,? WHERE EXISTS(SELECT 1 FROM payments WHERE id=? AND payment_status='rejected' AND approved_by IS ?)")
   .bind(actor?.staffId??null,String(p.id),audit({reason:reason.slice(0,500),gateway}),p.id,actor?.staffId??null)
 ];
 const result=await db.batch(statements);
 if(Number(result[1]?.meta?.changes||0)!==1||Number(result[2]?.meta?.changes||0)!==1)
  throw new SettlementError("Concurrent rejection; refresh before retrying",409);
 return {payment_id:p.id,status:"rejected",customer_id:p.customer_id};
}
export const executeFinalSettlement=(db:D1Database,paymentId:number,actor:StaffSession|null,autoVerified=false)=>
 approveOrReject(db,paymentId,actor,"approve",autoVerified);
export const rejectManualSettlement=(db:D1Database,paymentId:number,actor:StaffSession,reason:string)=>
 approveOrReject(db,paymentId,actor,"reject",false,reason);

/**
 * PRIVATE API for a future provider adapter AFTER server-to-server verification.
 * This function is deliberately not exposed by a public webhook endpoint.
 * Caller must ensure merchant account, order ID, invoice, amount, currency,
 * provider transaction ID and signed verified-success state match precisely.
 */
export type VerifiedIncomingPayment={
  gateway:SettlementGateway;invoiceId:number;customerId:number;amount:number;
  transactionId:string;senderNumber?:string;verificationSource:string;
  verifiedByServer:true;currency:"BDT";internalOrderId:string;
  checkoutProvider?:"BKASH_TOKENIZED_CHECKOUT"|"NAGAD_CHECKOUT";
  stagingSandbox?:true;
  erpSandbox?:true;
};
/** Queue renewal only for a provable, acknowledged scheduled billing OFF.
 * The existing versioned queue and authenticated Router Agent ACK remain the
 * sole network authority. Missing or conflicting manual state means no ON.
 * Financial settlement is already durable; a network failure must not retry it.
 */
async function queueVerifiedPaymentRenewal(db:D1Database,customerId:number,invoiceId:number,paymentKey:string,expiryExtended:boolean){
 const record=async(reason:string)=>db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(NULL,'SKIPPED_MANUAL_BLOCK','payments','payment',?,?)")
  .bind(paymentKey,audit({customer_id:customerId,invoice_id:invoiceId,reason})).run();
 if(!expiryExtended){await record("Expiry renewal missing or ineligible");return {state:"SKIPPED_MANUAL_BLOCK" as const};}
 const mapping=await linkedCustomerRouter(db,customerId);
 if(!mapping){await record("Router mapping missing or ambiguous");return {state:"SKIPPED_MANUAL_BLOCK" as const};}
 const current=await db.prepare("SELECT version,requested_pppoe_username FROM customer_connection_control WHERE customer_id=? AND desired_state='off' AND sync_state='synced' AND last_synced_state='off' AND requested_by_staff_id IS NULL")
  .bind(customerId).first<{version:number;requested_pppoe_username:string|null}>();
 if(!current?.requested_pppoe_username||!legalId(current.version)){await record("No acknowledged automatic billing OFF");return {state:"SKIPPED_MANUAL_BLOCK" as const};}
 const next=current.version+1;
 const routerId=mapping.router_id;
 const result=await db.batch([
  db.prepare(`UPDATE customer_connection_control SET desired_state='on',sync_state='pending',
    version=version+1,requested_by_staff_id=NULL,requested_at=datetime('now'),
    last_error=NULL,retry_count=0,next_retry_at=NULL
    WHERE customer_id=? AND version=? AND desired_state='off' AND sync_state='synced'
      AND last_synced_state='off' AND requested_by_staff_id IS NULL AND requested_pppoe_username=?
      AND EXISTS(SELECT 1 FROM customer_connection_control_audit a
        WHERE a.customer_id=customer_connection_control.customer_id AND a.version=customer_connection_control.version
          AND a.action='requested' AND a.actor_staff_id IS NULL AND a.desired_state='off')
      AND NOT EXISTS(SELECT 1 FROM customer_connection_control_audit a
        WHERE a.customer_id=customer_connection_control.customer_id AND a.action='requested'
          AND a.actor_staff_id IS NOT NULL AND a.desired_state='off')
      AND EXISTS(SELECT 1 FROM customers c JOIN packages p ON p.id=c.package_id
        JOIN customer_mikrotik_service_desired d ON d.customer_id=c.id
        JOIN customer_mikrotik_service_state s ON s.customer_id=c.id
        JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)
        JOIN mikrotik_router_agent_tokens t ON t.router_id=r.id AND t.is_active=1
        WHERE c.id=customer_connection_control.customer_id AND c.archived_at IS NULL
          AND lower(trim(c.status))='active' AND lower(trim(c.billing_status))='active'
          AND lower(trim(c.protocol_type))='pppoe' AND date(c.expire_date)>date('now','+6 hours')
          AND trim(c.username)=customer_connection_control.requested_pppoe_username
          AND d.manual_override=0 AND d.desired_enabled=1 AND d.requested_by_staff_id IS NULL
          AND s.service_enabled=0 AND s.router_id=r.id AND s.pppoe_username=trim(c.username)
          AND r.id=? AND r.is_active=1 AND r.connection_mode='router_agent'
          AND NOT EXISTS(SELECT 1 FROM customer_network_devices n WHERE n.customer_id=c.id AND n.status!='retired' AND n.router_id IS NOT NULL AND n.router_id<>r.id)
          AND NOT EXISTS(SELECT 1 FROM customers o WHERE o.id<>c.id AND lower(trim(o.username))=lower(trim(c.username))))
      AND EXISTS(SELECT 1 FROM invoices i JOIN payments p ON p.invoice_id=i.id AND p.customer_id=i.customer_id
        WHERE i.id=? AND i.customer_id=customer_connection_control.customer_id AND i.status='paid'
          AND i.archived_at IS NULL AND p.transaction_id=? AND p.payment_status='completed')
      AND NOT EXISTS(SELECT 1 FROM invoices i WHERE i.customer_id=customer_connection_control.customer_id AND i.archived_at IS NULL
        AND i.status IN ('unpaid','partial','overdue') AND (date(i.due_date) IS NULL OR date(i.due_date)<date('now','+6 hours')))
      AND NOT EXISTS(SELECT 1 FROM mikrotik_agent_commands q WHERE q.customer_id=customer_connection_control.customer_id AND q.status='claimed')`)
   .bind(customerId,current.version,current.requested_pppoe_username,routerId,invoiceId,paymentKey),
  db.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
    VALUES(NULL,CASE WHEN changes()=1 THEN 'payment.renewal.queued' ELSE 'SKIPPED_MANUAL_BLOCK' END,'payments','payment',?,?)`)
   .bind(paymentKey,audit({customer_id:customerId,invoice_id:invoiceId,router_id:routerId,version:next})),
  // Same queue, operation and deduplication contract as enqueueMikrotikAgentCommand.
  db.prepare(`INSERT OR IGNORE INTO mikrotik_agent_commands(router_id,customer_id,operation,force_password,status)
    SELECT ?,?,'sync',0,'pending'
    WHERE EXISTS(SELECT 1 FROM erp_audit_logs WHERE entity_type='payment' AND entity_id=? AND action='payment.renewal.queued')
      AND EXISTS(SELECT 1 FROM customer_connection_control WHERE customer_id=? AND version=? AND desired_state='on' AND sync_state='pending')
      AND NOT EXISTS(SELECT 1 FROM mikrotik_agent_commands WHERE router_id=? AND customer_id=? AND status IN ('pending','claimed'))`)
   .bind(routerId,customerId,paymentKey,customerId,next,routerId,customerId)
 ]);
 if(Number(result[0]?.meta?.changes||0)!==1)return {state:"SKIPPED_MANUAL_BLOCK" as const};
 // Never manufacture an ACK. Only the authenticated agent may transition
 // this exact command version to synced. Pending is a successful enqueue,
 // not a promise that the customer's router is already enabled.
 const ack=await db.prepare("SELECT sync_state,last_synced_state FROM customer_connection_control WHERE customer_id=? AND version=? AND desired_state='on'").bind(customerId,next).first<{sync_state:string;last_synced_state:string|null}>();
 return {state:ack?.sync_state==="synced"&&ack.last_synced_state==="on"?"ACKNOWLEDGED" as const:ack?.sync_state==="failed"?"FAILED" as const:"PENDING_ACK" as const,version:next};
}

// V2 must not bypass or rewrite the existing PayBill-only tariff trigger.
const v2OrdinaryInvoiceFence="NOT EXISTS(SELECT 1 FROM tariff_merchant_owners WHERE merchant_id=?) AND NOT EXISTS(SELECT 1 FROM invoice_tariff_settlements WHERE invoice_id=i.id) AND NOT EXISTS(SELECT 1 FROM package_tariff_rates t WHERE t.package_id=i.package_id AND t.scope IN ('global','branch:'||?,'pop:'||?)) AND NOT EXISTS(SELECT 1 FROM reseller_wallets w JOIN reseller_wallet_installation ins ON ins.tenant_id=w.tenant_id WHERE w.enabled=1 AND w.scope IN ('branch:'||?,'pop:'||?,COALESCE((SELECT 'reseller:'||a.reseller_id FROM expired_portal_reseller_customers a WHERE a.tenant_id=ins.tenant_id AND a.customer_id=i.customer_id),'')))";
export async function permitsV2OrdinaryInvoice(db:D1Database,merchant:number,invoice:number,customer:number,branch:number|null,pop:number|null){
 return !!await db.prepare("SELECT 1 FROM invoices i WHERE i.id=? AND i.customer_id=? AND "+v2OrdinaryInvoiceFence).bind(invoice,customer,merchant,branch,pop,branch,pop).first();
}
/** Separate upay UAT-only extension; no legacy gateway or settlement mode changes. */
export async function processUpaySandboxPayment(env:PaymentPolicyEnv,t:string,id:string){
 const {readUpay,upayRunKey,validUpayId}=await import("./upay-sandbox-model.server");
 if(!validUpayId(id))throw new SettlementError("Invalid upay test reference",400);
 const proof=await readUpay<import("./upay-sandbox-model.server").UpayRun>(env,upayRunKey(t,id));
 if(!proof||proof.value.kind!=="erp"||!proof.value.customerId||!proof.value.invoiceId)throw new SettlementError("Verified upay Sandbox order required",403);
 const scope=await getPaymentSettlementScope(env.DB,proof.value.customerId,null);
 if(!scope.allowed)throw new SettlementError("Upay test customer unavailable",403);
 return (await import("./upay-erp-test.server")).settleVerifiedUpaySandbox(env,t,id,v2OrdinaryInvoiceFence,[0,scope.branch_id,scope.pop_id,scope.branch_id,scope.pop_id]);
}
/** Validates one verified payment and builds its single atomic settlement
 * batch without running it. processIncomingPayment runs one; PayBill total
 * due runs several (one per bill, oldest first) inside ONE D1 batch. */
async function prepareIncomingPayment(env:PaymentPolicyEnv,e:VerifiedIncomingPayment){
 const db=env.DB;
 const stage=e.stagingSandbox===true?await stageScope(env as StageEnv):null;
 const erpTest=e.erpSandbox===true;
 const testTenant=paymentPortalTenant(env);
 if(erpTest){if(stage||!testTenant||e.checkoutProvider!=="BKASH_TOKENIZED_CHECKOUT"||e.gateway!=="bkash"||e.verificationSource!==TEST_SOURCE)throw new SettlementError("ERP Sandbox proof required",403);await requireTest(env as TestEnv,testTenant);}
 const policy=await readPaymentPolicy(env);
 if((!stage&&!erpTest&&!permitsFeature(policy,"live_mode"))||!permitsFeature(policy,"auto_settlement_renewal"))throw new SettlementError("Central settlement policy denied",403);
 if(!validGateway(e.gateway)||!legalId(e.invoiceId)||!legalId(e.customerId)||!money(e.amount)||
    e.currency!=="BDT"||e.verifiedByServer!==true||
    !/^[A-Za-z0-9._/-]{4,100}$/.test(e.transactionId)||
    !/^[A-Za-z0-9._/-]{4,100}$/.test(e.internalOrderId)||
    !e.verificationSource?.startsWith("provider-server-verify:"))
  throw new SettlementError("Verified provider payment with signed merchant order evidence required",403);
 if(stage&&(e.checkoutProvider!=="BKASH_TOKENIZED_CHECKOUT"||e.gateway!=="bkash"||e.customerId!==stage.customer_id||e.verificationSource!=="provider-server-verify:bkash-v2-preview"))throw new SettlementError("Only TEST-001 preview proof is permitted",403);
 const orderEnvironment=stage?"sandbox":"live";
 // Only a previously verified live order (or isolated TEST-001 preview proof) may be posted. The caller must be
 // the server-owned provider verifier, never a browser or callback directly.
 const order=erpTest?{id:0,merchant_account_id:0,branch_id:0,pop_id:null,provider:"BKASH_TOKENIZED_CHECKOUT"}:await db.prepare("SELECT a.id,a.merchant_account_id,m.branch_id,m.pop_id,m.provider FROM payment_checkout_attempts a JOIN payment_merchant_accounts m ON m.id=a.merchant_account_id WHERE a.internal_order_id=? AND a.gateway=? AND a.invoice_id=? AND a.customer_id=? AND a.amount_minor=? AND a.currency='BDT' AND a.environment='"+orderEnvironment+"' AND a.provider_transaction_id=? AND a.status='verified' AND a.verified_at IS NOT NULL AND m.environment='"+orderEnvironment+"' AND m.status='verified' AND m.activation_at_ms IS NOT NULL AND m.activation_at_ms<=? AND (m.expiry_at_ms IS NULL OR m.expiry_at_ms>?)")
  .bind(e.internalOrderId,e.gateway,e.invoiceId,e.customerId,Math.round(e.amount*100),e.transactionId,Date.now(),Date.now()).first<{id:number;merchant_account_id:number;branch_id:number;pop_id:number|null;provider:string}>();
 if(!order)throw new SettlementError("Verified live order required",409);
 const v2=e.checkoutProvider==="BKASH_TOKENIZED_CHECKOUT";
 const nagadCheckout=e.checkoutProvider==="NAGAD_CHECKOUT";
 if(nagadCheckout&&(stage||erpTest||e.gateway!=="nagad"||e.verificationSource!=="provider-server-verify:nagad-checkout"||!["nagad","NAGAD_CHECKOUT"].includes(order.provider)))throw new SettlementError("Nagad verified live checkout proof required",403);
 const provider=v2?"BKASH_TOKENIZED_CHECKOUT":nagadCheckout?order.provider:e.gateway==="bkash"?"BKASH_PAYBILL":e.gateway==="nagad"?"NAGAD_PAYBILL":null;
 const v2Tenant=v2?paymentPortalTenant(env):null;
 const v2Runtime=env as PaymentPolicyEnv & {BKASH_V2_ENVIRONMENT?:string;BKASH_V2_ENABLED?:string;BKASH_V2_EVIDENCE?:string;BKASH_V2_MERCHANT_ACCOUNT_ID?:string};
 const v2LiveFence="EXISTS(SELECT 1 FROM bkash_v2_settings s JOIN bkash_v2_transactions t ON t.tenant_id=s.tenant_id AND t.environment=s.environment AND t.merchant_account_id=s.merchant_account_id WHERE s.tenant_id=? AND s.environment='live' AND s.enabled=1 AND s.auto_settle=1 AND t.merchant_invoice_number=? AND t.status='verified' AND t.merchant_account_id=? AND t.invoice_id=? AND t.customer_id=? AND t.amount_minor=? AND t.trx_id=?)";
 const v2StageFence="EXISTS(SELECT 1 FROM bkash_v2_stage_control s JOIN bkash_v2_stage_orders o ON o.stage_id=s.stage_id JOIN bkash_v2_transactions t ON t.merchant_invoice_number=o.merchant_invoice_number JOIN customers tc ON tc.id=s.customer_id WHERE s.stage_id=? AND tc.client_code='TEST-001' COLLATE BINARY AND tc.archived_at IS NULL AND tc.branch_id=s.branch_id AND tc.package_id=s.package_id AND NOT EXISTS(SELECT 1 FROM customers other WHERE other.id<>tc.id) AND NOT EXISTS(SELECT 1 FROM payment_merchant_accounts other WHERE other.environment='live') AND o.customer_id=s.customer_id AND o.merchant_account_id=s.merchant_account_id AND t.tenant_id=? AND t.environment='sandbox' AND t.status='verified' AND t.merchant_invoice_number=? AND o.merchant_account_id=? AND o.invoice_id=? AND o.customer_id=? AND t.amount_minor=? AND t.trx_id=?)";
 const v2Fence=erpTest?erpTestProofSql:stage?v2StageFence:v2LiveFence;
 const v2Bindings=erpTest?[testTenant,e.internalOrderId,e.invoiceId,e.customerId,Math.round(e.amount*100),e.transactionId]:stage?[stage.stage_id,STAGE_TENANT,e.internalOrderId,order.merchant_account_id,e.invoiceId,e.customerId,Math.round(e.amount*100),e.transactionId]:[v2Tenant,e.internalOrderId,order.merchant_account_id,e.invoiceId,e.customerId,Math.round(e.amount*100),e.transactionId];
 if(v2){
  if(stage&&stage.merchant_account_id!==order.merchant_account_id)throw new SettlementError("Preview merchant mismatch",403);
  if(!stage&&!erpTest&&(e.gateway!=="bkash"||!v2Tenant||v2Runtime.BKASH_V2_ENVIRONMENT!=="live"||v2Runtime.BKASH_V2_ENABLED!=="true"||v2Runtime.BKASH_V2_EVIDENCE==="true"||Number(v2Runtime.BKASH_V2_MERCHANT_ACCOUNT_ID)!==order.merchant_account_id||e.verificationSource!=="provider-server-verify:bkash-v2"))throw new SettlementError("V2 live proof required",403);
  if(!await db.prepare("SELECT 1 AS allowed WHERE "+v2Fence).bind(...v2Bindings).first())throw new SettlementError("V2 verified order or settlement policy missing",403);
 }
 if(!provider||!permitsGateway(policy,provider)||order.provider!==provider)throw new SettlementError("Merchant provider mismatch",403);
 const scope=stage?{allowed:true,branch_id:stage.branch_id,pop_id:null}:await getPaymentSettlementScope(db,e.customerId,null);
 const policyBranch=erpTest?null:await merchantReceivesCustomer(db,order.merchant_account_id,scope.branch_id,scope.pop_id);
 if(!erpTest&&!policyBranch)
  throw new SettlementError("Merchant scope mismatch",403);
 const permission=erpTest?null:await db.prepare("SELECT enabled FROM payment_gateway_scopes WHERE provider=? AND branch_id=? AND portal='customer' AND (pop_id IS NULL OR pop_id=?) ORDER BY CASE WHEN pop_id IS NULL THEN 1 ELSE 0 END LIMIT 1").bind(provider,policyBranch,scope.pop_id).first<{enabled:number}>();
 if(!erpTest&&(permission?.enabled!==1||!policyBranch||!await permitsMerchantPortal(env,order.merchant_account_id,"customer_portal",policyBranch,scope.pop_id,null)))throw new SettlementError("PayBill disabled for this scope",403);
 if(!v2&&await getSettlementMode(db,e.gateway)!=="auto")throw new SettlementError("Gateway requires manual settlement",409);
 if((v2||nagadCheckout)&&!await permitsV2OrdinaryInvoice(db,order.merchant_account_id,e.invoiceId,e.customerId,scope.branch_id,scope.pop_id))throw new SettlementError("V2 tariff/wallet scope requires separate reviewed integration",409);
 const modeFence=v2?v2Fence+" AND "+v2OrdinaryInvoiceFence:"EXISTS(SELECT 1 FROM payment_gateway_settlement_modes WHERE gateway=? AND settlement_mode='auto')"+(nagadCheckout?" AND "+v2OrdinaryInvoiceFence:"");
 const modeBindings=v2?[...v2Bindings,order.merchant_account_id,scope.branch_id,scope.pop_id,scope.branch_id,scope.pop_id]:nagadCheckout?[e.gateway,order.merchant_account_id,scope.branch_id,scope.pop_id,scope.branch_id,scope.pop_id]:[e.gateway];
 const accounts=(await db.prepare("SELECT id FROM finance_accounts WHERE account_name=? COLLATE NOCASE AND status='active' LIMIT 2").bind(erpTest?TEST_LEDGER:e.gateway).all<{id:number}>()).results||[];
 if(accounts.length!==1)throw new SettlementError("Unique active finance account required",409);
 const reference=e.transactionId.toLowerCase();
 // A single D1 transaction reserves the existing global reference, inserts
 // the existing payment/settlement/ledger records and updates the invoice.
 // An unconditional registry insert is the concurrency gate; a guarded
 // payment insert that finds no eligible invoice causes the subsequent
 // NOT NULL settlement insert to fail and roll back the entire batch.
 const paymentKey=crypto.randomUUID();
 const paymentLookup="(SELECT id FROM payments WHERE transaction_id=?)";
 const paid="(SELECT COALESCE(SUM(amount+COALESCE(discount_amount,0)),0) FROM payments WHERE invoice_id=invoices.id AND customer_id=invoices.customer_id AND payment_status='completed')";
 const statements=[
   db.prepare("INSERT INTO payment_reference_registry(normalized_reference,source_type,source_id) VALUES(?,'payment',?)").bind(reference,paymentKey),
   db.prepare("INSERT INTO payments(invoice_id,customer_id,amount,discount_amount,payment_method,transaction_id,reference,payment_status,approved_at) SELECT i.id,i.customer_id,?,0,?,?,?,'completed',datetime('now') FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=? AND i.customer_id=? AND i.archived_at IS NULL AND c.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue') AND ROUND((i.amount-COALESCE((SELECT SUM(p.amount+COALESCE(p.discount_amount,0)) FROM payments p WHERE p.invoice_id=i.id AND p.payment_status IN ('completed','pending')),0))*100)>=? AND NOT EXISTS(SELECT 1 FROM payments WHERE lower(trim(transaction_id))=? OR lower(trim(reference))=?) AND "+(erpTest?"1=1":"EXISTS(SELECT 1 FROM payment_checkout_attempts a JOIN payment_merchant_accounts m ON m.id=a.merchant_account_id WHERE a.id=? AND a.status='verified' AND a.provider_transaction_id=?"+(stage?" AND a.environment='sandbox'":"")+" AND m.status='verified' AND m.environment='"+orderEnvironment+"' AND m.activation_at_ms<=CAST(strftime('%s','now') AS INTEGER)*1000 AND (m.expiry_at_ms IS NULL OR m.expiry_at_ms>CAST(strftime('%s','now') AS INTEGER)*1000) AND m.id=? AND m.branch_id=? AND (m.pop_id IS NULL OR m.pop_id IS ?) AND "+directMerchantFence+" AND "+merchantPortalScopeSql+" AND (SELECT enabled FROM payment_gateway_scopes s WHERE s.provider=m.provider AND s.branch_id=m.branch_id AND s.portal='customer' AND (s.pop_id IS NULL OR s.pop_id IS ?) ORDER BY CASE WHEN s.pop_id IS NULL THEN 1 ELSE 0 END LIMIT 1)=1)")+" AND "+modeFence)
    .bind(e.amount,e.gateway,paymentKey,e.transactionId,e.invoiceId,e.customerId,Math.round(e.amount*100),reference,reference,...(erpTest?[]:[order.id,e.transactionId,order.merchant_account_id,policyBranch,scope.pop_id,scope.branch_id,scope.branch_id,scope.branch_id,scope.pop_id,...merchantPortalScopeBindings(env,"customer_portal",null,null),scope.pop_id]),...modeBindings),
   db.prepare("INSERT INTO payment_settlements(payment_id,invoice_id,customer_id,branch_id,pop_id,gateway,settlement_mode,status,amount,currency,transaction_id,verification_source,verified_at,approved_at) VALUES("+paymentLookup+",?,?,?,?,?,'auto','auto_settled',?,'BDT',?,?,datetime('now'),datetime('now'))")
    .bind(paymentKey,e.invoiceId,e.customerId,scope.branch_id,scope.pop_id,e.gateway,e.amount,e.transactionId,e.verificationSource),
   db.prepare("UPDATE invoices SET status=CASE WHEN ROUND("+paid+"*100)>=ROUND(amount*100) THEN 'paid' ELSE 'partial' END, paid_date=CASE WHEN ROUND("+paid+"*100)>=ROUND(amount*100) THEN datetime('now') ELSE NULL END WHERE id=? AND customer_id=?").bind(e.invoiceId,e.customerId),
   // Extend only on the full-paid transition in this transaction. The
   // reference reservation above makes retries unable to extend twice.
   // Use the invoice's package duration, never a fixed 30-day assumption.
   db.prepare(`UPDATE customers
     SET expire_date=date(MAX(COALESCE(date(expire_date),date('now','+6 hours')),date('now','+6 hours')),
       '+' || (SELECT p.duration_days FROM invoices i JOIN packages p ON p.id=i.package_id WHERE i.id=? AND i.customer_id=customers.id) || ' days'),
       updated_at=datetime('now')
     WHERE id=? AND archived_at IS NULL AND COALESCE(is_vip,0)=0
       AND (expire_date IS NULL OR trim(expire_date)='' OR date(expire_date) IS NOT NULL)
       AND EXISTS(SELECT 1 FROM invoices i JOIN packages p ON p.id=i.package_id
         WHERE i.id=? AND i.customer_id=customers.id AND i.archived_at IS NULL AND i.status='paid'
           AND i.package_id=customers.package_id AND typeof(p.duration_days)='integer' AND p.duration_days BETWEEN 1 AND 3650)
       AND EXISTS(SELECT 1 FROM payments WHERE transaction_id=? AND customer_id=customers.id AND payment_status='completed')`)
    .bind(e.invoiceId,e.customerId,e.invoiceId,paymentKey),
   db.prepare("INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by) SELECT ?,'in',?,'BDT','customer_payment','payment',CAST("+paymentLookup+" AS TEXT),(CASE WHEN ? THEN 'V2 SANDBOX — test money only' ELSE 'Verified provider payment' END),NULL WHERE NOT EXISTS(SELECT 1 FROM invoice_tariff_settlements t WHERE t.payment_id="+paymentLookup+" AND t.flow='local')").bind(accounts[0].id,e.amount,paymentKey,erpTest?1:0,paymentKey),
   erpTest?db.prepare("UPDATE bkash_v2_transactions SET status='settled',updated_at_ms=? WHERE merchant_invoice_number=? AND status='verified' AND tenant_id=?").bind(Date.now(),e.internalOrderId,testTenant):db.prepare("UPDATE payment_checkout_attempts SET status='settled',updated_at=datetime('now') WHERE id=? AND status='verified'").bind(order.id),
   db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(NULL,'payment.settlement.auto_settled','payments','payment',CAST("+paymentLookup+" AS TEXT),?)").bind(paymentKey,audit({gateway:e.gateway,amount:e.amount,order_id:order.id,customer_id:e.customerId}))
 ];
 return {db,e,erpTest,stage,paymentKey,statements};
}
async function finishIncomingPayment(p:Awaited<ReturnType<typeof prepareIncomingPayment>>,expiryExtended:boolean,renew=true){
 const {db,e,erpTest,stage,paymentKey}=p;
 const invoice=await db.prepare("SELECT status FROM invoices WHERE id=? AND customer_id=?").bind(e.invoiceId,e.customerId).first<{status:string}>();
 let renewal:{state:string;version?:number}={state:"NOT_FULLY_PAID"};
 if(erpTest){renewal={state:"ERP_SANDBOX_NO_NETWORK"};}
 else if(stage){renewal={state:"PREVIEW_NO_NETWORK"};}
 else if(!renew){renewal={state:"COVERED_BY_FINAL_PART"};}
 else if(invoice?.status==="paid"){
  try{renewal=await queueVerifiedPaymentRenewal(db,e.customerId,e.invoiceId,paymentKey,expiryExtended);}
  catch{
   renewal={state:"RENEWAL_REVIEW_REQUIRED"};
   // Preserve the committed payment even when a network schema or queue fails.
   await db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(NULL,'SKIPPED_MANUAL_BLOCK','payments','payment',?,?)")
    .bind(paymentKey,audit({customer_id:e.customerId,reason:"Renewal guard or queue unavailable; reconcile before retrying"})).run().catch(()=>{});
  }
 }
 return {status:"auto_settled" as const,invoice_status:invoice?.status,payment_reference:paymentKey,customer_id:e.customerId,renewal};
}
export async function processIncomingPayment(env:PaymentPolicyEnv,e:VerifiedIncomingPayment){
 const p=await prepareIncomingPayment(env,e);
 let expiryExtended=false;
 try{
  const settlementBatch=await p.db.batch(p.statements);
  expiryExtended=Number(settlementBatch[4]?.meta?.changes||0)===1;
 }catch{
  throw new SettlementError("Duplicate reference or settlement conflict; review existing record before retrying",409);
 }
 return finishIncomingPayment(p,expiryExtended);
}
/** Owner-approved 2027-01-02 (PayBill total due): one verified provider payment
 * split across several bills of ONE customer, oldest first. Every part is a
 * fully checked ordinary settlement with its own reference (TrxId, TrxId-2, ...)
 * and all parts commit or roll back together in a single D1 batch. */
export async function processIncomingPaymentParts(env:PaymentPolicyEnv,parts:VerifiedIncomingPayment[]){
 if(parts.length<2||parts.length>12||new Set(parts.map(x=>x.invoiceId)).size!==parts.length||parts.some(x=>x.customerId!==parts[0].customerId||x.gateway!=="bkash"||x.checkoutProvider||x.stagingSandbox||x.erpSandbox))
  throw new SettlementError("One customer, distinct bills, ordinary PayBill parts only",400);
 const prepared=[];for(const part of parts)prepared.push(await prepareIncomingPayment(env,part));
 let results:D1Result[];
 try{results=await env.DB.batch(prepared.flatMap(x=>x.statements));}
 catch{throw new SettlementError("Duplicate reference or settlement conflict; review existing record before retrying",409);}
 // Renewal is queued once, after the last (newest) bill, because the queue
 // itself requires that no older bill is still open.
 const out=[];let offset=0,extended=false;
 for(const [i,p] of prepared.entries()){
  extended=extended||Number(results[offset+4]?.meta?.changes||0)===1;offset+=p.statements.length;
  out.push(await finishIncomingPayment(p,extended,i===prepared.length-1));
 }
 return out;
}

/** Named façade for future verified merchant adapters and the existing Billing UI. */
export const PaymentSettlementEngine={
 processIncomingPaymentParts,
 getSettlementMode,
 processIncomingPayment,
 executeFinalSettlement,
 rejectManualSettlement,
} as const;
