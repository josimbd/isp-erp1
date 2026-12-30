import {hasPermission,type AuthEnv,type StaffSession} from "./auth.server";
import {cascade} from "./cascade.server";
import {requireBtrcTenant,readConfirmedSynthetic} from "./btrc-reporting.server";
import {confirmedSyntheticExclusionSql,validActivationSql} from "./btrc-client-eligibility";
import {STAFF_CUSTOMER_SCOPE_SQL} from "./customer-branch-scope.server";
import {dhakaCalendarDate} from "./daily-billing-preflight";
import {sandboxPaymentSql,paymentSourceSql} from "./provider-payment-history.server";
import {unrestrictedDashboardScope} from "../../src/core/cacheLayer";

const methods=["cash","bkash","nagad","bank","cheque","other","unknown"] as const;
type Method=typeof methods[number];
type ReceiptRow={method:Method;transactions:number;amount:number;verified_transactions:number;verified_amount:number;invalid:number};
type Bucket={kind:"package"|"unassigned"|"unavailable_package"|"remaining_packages";packageId:number|null;name:string|null;connections:number;shareBps:number};
type GroupRow={kind:Bucket["kind"]|"unverified_activation";package_id:number|null;name:string|null;connections:number};
type Available<T>={status:"ready"}&T;
type Result<T>=Available<T>|{status:"unavailable"}|null;
export type ReceiptBreakdown=Result<{date:string;total:number;transactions:number;rows:Omit<ReceiptRow,"invalid">[]}>;
export type PackageBreakdown=Result<{asOfDate:string;total:number;unverifiedActivation:number;rows:Bucket[]}>;
export type DashboardReporting={receipts:ReceiptBreakdown;packages:PackageBreakdown};
const unavailable={status:"unavailable"} as const;
const hidden=():DashboardReporting=>({receipts:null,packages:null});
const scopeFence=`EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?)`;
const globalFence=`(EXISTS(SELECT 1 FROM staff a WHERE a.id=? AND a.is_active=1 AND a.role IN ('admin','super_admin'))
 AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM staff_branch_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=?))`;
const count=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0;
const money=(n:unknown):n is number=>typeof n==="number"&&Number.isFinite(n);

type Scope={sql:string;args:(string|number)[]};
function reportScope(tenant:string,actor:StaffSession,global:boolean):Scope{
 return {sql:`${scopeFence} AND (${global?globalFence+" OR ":""}${STAFF_CUSTOMER_SCOPE_SQL})`,
  args:[tenant,...(global?[actor.staffId,actor.staffId,actor.staffId,actor.staffId]:[]),actor.staffId]};
}
async function receiptBreakdown(db:D1Database,scope:Scope,date:string):Promise<ReceiptBreakdown>{
 try{
  const hasOrders=(await db.prepare(`SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name IN ('payment_checkout_attempts','payment_merchant_accounts')`).first<{n:number}>())?.n===2;
  // Same receipt population and money as the existing Dashboard's daily collection.
  // Recorded method is not provider proof. Only independently verified matched
  // auto settlements count in the bKash/Nagad verification subset.
  const {results}=await db.prepare(`WITH receipts AS (
   SELECT lower(trim(coalesce(p.payment_method,''))) AS recorded_method,
    p.amount+COALESCE(p.advance_amount,0) AS receipt_amount,
    CASE WHEN typeof(p.amount) NOT IN ('integer','real') OR typeof(COALESCE(p.advance_amount,0)) NOT IN ('integer','real') THEN 1 ELSE 0 END AS invalid,
    EXISTS(SELECT 1 FROM payment_settlements s JOIN invoices i ON i.id=s.invoice_id AND i.customer_id=s.customer_id
      WHERE s.payment_id=p.id AND s.customer_id=p.customer_id AND s.invoice_id=p.invoice_id
      AND s.status='auto_settled' AND s.settlement_mode='auto' AND s.currency='BDT'
      AND s.verified_at IS NOT NULL AND s.transaction_id IS NOT NULL AND trim(s.transaction_id)<>''
      AND s.transaction_id=p.transaction_id AND s.amount=p.amount AND COALESCE(p.advance_amount,0)=0
      AND ((s.gateway='bkash' AND lower(trim(p.payment_method))='bkash' AND ${paymentSourceSql(hasOrders)} IN ('bkash_pgw','bkash_paybill'))
        OR (s.gateway='nagad' AND lower(trim(p.payment_method))='nagad' AND ${paymentSourceSql(hasOrders)} IN ('nagad_pgw','nagad_paybill')))) AS verified_provider
   FROM payments p LEFT JOIN customers c ON c.id=p.customer_id
   WHERE lower(p.payment_status)='completed' AND NOT ${sandboxPaymentSql("p")}
     AND date(p.payment_date,'+6 hours')=? AND ${scope.sql}
  ), grouped AS (
   SELECT CASE WHEN recorded_method IN ('bank','bank_transfer') THEN 'bank'
     WHEN recorded_method IN ('cash','bkash','nagad','cheque') THEN recorded_method
     WHEN recorded_method IN ('rocket','sslcommerz','upay','manual_send_money','other') THEN 'other'
     ELSE 'unknown' END method,receipt_amount,verified_provider,invalid FROM receipts
  ) SELECT method,COUNT(*) transactions,COALESCE(SUM(receipt_amount),0) amount,
   COUNT(CASE WHEN verified_provider THEN 1 END) verified_transactions,
   COALESCE(SUM(CASE WHEN verified_provider THEN receipt_amount ELSE 0 END),0) verified_amount,
   SUM(invalid) invalid FROM grouped GROUP BY method`).bind(date,...scope.args).all<ReceiptRow>();
  if(results.some(r=>!methods.includes(r.method)||!count(r.transactions)||!count(r.verified_transactions)||r.verified_transactions>r.transactions||!money(r.amount)||!money(r.verified_amount)||r.invalid!==0))return unavailable;
  const rows=methods.map(method=>{
   const row=results.find(r=>r.method===method);
   return {method,transactions:row?.transactions??0,amount:row?.amount??0,verified_transactions:row?.verified_transactions??0,verified_amount:row?.verified_amount??0};
  });
  const total=rows.reduce((sum,r)=>sum+r.amount,0),transactions=rows.reduce((sum,r)=>sum+r.transactions,0);
  return money(total)&&count(transactions)?{status:"ready",date,total,transactions,rows}:unavailable;
 }catch{return unavailable;}
}

async function packageBreakdown(env:AuthEnv,tenant:string,scope:Scope,date:string):Promise<PackageBreakdown>{
 try{
  // No inference from customer names or payment sandbox eligibility. Use the
  // existing explicit owner-confirmed synthetic designation for current clients.
  await readConfirmedSynthetic(env,tenant);
  const {results}=await env.DB.prepare(`WITH eligible AS (
   SELECT c.package_id,CASE WHEN ${validActivationSql} AND c.connection_date<=? THEN 1 ELSE 0 END as activated
   FROM customers c WHERE c.archived_at IS NULL AND lower(trim(coalesce(c.status,'')))='active'
    AND lower(trim(coalesce(c.billing_status,''))) IN ('active','free')
    AND ${confirmedSyntheticExclusionSql} AND ${scope.sql}
  ), classified AS (
   SELECT CASE WHEN activated=0 THEN 'unverified_activation' WHEN e.package_id IS NULL OR e.package_id=0 THEN 'unassigned'
      WHEN p.id IS NULL OR coalesce(p.is_active,0)<>1 OR trim(coalesce(p.name,''))='' THEN 'unavailable_package' ELSE 'package' END kind,
     CASE WHEN activated=1 AND p.is_active=1 AND trim(coalesce(p.name,''))<>'' THEN p.id END package_id,
     CASE WHEN activated=1 AND p.is_active=1 AND trim(coalesce(p.name,''))<>'' THEN p.name END name
   FROM eligible e LEFT JOIN packages p ON p.id=e.package_id
  ), counts AS (
   SELECT kind,CASE WHEN kind='package' THEN package_id END package_id,
    CASE WHEN kind='package' THEN name END name,COUNT(*) connections FROM classified GROUP BY 1,2,3
  ), ranked AS (
   SELECT *,ROW_NUMBER() OVER (PARTITION BY kind ORDER BY connections DESC,package_id) rank FROM counts
  ), bounded AS (
   SELECT CASE WHEN kind='package' AND rank>8 THEN 'remaining_packages' ELSE kind END kind,
    CASE WHEN kind='package' AND rank<=8 THEN package_id END package_id,
    CASE WHEN kind='package' AND rank<=8 THEN name END name,connections FROM ranked
  ) SELECT kind,package_id,name,SUM(connections) connections FROM bounded GROUP BY kind,package_id,name
    ORDER BY CASE kind WHEN 'package' THEN 0 WHEN 'remaining_packages' THEN 1 WHEN 'unassigned' THEN 2 WHEN 'unavailable_package' THEN 3 ELSE 4 END,connections DESC,package_id`).bind(date,...scope.args).all<GroupRow>();
  if(results.length>12||results.some(r=>!count(r.connections)||!['package','unassigned','unavailable_package','remaining_packages','unverified_activation'].includes(r.kind)||r.kind==='package'&&(!count(r.package_id)||r.package_id===0||typeof r.name!=="string")))return unavailable;
  const unverifiedActivation=results.find(r=>r.kind==="unverified_activation")?.connections??0;
  const visible=results.filter((r):r is GroupRow&{kind:Bucket["kind"]}=>r.kind!=="unverified_activation"),total=visible.reduce((sum,r)=>sum+r.connections,0);
  if(!count(total))return unavailable;
  // Largest-remainder rounding preserves the full denominator, even when
  // many packages are condensed in the explicit remainder bucket.
  const rows=visible.map(r=>({kind:r.kind,packageId:r.package_id,name:r.name,connections:r.connections,shareBps:total?Math.floor(r.connections/total*10000):0}));
  if(total){
   const remaining=10000-rows.reduce((sum,r)=>sum+r.shareBps,0);
   if(remaining<0||remaining>rows.length)return unavailable;
   const order=rows.map((r,i)=>({i,remainder:r.connections/total*10000-r.shareBps})).sort((a,b)=>b.remainder-a.remainder||a.i-b.i);
   for(const {i} of order.slice(0,remaining))rows[i].shareBps++;
  }
  return {status:"ready",asOfDate:date,total,unverifiedActivation,rows};
 }catch{return unavailable;}
}

// Server-only internal entrypoint: actor comes from the authenticated loader.
// OFF/denied cards are absent (null); failed authorized reads are unavailable.
// No shared KV, historical extrapolation, provider calls or data writes.
export async function readDashboardReporting(env:AuthEnv,actor:StaffSession,now=new Date()):Promise<DashboardReporting>{
 if(!actor||!count(actor.staffId)||actor.staffId===0||!hasPermission(actor,"dashboard.view"))return hidden();
 try{
  const [rights,tenant]=await Promise.all([cascade(env,actor),requireBtrcTenant(env)]);
  if(!rights.permission("dashboard.view"))return hidden();
  const receiptAllowed=hasPermission(actor,"dashboard.finance.view")&&rights.permission("dashboard.finance.view")&&hasPermission(actor,"payments.view")&&rights.permission("payments.view")&&rights.pathLevel("/billing/list")>0&&rights.pathLevel("/billing/collections")>0&&rights.cards("widget.collections");
  const packageAllowed=hasPermission(actor,"customers.view")&&rights.permission("customers.view")&&rights.pathLevel("/customers")>0&&rights.cards("widget.clients");
  if(!receiptAllowed&&!packageAllowed)return hidden();
  const scope=reportScope(tenant,actor,rights.owner&&await unrestrictedDashboardScope(env.DB,actor)),date=dhakaCalendarDate(now);
  const [receipts,packages]=await Promise.all([receiptAllowed?receiptBreakdown(env.DB,scope,date):null,packageAllowed?packageBreakdown(env,tenant,scope,date):null]);
  return {receipts,packages};
 }catch{return hidden();}
}
