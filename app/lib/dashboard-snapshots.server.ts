import {clientLifecycleOptions,displayedLifecycle,type ClientLifecycle} from "./client-lifecycle";
import {dhakaCalendarDate} from "./daily-billing-preflight";
import {STAFF_CUSTOMER_SCOPE_SQL} from "./customer-branch-scope.server";
import {CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL} from "./db";
import {invoiceReportingDueSql,sandboxPaymentSql} from "./provider-payment-history.server";
import {unrestrictedDashboardScope} from "../../src/core/cacheLayer";

type Actor={staffId:number;role:string};
type Unavailable={available:false;reason:"scope_or_schema_unavailable"|"invalid_data"|"invalid_period"};
type Snapshot<T>={available:true;data:T}|Unavailable;
const unavailable=(reason:Unavailable["reason"]):Unavailable=>({available:false,reason});
const whole=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0;
const ratio=(n:number,d:number)=>Number((BigInt(n)*10000n+BigInt(d)/2n)/BigInt(d))/100;

// Authenticated installation-local actor only. The route must enforce dashboard,
// resource/card visibility, customers.view or billing.view + dashboard.finance.view.
async function snapshotScope(db:D1Database,actor:Actor){
  if(!whole(actor.staffId)||actor.staffId===0)throw Error("Invalid actor");
  const marker=await db.prepare("SELECT tenant_id FROM reseller_wallet_installation WHERE singleton=1").first<{tenant_id:string}>();
  if(!marker?.tenant_id)throw Error("Installation identity unavailable");
  const drift=await db.prepare(`WITH raw AS (
    SELECT branch_id,pop_id FROM staff_branch_scopes WHERE staff_id=?
    UNION ALL SELECT NULL,pop_id FROM staff_direct_pop_scopes WHERE staff_id=?
  ) SELECT 1 FROM raw r WHERE NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes s WHERE s.staff_id=? AND s.branch_id IS r.branch_id AND s.pop_id IS r.pop_id)
    UNION ALL SELECT 1 FROM enterprise_staff_scopes s WHERE s.staff_id=? AND NOT EXISTS(SELECT 1 FROM raw r WHERE r.branch_id IS s.branch_id AND r.pop_id IS s.pop_id) LIMIT 1`)
    .bind(actor.staffId,actor.staffId,actor.staffId,actor.staffId).first();
  if(drift)throw Error("Staff scope unavailable");
  const unrestricted=await unrestrictedDashboardScope(db,actor);
  const scoped=`${STAFF_CUSTOMER_SCOPE_SQL} AND EXISTS(
    SELECT 1 FROM erp_mikrotik_routers directory_router LEFT JOIN packages p ON p.id=c.package_id
    WHERE ${CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL})`;
  // Preserve unassigned local customer rows for unscoped owners, but never include
  // a customer with an explicit foreign managed-router association.
  const local=`EXISTS(SELECT 1 FROM reseller_wallet_installation installation WHERE installation.singleton=1
    AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.tenant_id<>installation.tenant_id AND (
      m.router_id=c.mikrotik_router_id OR (SELECT p.mikrotik_router_id FROM packages p WHERE p.id=c.package_id)=m.router_id
      OR EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.customer_id=c.id AND d.router_id=m.router_id AND d.status!='retired')
    )))`;
  const scope=unrestricted?`(NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=?
    UNION ALL SELECT 1 FROM staff_branch_scopes WHERE staff_id=?
    UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=?) OR (${scoped}))`:scoped;
  return {sql:`(${local}) AND (${scope})`,args:unrestricted?[actor.staffId,actor.staffId,actor.staffId,actor.staffId]:[actor.staffId]};
}

type Category=ClientLifecycle|"unknown";
type StatusRow={
  status:string;billing_status:string;total:number;newCount:number;unknownCreated:number;
  eligible:number;expired:number;notExpired:number;unknownDate:number;unknownEligibility:number;vipExempt:number;
};
export type CustomerStatusSnapshot={
  asOf:string;total:number;categories:{key:Category;count:number;percent:number|null}[];
  expiry:{eligible:number;expired:number;notExpired:number;unknownDate:number;unknownEligibility:number;vipExempt:number};
  newThisMonth:{month:string;count:number;unknownDate:number};
};
export async function readCustomerStatusSnapshot(db:D1Database,actor:Actor,now:Date):Promise<Snapshot<CustomerStatusSnapshot>>{
  try{
    const scope=await snapshotScope(db,actor),today=dhakaCalendarDate(now),month=today.slice(0,7);
    const active="status='active' AND billing_status='active'";
    const eligible=`${active} AND protocol='pppoe' AND vip=0`;
    const validExpiry="expiry BETWEEN '2000-01-01' AND '9999-12-31' AND date(expiry,'+0 days')=expiry";
    const rows=(await db.prepare(`WITH scoped AS (
      SELECT lower(trim(coalesce(c.status,''))) AS status,lower(trim(coalesce(c.billing_status,''))) AS billing_status,
        lower(trim(coalesce(c.protocol_type,''))) AS protocol,coalesce(c.is_vip,0) AS vip,
        substr(coalesce(c.expire_date,''),1,10) AS expiry,
        CASE WHEN date(substr(c.created_at,1,10),'+0 days')=substr(c.created_at,1,10) AND julianday(c.created_at)<=julianday(?)
          THEN strftime('%Y-%m',c.created_at,'+6 hours') END AS createdMonth
      FROM customers c WHERE c.archived_at IS NULL AND ${scope.sql}
    ) SELECT status,billing_status,COUNT(*) AS total,
      COUNT(CASE WHEN createdMonth=? THEN 1 END) AS newCount,
      COUNT(CASE WHEN createdMonth IS NULL THEN 1 END) AS unknownCreated,
      COUNT(CASE WHEN ${eligible} THEN 1 END) AS eligible,
      COUNT(CASE WHEN ${eligible} AND ${validExpiry} AND expiry<? THEN 1 END) AS expired,
      COUNT(CASE WHEN ${eligible} AND ${validExpiry} AND expiry>=? THEN 1 END) AS notExpired,
      COUNT(CASE WHEN ${eligible} AND NOT coalesce((${validExpiry}),0) THEN 1 END) AS unknownDate,
      COUNT(CASE WHEN ${active} AND (protocol NOT IN ('pppoe','hotspot','static-ip','dhcp','ipoe') OR (protocol='pppoe' AND vip NOT IN (0,1))) THEN 1 END) AS unknownEligibility,
      COUNT(CASE WHEN ${active} AND protocol='pppoe' AND vip=1 THEN 1 END) AS vipExempt
      FROM scoped GROUP BY status,billing_status LIMIT 501`).bind(now.toISOString(),...scope.args,month,today,today).all<StatusRow>()).results;
    if(rows.length>500)return unavailable("invalid_data");
    const keys:Category[]=[...clientLifecycleOptions.map(x=>x.value),"unknown"];
    const counts=Object.fromEntries(keys.map(key=>[key,0])) as Record<Category,number>;
    let total=0,newCount=0,unknownCreated=0;
    const expiry={eligible:0,expired:0,notExpired:0,unknownDate:0,unknownEligibility:0,vipExempt:0};
    for(const row of rows){
      if(![row.total,row.newCount,row.unknownCreated,...Object.keys(expiry).map(k=>row[k as keyof typeof expiry])].every(whole)||
          row.newCount+row.unknownCreated>row.total||row.expired+row.notExpired+row.unknownDate!==row.eligible||
          row.eligible+row.unknownEligibility+row.vipExempt>row.total)return unavailable("invalid_data");
      counts[displayedLifecycle(row)??"unknown"]+=row.total;
      total+=row.total;newCount+=row.newCount;unknownCreated+=row.unknownCreated;
      for(const key of Object.keys(expiry) as (keyof typeof expiry)[])expiry[key]+=row[key];
    }
    if(![total,newCount,unknownCreated,...Object.values(counts),...Object.values(expiry)].every(whole))return unavailable("invalid_data");
    return {available:true,data:{asOf:today,total,categories:keys.map(key=>({key,count:counts[key],percent:total?ratio(counts[key],total):null})),
      expiry,newThisMonth:{month,count:newCount,unknownDate:unknownCreated}}};
  }catch{return unavailable("scope_or_schema_unavailable")}
}

export type BillingPeriodSnapshot={
  period:string;invoiceCount:number;billedMinor:number;collectedMinor:number;dueMinor:number;discountMinor:number;dueClients:number;
  collectedPercent:number|null;percentReason:"no_bill_amount"|"unreconciled_invoice"|null;unreconciledInvoices:number;
};
const cents=(value:string)=>`CAST(ROUND((${value})*100) AS INTEGER)`;
// Existing REAL money must be integral paisa within floating-point tolerance.
const validMoney=(value:string)=>`(typeof(${value}) IN ('integer','real') AND (${value})>=0
  AND (${value})*100<=9007199254740991 AND abs((${value})*100-round((${value})*100))<=0.000001)`;
export async function readBillingPeriodSnapshot(db:D1Database,actor:Actor,period:string,now:Date):Promise<Snapshot<BillingPeriodSnapshot>>{
  try{
    if(!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(period)||period>dhakaCalendarDate(now).slice(0,7))return unavailable("invalid_period");
    const scope=await snapshotScope(db,actor);
    const validBill=validMoney("i.amount"),validDue=validMoney("i.due"),validPayment=validMoney("p.amount"),validDiscount=validMoney("coalesce(p.discount_amount,0)");
    const row=await db.prepare(`WITH issued AS (
      SELECT i.id,i.customer_id,i.amount,${invoiceReportingDueSql("i")} AS due
      FROM invoices i JOIN customers c ON c.id=i.customer_id
      WHERE i.archived_at IS NULL AND c.archived_at IS NULL AND lower(i.status) IN ('paid','partial','unpaid','overdue')
      AND COALESCE(NULLIF(i.billing_period,''),strftime('%Y-%m',COALESCE(i.issue_date,i.created_at),'+6 hours'))=? AND ${scope.sql}
    ), allocated AS (
      SELECT i.id,i.customer_id,
        CASE WHEN ${validBill} THEN ${cents("i.amount")} ELSE 0 END AS billed,
        CASE WHEN ${validDue} THEN ${cents("i.due")} ELSE 0 END AS due,
        SUM(CASE WHEN p.id IS NOT NULL AND ${validPayment} THEN ${cents("p.amount")} ELSE 0 END) AS collected,
        SUM(CASE WHEN p.id IS NOT NULL AND ${validDiscount} THEN ${cents("coalesce(p.discount_amount,0)")} ELSE 0 END) AS discount,
        CASE WHEN ${validBill} AND ${validDue} THEN 0 ELSE 1 END+
          COUNT(CASE WHEN p.id IS NOT NULL AND NOT coalesce((${validPayment} AND ${validDiscount}),0) THEN 1 END) AS invalid
      FROM issued i LEFT JOIN payments p ON p.invoice_id=i.id AND p.customer_id=i.customer_id
        AND lower(p.payment_status)='completed' AND NOT ${sandboxPaymentSql("p")}
      GROUP BY i.id,i.customer_id,i.amount,i.due
    ) SELECT COUNT(*) AS invoiceCount,coalesce(SUM(billed),0) AS billedMinor,
      coalesce(SUM(collected),0) AS collectedMinor,coalesce(SUM(due),0) AS dueMinor,
      coalesce(SUM(discount),0) AS discountMinor,
      COUNT(DISTINCT CASE WHEN due>0 THEN customer_id END) AS dueClients,
      coalesce(SUM(invalid),0) AS invalid,
      COUNT(CASE WHEN billed<>collected+discount+due THEN 1 END) AS unreconciledInvoices
    FROM allocated`).bind(period,...scope.args).first<Omit<BillingPeriodSnapshot,"period"|"collectedPercent"|"percentReason">&{invalid:number}>();
    if(!row||!Object.values(row).every(whole)||row.invalid>0)return unavailable("invalid_data");
    const {invalid,...values}=row;
    const percentReason=values.unreconciledInvoices>0?"unreconciled_invoice":values.billedMinor===0?"no_bill_amount":null;
    return {available:true,data:{period,...values,percentReason,collectedPercent:percentReason===null?ratio(values.collectedMinor,values.billedMinor):null}};
  }catch{return unavailable("scope_or_schema_unavailable")}
}
