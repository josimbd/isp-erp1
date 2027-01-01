import {readDashboardProtocolReporting,type DashboardProtocolReporting} from "../lib/dashboard-protocol-reporting.server";
import {readCustomerStatusSnapshot,readBillingPeriodSnapshot} from "../lib/dashboard-snapshots.server";
import {requireBtrcTenant} from "../lib/btrc-reporting.server";
import {DashboardReceiptPeriod} from "../components/DashboardReceiptPeriod";
import {readDashboardReceiptPeriod,type DashboardReceiptPeriod as ReceiptPeriodData} from "../lib/dashboard-history-filter.server";
import {readDashboardReporting,type DashboardReporting,type ReceiptBreakdown,type PackageBreakdown} from "../lib/dashboard-reporting.server";
import {DashboardMetricIcon} from "../components/DashboardMetricIcon";
import {currentSales,saleScope} from "../lib/pos-sales.server";
import {readDashboardAccounting} from "../lib/accounting-entries.server";
import {cascade} from "../lib/cascade.server";
import {resources} from "../lib/access-levels";
import {CollectionsChart,DeviceTable,SplitMeter,Trend,dashboardDevices} from "../components/DashboardMetrics";
import {useLocalSettingsControls} from "../components/StudioWorkspace";
import {useRouteLoaderData} from "react-router";
import type {Item} from "../services/zeroCodeEngine.server";
import {readCentralOverview} from "../lib/central-overview.server";
import {CentralOverview} from "../components/CentralOverview";
import { AppearanceShortcut, useAppearanceShortcutVisible } from "../components/ThemeAppearanceProvider";
import workspaceStyles from "../styles/operations-workspace.css?inline";
import {useUiLanguage} from "../lib/use-ui-language";
import StaffAttendancePunch from "../components/StaffAttendancePunch";
import { DashboardTopMenuEditor } from "../components/DashboardTopMenuEditor";
import { CardRow, DashboardCardRows } from "../components/DashboardCardRows";
import { DashboardLayoutEditor } from "../components/DashboardLayoutEditor";
import {dashboardRoleTitle,clientLifecycleLinks,type DashboardHeaderReceipt} from "../lib/ui-navigation";
import { defaultDashboardLayout, defaultTopMenu, topMenuItems, type TopMenuId, readDashboardLayout } from "../lib/dashboard-layout";
import { CardChoices, useDashboardCardPreferences, type DashboardCardChoice } from "../components/DashboardCardPreferences";
import { Await, Link, redirect, useLoaderData, useOutletContext, useNavigation, useRevalidator } from "react-router";
import { Suspense, useEffect, useState } from "react";
import { translateText } from "../locales";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { canAccessPopSection } from "../lib/pop-authorization.server.mjs";
import { CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL, getDashboardStats, getTickets } from "../lib/db";
import {dashboardCounters,unrestrictedDashboardScope} from "../../src/core/cacheLayer";
import { getCustomerPresenceCounts } from "../lib/customer-presence-summary";
import { addUtcCalendarDays, dhakaCalendarDate } from "../lib/daily-billing-preflight";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { sandboxPaymentSql, invoiceReportingDueSql } from "../lib/provider-payment-history.server";
import { listActionGranted, readListLayout } from "../lib/list-layout.server";
import { mergeTable, tableSettings } from "../lib/ui-table.server";
import { readPendingClientCard } from "../lib/pending-clients.server";
import {readHardwareHealth,readWeakOptics,healthCounts} from "../lib/olt-network-health.server";

type BillingMonth = {month:string; billed:number; collected:number; due:number};
type ZoneCollection = {id:number; name:string; billed:number; collected:number};

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const db = env.DB;
  // Fail closed on session-store/DB outages without falsely declaring logout.
  // An actually missing or revoked session still returns null as before.
  const session = await getStaffSession(env as AuthEnv, request, false, {throwOnError:true})
    .catch(() => { throw new Response("Session verification temporarily unavailable", {status:503}); });
  if (!session) throw new Response("Authentication required", {status:401});
  if (!hasPermission(session,"dashboard.view")) throw new Response("Dashboard view permission required", {status:403});
  if((env as AuthEnv).PAYMENT_POLICY_MODE==="central_managed"&&await import("../lib/quick-setup.server").then(m=>m.quickSetupPrompt(env as AuthEnv,session)))throw redirect("/settings/quick-setup");
  const rights=await cascade(env as AuthEnv,session);
  const widget=(id:string)=>rights.cards("widget."+id);
  const permissions=session.permissions;
  const isAdmin=permissions.includes("*");
  const canRead=(...modules:string[])=>isAdmin||permissions.some(key=>modules.some(module=>key===module+".view"||key===module+".read"||key===module+".list"||key.startsWith(module+".")&&/\.(view|read|list|dashboard|report|status)$/.test(key)));
  const readCustomers=rights.pathLevel("/customers")>0&&canRead("customers");
  const readBilling=rights.pathLevel("/billing/list")>0&&canRead("billing","payments");
  const readExpiry=readBilling&&(isAdmin||hasPermission(session,"billing.view"));
  const readNetwork=rights.pathLevel("/network")>0&&canRead("network");
  // The status endpoint separately authenticates and scopes every request.
  // Do not schedule it for a dashboard with no permitted network category.
  const canReadNetworkTelemetry=readNetwork&&["network.mikrotik.view","network.olt.view","network.switch.view"].some(key=>
    rights.permission(key)&&(["admin","super_admin"].includes(session.role)||hasPermission(session,key)));
  const readSupport=rights.pathLevel("/support")>0&&canRead("support","tickets");
  const readPop=rights.pathLevel("/branches")>0&&canRead("pop");
  const readInventory=rights.pathLevel("/modules/inventory")>0&&canRead("inventory");
  const readPayroll=rights.pathLevel("/modules/hr-payroll")>0&&canRead("hrm","payroll");
  // Independent bounded read model, never a browser-supplied identity. Its
  // stricter source permissions remain authoritative; retain native daily
  // Cash/Digital/Other as the fallback because the new Other bucket cannot
  // reconstruct the legacy Digital group exactly.
  const reportingNow=new Date();
  const reportingJob:Promise<DashboardReporting>=(readBilling&&widget("today")||readCustomers&&widget("clients"))?
    readDashboardReporting(env as AuthEnv,session,reportingNow).catch(()=>({receipts:null,packages:null})):
    Promise.resolve({receipts:null,packages:null});

  const receiptPeriodJob:Promise<ReceiptPeriodData>=readBilling&&readCustomers&&readNetwork&&widget("collections")?
    readDashboardReceiptPeriod(env as AuthEnv,session,new URL(request.url).searchParams,reportingNow).catch(()=>null):Promise.resolve(null);

  const protocolJob:Promise<DashboardProtocolReporting>=readCustomers&&widget("clients")?
    readDashboardProtocolReporting(env as AuthEnv,session,reportingNow,false).catch(()=>({configured:null,pppoeMatch:null,allProtocolMatch:null})):
    Promise.resolve({configured:null,pppoeMatch:null,allProtocolMatch:null});
  const customerSnapshotAllowed=readCustomers&&widget("clients")&&widget("pending-clients")&&widget("expiry")&&readExpiry&&
    rights.permission("customers.view")&&hasPermission(session,"customers.view")&&
    ["total_client","running_clients","inactive_clients","blocked_clients","left_clients","waiver_clients","new_client"].every(key=>rights.cards("card."+key));
  const billingSnapshotAllowed=readBilling&&widget("month")&&hasPermission(session,"billing.view")&&rights.permission("billing.view")&&
    hasPermission(session,"dashboard.finance.view")&&rights.permission("dashboard.finance.view")&&
    ["monthly_bill","collected_bill","discount","total_due","billing_clients","unpaid_clients"].every(key=>rights.cards("card."+key));
  const snapshotTenant=customerSnapshotAllowed||billingSnapshotAllowed?requireBtrcTenant(env as AuthEnv).then(()=>true).catch(()=>false):Promise.resolve(false);
  const customerSnapshotJob=customerSnapshotAllowed?snapshotTenant.then(allowed=>allowed?readCustomerStatusSnapshot(db,session,reportingNow):{available:false as const,reason:"scope_or_schema_unavailable" as const}):Promise.resolve(null);
  const billingSnapshotJob=billingSnapshotAllowed?snapshotTenant.then(allowed=>allowed?readBillingPeriodSnapshot(db,session,dhakaCalendarDate(reportingNow).slice(0,7),reportingNow):{available:false as const,reason:"scope_or_schema_unavailable" as const}):Promise.resolve(null);

  // Apply authenticated Branch/POP scope before grouping, ordering or limiting.
  // A card's visibility is separate from authorization to its underlying rows.
  const scopeAdmin=await unrestrictedDashboardScope(db,session);
  const aggregate=await dashboardCounters(env,scopeAdmin,session);
  // Legacy aggregate helpers treat the role as unrestricted; preserve the actor's scope in all shared dashboard reads.
  const scopedSession=scopeAdmin?session:{...session,role:"scoped"};
  const scopeArgs=scopeAdmin?[]:[session.staffId];
  const customerScope=scopeAdmin?"1=1":STAFF_CUSTOMER_SCOPE_SQL;
  const canReadFinance=(isAdmin||hasPermission(session,"dashboard.finance.view"))&&rights.permission("dashboard.finance.view");
  const canReadProblems=readSupport&&widget("support");
  const canReadPop=readPop&&canAccessPopSection(session,"list")&&rights.pathLevel("/pop/list")>0;
  const canCountClients=canReadPop&&readCustomers&&(scopeAdmin||hasPermission(session,"customers.view"));
  const canCountControls=canCountClients&&readNetwork&&(scopeAdmin||hasPermission(session,"network.nms.view"));
  const metric=(key:string)=>rights.cards("card."+key)&&(isAdmin||hasPermission(session,"dashboard.cards."+key+".view"));
  const countClients=canCountClients&&metric("total_pop_clients");
  const countEnabled=canCountControls&&metric("enabled_pop_clients");
  const countDisabled=canCountControls&&metric("disabled_pop_clients");
  // Count before ticket pagination. POP membership uses the directory's verified router mapping.
  const thisMonth=dhakaCalendarDate(new Date()).slice(0,7);
  const directoryRows="lower(trim(coalesce(c.status,'')))<>'left' AND lower(trim(coalesce(c.billing_status,'')))<>'left'";
  const summaryReads=Promise.all([
    canReadProblems&&widget("tickets")?db.prepare(`SELECT
      COUNT(CASE WHEN lower(trim(t.status)) IN ('open','pending') THEN 1 END) AS pending,
      COUNT(CASE WHEN lower(trim(t.status))='in_progress' THEN 1 END) AS processing
      FROM tickets t LEFT JOIN customers c ON c.id=t.customer_id WHERE ${customerScope}`)
      .bind(...scopeArgs).first<{pending:number;processing:number}>().catch(()=>null):null,
    countClients||countEnabled||countDisabled?db.prepare(`SELECT
      ${countClients?"COUNT(*)":"NULL"} AS total,
      ${countEnabled?`COUNT(CASE WHEN EXISTS(SELECT 1 FROM customer_connection_control ctl
        WHERE ctl.customer_id=c.id AND ctl.sync_state='synced' AND ctl.desired_state='on') THEN 1 END)`:"NULL"} AS enabled,
      ${countDisabled?`COUNT(CASE WHEN EXISTS(SELECT 1 FROM customer_connection_control ctl
        WHERE ctl.customer_id=c.id AND ctl.sync_state='synced' AND ctl.desired_state='off') THEN 1 END)`:"NULL"} AS disabled
      FROM customers c LEFT JOIN packages p ON p.id=c.package_id
      JOIN erp_mikrotik_routers directory_router ON ${CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL}
      JOIN pops pop ON pop.id=directory_router.pop_id AND pop.branch_id IS directory_router.branch_id
      WHERE c.archived_at IS NULL AND lower(trim(coalesce(c.status,'')))<>'left'
        AND lower(trim(coalesce(c.billing_status,'')))<>'left' AND ${customerScope}`)
      .bind(...scopeArgs).first<{total:number|null;enabled:number|null;disabled:number|null}>().catch(()=>null):null,
    readCustomers?db.prepare(`SELECT COUNT(*) AS total,
      COUNT(CASE WHEN lower(trim(coalesce(c.billing_status,'')))='active' THEN 1 END) AS active,
      COUNT(CASE WHEN lower(trim(coalesce(c.billing_status,'')))='inactive' THEN 1 END) AS inactive,
      COUNT(CASE WHEN strftime('%Y-%m',c.created_at,'+6 hours')=? THEN 1 END) AS registered
      FROM customers c WHERE c.archived_at IS NULL AND ${directoryRows} AND ${customerScope}`)
      .bind(thisMonth,...scopeArgs).first<{total:number;active:number;inactive:number;registered:number}>().catch(()=>null):null
  ]).then(([counts,clients,directory])=>({counts,clients,directory}));
  const realReceipt=`NOT ${sandboxPaymentSql("p")}`;
  const reportingDue=invoiceReportingDueSql("i");
  // Financial rows and KPIs use the same authorized customer population.
  // Existing unrestricted admins retain their tenant-wide view; a persisted
  // Branch/POP assignment narrows even an administrator's financial reads.
  // Include underlying scope tables as well as the canonical UNION view, so
  // a stale legacy view cannot accidentally promote a scoped admin to global.
  const billingScope=scopeAdmin?`(NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=?
      UNION ALL SELECT 1 FROM staff_branch_scopes WHERE staff_id=?
      UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=?) OR ${STAFF_CUSTOMER_SCOPE_SQL})`:STAFF_CUSTOMER_SCOPE_SQL;
  const billingScopeArgs=scopeAdmin?[session.staffId,session.staffId,session.staffId,session.staffId]:[session.staffId];
  const networkScope=scopeAdmin?"1=1":`EXISTS(SELECT 1 FROM enterprise_staff_scopes viewer
    WHERE viewer.staff_id=? AND viewer.branch_id IS d.branch_id
      AND (viewer.pop_id IS NULL OR viewer.pop_id=d.pop_id))`;
  const staffScope=scopeAdmin?"1=1":`s.role NOT IN ('admin','super_admin') AND EXISTS(
    SELECT 1 FROM enterprise_staff_scopes member JOIN enterprise_staff_scopes viewer
      ON viewer.branch_id IS member.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id)
    WHERE member.staff_id=s.id AND viewer.staff_id=?)`;
  // Top Unpaid reuses the exact real-receipt-adjusted dashboard debtor list.
  // Verify the underlying customer and Billing row/column grants separately
  // before displaying it; no second debt formula or new payment route.
  const topUnpaidAccessJob=hasPermission(session,"customers.view")&&hasPermission(session,"billing.view")?Promise.all([
    readListLayout(db,"billing"),tableSettings(db,"billing")
  ]).then(([layout,table])=>mergeTable(db,"billing",layout,table)).then(layout=>{
    const allowed=(id:string)=>layout.items.some(item=>item.id===id&&item.enabled)&&listActionGranted(session,layout,id);
    const read=["c2","c3","c11","c14"].every(allowed);
    return {read,view:read&&allowed("profile"),receive:read&&allowed("receive")&&hasPermission(session,"payments.create")};
  }).catch(()=>({read:false,view:false,receive:false})):Promise.resolve({read:false,view:false,receive:false});
  const expiryListAccessJob=readExpiry&&readCustomers&&hasPermission(session,"customers.view")&&hasPermission(session,"billing.view")&&
    (scopeAdmin||!["admin","super_admin"].includes(session.role))?Promise.all([
      readListLayout(db,"clients"),tableSettings(db,"clients")
    ]).then(([layout,table])=>mergeTable(db,"clients",layout,table)).then(layout=>{
      const field=layout.items.find(i=>i.id==="c11");
      return !!field&&(!field.permission||hasPermission(session,field.permission))&&(!field.resourcePermission||hasPermission(session,field.resourcePermission));
    }).catch(()=>false):Promise.resolve(false);
  // Optional dashboard reads may be unavailable on a partially upgraded D1 schema.
  // Keep the authenticated page usable without inventing financial/customer zeros.
  const requestedPage=Number(new URL(request.url).searchParams.get("outstanding_page"));
  const outstandingPage=Number.isSafeInteger(requestedPage)&&requestedPage>0&&requestedPage<=1000000?requestedPage:1;
  const coreCards = Promise.all([
    getDashboardStats(db,scopedSession,{customers:readCustomers,invoices:readBilling,payments:readBilling,support:readSupport,network:readNetwork,staff:readPayroll}).catch(() => null),
    readSupport?getTickets(db,scopedSession).catch(() => []):Promise.resolve([]),
    topUnpaidAccessJob.then(access=>readBilling&&readCustomers&&widget("top-unpaid-clients")&&access.read?db.prepare(`WITH outstanding AS (
      SELECT c.id,c.name,c.phone,i.amount,${reportingDue} AS due
      FROM invoices i JOIN customers c ON c.id=i.customer_id
      WHERE i.status IN ('paid','unpaid','partial','overdue') AND i.archived_at IS NULL AND c.archived_at IS NULL
      AND ${billingScope}
      ) SELECT id,name,phone,COALESCE(SUM(amount),0) AS bill,COALESCE(SUM(due),0) AS due FROM outstanding
      WHERE due>0 GROUP BY id,name,phone ORDER BY due DESC,id LIMIT 20 OFFSET ?`).bind(...billingScopeArgs,(outstandingPage-1)*20).all().then(r=>r.results).catch(()=>null):[]),
    readBilling?db.prepare(`SELECT COUNT(DISTINCT i.customer_id) AS total FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.status IN ('paid','unpaid','partial','overdue') AND i.archived_at IS NULL AND c.archived_at IS NULL AND (${reportingDue})>0 AND ${billingScope}`).bind(...billingScopeArgs).first().then(r=>r==null?null:Number(r.total??0)).catch(()=>null):Promise.resolve(0),
    readCustomers?db.prepare(`SELECT strftime('%Y-%m',created_at,'+6 hours') AS month,COUNT(*) AS total
      FROM customers c WHERE c.archived_at IS NULL AND ${customerScope} AND strftime('%Y-%m',created_at,'+6 hours') >= strftime('%Y-%m','now','+6 hours','start of month','-11 months')
      GROUP BY strftime('%Y-%m',created_at,'+6 hours') ORDER BY month`).bind(...scopeArgs).all().then(r=>r.results).catch(()=>null):Promise.resolve(null),
    readBilling?db.prepare(`SELECT
      COALESCE(SUM(i.amount),0) AS billed,
      COALESCE(SUM(COALESCE((SELECT SUM(p.amount+COALESCE(p.advance_amount,0)) FROM payments p
        WHERE p.invoice_id=i.id AND p.customer_id=i.customer_id AND lower(p.payment_status)='completed' AND ${realReceipt}),0)),0) AS collected,
      COALESCE(SUM(${reportingDue}),0) AS due
      FROM invoices i JOIN customers c ON c.id=i.customer_id
      WHERE i.archived_at IS NULL AND c.archived_at IS NULL AND lower(i.status) IN ('paid','partial','unpaid','overdue') AND ${billingScope}`).bind(...billingScopeArgs).first().catch(()=>null):Promise.resolve(null),
    readBilling?db.prepare(`WITH monthly_clients AS (
      SELECT c.id, SUM(CASE WHEN i.status IN ('unpaid','partial','overdue') THEN
        MAX(i.amount-COALESCE((SELECT SUM(py.amount+py.discount_amount) FROM payments py
          WHERE py.invoice_id=i.id AND py.customer_id=i.customer_id AND lower(py.payment_status)='completed'),0),0)
        ELSE 0 END) AS due,
        MAX(CASE WHEN i.status IN ('partial','paid') THEN 1 ELSE 0 END) AS has_payment
      FROM customers c JOIN invoices i ON i.customer_id=c.id
      WHERE c.archived_at IS NULL AND i.archived_at IS NULL AND i.status<>'cancelled'
        AND COALESCE(i.billing_period,substr(i.issue_date,1,7))=?
        AND lower(trim(coalesce(c.billing_status,''))) IN ('active','expired','due')
        AND lower(trim(coalesce(c.status,''))) IN ('active','expired','due')
        AND lower(trim(coalesce(c.client_type,''))) NOT IN ('free','personal') AND ${billingScope}
      GROUP BY c.id)
      SELECT COUNT(*) AS billingClients,
        COUNT(CASE WHEN due=0 THEN 1 END) AS paidClients,
        COUNT(CASE WHEN due>0 AND has_payment=1 THEN 1 END) AS partialClients,
        COUNT(CASE WHEN due>0 AND has_payment=0 THEN 1 END) AS unpaidClients
      FROM monthly_clients`).bind(thisMonth,...billingScopeArgs)
      .first<{billingClients:number;paidClients:number;partialClients:number;unpaidClients:number}>().catch(()=>null):Promise.resolve(null),
    readCustomers?db.prepare(`SELECT CASE WHEN ${directoryRows} THEN lower(trim(c.status)) ELSE 'left' END AS status,
      COUNT(*) AS total FROM customers c WHERE c.archived_at IS NULL AND ${customerScope} GROUP BY 1`).bind(...scopeArgs).all().then(r=>r.results).catch(()=>null):Promise.resolve(null),
    readNetwork?aggregate("network",()=>db.prepare(`SELECT
      SUM(CASE WHEN lower(type) LIKE '%olt%' THEN 1 ELSE 0 END) AS olts,
      SUM(CASE WHEN lower(type) LIKE '%router%' OR lower(type) LIKE '%mikrotik%' THEN 1 ELSE 0 END) AS routers,
      SUM(CASE WHEN lower(type) LIKE '%switch%' THEN 1 ELSE 0 END) AS switches,
      SUM(CASE WHEN lower(type) LIKE '%switch%' AND lower(status)='online' THEN 1 ELSE 0 END) AS onlineSwitches,
      SUM(CASE WHEN lower(type) LIKE '%switch%' AND lower(status)='offline' THEN 1 ELSE 0 END) AS offlineSwitches,
      SUM(CASE WHEN lower(type) LIKE '%pop%' THEN 1 ELSE 0 END) AS pops,
      SUM(CASE WHEN lower(status)='online' THEN 1 ELSE 0 END) AS online,
      SUM(CASE WHEN lower(status)='offline' THEN 1 ELSE 0 END) AS offline,
      SUM(CASE WHEN lower(type) LIKE '%olt%' AND lower(status)='online' THEN 1 ELSE 0 END) AS onlineOlts,
      SUM(CASE WHEN lower(type) LIKE '%olt%' AND lower(status)='offline' THEN 1 ELSE 0 END) AS offlineOlts,
      SUM(CASE WHEN (lower(type) LIKE '%router%' OR lower(type) LIKE '%mikrotik%') AND lower(status)='online' THEN 1 ELSE 0 END) AS onlineRouters,
      SUM(CASE WHEN (lower(type) LIKE '%router%' OR lower(type) LIKE '%mikrotik%') AND lower(status)='offline' THEN 1 ELSE 0 END) AS offlineRouters,
      SUM(CASE WHEN (lower(type) LIKE '%link%' OR lower(type) LIKE '%uplink%' OR lower(type) LIKE '%upstream%') AND lower(status)='online' THEN 1 ELSE 0 END) AS onlineLinks,
      SUM(CASE WHEN (lower(type) LIKE '%link%' OR lower(type) LIKE '%uplink%' OR lower(type) LIKE '%upstream%') AND lower(status)='offline' THEN 1 ELSE 0 END) AS offlineLinks,
      COUNT(*) AS total
      FROM network_devices d WHERE ${networkScope}`).bind(...scopeArgs).first().catch(()=>null)):Promise.resolve(null),
    Promise.all([
      // Legacy operation slots stay positional; no current Dashboard renderer
      // consumes PON/link/splitter totals or lifetime receipt sums.
      Promise.resolve(null),
      Promise.resolve(null),
      Promise.resolve(null),
      // Legacy inventory_items has no verified Branch/POP owner. Do not expose
      // its company-wide quantity to scoped readers until ownership is available.
      readInventory&&scopeAdmin?db.prepare("SELECT COUNT(*) AS total FROM inventory_items WHERE quantity <= min_quantity").first().catch(()=>null):Promise.resolve(null),
      readPayroll?db.prepare(`SELECT COALESCE(SUM(pay.net_salary),0) AS total FROM payroll pay JOIN staff s ON s.id=pay.staff_id WHERE pay.status='pending' AND ${staffScope}`).bind(...scopeArgs).first().catch(()=>null):Promise.resolve(null),
      Promise.resolve(null),
      readBilling?db.prepare(`SELECT COUNT(DISTINCT p.customer_id) AS total FROM payments p LEFT JOIN customers c ON c.id=p.customer_id WHERE strftime('%Y-%m',p.payment_date,'+6 hours')=strftime('%Y-%m','now','+6 hours') AND lower(p.payment_status)='completed' AND ${realReceipt} AND ${billingScope}`).bind(...billingScopeArgs).first().catch(()=>null):Promise.resolve(null),
      readBilling?db.prepare(`SELECT COUNT(*) AS total FROM customers c WHERE lower(trim(coalesce(c.billing_status,'')))='active' AND ${directoryRows} AND c.expire_date IS NOT NULL AND c.archived_at IS NULL AND date(c.expire_date)<date('now','+6 hours') AND ${billingScope}`).bind(...billingScopeArgs).first().catch(()=>null):Promise.resolve(null),
      readBilling?db.prepare(`SELECT COALESCE(SUM(c.monthly_bill),0) AS total FROM customers c WHERE c.status='active' AND c.archived_at IS NULL AND ${billingScope}`).bind(...billingScopeArgs).first().catch(()=>null):Promise.resolve(null),
      readBilling?db.prepare(`SELECT COALESCE(SUM(p.amount+COALESCE(p.advance_amount,0)),0) AS total,COALESCE(SUM(COALESCE(p.discount_amount,0)),0) AS discount FROM payments p LEFT JOIN customers c ON c.id=p.customer_id WHERE strftime('%Y-%m',p.payment_date,'+6 hours')=strftime('%Y-%m','now','+6 hours') AND lower(p.payment_status)='completed' AND ${realReceipt} AND ${billingScope}`).bind(...billingScopeArgs).first().catch(()=>null):Promise.resolve(null),
      readSupport?db.prepare(`SELECT COALESCE(z.name,'Unassigned') AS name,COUNT(*) AS total FROM tickets t LEFT JOIN customers c ON c.id=t.customer_id LEFT JOIN config_options bx ON bx.id=c.box_id AND bx.category='box' LEFT JOIN config_options sz ON sz.id=bx.parent_id AND sz.category='sub-zone' LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' WHERE lower(t.status) IN ('open','pending','in_progress') AND ${customerScope} GROUP BY z.name ORDER BY total DESC LIMIT 8`).bind(...scopeArgs).all().then(r=>r.results).catch(()=>[]):Promise.resolve([]),
      readSupport?db.prepare(`SELECT COALESCE(sz.name,'Unassigned') AS name,COUNT(*) AS total FROM tickets t LEFT JOIN customers c ON c.id=t.customer_id LEFT JOIN config_options bx ON bx.id=c.box_id AND bx.category='box' LEFT JOIN config_options sz ON sz.id=bx.parent_id AND sz.category='sub-zone' WHERE lower(t.status) IN ('open','pending','in_progress') AND ${customerScope} GROUP BY sz.name ORDER BY total DESC LIMIT 8`).bind(...scopeArgs).all().then(r=>r.results).catch(()=>[]):Promise.resolve([]),
      readSupport?db.prepare(`SELECT COALESCE(s.name,'Unassigned') AS name,COUNT(*) AS total FROM tickets t LEFT JOIN customers c ON c.id=t.customer_id LEFT JOIN staff s ON s.id=t.assigned_to WHERE lower(t.status) IN ('resolved','closed') AND ${customerScope} GROUP BY s.name ORDER BY total DESC LIMIT 8`).bind(...scopeArgs).all().then(r=>r.results).catch(()=>[]):Promise.resolve([]),
      readSupport?db.prepare(`SELECT t.subject AS name,COUNT(*) AS total FROM tickets t LEFT JOIN customers c ON c.id=t.customer_id WHERE strftime('%Y-%m',t.created_at,'+6 hours')=strftime('%Y-%m','now','+6 hours') AND ${customerScope} GROUP BY t.subject ORDER BY total DESC LIMIT 8`).bind(...scopeArgs).all().then(r=>r.results).catch(()=>[]):Promise.resolve([])
    ]),
    readCustomers?aggregate("presence",()=>getCustomerPresenceCounts(db,scopedSession,true)).catch(() => ({total:0,online:0,offline:0,unknown:0,available:false})):Promise.resolve({total:0,online:0,offline:0,unknown:0,available:false})
  ]);
  // Read-only executive chart data. Queries fail closed on older D1 schemas.
  // Keep collection and invoice months aligned with the Asia/Dhaka billing calendar.
  // Group receipts with their own invoice, so a late or partial payment changes
  // the correct bill's remaining balance. Discounts reduce debt, not cash receipts.
  const invoiceBalances = `WITH scoped AS (
    SELECT i.id, i.customer_id, i.amount, i.status, c.box_id,
      COALESCE(NULLIF(i.billing_period,''), strftime('%Y-%m',COALESCE(i.issue_date,i.created_at),'+6 hours')) AS month
    FROM invoices i JOIN customers c ON c.id=i.customer_id
    WHERE i.archived_at IS NULL AND c.archived_at IS NULL AND ${billingScope}
      AND lower(i.status) IN ('paid','partial','unpaid','overdue')
  ), balances AS (
    SELECT i.id, i.month, i.amount, i.box_id,
      COALESCE(SUM(p.amount+COALESCE(p.advance_amount,0)),0) AS collected,
      ${reportingDue} AS due
    FROM scoped i LEFT JOIN payments p ON p.invoice_id=i.id AND p.customer_id=i.customer_id AND lower(p.payment_status)='completed' AND ${realReceipt}
    WHERE i.month BETWEEN strftime('%Y-%m','now','+6 hours','start of month','-5 months')
                      AND strftime('%Y-%m','now','+6 hours')
    GROUP BY i.id, i.customer_id, i.month, i.amount, i.box_id, i.status
  )`;
  const readPopExpenses = canAccessPopSection(session, "funding");
  const popScope = scopeAdmin ? "1=1" : `EXISTS (
    SELECT 1 FROM enterprise_staff_scopes sc WHERE sc.staff_id=? AND sc.branch_id IS p.branch_id
    AND (sc.pop_id IS NULL OR sc.pop_id=p.id))`;
  // Financial balances are authoritative live D1 reads; keep generation/KV caching for network aggregates only.
  const hardwareJob=readNetwork?readHardwareHealth(env,session,key=>hasPermission(session,key)).catch(()=>null):Promise.resolve(null);
  const hardwareSummaryJob=hardwareJob.then(hardware=>hardware?{view:hardware.view,olt:healthCounts(hardware.devices,"olt"),switch:healthCounts(hardware.devices,"switch")}:null);
  const detailCards = Promise.all([
    readBilling ? db.prepare(`${invoiceBalances}
      SELECT month, SUM(amount) AS billed, SUM(collected) AS collected, SUM(due) AS due
      FROM balances GROUP BY month ORDER BY month`).bind(...billingScopeArgs)
      .all<BillingMonth>().then((r:{results:BillingMonth[]})=>r.results).catch(()=>null) : null,
    readBilling && readCustomers ? db.prepare(`${invoiceBalances}
      SELECT COALESCE(z.id,0) AS id, COALESCE(z.name,'Unassigned') AS name, SUM(i.amount) AS billed,
             SUM(i.collected) AS collected
      FROM balances i LEFT JOIN config_options bx ON bx.id=i.box_id AND bx.category='box'
      LEFT JOIN config_options sz ON sz.id=bx.parent_id AND sz.category='sub-zone'
      LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone'
      WHERE i.month=strftime('%Y-%m','now','+6 hours')
      GROUP BY z.id,z.name HAVING SUM(i.amount)>0
      ORDER BY SUM(i.collected)*1.0/SUM(i.amount) DESC, name LIMIT 5`).bind(...billingScopeArgs)
      .all<ZoneCollection>().then((r:{results:ZoneCollection[]})=>r.results).catch(()=>null) : null,
    hardwareJob.then(hardware=>hardware?readWeakOptics(env,hardware).then(v=>v?{sampled:v.sampled,weak:v.weak,configured:v.configured}:null).catch(()=>null):null),
    readPopExpenses ? db.prepare(`SELECT COALESCE(SUM(f.amount),0) AS total
      FROM pop_funding f JOIN pops p ON p.id=f.pop_id
      WHERE f.entry_type='expense' AND substr(f.entry_date,1,7)=strftime('%Y-%m','now','+6 hours')
      AND ${popScope}`).bind(...scopeArgs).first<{total:number}>().catch(()=>null) : null,
    readBilling?db.prepare(`SELECT p.id,(p.amount+COALESCE(p.advance_amount,0)) AS amount,p.payment_date,p.payment_method,
      COALESCE(sr.name,se.name) AS collector_name,c.name AS customer_name
      FROM payments p LEFT JOIN invoices i ON i.id=p.invoice_id
      LEFT JOIN customers c ON c.id=p.customer_id
      LEFT JOIN staff sr ON sr.id=p.received_by
      LEFT JOIN staff se ON se.id=p.entry_by
      WHERE lower(p.payment_status)='completed' AND ${realReceipt} AND ${billingScope}
      ORDER BY p.payment_date DESC LIMIT 5`).bind(...billingScopeArgs).all().then(r=>r.results)
      // Some existing production databases may not yet have entry_by;
      // retain the previous read-only query instead of hiding collections.
      .catch(()=>db.prepare(`SELECT p.id,(p.amount+COALESCE(p.advance_amount,0)) AS amount,p.payment_date,c.name AS customer_name
        FROM payments p LEFT JOIN invoices i ON i.id=p.invoice_id
        LEFT JOIN customers c ON c.id=p.customer_id
        WHERE lower(p.payment_status)='completed' AND ${realReceipt} AND ${billingScope}
        ORDER BY p.payment_date DESC LIMIT 5`).bind(...billingScopeArgs).all().then(r=>r.results).catch(()=>null)):Promise.resolve(null)
  ]);
  // Expiry in the coming three Dhaka calendar days, read-only and role-scoped.
  const todayDhaka=dhakaCalendarDate(reportingNow);
  const lastDay=addUtcCalendarDays(todayDhaka,3);
  // Branch/POP-scoped staff must not see company-wide subscriber expiry totals.
  // Only an authenticated admin/super-admin may use the previous global count.
  const expiryAdmin=scopeAdmin;
  const expiryScope=expiryAdmin?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL;
  const expiryJob=readExpiry?db.prepare(`
    SELECT COUNT(*) AS total FROM customers c
    WHERE c.archived_at IS NULL
      AND lower(trim(coalesce(c.status,'')))='active'
      AND ${directoryRows} AND lower(trim(coalesce(c.protocol_type,'')))='pppoe'
      AND coalesce(c.is_vip,0)=0
      AND substr(coalesce(c.expire_date,''),1,10) BETWEEN ? AND ?
      ${expiryScope}
  `).bind(todayDhaka,lastDay,...(expiryAdmin?[]:[session?.staffId??0])).first<{total:number}>().catch(()=>null):null;
  // Preserve the difference between a verified zero and missing/inaccessible expiry data.
  // A failed/unsupported read must never appear as zero expiring clients.
  // Only completed recorded payments count as collections. Unrecognized methods
  // stay in Other; they must never be silently presented as digital receipts.
  const collectionJob=readBilling?db.prepare(`SELECT
    COALESCE(SUM(p.amount+COALESCE(p.advance_amount,0)),0) AS total,
    COALESCE(SUM(CASE WHEN lower(trim(coalesce(p.payment_method,'')))='cash' THEN p.amount+COALESCE(p.advance_amount,0) ELSE 0 END),0) AS cash,
    COALESCE(SUM(CASE WHEN lower(trim(coalesce(p.payment_method,''))) IN ('bank','bank_transfer','bkash','nagad','rocket','sslcommerz','manual_send_money') THEN p.amount+COALESCE(p.advance_amount,0) ELSE 0 END),0) AS digital,
    COALESCE(SUM(CASE WHEN lower(trim(coalesce(p.payment_method,''))) NOT IN ('cash','bank','bank_transfer','bkash','nagad','rocket','sslcommerz','manual_send_money') THEN p.amount+COALESCE(p.advance_amount,0) ELSE 0 END),0) AS other
    FROM payments p LEFT JOIN customers c ON c.id=p.customer_id
    WHERE lower(p.payment_status)='completed' AND ${realReceipt} AND date(p.payment_date,'+6 hours')=? AND ${billingScope}
  `).bind(todayDhaka,...billingScopeArgs).first<{total:number;cash:number;digital:number;other:number}>().catch(()=>null):null;
  const pendingJob=widget("pending-clients")&&readCustomers?readPendingClientCard(db,session).catch(()=>({rows:null,access:{read:false,approve:false,view:false}})):{rows:[],access:{read:false,approve:false,view:false}};
  const productCard=rights.cards("card.product_sales_invoice"),serviceCard=rights.cards("card.service_sales_invoice");
  const salesAccessJob=readInventory&&readBilling&&canRead("sales")&&(productCard||serviceCard)&&
    (isAdmin||hasPermission(session,"dashboard.finance.view"))&&rights.permission("dashboard.finance.view")
    ?saleScope(env as AuthEnv,session,{profile:false,rights}).catch(()=>null):Promise.resolve(null);
  const salesJob=salesAccessJob.then(salesAccess=>salesAccess?currentSales(db,salesAccess,todayDhaka.slice(0,7),productCard,serviceCard).catch(()=>null):null);
  const accountingJob=canReadFinance?readDashboardAccounting(env as AuthEnv,session,rights).catch(()=>null):Promise.resolve(null);
  const canPunchAttendance=scopeAdmin || hasPermission(session,"hrm.attendance.self");
  const overviewJob=scopeAdmin&&widget("central-overview")?hardwareSummaryJob.then(hardwareSummary=>readCentralOverview(env,session,hardwareSummary?.view.olt?hardwareSummary.olt:null).catch(()=>null)):null;
  const layoutJob=(canPunchAttendance || scopeAdmin || readCustomers || readBilling || readNetwork || readSupport || readPopExpenses || readPayroll || readInventory || canRead("settings")) ? readDashboardLayout(db).catch(()=>null) : defaultDashboardLayout;
  const popCountJob=canReadPop&&metric("total_pop")?db.prepare(`SELECT COUNT(*) AS total FROM pops p WHERE (${popScope}) AND p.archived_at IS NULL`)
      .bind(...scopeArgs).first<{total:number}>().catch(()=>null):null;
  const [[stats,tickets,unpaid,unpaidClientCount,monthly,finance,billingCounts,statuses,network,operations,presence],
    [billingHistory,zoneSummary,optical,popExpenses,recentCollections],topUnpaidAccess,hardwareSummary,expiryResult,todayCollection,pendingCard,monthlySales,sharedLayout,summary,popCount,canOpenExpiryList,reporting,receiptPeriod,protocolReporting,customerSnapshot,billingSnapshot]
    = await Promise.all([coreCards,detailCards,topUnpaidAccessJob,hardwareSummaryJob,expiryJob,collectionJob,pendingJob,salesJob,layoutJob,summaryReads,popCountJob,expiryListAccessJob,reportingJob,receiptPeriodJob,protocolJob,customerSnapshotJob,billingSnapshotJob]);
  const expiringClients=readExpiry?(expiryResult===null?null:Number(expiryResult.total??0)):null;
  const pendingClients=pendingCard.rows,pendingClientAccess=pendingCard.access;
  // Scope the serialized loader payload by the staff member's read permissions.
  // A hidden card must never be the only protection for sensitive dashboard data.
  // Enumerate every returned field. Spreading all stats would serialize
  // hidden billing, support or staff totals for a dashboard-only user.
  const scopedStats={
    customers:readCustomers?stats?.customers??null:0,
    activeCustomers:readCustomers?stats?.activeCustomers??null:0,
    invoices:readBilling?stats?.invoices??null:0,
    unpaidInvoices:readBilling?stats?.unpaidInvoices??null:0,
    payments:readBilling?stats?.payments??null:0,
    openTickets:readSupport?stats?.openTickets??null:0,
    devices:readNetwork?stats?.devices??null:0,
    onlineDevices:readNetwork?stats?.onlineDevices??null:0,
    staff:readPayroll?stats?.staff??null:0
  };
  const scopedOperations=operations.map((value:any,index:number)=>{
    if([0,1,2].includes(index))return readPop?value:{total:0};
    if(index===3)return readInventory?value:{total:0};
    if(index===4)return readPayroll?value:{total:0};
    if([5,6,7,8,9].includes(index))return readBilling?value:{total:0};
    if([10,11,12,13].includes(index))return readSupport?value:[];
    return value;
  });
  return {
    monthlySales,hardwareSummary,canReadNetworkTelemetry,
    accounting:await accountingJob,
    hiddenResources:Object.keys(resources).filter(k=>!rights.cards(k)),
    centralOverview:overviewJob,
    expiringClients:widget("expiry")?expiringClients:[],
    todayCollection:widget("today")?todayCollection:null,
    protocolReporting:readCustomers&&widget("clients")?protocolReporting:{configured:null,pppoeMatch:null,allProtocolMatch:null},
    customerSnapshot:customerSnapshotAllowed?customerSnapshot:null,
    billingSnapshot:billingSnapshotAllowed?billingSnapshot:null,
    receiptPeriod:readBilling&&readCustomers&&readNetwork&&widget("collections")?receiptPeriod:null,
    canOpenScopedCollectionLink:scopeAdmin||!["admin","super_admin"].includes(session.role),
    reporting:{receipts:readBilling&&widget("today")?reporting.receipts:null,packages:readCustomers&&widget("clients")?reporting.packages:null},
    optical:widget("weak")?optical:null, popExpenses:widget("expenses")?popExpenses:null, readPopExpenses,
    billingHistory:widget("history")?billingHistory:[],
    zoneSummary:widget("zones")?zoneSummary:[],
    recentCollections:widget("collections")?recentCollections:[],
    pendingClients,pendingClientAccess,
    topUnpaidAccess,outstandingPage,
    canOpenReceipts:readBilling&&hasPermission(session,"payments.view")&&rights.pathLevel("/billing/collections")>0,
    canOpenExpiryList,
    canOpenClients:readCustomers&&hasPermission(session,"customers.view"),
    canOpenPopControls:canCountControls&&hasPermission(session,"customers.update")&&hasPermission(session,"network.mikrotik.manage"),
    canOpenJournal:scopeAdmin&&rights.pathLevel("/finance/journal")>0&&hasPermission(session,"finance.journal.manage"),
    canOpenPurchases:rights.pathLevel("/inventory/pos")>0&&hasPermission(session,"inventory.pos.manage"),
    canReadFinance,canReadProblems,summary,
    canReadTasks:canReadProblems&&rights.pathLevel("/modules/tasks")>0&&(isAdmin||canRead("tasks")),
    popCount,
    stats:scopedStats,
    tickets:readSupport&&widget("support")?tickets:[],
    unpaid:widget("top-unpaid-clients")&&topUnpaidAccess.read?unpaid:[],
    unpaidClientCount:readBilling?unpaidClientCount:0,
    // Distinguish an actual zero-customer month from an unavailable D1 read.
    monthly:readCustomers?(monthly??[]):[],
    monthlyAvailable:readCustomers&&monthly!==null,
    finance:readBilling?finance||{collected:null,due:null,billed:null}:{collected:0,due:0,billed:0},
    billingCounts:readBilling?billingCounts||{billingClients:null,paidClients:null,partialClients:null,unpaidClients:null}:{billingClients:0,paidClients:0,partialClients:0,unpaidClients:0},
    statuses:readCustomers?(statuses??[]):[],
    statusesAvailable:readCustomers&&statuses!==null,
    presence:readCustomers?presence:{total:0,online:0,offline:0,unknown:0,available:false},
    network:(readNetwork?{...(network||{}),olts:hardwareSummary?.view.olt?hardwareSummary.olt.total:null,onlineOlts:hardwareSummary?.view.olt?hardwareSummary.olt.online:null,offlineOlts:hardwareSummary?.view.olt?hardwareSummary.olt.offline:null,switches:hardwareSummary?.view.switch?hardwareSummary.switch.total:null,onlineSwitches:hardwareSummary?.view.switch?hardwareSummary.switch.online:null,offlineSwitches:hardwareSummary?.view.switch?hardwareSummary.switch.offline:null}:{}) as Record<string,number|null>,
    operations:scopedOperations,
    sharedLayout,
    staffId:session.staffId,
    staffDisplayName:session.name,
    cardPermissions:permissions,
    canPunchAttendance,
    dashboardRole:session?.role||"staff"
  };
}

const money=(v:unknown)=>v==null?"Unavailable":"৳ "+Number(v).toLocaleString("en-BD",{maximumFractionDigits:2});
const shortTaka = (value:number) => new Intl.NumberFormat("en-IN", {
  notation:"compact", maximumFractionDigits:1
}).format(value);

const dashboardBn: Record<string,string> = {
"Filtered receipts":"নির্বাচিত আদায়","Choose month / dates":"মাস / তারিখ নির্বাচন","Receipt filter only":"কেবল আদায় ফিল্টার","Needs Attention":"মনোযোগ প্রয়োজন","Stored network status":"সংরক্ষিত নেটওয়ার্ক অবস্থা","Dhaka calendar":"ঢাকা সময়",
"Configured client roster, not online status.":"সংরক্ষিত গ্রাহক তালিকা, অনলাইন অবস্থা নয়।","Unknown protocol":"অজানা প্রোটোকল","Complete inventory not verified on routine refresh":"নিয়মিত রিফ্রেশে সম্পূর্ণ তালিকার মিল যাচাই করা হয় না","Unknown expiry date or eligibility":"অজানা মেয়াদ বা যোগ্যতা",
"Customer Status":"গ্রাহকের অবস্থা","Billing Snapshot":"বিলিং সারসংক্ষেপ","New this month":"এই মাসে নতুন গ্রাহক","Expired eligible PPPoE clients":"মেয়াদোত্তীর্ণ যোগ্য PPPoE গ্রাহক","Unknown creation date":"অজানা তৈরির তারিখ","Expiry and new-client counts overlap lifecycle categories":"মেয়াদ ও নতুন গ্রাহক জীবনচক্র শ্রেণির সঙ্গে পুনরাবৃত্ত হতে পারে","Invoice-applied collected":"ইনভয়েসে বরাদ্দ আদায়","Bill amount":"বিলের পরিমাণ","Due clients in cohort":"এই মাসের ইনভয়েসে বকেয়া গ্রাহক","Invoices issued cohort":"এই মাসের ইস্যুকৃত ইনভয়েস","Collected percentage":"আদায়ের শতাংশ","Amounts do not form a verified nonzero reconciled total":"পরিমাণের শূন্যের বেশি যাচাইকৃত মিল নেই","Excludes advance and sandbox; discount separate. Current issued month, not selected receipt dates.":"অগ্রিম ও স্যান্ডবক্স বাদ; ছাড় আলাদা। বর্তমান ইস্যু মাস, নির্বাচিত আদায়ের তারিখ নয়।",

"Selected receipt reporting period":"নির্বাচিত আদায় প্রতিবেদন","Dhaka calendar · current mapped clients only":"ঢাকা সময় · বর্তমানে সংযুক্ত গ্রাহক","Today":"আজ","This Week":"এই সপ্তাহ","This Month":"এই মাস","Last Month":"গত মাস","Choose month":"মাস নির্বাচন","Apply month":"মাস দেখুন","From date":"শুরুর তারিখ","To date":"শেষ তারিখ","Apply dates":"তারিখ দেখুন","All mapped branches":"সব সংযুক্ত শাখা","Completed receipts":"সম্পন্ন আদায়","Invalid dates or branch scope. Choose valid filters.":"তারিখ বা শাখার সীমা সঠিক নয়। আবার নির্বাচন করুন।","Selected receipt data unavailable":"নির্বাচিত আদায়ের তথ্য অনুপলব্ধ","All includes current verified assignments only (up to 31 days). Not historical branch attribution; other dashboard cards are unchanged.":"সর্বোচ্চ ৩১ দিন, কেবল বর্তমান যাচাইকৃত সংযোগ। অতীতের শাখা বরাদ্দ নয়; অন্য কার্ড অপরিবর্তিত।",
"Network summary and quick actions":"নেটওয়ার্ক সারাংশ ও দ্রুত কাজ","Static":"স্ট্যাটিক","Matched":"মিলেছে","Verified complete protocol inventory unavailable":"যাচাইকৃত সম্পূর্ণ প্রোটোকল তালিকা অনুপলব্ধ","Refresh Live":"তথ্য রিফ্রেশ","Refreshing dashboard data":"ড্যাশবোর্ড রিফ্রেশ হচ্ছে","Add Customer":"গ্রাহক যোগ করুন","Due Customers":"বকেয়া গ্রাহক","Collect Bill":"বিল আদায়","Refreshes stored verified dashboard data; no router commands":"সংরক্ষিত যাচাইকৃত তথ্য রিফ্রেশ করে; রাউটার কমান্ড নয়",

  "Recorded receipt methods":"রেকর্ড করা আদায়ের মাধ্যম","Recorded methods unavailable for this total":"এই মোটের জন্য আদায়ের মাধ্যম যাচাই হয়নি","Verified provider subset (not additional receipts)":"যাচাইকৃত পেমেন্টের অংশ (অতিরিক্ত আদায় নয়)","transactions":"লেনদেন","Cheque":"চেক","Bank":"ব্যাংক","Package Distribution":"প্যাকেজ অনুযায়ী গ্রাহক","Current active/free service":"বর্তমান সক্রিয়/ফ্রি সেবা","Connections":"সংযোগ","Share":"অংশ","Unverified activation (not in share)":"যাচাইহীন সক্রিয়করণ (শেয়ারে অন্তর্ভুক্ত নয়)","Unassigned package":"প্যাকেজ বরাদ্দ নেই","Unavailable package":"প্যাকেজ উপলব্ধ নয়","Remaining packages":"অবশিষ্ট প্যাকেজ","No verified active/free connections":"যাচাইকৃত সক্রিয়/ফ্রি সংযোগ নেই","Chart unavailable for negative receipt amounts":"ঋণাত্মক আদায়ের জন্য চার্ট উপলব্ধ নয়",
  "Live PPPoE status":"লাইভ PPPoE অবস্থা","Online Now":"এখন অনলাইন","Offline Now":"এখন অফলাইন","Secret Disabled":"সিক্রেট বন্ধ","Secret Missing":"সিক্রেট অনুপস্থিত","Verified PPPoE in last 5 minutes":"গত ৫ মিনিটে যাচাইকৃত PPPoE","Unknown / stale excluded":"অজানা বা পুরোনো তথ্য বাদ","No recent verified presence":"সাম্প্রতিক যাচাইকৃত তথ্য নেই","Scoped secret inventory not verified":"স্কোপ অনুযায়ী সিক্রেট তালিকা যাচাই হয়নি","Complete scoped secret match not verified":"স্কোপ অনুযায়ী সম্পূর্ণ সিক্রেট মিল যাচাই হয়নি",
  "More client metrics":"আরও গ্রাহক সূচক",
  "Client and billing snapshots":"গ্রাহক ও বিলিং সারসংক্ষেপ","Current client list":"বর্তমান গ্রাহক তালিকা","Other client states":"অন্যান্য গ্রাহক অবস্থা","Billing Snapshot (Client Counts)":"বিলিং সারসংক্ষেপ (গ্রাহক সংখ্যা)",
  "Outstanding Clients":"বকেয়া থাকা ক্লায়েন্ট","Outstanding invoices across all billing periods":"সব বিলিং সময়ের বকেয়া ইনভয়েস",
  "Total Active Clients": "মোট সক্রিয় গ্রাহক",
  "Today's Collection": "আজকের আদায়",
  "Total Outstanding Amount": "মোট বকেয়া",
  "Online": "অনলাইন",
  "Offline": "অফলাইন",
  "Cash": "নগদ",
  "Digital": "ডিজিটাল",
  "Other": "অন্যান্য",
  "Attendance / My History": "হাজিরা / আমার ইতিহাস",
  "My History": "আমার ইতিহাস",
  "All connections": "সব সংযোগ",
  "Unverified": "যাচাই হয়নি",
  "unpaid client": "জন গ্রাহকের বকেয়া",
  "unpaid clients": "জন গ্রাহকের বকেয়া",
  "Collect due →": "বকেয়া আদায় →",
  "Expiring in 3 Days": "৩ দিনের মধ্যে মেয়াদ শেষ",
  "Open Tickets": "খোলা টিকিট",
  "Operations, Finance & Team Overview": "পরিচালনা, হিসাব ও কর্মীদের সারসংক্ষেপ",
  "Payment Approvals & Unmatched Webhooks": "পেমেন্ট অনুমোদন ও অমিল লেনদেন",
  "Pending Approvals": "অনুমোদনের অপেক্ষায়",
  "View queue ↗": "তালিকা দেখুন ↗",
  "Unmatched Payments": "অমিল পেমেন্ট",
  "Review ↗": "যাচাই করুন ↗",
  "Customer Service & Change Requests": "গ্রাহকসেবা ও পরিবর্তনের আবেদন",
  "New Connection Requests": "নতুন সংযোগের আবেদন",
  "Open ↗": "খুলুন ↗",
  "Package / Profile Changes": "প্যাকেজ বা প্রোফাইল পরিবর্তন",
  "Manage ↗": "ব্যবস্থাপনা ↗",
  "HRM & Today's Attendance": "মানবসম্পদ ও আজকের হাজিরা",
  "Staff Attendance": "কর্মীদের হাজিরা",
  "View report ↗": "রিপোর্ট দেখুন ↗",
  "Inventory & Hardware Stock": "ইনভেন্টরি ও হার্ডওয়্যার মজুত",
  "Low-stock items": "স্বল্প মজুতের পণ্য",
  "Verified stock alerts": "যাচাইকৃত মজুত সতর্কতা",
  "Network Switches & Packet Loss": "নেটওয়ার্ক সুইচ ও প্যাকেট লস",
  "Switches online / total": "অনলাইন সুইচ / মোট",
  "OLTs online / total": "অনলাইন OLT / মোট",
  "Additional Dashboard Modules": "অতিরিক্ত ড্যাশবোর্ড মডিউল",
  "Role-based Cards": "ভূমিকা অনুযায়ী কার্ড",
  "Enabled": "চালু",
  "Permission Scoping": "অনুমতি নিয়ন্ত্রণ",
  "Manage Cards →": "কার্ড সাজান →",
  "Recent Bill Collections": "সাম্প্রতিক বিল আদায়",
  "Active Support Tickets": "চলমান সাপোর্ট টিকিট",
  "Pending Clients": "অপেক্ষমাণ গ্রাহক",
  "Pending clients unavailable; values are not verified.": "অপেক্ষমাণ গ্রাহকের তথ্য পাওয়া যাচ্ছে না।",
  "No pending clients found.": "কোনো অপেক্ষমাণ গ্রাহক পাওয়া যায়নি।",
  "Top Unpaid Clients": "সর্বাধিক বকেয়া গ্রাহক",
  "Unpaid clients unavailable; values are not verified.": "বকেয়া গ্রাহকের তথ্য পাওয়া যাচ্ছে না।",

  "Request date": "আবেদনের তারিখ",
  "Review / Approve": "পর্যালোচনা / অনুমোদন",
  "Review and save the client’s status in the existing Edit form.": "বিদ্যমান সম্পাদনা ফর্মে গ্রাহকের অবস্থা পর্যালোচনা করে সংরক্ষণ করুন।",

  "View All →": "সব দেখুন →",
  "Customer": "গ্রাহক",
  "Method": "পদ্ধতি",
  "Collected by": "আদায়কারী",
  "Amount": "পরিমাণ",
  "Date": "তারিখ",
  "Issue / Ticket": "বিষয় / টিকিট",
  "Zone": "জোন",
  "Assigned to": "দায়িত্বপ্রাপ্ত",
  "Priority": "অগ্রাধিকার",
  "Status": "অবস্থা",
  "Weak ONU report →": "দুর্বল ONU রিপোর্ট →",
  "Collected": "আদায়",
  "Quick Receive": "দ্রুত আদায়",
  "Open Ticket": "টিকিট খুলুন",
  "Routers Online": "রাউটার অনলাইন",
  "PPPoE presence not verified": "PPPoE সংযোগের অবস্থা যাচাই হয়নি",
  "Collection data unavailable": "আদায়ের তথ্য পাওয়া যায়নি",
  "Scoped stock summary unavailable": "মজুতের সারাংশ পাওয়া যায়নি",
  "No completed collection records found.": "সম্পন্ন আদায়ের রেকর্ড পাওয়া যায়নি।",
  "No active support ticket records available.": "চলমান সাপোর্ট টিকিট নেই।",
  "Recent bill collections unavailable; values are not verified.": "সাম্প্রতিক আদায়ের যাচাইকৃত তথ্য পাওয়া যায়নি।",
  "Dashboard settings":"ড্যাশবোর্ড সেটিংস", "Add cards":"কার্ড যোগ করুন", "Dashboard cards":"ড্যাশবোর্ড কার্ড",
  "Attendance title position":"হাজিরার শিরোনামের অবস্থান", "Align left":"বাঁয়ে", "Align center":"মাঝখানে", "Align right":"ডানে", "Super Admin":"সুপার অ্যাডমিন", "Admin":"অ্যাডমিন", "Staff":"কর্মী",
  "Top menu":"ওপরের মেনু", "Save top menu":"মেনু সংরক্ষণ", "Menu position":"মেনুর অবস্থান", "Menu saved":"মেনু সংরক্ষিত হয়েছে", "Choose the shortcuts and their order. Each person sees only permitted shortcuts.":"শর্টকাট ও তাদের ক্রম বেছে নিন। প্রত্যেকে নিজের অনুমতি অনুযায়ী শর্টকাট দেখবেন।",
  "Attendance unavailable":"হাজিরার তথ্য পাওয়া যাচ্ছে না", "Open my attendance":"আমার হাজিরা খুলুন", "Quick actions":"দ্রুত কাজ", "Team layout":"টিমের বিন্যাস", "Set the card order for everyone. Staff see the cards their permissions allow.":"সবার জন্য কার্ডের ক্রম ঠিক করুন। কর্মীরা তাঁদের অনুমতি অনুযায়ী কার্ড দেখবেন।", "Save team layout":"টিমের বিন্যাস সংরক্ষণ", "Saving…":"সংরক্ষণ হচ্ছে…", "Layout saved":"বিন্যাস সংরক্ষিত হয়েছে", "Position":"অবস্থান", "Show by default":"সবার জন্য শুরুতে দেখান", "Remove card":"কার্ড সরান",
  "Restore default cards":"আগের কার্ড বিন্যাসে ফিরুন", "Card color":"কার্ডের রং", "Appearance & other metrics":"থিম ও অন্যান্য হিসাব", "Added cards":"যোগ করা কার্ড",
  "Client status":"গ্রাহকের অবস্থা", "New connection":"নতুন সংযোগ", "This month":"এই মাসে",
  "Active":"সক্রিয়", "Inactive":"নিষ্ক্রিয়", "Left":"সংযোগ ছেড়েছেন", "Attendance":"হাজিরা", "Registered this month":"এই মাসে নিবন্ধিত",
  "Monthly Collected":"এ মাসের আদায়", "Monthly subscription target":"সক্রিয় গ্রাহকের মাসিক বিল", "Monthly collection target":"মাসিক আদায়ের লক্ষ্যমাত্রা",
  "Weak ONU signal":"দুর্বল ONU সিগন্যাল", "No fresh readings":"সাম্প্রতিক রিডিং নেই",
  "Monthly POP expenses":"মাসিক POP খরচ", "POP expense register":"POP খরচের রেজিস্টার", "Provider balance unavailable":"প্রোভাইডারের ব্যালান্স পাওয়া যাচ্ছে না",
  "Bill collection vs. due":"বিল আদায় ও বকেয়া", "Billing history unavailable":"বিলের ইতিহাস পাওয়া যাচ্ছে না", "Last six billing months · completed receipts and remaining dues":"শেষ ছয় বিল মাসের আদায় ও অবশিষ্ট বকেয়া",
  "Network latency":"নেটওয়ার্ক ল্যাটেন্সি", "Zone performance & optical health":"জোনভিত্তিক আদায় ও অপটিক্যাল সিগন্যাল",
  "Collection rate on this month’s invoices":"চলতি মাসের ইনভয়েস থেকে আদায়ের হার", "Zone collections unavailable":"জোনভিত্তিক আদায়ের তথ্য পাওয়া যাচ্ছে না", "No invoices for this month":"এই মাসে কোনো ইনভয়েস নেই",

"Monthly Expenses":"মাসিক খরচ","Unavailable":"পাওয়া যাচ্ছে না","Expense module is planned":"খরচের মডিউল চালুর পরিকল্পনা রয়েছে",
"Dashboard":"ড্যাশবোর্ড","Admin Dashboard":"অ্যাডমিন ড্যাশবোর্ড","Staff Dashboard":"স্টাফ ড্যাশবোর্ড","Branch Employee Dashboard":"ব্রাঞ্চ কর্মী ড্যাশবোর্ড","Client Dashboard":"ক্লায়েন্ট ড্যাশবোর্ড","Network Operations Center":"নেটওয়ার্ক অপারেশনস সেন্টার","DEVICE SETUP READY":"ডিভাইস সেটআপ প্রস্তুত",
"OLT Monitoring":"OLT মনিটরিং","Core Router":"কোর রাউটার","Link Monitoring":"লিংক মনিটরিং","REGISTERED":"নিবন্ধিত","TRACKED":"ট্র্যাক করা",
"Not configured":"কনফিগার করা হয়নি","Add OLT from Network configuration":"নেটওয়ার্ক কনফিগারেশন থেকে OLT যোগ করুন",
"Add MikroTik from Network configuration":"নেটওয়ার্ক কনফিগারেশন থেকে MikroTik যোগ করুন",
"Network link status from configured records":"কনফিগার করা রেকর্ড অনুযায়ী নেটওয়ার্ক লিংকের অবস্থা",
"Last saved ERP status · Add live polling for health":"ERP-তে সংরক্ষিত সর্বশেষ অবস্থা · লাইভ স্বাস্থ্য পর্যবেক্ষণ চালু করুন",
"Last saved ERP status · Live telemetry when connected":"ERP-তে সংরক্ষিত সর্বশেষ অবস্থা · সংযোগ হলে লাইভ টেলিমেট্রি",
"Only configured ISP devices and received router telemetry are shown here. No public website response checks are presented as ISP network ping. Live OLT/ONU monitoring requires supported device polling.":"এখানে শুধু কনফিগার করা ISP ডিভাইস ও রাউটার থেকে পাওয়া টেলিমেট্রি দেখানো হয়। পাবলিক ওয়েবসাইটের রেসপন্স টাইমকে ISP নেটওয়ার্ক পিং হিসেবে দেখানো হয় না। লাইভ OLT/ONU মনিটরিংয়ের জন্য সমর্থিত ডিভাইস পোলিং দরকার।",
"Total Client":"মোট ক্লায়েন্ট","Running Clients":"সক্রিয় ক্লায়েন্ট","Online Clients":"অনলাইন ক্লায়েন্ট","Offline Clients":"অফলাইন ক্লায়েন্ট","Unknown / Stale Clients":"অযাচাইকৃত / পুরোনো তথ্যের ক্লায়েন্ট","Inactive Clients":"নিষ্ক্রিয় ক্লায়েন্ট","Waiver Clients":"ওয়েভার ক্লায়েন্ট",
"New Client":"নতুন ক্লায়েন্ট","Renewed Clients":"নবায়ন করা ক্লায়েন্ট","Deactivated Clients":"বন্ধ করা ক্লায়েন্ট","Left Clients":"সেবা ত্যাগকারী ক্লায়েন্ট",
"Billing Clients":"বিলিং ক্লায়েন্ট","Paid Clients":"পেমেন্ট সম্পন্ন ক্লায়েন্ট","Partially Paid":"আংশিক পেমেন্ট","Unpaid Clients":"বকেয়া ক্লায়েন্ট",
"Online Devices":"অনলাইন ডিভাইস","Blocked Clients":"ব্লক করা ক্লায়েন্ট","Bill Date Expire":"বিলের মেয়াদ শেষ","Expiring Clients":"মেয়াদ শেষ হতে চলেছে","Expiry today through next 3 days":"আজ থেকে আগামী ৩ দিনের মধ্যে মেয়াদ শেষ",
"Unpaid Extension":"বকেয়া এক্সটেনশন","Total POP":"মোট POP","Total POP Clients":"মোট POP ক্লায়েন্ট",
"Enabled POP Clients":"সক্রিয় POP ক্লায়েন্ট","Disabled POP Clients":"নিষ্ক্রিয় POP ক্লায়েন্ট",
"All registered clients":"সকল নিবন্ধিত ক্লায়েন্ট","Active subscriptions":"সক্রিয় সাবস্ক্রিপশন","Clients marked inactive":"নিষ্ক্রিয় হিসেবে চিহ্নিত ক্লায়েন্ট",
"Waiver status clients":"ওয়েভার স্ট্যাটাসের ক্লায়েন্ট","Recently registered this month":"এই মাসে নতুন নিবন্ধিত","Clients who paid this month":"এই মাসে বিল পরিশোধ করেছেন",
"Deactivated status clients":"বন্ধ স্ট্যাটাসের ক্লায়েন্ট","Clients marked as left":"সেবা ত্যাগ করেছেন","Clients with invoices":"ইনভয়েস আছে এমন ক্লায়েন্ট",
"Clients with paid invoices":"পরিশোধিত ইনভয়েসের ক্লায়েন্ট","Clients with partial payment":"আংশিক পরিশোধিত ক্লায়েন্ট",
"Clients with an outstanding balance":"বকেয়া আছে এমন ক্লায়েন্ট","Online registered network devices":"নিবন্ধিত অনলাইন নেটওয়ার্ক ডিভাইস",
"Clients marked as blocked":"ব্লক হিসেবে চিহ্নিত ক্লায়েন্ট","Active clients past expiry date":"মেয়াদ পার হওয়া সক্রিয় ক্লায়েন্ট",
"Extension metrics unavailable":"এক্সটেনশনের তথ্য নেই","Registered POP locations":"নিবন্ধিত POP লোকেশন",
"Customer records linked to PON ports":"PON পোর্টের সঙ্গে যুক্ত ক্লায়েন্ট রেকর্ড","Clients linked to a POP":"পপের সঙ্গে যুক্ত ক্লায়েন্ট","Confirmed enabled connections":"যাচাইকৃত চালু সংযোগ","Confirmed disabled connections":"যাচাইকৃত বন্ধ সংযোগ",
"Zone Wise Problem Occurrence":"জোন অনুযায়ী সমস্যার সংখ্যা","Sub-Zone Wise Problem Occurrence":"সাব-জোন অনুযায়ী সমস্যার সংখ্যা",
"Pending Tickets":"অপেক্ষমাণ টিকিট","Processing Tickets":"প্রক্রিয়াধীন টিকিট","Pending Task":"অপেক্ষমাণ কাজ","Processing Task":"প্রক্রিয়াধীন কাজ",
"Support requests waiting":"অপেক্ষমাণ সাপোর্ট অনুরোধ","Support requests in progress":"চলমান সাপোর্ট অনুরোধ",
"Task data not available":"কাজের তথ্য পাওয়া যায়নি","Monthly Problem Occurrence":"মাসিক সমস্যার সংখ্যা",
"Most Problem Solver (Quantity)":"সর্বাধিক সমস্যা সমাধানকারী (সংখ্যা)","Monthly New Client":"মাসিক নতুন ক্লায়েন্ট",
"Company Performance (Active Client)":"কোম্পানির কার্যক্রম (সক্রিয় ক্লায়েন্ট)","Top 20 Unpaid Client":"শীর্ষ ২০ বকেয়া ক্লায়েন্ট",
"User Name":"ব্যবহারকারীর নাম","Mobile":"মোবাইল","Bill Amount":"বিলের পরিমাণ","Due Amount":"বকেয়া",
"No data":"কোনো তথ্য নেই","No monthly customer data.":"মাসিক ক্লায়েন্টের তথ্য নেই।","No unpaid invoice records.":"বকেয়া ইনভয়েসের তথ্য নেই।",
"Monthly Account Summary":"মাসিক হিসাবের সারসংক্ষেপ","Monthly Bill":"মাসিক বিল","Collected Bill":"আদায়কৃত বিল","Discount":"ছাড়",
"Total Due":"মোট বকেয়া","Service Sales Invoice":"সেবা বিক্রির ইনভয়েস","Product Sales Invoice":"পণ্য বিক্রির ইনভয়েস",
"Income":"আয়","Expense":"ব্যয়","Credited Amount":"জমাকৃত অর্থ","POP Fund":"POP ফান্ড","POP Bill":"POP বিল","Receivable Amount":"প্রাপ্য অর্থ",
"Bandwidth Provider Bill":"ব্যান্ডউইথ প্রোভাইডার বিল","Bandwidth Provider Due":"ব্যান্ডউইথ প্রোভাইডারের বকেয়া","Bandwidth POP Bill":"ব্যান্ডউইথ POP বিল","Paid Salary":"পরিশোধিত বেতন","SMS Balance":"SMS ব্যালেন্স","Purchase Payable Due":"ক্রয় বাবদ বকেয়া","Purchase Paid Amount":"ক্রয়ের পরিশোধিত অর্থ","Cash On Hand":"হাতে নগদ","Active clients monthly billing":"সক্রিয় ক্লায়েন্টদের মাসিক বিল","Payments received this month":"এই মাসে প্রাপ্ত পেমেন্ট","Discount records":"ডিসকাউন্টের রেকর্ড","Outstanding invoices":"অনাদায়ী ইনভয়েস","Service sales":"সেবা বিক্রি","Product sales":"পণ্য বিক্রি","Income records":"আয়ের রেকর্ড","Expense records":"ব্যয়ের রেকর্ড","POP credit records":"POP জমার রেকর্ড","POP funds":"POP তহবিল","POP billing":"POP বিলিং","POP receivables":"POP প্রাপ্য","Provider billing":"প্রোভাইডার বিলিং","Provider due":"প্রোভাইডারের বকেয়া","POP bandwidth billing":"POP ব্যান্ডউইথ বিলিং","Payroll":"পেরোল","SMS service":"SMS সেবা","Purchase payables":"ক্রয় বাবদ বকেয়া","Purchase payments":"ক্রয়ের পেমেন্ট","Daily account":"দৈনিক হিসাব","Open":"খুলুন","UP":"চালু","DOWN":"বন্ধ"
};
// Render only a verified, exhaustive projection. Unavailable data never appears
// as a fabricated zero or a complete doughnut. Labels remain accessible without color.
type DashboardTone="brand"|"secondary"|"positive"|"negative"|"attention"|"neutral"|"unknown"|"left"|"free"|"discount"|"sales"|"product"|"waiver"|"fresh";
const snapshotColor=(part:{tone?:DashboardTone},index:number)=>part.tone?`var(--dash-tone-${part.tone})`:`var(--snapshot-${index+1})`;
function DashboardSnapshot({parts,total,format,unavailable,empty,showTotal=true,renderLegend,center}:{parts:readonly {key?:string;label:string;value:number|null|undefined;tone?:DashboardTone}[];total:number|null|undefined;format:(n:number)=>string;unavailable:string;empty:string;showTotal?:boolean;renderLegend?:React.ReactNode;center?:React.ReactNode}) {
  const valid=typeof total==="number"&&Number.isFinite(total)&&total>=0&&parts.every(p=>typeof p.value==="number"&&Number.isFinite(p.value)&&p.value>=0)&&
    Math.abs(parts.reduce((sum,p)=>sum+Number(p.value),0)-total)<0.000001;
  if(!valid)return <p className="jbd-snapshot-unavailable" role="status">{unavailable}</p>;
  const amount=Number(total);
  let start=0;
  const stops=parts.map((p,i)=>{
    const from=start;start+=amount>0?100*Number(p.value)/amount:0;
    return `${snapshotColor(p,i)} ${from}% ${Math.min(100,start)}%`;
  });
  return <div className={"jbd-snapshot-body"+(!showTotal?" jbd-snapshot-breakdown":"")}>
    <div className="jbd-snapshot-ring" style={{background:amount>0?`conic-gradient(${stops.join(",")})`:undefined}} aria-hidden="true"><span>{center??(showTotal&&<strong>{format(amount)}</strong>)}</span></div>
    {renderLegend??<ul className="jbd-snapshot-legend">{parts.map((p,i)=><li key={p.key??p.label} data-snapshot-tone={p.tone} style={!showTotal?{"--snapshot-share":(amount>0?100*Number(p.value)/amount:0)+"%","--snapshot-channel":snapshotColor(p,i)} as React.CSSProperties:undefined}><i style={{background:snapshotColor(p,i)}} aria-hidden="true"/><span>{p.label}</span><b>{format(Number(p.value))}</b></li>)}</ul>}
    {amount===0&&<small role="status">{empty}</small>}
  </div>;
}
const lifecycleLabels={pending:"Pending",active:"Active",blocked:"Blocked",inactive:"Inactive",left:"Left",free:"Free",unknown:"Unknown"} as const;
const lifecycleTones:Record<keyof typeof lifecycleLabels,DashboardTone>={pending:"attention",active:"positive",blocked:"negative",inactive:"neutral",left:"left",free:"free",unknown:"unknown"};
function DetailedStatusSnapshot({data,tr,countLabel,links={}}:{links?:Partial<Record<keyof typeof lifecycleLabels,string>>;data:import("../lib/dashboard-snapshots.server").CustomerStatusSnapshot;tr:(s:string)=>string;countLabel:(n:number)=>string}){
  const parts=data.categories.map(row=>({key:row.key,label:tr(lifecycleLabels[row.key]),value:row.count,tone:lifecycleTones[row.key]}));
  return <>
    <DashboardSnapshot parts={parts} total={data.total} format={countLabel} unavailable={tr("Unavailable")} empty={tr("No data")} center={<><strong>{countLabel(data.total)}</strong><small>{tr("Customers")}</small></>}
      renderLegend={<ul className="jbd-snapshot-legend">{data.categories.map((row,index)=><li key={row.key} data-snapshot-tone={lifecycleTones[row.key]}><i aria-hidden="true" style={{background:snapshotColor(parts[index],index)}}/><span>{links[row.key]?<Link to={links[row.key]!}>{tr(lifecycleLabels[row.key])}</Link>:tr(lifecycleLabels[row.key])}</span><b>{countLabel(row.count)} {row.percent===null?"":` · ${row.percent}%`}</b></li>)}</ul>}/>
    <div className="jbd-snapshot-footer jbd-status-overlays"><small>{tr("Expired eligible PPPoE clients")}: <b>{countLabel(data.expiry.expired)}</b> · {tr("Unknown expiry date or eligibility")}: {countLabel(data.expiry.unknownDate+data.expiry.unknownEligibility)}</small>
      <small>{tr("New this month")}: <b>{countLabel(data.newThisMonth.count)}</b> · {tr("Unknown creation date")}: {countLabel(data.newThisMonth.unknownDate)}</small>
      <small>{tr("Expiry and new-client counts overlap lifecycle categories")}</small></div>
  </>;
}
function MonetaryBillingSnapshot({data,tr,countLabel}:{data:import("../lib/dashboard-snapshots.server").BillingPeriodSnapshot;tr:(s:string)=>string;countLabel:(n:number)=>string}){
  const parts=[{key:"collected",label:tr("Invoice-applied collected"),value:data.collectedMinor/100,tone:"positive"},{key:"due",label:tr("Due"),value:data.dueMinor/100,tone:"negative"},{key:"discount",label:tr("Discount"),value:data.discountMinor/100,tone:"discount"}] as const;
  const matches=data.collectedPercent!==null&&data.collectedMinor+data.dueMinor+data.discountMinor===data.billedMinor;
  return <>
    {matches?<DashboardSnapshot parts={parts} total={data.billedMinor/100} format={money} unavailable={tr("Unavailable")} empty={tr("No data")} center={<><strong>{data.collectedPercent}%</strong><small>{tr("Collected")}</small></>}
      renderLegend={<div className="jbd-snapshot-amount-list"><strong>{tr("Bill amount")} {money(data.billedMinor/100)}</strong><ul className="jbd-snapshot-legend jbd-billing-bars">{parts.map((part,i)=><li key={part.key} data-snapshot-tone={part.tone}><i style={{background:snapshotColor(part,i)}} aria-hidden="true"/><span>{part.label}</span><b>{money(part.value)}</b><progress aria-label={part.label} value={part.value} max={data.billedMinor/100} style={{accentColor:snapshotColor(part,i)}}/></li>)}</ul></div>}/> :
      <div className="jbd-snapshot-amount-list"><strong>{tr("Bill amount")} {money(data.billedMinor/100)}</strong><ul className="jbd-snapshot-legend">{parts.map((part,i)=><li key={part.key} data-snapshot-tone={part.tone}><i style={{background:snapshotColor(part,i)}} aria-hidden="true"/><span>{part.label}</span><b>{money(part.value)}</b></li>)}</ul></div>}
    <div className="jbd-snapshot-footer jbd-status-overlays"><small>{tr("Invoices issued cohort")}: {countLabel(data.invoiceCount)} · {tr("Due clients in cohort")}: <b>{countLabel(data.dueClients)}</b></small><small>{tr("Collected percentage")}: <b>{matches?`${data.collectedPercent}%`:tr("Unavailable")}</b></small>
      {!matches&&<small role="status">{tr("Amounts do not form a verified nonzero reconciled total")}</small>}
      <small>{tr("Excludes advance and sandbox; discount separate. Current issued month, not selected receipt dates.")}</small>
    </div>
  </>;
}
const receiptMethodLabels={cash:"Cash",bkash:"bKash",nagad:"Nagad",bank:"Bank",cheque:"Cheque",other:"Other",unknown:"Unknown"} as const;
function RecordedReceiptMethods({receipt,tr,countLabel}:{receipt:Extract<ReceiptBreakdown,{status:"ready"}>;tr:(s:string)=>string;countLabel:(n:number)=>string}) {
  const parts=receipt.rows.map(row=>({key:row.method,label:tr(receiptMethodLabels[row.method]),value:row.amount}));
  const nonnegative=receipt.total>=0&&receipt.rows.every(row=>row.amount>=0);
  return <div className="jbd-recorded-receipts">
    <small>{tr("Recorded receipt methods")} · {receipt.date}</small>
    {nonnegative?<DashboardSnapshot parts={parts} total={receipt.total} format={money} unavailable={tr("Unavailable")} empty={tr("No data")} showTotal={false}/>:<>
      <small role="status">{tr("Chart unavailable for negative receipt amounts")}</small>
      <ul className="jbd-snapshot-legend">{parts.map(part=><li key={part.key}><span>{part.label}</span><b>{money(part.value)}</b></li>)}</ul>
    </>}
    <div className="jbd-verified-subset">
      <small>{tr("Verified provider subset (not additional receipts)")}</small>
      {receipt.rows.filter(row=>row.method==="bkash"||row.method==="nagad").map(row=><span key={row.method}>{tr(receiptMethodLabels[row.method])}: {countLabel(row.verified_transactions)} {tr("transactions")} · {money(row.verified_amount)}</span>)}
    </div>
  </div>;
}
function PackageDistribution({report,tr,countLabel}:{report:Exclude<PackageBreakdown,null>;tr:(s:string)=>string;countLabel:(n:number)=>string}) {
  if(report.status!=="ready")return <p className="jbd-snapshot-unavailable" role="status">{tr("Unavailable")}</p>;
  const packageName=(row:typeof report.rows[number])=>row.kind==="package"?(row.name??"")+" (#"+row.packageId+")":tr(row.kind==="unassigned"?"Unassigned package":row.kind==="unavailable_package"?"Unavailable package":"Remaining packages");
  const parts=report.rows.map(row=>({key:row.kind+":"+row.packageId,label:packageName(row),value:row.connections}));
  return <>
    <small>{tr("Current active/free service")} · {report.asOfDate}</small>
    <DashboardSnapshot parts={parts} total={report.total} format={countLabel} unavailable={tr("Unavailable")} empty={tr("No verified active/free connections")} renderLegend={<div className="jbd-package-table-scroll"><table className="jbd-table" aria-label={tr("Package Distribution")}>
      <thead><tr><th scope="col">{tr("Package")}</th><th scope="col">{tr("Connections")}</th><th scope="col">{tr("Share")}</th></tr></thead>
      <tbody>{report.rows.map((row,i)=><tr key={parts[i].key}><td><i aria-hidden="true" style={{background:`var(--snapshot-${i+1})`}}/> {parts[i].label}</td><td>{countLabel(row.connections)}</td><td>{(row.shareBps/100).toFixed(2)}%</td></tr>)}</tbody>
    </table></div>}/>
    <p className="jbd-package-unverified">{tr("Unverified activation (not in share)")}: <strong>{countLabel(report.unverifiedActivation)}</strong></p>
  </>;
}
const dashboardIcons = {
  clients: "M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M14 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M17 4a4 4 0 0 1 0 7 M20 21v-2a4 4 0 0 0-3-3.9",
  coins: "M21 6c0 2-4 3.5-9 3.5S3 8 3 6s4-3.5 9-3.5S21 4 21 6Z M3 6v12c0 2 4 3.5 9 3.5s9-1.5 9-3.5V6 M3 10c0 2 4 3.5 9 3.5s9-1.5 9-3.5 M3 14c0 2 4 3.5 9 3.5s9-1.5 9-3.5",
  chart: "M4 20v-7h3v7Z M10.5 20V8h3v12Z M17 20V3h3v17Z",
  alert: "M10.3 4a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3Z M12 9v4 M12 17h.01",
  requests: "M3 13v-2a9 9 0 0 1 18 0v5a4 4 0 0 1-4 4h-2 M4 11h3v7H5a2 2 0 0 1-2-2v-3a2 2 0 0 1 1-2Z M20 11h-3v7h2a2 2 0 0 0 2-2v-3a2 2 0 0 0-1-2Z",
  approval: "M9 4H5v17h14V4h-4 M9 3h6v4H9Z M8 13l3 3 5-6",
  stock: "m12 2 9 5v10l-9 5-9-5V7Z M3 7l9 5 9-5 M12 12v10",
  network: "M12 3a3 3 0 1 0 .01 0 M5 16a3 3 0 1 0 .01 0 M19 16a3 3 0 1 0 .01 0 M10 9l-4 6 M14 9l4 6 M9 19h6",
  modules: "M3 3h7v7H3Z M14 3h7v7h-7Z M3 14h7v7H3Z M14 14h7v7h-7Z",
  layers: "m12 2 10 5-10 5L2 7Z M2 12l10 5 10-5 M2 17l10 5 10-5",
  wifi: "M2 8a16 16 0 0 1 20 0 M5 12a11 11 0 0 1 14 0 M8 16a6 6 0 0 1 8 0 M12 20h.01",
  ticket: "M3 5h18v5a2 2 0 0 0 0 4v5H3v-5a2 2 0 0 0 0-4Z M15 6v2m0 3v2m0 3v2"
} as const;

function DashboardIcon({name}:{name:keyof typeof dashboardIcons}){
  return <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d={dashboardIcons[name]}/></svg>;
}

type DashboardBar = {name:string;total:number};
function DashboardBars({title,rows,empty,format}:{title:string;rows:DashboardBar[];empty:string;format:(n:number)=>string}){
  const peak=Math.max(1,...rows.map(row=>row.total));
  return <section className="jbd-panel insight-panel">
    <h2>{title}</h2>
    {rows.length?<ol className="jbd-summary-bars">{rows.map(({name,total},index)=>
      <li key={index}><span title={name}>{name}</span><i aria-hidden="true" style={{width:100*total/peak+"%"}}/><b>{format(total)}</b></li>
    )}</ol>:<div className="jbd-empty">{empty}</div>}
  </section>;
}

export default function DashboardPage() {
  const {language:lang,word,t}=useUiLanguage();
  const dashboardAccess=useRouteLoaderData("root") as {staffId?:number;sessionRole?:string|null;sessionPermissions?:string[];studioAvailable?:boolean;hiddenWidgets?:string[];studioCards?:Item[];canManageSms?:boolean;smsModuleEnabled?:boolean;hiddenMenuPaths?:string[];ui?:{widgets?:{page:string;renderer:string;key:string;visible:boolean}[]}}|undefined;
  const showSms=dashboardAccess?.canManageSms===true&&dashboardAccess.smsModuleEnabled===true&&!dashboardAccess.hiddenMenuPaths?.includes("/modules/sms");
  const studioCards=dashboardAccess?.studioCards??[];
  const cardTitles=new Map(studioCards.filter(c=>c.revision||c.spec?.type!=="builtin").map(c=>[c.id,c[lang]]));
  const configuring=useLocalSettingsControls();
  const showAppearanceWidget = useAppearanceShortcutVisible("pin_dashboard_widget");
  const dashboardData = useLoaderData<typeof loader>();
  // Personal Dashboard preferences do not require the Studio catalog. The
  // existing authenticated dashboard.view grant is authoritative; keep the
  // existing native/legacy configuration guard for non-Studio installations.
  const personalDashboardPreferences=Number.isSafeInteger(dashboardData.staffId)&&dashboardData.staffId>0&&
    (dashboardData.cardPermissions.includes("*")||dashboardData.cardPermissions.includes("dashboard.view"))&&
    (configuring||dashboardAccess?.studioAvailable===true);

  // Revalidation replaces the authoritative loader scope. Never render an
  // observation from an earlier scope, even before effect cleanup runs.
  const [telemetry, setTelemetry] = useState<{scope:object;value:any}|null>(null);
  const canReadTelemetry=dashboardData.canReadNetworkTelemetry===true&&dashboardAccess?.staffId===dashboardData.staffId&&
    dashboardAccess.sessionRole===dashboardData.dashboardRole&&Array.isArray(dashboardAccess.sessionPermissions)&&
    JSON.stringify([...dashboardAccess.sessionPermissions].sort())===JSON.stringify([...dashboardData.cardPermissions].sort());
  const liveTelemetry=canReadTelemetry&&telemetry?.scope===dashboardData?telemetry.value:null;
  useEffect(() => {
    if(!canReadTelemetry){setTelemetry(null);return;}
    let disposed=false,denied=false,resumePending=false,active:AbortController|undefined,timer:number|undefined,lastVisible:boolean|undefined;
    const clear=()=>{if(!disposed)setTelemetry(null);};
    const stopTimer=()=>{if(timer!==undefined)window.clearInterval(timer);timer=undefined;};
    const refresh=async()=>{
      if(disposed||denied||document.visibilityState!=="visible"||active)return;
      const controller=new AbortController();active=controller;
      const timeout=window.setTimeout(()=>{clear();controller.abort();},10_000);
      try{
        const response=await fetch("/api/network-ingest/status?view=dashboard",{headers:{Accept:"application/json"},credentials:"same-origin",cache:"no-store",signal:controller.signal});
        if(disposed||controller.signal.aborted||document.visibilityState!=="visible")return;
        if(response.status===401||response.status===403){denied=true;stopTimer();clear();return;}
        const payload=response.ok?await response.json():null;
        if(disposed||controller.signal.aborted||document.visibilityState!=="visible")return;
        if(payload&&typeof payload==="object"&&"success" in payload&&payload.success===true)setTelemetry({scope:dashboardData,value:payload});
        else clear();
      }catch{if(!controller.signal.aborted)clear();}
      finally{
        window.clearTimeout(timeout);active=undefined;
        if(resumePending){resumePending=false;void refresh();}
      }
    };
    const visibility=()=>{
      const visible=document.visibilityState==="visible";
      if(visible===lastVisible)return;
      lastVisible=visible;stopTimer();
      if(!visible){resumePending=false;active?.abort();clear();return;}
      if(denied||disposed)return;
      if(active)resumePending=true;else void refresh();
      timer=window.setInterval(refresh,30_000);
    };
    clear();visibility();
    document.addEventListener("visibilitychange",visibility);
    return ()=>{disposed=true;stopTimer();document.removeEventListener("visibilitychange",visibility);active?.abort();};
  },[canReadTelemetry,dashboardData]);
  const countLabel=(v:unknown)=>v==null?translateText("Unavailable",lang):Number(v).toLocaleString(lang==="bn"?"bn-BD":"en-BD");
  const tr=(value:string)=>word(value)??(lang==="bn"?dashboardBn[value]:undefined)??translateText(value,lang);
  const {stats,tickets,unpaidClientCount,monthly,finance,billingCounts,statuses,statusesAvailable,network,operations,optical,popExpenses,readPopExpenses,cardPermissions,canPunchAttendance,presence,expiringClients,billingHistory,zoneSummary,recentCollections,monthlyAvailable,todayCollection}=dashboardData ?? ({} as NonNullable<typeof dashboardData>);
  const customerStatusCount=(status:string)=>Number(statuses.find((item:any)=>String(item.status||"").toLowerCase()===status)?.total||0);
  const today=dhakaCalendarDate(new Date());
  const reportingPermissions=new Set(cardPermissions as string[]);
  const detailedReceiptPermitted=dashboardData.canReadFinance&&dashboardData.canOpenReceipts&&
    (reportingPermissions.has("*")||reportingPermissions.has("dashboard.finance.view")&&reportingPermissions.has("payments.view"));
  const receiptDetails=detailedReceiptPermitted?dashboardData.reporting?.receipts:null;
  const reconciledReceipt=receiptDetails?.status==="ready"&&receiptDetails.date===today&&todayCollection!=null&&
    typeof todayCollection.total==="number"&&Number.isFinite(todayCollection.total)&&Math.abs(receiptDetails.total-todayCollection.total)<0.000001?receiptDetails:null;

  const dashboardExpiredThrough=addUtcCalendarDays(today,-1);
  const expiryUrl="/customers?expiring=1&expire_from="+today+"&expire_to="+addUtcCalendarDays(today,3);
  const dhakaMonth=dhakaCalendarDate(new Date()).slice(0,7);
  const monthlyCollections="/billing/collections?period=monthly&period_value="+dhakaMonth+"&status=completed&calendar=dhaka";
  const invoiceList="/billing/list?period="+dhakaMonth+"&payment_status=";
  const directory=dashboardData.summary?.directory;
  const cards=[
    ["Total Client",countLabel(directory?.total),"Client List","blue","♙","/customers"],
    ["Running Clients",countLabel(directory?.active),"Active subscriptions","teal","✓","/customers?billing_status=active"],
    ["Inactive Clients",countLabel(directory?.inactive),"Clients marked inactive","purple","⊗","/customers?billing_status=inactive"],
    ["Waiver Clients",countLabel(statusesAvailable?customerStatusCount("waiver"):null),"Waiver status clients","dark","⊘","/customers?status=waiver"],
    ["New Client",countLabel(directory?.registered),"Recently registered this month","blue","+","/customers?registered="+dhakaMonth],
    ["Renewed Clients",countLabel(operations[6]?.total),"Clients who paid this month","teal","↻",monthlyCollections],
    ["Deactivated Clients",countLabel(statusesAvailable?customerStatusCount("deactivated"):null),"Deactivated status clients","purple","◉","/customers?status=deactivated"],
    ["Left Clients",countLabel(statusesAvailable?customerStatusCount("left"):null),"Clients marked as left","dark","↩","/customers/left?scope=current"],
    ["Billing Clients",countLabel(billingCounts.billingClients),"Clients with invoices","blue","▤",invoiceList+"billed"],
    ["Paid Clients",countLabel(billingCounts.paidClients),"Clients with paid invoices","teal","✓",invoiceList+"paid"],
    ["Partially Paid",countLabel(billingCounts.partialClients),"Clients with partial payment","purple","◒",invoiceList+"partial"],
    ["Unpaid Clients",countLabel(billingCounts.unpaidClients),"Clients with an outstanding balance","dark","৳",invoiceList+"unpaid"],
    ["Online Clients",presence.available?presence.online:"—","Verified PPPoE · last 5 minutes","teal","●","/customers?connection_status=online"],
    ["Blocked Clients",countLabel(statusesAvailable?customerStatusCount("blocked"):null),"Clients marked as blocked","teal","⊘","/customers?status=blocked"],
    ["Bill Date Expire",countLabel(operations[7]?.total),"Active clients past expiry date","purple","◷","/customers?billing_status=active&expire_to="+dashboardExpiredThrough],
    ["Unpaid Extension","—","Extension metrics unavailable","dark","◷","/billing/list?payment_status=due"],
    ["Total POP",countLabel(dashboardData.popCount?.total),"Registered POP locations","blue","⌖","/pop/list"],
    ["Total POP Clients",countLabel(dashboardData.summary?.clients?.total),"Clients linked to a POP","teal","♧","/customers?pop_linked=1"],
    ["Enabled POP Clients",countLabel(dashboardData.summary?.clients?.enabled),"Confirmed enabled connections","purple","✓","/customers?pop_linked=1&internet_state=on"],
    ["Disabled POP Clients",countLabel(dashboardData.summary?.clients?.disabled),"Confirmed disabled connections","dark","×","/customers?pop_linked=1&internet_state=off"],
    ["Offline Clients",presence.available?presence.offline:"—","Verified PPPoE · last 5 minutes","purple","●","/customers?connection_status=offline"],
    ["Unknown / Stale Clients",presence.available?presence.unknown:"—","No recent PPPoE verification","dark","?","/customers?connection_status=unknown"],
    ["Online Devices",countLabel(stats.onlineDevices),"Online registered network devices","blue","▥","/network"]
  ];
  const optionalMetrics=new Set(["Offline Clients","Unknown / Stale Clients","Online Devices","Overdue Clients","Expiring Clients"]);
  const allowedCards=new Set(cardPermissions as string[]);
  const isSuperUser=allowedCards.has("*");
  // A dashboard widget is visible only when the staff role has a read-level
  // permission for the underlying module. Write-only permissions do not expose data.
  const canViewModule=(...modules:string[])=>isSuperUser||((cardPermissions as string[]).some(key=>modules.some(module=>key===module+".view"||key===module+".read"||key===module+".list"||key.startsWith(module+".")&&/\.(view|read|list|dashboard)$/.test(key))));
  const dashboardKey=(label:unknown)=>"dashboard.cards."+String(label).toLowerCase().replace(/[^a-z0-9]+/g,"_").replace(/^_|_$/g,"")+".view";
  const cardModule:Record<string,string[]>={ "Total Client":["customers"],"Running Clients":["customers"],"Online Clients":["customers"],"Offline Clients":["customers"],"Unknown / Stale Clients":["customers"],"Inactive Clients":["customers"],"Waiver Clients":["customers"],"New Client":["customers"],"Renewed Clients":["billing"],"Deactivated Clients":["customers"],"Left Clients":["customers"],"Billing Clients":["billing"],"Paid Clients":["billing"],"Partially Paid":["billing"],"Unpaid Clients":["billing"],"Online Devices":["network"],"Blocked Clients":["customers"],"Bill Date Expire":["billing"],"Unpaid Extension":["billing"],"Total POP":["pop"],"Total POP Clients":["pop"],"Enabled POP Clients":["pop"],"Disabled POP Clients":["pop"]};
  const hidden=new Set<string>(dashboardData?.hiddenResources??[]);
  const showCard=(label:unknown)=>!hidden.has("card."+dashboardKey(label).slice("dashboard.cards.".length,-5));
  const canFollow=(url:string)=>{
    if(url.startsWith("/billing/collections"))return dashboardData.canOpenReceipts;
    if(url.startsWith("/customers?pop_linked=1&"))return dashboardData.canOpenPopControls;
    if(url.startsWith("/customers"))return dashboardData.canOpenClients;
    return true;
  };
  const visibleCards=cards.filter(([label,,,,,to])=>canFollow(String(to))&&showCard(label)&&!dashboardAccess?.hiddenMenuPaths?.includes(String(to).split("?")[0])).filter(([label])=>isSuperUser||allowedCards.has(dashboardKey(label))&&canViewModule(...(cardModule[String(label)]||[])));
  const showNetwork=canViewModule("network");
  const showOlt=showNetwork&&dashboardData.hardwareSummary?.view.olt===true;
  const showSwitch=showNetwork&&dashboardData.hardwareSummary?.view.switch===true;
  const showOptical=showNetwork&&dashboardData.hardwareSummary?.view.optical===true;
  const showSupport=canViewModule("support","tickets");
  const showCustomers=canViewModule("customers");
  const showBilling=canViewModule("billing","payments");
  // Ledger-backed cards stay "—" until the accounting ledger has a live entry.
  const accountingValue=(key:"income"|"expense"|"cash")=>{const v=dashboardData.accounting?.[key];return v==null?"—":money(v/100);};
  const financeCards=[
    ["Monthly Bill",money(operations[8]?.total),"Active clients monthly billing","/billing/list","billing"],
    ["Collected Bill",money(operations[9]?.total),"Payments received this month",monthlyCollections,"billing"],
    ["Discount",money(operations[9]?.discount),"Discount records",monthlyCollections+"&discounted=1","billing"],
    ["Total Due",money(finance.due),"Outstanding invoices","/billing/list?payment_status=due","billing"],
    ["Service Sales Invoice",money(dashboardData.monthlySales?.services==null?null:dashboardData.monthlySales.services/100),"Service sales","/inventory/pos?sales=service&month="+dhakaMonth+"#documents","sales"],
    ["Product Sales Invoice",money(dashboardData.monthlySales?.products==null?null:dashboardData.monthlySales.products/100),"Product sales","/inventory/pos?sales=product&month="+dhakaMonth+"#documents","sales"],
    ["Income",accountingValue("income"),"Income records","/finance/journal?month="+dhakaMonth+"#income","income"],
    ["Expense",accountingValue("expense"),"Expense records","/finance/journal?month="+dhakaMonth+"#expense","expense"],
    ["Credited Amount","—","POP credit records","/pop/funding","pop"],
    ["POP Fund","—","POP funds","/pop/funding","pop"],
    ["POP Bill","—","POP billing","/pop/payments","pop"],
    ["Receivable Amount","—","POP receivables","/pop/settlement","pop"],
    ["Bandwidth Provider Bill","—","Provider billing","/modules/bandwidth-buy?tab=bills","bandwidth"],
    ["Bandwidth Provider Due","—","Provider due","/modules/bandwidth-buy?tab=bills","bandwidth"],
    ["Bandwidth POP Bill","—","POP bandwidth billing","/modules/bandwidth-sale?tab=invoices","bandwidth"],
    ["Paid Salary","—","Payroll","/modules/hrm-payroll-payments","hrm"],
    ["SMS Balance","—","SMS service","/modules/sms","sms"],
    ["Purchase Payable Due","—","Purchase payables","/inventory/pos?documents=purchase#documents","purchase"],
    ["Purchase Paid Amount","—","Purchase payments","/inventory/pos?documents=purchase#documents","purchase"],
    ["Cash On Hand",accountingValue("cash"),"Daily account","/finance/journal?month="+dhakaMonth+"#cash","daily_account"]
  ] as const;
  // The tuples above keep the journal routes; viewers with ledger access open the ledger pages.
  const ledger=dashboardData.accounting?.href;
  const ledgerHref:Record<string,string|undefined>={Income:ledger?.income,Expense:ledger?.expense,"Cash On Hand":ledger?.cash};
  const visibleFinanceCards=financeCards.map(([label,value,note,to,module])=>[label,value,note,ledgerHref[label]??to,module] as const).filter(([label, , ,to,module])=>dashboardData.canReadFinance&&
    canFollow(to)&&(!to.startsWith("/finance/journal")||dashboardData.canOpenJournal)&&
    (module!=="purchase"||dashboardData.canOpenPurchases)&&(module!=="sales"||dashboardData.monthlySales!=null)&&showCard(label)&&!dashboardAccess?.hiddenMenuPaths?.includes(to.split("?")[0])&&(module!=="sms"||showSms)&&canViewModule(module));
  // User-local presentation preferences; permissions remain enforced by visibleCards.
  const [hiddenDashboardCards,setHiddenDashboardCards]=useState<string[]>([]);
  const [customizeDashboard,setCustomizeDashboard]=useState(false);
  const [themeMode,setThemeMode]=useState<"light"|"dark"|"system">("light");
  const [dashboardTheme,setDashboardTheme]=useState<"light"|"dark">("light");
  const [dashboardAccent,setDashboardAccent]=useState("blue");
  useEffect(()=>{
    const read=()=>{
      try {
        const mode=window.localStorage.getItem("jupiter-dashboard-theme");
        const next=mode==="dark"||mode==="system"?mode:"light";
        setThemeMode(next);
        setDashboardTheme(next==="system"?(window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"):next);
        setDashboardAccent(window.localStorage.getItem("jupiter-erp-accent")||"blue");
      } catch {}
    };
    read();
    const media=window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener?.("change",read);
    window.addEventListener("storage",read);
    window.addEventListener("jupiter-theme-change",read);
    return ()=>{media.removeEventListener?.("change",read);window.removeEventListener("storage",read);window.removeEventListener("jupiter-theme-change",read);};
  },[]);
  const changeThemeMode=(next:"light"|"dark"|"system")=>{
    setThemeMode(next);
    setDashboardTheme(next==="system"?(window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"):next);
    try {window.localStorage.setItem("jupiter-dashboard-theme",next);} catch {}
    window.dispatchEvent(new Event("jupiter-theme-change"));
  };
  const changeAccent=(next:string)=>{
    setDashboardAccent(next);
    try {window.localStorage.setItem("jupiter-erp-accent",next);} catch {}
    window.dispatchEvent(new Event("jupiter-theme-change"));
  };
  const [dashboardView,setDashboardView]=useState<"cards"|"table">("cards");
  useEffect(()=>{
    try { if(window.localStorage.getItem("jupiter-dashboard-view")==="table")setDashboardView("table"); } catch {}
  },[]);
  const chooseDashboardView=(view:"cards"|"table")=>{
    setDashboardView(view);
    try {window.localStorage.setItem("jupiter-dashboard-view",view);} catch {}
  };
  useEffect(()=>{
    try {
      const saved=JSON.parse(window.localStorage.getItem("jupiter-dashboard-hidden-cards")||"[]");
      if(Array.isArray(saved))setHiddenDashboardCards(saved.filter((v):v is string=>typeof v==="string"));
    } catch { setHiddenDashboardCards([]); }
  },[]);
  const toggleDashboardCard=(label:string)=>{
    const next=hiddenDashboardCards.includes(label)
      ? hiddenDashboardCards.filter(v=>v!==label)
      : [...hiddenDashboardCards,label];
    setHiddenDashboardCards(next);
    try { window.localStorage.setItem("jupiter-dashboard-hidden-cards",JSON.stringify(next)); } catch {}
  };
  // Preserve the four original summary cards and add truthful PPPoE presence.
  // Online/Offline require verified fresh customer observations; stale is NOT offline.
  // Render every card permitted for this role; do not silently truncate the
  // dashboard to the initial summary subset.
  const primaryCards = [
    ...visibleCards,
    ...(showBilling && showCard("Overdue Clients") && (isSuperUser || allowedCards.has(dashboardKey("Overdue Clients")))
      ? [["Overdue Clients", countLabel(unpaidClientCount), "Outstanding invoices across all billing periods", "amber", "৳", ""]]
      : []),
    ...(showBilling && showCard("Expiring Clients") && (isSuperUser || allowedCards.has(dashboardKey("Expiring Clients")))
      ? [["Expiring Clients", expiringClients===null?"Unavailable":expiringClients, "Expiry today through next 3 days", "amber", "◷", ""]]
      : [])
  ];
  // Status colors follow semantic labels, never card positions or role filters.
  const cardTones: Record<string,string> = {
    "Total Client":"blue","Running Clients":"green","Inactive Clients":"red",
    "Overdue Clients":"amber","Expiring Clients":"amber","Online Clients":"green","Offline Clients":"red",
    "Unknown / Stale Clients":"slate"
  };
  // Router inventory and HTTPS telemetry are different registration systems.
  // Show HTTPS identity counts explicitly without implying inventory synchronization.
  const financeValue = (_label:string,value:string) => value;
  const telemetryRouters=(liveTelemetry?.routers||[]).filter((router:any)=>Number(router.is_active)===1);
  const routerFresh=(router:any)=>{if(!router.last_seen_at)return false;const raw=String(router.last_seen_at);const stamp=Date.parse(raw.includes("T")?(raw.endsWith("Z")?raw:raw+"Z"):raw.replace(" ","T")+"Z");return Number.isFinite(stamp)&&Date.now()-stamp<=180000;};
  const liveOnlineRouters=telemetryRouters.filter(routerFresh).length;
  const trafficSamples=(liveTelemetry?.trafficSamples||[]).slice(0,30).reverse();
  const latestTraffic=trafficSamples.length?trafficSamples[trafficSamples.length-1]:null;
  const pingTargets=[["gateway","Gateway"],["google","Google"],["facebook","Facebook"],["youtube","YouTube"],["whatsapp","WhatsApp"],["imo","IMO"],["cloudflare","Cloudflare"]] as const;
  const pingSamples=(liveTelemetry?.pingSamples||[]);
  const latestPings=pingTargets.map(([key,label])=>({key,label,sample:pingSamples.filter((p:any)=>String(p.target_key).toLowerCase()===key).sort((a:any,b:any)=>String(b.source_timestamp||"").localeCompare(String(a.source_timestamp||""))||Number(b.id||0)-Number(a.id||0))[0]||null}));
  // ERP receipt is the trustworthy indicator of recent telemetry, not router clock.
  const pingIsStale=(sample:any)=>{
    if(!sample?.received_at)return true;
    const raw=String(sample.received_at).trim().replace(" ","T");
    const received=Date.parse(/(?:Z|[+-][0-9]{2}:[0-9]{2})$/i.test(raw)?raw:raw+"Z");
    return !Number.isFinite(received)||received>Date.now()||Date.now()-received>180000;
  };
  const telemetryIsAvailable=liveTelemetry!==null;
  const hasTelemetryRouters=telemetryRouters.length>0;
  const pingLatencyLabel=(value:any)=>value==null?"—":Number(value)===0?"<1 ms":Number(value)<1?Number(value).toFixed(2)+" ms":Number(value).toFixed(1)+" ms";

  const formatRate=(bps:number)=>bps>=1e9?(bps/1e9).toFixed(2)+" Gbps":bps>=1e6?(bps/1e6).toFixed(2)+" Mbps":bps>=1e3?(bps/1e3).toFixed(1)+" Kbps":Math.round(bps)+" bps";
  const ticketCounts=dashboardData.summary?.counts;
  const openTicketCount=ticketCounts?ticketCounts.pending+ticketCounts.processing:"—";
  const activeSupportTickets = (tickets as any[]).filter((ticket:any)=>["open","pending","in_progress"].includes(String(ticket.status||"").trim().toLowerCase())).slice(0,3);
  // Match the chart and new-client counters to the Dhaka billing calendar, including UTC month boundaries.
  const [dhakaYear,dhakaMonthNumber]=dhakaMonth.split("-").map(Number);
  const lastSixDhakaMonths=Array.from({length:6},(_,i)=>new Date(Date.UTC(dhakaYear,dhakaMonthNumber-6+i,1)).toISOString().slice(0,7));
  const chartMonths = lastSixDhakaMonths.map(month =>
    billingHistory?.find((row:BillingMonth) => row.month === month) ?? {month, billed:0, collected:0, due:0}
  );
  const chartPeak = Math.max(1, ...chartMonths.flatMap(row => [row.collected, row.due]));
  const loadedLayout=dashboardData.sharedLayout;
  const [sharedLayout,setSharedLayout]=useState(loadedLayout ?? defaultDashboardLayout);
  useEffect(()=>setSharedLayout(loadedLayout ?? defaultDashboardLayout),[loadedLayout]);
  const [settingsTab,setSettingsTab]=useState<"cards"|"extras"|"team"|"menu">("cards");
  const menuAccess:Record<TopMenuId,boolean> = {
    routers:isSuperUser || allowedCards.has("network.mikrotik.view"),newClient:isSuperUser || (allowedCards.has("customers.view") && allowedCards.has("customers.create")),
    receive:isSuperUser || allowedCards.has("billing.view"),tickets:showSupport,billingList:isSuperUser || allowedCards.has("billing.view"),
    customers:isSuperUser || allowedCards.has("customers.view"),onlineClients:isSuperUser || (allowedCards.has("network.view") && (allowedCards.has("customers.view") || allowedCards.has("customers.list"))),
    olt:isSuperUser || (allowedCards.has("network.view") && allowedCards.has("network.olt.view")),
    inventory:canViewModule("inventory"),reports:isSuperUser || ["customers.view","billing.view","payments.view","audit.view","network.view"].some(key=>allowedCards.has(key))
  };
  const shell=useOutletContext<{dashboardTitle:string;roleLabel:string;pendingStatus?:{count:number|null;menuKey:string}|null;showMenuManager?:boolean;setDashboardHeaderPills?:(receipt:DashboardHeaderReceipt|null)=>void}|null>();
  const masterDashboard=["admin","super_admin"].includes(dashboardData.dashboardRole);
  const roleDashboard=shell?.dashboardTitle??dashboardRoleTitle(dashboardData.dashboardRole,[],lang);
  const visibleMenu=(sharedLayout.topMenu ?? defaultTopMenu).filter(id=>defaultTopMenu.includes(id)&&menuAccess[id]).filter(id=>!dashboardAccess?.hiddenMenuPaths?.includes(topMenuItems.find(t=>t.id===id)?.to.split("?")[0]??""));
  // The shell receives only the already-authorized presentation values from
  // this dashboard's existing observations, not a second API or poll.
  const observedRouters=telemetryIsAvailable&&hasTelemetryRouters?liveOnlineRouters:null;
  const observedTraffic=telemetryIsAvailable&&latestTraffic&&!pingIsStale(latestTraffic)&&
    Number.isFinite(Number(latestTraffic.rx_bps))&&Number.isFinite(Number(latestTraffic.tx_bps))?
    formatRate(Number(latestTraffic.rx_bps)+Number(latestTraffic.tx_bps)):null;
  const headerPills=visibleMenu.map(id=>{
    const item=topMenuItems.find(option=>option.id===id)!;
    if(id==="routers")return {id,to:item.to,
      label:(observedRouters===null?"○ —":("● "+observedRouters))+" "+tr("Router Online"),
      title:observedTraffic??tr("Traffic unavailable")};
    return {id,to:item.to,label:(id==="newClient"?"＋ ":id==="receive"?"৳ ":"")+tr(item.label)};
  });
  const headerPillsJson=JSON.stringify({staffId:dashboardData.staffId,permissions:JSON.stringify([...cardPermissions].sort()),pills:headerPills});
  const setHeaderPills=shell?.setDashboardHeaderPills;
  useEffect(()=>{if(setHeaderPills){setHeaderPills(JSON.parse(headerPillsJson));}},[setHeaderPills,headerPillsJson]);
  useEffect(()=>()=>{setHeaderPills?.(null)},[setHeaderPills]);
  const canSetOrder=loadedLayout!==null && ["admin","super_admin"].includes(dashboardData.dashboardRole);
  // Keep explicit team choices, including cards switched off in an existing layout.
  const summaryIds=loadedLayout==null?[]:visibleCards.filter(([label])=>!optionalMetrics.has(String(label))).map(([label])=>"extra:"+label);
  const teamLayout={...sharedLayout,extras:[...sharedLayout.extras,...summaryIds.filter(id=>!sharedLayout.order.includes(id))]};
  const cardLayout = useDashboardCardPreferences(dashboardData.staffId,teamLayout.extras);
  const showTopUnpaidClients=showBilling&&showCustomers&&masterDashboard&&dashboardData.topUnpaidAccess?.read===true&&
    !dashboardAccess?.hiddenMenuPaths?.includes("/billing/list");
  const pendingStatus=shell?.pendingStatus;
  const showPendingClients=showCustomers&&!!pendingStatus&&
    !dashboardAccess?.hiddenMenuPaths?.includes("/customers/inactive-pending");
  // Nested cards do not pass through DashboardCardRows' top-level filters.
  const pendingVisible=showPendingClients&&["status","pending-clients"].every(id=>
    !cardLayout.cardProps(id).hidden&&
    !dashboardAccess?.ui?.widgets?.some(widget=>widget.page==="dashboard"&&widget.renderer!=="shortcut"&&widget.key===id&&!widget.visible)&&
    !studioCards.some(card=>card.id===id&&(!card.enabled||card.archived)));
  const pendingCardVisible=pendingVisible&&masterDashboard&&dashboardData.pendingClientAccess?.read===true;
  const revalidator=useRevalidator(),navigation=useNavigation();

  const showTaskCards=showSupport&&dashboardData.canReadTasks&&!dashboardAccess?.hiddenMenuPaths?.includes("/modules/tasks");
  const dashboardChoices:(DashboardCardChoice&{allowed:boolean})[] = [
    {id:"attendance",label:"Attendance",allowed:canPunchAttendance},
    {id:"clients",label:"Total Active Clients",allowed:showCustomers},
    {id:"today",label:"Today's Collection",allowed:showBilling},
    {id:"month",label:"Monthly Collected",allowed:showBilling},
    {id:"due",label:"Total Outstanding Amount",allowed:showBilling},
    {id:"status",label:"Client status",allowed:showCustomers},
    {id:"expiry",label:"Expiring in 3 Days",allowed:showBilling},
    {id:"weak",label:"Weak ONU signal",allowed:showOptical},
    {id:"tickets",label:"Open Tickets",allowed:showSupport},
    {id:"expenses",label:"Monthly Expenses",allowed:readPopExpenses},
    {id:"sms",label:"SMS Balance",quiet:true,allowed:showSms&&(isSuperUser || canViewModule("settings"))},
    {id:"history",label:"Bill collection vs. due",allowed:showBilling},
    {id:"latency",label:"Network latency",allowed:showNetwork},
    {id:"zones",label:"Zone performance & optical health",allowed:showNetwork || (showBilling && showCustomers)},
    {id:"approval",label:"Payment Approvals",allowed:canViewModule("payments","billing")},
    {id:"requests",label:"Customer Service & Change Requests",allowed:canViewModule("customers")},
    {id:"hrm",label:"HRM & Attendance",allowed:canViewModule("hrm","payroll")},
    {id:"stock",label:"Inventory & Hardware Stock",allowed:canViewModule("inventory")},
    {id:"switches",label:"Network Switches & Packet Loss",allowed:showSwitch||showOlt},
    {id:"modules",label:"Additional Dashboard Modules",allowed:isSuperUser || canViewModule("settings")},
    {id:"collections",label:"Recent Bill Collections",allowed:showBilling},
    {id:"support",label:"Active Support Tickets",allowed:showSupport},
    {id:"pending-clients",label:"Pending Clients",allowed:showPendingClients},
    {id:"top-unpaid-clients",label:"Top Unpaid Clients",allowed:showTopUnpaidClients},
    {id:"task-pending",label:"Pending Task",allowed:showTaskCards,quiet:true},
    {id:"task-processing",label:"Processing Task",allowed:showTaskCards,quiet:true},
    ...visibleFinanceCards.map(([label,value])=>({id:"finance:"+label,label,allowed:true,quiet:value==="—"})),
  ].filter(card=>card.allowed&&!hidden.has("widget."+card.id)&&!studioCards.some(i=>i.id===card.id&&(!i.enabled||i.archived))).map(c=>({...c,label:cardTitles.get(c.id)??c.label}));
  const metricLabel=(label:string)=>label==="Overdue Clients"?"Outstanding Clients":label;
  const summaryCards=visibleCards.filter(([label])=>!optionalMetrics.has(String(label))&&!hiddenDashboardCards.includes(String(label)));
  const available=(path:string)=>!dashboardAccess?.hiddenMenuPaths?.includes(path);
  const widgetVisible=(id:string)=>!dashboardAccess?.hiddenWidgets?.includes(id)&&!hidden.has("widget."+id)&&!cardLayout.cardProps(id).hidden&&
    !dashboardAccess?.ui?.widgets?.some(w=>w.page==="dashboard"&&w.renderer!=="shortcut"&&w.key===id&&!w.visible)&&
    !studioCards.some(card=>card.id===id&&(!card.enabled||card.archived));
  const showProblems=showSupport&&dashboardData.canReadProblems&&widgetVisible("support")&&!dashboardAccess?.hiddenMenuPaths?.includes("/support");
  const showTicketCounts=showProblems&&masterDashboard&&widgetVisible("tickets");
  const showTasks=showProblems&&widgetVisible("tickets")&&dashboardData.canReadTasks&&!dashboardAccess?.hiddenMenuPaths?.includes("/modules/tasks");
  const hasSummary=(name:string)=>summaryCards.some(([label])=>label===name)&&widgetVisible("extra:"+name)&&!cardLayout.cardProps("extra:"+name,true).hidden;
  // Use the existing authorized presence projection, not billing or desired
  // administrative state. Unknown/stale accounts never become fake offline.
  const showLiveOnline=hasSummary("Online Clients");
  const showLiveOffline=showLiveOnline&&visibleCards.some(([label])=>label==="Offline Clients")&&widgetVisible("extra:Offline Clients");
  const showLiveSecrets=showNetwork&&menuAccess.routers&&!dashboardAccess?.hiddenMenuPaths?.includes("/modules/mikrotik");
  const presenceObserved=presence.available&&(presence.total===0||presence.online+presence.offline>0);
  const presenceValue=(n:number)=>presenceObserved?countLabel(n):tr(presence.available?"Unknown":"Unavailable");
  const presenceNote=presenceObserved?tr("Verified PPPoE in last 5 minutes")+(presence.unknown>0?" · "+tr("Unknown / stale excluded")+" "+countLabel(presence.unknown):""):tr("No recent verified presence");
  const liveStatusCards:{label:string;icon:string;tone:string;to?:string;value:string;available:boolean;note:string}[]=[
    ...(showLiveOnline?[{label:"Online Now",icon:"Online Clients",tone:"online",to:"/customers?connection_status=online",value:presenceValue(presence.online),available:presenceObserved,note:presenceNote}]:[]),
    ...(showLiveOffline?[{label:"Offline Now",icon:"Offline Clients",tone:"offline",to:"/customers?connection_status=offline",value:presenceValue(presence.offline),available:presenceObserved,note:presenceNote}]:[]),
    // The dashboard currently has no verified exhaustive scoped router-secret
    // projection. Per-router samples and synced desired-state POP controls do
    // not prove these aggregate counts. Keep the cards truthful, with no poll.
    ...(showLiveSecrets?[{label:"Secret Disabled",icon:"Secret Disabled",tone:"disabled",value:tr("Unavailable"),available:false,note:tr("Scoped secret inventory not verified")},{label:"Secret Missing",icon:"Secret Missing",tone:"missing",value:tr("Unavailable"),available:false,note:tr("Complete scoped secret match not verified")}]:[])
  ];
  const configuredProtocols=dashboardData.canOpenClients&&widgetVisible("clients")&&(reportingPermissions.has("*")||reportingPermissions.has("customers.view"))?dashboardData.protocolReporting?.configured:null;
  const exactInventoryStatus=showLiveSecrets&&configuredProtocols&&(reportingPermissions.has("*")||reportingPermissions.has("network.mikrotik.view"))?dashboardData.protocolReporting?.allProtocolMatch:null;
  const protocolMetricItems=[
    ...(configuredProtocols?[{label:"PPPoE",value:configuredProtocols.status==="ready"?countLabel(configuredProtocols.pppoe):tr("Unavailable")},{label:"Static",value:configuredProtocols.status==="ready"?countLabel(configuredProtocols.staticIp):tr("Unavailable")}]:[]),
    ...(exactInventoryStatus?[{label:"Matched",value:exactInventoryStatus.status==="ready"?countLabel(exactInventoryStatus.matched):tr("Unavailable")}]:[]),
    ...(configuredProtocols?[{label:"Unknown protocol",value:configuredProtocols.status==="ready"?countLabel(configuredProtocols.unknown):tr("Unavailable")}]:[])
  ];
  const showRegistrations=hasSummary("New Client");
  const visiblePackageReporting=dashboardData.canOpenClients&&(reportingPermissions.has("*")||reportingPermissions.has("customers.view"))&&hasSummary("Running Clients")&&widgetVisible("clients")?dashboardData.reporting?.packages:null;
  const showPerformance=hasSummary("Running Clients")&&hasSummary("Total Client")&&widgetVisible("clients");
  const showBillingSnapshot=["Billing Clients","Paid Clients","Partially Paid","Unpaid Clients"].every(hasSummary)&&widgetVisible("month");
  const detailedCustomerSnapshot=showPerformance&&dashboardData.canOpenClients&&widgetVisible("pending-clients")&&widgetVisible("expiry")&&
    (reportingPermissions.has("*")||reportingPermissions.has("customers.view")&&reportingPermissions.has("billing.view"))?dashboardData.customerSnapshot:null;
  // Lifecycle counts already shown, and linked, in the Customer Status panel.
  const repeatedInStatus=new Set(detailedCustomerSnapshot?.available?["Inactive Clients","Left Clients","Blocked Clients"]:[]);
  const inLiveStrip=(label:unknown)=>label==="Online Clients"&&showLiveOnline||label==="Offline Clients"&&showLiveOffline;
  const quietExtra=(label:unknown,value:unknown)=>value==="—"||repeatedInStatus.has(String(label));
  const extraChoices = primaryCards.map(([label,value])=>({id:"extra:"+label,label:metricLabel(String(label)),extra:true,quiet:quietExtra(label,value)&&!inLiveStrip(label)}));
  const shownExtras=primaryCards.filter(([label,value])=>optionalMetrics.has(String(label))&&!inLiveStrip(label)&&!cardLayout.cardProps("extra:"+label,true,quietExtra(label,value)).hidden);
  const gridCards=summaryCards.filter(([label,value])=>!inLiveStrip(label)&&!cardLayout.cardProps("extra:"+label,true,quietExtra(label,value)).hidden);
  const detailedBillingSnapshot=showBillingSnapshot&&dashboardData.canReadFinance&&
    (reportingPermissions.has("*")||reportingPermissions.has("billing.view")&&reportingPermissions.has("dashboard.finance.view"))?dashboardData.billingSnapshot:null;
  const statusLinks=Object.fromEntries((["inactive","left","blocked"] as const).flatMap(key=>{
    const card=visibleCards.find(([label])=>label===lifecycleLabels[key]+" Clients");
    return card?[[key,String(card[5])]]:[];
  }));
  // The period bar repeats today's receipts only for today, all branches and the
  // same total. Any other selection is different information and stays there.
  const selectedPeriod=dashboardData.receiptPeriod?.status==="ready"?dashboardData.receiptPeriod:null;
  const showTodayCard=showBilling&&dashboardData.canOpenReceipts&&available("/billing/collections")&&widgetVisible("today");
  const periodRepeatsToday=showTodayCard&&selectedPeriod!==null&&selectedPeriod.from===today&&selectedPeriod.to===today&&
    selectedPeriod.branchId===null&&typeof todayCollection?.total==="number"&&Math.abs(selectedPeriod.total-todayCollection.total)<0.000001;
  const hasFinance=(name:string)=>visibleFinanceCards.some(([label])=>label===name)&&widgetVisible("finance:"+name);
  const outstandingHref=showTopUnpaidClients&&widgetVisible("top-unpaid-clients")?
    "/?outstanding_page=1#outstanding":"/billing/list?payment_status=due";
  const metricDestination=(label:string,to:string)=>label==="Overdue Clients"?
    (showTopUnpaidClients&&widgetVisible("top-unpaid-clients")?"/?outstanding_page=1#outstanding":""):
    label==="Expiring Clients"?(dashboardData.canOpenExpiryList&&!dashboardAccess?.hiddenMenuPaths?.includes("/customers")?expiryUrl:""):to;
  const metricTone=(label:string):DashboardTone=>(
    ["Running Clients","Online Clients","Online Devices","Renewed Clients","Paid Clients","Enabled POP Clients","Collected Bill","Income","Credited Amount","Cash On Hand","Paid Salary","Purchase Paid Amount"].includes(label)?"positive":
    ["Blocked Clients","Deactivated Clients","Disabled POP Clients","Offline Clients","Overdue Clients","Unpaid Clients","Total Due","Purchase Payable Due","Bandwidth Provider Due","Expense"].includes(label)?"negative":
    ["Pending Clients","Expiring Clients","Partially Paid","Bill Date Expire","Unpaid Extension"].includes(label)?"attention":
    label==="Left Clients"?"left":label==="Free Clients"?"free":label==="Discount"?"discount":
    label==="Inactive Clients"?"neutral":label==="Unknown / Stale Clients"?"unknown":
    label==="Service Sales Invoice"?"sales":label==="Product Sales Invoice"?"product":label==="Waiver Clients"?"waiver":label==="New Client"?"fresh":
    ["Monthly Bill","POP Bill","Bandwidth Provider Bill"].includes(label)?"secondary":"brand");
  // Default reference order only. Existing published team/Studio/UI order
  // remains authoritative; local visibility and each existing route gate still
  // use the exact original card IDs. Do not promote unavailable finance values.
  const defaultFinanceFirst=!sharedLayout.order.length&&!studioCards.some(card=>card.revision)&&
    !dashboardAccess?.ui?.widgets?.some(w=>w.page==="dashboard"&&w.renderer!=="shortcut");
  const finiteFinanceSources:Record<string,unknown>={
    "Collected Bill":operations[9]?.total,"Total Due":finance.due,"Monthly Bill":operations[8]?.total,
    "Discount":operations[9]?.discount,"Service Sales Invoice":dashboardData.monthlySales?.services,
    "Product Sales Invoice":dashboardData.monthlySales?.products
  };
  const promotedFinance=defaultFinanceFirst&&(isSuperUser||allowedCards.has("dashboard.finance.view"))?Object.keys(finiteFinanceSources).flatMap(label=>{
    const card=visibleFinanceCards.find(([name])=>name===label);
    return card&&widgetVisible("finance:"+label)&&typeof finiteFinanceSources[label]==="number"&&Number.isFinite(finiteFinanceSources[label])?[card]:[];
  }):[];
  const promotedIds=new Set(promotedFinance.map(([label])=>label));
  const eligibleSummary=gridCards.filter(([label])=>hasSummary(String(label)));
  const bottomSummary=defaultFinanceFirst?["Total Client","Running Clients","New Client","Waiver Clients"].flatMap(label=>{
    const card=eligibleSummary.find(([name])=>name===label);return card?[card]:[];
  }):[];
  const bottomIds=new Set(bottomSummary.map(([label])=>label));
  // Summary metrics already share the count formatter; use its unavailable
  // sentinel instead of an English display label so language cannot reorder cards.
  const unavailableCount=countLabel(null);
  const fillers=defaultFinanceFirst?eligibleSummary.filter(([label,value])=>!bottomIds.has(label)&&value!==unavailableCount&&value!=="—")
    .sort((a,b)=>Number(b[0]==="Bill Date Expire")-Number(a[0]==="Bill Date Expire")).slice(0,Math.max(0,12-promotedFinance.length-bottomSummary.length)):[];
  const leadingIds=new Set([...fillers,...bottomSummary].map(([label])=>label));
  const orderedSummary=defaultFinanceFirst?[...fillers,...bottomSummary,...gridCards.filter(([label])=>!leadingIds.has(label))]:gridCards;
  const metricUnavailable=(value:unknown)=>value===unavailableCount||value==="Unavailable"||value==="—";
  const renderClientMetric=([label,value,note,,,to]:typeof summaryCards[number])=>
    <Link key={String(label)} {...cardLayout.cardProps("extra:"+label,true,quietExtra(label,value))} to={String(to)} className="jbd-finance" data-metric-tone={metricTone(String(label))} data-metric-unavailable={metricUnavailable(value)||undefined} data-brand-hero={label==="Total Client"||label==="Running Clients"?"true":undefined}>
            <span className="jbd-fin-icon"><DashboardMetricIcon label={String(label)}/></span>
            <span><span className="jbd-fin-label">{cardTitles.get("extra:"+label)??tr(String(label))}</span>
              <span className="jbd-fin-value">{typeof value==="number"?countLabel(value):value}</span>
              <span className="jbd-fin-note">{tr(String(note))}{String(to).startsWith(invoiceList)?" · "+dhakaMonth:""}</span>
              {label==="Online Clients"&&presence.available&&<small>{tr("Offline")} {countLabel(presence.offline)}{presence.unknown>0?" · "+tr("Unverified")+" "+countLabel(presence.unknown):""}</small>}
            </span>
          </Link>;
  const renderFinanceMetric=([label,value,note,to]:typeof visibleFinanceCards[number])=>
    <Link key={label} {...cardLayout.cardProps("finance:"+label,false,value==="—")} to={label==="Total Due"?outstandingHref:to} className="jbd-finance" data-metric-tone={metricTone(String(label))} data-metric-unavailable={metricUnavailable(value)||undefined} data-brand-hero={label==="Monthly Bill"||label==="Collected Bill"?"true":undefined}>
            <span className="jbd-fin-icon"><DashboardMetricIcon label={label}/></span>
            <span><span className="jbd-fin-label">{cardTitles.get("finance:"+label)??tr(label)}</span>
              <span className="jbd-fin-value">{value==="Unavailable"?tr(value):value}</span>
              <span className="jbd-fin-note">{tr(note)}
                {label==="Collected Bill"&&widgetVisible("month")&&targetPercent!==null&&" · "+targetPercent+"%"}
                {label==="Total Due"&&widgetVisible("due")&&unpaidClientCount!=null&&" · "+countLabel(unpaidClientCount)+" "+tr("unpaid clients")}
              </span>
              {label==="Collected Bill"&&widgetVisible("month")&&targetPercent!==null&&<progress aria-label={tr("Monthly collection target")} value={Math.min(targetPercent,100)} max={100}/>}
            </span>
          </Link>;
  const metricLink=(label:string,to:string,children:React.ReactNode,className?:string,ariaLabel?:string)=>{
    const destination=metricDestination(label,to);
    return destination?<Link to={destination} className={className} aria-label={ariaLabel}>{children}</Link>:<span className={className}>{children}</span>;
  };
  const activeRate=directory?.total?Math.round(100*directory.active/directory.total):null;
  const registrationMonths=Array.from({length:12},(_,i)=>new Date(Date.UTC(dhakaYear,dhakaMonthNumber-12+i,1)).toISOString().slice(0,7));
  const problemChart=(title:string,index:number)=>{
    const source=operations[index];
    const rows=Array.isArray(source)?source.map(row=>({name:String(row.name??"—"),total:Number(row.total)})):[];
    return <DashboardBars title={tr(title)} rows={rows} format={countLabel} empty={tr("No data")}/>;
  };
  const workCount=(label:string,total:number|undefined,to:string,card?:ReturnType<typeof cardLayout.cardProps>)=>
    <Link to={to} className="jbd-mini-card jbd-work-count" {...card}>
      <DashboardMetricIcon label={label}/><span>{tr(label)}</span><strong>{total==null?"—":countLabel(total)}</strong>
      {total==null&&<small>{tr(to==="/modules/tasks"?"Task data not available":"Unavailable")}</small>}
    </Link>;
  // No task totals are recorded yet. Pass one here and its card appears by itself.
  const taskCount=(id:string,label:string,total?:number)=>{
    const card=cardLayout.cardProps(id,false,total===undefined);
    return card.hidden||hidden.has("widget."+id)?null:workCount(label,total,"/modules/tasks",card);
  };

  const target = operations[8]?.total;
  const receipts = operations[9]?.total;
  const targetPercent = receipts != null && Number(target) > 0
    ? Math.round(100 * Number(receipts) / Number(target)) : null;
  const bn=lang==="bn";
  const opticalVisible=showOptical&&available("/network/olt-snmp-monitoring");
  const devices=dashboardDevices(showNetwork&&telemetryIsAvailable?liveTelemetry:null,
    menuAccess.routers&&available("/modules/mikrotik")?telemetryRouters:[],routerFresh,pingIsStale,formatRate,showOlt&&available("/network/olt-dashboard"));
  const uptime=devices.find(row=>row.uptime);
  // Compare completed invoice months only. No estimate of yesterday's receipts.
  const previous=billingHistory?.find(row=>row.month===lastSixDhakaMonths[4]);
  const baseline=billingHistory?.find(row=>row.month===lastSixDhakaMonths[3]);
  const growth=previous&&baseline&&baseline.collected>0?
    new Intl.NumberFormat(bn?"bn-BD":"en-BD",{style:"percent",signDisplay:"exceptZero",maximumFractionDigits:1})
      .format(previous.collected/baseline.collected-1):null;
  const weakCount = optical && optical.sampled > 0 ? optical.weak : null;
  return <div data-theme={dashboardTheme} data-accent={dashboardAccent} className="jbd-dashboard jbd-overview">
    <style>{`
      .jbd-dashboard{--navy:#082d63;--blue:#0877d5;--purple:#7842bd;--cyan:#00aeef;--ink:#142b49;--muted:#64748b;--line:#dce5ef;background:#eef4fb;color:var(--ink);padding:10px 8px 24px;font-family:inherit}
      .jbd-hero{position:relative;isolation:isolate;overflow:hidden;display:flex;align-items:center;min-height:112px;margin:0 0 12px;padding:18px 22px;border-radius:16px;color:white;background:linear-gradient(110deg,#64105f 0%,#7e176f 56%,#079ed0 100%);box-shadow:0 7px 18px #0b37651c}
      .jbd-hero:before{content:"";position:absolute;z-index:-1;right:0;top:0;width:58%;height:100%;opacity:.42;background:radial-gradient(circle at 70% 60%,#14b8ff 0 2px,transparent 3px),repeating-radial-gradient(ellipse at 70% 110%,transparent 0 24px,#56c7ff55 25px 26px,transparent 27px 48px)}
      .jbd-hero:after{content:"";position:absolute;z-index:-1;right:5%;bottom:-75px;width:220px;height:180px;border:1px solid #63caff66;border-radius:50%;box-shadow:0 0 0 20px #ffffff08,0 0 0 45px #ffffff08}
      .jbd-hero-brand{display:flex;align-items:center;gap:22px}.jbd-logo{width:58px;height:58px;object-fit:contain;background:transparent;border-radius:0;padding:0;filter:none;flex:0 0 auto}.jbd-brand-lockup{display:flex;align-items:center;gap:9px;padding-right:22px;border-right:1px solid #ffffff55}.jbd-brand-wordmark{display:flex;flex-direction:column;line-height:1}.jbd-brand-wordmark strong{font-size:24px;font-weight:900;letter-spacing:1px;color:#fff}.jbd-brand-wordmark span{display:inline-block;margin-top:4px;background:#079ed0;color:white;border-radius:4px;padding:3px 6px;font-size:11px;font-weight:800;letter-spacing:1.4px}.jbd-brand-wordmark small{font-size:9px;color:#f4d9ef;font-weight:700;letter-spacing:1px;margin-top:4px}.jbd-hero h1{font-size:clamp(23px,3vw,32px);font-weight:900;line-height:1.1;margin:0;color:#fff}.jbd-hero p{font-size:13px;margin:5px 0 0;color:#dbeeff}
      .jbd-role-heading{font-size:13px;font-weight:800;color:#17365d;text-align:left;margin:2px 0 9px;padding-left:3px;letter-spacing:.1px}.jbd-kpis{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:10px;margin-bottom:12px}
      .jbd-kpi{display:flex;align-items:center;gap:12px;min-width:0;min-height:96px;padding:13px;border:1px solid #dce5ef;border-radius:13px;background:linear-gradient(135deg,#079ed0,#087eae);box-shadow:0 5px 14px #14365a18;text-decoration:none;color:#fff;transition:transform .16s ease,box-shadow .16s ease}
      .jbd-kpi:hover{transform:translateY(-2px);box-shadow:0 9px 20px #14365a25}
      .jbd-kpi:nth-child(2){background:linear-gradient(135deg,#079ed0,#087eae)}
      .jbd-kpi:nth-child(3){background:linear-gradient(135deg,#941b81,#74156d)}
      .jbd-kpi:nth-child(4){background:linear-gradient(135deg,#941b81,#74156d)}
      .jbd-kpi:nth-child(5){background:linear-gradient(135deg,#16a36a,#107344)}
      .jbd-kpi:nth-child(6){background:linear-gradient(135deg,#e45b64,#b42335)}
      .jbd-kpi:nth-child(7){background:linear-gradient(135deg,#718198,#465972)}
      .jbd-kpi-icon{width:45px;height:45px;flex:0 0 45px;display:grid;place-items:center;border-radius:13px;color:#fff;font-size:22px;font-weight:900;background:#ffffff24}
      .jbd-kpi-label{color:#fff!important}.jbd-kpi-value{color:#fff!important}.jbd-kpi-note{color:#e8f4ff!important}
      .jbd-kpi>span:last-child{display:flex;flex:1;min-width:0;flex-direction:column;align-items:flex-start;gap:2px}.jbd-kpi-label{display:block;width:100%;font-size:12px;font-weight:800;color:#53677f;line-height:1.35;white-space:normal}.jbd-kpi-value{display:block;width:100%;font-size:clamp(20px,2.4vw,27px);font-weight:950;line-height:1.2;margin-top:4px;color:#0c2445;white-space:nowrap}.jbd-kpi-note{display:block;width:100%;font-size:10px;color:#73859a;margin-top:2px;line-height:1.35}
      .jbd-row{display:grid;grid-template-columns:1.15fr .85fr;gap:12px;margin-bottom:12px}
      .jbd-panel{min-width:0;background:linear-gradient(145deg,#fff,#fbfdff);border:1px solid #dce5ef;border-radius:16px;padding:14px;box-shadow:0 4px 14px #14365a10}
      .jbd-panel-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px}.jbd-demo-pill{font-size:10px;font-weight:900;letter-spacing:.3px;color:#8a4b00;background:#fff3d7;border:1px solid #f4d69a;border-radius:20px;padding:4px 8px;white-space:nowrap}.jbd-panel h2{font-size:17px;font-weight:900;margin:0;color:#102d54}.jbd-pill{font-size:11px;font-weight:800;color:#164f91;background:#eaf3ff;border:1px solid #d5e6fa;border-radius:20px;padding:5px 10px}
      .jbd-network-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:9px}
      .jbd-network-item{border:1px solid #dce5ef;border-radius:12px;padding:12px;background:linear-gradient(145deg,#fff,#f3f8fe);min-width:0}
      .jbd-network-item{display:block;text-decoration:none;color:inherit}.jbd-network-title{font-size:12px;font-weight:800;color:#4b6078}.jbd-network-count{font-size:24px;font-weight:950;margin:4px 0;color:#0c2d55}.jbd-network-meta{font-size:11px;color:#16864d;font-weight:700}.jbd-network-meta.offline{color:#d63c45}.jbd-network-meta.stale{color:#64748b}
      .jbd-finance-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
      .jbd-finance{display:flex;align-items:center;gap:11px;min-height:82px;min-width:0;padding:12px;border:1px solid #d9e3ed;border-radius:13px;background:linear-gradient(145deg,#fff,#f6faff);text-decoration:none;color:inherit}
      .jbd-fin-icon{width:43px;height:43px;flex:0 0 43px;display:grid;place-items:center;border-radius:13px;background:#e9f3ff;color:#0877d5;font-size:20px;font-weight:900}
      .jbd-finance:nth-child(2) .jbd-fin-icon{background:#e2f8ee;color:#139a62}.jbd-finance:nth-child(3) .jbd-fin-icon{background:#fff0ef;color:#e44b52}.jbd-finance:nth-child(4) .jbd-fin-icon{background:#f2eaff;color:#8748cf}.jbd-finance:nth-child(5) .jbd-fin-icon{background:#fff3df;color:#df8b10}.jbd-finance:nth-child(6) .jbd-fin-icon{background:#e5f2ff;color:#0877d5}.jbd-finance:nth-child(7) .jbd-fin-icon{background:#e0f8f7;color:#0d9b9b}.jbd-finance:nth-child(8) .jbd-fin-icon{background:#edf2f8;color:#5c7189}
      .jbd-finance>span:last-child{display:flex;flex:1;min-width:0;flex-direction:column;align-items:flex-start;gap:2px}.jbd-fin-label{display:block;width:100%;font-size:12px;font-weight:800;color:#53677f;line-height:1.35;white-space:normal}.jbd-fin-value{display:block;width:100%;font-size:19px;font-weight:950;color:#102b4e;margin-top:2px}.jbd-fin-note{display:block;width:100%;font-size:10px;color:#78899b;line-height:1.35}
      .jbd-lower{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:12px}.jbd-lower>.jbd-panel{min-height:220px}.jbd-table{width:100%;border-collapse:collapse;font-size:11px}.jbd-table th{background:#eaf2fc;color:#18385f;text-align:left;padding:9px 7px}.jbd-table td{border-bottom:1px solid #e6edf5;padding:9px 7px;color:#4d627b}.jbd-status{display:inline-block;padding:4px 8px;border-radius:20px;background:#ffebed;color:#c93442;font-weight:800}.jbd-empty{padding:20px 8px;text-align:center;color:#8999a9;font-size:12px}.jbd-activity{display:flex;align-items:center;gap:10px;padding:10px 2px;border-bottom:1px solid #e7edf5}.jbd-activity-icon{width:34px;height:34px;border-radius:50%;display:grid;place-items:center;background:#e8f3ff;color:#0877d5;font-size:17px}.jbd-activity-main{flex:1;min-width:0}.jbd-activity-title{font-size:12px;font-weight:800;color:#203b5c}.jbd-activity-sub{font-size:10px;color:#8291a3;margin-top:3px}
      @media(max-width:1100px){.jbd-kpis{grid-template-columns:repeat(3,minmax(0,1fr))}}\n      @media(max-width:850px){.jbd-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}.jbd-finance-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.jbd-row{grid-template-columns:1fr 1fr}}
      @media(max-width:560px){.jbd-dashboard{padding:7px 6px 20px}.jbd-hero{min-height:112px;padding:12px;border-radius:13px}.jbd-logo{width:43px;height:43px}.jbd-brand-wordmark strong{font-size:18px}.jbd-brand-wordmark span{font-size:9px}.jbd-brand-wordmark small{font-size:8px}.jbd-hero-brand{gap:12px}.jbd-brand-lockup{gap:6px;padding-right:12px}.jbd-hero p{font-size:11px}.jbd-kpis{gap:8px}.jbd-kpi{min-height:88px;padding:9px;gap:8px;border-radius:12px}.jbd-kpi-icon{width:37px;height:37px;flex-basis:37px;font-size:18px;border-radius:11px}.jbd-kpi-label{font-size:10px}.jbd-kpi-value{font-size:19px}.jbd-kpi-note{font-size:9px}.jbd-row{grid-template-columns:1fr;gap:10px}.jbd-panel{padding:12px;border-radius:13px}.jbd-panel h2{font-size:15px}.jbd-network-item{padding:9px}.jbd-network-count{font-size:21px}.jbd-finance-grid{gap:8px}.jbd-finance{padding:9px;gap:8px}.jbd-fin-icon{width:34px;height:34px;flex-basis:34px;font-size:16px}.jbd-fin-label{font-size:10px}.jbd-fin-value{font-size:16px}.jbd-fin-note{font-size:9px}.jbd-lower{grid-template-columns:1fr;gap:10px}.jbd-lower>.jbd-panel{min-height:190px}}

      /* Preserve the ERP's existing navigation shell on the dashboard.
         The dashboard must not hide the sidebar or replace the global top bar. */
      .j-shell:has(.jbd-dashboard) .j-sidebar{display:flex!important}
      .j-shell:has(.jbd-dashboard) .j-main{min-width:0;flex:1}
      .j-shell:has(.jbd-dashboard) .j-menu-toggle{display:flex}
      .j-shell:has(.jbd-dashboard) .j-content{min-width:0;max-width:none}
      .jbd-role-heading{font-size:13px;font-weight:800;color:#17365d;text-align:left;margin:2px 0 9px;padding-left:3px;letter-spacing:.1px}
      .jbd-kpis{grid-template-columns:repeat(4,minmax(0,1fr))}
      .jbd-kpi:nth-child(1),.jbd-kpi:nth-child(2){background:linear-gradient(135deg,#1598e2,#0874c7)}
      .jbd-kpi:nth-child(3){background:linear-gradient(135deg,#e64d5b,#c72f4a)}
      .jbd-kpi:nth-child(4){background:linear-gradient(135deg,#7842bd,#602e9e)}
      .jbd-bottom-nav{display:none}
      @media(max-width:850px){.jbd-bottom-nav{display:grid!important;position:fixed;z-index:1000;left:0;right:0;bottom:0;grid-template-columns:repeat(6,minmax(0,1fr));gap:2px;padding:7px 4px calc(7px + env(safe-area-inset-bottom));background:#fff;border-top:1px solid #d9e3ed;box-shadow:0 -4px 16px #16365a18}.jbd-bottom-nav a{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;color:#243b59;text-decoration:none;font-size:10px;font-weight:800;min-width:0}.jbd-bottom-nav a span:first-child{font-size:22px;line-height:1.1}.jbd-bottom-nav a.active{color:#0877d5}.jbd-dashboard{padding-bottom:90px}}
      @media(max-width:560px){.jbd-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}}

      /* Approved JupiterBD reference: navy technology banner and white KPI cards. */
      .jbd-hero{background:linear-gradient(105deg,#08295b 0%,#073d87 58%,#075ca3 100%);border-radius:15px;min-height:110px}
      .jbd-hero:before{opacity:.65;background:radial-gradient(circle at 78% 35%,#2bc4ff88 0 3px,transparent 4px),repeating-radial-gradient(ellipse at 78% 115%,transparent 0 24px,#4bbaff44 25px 26px,transparent 27px 48px)}
      .jbd-kpi,.jbd-kpi:nth-child(1),.jbd-kpi:nth-child(2),.jbd-kpi:nth-child(3),.jbd-kpi:nth-child(4),.jbd-kpi:nth-child(5),.jbd-kpi:nth-child(6){background:#fff;color:#112b4d;border:1px solid #dce5ef}
      .jbd-kpi-label{color:#213750!important;font-size:14px}
      .jbd-kpi-value{color:#10264a!important;font-size:clamp(22px,2.5vw,30px)}
      .jbd-kpi-note{color:#46735f!important;font-size:11px}
      .jbd-kpi-icon{background:linear-gradient(145deg,#1aaff4,#0869c8);color:#fff}
      .jbd-kpi:nth-child(2) .jbd-kpi-icon{background:linear-gradient(145deg,#37c98b,#087f56)}
      .jbd-kpi:nth-child(3) .jbd-kpi-icon{background:linear-gradient(145deg,#ff7373,#d63a4c)}
      .jbd-kpi:nth-child(4) .jbd-kpi-icon{background:linear-gradient(145deg,#a15aee,#6722af)}
      /* Status icons are semantic: white card, accessible text, colored accent.
         This overrides legacy nth-child styling on all screen sizes. */
      .jbd-kpi[data-tone]{background:#fff!important;color:#162b43!important;border:1px solid #dce5ef!important;border-left:4px solid var(--tone-color)!important}
      .jbd-kpi[data-tone="blue"]{--tone-color:#1479cb;--tone-text:#124f87}
      .jbd-kpi[data-tone="green"]{--tone-color:#14865d;--tone-text:#0c6847}
      .jbd-kpi[data-tone="red"]{--tone-color:#d3404f;--tone-text:#aa2233}
      .jbd-kpi[data-tone="amber"]{--tone-color:#ca861b;--tone-text:#8c5b0c}
      .jbd-kpi[data-tone="slate"]{--tone-color:#64748b;--tone-text:#475569}
      .jbd-kpi[data-tone] .jbd-kpi-icon{background:var(--tone-color)!important;color:#fff!important}
      .jbd-kpi[data-tone] .jbd-kpi-label{color:#283b52!important}
      .jbd-kpi[data-tone] .jbd-kpi-value{color:var(--tone-text)!important}
      .jbd-kpi[data-tone] .jbd-kpi-note{color:#65758a!important}
      .jbd-panel{background:#fff}\n      .jbd-hero:has(.jbd-panel){min-height:0}\n      .jbd-hero:has(.jbd-panel) .jbd-hero-brand{width:100%;display:block}\n      .jbd-hero:has(.jbd-panel) .jbd-panel{margin:0!important;position:relative;z-index:1}
      @media(max-width:560px){.jbd-hero{min-height:90px}.jbd-kpi-label{font-size:12px}.jbd-kpi-value{font-size:21px}.jbd-kpi-note{font-size:10px}}
      /* Reference-inspired palette and spacing; preserve existing ERP shell/navigation. */
      @media(max-width:850px){
        .j-shell:has(.jbd-dashboard) .j-sidebar{display:none!important}
        .j-shell:has(.jbd-dashboard) .j-menu-toggle{display:flex!important}
        .j-shell:has(.jbd-dashboard) .j-content{padding:8px 6px 18px}
      }


      .jbd-dashboard[data-accent="blue"]{--dashboard-accent:#1689d5}
      .jbd-dashboard[data-accent="green"]{--dashboard-accent:#159c75}
      .jbd-dashboard[data-accent="purple"]{--dashboard-accent:#8857d9}
      .jbd-dashboard[data-accent="gold"]{--dashboard-accent:#d7a13d}
      .jbd-dashboard[data-accent="teal"]{--dashboard-accent:#0a9eac}
      .jbd-dashboard[data-accent="pink"]{--dashboard-accent:#d85c8b}
      .jbd-dashboard[data-accent="amber"]{--dashboard-accent:#d78b27}
      .jbd-dashboard[data-accent="gray"]{--dashboard-accent:#708199}
      /* The accent selector must visibly recolor the dashboard, not only its outlines. */
      .jbd-dashboard .jbd-hero{background:linear-gradient(110deg,color-mix(in srgb,var(--dashboard-accent,#1689d5) 76%,#10274b),var(--dashboard-accent,#1689d5))!important}
      .jbd-dashboard .jbd-panel{border-top:3px solid var(--dashboard-accent,#1689d5)}
      .jbd-dashboard .jbd-kpi{border-bottom:3px solid var(--dashboard-accent,#1689d5)}
      .jbd-dashboard .jbd-panel-head h2{border-left:3px solid var(--dashboard-accent,#1689d5);padding-left:8px}
      .jbd-dashboard .jbd-view-controls :is(button,select){accent-color:var(--dashboard-accent,#1689d5)}
      .jbd-dashboard .jbd-pill{border-color:var(--dashboard-accent,#1689d5)}
      .jbd-dashboard .jbd-kpi:focus-visible{outline:3px solid var(--dashboard-accent,#1689d5);outline-offset:2px}
      /* Dashboard-only dark mode: never change the shared ERP shell or login. */
      .jbd-dashboard[data-theme="dark"]{background:#0b1426;color:#e2e8f0}
      .jbd-dashboard[data-theme="dark"] .jbd-panel,
      .jbd-dashboard[data-theme="dark"] .jbd-finance{background:#17243a!important;border-color:#334155!important;color:#e2e8f0!important}
      /* Keep semantic KPI gradients saturated in both themes. The old dark
         selector replaced every KPI with a flat pale-looking surface. */
      .jbd-dashboard .jbd-kpi[data-tone="blue"]{background:linear-gradient(135deg,#087fc4,#07518c)}
      .jbd-dashboard .jbd-kpi[data-tone="green"]{background:linear-gradient(135deg,#168b60,#096441)}
      .jbd-dashboard .jbd-kpi[data-tone="red"]{background:linear-gradient(135deg,#d44856,#982637)}
      .jbd-dashboard .jbd-kpi[data-tone="amber"]{background:linear-gradient(135deg,#c07815,#92500b)}
      .jbd-dashboard .jbd-kpi[data-tone="slate"]{background:linear-gradient(135deg,#536982,#33465e)}
      .jbd-dashboard[data-theme="dark"] .jbd-kpi{border-color:#ffffff35;box-shadow:0 5px 18px #0005}
      .jbd-dashboard[data-theme="dark"] .jbd-kpi-label,
      .jbd-dashboard[data-theme="dark"] .jbd-kpi-value{color:#fff!important}
      .jbd-dashboard[data-theme="dark"] .jbd-kpi-note{color:#e8f4ff!important}
      .jbd-dashboard[data-theme="dark"] .jbd-panel h2{color:#e2e8f0!important}
      .jbd-dashboard[data-theme="dark"] .jbd-metrics-table{background:#17243a!important;color:#e2e8f0;border-color:#334155!important}
      .jbd-dashboard[data-theme="dark"] .jbd-metrics-table a{color:#93c5fd}
      .jbd-dashboard[data-theme="dark"] .jbd-metrics-table tr{border-color:#334155!important}
      /* Large, clearly interactive metric links with keyboard focus and touch targets. */
      .jbd-metrics-table th{padding:15px 12px;font-size:14px;font-weight:900}
      .jbd-metric-row{border-top:1px solid #dce5ef;transition:background .15s ease}
      .jbd-metric-row:hover,.jbd-metric-row:focus-within{background:#e8f4ff}
      .jbd-metric-row td{padding:0;font-size:14px;line-height:1.45}
      .jbd-metric-link{display:block;min-height:48px;padding:14px 12px;color:#164f91;text-decoration:none;font-weight:650}
      .jbd-metric-link:hover{text-decoration:underline}
      .jbd-metric-link:focus-visible{outline:3px solid var(--dashboard-accent,#1689d5);outline-offset:-3px;border-radius:4px}
      .jbd-metric-arrow{font-size:15px;font-weight:900}
      .jbd-dashboard[data-theme="dark"] .jbd-metric-row:hover,
      .jbd-dashboard[data-theme="dark"] .jbd-metric-row:focus-within{background:#253d5a}
      .jbd-dashboard[data-theme="dark"] .jbd-metric-link{color:#bfdbfe}
      @media(max-width:560px){
        .jbd-metrics-table th{padding:13px 10px;font-size:13px}
        .jbd-metric-row td{font-size:13px}
        .jbd-metric-link{padding:13px 10px;min-height:48px}
        .jbd-dashboard .jbd-kpi{min-height:112px;padding:14px}
        .jbd-dashboard .jbd-kpi-label{font-size:14px}
        .jbd-dashboard .jbd-kpi-value{font-size:25px}
        .jbd-dashboard .jbd-kpi-note{font-size:12px}
      }
      .jbd-dashboard[data-theme="dark"] .jbd-role-heading{color:#cbd5e1}

      /* Reference palette: scoped to Dashboard only; shared sidebar and shell untouched. */
      .jbd-dashboard{background:linear-gradient(145deg,#edf4ff 0%,#f3f7fd 48%,#e9f2ff 100%)!important;color:#172b4a}
      .jbd-dashboard .jbd-command-bar{background:linear-gradient(110deg,#142b61 0%,#203d82 60%,#2c326e 100%)!important;color:#fff}
      .jbd-dashboard .jbd-executive-card{border:1px solid #d7e2f3!important;box-shadow:0 4px 12px #23477c16!important}
      .jbd-dashboard .jbd-exec-purple{background:linear-gradient(135deg,#f4f0ff 0%,#fff 64%,#e9e2ff 100%)!important}
      .jbd-dashboard .jbd-exec-green{background:linear-gradient(135deg,#e9f9f0 0%,#fff 65%,#d9f4eb 100%)!important}
      .jbd-dashboard .jbd-exec-blue{background:linear-gradient(135deg,#eaf5ff 0%,#fff 64%,#dcecff 100%)!important}
      .jbd-dashboard .jbd-exec-red{background:linear-gradient(135deg,#fff0f2 0%,#fff 64%,#ffe0e8 100%)!important}
      .jbd-dashboard .jbd-mini-card{border:1px solid #dbe5f3!important;background:linear-gradient(135deg,#fff 0%,#f3f7ff 100%)!important;box-shadow:0 3px 10px #23477c12!important}
      .jbd-dashboard .jbd-panel{background:#fff;border:1px solid #dbe5f1;box-shadow:0 4px 14px #23477c12}
      @media(max-width:720px){.jbd-dashboard{padding:10px 8px 22px!important}.jbd-dashboard .jbd-command-bar{padding:12px!important}}
      /* Non-destructive dashboard preview refinement: soft sidebar-inspired canvas and compact billing client totals. */
      .jbd-dashboard:not([data-theme="dark"]){background:linear-gradient(125deg,#edf3ff 0%,#f2f0ff 56%,#f5effb 100%)!important}
      .jbd-billing-client-summary{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-top:12px;padding-top:12px;border-top:1px solid #e4e9f4}
      .jbd-billing-client-stat{display:flex;flex-direction:column;gap:4px;min-width:0;padding:10px 9px;text-align:center;text-decoration:none;color:#233b68;background:linear-gradient(140deg,#fff,#f1f4ff);border:1px solid #dce4f3;border-radius:11px;transition:box-shadow .15s,transform .15s}
      .jbd-billing-client-stat:hover,.jbd-billing-client-stat:focus-visible{box-shadow:0 5px 14px #243d7a1c;transform:translateY(-1px)}
      .jbd-billing-client-stat span{font-size:11px;font-weight:700;line-height:1.35}.jbd-billing-client-stat strong{font-size:22px;font-weight:850;font-variant-numeric:tabular-nums}
      .jbd-dashboard .jbd-network-item{background:#fff;border:1px solid #dbe4f0;border-radius:14px;box-shadow:0 2px 7px #1d38740d}
      @media(max-width:520px){.jbd-billing-client-summary{grid-template-columns:repeat(2,minmax(0,1fr))}.jbd-billing-client-stat strong{font-size:19px}}
      /* Screenshot fidelity pass: layout/typography only; all existing loader data and permission guards retained. */
      .jbd-dashboard{background:#f4f6fc!important;padding:12px 14px 30px}
      .jbd-dashboard .jbd-command-bar{background:linear-gradient(105deg,#102856 0%,#183a7a 62%,#14356e 100%);border-radius:13px;padding:16px 20px;box-shadow:0 5px 20px #172d591a}
      .jbd-dashboard .jbd-command-intro{margin:8px 3px 18px}
      .jbd-dashboard .jbd-command-intro strong{font-size:26px;letter-spacing:-.65px}
      .jbd-dashboard .jbd-executive-grid{grid-template-columns:repeat(4,minmax(0,1fr));gap:16px;margin-bottom:16px}
      .jbd-dashboard .jbd-executive-card{min-height:164px;border-radius:15px;padding:19px 20px;border:1px solid #e0e5f0;box-shadow:0 4px 14px #20345b0b;transition:transform .16s,box-shadow .16s}
      .jbd-dashboard .jbd-executive-card:hover,.jbd-dashboard .jbd-executive-card:focus-visible{transform:translateY(-2px);box-shadow:0 9px 23px #20345b1c}
      .jbd-dashboard .jbd-command-mini{grid-template-columns:repeat(6,minmax(0,1fr));gap:12px;margin-bottom:17px}
      .jbd-dashboard .jbd-mini-card{min-height:100px;border-radius:12px;padding:13px 12px;box-shadow:0 3px 11px #20345b0a}
      .jbd-dashboard .jbd-mini-card strong{font-size:clamp(20px,2vw,27px)}
      .jbd-dashboard .jbd-reference-row{grid-template-columns:minmax(0,1.8fr) minmax(0,1fr);gap:16px;margin-bottom:17px}
      .jbd-dashboard .jbd-panel{border-radius:15px;box-shadow:0 4px 16px #20345b0c}
      .jbd-dashboard .jbd-reference-chart{min-height:260px}
      .jbd-dashboard .jbd-reference-tables{gap:16px}
      .jbd-dashboard .jbd-operations-panels{gap:12px}
      @media(max-width:1350px){.jbd-dashboard .jbd-command-mini{grid-template-columns:repeat(3,minmax(0,1fr))}}
      @media(max-width:1100px){.jbd-dashboard .jbd-executive-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.jbd-dashboard .jbd-reference-row{grid-template-columns:1fr}}
      @media(max-width:650px){.jbd-dashboard{padding:8px 6px 24px}.jbd-dashboard .jbd-command-mini{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.jbd-dashboard .jbd-executive-grid{gap:9px}.jbd-dashboard .jbd-executive-card{min-height:135px;padding:12px}.jbd-dashboard .jbd-command-intro strong{font-size:21px}}
      /* Premium SaaS dashboard polish: presentation-only, retain all data and permissions. */
      .jbd-dashboard{max-width:1600px;margin:0 auto}
      .jbd-dashboard .jbd-panel{border:1px solid #d9e5f1;border-top:3px solid var(--dashboard-accent,#1689d5);border-radius:17px;padding:18px;box-shadow:0 6px 24px rgba(16,45,84,.065)}
      .jbd-dashboard .jbd-panel-head{margin-bottom:16px;gap:12px}
      .jbd-dashboard .jbd-panel-head h2{font-size:clamp(16px,1.55vw,20px);line-height:1.35;letter-spacing:-.25px}
      .jbd-dashboard .jbd-finance-grid{gap:12px}
      .jbd-dashboard .jbd-finance{min-height:112px;padding:16px;gap:12px;border-radius:15px;border:1px solid #dce6f2;box-shadow:0 2px 8px rgba(20,45,75,.04);transition:transform .16s ease,box-shadow .16s ease,border-color .16s ease}
      .jbd-dashboard .jbd-finance:hover,.jbd-dashboard .jbd-finance:focus-visible{transform:translateY(-2px);border-color:var(--dashboard-accent,#1689d5);box-shadow:0 7px 20px rgba(20,45,75,.12);outline-offset:2px}
      .jbd-dashboard .jbd-fin-icon{width:48px;height:48px;flex-basis:48px;font-size:23px;border-radius:14px}
      .jbd-dashboard .jbd-fin-label{font-size:14px;font-weight:850;color:#29435f;line-height:1.4}
      .jbd-dashboard .jbd-fin-value{font-size:clamp(22px,2vw,27px);font-weight:950;line-height:1.25;color:#102d54}
      .jbd-dashboard .jbd-fin-note{font-size:12px;line-height:1.45;color:#64748b}
      .jbd-dashboard .jbd-kpis{gap:12px}
      .jbd-dashboard .jbd-kpi{min-height:112px;padding:15px;border-radius:15px;box-shadow:0 3px 12px rgba(20,45,75,.055);transition:transform .16s ease,box-shadow .16s ease}
      .jbd-dashboard .jbd-kpi:hover,.jbd-dashboard .jbd-kpi:focus-visible{transform:translateY(-2px);box-shadow:0 8px 20px rgba(20,45,75,.13)}
      .jbd-dashboard .jbd-network-item{border-radius:13px;padding:13px}
      .jbd-dashboard .jbd-network-title{font-size:13px}
      .jbd-dashboard .jbd-network-count{font-size:26px}
      .jbd-dashboard[data-theme="dark"] .jbd-finance,.jbd-dashboard[data-theme="dark"] .jbd-kpi,.jbd-dashboard[data-theme="dark"] .jbd-network-item{background:#203550;color:#e2e8f0;border-color:#41648d}
      .jbd-dashboard[data-theme="dark"] .jbd-fin-label,.jbd-dashboard[data-theme="dark"] .jbd-fin-value,.jbd-dashboard[data-theme="dark"] .jbd-network-title,.jbd-dashboard[data-theme="dark"] .jbd-network-count{color:#e2e8f0}
      .jbd-dashboard[data-theme="dark"] .jbd-fin-note{color:#b9c9db}
      @media(max-width:850px){.jbd-dashboard .jbd-panel{padding:13px}.jbd-dashboard .jbd-finance-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}.jbd-dashboard .jbd-finance{min-height:108px;padding:12px;align-items:flex-start}.jbd-dashboard .jbd-fin-icon{width:40px;height:40px;flex-basis:40px;font-size:20px}.jbd-dashboard .jbd-fin-label{font-size:12px}.jbd-dashboard .jbd-fin-value{font-size:21px}.jbd-dashboard .jbd-fin-note{font-size:11px}.jbd-dashboard .jbd-kpi{min-height:102px;padding:12px}}
      @media(max-width:480px){.jbd-dashboard .jbd-finance{gap:8px;padding:10px;min-height:114px}.jbd-dashboard .jbd-fin-icon{width:34px;height:34px;flex-basis:34px;font-size:17px}.jbd-dashboard .jbd-fin-label{font-size:12px}.jbd-dashboard .jbd-fin-value{font-size:20px}.jbd-dashboard .jbd-fin-note{font-size:10px}.jbd-dashboard .jbd-panel-head h2{font-size:16px}.jbd-dashboard .jbd-kpi{min-height:104px}}
      /* Mobile readability: larger, heavier metric rows and tap targets. */
      .jbd-metrics-table table{font-size:15px!important;line-height:1.5}
      .jbd-metrics-table th{font-size:14px;font-weight:850!important;letter-spacing:.1px}
      .jbd-metrics-table td{font-size:14px;font-weight:550}
      .jbd-metrics-table td:first-child{font-weight:750}
      .jbd-metrics-table td:nth-child(2){font-size:16px;font-weight:900!important;font-variant-numeric:tabular-nums}
      .jbd-metrics-table td a{text-decoration:none;font-weight:750}
      .jbd-metrics-table tr{height:48px}
      .jbd-dashboard .jbd-view-controls button,.jbd-dashboard .jbd-view-controls select{font-size:14px!important;font-weight:750!important;min-height:40px}
      @media(max-width:560px){
        .jbd-metrics-table table{font-size:14px!important;min-width:440px}
        .jbd-metrics-table th{font-size:14px}
        .jbd-metrics-table td{font-size:13px}
        .jbd-metrics-table td:first-child{font-size:14px}
        .jbd-metrics-table td:nth-child(2){font-size:16px}
        .jbd-metrics-table tr{height:50px}
        .jbd-dashboard .jbd-view-controls button,.jbd-dashboard .jbd-view-controls select{min-height:42px;font-size:14px!important}
        .jbd-kpi-label{font-size:14px!important}
        .jbd-kpi-value{font-size:24px!important}
        .jbd-kpi-note{font-size:12px!important}
      }

      /* JupiterBD approved navy/white palette: scoped to dashboard presentation only. */
      .jbd-dashboard{background:#f2f6fc;color:#152d4c}
      .jbd-dashboard .jbd-hero{background:linear-gradient(110deg,#071f49,#103c77 65%,#075b9b)!important;color:#fff}
      .jbd-dashboard .jbd-panel{background:#fff;border-color:#dce6f1;border-top-color:#1478bd;box-shadow:0 5px 20px rgba(10,39,80,.065)}
      .jbd-dashboard .jbd-panel-head h2{color:#102b4e;border-left-color:#1478bd}
      .jbd-dashboard .jbd-pill{background:#eaf3fd;color:#17528a;border-color:#cfe2f5}
      .jbd-dashboard .jbd-finance,.jbd-dashboard .jbd-kpi,.jbd-dashboard .jbd-network-item{background:#fff;color:#152d4c;border-color:#dce6f1}
      .jbd-dashboard .jbd-fin-label,.jbd-dashboard .jbd-kpi-label,.jbd-dashboard .jbd-network-title{color:#263e59!important}
      .jbd-dashboard .jbd-fin-value,.jbd-dashboard .jbd-kpi-value,.jbd-dashboard .jbd-network-count{color:#102b4e!important}
      .jbd-dashboard .jbd-fin-note,.jbd-dashboard .jbd-kpi-note{color:#60758c!important}
      .jbd-dashboard .jbd-finance:nth-child(8n+1) .jbd-fin-icon{background:#e7f2ff;color:#086dc2}
      .jbd-dashboard .jbd-finance:nth-child(8n+2) .jbd-fin-icon{background:#e5f8ef;color:#138558}
      .jbd-dashboard .jbd-finance:nth-child(8n+3) .jbd-fin-icon{background:#fff0eb;color:#d8583c}
      .jbd-dashboard .jbd-finance:nth-child(8n+4) .jbd-fin-icon{background:#f2eafd;color:#8145c0}
      .jbd-dashboard .jbd-finance:nth-child(8n+5) .jbd-fin-icon{background:#fff3de;color:#b87b12}
      .jbd-dashboard .jbd-finance:nth-child(8n+6) .jbd-fin-icon{background:#e6f4fc;color:#0b7dba}
      .jbd-dashboard .jbd-finance:nth-child(8n+7) .jbd-fin-icon{background:#e4f8f5;color:#0d8d83}
      .jbd-dashboard .jbd-finance:nth-child(8n+8) .jbd-fin-icon{background:#edf1f8;color:#566b89}
      .jbd-dashboard[data-theme="dark"]{background:#0d1727;color:#e5edf8}
      .jbd-dashboard[data-theme="dark"] .jbd-panel{background:#17263d;border-color:#36516e;border-top-color:#54a8ef}
      .jbd-dashboard[data-theme="dark"] .jbd-panel-head h2,.jbd-dashboard[data-theme="dark"] .jbd-fin-label,.jbd-dashboard[data-theme="dark"] .jbd-fin-value,.jbd-dashboard[data-theme="dark"] .jbd-kpi-label,.jbd-dashboard[data-theme="dark"] .jbd-kpi-value,.jbd-dashboard[data-theme="dark"] .jbd-network-title,.jbd-dashboard[data-theme="dark"] .jbd-network-count{color:#f0f6ff!important}
      .jbd-dashboard[data-theme="dark"] .jbd-finance,.jbd-dashboard[data-theme="dark"] .jbd-kpi,.jbd-dashboard[data-theme="dark"] .jbd-network-item{background:#203550;color:#f0f6ff;border-color:#41648d}
      .jbd-dashboard[data-theme="dark"] .jbd-fin-note,.jbd-dashboard[data-theme="dark"] .jbd-kpi-note{color:#b8cbe0!important}
      .jbd-dashboard[data-theme="dark"] .jbd-pill{background:#25466c;color:#e6f3ff;border-color:#466a92}
      /* Reference command-center composition, scoped to dashboard only. */
      .jbd-command-bar{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px 18px;margin-bottom:13px;border-radius:15px;color:#fff;background:linear-gradient(110deg,#071d49,#132e6a 60%,#54237e);box-shadow:0 8px 24px #091b4430}
      .jbd-command-brand{display:flex;align-items:center;gap:12px;min-width:0}.jbd-command-mark{font-size:32px;color:#34c4ff}.jbd-command-brand strong{display:block;font-size:21px;line-height:1.25}.jbd-command-brand strong span{color:#28baff}.jbd-command-brand small{display:block;color:#d2e7ff;font-size:11px}
      .jbd-command-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}.jbd-command-actions a{display:inline-flex;align-items:center;justify-content:center;text-decoration:none;border-radius:10px;padding:10px 12px;font-size:12px;font-weight:850;white-space:nowrap}
      .jbd-router-live{color:#bfffe6;background:#075946;border:1px solid #16be8c}.jbd-action-blue{color:#fff;background:#087cf2}.jbd-action-white{color:#132b50;background:#fff}
      .jbd-command-intro{display:flex;flex-direction:column;gap:3px;margin:5px 4px 14px}.jbd-command-intro strong{font-size:24px;letter-spacing:-.5px;color:#0d2851}.jbd-command-intro span{font-size:13px;color:#5d718a}
      .jbd-executive-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-bottom:12px}
      .jbd-executive-card{position:relative;display:flex;flex-direction:column;gap:9px;min-width:0;min-height:156px;padding:18px;border-radius:16px;border:1px solid #dce6f2;background:#fff;text-decoration:none;color:#10284d;box-shadow:0 6px 20px #12395b12;overflow:hidden}
      .jbd-executive-card:after{content:"";position:absolute;right:-25px;bottom:-40px;width:125px;height:125px;border-radius:50%;background:var(--exec-soft);opacity:.75}
      .jbd-exec-purple{--exec-soft:#e7ddff;border-top:4px solid #7545d8}.jbd-exec-green{--exec-soft:#d8f8e8;border-top:4px solid #17a86b}.jbd-exec-blue{--exec-soft:#dceeff;border-top:4px solid #188af4}.jbd-exec-red{--exec-soft:#ffe0e9;border-top:4px solid #e44766}
      .jbd-exec-label{font-size:14px;font-weight:850;z-index:1}.jbd-executive-card strong{font-size:clamp(23px,2.6vw,37px);line-height:1.2;z-index:1}.jbd-executive-card small{font-size:12px;color:#60718b;z-index:1}
      .jbd-command-mini{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px;margin-bottom:14px}.jbd-mini-card{display:flex;flex-direction:column;gap:8px;padding:15px 13px;border-radius:13px;background:#fff;border:1px solid #dce6f2;border-left:4px solid #1689d5;color:#142e52;text-decoration:none;box-shadow:0 4px 14px #12395b0c}.jbd-mini-card:nth-child(2){border-left-color:#ed9b25}.jbd-mini-card:nth-child(3){border-left-color:#64748b}.jbd-mini-card:nth-child(4){border-left-color:#e44766}.jbd-mini-card:nth-child(5){border-left-color:#15a59c}.jbd-mini-card span{font-size:12px;font-weight:750}.jbd-mini-card strong{font-size:27px}
      .jbd-reference-row{display:grid;grid-template-columns:1.2fr 1fr;gap:12px;margin-bottom:14px}.jbd-reference-chart{min-height:210px}.jbd-reference-note{font-size:12px;line-height:1.5;color:#718096}.jbd-progress-label{display:flex;justify-content:space-between;font-size:13px;margin:13px 0 8px}.jbd-progress-track{height:18px;background:#e1eaf5;border-radius:10px;overflow:hidden}.jbd-progress-track span{display:block;height:100%;background:linear-gradient(90deg,#197df0,#22b0ff);border-radius:10px}.jbd-health-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}.jbd-health-grid div{padding:14px 10px;background:#f1f6fd;border-radius:12px;display:flex;flex-direction:column;gap:8px}.jbd-health-grid span{font-size:12px}.jbd-health-grid strong{font-size:21px}
      .jbd-dashboard[data-theme="dark"] .jbd-command-intro strong,.jbd-dashboard[data-theme="dark"] .jbd-executive-card,.jbd-dashboard[data-theme="dark"] .jbd-mini-card{color:#f0f6ff}.jbd-dashboard[data-theme="dark"] .jbd-executive-card,.jbd-dashboard[data-theme="dark"] .jbd-mini-card{background:#203550;border-color:#41648d}.jbd-dashboard[data-theme="dark"] .jbd-health-grid div{background:#263e5e}.jbd-dashboard[data-theme="dark"] .jbd-command-intro span,.jbd-dashboard[data-theme="dark"] .jbd-reference-note,.jbd-dashboard[data-theme="dark"] .jbd-executive-card small{color:#bed0e6}
      @media(max-width:1100px){.jbd-executive-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.jbd-command-mini{grid-template-columns:repeat(3,minmax(0,1fr))}}
      @media(max-width:750px){.jbd-command-bar{align-items:flex-start;flex-direction:column;padding:13px}.jbd-command-brand strong{font-size:18px}.jbd-command-actions{width:100%}.jbd-command-actions a{font-size:11px;padding:9px}.jbd-command-intro strong{font-size:20px}.jbd-reference-row{grid-template-columns:1fr}.jbd-command-mini{grid-template-columns:repeat(2,minmax(0,1fr))}.jbd-executive-card{min-height:135px;padding:13px}.jbd-executive-card strong{font-size:24px}.jbd-health-grid{grid-template-columns:repeat(3,minmax(0,1fr))}}
      @media(max-width:400px){.jbd-exec-label{font-size:12px}.jbd-executive-card small{font-size:10px}.jbd-health-grid strong{font-size:16px}}
      .jbd-operations-panels{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px}
      .jbd-ops-panel{min-width:0;display:flex;flex-direction:column;gap:10px;padding:14px 12px;border:1px solid #dbe6f4;border-radius:14px;background:linear-gradient(150deg,#fff,#f4f8ff);box-shadow:0 3px 12px #163c6310}
      .jbd-ops-heading{display:flex;align-items:center;gap:9px;min-height:53px;font-size:13px;line-height:1.35;color:#10284b}.jbd-ops-heading>span{display:grid;place-items:center;flex-shrink:0;width:38px;height:38px;border-radius:11px;background:#e7e9ff;color:#4f42c6;font-size:23px}.jbd-ops-panel:nth-child(2) .jbd-ops-heading>span{background:#dcf8f5;color:#008d89}.jbd-ops-panel:nth-child(3) .jbd-ops-heading>span{background:#eee5ff;color:#7b3dce}.jbd-ops-panel:nth-child(4) .jbd-ops-heading>span{background:#fff0df;color:#df7a1b}.jbd-ops-panel:nth-child(5) .jbd-ops-heading>span{background:#dff8e7;color:#15904d}
      .jbd-ops-item{display:flex;align-items:center;justify-content:space-between;gap:7px;padding:11px 9px;border-radius:9px;background:#eef3fb;text-decoration:none;color:#17335c;font-size:12px;line-height:1.4}.jbd-ops-item:nth-of-type(even){background:#f5eafa}.jbd-ops-item b{color:#076cc4;text-align:right;white-space:nowrap}.jbd-ops-panel small{margin-top:auto;color:#65758b;font-size:11px;line-height:1.45}
      .jbd-dashboard[data-theme="dark"] .jbd-ops-panel{background:#203550;border-color:#41648d}.jbd-dashboard[data-theme="dark"] .jbd-ops-heading{color:#f0f6ff}.jbd-dashboard[data-theme="dark"] .jbd-ops-item{background:#294566;color:#e9f4ff}.jbd-dashboard[data-theme="dark"] .jbd-ops-panel small{color:#b8cbe0}
      @media(max-width:1300px){.jbd-operations-panels{grid-template-columns:repeat(3,minmax(0,1fr))}}@media(max-width:800px){.jbd-operations-panels{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:430px){.jbd-operations-panels{grid-template-columns:1fr}.jbd-ops-panel{gap:7px}.jbd-ops-heading{min-height:38px}}
      .jbd-status-pending{min-width:0;max-width:100%;font-size:13px}
      .jbd-status-pending summary{cursor:pointer;padding-block:8px;color:inherit}
      .jbd-status-pending .jbd-reference-table-scroll{max-height:18rem;overflow:auto}
      .jbd-status-pending table{min-width:380px}
      .jbd-status-pending td{overflow-wrap:anywhere}
      @container client-status (max-width:500px){
        .jbd-status-pending summary{min-height:44px;line-height:28px}
        .jbd-status-pending table{display:block;min-width:0}
        .jbd-status-pending thead{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}
        .jbd-status-pending tbody{display:grid;gap:8px}
        .jbd-status-pending tr{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}
        .jbd-status-pending td{white-space:normal;padding:5px;min-width:0}
        .jbd-status-pending td::before{content:attr(data-caption);display:block;font-weight:700}
        .jbd-status-pending td:last-child{grid-column:1/-1}
      }
      .jbd-pending-actions{display:flex;flex-wrap:wrap;gap:5px}
      .jbd-reference-tables{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:14px 0}.jbd-reference-tables .jbd-panel{min-width:0;min-height:160px}.jbd-reference-table-scroll{max-width:100%;overflow-x:auto}.jbd-reference-tables .jbd-table{min-width:360px}.jbd-ledger-link{display:inline-flex;padding:11px 15px;border-radius:10px;background:#e8f1ff;color:#075ab7;font-weight:800;text-decoration:none;font-size:13px}.jbd-dashboard[data-theme="dark"] .jbd-ledger-link{background:#294c77;color:#e6f4ff}@media(max-width:850px){.jbd-reference-tables{grid-template-columns:1fr}}
      .jbd-chart-legend{display:flex;gap:16px;color:#47749e;font-size:12px;font-weight:800;margin:8px 0}.jbd-chart-legend span:first-child{color:#247ee7}.jbd-chart-legend span:nth-child(2){color:#ef9d34}
      .jbd-billing-bars{height:154px;display:grid;grid-template-columns:repeat(6,minmax(0,1fr));align-items:end;gap:12px;border-bottom:1px solid #cddbed;margin:10px 0 20px}.jbd-billing-month{display:flex;flex-direction:column;align-items:center;gap:6px;height:100%;min-width:0}.jbd-billing-columns{display:flex;align-items:flex-end;justify-content:center;gap:4px;width:100%;height:calc(100% - 24px)}.jbd-billing-columns div{width:34%;min-height:2px;background:#2385ed;border-radius:5px 5px 0 0}.jbd-billing-columns div:nth-child(2){background:#eea13d}.jbd-billing-month>span{font-size:11px;color:#6c7d92}
      .jbd-zone-bars{display:grid;gap:9px;margin:12px 0}.jbd-zone-row>div:first-child{display:flex;justify-content:space-between;gap:8px;font-size:12px;margin-bottom:4px}.jbd-zone-row strong{font-size:11px}.jbd-zone-track{height:9px;background:#e1eaf5;border-radius:10px;overflow:hidden}.jbd-zone-track span{display:block;height:100%;background:linear-gradient(90deg,#2e80ea,#6e55d9);border-radius:10px}
      @media(max-width:750px){.jbd-command-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.jbd-command-actions a{min-width:0;justify-content:center;text-align:center;white-space:normal;min-height:38px}.jbd-operations-panels{grid-template-columns:1fr!important}.jbd-reference-tables{grid-template-columns:1fr}.jbd-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}.jbd-finance-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.jbd-billing-bars{gap:5px}}@media(max-width:420px){.jbd-executive-card{min-height:118px}.jbd-executive-card strong{font-size:21px}.jbd-mini-card strong{font-size:22px}}
      .jbd-operations-panels{grid-template-columns:repeat(3,minmax(0,1fr))}.jbd-ops-panel{border-radius:16px;background:#fff;border:1px solid #e2e8f0e6;padding:20px;box-shadow:0 2px 8px #17395b0c;transition:box-shadow .2s ease}.jbd-ops-panel:hover{box-shadow:0 8px 24px #17395b20}.jbd-command-mini{grid-template-columns:repeat(6,minmax(0,1fr))}@media(max-width:1150px){.jbd-command-mini{grid-template-columns:repeat(3,minmax(0,1fr))}.jbd-operations-panels{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:750px){.jbd-command-mini,.jbd-operations-panels{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:480px){.jbd-operations-panels{grid-template-columns:1fr}}
      .jbd-finance-details>.jbd-panel{margin:0;border:0;box-shadow:none}.jbd-finance-details .jbd-finance-grid{grid-template-columns:repeat(4,minmax(0,1fr))}@media(max-width:750px){.jbd-finance-details .jbd-finance-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.jbd-finance-details .jbd-finance{min-width:0}}@media(max-width:420px){.jbd-dashboard .jbd-command-mini{grid-template-columns:repeat(2,minmax(0,1fr))}.jbd-dashboard .jbd-mini-card{min-width:0;padding:13px 11px}.jbd-dashboard .jbd-mini-card strong{font-size:21px}}
      .jbd-legacy-details{margin:12px 0;border:1px solid #dce5ef;border-radius:13px;background:#fff;overflow:hidden}.jbd-legacy-details>summary{cursor:pointer;list-style:none;display:flex;justify-content:space-between;gap:12px;align-items:center;padding:15px 17px;font-weight:800;color:#14365d}.jbd-legacy-details>summary::-webkit-details-marker{display:none}.jbd-legacy-details>summary span{font-size:12px;color:#527293;font-weight:600}.jbd-legacy-details[open]>summary{border-bottom:1px solid #dce5ef}.jbd-legacy-details>.jbd-kpis,.jbd-legacy-details>.jbd-metrics-table{margin:12px}.jbd-dashboard[data-theme="dark"] .jbd-legacy-details{background:#203550;border-color:#41648d}.jbd-dashboard[data-theme="dark"] .jbd-legacy-details>summary{color:#f0f6ff}
      .jbd-zone-rate { display:grid; grid-template-columns:minmax(50px,1fr) 1.2fr 40px; align-items:center; gap:5px; margin:6px 0; font-size:12px }
      .jbd-zone-rate span { overflow-wrap:anywhere }
      .jbd-dashboard progress { width:100%; height:8px; accent-color:#217bdb; position:relative; z-index:1 }
      .jbd-zone-rate b { text-align:right }
      .jbd-optical-link { display:grid; gap:3px; padding:7px; margin-top:8px; background:#fff0f0; color:#862d35; border-radius:8px; font-size:12px }
      .jbd-latency-row { display:flex; justify-content:space-between; gap:4px; border-bottom:1px solid #97aaca40; padding:3px 0; font-size:12px }
      .jbd-latency-row + a { display:inline-block; margin-top:5px; font-size:12px }
      .jbd-dashboard .jbd-billing-columns div { min-height:0 }
      .jbd-exec-icon { position:absolute; top:10px; left:10px; width:39px; height:39px; border-radius:10px;
        display:grid; place-items:center; font:700 23px/1 Arial,sans-serif; background:var(--exec-soft); color:var(--icon-color) }
      .jbd-exec-purple { --icon-color:#6a37c5 } .jbd-exec-green { --icon-color:#208041 }
      .jbd-exec-blue { --icon-color:#0878cf } .jbd-exec-red { --icon-color:#c22d4d }
      .jbd-dashboard .jbd-executive-card:after { width:72%; height:52%; bottom:-27%; transform:rotate(-13deg); border-radius:65% 35% 0 0 }
      .jbd-dashboard .jbd-executive-card .jbd-exec-label,.jbd-dashboard .jbd-executive-card>strong { padding-left:47px }
      .jbd-mini-card { position:relative }
      .jbd-mini-card:before { content:""; position:absolute; inset:8px auto 8px 5px; width:4px; border-radius:3px; background:var(--mini-accent) }
      .jbd-billing-columns { background:repeating-linear-gradient(to top,transparent 0 calc(25% - 1px),#9caec42f calc(25% - 1px) 25%) }
      .jbd-billing-columns div { position:relative; background:linear-gradient(#388bea,#0654bb) }
      .jbd-billing-columns div:nth-child(2) { background:linear-gradient(#ffc164,#eb8b1f) }
      .jbd-billing-columns em { position:absolute; inset:3px 0 auto; text-align:center; font-weight:700; line-height:1.2; font-style:normal; font-size:10px; color:#102a46 }
      .jbd-billing-columns div:first-child em { color:#fff }
      @media(max-width:650px) {
        .jbd-dashboard .jbd-exec-icon { width:24px; height:24px; font-size:16px; top:10px; left:8px }
        .jbd-dashboard .jbd-executive-card .jbd-exec-label { padding-left:24px }
        .jbd-dashboard .jbd-executive-card>strong { padding-left:0; overflow-wrap:anywhere }
        .jbd-dashboard .jbd-mini-card { padding-left:15px }
        .jbd-dashboard .jbd-reference-chart { min-height:0 }
      }
      .jbd-card-settings { box-sizing:border-box; width:min(900px,94vw); max-height:82vh; overflow:auto; padding:16px; border:1px solid #b8cbdf; border-radius:12px; background:Canvas; color:CanvasText; box-shadow:0 12px 40px #17345540 }
      .jbd-card-settings::backdrop { background:#16283f59 }
      .jbd-manage-cards { margin-top:auto; padding:4px 8px; border:0; border-radius:8px; background:#e9f2fd; color:#174d86; cursor:pointer }
      .jbd-reference-chart:only-child { grid-column:1/-1 }
      @media(min-width:1101px) {
        .j-shell:has(.jbd-dashboard) .j-content { padding:0 }
        .jbd-dashboard { padding:5px 10px 24px }
        .jbd-dashboard .jbd-command-bar { padding:5px 10px; margin-bottom:2px; gap:6px }
        .jbd-dashboard .jbd-command-brand { gap:9px }
        .jbd-dashboard .jbd-command-brand strong { font-size:18px }
        .jbd-dashboard .jbd-command-actions { gap:5px }
        .jbd-dashboard .jbd-command-actions a { padding:5px 8px; font-size:11px; line-height:1.3 }
        .jbd-dashboard .jbd-panel-head h2 { font-size:16px; line-height:1.2 }
        .jbd-dashboard .jbd-reference-chart,.jbd-dashboard .jbd-mini-card,.jbd-dashboard .jbd-executive-card { line-height:1.25 }
        .jbd-dashboard .jbd-reference-chart small { font-size:11px }
        .jbd-dashboard .jbd-latency-row { padding:2px 0; line-height:1.25 }
        .jbd-dashboard .jbd-executive-card small { margin-top:auto }
        .jbd-dashboard .jbd-ops-panel small { font-size:10px }
        .jbd-dashboard .jbd-ops-item { line-height:1.25 }
        .jbd-dashboard .jbd-reference-tables .jbd-table { font-size:11px }
        .jbd-dashboard .jbd-command-intro { margin:4px 2px 7px }
        .jbd-dashboard .jbd-executive-grid, .jbd-dashboard .jbd-command-mini,
        .jbd-dashboard .jbd-reference-row, .jbd-dashboard .jbd-operations-panels { gap:7px; margin-bottom:8px }
        .jbd-dashboard .jbd-executive-card { min-height:104px; gap:4px; padding:10px 12px }
        .jbd-dashboard .jbd-executive-card strong { font-size:clamp(21px,2.1vw,32px) }
        .jbd-dashboard .jbd-command-mini, .jbd-dashboard .jbd-operations-panels { grid-template-columns:repeat(6,minmax(0,1fr)) }
        .jbd-dashboard .jbd-mini-card { min-height:64px; gap:2px; padding:6px 7px 6px 14px; min-width:0 }
        .jbd-dashboard .jbd-mini-card span, .jbd-dashboard .jbd-mini-card small { font-size:11px }
        .jbd-dashboard .jbd-mini-card strong { font-size:20px }
        .jbd-dashboard .jbd-reference-row { grid-template-columns:minmax(0,1.45fr) minmax(0,.75fr) minmax(0,1.15fr) }
        .jbd-dashboard .jbd-reference-chart { min-height:0; padding:10px }
        .jbd-dashboard .jbd-billing-bars { height:112px; gap:5px; margin:5px 0 }
        .jbd-dashboard .jbd-ops-row { padding:9px }
        .jbd-dashboard .jbd-ops-panel { padding:7px; gap:5px }
        .jbd-dashboard .jbd-ops-heading { gap:4px; font-size:12px; min-height:37px; overflow-wrap:anywhere }
        .jbd-dashboard .jbd-ops-heading>span { width:24px; height:26px; font-size:16px }
        .jbd-dashboard .jbd-ops-item { padding:5px; font-size:11px; gap:2px; flex-wrap:wrap }
        .jbd-dashboard .jbd-ops-item b { white-space:normal }
        .jbd-dashboard .jbd-reference-tables { margin:8px 0; gap:7px }
        .jbd-dashboard .jbd-reference-tables .jbd-panel { min-height:0; padding:8px }
        .jbd-dashboard .jbd-reference-tables .jbd-table th, .jbd-dashboard .jbd-reference-tables .jbd-table td { padding:4px }
        .jbd-dashboard .jbd-panel-head { margin-bottom:5px }
      }
      /* Desktop typography: reuse published settings without changing mobile layout or stored preferences. */
      @media(min-width:1024px){
        .j-shell[data-theme] .jbd-dashboard.jbd-overview{font-family:var(--erp-font,system-ui),sans-serif;font-size:var(--erp-body-size,14px);font-weight:var(--erp-body-weight,400)}
        .j-shell[data-theme] .jbd-dashboard.jbd-overview .jbd-command-intro strong,.j-shell[data-theme] .jbd-dashboard.jbd-overview .jbd-panel-head h2{font-size:var(--erp-heading-size,22px);font-weight:var(--erp-heading-weight,700);overflow-wrap:anywhere}
        .j-shell[data-theme] .jbd-dashboard.jbd-overview :is(.jbd-exec-label,.jbd-kpi-label,.jbd-fin-label,.jbd-network-title,.jbd-billing-client-stat span,.jbd-mini-card span,.jbd-ops-heading,.jbd-ops-item){font-size:var(--erp-body-size,14px);font-weight:var(--erp-body-weight,400);line-height:1.45;overflow-wrap:anywhere}
        .j-shell[data-theme] .jbd-dashboard.jbd-overview :is(.jbd-executive-card strong,.jbd-kpi-value,.jbd-fin-value,.jbd-network-count,.jbd-mini-card strong,.jbd-billing-client-stat strong){font-size:var(--erp-cardNumber-size,28px);font-weight:var(--erp-cardNumber-weight,700);white-space:normal;overflow-wrap:anywhere;line-height:1.25}
        .j-shell[data-theme] .jbd-dashboard.jbd-overview :is(.jbd-kpi-note,.jbd-fin-note,.jbd-executive-card small,.jbd-mini-card small,.jbd-ops-panel small){font-size:calc(var(--erp-body-size,14px) - 1px);font-weight:var(--erp-body-weight,400);line-height:1.45;overflow-wrap:anywhere}
        .j-shell[data-theme] .jbd-dashboard.jbd-overview .jbd-reference-tables .jbd-table,.j-shell[data-theme] .jbd-dashboard.jbd-overview .jbd-reference-tables .jbd-table :is(th,td){font-size:var(--erp-table-size,13px);line-height:1.45}
        .j-shell[data-theme] .jbd-dashboard.jbd-overview .jbd-reference-tables .jbd-table td{font-weight:var(--erp-table-weight,400)}
      }
    `}</style>
    <style>{workspaceStyles}</style>
    <style>{`
      .jbd-dashboard.jbd-overview .jbd-summary-grid .jbd-finance[data-brand-hero="true"]>span:last-child>*{color:inherit!important}
      .jbd-dashboard .jbd-finance progress{display:block;width:100%;height:5px;accent-color:currentColor}
      .jbd-dashboard .jbd-summary-pair:has(#outstanding)>.insight-panel{display:flex;flex-direction:column;justify-content:center;gap:12px}
      .jbd-dashboard .jbd-summary-pair:has(#outstanding) progress{width:100%;accent-color:var(--dashboard-accent)}
      .jbd-dashboard .jbd-reference-row>:only-child{grid-column:1/-1}
      .jbd-dashboard .jbd-work-count{display:grid;grid-template-columns:auto 1fr;align-content:center;column-gap:10px}
      .jbd-dashboard .jbd-work-count svg{grid-row:1/4;align-self:center;color:var(--dashboard-accent)}
      .jbd-dashboard .jbd-command-mini .jbd-mini-card>span{display:flex;gap:8px;align-items:center}
      .jbd-dashboard .jbd-command-mini svg{flex:none}
      @media(min-width:851px){
        .jbd-dashboard.jbd-overview :is(.jbd-command-mini,.jbd-executive-grid,.jbd-operations-panels){grid-template-columns:repeat(4,minmax(0,1fr))}
        .jbd-dashboard.jbd-overview .jbd-executive-grid:has(>:nth-child(2):last-child){grid-template-columns:repeat(2,minmax(0,1fr))}
        .jbd-dashboard.jbd-overview .jbd-executive-grid>:only-child{grid-column:1/-1}
        .jbd-dashboard.jbd-overview .jbd-operations-panels:has(>:nth-child(6):last-child)>:nth-last-child(-n+2){grid-column:span 2}
        .jbd-dashboard .jbd-summary-grid .jbd-finance{align-self:stretch}
      }
      .jbd-dashboard .jbd-summary-grid,.jbd-dashboard .jbd-summary-pair,.jbd-dashboard .jbd-ticket-counts{display:grid;gap:12px;margin-bottom:12px;min-width:0}
      .jbd-dashboard .jbd-summary-grid{grid-template-columns:repeat(4,minmax(0,1fr))}
      .jbd-dashboard .jbd-summary-pair{grid-template-columns:repeat(2,minmax(0,1fr))}
      .jbd-dashboard .jbd-summary-pair>:only-child{grid-column:1/-1}
      .jbd-dashboard :is(.jbd-summary-grid,.jbd-summary-pair,.jbd-ticket-counts)>*{min-width:0;margin:0;overflow-wrap:anywhere}
      .jbd-summary-grid .jbd-finance>span:last-child{min-width:0}
      .jbd-summary-pair .jbd-reference-table-scroll{max-height:22rem;overflow:auto}
      .jbd-summary-bars{display:grid;gap:6px;padding:0;list-style:none}
      .jbd-summary-bars li{display:grid;align-items:center;grid-template-columns:minmax(0,38%) minmax(0,1fr) auto;gap:8px}
      .jbd-summary-bars span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .jbd-summary-bars i{height:.6em;border-radius:1em;background:var(--dash-card-accent,var(--ws-sky,currentColor))}
      @media(max-width:900px){
        .jbd-dashboard .jbd-summary-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
        .jbd-dashboard .jbd-summary-pair{grid-template-columns:minmax(0,1fr)}
      }
      @media(max-width:560px){
        .jbd-dashboard .jbd-summary-grid{gap:8px}
        .jbd-dashboard .jbd-summary-grid :is(.jbd-finance,.jbd-kpi){flex-direction:column;align-items:flex-start;padding:10px;gap:6px}
        .jbd-dashboard .jbd-summary-grid :is(.jbd-fin-value,.jbd-kpi-value){overflow-wrap:anywhere;white-space:normal}
        .jbd-dashboard .jbd-problem-grid{grid-template-columns:minmax(0,1fr)}
      }
      .jbd-dashboard.jbd-overview .jbd-summary-grid .jbd-finance:not([data-card-color]):not([data-brand-hero="true"]){position:relative;display:flex;flex-direction:row-reverse;align-items:flex-start;justify-content:space-between;gap:9px;min-height:92px;padding:13px;border-radius:13px}
      .jbd-dashboard.jbd-overview .jbd-summary-grid .jbd-finance:not([data-card-color]):not([data-brand-hero="true"]) .jbd-fin-icon{width:34px;height:34px;flex:0 0 34px;border-radius:9px}
      .jbd-dashboard.jbd-overview .jbd-summary-grid .jbd-finance .jbd-fin-label{white-space:normal;overflow:visible;text-overflow:clip}
      .jbd-dashboard.jbd-overview .jbd-summary-grid .jbd-finance .jbd-fin-value{font-size:var(--erp-cardNumber-size,28px);line-height:1.15;white-space:normal;overflow-wrap:anywhere}
      .jbd-dashboard .jbd-added-cards article>span:first-child{display:flex;flex-direction:column;gap:6px}
      .jbd-dashboard .jbd-added-cards article :is(a,span)>span:first-child>svg{vertical-align:middle;width:18px;height:18px}
      @media(max-width:560px){.jbd-dashboard.jbd-overview .jbd-summary-grid .jbd-finance:not([data-card-color]):not([data-brand-hero="true"]){flex-direction:column;gap:5px;padding:10px;min-height:100px}}

`}</style>
    <div className="jbd-reference-top"><header className="jbd-compact-title" aria-label={roleDashboard}>
      <h1 className="jbd-dashboard-heading-sr">{roleDashboard}</h1>
      <DashboardCardRows order={[]}>
        <CardRow className="jbd-attendance-row">
          {canPunchAttendance && <section className="jbd-attendance-strip" aria-labelledby="dashboard-attendance-heading" {...cardLayout.cardProps("attendance")}>
            <h2 id="dashboard-attendance-heading" data-position={sharedLayout.attendanceTitlePosition ?? "left"}><Link to="/modules/hrm-my-attendance" className="jbd-attendance-history" data-erp-style="attendance-history" aria-label={cardTitles.get("attendance")??tr("Attendance / My History")}><DashboardIcon name="approval"/><span className="jbd-attendance-history-label"><strong>{cardTitles.get("attendance")??tr("My Attendance")}</strong>{!cardTitles.get("attendance")&&<small>{tr("My History")}</small>}</span></Link></h2>
            <StaffAttendancePunch compact/>
          </section>}
        </CardRow>
      </DashboardCardRows>
    </header>

    <style>{`      @media(min-width:651px){.jbd-dashboard div:has(>[data-studio-width="one"],>[data-studio-width="two"],>[data-studio-width="full"]){display:grid;grid-template-columns:repeat(4,minmax(0,1fr))!important}
      .jbd-dashboard [data-studio-width="one"]{grid-column:span 1!important}.jbd-dashboard [data-studio-width="two"]{grid-column:span 2!important}.jbd-dashboard [data-studio-width="full"]{grid-column:1/-1!important}}
      @media(max-width:650px){.jbd-dashboard [data-studio-width]:not([data-studio-width="native"]){grid-column:1/-1!important}}`}</style>
    {dashboardData.receiptPeriod&&detailedReceiptPermitted&&widgetVisible("collections")&&available("/customers")&&available("/modules/mikrotik")&&
      <DashboardReceiptPeriod period={dashboardData.receiptPeriod} tr={tr} money={money} count={countLabel} busy={navigation.state!=="idle"||revalidator.state!=="idle"} repeatsToday={periodRepeatsToday}/>}
      {(personalDashboardPreferences||configuring)&&<div className="jbd-reference-settings">
        {configuring&&<AppearanceShortcut placement="pin_dashboard_top_bar" label={lang==="bn"?"চেহারা ও ডিসপ্লে":"Appearance & Display"}/>}
        {personalDashboardPreferences&&<button type="button" className="jbd-settings-gear" onClick={()=>setSettingsTab("cards")} popoverTarget="dashboard-card-settings" aria-label={tr("Dashboard settings")} title={tr("Dashboard settings")}>⚙</button>}
      </div>}
    {(protocolMetricItems.length>0||showLiveSecrets||menuAccess.newClient&&available("/customers/new")||showTopUnpaidClients&&widgetVisible("top-unpaid-clients")||
      menuAccess.receive&&dashboardData.canOpenReceipts&&dashboardData.canOpenScopedCollectionLink&&available("/billing/collections"))&&
      <section className="jbd-panel jbd-live-actions" aria-label={tr("Network summary and quick actions")}>
        {protocolMetricItems.length>0&&<div className="jbd-live-band-left"><strong className="jbd-live-band-title">{tr(revalidator.state!=="idle"?"Refreshing dashboard data":"Stored network status")}</strong><div className="jbd-live-action-metrics">{protocolMetricItems.map(item=><span key={item.label}><small>{tr(item.label)}</small><strong>{item.value}</strong></span>)}</div>
          <small className="jbd-live-band-note">{tr("Configured client roster, not online status.")} {exactInventoryStatus?.status==="unavailable"?tr("Complete inventory not verified on routine refresh"):null}</small></div>}
        <div className="jbd-live-action-buttons">
          {showLiveSecrets&&<button className="jbd-pill" type="button" disabled={revalidator.state!=="idle"||navigation.state!=="idle"} onClick={()=>revalidator.revalidate()}>{tr(revalidator.state!=="idle"?"Refreshing dashboard data":"Refresh Live")}</button>}
          {menuAccess.newClient&&available("/customers/new")&&<Link className="jbd-pill" to="/customers/new">{tr("Add Customer")}</Link>}
          {showTopUnpaidClients&&widgetVisible("top-unpaid-clients")&&<a className="jbd-pill" href="#outstanding">{tr("Due Customers")}</a>}
          {menuAccess.receive&&dashboardData.canOpenReceipts&&dashboardData.canOpenScopedCollectionLink&&available("/billing/collections")&&<Link className="jbd-pill" to="/billing/collections">{tr("Collect Bill")}</Link>}
        </div>
        {showLiveSecrets&&<small className="jbd-live-refresh-note">{tr("Refreshes stored verified dashboard data; no router commands")}</small>}
      </section>}
    </div>
    {liveStatusCards.length>0&&<section className="jbd-live-status-strip" aria-label={tr("Live PPPoE status")}>
      {liveStatusCards.map(item=>{
        const content=<><span className="jbd-live-status-icon"><DashboardMetricIcon label={item.icon}/></span>
        <span className="jbd-live-status-label">{tr(item.label)}</span>
        <strong className="jbd-live-status-value">{item.value}</strong>
        <small className="jbd-live-status-note">{item.note}</small></>;
        const attrs={className:"jbd-live-status-card","data-live-status":item.tone,"data-live-available":item.available};
        return item.to?<Link key={item.label} to={item.to} {...attrs}>{content}</Link>:<article key={item.label} {...attrs}>{content}</article>;
      })}
    </section>}
    <div className="jbd-top-composition">
    <DashboardCardRows order={[]}>
      <CardRow className="jbd-summary-pair jbd-snapshot-grid" label={tr("Client and billing snapshots")}>
        {showPerformance&&<section className="jbd-panel insight-panel jbd-snapshot-panel" data-dash-card="active-performance">
          <div className="jbd-panel-head"><h2><i className="jbd-section-icon"><DashboardIcon name="clients"/></i>{tr(detailedCustomerSnapshot?"Customer Status":"Company Performance (Active Client)")}</h2><small>{tr("Current client list")}</small></div>
          {detailedCustomerSnapshot?detailedCustomerSnapshot.available?<DetailedStatusSnapshot links={statusLinks} data={detailedCustomerSnapshot.data} tr={tr} countLabel={countLabel}/>:<p role="status">{tr("Unavailable")}</p>:
          <><DashboardSnapshot total={directory?.total} parts={[{label:tr("Running Clients"),value:directory?.active,tone:"positive"},{label:tr("Other client states"),tone:"neutral",value:directory?.total!=null&&directory?.active!=null?directory.total-directory.active:null}]} format={n=>countLabel(n)} unavailable={tr("Unavailable")} empty={tr("No data")}/>
          <div className="jbd-snapshot-footer"><small>{bn?"সক্রিয় গ্রাহকের হার":"Active share of the client list"}</small><Link className="insight-link" to="/customers?billing_status=active">{activeRate===null?"—":activeRate+"%"} →</Link></div></>}
        </section>}
        {showBillingSnapshot&&<section className="jbd-panel insight-panel jbd-snapshot-panel" data-dash-card="billing-snapshot">
          <div className="jbd-panel-head"><h2><i className="jbd-section-icon"><DashboardIcon name="coins"/></i>{tr(detailedBillingSnapshot?"Billing Snapshot":"Billing Snapshot (Client Counts)")}</h2><small>{dhakaMonth}</small></div>
          {detailedBillingSnapshot?detailedBillingSnapshot.available?<MonetaryBillingSnapshot data={detailedBillingSnapshot.data} tr={tr} countLabel={countLabel}/>:<p role="status">{tr("Unavailable")}</p>:
          <><DashboardSnapshot total={billingCounts.billingClients} parts={[{label:tr("Paid Clients"),value:billingCounts.paidClients,tone:"positive"},{label:tr("Partially Paid"),value:billingCounts.partialClients,tone:"attention"},{label:tr("Unpaid Clients"),value:billingCounts.unpaidClients,tone:"negative"}]} format={n=>countLabel(n)} unavailable={tr("Unavailable")} empty={tr("No data")}/>
          <div className="jbd-snapshot-footer"><small>{tr("Clients with invoices")} · {dhakaMonth}</small></div></>}
        </section>}
      </CardRow>
    </DashboardCardRows>
    <DashboardCardRows order={sharedLayout.order} split={{at:12,firstClass:"jbd-client-primary",restClass:"jbd-client-secondary",restLabel:tr("More client metrics")}}>
      <CardRow className="jbd-summary-grid jbd-client-summary" label={tr("Dashboard cards")}>
        {promotedFinance.map(renderFinanceMetric)}
        {orderedSummary.map(renderClientMetric)}
      </CardRow>
    </DashboardCardRows>
    <div className="jbd-reference-lower-grid">
      <DashboardCardRows order={sharedLayout.order}>
        <CardRow className="jbd-reference-payment-row">
      {showBilling&&dashboardData.canOpenReceipts&&available("/billing/collections")&&<Link to="/billing/collections?period=daily&calendar=dhaka&status=completed" className="metric-card metric-collection" {...cardLayout.cardProps("today")}>
        <span className="metric-label"><DashboardIcon name="coins"/> {cardTitles.get("today")??tr("Today's Collection")}</span>
        <strong>{money(todayCollection?.total)}</strong>
        {periodRepeatsToday&&<small className="jbd-receipt-count">{countLabel(selectedPeriod!.transactions)} {tr("Completed receipts")}</small>}
        {todayCollection?<>{growth&&<small className="metric-notes"><b className="metric-pill" title={baseline!.month+" → "+previous!.month}>{growth} {bn?"গত মাসে":"last month"}</b></small>}
          {reconciledReceipt?<RecordedReceiptMethods receipt={reconciledReceipt} tr={tr} countLabel={countLabel}/>:<>
            <DashboardSnapshot total={todayCollection.total} parts={[{label:tr("Cash"),value:todayCollection.cash},{label:tr("Digital"),value:todayCollection.digital},{label:tr("Other"),value:todayCollection.other}]} format={money} unavailable={tr("Collection data unavailable")} empty={tr("No data")} showTotal={false}/>
            {receiptDetails!=null&&<small role="status">{tr("Recorded methods unavailable for this total")}</small>}
          </>}
        </>:<small>{tr("Collection data unavailable")}</small>}
      </Link>}
        </CardRow>
    <CardRow className="jbd-reference-attention-items" label="Needs Attention" heading={<h2>{tr("Needs Attention")}</h2>}>
      {showCustomers && pendingVisible && pendingStatus && <section className="jbd-mini-card jbd-client-status" {...cardLayout.cardProps("status")} aria-label={(cardTitles.get("status")??tr("Client status"))}>
        <div className="jbd-client-status-heading">
          <h2>{cardTitles.get("status")??tr("Client status")}</h2>
          {pendingVisible&&pendingStatus&&<Link {...cardLayout.cardProps("pending-clients")} to={clientLifecycleLinks.pending.to} data-menu-key={pendingStatus.menuKey} data-status="pending">
            {cardTitles.get("pending-clients")??tr("Pending Clients")}
            <b aria-label={pendingStatus.count===null?tr("Unavailable"):undefined}>{pendingStatus.count===null?"—":countLabel(pendingStatus.count)}</b>
          </Link>}
        </div>
        {pendingCardVisible&&<details className="jbd-status-pending">
          <summary>{tr("Details")}</summary>
          {dashboardData.pendingClients===null?<div className="jbd-empty" role="status">{tr("Pending clients unavailable; values are not verified.")}</div>:
            dashboardData.pendingClients.length?<div className="jbd-reference-table-scroll"><table className="jbd-table" aria-label={tr("Pending Clients")}>
              <thead><tr>{["Customer","Mobile Number","Package","Request date","Action"].map(label=><th key={label} scope="col">{tr(label)}</th>)}</tr></thead>
              <tbody>{dashboardData.pendingClients.map(client=><tr key={client.id}>
                <td data-caption={tr("Customer")}>{client.name||"—"}</td><td data-caption={tr("Mobile Number")}>{client.mobile||"—"}</td>
                <td data-caption={tr("Package")}>{client.package_name||"—"}</td><td data-caption={tr("Request date")}>{client.request_date?.slice(0,10)||"—"}</td>
                <td data-caption={tr("Action")}><div className="jbd-pending-actions">
                  {dashboardData.pendingClientAccess.approve&&<Link className="jbd-pill" to={`/customers/${client.id}/edit?billing_status=active`} title={tr("Review and save the client’s status in the existing Edit form.")}>{tr("Review / Approve")}</Link>}
                  {dashboardData.pendingClientAccess.view&&<Link className="jbd-pill" to={`/customers/${client.id}`}>{tr("View")}</Link>}
                </div></td>
              </tr>)}</tbody>
            </table></div>:<div className="jbd-empty">{tr("No pending clients found.")}</div>}
        </details>}
      </section>}
      {showBilling&&dashboardData.canOpenExpiryList&&available("/customers")&&<Link to={expiryUrl} className="jbd-mini-card" {...cardLayout.cardProps("expiry")} style={{"--mini-accent":"#dd982c"} as React.CSSProperties}><span><DashboardMetricIcon label="Expiring in 3 Days"/> {(cardTitles.get("expiry")??tr("Expiring in 3 Days"))}</span><strong>{expiringClients===null?"Unavailable":expiringClients}</strong></Link>}
      {showTicketCounts&&!visibleMenu.includes("tickets")&&<Link to="/support?queue=active" className="jbd-mini-card" {...cardLayout.cardProps("tickets")} style={{"--mini-accent":"#d9547c"} as React.CSSProperties}><span><DashboardMetricIcon label="Open Tickets"/> {(cardTitles.get("tickets")??tr("Open Tickets"))}</span><strong>{openTicketCount}</strong></Link>}
    </CardRow>
      </DashboardCardRows>
    {showRegistrations&&<div className="jbd-summary-pair jbd-growth-panel"><DashboardBars title={tr("Monthly New Client")} format={countLabel} empty={tr("Unavailable")}
        rows={monthlyAvailable?registrationMonths.map(month=>({name:month,total:Number(monthly.find((m:any)=>m.month===month)?.total??0)})):[]}/></div>}
    {visiblePackageReporting!=null&&<section className="jbd-panel insight-panel jbd-package-distribution" aria-label={tr("Package Distribution")}>
      <div className="jbd-panel-head"><h2><i className="jbd-section-icon"><DashboardIcon name="chart"/></i>{tr("Package Distribution")}</h2></div>
      <PackageDistribution report={visiblePackageReporting} tr={tr} countLabel={countLabel}/>
    </section>}
    </div>
    </div>
    {showProblems&&<div className="jbd-summary-grid jbd-problem-grid">
      {problemChart("Zone Wise Problem Occurrence",10)}
      {problemChart("Sub-Zone Wise Problem Occurrence",11)}
      {(showTicketCounts||showTasks)&&<div className="jbd-ticket-counts">
        {showTicketCounts&&<>
          {workCount("Pending Tickets",ticketCounts?.pending,"/support?queue=waiting")}
          {workCount("Processing Tickets",ticketCounts?.processing,"/support?queue=in_progress")}
        </>}
        {showTasks&&<>
          {taskCount("task-pending","Pending Task")}
          {taskCount("task-processing","Processing Task")}
        </>}
      </div>}
      {problemChart("Monthly Problem Occurrence",13)}
    </div>}
    {showProblems&&<div className="jbd-summary-pair">{problemChart("Most Problem Solver (Quantity)",12)}</div>}
    <DashboardCardRows order={[]}>
    <CardRow className="jbd-summary-pair">
      {showTopUnpaidClients&&<section id="outstanding" style={{scrollMarginTop:"6rem"}} className="jbd-panel" {...cardLayout.cardProps("top-unpaid-clients")}>
        <div className="jbd-panel-head"><h2><i className="jbd-section-icon"><DashboardIcon name="coins"/></i>{(cardTitles.get("top-unpaid-clients")??tr("Top Unpaid Clients"))}</h2>
          <Link className="jbd-pill" to="/billing/list?payment_status=due">{bn?"চলতি মাস →":"Current month →"}</Link></div>
        {dashboardData.unpaid===null?<div className="jbd-empty" role="status">{tr("Unpaid clients unavailable; values are not verified.")}</div>:
          dashboardData.unpaid.length?<div className="jbd-reference-table-scroll" style={{maxHeight:"19rem",overflow:"auto"}}><table className="jbd-table" aria-label={tr("Top Unpaid Clients")}>
            <thead><tr>{["Customer","Mobile Number","Bill Amount","Due","Action"].map(label=><th key={label} scope="col">{tr(label)}</th>)}</tr></thead>
            <tbody>{dashboardData.unpaid.map((client:any)=><tr key={client.id}>
              <td data-caption={tr("Customer")}>{client.name||"—"}</td><td data-caption={tr("Mobile Number")}>{client.phone||"—"}</td>
              <td data-caption={tr("Bill Amount")}>{money(client.bill)}</td><td data-caption={tr("Due")}>{money(client.due)}</td>
              <td data-caption={tr("Action")}><div className="jbd-pending-actions">
                {dashboardData.topUnpaidAccess.receive&&<Link className="jbd-pill" to={`/billing/collections?customer_id=${client.id}`}>{tr("Receive Bill")}</Link>}
                {dashboardData.topUnpaidAccess.view&&<Link className="jbd-pill" to={`/customers/${client.id}`}>{tr("View")}</Link>}
              </div></td>
            </tr>)}</tbody>
          </table></div>:<div className="jbd-empty">{tr("No unpaid invoice records.")}</div>}
        <nav aria-label={tr("Outstanding invoices")}>
          {dashboardData.outstandingPage>1&&<Link className="jbd-pill" to={"/?outstanding_page="+(dashboardData.outstandingPage-1)+"#outstanding"}>{tr("Previous")}</Link>}
          {Number(unpaidClientCount)>dashboardData.outstandingPage*20&&<Link className="jbd-pill" to={"/?outstanding_page="+(dashboardData.outstandingPage+1)+"#outstanding"}>{tr("Next")}</Link>}
        </nav>
      </section>}
    </CardRow>
    </DashboardCardRows>
    <DashboardCardRows order={[]}>
      <CardRow className="jbd-finance-grid jbd-summary-grid" label={tr("Monthly Account Summary")}>
        {visibleFinanceCards.filter(([label])=>!promotedIds.has(label)).map(renderFinanceMetric)}
      </CardRow>
    </DashboardCardRows>

    <DashboardCardRows order={sharedLayout.order}>
    <CardRow className="jbd-executive-grid executive-metrics" label="Executive KPI overview">
      {showBilling&&!hasFinance("Total Due")&&available("/billing/list")&&<Link to={outstandingHref} className="metric-card metric-outstanding" {...cardLayout.cardProps("due")}>
        <span className="metric-label">{cardTitles.get("due")??(bn?"মোট বকেয়া":"Total Outstanding")}</span>
        <strong>{money(finance.due)}</strong>
        {billingHistory&&billingHistory.length>1&&<Trend values={chartMonths.map(m=>m.due)}/>}
        <small className="metric-notes"><span className="metric-pill">{countLabel(unpaidClientCount)} {unpaidClientCount==null?null:tr(Number(unpaidClientCount)===1?"unpaid client":"unpaid clients")}</span>
          <b className="metric-collect">{bn?"বকেয়া আদায় →":"Collect Due →"}</b></small>
      </Link>}
      {showCustomers&&!hasSummary("Running Clients")&&available("/customers")&&<Link to="/customers?billing_status=active" className="metric-card metric-clients" {...cardLayout.cardProps("clients")}>
        <i className="metric-badge"><DashboardIcon name="clients"/></i>
        <span className="metric-label">{cardTitles.get("clients")??(bn?"সক্রিয় গ্রাহক":"Active Clients")}</span>
        <strong>{countLabel(directory?.active)}</strong>
        {presence.available?<><small className="metric-notes" title={tr("All connections")+" · "+countLabel(presence.total)}>
          <span>{countLabel(presence.online)} {tr("Online")}</span><span>{countLabel(presence.offline)} {tr("Offline")}</span>
          {presence.unknown>0&&<span>{countLabel(presence.unknown)} {tr("Unverified")}</span>}
        </small><SplitMeter values={[presence.online,presence.offline,presence.unknown]}/></>:<small>{tr("PPPoE presence not verified")}</small>}
      </Link>}
      {opticalVisible&&<Link to="/network/olt-snmp-monitoring?filter=weak" className="metric-card metric-health" {...cardLayout.cardProps("weak")}>
        <i className="metric-badge"><DashboardIcon name="network"/></i>
        <span className="metric-label">{cardTitles.get("weak")??(bn?"নেটওয়ার্ক ও OLT":"Network & OLT Health")}</span>
        <strong title={uptime?.name}>{uptime?.uptime??"—"}</strong>
        <small className="metric-notes"><span>{bn?"আপটাইম":"Uptime"}{uptime&&" · "+uptime.name}</span>
          <b className="metric-pill" title={optical?.configured===false?tr("Configure an optical warning threshold"):weakCount===null?tr("No fresh readings"):tr("Configured optical threshold")}>{bn?"দুর্বল ONU":"Weak ONU"} · {weakCount??"—"}</b>
        </small>
      </Link>}
    </CardRow>
    <CardRow className="jbd-reference-row overview-insights">
      {showBilling&&available("/billing/list")&&<section className="jbd-panel insight-panel" {...cardLayout.cardProps("history")}>
        <h2>{cardTitles.get("history")??(bn?"মাসিক আদায় ও বকেয়া":"Monthly Collection vs Due")}</h2>
        {billingHistory===null?<p role="status">{tr("Billing history unavailable")}</p>:
          <CollectionsChart months={chartMonths} peak={chartPeak} bn={bn} tr={tr} money={money} short={shortTaka}/>}
        {available("/billing/collections")&&<Link className="insight-link" to="/billing/collections">{tr("View details")} →</Link>}
      </section>}
      {showNetwork&&(showOlt||menuAccess.routers&&available("/modules/mikrotik")||available("/network/packet-loss"))&&<section className="jbd-panel insight-panel" {...cardLayout.cardProps("latency")}>
        <h2>{cardTitles.get("latency")??(showOlt&&menuAccess.routers&&available("/modules/mikrotik")?(bn?"লাইভ রাউটার ও OLT টেলিমেট্রি":"Live Router & OLT Telemetry"):tr("Network latency"))}</h2>
        {devices.length?<DeviceTable rows={devices} bn={bn}/>:<p role="status">{bn?"ডিভাইসের তথ্য পাওয়া যায়নি":"No device readings available"}</p>}
        {available("/network/packet-loss")&&<details className="metric-latency"><summary>{tr("Network latency")}</summary>
        {latestPings.map(({key,label,sample}) => <div className="jbd-latency-row" key={key}><span>{label}</span><i aria-hidden="true" className="jbd-latency-rule"/>
          <strong>{sample && telemetryIsAvailable && !pingIsStale(sample) && sample.latency_ms!=null && Number(sample.packet_loss)<100 ? pingLatencyLabel(sample.latency_ms) : "—"}</strong></div>)}
        <Link to="/network/packet-loss">{tr("View details")} →</Link>
        </details>}
      </section>}
    </CardRow>
    <CardRow className="jbd-executive-grid">{studioCards.filter(c=>c.enabled&&!c.archived&&c.spec.type!=="builtin").map(c=>{
      const source=c.spec.source;
      if(source==="active"?!showCustomers:!showBilling)return null;
      const rows=billingHistory??[], key=source==="dues"?"due":"collected";
      const metric=source==="active"?stats.activeCustomers:rows.find((r:BillingMonth)=>r.month===dhakaMonth)?.[key];
      const max=Math.max(1,...rows.map((r:BillingMonth)=>r[key]));
      return <section key={c.id} data-dash-card={c.id} className="jbd-panel">
        <h2>{c[lang]}</h2>{c.spec.type==="graph"?rows.length?<figure aria-label={c[lang]}>{rows.map((r:BillingMonth)=>
          <div key={r.month}>{r.month} <meter min={0} max={max} value={r[key]}/> {money(r[key])}</div>)}</figure>:<p>{t("studio.noData")}</p>
          :<strong>{metric==null?t("studio.noData"):source==="active"?countLabel(metric):money(metric)}</strong>}</section>;
    })}</CardRow>
    <CardRow className="jbd-executive-grid">
      {configuring && showAppearanceWidget && <AppearanceShortcut data-dash-card="appearance-studio" placement="pin_dashboard_widget" label={lang==="bn"?"চেহারা ও ডিসপ্লে":"Appearance & Display"} description={lang==="bn"?"ফন্ট, রং ও টেবিলের ঘনত্ব":"Fonts, colors and table density"}/>}
    </CardRow>
    <CardRow className="jbd-command-mini" label="Quick operational indicators">
      {readPopExpenses ? <Link to="/pop/funding" className="jbd-mini-card" {...cardLayout.cardProps("expenses")} style={{"--mini-accent":"#8d55c9"} as React.CSSProperties}>
        <span><DashboardMetricIcon label="Monthly POP expenses"/> {tr("Monthly POP expenses")}</span><strong>{money(popExpenses?.total)}</strong><small>{tr("POP expense register")}</small>
      </Link> : null}
      {showSms&&!hasFinance("SMS Balance")&&(isSuperUser||canViewModule("settings"))&&<Link to="/modules/sms" className="jbd-mini-card" {...cardLayout.cardProps("sms",false,true)} style={{"--mini-accent":"#36aaaa"} as React.CSSProperties}><span><DashboardMetricIcon label="SMS Balance"/> {(cardTitles.get("sms")??tr("SMS Balance"))}</span><strong>—</strong><small>{tr("Provider balance unavailable")}</small></Link>}
    </CardRow>
    <CardRow className="jbd-reference-row overview-insights">
      {showBilling && dashboardData.canOpenReceipts && available("/billing/collections") && !hasFinance("Collected Bill") && <Link to={monthlyCollections} className="jbd-executive-card jbd-exec-blue" {...cardLayout.cardProps("month")}><span className="jbd-exec-icon" aria-hidden="true"><DashboardIcon name="chart"/></span>
        <span className="jbd-exec-label">{(cardTitles.get("month")??tr("Monthly Collected"))}</span><strong>{money(receipts)}</strong>
        {targetPercent !== null && <b className="jbd-goal-percent">{targetPercent}%</b>}
        <small>{tr("Monthly subscription target")} {money(target)}</small>
        {targetPercent !== null && <progress aria-label={tr("Monthly collection target")} value={Math.min(targetPercent,100)} max={100}/>}
      </Link>}
      {(opticalVisible || (showBilling && showCustomers)) && <section className="jbd-panel jbd-reference-chart" {...cardLayout.cardProps("zones")}>
        <div className="jbd-panel-head"><h2><i className="jbd-section-icon"><DashboardIcon name="wifi"/></i>{(cardTitles.get("zones")??tr("Zone performance & optical health"))}</h2></div>
        {showBilling && showCustomers && <>
          <small>{tr("Collection rate on this month’s invoices")}</small>
          {zoneSummary === null ? <p role="status">{tr("Zone collections unavailable")}</p> : zoneSummary.length === 0
            ? <p>{tr("No invoices for this month")}</p> : zoneSummary.map((zone:ZoneCollection) => {
              const percent = Math.round(100 * zone.collected / zone.billed);
              return <div className="jbd-zone-rate" key={zone.id} title={money(zone.collected)+" / "+money(zone.billed)}>
                <span>{zone.name}</span><progress aria-label={zone.name} max={100} value={Math.min(100,Math.max(0,percent))}/><b>{percent}%</b>
              </div>;
            })}
        </>}
        {opticalVisible&&!cardLayout.cardProps("weak").hidden && <Link className="jbd-optical-link" to="/network/olt-snmp-monitoring?filter=weak">
          <b>{(cardTitles.get("weak")??tr("Weak ONU signal"))} · {weakCount ?? "—"}</b><small>{optical?.configured===false?tr("Configure an optical warning threshold"):weakCount === null ? tr("No fresh readings") : tr("Configured optical threshold")}</small>
          <span>{tr("Weak ONU report →")}</span></Link>}
      </section>}
    </CardRow>
    <CardRow className="jbd-operations-panels" label="Operations, Finance and Team Overview" heading={
      <h2><i className="jbd-section-icon"><DashboardIcon name="layers"/></i>{tr("Operations, Finance & Team Overview")}</h2>}>
        {canViewModule("payments","billing")&&<article className="jbd-ops-panel" {...cardLayout.cardProps("approval")}><div className="jbd-ops-heading"><span><DashboardIcon name="approval"/></span><strong>{(cardTitles.get("approval")??tr("Payment Approvals & Unmatched Webhooks"))}</strong></div><Link to="/payments/approvals" className="jbd-ops-item"><span>{tr("Pending Approvals")}</span><b>{tr("View queue ↗")}</b></Link><Link to="/billing/payment-matching" className="jbd-ops-item"><span>{tr("Unmatched Payments")}</span><b>{tr("Review ↗")}</b></Link></article>}
        {canViewModule("customers")&&<article className="jbd-ops-panel" {...cardLayout.cardProps("requests")}><div className="jbd-ops-heading"><span><DashboardIcon name="requests"/></span><strong>{(cardTitles.get("requests")??tr("Customer Service & Change Requests"))}</strong></div><Link to="/customers/requests" className="jbd-ops-item"><span>{tr("New Connection Requests")}</span><b>{tr("Open ↗")}</b></Link><Link to="/customers/change-requests" className="jbd-ops-item"><span>{tr("Package / Profile Changes")}</span><b>{tr("Manage ↗")}</b></Link></article>}
        {canViewModule("hrm","payroll")&&<article className="jbd-ops-panel" {...cardLayout.cardProps("hrm")}><div className="jbd-ops-heading"><span><DashboardIcon name="clients"/></span><strong>{(cardTitles.get("hrm")??tr("HRM & Today's Attendance"))}</strong></div><Link to="/modules/hrm-attendance-history" className="jbd-ops-item"><span>{tr("Staff Attendance")}</span><b>{tr("View report ↗")}</b></Link></article>}
        {canViewModule("inventory")&&<article className="jbd-ops-panel" {...cardLayout.cardProps("stock")}><div className="jbd-ops-heading"><span><DashboardIcon name="stock"/></span><strong>{(cardTitles.get("stock")??tr("Inventory & Hardware Stock"))}</strong></div><Link to="/modules/inventory" className="jbd-ops-item"><span>{tr("Low-stock items")}</span><b>{countLabel(operations[3]?.total)}</b></Link><small>{operations[3]===null?tr("Scoped stock summary unavailable"):tr("Verified stock alerts")}</small></article>}
        {(showSwitch||showOlt)&&<article className="jbd-ops-panel" {...cardLayout.cardProps("switches")}><div className="jbd-ops-heading"><span><DashboardIcon name="network"/></span><strong>{(cardTitles.get("switches")??tr("Network Switches & Packet Loss"))}</strong></div>{showSwitch&&<Link to="/network/olt-switch?category=SWITCH" className="jbd-ops-item"><span>{tr("Switches online / total")}</span><b>{countLabel(network.onlineSwitches)} / {countLabel(network.switches)}</b><small>{tr("Unknown / stale devices")} {countLabel((dashboardData.hardwareSummary?.switch?.unknown??0)+(dashboardData.hardwareSummary?.switch?.stale??0)-(dashboardData.hardwareSummary?.switch?.inactive??0))}</small></Link>}{showOlt&&<Link to="/network/olt-dashboard" className="jbd-ops-item"><span>{tr("OLTs online / total")}</span><b>{countLabel(network.onlineOlts)} / {countLabel(network.olts)}</b><small>{tr("Unknown / stale devices")} {countLabel((dashboardData.hardwareSummary?.olt?.unknown??0)+(dashboardData.hardwareSummary?.olt?.stale??0)-(dashboardData.hardwareSummary?.olt?.inactive??0))}</small></Link>}</article>}
        {(isSuperUser||canViewModule("settings"))&&<article className="jbd-ops-panel" {...cardLayout.cardProps("modules")}><div className="jbd-ops-heading"><span><DashboardIcon name="modules"/></span><strong>{(cardTitles.get("modules")??tr("Additional Dashboard Modules"))}</strong></div><div className="jbd-ops-item"><span>{tr("Role-based Cards")}</span><b>{tr("Enabled")}</b></div><div className="jbd-ops-item"><span>{tr("Permission Scoping")}</span><b>{tr("Active")}</b></div>{personalDashboardPreferences&&<button className="jbd-manage-cards" type="button" popoverTarget="dashboard-card-settings">{tr("Manage Cards →")}</button>}</article>}
    </CardRow>
    <CardRow className="jbd-reference-tables">
      {showBilling&&<section className="jbd-panel" {...cardLayout.cardProps("collections")}><div className="jbd-panel-head"><h2><i className="jbd-section-icon"><DashboardIcon name="coins"/></i>{(cardTitles.get("collections")??tr("Recent Bill Collections"))}</h2><Link className="jbd-pill" to={monthlyCollections}>{tr("View All →")}</Link></div>{recentCollections===null?<div className="jbd-empty" role="status">{tr("Recent bill collections unavailable; values are not verified.")}</div>:recentCollections.length?<div className="jbd-reference-table-scroll"><table className="jbd-table" aria-label="Five most recent verified bill collections with payment method and collector when recorded"><thead><tr><th scope="col">{tr("Customer")}</th><th scope="col">{tr("Method")}</th><th scope="col">{tr("Collected by")}</th><th scope="col">{tr("Amount")}</th><th scope="col">{tr("Date")}</th></tr></thead><tbody>{recentCollections.map((p:any,i:number)=><tr key={p.id||i}><td data-caption={tr("Customer")}>{String(p.customer_name||"—")}</td><td data-caption={tr("Method")}><span className="jbd-record-tag" data-method={String(p.payment_method||"").toLowerCase()}>{String(p.payment_method||"—")}</span></td><td data-caption={tr("Collected by")}>{String(p.collector_name||"—")}</td><td data-caption={tr("Amount")} className="jbd-receipt-amount">{money(p.amount)}</td><td data-caption={tr("Date")}>{String(p.payment_date||"—").slice(0,16)}</td></tr>)}</tbody></table></div>:<div className="jbd-empty">{tr("No completed collection records found.")}</div>}</section>}
      {showSupport&&<section className="jbd-panel" {...cardLayout.cardProps("support")}><div className="jbd-panel-head"><h2><i className="jbd-section-icon"><DashboardIcon name="ticket"/></i>{(cardTitles.get("support")??tr("Active Support Tickets"))}</h2><Link className="jbd-pill" to="/support?queue=active">{tr("View All →")}</Link></div>{activeSupportTickets.length?<div className="jbd-reference-table-scroll"><table className="jbd-table" aria-label="Active support tickets with priority, zone and assigned staff"><thead><tr><th scope="col">{tr("Issue / Ticket")}</th><th scope="col">{tr("Customer")}</th><th scope="col">{tr("Zone")}</th><th scope="col">{tr("Assigned to")}</th><th scope="col">{tr("Priority")}</th><th scope="col">{tr("Status")}</th></tr></thead><tbody>{activeSupportTickets.map((ticket:any,i:number)=><tr key={ticket.id||i}><td data-caption={tr("Issue / Ticket")}>{String(ticket.subject||ticket.title||"Support ticket")}</td><td data-caption={tr("Customer")}>{String(ticket.customer_name||ticket.customerName||"—")}</td><td data-caption={tr("Zone")}>{String(ticket.zone_name||"—")}</td><td data-caption={tr("Assigned to")}>{String(ticket.assigned_name||"—")}</td><td data-caption={tr("Priority")}><span className="jbd-record-tag" data-priority={String(ticket.priority||"").toLowerCase()}>{String(ticket.priority||"—")}</span></td><td data-caption={tr("Status")}>{String(ticket.status||"—")}</td></tr>)}</tbody></table></div>:<div className="jbd-empty">{tr("No active support ticket records available.")}</div>}</section>}
    </CardRow>
    <CardRow className="jbd-added-cards" label={tr("Added cards")}>
      {shownExtras.map(([label,value,note,,,to])=><article key={String(label)} {...cardLayout.cardProps("extra:"+label,true,quietExtra(label,value))}>
        {metricLink(String(label),String(to),<><span><DashboardMetricIcon label={String(label)}/> {tr(metricLabel(String(label)))}</span><strong>{value}</strong><small>{tr(String(note))}</small></>)}
        <button className="jbd-remove-card" type="button" aria-label={tr("Remove card")+" · "+tr(metricLabel(String(label)))} title={tr("Remove card")} onClick={()=>cardLayout.update("extra:"+label,{visible:false})}>×</button>
      </article>)}
    </CardRow>
    </DashboardCardRows>
    {dashboardData.centralOverview && <Suspense fallback={null}><Await resolve={dashboardData.centralOverview} errorElement={null}>{overview=>overview?<CentralOverview key={dashboardData.staffId} initial={overview} bn={lang==="bn"} presence={showCustomers?presence:undefined} covered={{customers:hasSummary("Total Client")&&hasSummary("Running Clients"),collected:hasFinance("Collected Bill"),due:hasFinance("Total Due"),today:showTodayCard}} coveredPresence={{online:showLiveOnline,offline:showLiveOffline}} traffic={showNetwork?trafficSamples:undefined} billed={showBilling?(billingHistory==null?null:Number(billingHistory.find((row:BillingMonth)=>row.month===dhakaCalendarDate(new Date()).slice(0,7))?.billed??0)):undefined}/>:null}</Await></Suspense>}
    {personalDashboardPreferences&&<div id="dashboard-card-settings" className="jbd-card-settings" popover="auto" role="dialog" aria-label="Dashboard card settings">
      <div className="jbd-panel-head"><h2>{tr("Dashboard settings")}</h2><button type="button" popoverTarget="dashboard-card-settings" popoverTargetAction="hide" aria-label="Close dashboard card settings">×</button></div>
    <CardChoices cards={[...dashboardChoices,...extraChoices]} layout={cardLayout} tr={tr} tab={settingsTab} onTab={setSettingsTab} canSetOrder={canSetOrder}/>
    {settingsTab==="menu" && shell?.showMenuManager && <Link to="/settings/customizer?tab=menu">{lang==="bn"?"সাইডবার মেনু ম্যানেজার":"Sidebar Menu Manager"}</Link>}
    {settingsTab==="menu" && canSetOrder && <DashboardTopMenuEditor saved={sharedLayout} onSave={setSharedLayout} tr={tr}/>}
    {settingsTab==="team" && canSetOrder && <DashboardLayoutEditor cards={[...dashboardChoices.filter(card=>card.id!=="attendance"&&!card.id.startsWith("task-")&&!card.id.startsWith("finance:")),...extraChoices]} saved={teamLayout} onSave={setSharedLayout} tr={tr}/>}
    <details className="jbd-appearance-details"><summary>{tr("Appearance & other metrics")}</summary>
    <div className="jbd-view-controls" style={{display:"flex",justifyContent:"flex-end",gap:8,marginBottom:10,flexWrap:"wrap"}}>
      <button type="button" onClick={()=>setCustomizeDashboard(v=>!v)} aria-expanded={customizeDashboard}
        style={{padding:"7px 12px",border:"1px solid #cbd5e1",borderRadius:9,background:"#fff",color:"#17365d",fontWeight:700,cursor:"pointer"}}>
        {customizeDashboard?"Done":"Customize Cards"}
      </button>
      <label style={{display:"inline-flex",alignItems:"center",gap:5,fontSize:12,fontWeight:700}}>
        Appearance
        <select aria-label="ERP appearance" value={themeMode} onChange={e=>changeThemeMode(e.target.value as "light"|"dark"|"system")}
          style={{padding:"7px",border:"1px solid #94a3b8",borderRadius:9,background:dashboardTheme==="dark"?"#17243a":"#fff",color:dashboardTheme==="dark"?"#fff":"#17365d"}}>
          <option value="light">Light</option><option value="dark">Dark</option><option value="system">System Auto</option>
        </select>
      </label>
      <label style={{display:"inline-flex",alignItems:"center",gap:5,fontSize:12,fontWeight:700}}>
        Theme Color
        <select aria-label="ERP theme color" value={dashboardAccent} onChange={e=>changeAccent(e.target.value)}
          style={{padding:"7px",border:"1px solid #94a3b8",borderRadius:9,background:dashboardTheme==="dark"?"#17243a":"#fff",color:dashboardTheme==="dark"?"#fff":"#17365d"}}>
          <option value="blue">Ocean Blue</option><option value="green">Emerald Green</option><option value="purple">Royal Purple</option><option value="gold">Midnight Gold</option><option value="teal">Cyber Teal</option><option value="pink">Rose Pink</option><option value="amber">Sunset Amber</option><option value="gray">Graphite Gray</option>
        </select>
      </label>
      <button type="button" onClick={()=>chooseDashboardView(dashboardView==="cards"?"table":"cards")}
        aria-label={dashboardView==="cards"?"Switch to table view":"Switch to card view"}
        style={{padding:"7px 12px",border:"1px solid #cbd5e1",borderRadius:9,background:"#fff",color:"#17365d",fontWeight:700,cursor:"pointer"}}>
        {dashboardView==="cards"?"Table View":"Card View"}
      </button>
      {customizeDashboard&&<button type="button" onClick={()=>{setHiddenDashboardCards([]);try{window.localStorage.removeItem("jupiter-dashboard-hidden-cards");}catch{}}}
        style={{padding:"7px 12px",border:"1px solid #cbd5e1",borderRadius:9,background:"#fff",color:"#17365d",cursor:"pointer"}}>Show All</button>}
    </div>
    {customizeDashboard&&<div aria-label="Dashboard card visibility" style={{display:"flex",flexWrap:"wrap",gap:10,marginBottom:12}}>
      {primaryCards.map(([label]:any)=><label key={String(label)} style={{display:"inline-flex",alignItems:"center",gap:5,fontSize:12}}>
        <input type="checkbox" checked={!hiddenDashboardCards.includes(String(label))} onChange={()=>toggleDashboardCard(String(label))}/>
        {tr(metricLabel(String(label)))}
      </label>)}
    </div>}
    <details className="jbd-legacy-details"><summary>All customer and billing KPI cards <span>Expand full metrics ▾</span></summary>
    {dashboardView==="table"&&<div className="jbd-metrics-table" style={{overflowX:"auto",marginBottom:12,background:"#fff",borderRadius:12,border:"1px solid #dce5ef"}}>
      <table style={{width:"100%",borderCollapse:"collapse",fontSize:15}}>
        <thead><tr><th scope="col">Metric</th><th scope="col" style={{textAlign:"right"}}>Value</th><th scope="col">Details</th></tr></thead>
        <tbody>{primaryCards.filter(([label]:any)=>!hiddenDashboardCards.includes(String(label))).map(([label,value,note,,,to]:any)=>
          <tr className="jbd-metric-row" key={String(label)}>
            <td>{metricLink(String(label),String(to),<>{tr(metricLabel(String(label)))}{metricDestination(String(label),String(to))&&<span aria-hidden="true" className="jbd-metric-arrow"> ↗</span>}</>,"jbd-metric-link")}</td>
            <td style={{textAlign:"right",fontWeight:900}}>{metricLink(String(label),String(to),typeof value==="number"?value.toLocaleString("en-BD"):value,"jbd-metric-link")}</td>
            <td>{metricLink(String(label),String(to),tr(String(note)),"jbd-metric-link")}</td>
          </tr>)}</tbody>
      </table>
    </div>}
        {dashboardView==="cards"&&<section className="jbd-kpis">
      {shownExtras.filter(([label]:any)=>!hiddenDashboardCards.includes(String(label))).map(([label,value,note,,,to]:any)=>{
        const destination=metricDestination(String(label),String(to));
        const content=<><span className="jbd-kpi-icon"><DashboardMetricIcon label={String(label)}/></span><span><span className="jbd-kpi-label">{tr(metricLabel(String(label)))}</span><span className="jbd-kpi-value">{typeof value==="number"?value.toLocaleString("en-BD"):value}</span><span className="jbd-kpi-note">{tr(String(note))}</span></span></>;
        return destination?<Link to={destination} className="jbd-kpi" data-tone={cardTones[String(label)]||"blue"} key={String(label)}>{content}</Link>:<span className="jbd-kpi" data-tone={cardTones[String(label)]||"blue"} key={String(label)}>{content}</span>;
      })}
    </section>}
    </details>
    </details>
    </div>}

  </div>;
}


