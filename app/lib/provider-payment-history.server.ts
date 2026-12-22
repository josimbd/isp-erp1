import {STAFF_CUSTOMER_SCOPE_SQL} from "./customer-branch-scope.server";
type Tab="paybill"|"webhook";
type Scope={webhookTenant?:string;paymentSource?:string;tab:Tab;url:URL;actorId:number;admin:boolean;allowUnmatched:boolean;from:string;to:string;
 status:string;method:string;q:string;username:string;paymentId:string|null;filterCustomerId:string|null;month:string|null;zone:string;
 receivedBy:string[];approvedBy:string[];entryBy:string[]};
type DriverRow={kind:"payment"|"unmatched"|"webhook";id:number;payment_date:string;payment_method:string;transaction_reference:string|null;
 receipt_number:string|null;client_code:string|null;customer_name:string|null;amount:number;payment_status:string;status:string|null;
 settlement_status:string|null;approved_at:string|null;wallet:string|null;channel:"paybill"|"webhook"|"unknown";recorded_at:string|null;
 updated_at:string|null;payment_source:string;pop_name:string|null;reseller_name:string|null};
const idFilter=(url:URL,key:string)=>{
 const values=url.searchParams.getAll(key),v=values[0]||"";
 if(values.length>1||v&&(!/^[1-9]\d*$/.test(v)||!Number.isSafeInteger(Number(v))))throw new Response("Invalid provider filter",{status:400});
 return v;
};
const walletLabel=(value:string|null)=>value&&/^\+?[0-9]{8,20}$/.test(value.trim())?"••••"+value.trim().slice(-4):null;

// Payment channel is derived from server-owned settlement evidence, never
// from free-text notes or the wallet name alone. Sandbox remains distinct.
export const paymentSourceKeys=["bkash_pgw","nagad_pgw","bkash_paybill","nagad_paybill","merchant_webhook","cash_manual","sandbox","unknown"] as const;
// These exact server-owned records are written in the same atomic D1 batches
// as Sandbox payments. A customer name, reference prefix, free-text note,
// provider name or current gateway mode cannot establish payment provenance.
// upay UAT is intentionally not in payment_settlements (legacy CHECK).
export function sandboxPaymentSql(alias="p"){
 if(!/^[a-z][a-z0-9_]*$/i.test(alias))throw Error("Invalid reporting payment alias");
 return `(EXISTS(SELECT 1 FROM payment_settlements sandbox_settlement
   WHERE sandbox_settlement.payment_id=${alias}.id
     AND sandbox_settlement.invoice_id=${alias}.invoice_id
     AND sandbox_settlement.customer_id=${alias}.customer_id
     AND sandbox_settlement.verified_at IS NOT NULL
     AND sandbox_settlement.verification_source IN ('provider-server-verify:bkash-v2-erp-test','provider-server-verify:bkash-v2-preview','provider-server-verify:upay-sandbox'))
   OR EXISTS(SELECT 1 FROM erp_audit_logs sandbox_audit
     WHERE sandbox_audit.entity_type='payment' AND sandbox_audit.entity_id=CAST(${alias}.id AS TEXT)
       AND sandbox_audit.module='payments' AND sandbox_audit.actor_staff_id IS NULL
       AND sandbox_audit.action='payment.upay_sandbox.auto_settled'))`;
}
// Keep genuine legacy paid invoices closed. A paid status caused by an
// authorized Sandbox receipt must not silently erase the real balance.
export function invoiceReportingDueSql(invoice="i"){
 if(!/^[a-z][a-z0-9_]*$/i.test(invoice))throw Error("Invalid reporting invoice alias");
 return `CASE WHEN lower(${invoice}.status)='paid' AND NOT EXISTS(
   SELECT 1 FROM payments proof WHERE proof.invoice_id=${invoice}.id
   AND proof.customer_id=${invoice}.customer_id AND ${sandboxPaymentSql("proof")}
 ) THEN 0 ELSE MAX(0,${invoice}.amount-COALESCE((
   SELECT SUM(real.amount+COALESCE(real.discount_amount,0)) FROM payments real
   WHERE real.invoice_id=${invoice}.id AND real.customer_id=${invoice}.customer_id
   AND lower(real.payment_status)='completed' AND NOT ${sandboxPaymentSql("real")}
 ),0)) END`;
}
export function paybillEvidenceSql(hasOrders:boolean){
 return hasOrders?`s.verified_at IS NOT NULL AND EXISTS(
 SELECT 1 FROM payment_checkout_attempts o JOIN payment_merchant_accounts m ON m.id=o.merchant_account_id
 WHERE o.gateway=s.gateway AND o.provider_transaction_id=s.transaction_id AND o.customer_id=s.customer_id AND o.invoice_id=s.invoice_id
 AND o.amount_minor=ROUND(s.amount*100) AND o.currency='BDT' AND o.environment='live' AND o.status='settled' AND o.verified_at IS NOT NULL
 AND m.environment='live' AND ((o.gateway='bkash' AND m.provider='BKASH_PAYBILL') OR (o.gateway='nagad' AND m.provider='NAGAD_PAYBILL'))
 AND (s.verification_source='provider-server-verify:authenticated-callback'
 OR (s.verification_source='provider-server-verify:inquiry' AND substr(o.internal_order_id,1,8)='PAYBILL-')))`:"0";
}
export function paymentSourceSql(hasOrders:boolean){
 return `CASE
 WHEN s.verified_at IS NOT NULL AND s.verification_source IN ('provider-server-verify:bkash-v2-erp-test','provider-server-verify:bkash-v2-preview') THEN 'sandbox'
 WHEN s.verified_at IS NOT NULL AND s.gateway='bkash' AND s.verification_source='provider-server-verify:bkash-v2' THEN 'bkash_pgw'
 WHEN s.verified_at IS NOT NULL AND s.gateway='nagad' AND s.verification_source='provider-server-verify:nagad-checkout' THEN 'nagad_pgw'
 WHEN s.verified_at IS NOT NULL AND s.verification_source='provider-server-verify:merchant-webhook' THEN 'merchant_webhook'
 WHEN ${paybillEvidenceSql(hasOrders)} THEN CASE s.gateway WHEN 'bkash' THEN 'bkash_paybill' WHEN 'nagad' THEN 'nagad_paybill' ELSE 'unknown' END
 WHEN lower(trim(p.payment_method)) IN ('cash','bank','bank_transfer','manual_send_money') OR (s.verified_at IS NULL AND p.entry_by IS NOT NULL) THEN 'cash_manual'
 ELSE 'unknown' END`;
}
// Provider history never authorizes, routes, settles, or retries a payment.
export async function readProviderPaymentHistory(db:D1Database,s:Scope){
 const pop=idFilter(s.url,"pop"),reseller=idFilter(s.url,"reseller"),responsible=idFilter(s.url,"responsible_staff");
 const paymentFrom=s.url.searchParams.get("payment_from")||"",channel=s.url.searchParams.get("channel")||"";
 if(paymentFrom&&!/^[a-z][a-z0-9_-]{0,39}$/.test(paymentFrom)||channel&&!["paybill","webhook","unknown"].includes(channel))
  throw new Response("Invalid payment source filter",{status:400});
 const paymentSource=s.paymentSource??s.url.searchParams.get("source")??"";
 if(paymentSource&&!paymentSourceKeys.some(k=>k===paymentSource))throw new Response("Invalid payment source filter",{status:400});
 const kind=s.url.searchParams.get("provider_export"),exportAll=kind==="csv"||kind==="print";
 const size=Number(s.url.searchParams.get("limit")),limit=[10,25,50,100].includes(size)?size:25;
 const askPage=Math.max(1,Number.parseInt(s.url.searchParams.get("page")||"",10)||1);
 const names=new Set((await db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name IN
 ('payment_checkout_attempts','payment_merchant_accounts','erp_audit_logs','pops','bw_resellers','expired_portal_reseller_customers','reseller_wallet_installation','payment_reference_registry','payment_suite_webhook_queue')`).all<{name:string}>()).results.map(x=>x.name));
 const has=(...keys:string[])=>keys.every(k=>names.has(k));
 const resellerReady=has("bw_resellers","expired_portal_reseller_customers","reseller_wallet_installation"),popReady=has("pops");
 const resellerJoin=resellerReady?`LEFT JOIN reseller_wallet_installation install ON install.singleton=1
 LEFT JOIN expired_portal_reseller_customers owner ON owner.tenant_id=install.tenant_id AND owner.customer_id=c.id
 LEFT JOIN bw_resellers reseller ON reseller.id=owner.reseller_id`:"";
 const resellerFields=resellerReady?"reseller.id reseller_id,reseller.name reseller_name":"NULL reseller_id,NULL reseller_name";
 // Generic inquiry only describes verification. It proves PayBill origin
 // here only with matching canonical PAYBILL- order provenance.
 const knownPaybill=paybillEvidenceSql(has("payment_checkout_attempts","payment_merchant_accounts"));
 const sourceSql=paymentSourceSql(has("payment_checkout_attempts","payment_merchant_accounts"));
 // A user-supplied note or gateway label cannot stand in for the server audit.
 const unmatchedPaybill=has("erp_audit_logs")?`EXISTS(SELECT 1 FROM erp_audit_logs a
 WHERE a.actor_staff_id IS NULL AND a.action='payment.unmatched.provider_verified' AND a.module='payments'
 AND a.entity_type='unmatched_payment' AND a.entity_id=u.receipt_number)`:"0";
 const alreadyCounted=has("payment_reference_registry")?`AND (u.status<>'resolved' OR NOT EXISTS(
 SELECT 1 FROM payment_reference_registry reg JOIN payments peer ON reg.source_type='payment' AND reg.source_id=peer.transaction_id
 JOIN payment_settlements posted ON posted.payment_id=peer.id AND posted.customer_id=peer.customer_id AND posted.invoice_id=peer.invoice_id
 WHERE reg.normalized_reference=lower(trim(u.transaction_reference)) AND peer.customer_id=u.assigned_customer_id
 AND peer.invoice_id=u.assigned_invoice_id AND lower(trim(peer.payment_method))=lower(trim(u.payment_method))))`:"";
 const assignedMatch=(alias:string)=>`trim(person.name)<>'' AND instr(';'||replace(COALESCE(${alias}.assigned_to,''),'; ',';')||';',';'||trim(person.name)||';')>0
 AND (SELECT count(*) FROM staff homonym WHERE trim(homonym.name)=trim(person.name))=1`;
 // Keep the original Paybill/Webhook tab membership and review entry point;
 // evidence labels do not silently reassign historic records between tabs.
 const legacyPaybill="lower(trim(p.payment_method)) IN ('bkash','nagad') AND s.verification_source='provider-server-verify:inquiry'";
 const cte=`WITH records AS (
 SELECT 'payment' kind,p.id,c.id customer_id,p.invoice_id,COALESCE(i.billing_period,substr(i.issue_date,1,7)) invoice_month,
 p.payment_date,lower(trim(p.payment_method)) payment_method,COALESCE(NULLIF(s.transaction_id,''),NULLIF(p.reference,''),p.transaction_id) transaction_reference,
 p.reference receipt_number,c.client_code,c.name customer_name,c.username,c.phone customer_phone,c.assigned_to,z.id zone_id,
 p.amount,lower(p.payment_status) payment_status,s.status settlement_status,p.approved_at,NULL status,
 COALESCE(NULLIF(p.payer_phone,''),NULLIF(s.sender_number,'')) wallet,CASE WHEN ${knownPaybill} THEN 'paybill' ELSE 'unknown' END channel,
 ${sourceSql} payment_source,
 CASE WHEN ${legacyPaybill} THEN 1 ELSE 0 END paybill_tab, p.created_at recorded_at,s.updated_at,p.received_by,p.approved_by,p.entry_by,s.pop_id,${popReady?"loc.name":"NULL"} pop_name,${resellerFields}
 FROM payment_settlements s JOIN payments p ON p.id=s.payment_id AND p.customer_id=s.customer_id AND p.invoice_id=s.invoice_id
 JOIN customers c ON c.id=p.customer_id AND c.archived_at IS NULL JOIN invoices i ON i.id=p.invoice_id AND i.customer_id=c.id AND i.archived_at IS NULL
 LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box'
 LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone'
 ${popReady?"LEFT JOIN pops loc ON loc.id=s.pop_id AND loc.branch_id IS s.branch_id":""} ${resellerJoin}
 ${s.admin?"":"WHERE "+STAFF_CUSTOMER_SCOPE_SQL}
 ${s.allowUnmatched&&s.admin?`UNION ALL SELECT 'unmatched',u.id,c.id,u.assigned_invoice_id,NULL,u.payment_date,lower(trim(u.payment_method)),
 u.transaction_reference,u.receipt_number,u.entered_customer_code,c.name,c.username,c.phone,c.assigned_to,NULL,
 u.amount,u.status,NULL,NULL,u.status,u.payer_phone,CASE WHEN ${unmatchedPaybill} THEN 'paybill' ELSE 'unknown' END,
 CASE WHEN ${unmatchedPaybill} THEN CASE lower(trim(u.payment_method)) WHEN 'bkash' THEN 'bkash_paybill' WHEN 'nagad' THEN 'nagad_paybill' ELSE 'unknown' END ELSE 'unknown' END,
 1,u.created_at,u.updated_at,NULL,NULL,u.created_by,NULL,NULL,${resellerFields}
 FROM unmatched_payments u LEFT JOIN customers c ON c.id=u.assigned_customer_id AND c.archived_at IS NULL ${resellerJoin}
 WHERE u.status IN ('unmatched','assigned_pending','resolved') AND lower(trim(u.payment_method)) IN ('bkash','nagad') ${alreadyCounted}`:""}
 ${s.webhookTenant&&s.admin&&s.allowUnmatched&&s.tab==="webhook"&&has("payment_suite_webhook_queue")?`UNION ALL SELECT 'webhook',w.rowid,c.id,w.invoice_id,NULL,
 datetime(w.created_ms/1000,'unixepoch','+6 hours'),'bkash',w.trx_id,w.customer_code,w.customer_code,c.name,c.username,c.phone,c.assigned_to,NULL,
 w.amount_minor/100.0,'pending',NULL,NULL,w.status,NULL,'webhook','merchant_webhook',0,datetime(w.created_ms/1000,'unixepoch'),datetime(w.updated_ms/1000,'unixepoch'),NULL,NULL,NULL,NULL,NULL,${resellerFields}
 FROM payment_suite_webhook_queue w LEFT JOIN customers c ON c.id=w.customer_id AND c.archived_at IS NULL ${resellerJoin}
 WHERE w.tenant_id=? AND w.status IN ('received','pending','review')`:""}
 ), lane AS (SELECT * FROM records WHERE paybill_tab=${s.tab==="paybill"?1:0})`;
 const scope=s.admin?(s.webhookTenant&&s.allowUnmatched&&s.tab==="webhook"&&has("payment_suite_webhook_queue")?[s.webhookTenant]:[]):[s.actorId],clauses:string[]=[],bind:(number|string)[]=[];
 const eq=(field:string,val:string|number|null)=>{if(val!==null&&val!==""){clauses.push(field+"=?");bind.push(val);}};
 eq("pop_id",pop?Number(pop):null);eq("reseller_id",reseller?Number(reseller):null);if(!paymentFrom&&s.method==="bank_all")clauses.push("payment_method IN ('bank','bank_transfer')");else eq("payment_method",paymentFrom||s.method);eq("channel",channel);eq("payment_source",paymentSource);
 if(["completed","pending","failed","refunded","rejected","reversed","unmatched","assigned_pending","resolved"].includes(s.status))eq("payment_status",s.status);
 if(s.paymentId){eq("kind","payment");eq("id",Number(s.paymentId));}
 eq("customer_id",s.filterCustomerId?Number(s.filterCustomerId):null);eq("invoice_month",s.month);
 if(/^\d+$/.test(s.zone))eq("zone_id",Number(s.zone));
 if(responsible){clauses.push(`EXISTS(SELECT 1 FROM staff person WHERE person.id=? AND ${assignedMatch("lane")})`);bind.push(Number(responsible));}
 for(const [field,values] of [["received_by",s.receivedBy],["approved_by",s.approvedBy],["entry_by",s.entryBy]] as const)
  if(values.length){clauses.push(field+" IN (SELECT CAST(value AS INTEGER) FROM json_each(?))");bind.push(JSON.stringify(values));}
 for(const [sign,date] of [[">=",s.from],["<=",s.to]] as const)if(/^\d{4}-\d{2}-\d{2}$/.test(date)){clauses.push(`date(payment_date)${sign}date(?)`);bind.push(date);}
 if(s.username){clauses.push("(username LIKE ? OR client_code LIKE ?)");bind.push(...Array(2).fill("%"+s.username+"%"));}
 if(s.q){clauses.push("(customer_name LIKE ? OR customer_phone LIKE ? OR client_code LIKE ? OR username LIKE ? OR transaction_reference LIKE ? OR receipt_number LIKE ?)");bind.push(...Array(6).fill("%"+s.q+"%"));}
 const filtered=cte+", filtered AS (SELECT * FROM lane"+(clauses.length?" WHERE "+clauses.join(" AND "):"")+")";
 const params=[...scope,...bind];
 const stats=await db.prepare(filtered+` SELECT count(*) total,COALESCE(sum(amount),0) amount,
 COALESCE(sum(CASE WHEN payment_status='completed' THEN amount ELSE 0 END),0) completed,
 COALESCE(sum(CASE WHEN payment_status IN ('pending','unmatched','assigned_pending') THEN amount ELSE 0 END),0) attention FROM filtered`).bind(...params)
 .first<{total:number;amount:number;completed:number;attention:number}>()??{total:0,amount:0,completed:0,attention:0};
 const total=Number(stats.total),pages=Math.max(1,Math.ceil(total/limit)),page=Math.min(askPage,pages);
 if(exportAll&&total>1000)throw new Response("Export is limited to 1000 records. Narrow the date range or filters.",{status:422});
 const query=db.prepare(filtered+" SELECT * FROM filtered ORDER BY payment_date DESC,kind,id DESC LIMIT ? OFFSET ?")
 .bind(...params,exportAll?1000:limit,exportAll?0:(page-1)*limit).all<DriverRow>();
 const option=(sql:string)=>db.prepare(cte+" "+sql).bind(...scope).all<{id:string|number;name:string}>();
 const [{results},options]=await Promise.all([query,exportAll?Promise.resolve([]):Promise.all([
  option("SELECT DISTINCT payment_method id,payment_method name FROM lane WHERE payment_method<>'' ORDER BY name LIMIT 100"),
  option("SELECT DISTINCT pop_id id,pop_name name FROM lane WHERE pop_name IS NOT NULL ORDER BY name,id LIMIT 250"),
  option("SELECT DISTINCT reseller_id id,reseller_name name FROM lane WHERE reseller_name IS NOT NULL ORDER BY name,id LIMIT 250"),
  option(`SELECT DISTINCT person.id,person.name FROM lane JOIN staff person ON ${assignedMatch("lane")} ORDER BY person.name,person.id LIMIT 250`),
 ])]);
 const [methods,pops,resellers,staff]=options.map(x=>x.results);
 const rows=results.map(r=>({kind:r.kind,id:r.id,payment_date:r.payment_date,payment_method:r.payment_method,
  transaction_reference:r.transaction_reference,receipt_number:r.receipt_number,client_code:r.client_code,entered_customer_code:r.client_code,
  customer_name:r.customer_name,amount:r.amount,payment_status:r.payment_status,status:r.status,settlement_status:r.settlement_status,
  approved_at:r.approved_at,payer_phone:walletLabel(r.wallet),channel:r.channel,payment_source:r.payment_source,recorded_at:r.recorded_at,updated_at:r.updated_at,pop_name:r.pop_name,reseller_name:r.reseller_name}));
 return {rows,stats,total,pages,page,limit,filters:{reseller,responsible,pop,paymentFrom,channel},
  options:{methods:methods??[],pops:pops??[],resellers:resellers??[],staff:staff??[]},print:kind==="print"};
}
export function providerHistoryCsv(rows:Awaited<ReturnType<typeof readProviderPaymentHistory>>["rows"]){
 const cell=(value:unknown)=>{const v=String(value??"");return '"'+(/^[\s\u0000]*[=+@-]/.test(v)||/^[\t\r\n]/.test(v)?"'":"")+v.replace(/"/g,'""')+'"';};
 const headers=["Tran Date","Tran ID","From Wallet","Amount","Payment Status","Reference","CCode","Customer","Gateway","Type For","Payment Source / Channel","Settlement Status","Timestamp","Updated On","POP","Reseller"];
 return "\uFEFF"+[headers,...rows.map(r=>[r.payment_date,r.transaction_reference,r.payer_phone,r.amount,r.payment_status,r.receipt_number,r.client_code,r.customer_name,r.payment_method,r.channel,r.payment_source,r.settlement_status,r.recorded_at,r.updated_at,r.pop_name,r.reseller_name])].map(row=>row.map(cell).join(",")).join("\r\n");
}
