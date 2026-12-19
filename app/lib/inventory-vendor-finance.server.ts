export async function inventoryVendorLinksReady(db:D1Database){
 return !!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='inv_vendor_purchase_links'").first();
}

/** Operations here assume route-level same-origin and granular authorization. */
const validId=(id:number)=>Number.isSafeInteger(id)&&id>0;
const validDate=(date:string)=>/^\d{4}-\d\d-\d\d$/.test(date)&&Number.isFinite(Date.parse(date))&&
 new Date(date).toISOString().slice(0,10)===date;
const canonicalUuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
type PurchaseLink={tenant:string;vendorId:string;purchaseRef:string;branch:number};
type FinanceWrite={tenant:string;actor:number;purchaseId:number;postedOn:string};
type PaymentWrite=FinanceWrite&{amountMinor:number;requestRef:string};
type JournalWriteResult={created:boolean;voucherId:number};
function checkWrite(input:FinanceWrite){
 if(!input.tenant||!validId(input.actor)||!validId(input.purchaseId)||!validDate(input.postedOn))
   throw new Response("Invalid finance posting",{status:400});
}
const conflict=()=>new Response("Posting changed, is already recorded with different details, or exceeds outstanding amount.",{status:409});
const unavailable=()=>new Response("Linked vendor purchase unavailable",{status:404});
function journalConflict(error:unknown){
 return /vendor payment exceeds|UNIQUE constraint|journal reference|invalid journal voucher|CHECK constraint|FOREIGN KEY constraint|immutable vendor purchase link/i.test(String(error));
}

/** Append in the same D1 batch as POS document/lines; any missing scope rolls back the receipt. */
export function vendorPurchaseLinkStatement(db:D1Database,input:PurchaseLink){
 const {tenant,vendorId,purchaseRef,branch}=input;
 if(!tenant||!canonicalUuid.test(vendorId)||!canonicalUuid.test(purchaseRef)||!validId(branch))
   throw new Response("Invalid vendor purchase link",{status:400});
 return db.prepare(`INSERT INTO inv_vendor_purchase_links(tenant_id,vendor_id,purchase_id)
   VALUES(?,?,(SELECT p.id FROM inventory_pos_documents p JOIN inv_vendors v
     ON v.tenant_id=p.tenant_id AND v.id=? AND v.status=1 AND v.name=p.counterparty
     WHERE p.tenant_id=? AND p.ref=? AND p.kind='purchase' AND p.branch_id=?))`)
  .bind(tenant,vendorId,vendorId,tenant,purchaseRef,branch);
}

/** Follow immutable correction links; a terminal reversal without replacement leaves no payable. */
const chainForPurchase=`WITH RECURSIVE payable_chain(id) AS (
 SELECT payable_id FROM inv_vendor_purchase_links WHERE tenant_id=?1 AND purchase_id=?2 AND payable_id IS NOT NULL
 UNION
 SELECT c.replacement_voucher_id FROM accounting_journal_corrections c JOIN payable_chain p ON p.id=c.original_voucher_id
 WHERE c.tenant_id=?1
)`;
type PurchaseRow={
 purchaseId:number;reference:string;issuedAt:string;branchId:number;totalMinor:number;
 voucherId:number|null;paidMinor:number|null;dueMinor:number|null;
 financeStatus:"not_posted"|"outstanding"|"paid"|"reversed";
};
type VendorTotals={purchaseMinor:number;paidMinor:number;dueMinor:number;unpostedCount:number;reversedCount:number};
const ZERO_VENDOR_TOTALS:VendorTotals={purchaseMinor:0,paidMinor:0,dueMinor:0,unpostedCount:0,reversedCount:0};
/** Finance-authorized, installation-wide callers only. Unlinked legacy receipts are excluded. */
export async function readVendorPurchaseFinance(db:D1Database,tenant:string,vendorId:string){
 const projection=(recent:boolean)=>`WITH RECURSIVE purchases AS (
  SELECT p.id,p.ref,p.issued_at,p.branch_id,l.payable_id FROM inv_vendor_purchase_links l
  JOIN inventory_pos_documents p ON p.id=l.purchase_id AND p.tenant_id=l.tenant_id AND p.kind='purchase'
  WHERE l.tenant_id=?1 AND l.vendor_id=?2 ${recent?"ORDER BY p.id DESC LIMIT 100":""}
 ), payable_chain(purchase_id,id) AS (
  SELECT id,payable_id FROM purchases WHERE payable_id IS NOT NULL
  UNION
  SELECT p.purchase_id,c.replacement_voucher_id FROM accounting_journal_corrections c
   JOIN payable_chain p ON p.id=c.original_voucher_id WHERE c.tenant_id=?1
 ), active AS (
  SELECT c.purchase_id,v.id,v.net_minor+v.vat_minor+v.sd_minor amount
  FROM payable_chain c JOIN accounting_journal_documents v ON v.id=c.id AND v.tenant_id=?1
  WHERE v.kind='vendor_invoice' AND v.posting_sign=1 AND v.reversed_by_reference IS NULL
 ), totals AS (
  SELECT a.*,coalesce((SELECT sum(v.net_minor*v.posting_sign) FROM accounting_journal_documents v
   WHERE v.tenant_id=?1 AND v.vendor_invoice=a.id AND v.kind='vendor_payment'),0) paid
  FROM active a
 ), entries AS (
  SELECT p.id purchaseId,p.ref reference,p.issued_at issuedAt,p.branch_id branchId,
    coalesce((SELECT sum(l.line_minor) FROM inventory_pos_lines l WHERE l.document_id=p.id),0) totalMinor,
    t.id voucherId,t.paid paidMinor,(t.amount-t.paid) dueMinor,
    CASE WHEN p.payable_id IS NULL THEN 'not_posted' WHEN t.id IS NULL THEN 'reversed'
         WHEN t.amount=t.paid THEN 'paid' ELSE 'outstanding' END financeStatus
  FROM purchases p LEFT JOIN totals t ON t.purchase_id=p.id
 )`;
 const [entries,summary]=await db.batch<PurchaseRow|VendorTotals>([
   db.prepare(projection(true)+" SELECT * FROM entries ORDER BY purchaseId DESC").bind(tenant,vendorId),
   db.prepare(projection(false)+` SELECT coalesce(sum(totalMinor),0) purchaseMinor,
     coalesce(sum(paidMinor),0) paidMinor,coalesce(sum(dueMinor),0) dueMinor,
     coalesce(sum(financeStatus='not_posted'),0) unpostedCount,coalesce(sum(financeStatus='reversed'),0) reversedCount
     FROM entries`).bind(tenant,vendorId),
 ]);
 if(!entries.success||!summary.success)throw new Response("Vendor finance history unavailable",{status:503});
 const totals=(summary.results[0]??ZERO_VENDOR_TOTALS) as VendorTotals;
 if(Object.values(totals).some(n=>!Number.isSafeInteger(n)))throw new Response("Vendor finance totals exceed a safe display range",{status:503});
 return {entries:entries.results as PurchaseRow[],totals};
}

export async function postVendorPurchasePayable(db:D1Database,input:FinanceWrite):Promise<JournalWriteResult>{
 checkWrite(input);
 const {tenant,actor,purchaseId,postedOn}=input;
 const ref="inv-purchase:"+purchaseId;
 const read=()=>db.prepare(`SELECT l.payable_id id,v.actor_id,v.posted_on FROM inv_vendor_purchase_links l
  LEFT JOIN accounting_vouchers v ON v.id=l.payable_id AND v.tenant_id=l.tenant_id
  WHERE l.tenant_id=? AND l.purchase_id=?`).bind(tenant,purchaseId)
   .first<{id:number|null;actor_id:number|null;posted_on:string|null}>();
 const replay=async()=>{
   const previous=await read();
   if(!previous)throw unavailable();
   if(previous.id!==null&&previous.actor_id===actor&&previous.posted_on===postedOn)return {created:false,voucherId:previous.id};
   throw conflict();
 };
 let changed:number;
 try{
  const [voucher,link]=await db.batch([
   db.prepare(`INSERT INTO accounting_vouchers(tenant_id,reference,posted_on,kind,counterparty,net_minor,vat_minor,sd_minor,actor_id)
     SELECT l.tenant_id,?,?,'vendor_invoice',p.counterparty,sum(lines.line_minor),0,0,?
     FROM inv_vendor_purchase_links l JOIN inventory_pos_documents p ON p.id=l.purchase_id AND p.tenant_id=l.tenant_id
     JOIN inventory_pos_lines lines ON lines.document_id=p.id
     WHERE l.tenant_id=? AND l.purchase_id=? AND l.payable_id IS NULL AND date(p.issued_at)<=?
     GROUP BY l.purchase_id HAVING sum(lines.line_minor) BETWEEN 1 AND 9007199254740991`)
    .bind(ref,postedOn,actor,tenant,purchaseId,postedOn),
   db.prepare(`UPDATE inv_vendor_purchase_links SET payable_id=(SELECT id FROM accounting_vouchers WHERE tenant_id=? AND reference=?)
     WHERE changes()=1 AND tenant_id=? AND purchase_id=? AND payable_id IS NULL`).bind(tenant,ref,tenant,purchaseId),
  ]);
  if(!voucher.success||!link.success||voucher.meta.changes!==link.meta.changes)
    throw new Response("Vendor payable posting could not be verified",{status:503});
  changed=link.meta.changes;
 }catch(error){if(journalConflict(error))return replay();throw error;}
 if(changed!==1)return replay();
 const row=await read();
 if(!row?.id)throw new Response("Vendor payable posting could not be verified",{status:503});
 return {created:true,voucherId:row.id};
}

export async function postVendorPurchasePayment(db:D1Database,input:PaymentWrite):Promise<JournalWriteResult>{
 checkWrite(input);
 const {tenant,actor,purchaseId,postedOn,amountMinor,requestRef}=input;
 if(!validId(amountMinor)||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,59}$/.test(requestRef))throw new Response("Invalid vendor payment",{status:400});
 const ref="inv-payment:"+requestRef.toLowerCase();
 const find=()=>db.prepare(chainForPurchase+` SELECT v.id,v.actor_id,v.posted_on,v.net_minor FROM accounting_vouchers v
  WHERE v.tenant_id=?1 AND v.reference=?3 AND v.kind='vendor_payment'
  AND v.vendor_invoice IN (SELECT id FROM payable_chain)`).bind(tenant,purchaseId,ref)
  .first<{id:number;actor_id:number;posted_on:string;net_minor:number}>();
 const replay=async()=>{
  const previous=await find();
  if(previous&&previous.actor_id===actor&&previous.posted_on===postedOn&&previous.net_minor===amountMinor)
    return {created:false,voucherId:previous.id};
  throw conflict();
 };
 let changed:number;
 try{
  const inserted=await db.prepare(chainForPurchase+`
   INSERT INTO accounting_vouchers(tenant_id,reference,posted_on,kind,counterparty,net_minor,vat_minor,sd_minor,vendor_invoice,actor_id)
   SELECT v.tenant_id,?3,?4,'vendor_payment',v.counterparty,?5,0,0,v.id,?6
   FROM accounting_journal_documents v JOIN payable_chain c ON c.id=v.id
   WHERE v.tenant_id=?1 AND v.kind='vendor_invoice' AND v.posting_sign=1 AND v.reversed_by_reference IS NULL
     AND v.posted_on<=?4`).bind(tenant,purchaseId,ref,postedOn,amountMinor,actor).run();
  if(!inserted.success)throw new Response("Vendor payment posting could not be verified",{status:503});
  changed=inserted.meta.changes;
 }catch(error){if(journalConflict(error))return replay();throw error;}
 if(changed!==1)return replay();
 const row=await find();
 if(!row?.id)throw new Response("Vendor payment posting could not be verified",{status:503});
 return {created:true,voucherId:row.id};
}
