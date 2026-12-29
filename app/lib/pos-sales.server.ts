import type {AuthEnv,StaffSession} from "./auth.server";
import {hasPermission} from "./auth.server";
import {inventoryGlobalAccess} from "./inventory-workspace-scope.server";
import {inventoryPolicy} from "./inventory-usage-policy.server";
import {cascade} from "./cascade.server";

export async function saleScope(env:AuthEnv,actor:StaffSession,context:{profile:true}|{profile:false;rights:Awaited<ReturnType<typeof cascade>>}){
 if(!hasPermission(actor,"inventory.pos.manage"))return null;
 const access=context.profile?await cascade(env,actor):context.rights;
 if(context.profile&&(!access.permission("billing.view")||!access.permission("payments.view")||!access.permission("customers.view")))return null;
 if(access.pathLevel("/inventory/pos")<3||!access.permission("inventory.pos.manage"))return null;
 const {tenant,settings}=await inventoryPolicy(env);
 if(!settings.flags.inventory||!settings.flags.pos)return null;
 const admin=await inventoryGlobalAccess(env,actor);
 if(!admin&&!hasPermission(actor,"inventory.view"))return null;
 const rows=await env.DB.prepare(`SELECT b.id FROM jos_inventory_branches b WHERE b.active=1
   AND (?=1 OR EXISTS(SELECT 1 FROM jos_inventory_staff_branches sb WHERE sb.staff_id=? AND sb.branch_id=b.id))`)
   .bind(Number(admin),actor.staffId).all<{id:number}>();
 const branches=rows.results.map(b=>b.id).filter(id=>!settings.hiddenBranchIds.includes(id));
 return branches.length?{tenant,branches:JSON.stringify(branches)}:null;
}
export async function saleSchema(db:D1Database){
 return !!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='pos_check_corrected_receipt'").first();
}
export async function clientSales(db:D1Database,scope:NonNullable<Awaited<ReturnType<typeof saleScope>>>,customer:number,
 from:string|null,to:string|null,page:number){
 const {tenant,branches}=scope;
 const ready=await saleSchema(db);
 // Legacy POS recorded an exact document:subscriber pair. Never match names, phone numbers or CRM IDs.
 const sql=`WITH sales AS (
   SELECT d.id,d.issued_at,b.name branch,
    ${ready?"s.total_minor":"NULL"} recorded,
    ${ready?"CASE WHEN s.document_id IS NOT NULL THEN coalesce((SELECT sum(r.amount) FROM pos_recorded_cash r WHERE r.document_id=d.id AND r.tenant_id=d.tenant_id),0) END":"NULL"} paid,
    (SELECT sum(line_minor) FROM inventory_pos_lines l WHERE l.document_id=d.id) goods,
    ${ready?"(SELECT sum(line_minor) FROM pos_service_lines l WHERE l.document_id=d.id)":"NULL"} services
   FROM inventory_pos_documents d JOIN jos_inventory_branches b ON b.id=d.branch_id AND b.active=1
   ${ready?"LEFT JOIN pos_client_sales s ON s.tenant_id=d.tenant_id AND s.document_id=d.id":""}
   WHERE d.tenant_id=? AND d.kind='sale' AND d.branch_id IN (SELECT value FROM json_each(?))
   AND (${ready?"s.customer_id=? OR s.document_id IS NULL AND ":""}EXISTS(SELECT 1 FROM inv_audit_logs a
     WHERE a.tenant_id=d.tenant_id AND a.action='post' AND a.entity_type='pos_isp_subscriber'
       AND a.entity_id=CAST(d.id AS TEXT)||':'||?))
   AND (? IS NULL OR date(d.issued_at,'+6 hours')>=?) AND (? IS NULL OR date(d.issued_at,'+6 hours')<=?)
 ) SELECT *,coalesce(recorded,goods) total,COUNT(*) OVER() n,
   SUM(coalesce(recorded,goods)) OVER() billed,SUM(paid) OVER() received,
   SUM(recorded-paid) OVER() outstanding,COUNT(*) OVER()-COUNT(paid) OVER() unknown
 FROM sales ORDER BY id DESC LIMIT 25 OFFSET ?`;
 const rows=await db.prepare(sql).bind(tenant,branches,...(ready?[customer]:[]),String(customer),from,from,to,to,(page-1)*25)
  .all<{id:number;branch:string;issued_at:string;total:number;paid:number|null;goods:number|null;services:number|null;
    n:number;billed:number;received:number|null;outstanding:number|null;unknown:number}>();
 return {rows:rows.results,page};
}

export async function cashAllowed(env:AuthEnv,actor:StaffSession){
 if(!hasPermission(actor,"finance.journal.manage")||!hasPermission(actor,"payments.create")||
   !hasPermission(actor,"payments.view")||!await inventoryGlobalAccess(env,actor))return false;
 const rights=await cascade(env,actor);
 return rights.pathLevel("/inventory/pos")>=3 && rights.permission("finance.journal.manage") &&
   rights.permission("payments.create") && rights.permission("payments.view") &&
   !await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1")
    .bind(actor.staffId,actor.staffId).first();
}
export function cashStatements(db:D1Database,tenant:string,branch:number,actor:number,saleRef:string,receiptRef:string,amount:number){
 const date=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
 const ref="POS-"+receiptRef;
 return [
  db.prepare(`INSERT INTO accounting_vouchers(tenant_id,reference,posted_on,kind,counterparty,net_minor,vat_minor,sd_minor,actor_id)
    VALUES(?,?,?,'income',(SELECT counterparty FROM inventory_pos_documents
      WHERE tenant_id=? AND ref=? AND branch_id=? AND kind='sale'),?,0,0,?)`).bind(tenant,ref,date,tenant,saleRef,branch,amount,actor),
  db.prepare(`INSERT INTO pos_cash_receipts(voucher_id,document_id) VALUES(
    (SELECT id FROM accounting_vouchers WHERE tenant_id=? AND reference=?),
    (SELECT document_id FROM pos_client_sales WHERE tenant_id=? AND document_id=(
       SELECT id FROM inventory_pos_documents WHERE tenant_id=? AND ref=? AND branch_id=?)))`).bind(tenant,ref,tenant,tenant,saleRef,branch)
 ];
}

// Sum each line type separately so a mixed invoice never multiplies either amount.
export async function currentSales(db:D1Database,scope:NonNullable<Awaited<ReturnType<typeof saleScope>>>,
 month:string,products:boolean,services:boolean){
 if(!await saleSchema(db))return null;
 const sums=await db.prepare(`WITH visible AS (
   SELECT d.id FROM inventory_pos_documents d
   WHERE d.tenant_id=? AND d.kind='sale' AND d.branch_id IN (SELECT value FROM json_each(?))
     AND strftime('%Y-%m',d.issued_at,'+6 hours')=?
 ) SELECT
   ${products?"(SELECT coalesce(sum(line_minor),0) FROM inventory_pos_lines WHERE document_id IN (SELECT id FROM visible))":"NULL"} products,
   ${services?"(SELECT coalesce(sum(line_minor),0) FROM pos_service_lines WHERE document_id IN (SELECT id FROM visible))":"NULL"} services`)
  .bind(scope.tenant,scope.branches,month).first<{products:number|null;services:number|null}>();
 return sums;
}
