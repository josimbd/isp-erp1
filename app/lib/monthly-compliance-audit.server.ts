import {getStaffSession,hasPermission,type AuthEnv} from "./auth.server";
import {cascade} from "./cascade.server";
import {featureEnabled} from "./enterprise-controls.server";
import {requireBtrcTenant,readConfirmedSynthetic,reportHeaders} from "./btrc-reporting.server";
import {confirmedSyntheticExclusionSql,validActivationSql} from "./btrc-client-eligibility";
import {strictDate,strictMonth} from "./btrc-report-period";
import {sandboxPaymentSql,invoiceReportingDueSql} from "./provider-payment-history.server";
import type {CollectorTelemetryEnv} from "./collector-telemetry.server";

export type AuditEnv=AuthEnv & CollectorTelemetryEnv;
export type AuditPeriod={mode:"monthly"|"custom";month:string;from:string;to:string;today:string};
export type AuditRow={section:string;metric:string;period:string;value:number|null;unit:string;evidence:string};
const fail=(message:string,status:number)=>new Response(message,{status,headers:reportHeaders});
const viewPermissions=["btrc.dis.view","btrc.upstream.view","customers.view","billing.view","payments.view","finance.journal.manage","payments.settlement.settings"];
const sourcePaths=["/modules/reports","/reports/btrc-dis","/reports/btrc-upstream","/customers","/billing/list","/billing/collections","/finance/journal","/finance/reseller-wallets","/pop/funding"];
const endOfMonth=(month:string)=>{const [y,m]=month.split("-").map(Number);return new Date(Date.UTC(y,m,0)).toISOString().slice(0,10)};
const dhakaDate=(now:Date)=>new Date(now.getTime()+6*3600000).toISOString().slice(0,10);

export async function auditAccess(env:AuditEnv,request:Request){
 const actor=await getStaffSession(env,request,false,{throwOnError:true});
 if(!actor)throw fail("Staff login required",401);
 if(!await featureEnabled(env,"monthly_audit_reports"))throw fail("Not found",404);
 if(!["admin","super_admin"].includes(actor.role)||!viewPermissions.every(p=>hasPermission(actor,p)))throw fail("Installation audit permission required",403);
 const tenant=await requireBtrcTenant(env);
 // A complete installation report includes legacy aggregates with no row-level tenant or branch identifiers.
 const scope=await env.DB.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM staff_branch_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId,actor.staffId,actor.staffId).first();
 if(scope)throw fail("Installation audit permission required",403);
 const rights=await cascade(env,actor);
 if(!sourcePaths.every(path=>rights.pathLevel(path)>0))throw fail("Installation audit permission required",403);
 const canExport=hasPermission(actor,"btrc.dis.export")&&hasPermission(actor,"btrc.upstream.export")&&
  sourcePaths.every(path=>rights.pathLevel(path)>=3)&&rights.allowed.has("billing.export")&&rights.allowed.has("payments.export");
 return {actor,tenant,canExport};
}
export async function auditLinkVisible(env:AuditEnv,request:Request){
 try{await auditAccess(env,request);return true;}catch{return false;}
}

export function auditPeriod(params:URLSearchParams,now=new Date()):AuditPeriod{
 const today=dhakaDate(now),mode=params.get("period")||"monthly",month=params.get("month")||today.slice(0,7);
 if(!["monthly","custom"].includes(mode)||!strictMonth(month)||month.slice(0,4)<"1970")throw fail("Invalid report period",400);
 for(const key of ["period","month","from","to","format"])if(params.getAll(key).length>1)throw fail("Ambiguous report filter",400);
 const from=mode==="custom"?params.get("from")||"":month+"-01";
 const requestedTo=mode==="custom"?params.get("to")||"":endOfMonth(month);
 const to=mode==="monthly"&&requestedTo>today?today:requestedTo;
 if(!strictDate(from)||!strictDate(to)||from>to||to>today||Date.parse(to)-Date.parse(from)>365*86400000)throw fail("Select a valid period of at most 366 days ending today or earlier",400);
 return {mode:mode as AuditPeriod["mode"],month,from,to,today};
}
export function completeMonths(period:AuditPeriod){
 const out:string[]=[];
 for(let month=period.from.slice(0,7);month<=period.to.slice(0,7);){
  if(month+"-01">=period.from&&endOfMonth(month)<=period.to&&endOfMonth(month)<period.today)out.push(month);
  const [y,m]=month.split("-").map(Number);
  month=new Date(Date.UTC(y,m,1)).toISOString().slice(0,7);
 }
 return out;
}
export function snapshotSummary(payload:unknown):{subscribers:number;bandwidth:number|null;missing:number}|null{
 if(!payload||typeof payload!=="object"||Array.isArray(payload))return null;
 const data=payload as {rows?:unknown};
 if(!Array.isArray(data.rows)||data.rows.length>10000)return null;
 let sum=0,missing=0;
 for(const r of data.rows){
  if(!r||typeof r!=="object"||Array.isArray(r))return null;
  const n=r.bandwidth_allocation_mbps;
  if(typeof n!=="number"||!Number.isFinite(n)||n<0){missing++;continue;}
  sum+=n;if(!Number.isFinite(sum))return null;
 }
 return {subscribers:data.rows.length,bandwidth:missing?null:sum,missing};
}
const amount=(minor:unknown)=>typeof minor==="number"&&Number.isSafeInteger(minor)?minor/100:null;
const metric=(section:string,name:string,period:string,value:number|null,unit:string,evidence:string):AuditRow=>({section,metric:name,period,value,unit,evidence});
const asCount=(n:unknown)=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0?n:null;
const asBandwidth=(n:unknown)=>typeof n==="number"&&Number.isFinite(n)&&n>=0?n:null;
const dhakaSql=(field:string)=>`CASE WHEN length(${field})=10 THEN date(${field}) ELSE date(${field},'+6 hours') END`;
const invoiceFilter="i.archived_at IS NULL AND c.archived_at IS NULL AND lower(i.status) IN ('paid','unpaid','partial','overdue')";
const realPayment=`lower(p.payment_status)='completed' AND NOT ${sandboxPaymentSql("p")}`;
const commissionPayment=`COALESCE(
 (SELECT p.id FROM payments p JOIN payment_settlements s ON s.payment_id=p.id AND s.customer_id=p.customer_id AND s.invoice_id=p.invoice_id WHERE e.ref='settlement:'||s.id AND s.verified_at IS NOT NULL AND ${realPayment}),
 (SELECT p.id FROM payments p JOIN invoice_tariff_settlements t ON t.payment_id=p.id AND t.invoice_id=p.invoice_id AND t.wallet_id=e.wallet_id WHERE e.ref='tariff-payment:'||p.id AND ${realPayment}))`;

async function monthlySnapshot(env:AuditEnv,month:string){
 try{
  // Local collector snapshots are authoritative where enabled, as in the existing DIS report.
  if(env.COLLECTOR_TELEMETRY_MODE){
   const {readBtrcSnapshots}=await import("./collector-telemetry.server");
   const records=await readBtrcSnapshots(env,month),record=records.find(row=>row.event_id===month);
   if(record){
    const p=record.payload as {rows?:unknown;status?:unknown;subscriber_count?:unknown}|null;
    if(!p||p.status!=="generated")return null;
    const summary=snapshotSummary(p);
    return summary&&p.subscriber_count===summary.subscribers?summary:null;
   }
  }
  const snapshot=await env.DB.prepare("SELECT report_json,subscriber_count,status FROM btrc_dis_monthly_reports WHERE report_month=?").bind(month).first<{report_json:string;subscriber_count:number;status:string}>();
  if(!snapshot||snapshot.status!=="generated")return null;
  const summary=snapshotSummary(JSON.parse(snapshot.report_json));
  return summary&&snapshot.subscriber_count===summary.subscribers?summary:null;
 }catch{return null;}
}
type Aggregate={n:number;minor?:number;due?:number;mbps?:number;known?:number;unverified?:number};
type Group={zone:string;package:string;n:number;known:number;mbps:number};
export async function buildAudit(env:AuditEnv,tenant:string,p:AuditPeriod){
 const db=env.DB,span=p.from+" to "+p.to,asOf="Current · "+p.today;
 const q1=db.prepare(`SELECT count(*) n,coalesce(sum(CAST(round(i.amount*100) AS INTEGER)),0) minor,coalesce(sum(CAST(round((${invoiceReportingDueSql("i")})*100) AS INTEGER)),0) due FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE ${invoiceFilter} AND ${dhakaSql("i.issue_date")} BETWEEN ? AND ?`).bind(p.from,p.to);
 const q2=db.prepare(`SELECT count(*) n,coalesce(sum(CAST(round((p.amount+coalesce(p.advance_amount,0))*100) AS INTEGER)),0) minor FROM payments p JOIN customers c ON c.id=p.customer_id JOIN invoices i ON i.id=p.invoice_id AND i.customer_id=p.customer_id WHERE ${invoiceFilter} AND ${realPayment} AND ${dhakaSql("p.payment_date")} BETWEEN ? AND ?`).bind(p.from,p.to);
 const q3=db.prepare(`WITH posted AS (
  SELECT e.delta_minor,${dhakaSql("e.noted_at")} day,${commissionPayment} payment_id
  FROM reseller_wallet_entries e JOIN reseller_wallets w ON w.id=e.wallet_id
  WHERE w.tenant_id=? AND (w.scope GLOB 'pop:*' OR w.scope GLOB 'reseller:*') AND e.kind='commission'
 ), verified AS (
  SELECT *,count(*) OVER(PARTITION BY payment_id) matches FROM posted
 )
 SELECT count(*) n,coalesce(sum(CASE WHEN payment_id IS NOT NULL AND matches=1 THEN delta_minor ELSE 0 END),0) minor,
 coalesce(sum(CASE WHEN payment_id IS NULL OR matches<>1 THEN 1 ELSE 0 END),0) unverified
 FROM verified WHERE day BETWEEN ? AND ?`).bind(tenant,p.from,p.to);
 const q4=db.prepare("SELECT count(*) n,coalesce(sum(p.amount_minor),0) minor FROM accounting_postings p JOIN accounting_vouchers v ON v.id=p.voucher_id WHERE v.tenant_id=? AND p.account='expense' AND v.posted_on BETWEEN ? AND ?").bind(tenant,p.from,p.to);
 const q5=db.prepare("SELECT count(*) n,coalesce(sum(CAST(round(amount*100) AS INTEGER)),0) minor FROM pop_funding WHERE entry_type='expense' AND entry_date BETWEEN ? AND ?").bind(p.from,p.to);
 const q6=db.prepare("SELECT count(*) n,coalesce(sum(bandwidth_allocation),0) mbps FROM btrc_upstream_records WHERE from_date<=? AND to_date>=? AND substr(coalesce(source_file,''),1,length('erp:btrc:inactive:v1:'))<>'erp:btrc:inactive:v1:'").bind(p.to,p.from);
 const statements=[q1,q2,q3,q4,q5,q6];
 // All financial and upstream aggregates use one D1 batch; collectors are separately acquired evidence.
 const result=await db.batch<Aggregate>(statements);
 if(result.length!==6||result.some(r=>!r.success||r.results.length!==1))throw fail("Report source unavailable",503);
 const [bills,collections,commission,expenses,pop,upstream]=result.map(r=>r.results[0]);
 const rows:AuditRow[]=[
  metric("Finance","Issued bill total",span,amount(bills.minor),"BDT","Non-archived, non-cancelled invoices by issue date; current retained records."),
  metric("Finance","Completed collection",span,amount(collections.minor),"BDT","Receipt date; linked completed receipts including advance; sandbox excluded."),
  metric("Finance","Current due on selected issued bills",asOf,amount(bills.due),"BDT","Current real reporting due for bills issued in selected period; not historical closing balance."),
  metric("Finance","Verified POP and reseller commission",span,amount(commission.minor),"BDT","Posted commission only with linked real completed receipt; not estimated commission or cash paid."),
  metric("Finance","Excluded commission entries",span,asCount(commission.unverified),"entries","Unverified, duplicate or sandbox payment provenance; not included in amount."),
  metric("Finance","Recognized journal expense",span,amount(expenses.minor),"BDT","Net signed expense-account postings including dated reversals; excludes unposted costs."),
  metric("Finance","Recorded POP expense",span,amount(pop.minor),"BDT","POP expense register only; separate from journal because records may overlap."),
  metric("BTRC","Recorded upstream line allocation",span,upstream.n?asBandwidth(upstream.mbps):null,"Mbps","Sum of overlapping active upstream purchase records; not concurrent capacity or measured traffic."),
  metric("BTRC","Upstream purchase records",span,asCount(upstream.n),"records","Retained non-inactive records; historical revisions are not reconstructed.")
 ];
 for(const m of completeMonths(p)){
  const saved=await monthlySnapshot(env,m);
  rows.push(metric("BTRC DIS","Recorded qualifying subscribers",m,saved?.subscribers??null,"clients","Saved complete monthly PPPoE participation snapshot; not active subscription status."),
   metric("BTRC DIS","Recorded subscriber allocation",m,saved?.bandwidth??null,"Mbps","Snapshot package-speed sum at generation; unavailable if any allocation is absent."));
 }
 const months=completeMonths(p);
 if(months.length===0||months[0]+"-01"!==p.from||endOfMonth(months.at(-1)!)!==p.to)
  rows.push(metric("BTRC DIS","Partial-period subscriber count",span,null,"clients","Partial months cannot be reconstructed from monthly snapshots."));
 if(p.to!==p.today){
  rows.push(metric("Current roster","Historical active roster / zone / package",span,null,"clients","Saved DIS snapshots do not record historical lifecycle status or zone/package identity."));
 }else{
  await readConfirmedSynthetic(env,tenant);
  const groups=await db.prepare(`SELECT coalesce(z.name,'Unmapped zone') zone,coalesce(pkg.name,'Unmapped package') package,
     count(*) n,count(CASE WHEN typeof(pkg.speed_mbps) IN ('integer','real') AND pkg.speed_mbps>=0 THEN 1 END) known,
     coalesce(sum(CASE WHEN typeof(pkg.speed_mbps) IN ('integer','real') AND pkg.speed_mbps>=0 THEN pkg.speed_mbps END),0) mbps
     FROM customers c LEFT JOIN packages pkg ON pkg.id=c.package_id
     LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box'
     LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone'
     LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone'
     WHERE c.archived_at IS NULL AND lower(c.status)='active' AND ${validActivationSql} AND c.connection_date<=? AND ${confirmedSyntheticExclusionSql}
     GROUP BY z.id,pkg.id,z.name,pkg.name ORDER BY z.name,pkg.name LIMIT 501`).bind(p.today).all<Group>();
  if(groups.results.length>500)throw fail("Too many zone/package groups; no partial report generated",422);
  const total=groups.results.reduce((n,g)=>n+g.n,0);
  rows.push(metric("Current roster","Current active subscribers",asOf,asCount(total),"clients","Current active, validly activated non-archived roster; confirmed synthetic exclusions applied."));
  for(const g of groups.results){
   const name=g.zone+" / "+g.package;
   rows.push(metric("Current roster",name,asOf,asCount(g.n),"clients","Current zone/package roster, not historical."),
    metric("Current roster",name,asOf,g.known===g.n?asBandwidth(g.mbps):null,"Mbps","Configured allocation, not measured throughput."));
  }
 }
 return rows;
}
