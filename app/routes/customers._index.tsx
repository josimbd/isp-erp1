import {fillDiscountIndicators,fillIssuedVat} from "../lib/permanent-discount.server";
import {cascade} from "../lib/cascade.server";
import {authorizedExport} from "../lib/transfer-access";
import {useLocalSettingsControls} from "../components/StudioWorkspace";
import { loadPendingCollections } from "../lib/pending-collections.server";
import {allowedLedgerNetwork,ledgerFieldOn} from "../lib/ledger-network";
import {fillLedgerNetwork} from "../lib/ledger-network.server";
import {RosterPhoto,StaffLedgerCells,StaffLedgerProvider} from "../components/StaffLedgerCells";
import {StaffSummaryCards} from "../components/StaffSummaryCards";
import { StaffListTools } from "../components/StaffListTools";
import { BillingReferenceActions, BillingReferenceQuickFilters, BillingReferenceFilterControls, listConnectionStyle, billingReferenceWorkspaceAttrs } from "../components/BillingReferenceListFrame";
import {ReferenceIcon} from "../components/ReferenceDesign";
import {ConfiguredBillingStatus} from "../components/ConfiguredBillingStatus";
import {INACTIVE_PENDING_CLIENT_BILLING_SQL,directoryStatusFilters,directoryStatusOptions} from "../lib/billing-status";
import {billingChoicesSql} from "../lib/configuration-options";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import { CustomerBillingSettings } from "../components/CustomerBillingSettings";
import { bulkActions, columnNames } from "../lib/list-layout";
import { ListColumns, ListActions, SelectedSync, GroupedListCells, type ListGroup } from "../components/ListColumns";
import {mergeTable,tableSettings} from "../lib/ui-table.server";
import { listForStaff, readListLayout } from "../lib/list-layout.server";
const customerRemainingDays = (value: string | null | undefined): string => {
  if (!value) return "—";
  const day = String(value).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return "—";
  const expiry = Date.parse(day + "T00:00:00Z");
  if (!Number.isFinite(expiry)) return "—";
  const now = new Date();
  const bdToday = new Date(now.getTime() + 6 * 3600000).toISOString().slice(0, 10);
  const remaining = Math.round((expiry - Date.parse(bdToday + "T00:00:00Z")) / 86400000);
  return remaining < 0 ? `Expired ${Math.abs(remaining)}d` : `${remaining}d`;
};

import { ConnectionDuration } from "../components/connection-duration";
// BEGIN owner-freeze: client-list-control-import
import { CustomerConnectionControl } from "../components/customer-connection-control";
// END owner-freeze: client-list-control-import
import { ClientNetworkDetails, ClientRemoteIpLink, ClientTrafficSparkline } from "../components/ClientNetworkDetails";
import { BrandIcon } from "../components/BrandIcon";
import { BillingStatusAction } from "../components/BillingStatusAction";
import { CustomerStatusToggle } from "../components/customer-status-toggle";
import { ClientSecretToggle } from "../components/ClientSecretToggle";
import { useUiLanguage } from "../lib/use-ui-language";

import { useState } from "react";
import {useStaffListRefresh} from "../components/use-staff-list-refresh";
import "../styles/customers.css";
import "../styles/customer-workspace.css";
import { Form, Link, useLoaderData, useNavigate, useRevalidator, useNavigation } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL, getCustomersPaginated } from "../lib/db";
import { getCustomerPresenceCounts } from "../lib/customer-presence-summary";
import { getStaffSession, hasPermission } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { findVerifiedSessionCustomers, loadClientConnectionHistory, loadClientNetworkObservations, parseSessionSearch } from "../lib/online-client-monitoring.server";
import { getSmsConfig } from "../lib/sms";

import { inactivePendingClientsLink,clientLifecycleLinks } from "../lib/ui-navigation";
import { invoiceEmailReady } from "../lib/email";

const QuickIcon=({path}:{path:string})=><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true"><path d={path}/></svg>;
const filterLabel = {display:"grid",gap:5,fontSize:11,fontWeight:700,color:"var(--jos-muted,#526777)"} as const;
const filterControl = {width:"100%",minWidth:0,boxSizing:"border-box" as const,padding:9,border:"1px solid var(--jos-line,#d4e0e7)",borderRadius:8,background:"var(--jos-paper,#fff)",color:"var(--jos-ink,#142440)",fontSize:12};

export async function loader(args: LoaderFunctionArgs, view?: "pending-inactive") {
  return loadCustomerDirectory(args, view === "pending-inactive");
}

// Keep the shared database logic private so React Router strips it from both
// directory routes' client bundle along with their loader exports.
async function loadCustomerDirectory({ context, request }: LoaderFunctionArgs, inactivePendingOnly: boolean) {
  const env = context.cloudflare.env as Env;
  const db = env.DB;
  // The Worker has already checked the session, but this second loader read
  // can fail independently. A temporary KV/D1 outage must not force login.
  const session = await getStaffSession(env, request, false, {throwOnError:true})
    .catch(() => { throw new Response("Session verification temporarily unavailable", {status:503}); });
  if (!session) throw new Response("Authentication required", { status: 401 });
  if (!hasPermission(session, "customers.view")) throw new Response("Customer view permission required", { status: 403 });
  const url = new URL(request.url);
  const adminScope = session.role === "admin" || session.role === "super_admin";
  const scopeSql = (adminScope ? "" : " AND " + STAFF_CUSTOMER_SCOPE_SQL) + " AND lower(trim(COALESCE(c.status,'')))<>'left' AND lower(trim(COALESCE(c.billing_status,'')))<>'left'" + (inactivePendingOnly ? " AND "+INACTIVE_PENDING_CLIENT_BILLING_SQL : "");
  const scopeArgs = adminScope ? [] : [session.staffId];

  const search = (url.searchParams.get("q") || "").trim().slice(0,100);
  const uiTable=await tableSettings(db,"clients");
  const limitParam = (url.searchParams.get("limit") || String(uiTable?.pageSize||50)).toLowerCase();
  const pageSize = limitParam === "all" ? Number.MAX_SAFE_INTEGER : [10,25,50,100,250,500,1000].includes(Number(limitParam)) ? Number(limitParam) : 50;
  const sortParam = url.searchParams.get("sort") || "default";
  const sort = ["code","username","zone","expire","due","name","package","amount","received","state","presence","server","monthly","phone","clientType","connectionType","speed","advance","paymentDate"].includes(sortParam) ? sortParam : "default";
  const direction = url.searchParams.get("dir") === "asc" ? "asc" : "desc";
  const clean = (key: string, max = 100) => (url.searchParams.get(key) || "").trim().slice(0,max);
  const {billing:billingStatus,account:status}=directoryStatusFilters(url.searchParams);
  const layout = await mergeTable(db,"clients",await readListLayout(db,"clients"),uiTable);
  const mayReadColumn = (label:string) => {
    if(label==="Client Type"&&!hasPermission(session,"customers.type.view"))return false;
    if(["Monthly Bill","Received","VAT","Due","Advance","Payment Date"].includes(label)&&!hasPermission(session,"billing.view")&&!hasPermission(session,"payments.view"))return false;
    const field = layout.items.find(i=>i.id==="c"+columnNames.clients.indexOf(label));
    return (!field?.permission || hasPermission(session,field.permission)) && (!field?.resourcePermission||hasPermission(session,field.resourcePermission));
  };
  if(clean("client_type")&&!mayReadColumn("Client Type"))throw new Response("Permission required",{status:403});
  const filterPayments = (hasPermission(session,"billing.view") || hasPermission(session,"payments.view"))
    && mayReadColumn("Due") && mayReadColumn("Received");
  const filterInternet = hasPermission(session,"customers.update") && hasPermission(session,"network.mikrotik.manage") && mayReadColumn("Internet ON/OFF");
  const canNetworkDetails = (adminScope || hasPermission(session,"network.nms.view")) && mayReadColumn("Server") && mayReadColumn("M.Status / Last Seen");
  const canFilterServer = mayReadColumn("Server");
  const canSearchMac = canNetworkDetails && mayReadColumn("Device MAC / Serial");
  const canRevealSecret = (adminScope || hasPermission(session,"customers.pppoe_secret.reveal")) && hasPermission(session,"customers.update") && mayReadColumn("ID / PPPoE Username")
    && layout.items.some(item=>item.id==="c1"&&item.enabled);
  const canFilterConnection = mayReadColumn("C.Status") && mayReadColumn("M.Status / Last Seen");
  const canFilterBilling = mayReadColumn("B.Status") && layout.items.some(item=>item.id==="c22" && item.enabled);
  if ((billingStatus || inactivePendingOnly) && !canFilterBilling) throw new Response("Filter permission required", {status:403});
  if ((["server","router","branch","pop"].some(key=>clean(key)) && !canFilterServer) || (clean("connection_status") && !canFilterConnection)) throw new Response("Filter permission required", {status:403});
  if (sort === "due" && !mayReadColumn("Due")) throw new Response("Sort permission required", {status:403});
  const sortFields:Record<string,string[]>={name:["Customer Name"],code:["Customer Code"],username:["ID / PPPoE Username"],zone:["Zone / Sub Zone / Box"],package:["Package / Speed"],amount:["Monthly Bill"],received:["Received"],due:["Due"],state:["Due","Received","B.Status"],presence:["M.Status / Last Seen"],server:["Server"],expire:["Expire Date"],monthly:["Monthly Bill"],phone:["Mobile Number"],clientType:["Client Type"],connectionType:["Connection Type"],speed:["Package / Speed"],advance:["Advance"],paymentDate:["Payment Date"]};
  const allowedSort=Object.fromEntries(Object.entries(sortFields).map(([key,fields])=>[key,(key!=="state"||filterPayments)&&fields.every(label=>mayReadColumn(label)&&!layout.items.some(item=>item.id==="c"+columnNames.clients.indexOf(label)&&item.enabled===false))]));
  if(allowedSort[sort]===false)throw new Response("Sort permission required",{status:403});
  const payment = clean("payment_status"), internet = clean("internet_state");
  if ((payment&&!filterPayments)||(internet&&!filterInternet)) throw new Response("Filter permission required",{status:403});
  const registered=clean("registered"), popLinked=clean("pop_linked"), expiring=clean("expiring");
  if ((registered&&!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(registered))||
      (popLinked&&popLinked!=="1")||(expiring&&expiring!=="1")) throw new Response("Invalid dashboard filter",{status:400});
  if ((popLinked&&!canFilterServer)||(expiring&&(!mayReadColumn("Expire Date")||!hasPermission(session,"billing.view"))))
    throw new Response("Filter permission required",{status:403});
  const attention = clean("attention");
  if (attention && !["expired_due","disabled"].includes(attention)) throw new Response("Invalid client summary filter",{status:400});
  if (attention==="expired_due" && (!filterPayments||!mayReadColumn("Expire Date"))) throw new Response("Filter permission required",{status:403});
  const cleanId = (key:string) => {
    const value=clean(key,16);
    if(value&&(!/^[1-9]\d*$/.test(value)||!Number.isSafeInteger(Number(value))))throw new Response("Invalid "+key+" filter",{status:400});
    return value;
  };
  const filters = {
    registered,popLinked,expiring,
    server: clean("server"), protocol: clean("protocol"), profile: clean("profile"),
    zone: cleanId("zone"), subZone: cleanId("sub_zone"), box: cleanId("box"), packageId: cleanId("package"),
    routerId:cleanId("router"),branchId:cleanId("branch"),popId:cleanId("pop"),attention:attention as "expired_due"|"disabled"|"",
    clientType: clean("client_type"), connectionType: clean("connection_type"), billingStatus,
    connectionStatus: clean("connection_status"), assignedTo: clean("assigned_to",150),
    paymentStatus:["paid","partial","unpaid"].includes(payment)?payment:"",
    internetState:["on","off"].includes(internet)?internet:"",
    expireFrom: clean("expire_from",10), expireTo: clean("expire_to",10),
  };
  const requestedPage = Math.max(
    1,
    Number(url.searchParams.get("page")) || 1
  );

  // Reuse Monitoring's verified-session search, including its subscriber,
  // router, ambiguity, freshness and staff checks. Never match a saved IP as live.
  const sessionSearch=canNetworkDetails?parseSessionSearch(search,canSearchMac):null;
  const verifiedSearch=sessionSearch?await findVerifiedSessionCustomers(db,sessionSearch,{staffId:session.staffId,allBranches:adminScope}):null;
  const result = await getCustomersPaginated(db, search, requestedPage, pageSize, status,
    {...filters,excludeLeft:true,inactivePendingOnly,verifiedSessionIds:verifiedSearch?.ids}, sort, direction, session, mayReadColumn("Customer Name")&&layout.items.some(item=>item.id==="c2"&&item.enabled));
  const { data: customerRows, pagination } = result;
  // Reuse the verified current-session reader for measured rates and sparklines.
  // It rechecks Branch/POP, router identity, duplicate usernames and sample age.
  const observations = canNetworkDetails ? await loadClientNetworkObservations(
    db, customerRows.map((row: any) => Number(row.id)),
    { staffId: session.staffId, allBranches: adminScope }, false, Date.now(), true, canSearchMac,
  ) : null;
  const connectionHistory = mayReadColumn("M.Status / Last Seen") ? await loadClientConnectionHistory(
    db, customerRows.map((row:any)=>Number(row.id)), {staffId:session.staffId,allBranches:adminScope}, Date.now(), env,
  ) : null;
  const data = customerRows.map((row: any) => {
    const observation = observations?.observations.get(Number(row.id));
    const history = connectionHistory?.get(Number(row.id));
    // The connection-state cache records first observation, not PPPoE uptime.
    // Only the scoped current-session reader may supply a session start.
    return { ...row, online_since:history?.currentSessionStartedAt??null, ...(connectionHistory?{connection_history:history}:{}), live_traffic: observation ? {
      live_pppoe_ip: observation.ip_state==="live"?observation.live_pppoe_ip:null, ip_state:observation.ip_state,
      live_pppoe_mac:canSearchMac&&observation.ip_state==="live"?observation.live_pppoe_mac:null,
      download_bps: observation.download_bps, upload_bps: observation.upload_bps,
      sampled_at: observation.rate_sampled_at, is_fresh: Boolean(observation.rate_sampled_at),
      rate_history: observation.rate_history || [],
    } : null };
  });
  const [activeCount, dueCount, newCount, presence, attentionCount] = await Promise.all([
    db.prepare("SELECT COALESCE(SUM(lower(trim(COALESCE(c.billing_status,'')))='active'),0) AS n, COALESCE(SUM(lower(trim(COALESCE(c.status,''))) IN ('blocked','deactivated')),0) AS disabled FROM customers c WHERE c.archived_at IS NULL" + scopeSql).bind(...scopeArgs).first<any>(),
    db.prepare(`SELECT COUNT(DISTINCT c.id) AS n
      FROM customers c
      JOIN invoices i ON i.customer_id = c.id
      WHERE c.archived_at IS NULL
        AND i.archived_at IS NULL
        AND i.status IN ('unpaid','partial','overdue')
        AND MAX(i.amount - COALESCE((
          SELECT SUM(COALESCE(py.amount, 0) + COALESCE(py.discount_amount, 0))
          FROM payments py
          WHERE py.invoice_id = i.id
            AND lower(py.payment_status) = 'completed'
        ), 0), 0) > 0 ${scopeSql}`).bind(...scopeArgs).first<any>(),
    db.prepare("SELECT COUNT(*) AS n FROM customers c WHERE c.archived_at IS NULL AND strftime('%Y-%m',c.created_at,'+6 hours')=strftime('%Y-%m','now','+6 hours')" + scopeSql).bind(...scopeArgs).first<any>(),
    getCustomerPresenceCounts(db, session, true, inactivePendingOnly),
    filterPayments&&mayReadColumn("Expire Date")?db.prepare(`SELECT COUNT(*) AS n FROM customers c WHERE c.archived_at IS NULL
      AND (date(c.expire_date)<date('now','+6 hours') OR EXISTS(SELECT 1 FROM invoices i
        WHERE i.customer_id=c.id AND i.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue')
          AND i.amount>COALESCE((SELECT SUM(COALESCE(py.amount,0)+COALESCE(py.discount_amount,0)) FROM payments py
            WHERE py.invoice_id=i.id AND lower(py.payment_status)='completed'),0)))${scopeSql}`).bind(...scopeArgs).first<any>():Promise.resolve(null),
  ]);
  const canNotify = Boolean(session && hasPermission(session,"billing.create_invoice"));
  const canPay = Boolean(session && hasPermission(session,"payments.create"));
  const smsConfig = canNotify ? await getSmsConfig(db) : null;
  const integrationEnv = env as Env & { RESEND_API_KEY?: string; INVOICE_FROM_EMAIL?: string };
  // Geography options have no independent Branch/POP owner. For scoped staff,
  // expose only options actually referenced by a visible customer. Never let a
  // filter menu disclose the company-wide customer/router/assignment inventory.
  const boxScope = adminScope ? "" : ` AND EXISTS(SELECT 1 FROM customers c WHERE c.box_id=b.id AND ${STAFF_CUSTOMER_SCOPE_SQL})`;
  const zoneScope = adminScope ? "" : ` AND EXISTS(SELECT 1 FROM customers c
    JOIN config_options b ON b.id=c.box_id AND b.category='box'
    JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone'
    WHERE sz.parent_id=z.id AND ${STAFF_CUSTOMER_SCOPE_SQL})`;
  const subZoneScope = adminScope ? "" : ` AND EXISTS(SELECT 1 FROM customers c
    JOIN config_options b ON b.id=c.box_id AND b.category='box'
    WHERE b.parent_id=sz.id AND ${STAFF_CUSTOMER_SCOPE_SQL})`;
  const packageScope = adminScope ? "" : ` AND EXISTS(SELECT 1 FROM customers c WHERE c.package_id=p.id AND ${STAFF_CUSTOMER_SCOPE_SQL})`;
  const directoryNetworkFrom=`FROM customers c LEFT JOIN packages p ON p.id=c.package_id
    JOIN erp_mikrotik_routers directory_router ON ${CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL}
    LEFT JOIN branches directory_branch ON directory_branch.id=directory_router.branch_id
    LEFT JOIN pops directory_pop ON directory_pop.id=directory_router.pop_id AND directory_pop.branch_id=directory_router.branch_id`;
  const directoryNetworkFields=`directory_router.id,directory_router.name,directory_router.branch_id,directory_router.pop_id,
    directory_branch.name AS branch_name,directory_pop.name AS pop_name`;
  const [staffRows, boxRows, zoneRows, subZoneRows, packageRows, serverRows, protocolRows, profileRows, clientTypeRows, connectionRows, billingRows, directoryRouters] = await Promise.all([
    db.prepare(adminScope ? "SELECT id,name FROM staff WHERE is_active=1 ORDER BY name" : `SELECT s.id,s.name FROM staff s WHERE s.is_active=1 AND EXISTS(
      SELECT 1 FROM staff_branch_scopes viewer JOIN staff_branch_scopes member
        ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id)
      WHERE viewer.staff_id=? AND member.staff_id=s.id
    ) ORDER BY s.name`).bind(...scopeArgs).all<any>(),
    db.prepare("SELECT b.id,b.name,sz.name sub_zone_name,z.name zone_name,sz.id sub_zone_id,z.id zone_id FROM config_options b JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' AND sz.status='active' JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' AND z.status='active' WHERE b.category='box' AND b.status='active'" + boxScope + " ORDER BY z.name,sz.name,b.name").bind(...scopeArgs).all<any>(),
    db.prepare("SELECT z.id,z.name FROM config_options z WHERE z.category='zone' AND z.status='active'" + zoneScope + " ORDER BY z.name").bind(...scopeArgs).all<any>(),
    db.prepare("SELECT sz.id,sz.name,sz.parent_id FROM config_options sz WHERE sz.category='sub-zone' AND sz.status='active'" + subZoneScope + " ORDER BY sz.name").bind(...scopeArgs).all<any>(),
    db.prepare("SELECT p.id,p.name,p.speed_mbps,p.price FROM packages p WHERE p.is_active=1" + packageScope + " ORDER BY p.name").bind(...scopeArgs).all<any>(),
    canFilterServer ? db.prepare("SELECT DISTINCT c.server_name AS value FROM customers c WHERE c.archived_at IS NULL AND trim(COALESCE(c.server_name,''))<>''" + scopeSql + " ORDER BY value").bind(...scopeArgs).all<any>() : Promise.resolve({results:[]}),
    db.prepare("SELECT lower(coalesce(nullif(o.code,''),replace(o.name,' ','-'))) AS value,o.name AS label FROM config_options o WHERE o.category='protocol-type' AND o.status='active'" + (adminScope ? "" : " AND EXISTS(SELECT 1 FROM customers c WHERE c.archived_at IS NULL AND c.protocol_type=lower(coalesce(nullif(o.code,''),replace(o.name,' ','-')))"+scopeSql+")") + " ORDER BY o.name").bind(...scopeArgs).all<any>(),
    db.prepare("SELECT DISTINCT c.mikrotik_profile AS value FROM customers c WHERE c.archived_at IS NULL AND trim(COALESCE(c.mikrotik_profile,''))<>''" + scopeSql + " ORDER BY value").bind(...scopeArgs).all<any>(),
    db.prepare("SELECT o.name AS value,o.name AS label FROM config_options o WHERE o.category='client-type' AND o.status='active'" + (adminScope ? "" : " AND EXISTS(SELECT 1 FROM customers c WHERE c.archived_at IS NULL AND c.client_type=o.name"+scopeSql+")") + " ORDER BY o.name").bind(...scopeArgs).all<any>(),
    db.prepare("SELECT o.name AS value,o.name AS label FROM config_options o WHERE o.category='connection-type' AND o.status='active'" + (adminScope ? "" : " AND EXISTS(SELECT 1 FROM customers c WHERE c.archived_at IS NULL AND c.connection_type=o.name"+scopeSql+")") + " ORDER BY o.name").bind(...scopeArgs).all<any>(),
    canFilterBilling ? db.prepare(billingChoicesSql).all<{value:string;label:string}>() : Promise.resolve({results:[]}),
    canFilterServer?db.prepare(`SELECT DISTINCT ${directoryNetworkFields} ${directoryNetworkFrom}
      WHERE c.archived_at IS NULL${scopeSql} ORDER BY directory_router.name,directory_router.id`).bind(...scopeArgs).all<any>():Promise.resolve({results:[]}),
  ]);

  // Network badges are an enrichment of the authorized page, never an
  // unrestricted inventory. Do not attach metadata behind a denied field.
  if(canFilterServer){
    const byId=new Map(data.map((row:any)=>[Number(row.id),row]));
    for(let offset=0;offset<data.length;offset+=90){
      const ids=data.slice(offset,offset+90).map((row:any)=>Number(row.id));
      const networks=await db.prepare(`SELECT c.id AS customer_id,${directoryNetworkFields} ${directoryNetworkFrom}
        WHERE c.id IN (${ids.map(()=>"?").join(",")}) AND c.archived_at IS NULL${scopeSql}`).bind(...ids,...scopeArgs).all<any>();
      for(const network of networks.results||[])Object.assign(byId.get(Number(network.customer_id))||{}, {
        directory_router_id:network.id,directory_router_name:network.name,branch_name:network.branch_name,pop_name:network.pop_name,
      });
    }
  }
  const networkOptions=directoryRouters.results||[];
  const branchOptions=[...new Map(networkOptions.filter((row:any)=>row.branch_id&&row.branch_name).map((row:any)=>[Number(row.branch_id),{id:Number(row.branch_id),name:String(row.branch_name)}] as const)).values()];
  const popOptions=[...new Map(networkOptions.filter((row:any)=>row.pop_id&&row.pop_name).map((row:any)=>[Number(row.pop_id),{id:Number(row.pop_id),branch_id:Number(row.branch_id),name:String(row.pop_name)}] as const)).values()];

  const listView = await listForStaff(db,session,"clients",data,layout,env);
  const rights=await cascade(env,session);
  if(!rights.allowed.has("clients.phone"))for(const row of data){
    Object.assign(row,{phone:null,mobile_number:null,customer_phone:null});
  }
  listView.items=listView.items.filter(i=>{
    if(["excel","csv","print"].includes(i.id))return rights.allowed.has("clients.export");
    if(i.id==="download")return rights.allowed.has("billing.print");
    if(i.id==="import")return rights.allowed.has("clients.import");
    if(i.id.startsWith("bulk-"))return rights.allowed.has("clients.bulk");
    return true;
  });
  if(hasPermission(session,"payments.view")&&filterPayments&&mayReadColumn("B.Status"))
    await loadPendingCollections(db,session,data);
  const ledgerNetwork=allowedLedgerNetwork(canNetworkDetails&&ledgerFieldOn(listView,"c18")&&ledgerFieldOn(listView,"c19"),canSearchMac&&ledgerFieldOn(listView,"c10"),adminScope,(adminScope||hasPermission(session,"network.olt.view"))&&listView.items.some(i=>i.id==="laser"),ledgerFieldOn(listView,"c8"));
  await fillLedgerNetwork(db,data,{staffId:session.staffId,allBranches:adminScope},ledgerNetwork,url.searchParams.get("ledger_info"));
  if(mayReadColumn("Monthly Bill"))await fillDiscountIndicators(db,session,data);
  if(filterPayments&&ledgerFieldOn(listView,"c14"))await fillIssuedVat(db,session,data);
  if (!mayReadColumn("M.Status / Last Seen")) for (const row of data) delete row.last_online_at;
  return {
    ledgerNetwork,allowedSort,preferenceOwner:String((env as {PAYMENT_POLICY_TENANT_ID?:string}).PAYMENT_POLICY_TENANT_ID||url.hostname)+":"+session.staffId,
    data,
    listView,
    canFilterServer, canFilterConnection,canRevealSecret,canSearchMac,
    networkSearchAvailable:verifiedSearch?.available!==false,
    canFilterAttention:filterPayments&&mayReadColumn("Expire Date"),
    filterPayments,filterInternet,
    search,
    inactivePendingOnly,
    status,
    page: pagination.page,
    total: pagination.total,
    totalPages: Math.max(1, pagination.totalPages),
    pageSize: pagination.pageSize,
    limit: limitParam === "all" ? "all" : String(pagination.pageSize),
    sort, direction, filters,
    filterOptions: {
      staff: staffRows.results || [], boxes: boxRows.results || [], zones: zoneRows.results || [],
      subZones: subZoneRows.results || [], packages: packageRows.results || [],
      servers: serverRows.results || [], protocols: protocolRows.results || [], profiles: profileRows.results || [],
      clientTypes: mayReadColumn("Client Type")?(clientTypeRows.results || []):[], connectionTypes: connectionRows.results || [],
      billingStatuses: (billingRows.results || []).map(option=>({...option,value:option.value.trim().toLowerCase()})).filter(option=>option.value && option.value!=="left"),
      routers:networkOptions,branches:branchOptions,pops:popOptions,
    },
    stats: { active: canFilterBilling ? Number(activeCount?.n || 0) : undefined,disabled:Number(activeCount?.disabled||0),expiredDue:attentionCount?Number(attentionCount.n||0):undefined, due: filterPayments ? Number(dueCount?.n || 0) : undefined, newThisMonth: Number(newCount?.n || 0), presence: canFilterConnection ? presence : {...presence, online:undefined, offline:undefined, unknown:undefined} },
    canBulk: Boolean(session && hasPermission(session,"customers.update")),
    canSync: Boolean(session && hasPermission(session,"network.mikrotik.manage")),
    canNotify,
    canPay,
    canBillingView: Boolean(session && hasPermission(session,"billing.view")),
    canViewPayments: hasPermission(session,"payments.view"),
    canEditPayment: hasPermission(session,"payments.remarks.edit") || hasPermission(session,"payments.assign_receiver"),
    canNetworkDetails,
    smsConfigured: Boolean(smsConfig?.apiUrl),
    emailConfigured: await invoiceEmailReady(integrationEnv as Env),
    staff: staffRows.results || [], boxes: boxRows.results || [],
  };
}

const clientGroups:ListGroup[]=[
 {id:"identity",label:"Client / PPPoE / Code",columns:[2,1,0],secondary:[5,6]},
 {id:"contact",label:"Contact & Location",columns:[3,7,4]},
 {id:"package",label:"Package & Live Bandwidth",columns:[8]},
 {id:"payment",label:"Payment & Expiry",columns:[12,15,11],labels:[12,15],secondary:[13,14,16,17,21]},
 {id:"network",label:"Router / POP / IP / MAC",columns:[18,10],secondary:[9]},
 {id:"control",label:"ON / OFF",columns:[23]},
 {id:"status",label:"Status",columns:[22]},
 {id:"actions",label:"Quick Actions",columns:[24]},
];
function whatsAppUrl(value:string){const digits=String(value).replace(/\D/g,"");const number=/^01\d{9}$/.test(digits)?"88"+digits:digits;return /^\d{8,15}$/.test(number)?"https://wa.me/"+number:null;}
function CopyClientValue({label,value,remote}:{label:string;value?:string|null;remote?:{ip?:string|null;state?:string}}){
 const {t}=useUiLanguage();const [copied,setCopied]=useState(false);
 return <span className="roster-code">{label}: {remote?<ClientRemoteIpLink ip={remote.ip} state={remote.state} sourceColumns={["c18","c19"]}>{value||"—"}</ClientRemoteIpLink>:<span>{value||"—"}</span>} <button className="roster-copy" type="button" disabled={!value} title={t("Copy")+" "+label} aria-label={t("Copy")+" "+label} onClick={async()=>{try{await navigator.clipboard.writeText(value||"");setCopied(true);}catch{setCopied(false);}}}><span aria-hidden="true">{copied?"✓":"▣"}</span></button><span className="sr-only" role="status">{copied?t("Copied"):""}</span></span>;
}

export default function CustomersPage() {
  const configuring=useLocalSettingsControls();
  const { t, language } = useUiLanguage();
const { allowedSort, preferenceOwner, listView, data, search, status, inactivePendingOnly, page, total, totalPages, stats, canBulk, canSync, canNotify, canPay, canBillingView, canViewPayments, canEditPayment, canNetworkDetails, ledgerNetwork, canFilterServer, canFilterConnection, canRevealSecret, canSearchMac, canFilterAttention, networkSearchAvailable, filterPayments, filterInternet, smsConfigured, emailConfigured, staff, boxes, pageSize, limit, sort, direction, filters, filterOptions } =
    useLoaderData<typeof loader>();
  const directoryPath = inactivePendingOnly ? inactivePendingClientsLink.to : "/customers";
  const selectedLifecycle=inactivePendingOnly&&(filters.billingStatus==="pending"||filters.billingStatus==="inactive")?clientLifecycleLinks[filters.billingStatus]:null;
  const directoryTitle = inactivePendingOnly ? (language==="bn"?(selectedLifecycle??inactivePendingClientsLink).bn:(selectedLifecycle??inactivePendingClientsLink).label) : t("Client List");
  const allStatusChoices = directoryStatusOptions(filterOptions.billingStatuses,language==="bn");
  const statusChoices = inactivePendingOnly
    ? ["pending","inactive"].flatMap(status=>allStatusChoices.filter(choice=>choice.value===status))
    : allStatusChoices;
  const navigate=useNavigate();
  const revalidator = useRevalidator();
  const navigation=useNavigation();
  useStaffListRefresh({revalidator,navigation,root:'[data-billing-reference-workspace="clients"]',revision:data});
  const canSelect = canBulk || canSync || canNotify || canBillingView;
  const receiveAction = listView.items.find(item => item.id === "receive");
  const mayCollect = Boolean(canPay && canViewPayments && receiveAction);
  const sourceFieldVisible = (id: string) => listView.items.some(item => item.id === id && item.place === "column");
  const canShowNetworkDetails = canNetworkDetails && sourceFieldVisible("c18") && sourceFieldVisible("c19");
  const canShowPresence = sourceFieldVisible("c19") && sourceFieldVisible("c20");
  // A read-only status remains available when the separate control field is
  // denied/disabled. The normal combined control is rendered only once.
  const referenceClient=listView.rosterOrder==="reference"||(!listView.rosterOrder&&listView.revision===0);
  const rosterGroups = clientGroups.map(group=>group.id==="control"&&!sourceFieldVisible("c23")?{...group,columns:[19]}:group).map(g=>referenceClient?{...g,label:({identity:"Client",package:"Package",status:"Payment",network:"IP & MAC",control:"Connection",actions:"Actions",payment:"Expiry / Payment Date"} as Record<string,string>)[g.id]||g.label}:g);
  const [selected, setSelected] = useState<number[]>([]);
  const [bulkOpen,setBulkOpen]=useState(false);
  const [filterDrawer,setFilterDrawer]=useState(false),[expandedCards,setExpandedCards]=useState<number[]>([]);
  const [bulkAction, setBulkAction] = useState("set-status");
  const [bulkValue, setBulkValue] = useState("inactive");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkMessage, setBulkMessage] = useState("");
  const [bulkDistrict, setBulkDistrict] = useState("");
  const [bulkUpazila, setBulkUpazila] = useState("");
  const pageIds = data.map((customer: any) => Number(customer.id));
  const pageSelectableIds = pageIds.slice(0, 100);
  const allSelected = pageSelectableIds.length > 0 && pageSelectableIds.every((id: number) => selected.includes(id));
  const toggleCustomerSelection = (id: number, checked: boolean) => {
    if (!checked) {
      setSelected((current) => current.filter((selectedId) => selectedId !== id));
      setBulkMessage("");
      return;
    }
    if (selected.includes(id)) return;
    if (selected.length >= 100) {
      setBulkMessage(t("Bulk actions and status sync are limited to 100 clients at a time."));
      return;
    }
    setBulkMessage("");
    setSelected((current) => current.length < 100 ? [...new Set([...current, id])] : current);
  };
  const togglePageSelection = (checked: boolean) => {
    if (!checked) {
      setSelected((current) => current.filter((id) => !pageIds.includes(id)));
      setBulkMessage("");
      return;
    }
    const candidates = pageSelectableIds.filter((id) => !selected.includes(id));
    const additions = candidates.slice(0, Math.max(0, 100 - selected.length));
    setSelected((current) => [...new Set([...current, ...additions])].slice(0, 100));
    setBulkMessage(additions.length < candidates.length ? t("Selection limited to 100 clients at a time.") : "");
  };
  const runBulk = async () => {
    if (!selected.length || selected.length > 100) { setBulkMessage(t("Select between 1 and 100 clients.")); return; }
    const payload: Record<string, unknown> = { action: bulkAction, ids: selected };
    if (bulkAction === "set-status") payload.status = bulkValue;
    if (bulkAction === "set-box") payload.boxId = Number(bulkValue);
    if (bulkAction === "assign-employee") payload.staffId = Number(bulkValue);
    if (bulkAction === "extend-expiry") payload.days = Number(bulkValue);
    if (bulkAction === "set-profile") payload.profile = bulkValue;
    if (bulkAction === "set-package") payload.packageId = Number(bulkValue);
    if (bulkAction === "set-vip") payload.vip = bulkValue === "true";
    if (bulkAction === "set-district" || bulkAction === "set-thana") {
      payload.action = "set-location";
      payload.field = bulkAction === "set-district" ? "district" : "upazila";
      payload.value = bulkAction === "set-district" ? bulkDistrict.trim() : bulkUpazila.trim();
    }
    setBulkBusy(true); setBulkMessage("");
    try {
      const response = await fetch("/api/customers/bulk", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const result = await response.json() as {message?:string;updated?:number};
      if (!response.ok) throw new Error(result.message || t("Bulk update failed"));
      setBulkMessage(t("{count} client records updated and audited.").replace("{count}",String(result.updated))); setSelected([]); window.location.reload();
    } catch (error) { setBulkMessage(error instanceof Error ? error.message : t("Bulk update failed")); }
    finally { setBulkBusy(false); }
  };

  const money = (value: number | string) =>
    "৳" + Number(value || 0).toLocaleString("en-BD");
  const formatTrafficRate = (value: unknown) => {
    const bps = Number(value);
    if (!Number.isFinite(bps) || bps < 0) return "—";
    const units = ["bps", "Kbps", "Mbps", "Gbps"];
    let rate = bps, unit = 0;
    while (rate >= 1000 && unit < units.length - 1) { rate /= 1000; unit++; }
    return `${rate.toFixed(unit === 0 ? 0 : 2)} ${units[unit]}`;
  };

  const directoryParams = (number: number) => {
    const params = new URLSearchParams();
    params.set("page", String(number));
    params.set("limit", limit);
    if (search) params.set("q", search);
    if (status) params.set("status", status);
    if (sort !== "default") params.set("sort", sort);
    if (sort !== "default") params.set("dir", direction);
    const entries: Array<[string,string]> = [
      ["registered",filters.registered],["pop_linked",filters.popLinked],["expiring",filters.expiring],
      ["server",filters.server],["protocol",filters.protocol],["profile",filters.profile],
      ["zone",filters.zone],["sub_zone",filters.subZone],["box",filters.box],["package",filters.packageId],
      ["client_type",filters.clientType],["connection_type",filters.connectionType],["billing_status",filters.billingStatus],
      ["connection_status",filters.connectionStatus],["assigned_to",filters.assignedTo],["expire_from",filters.expireFrom],["expire_to",filters.expireTo],
      ["payment_status",filters.paymentStatus],["internet_state",filters.internetState],
      ["router",filters.routerId],["branch",filters.branchId],["pop",filters.popId],["attention",filters.attention],
    ];
    for (const [key,value] of entries) if (value) params.set(key,value);
    return params;
  };
  const pageUrl = (number: number) => `${directoryPath}?${directoryParams(number).toString()}`;
  function filterUrl(changes:Record<string,string>){
    const query=directoryParams(1);
    for(const [key,value] of Object.entries(changes)){
      if(value)query.set(key,value);else query.delete(key);
    }
    return directoryPath+"?"+query.toString();
  }
  const activeFilters=[
    {key:"registered",label:"Registration month",value:filters.registered},
    {key:"pop_linked",label:"POP",value:filters.popLinked,name:t("Total POP Clients")},
    {key:"expiring",label:"Expiry",value:filters.expiring,name:t("Expiring in 3 Days")},
    {key:"q",label:"Search",value:search},{key:"router",label:"Router",value:filters.routerId,name:filterOptions.routers?.find((row:any)=>String(row.id)===filters.routerId)?.name},
    {key:"branch",label:"Branch",value:filters.branchId,name:filterOptions.branches?.find((row:any)=>String(row.id)===filters.branchId)?.name},
    {key:"pop",label:"POP",value:filters.popId,name:filterOptions.pops?.find((row:any)=>String(row.id)===filters.popId)?.name},
    {key:"zone",label:"Zone",value:filters.zone,name:filterOptions.zones.find((row:any)=>String(row.id)===filters.zone)?.name},
    {key:"sub_zone",label:"Sub Zone",value:filters.subZone,name:filterOptions.subZones.find((row:any)=>String(row.id)===filters.subZone)?.name},
    {key:"package",label:"Package",value:filters.packageId,name:filterOptions.packages.find((row:any)=>String(row.id)===filters.packageId)?.name},
    {key:"status",label:"Status",value:status},{key:"connection_status",label:"Connection",value:filters.connectionStatus},
    {key:"payment_status",label:"Payment",value:filters.paymentStatus},{key:"internet_state",label:"Internet",value:filters.internetState},
    {key:"attention",label:"Summary",value:filters.attention,name:filters.attention==="disabled"?t("Disabled"):t("Expired / Due")},
    {key:"server",label:"Server",value:filters.server},{key:"profile",label:"Profile",value:filters.profile},{key:"protocol",label:"Protocol",value:filters.protocol},
    {key:"box",label:"Box",value:filters.box},{key:"assigned_to",label:"Assigned To",value:filters.assignedTo},
    {key:"client_type",label:"Client Type",value:filters.clientType},{key:"connection_type",label:"Connection Type",value:filters.connectionType},
    {key:"billing_status",label:"Billing Status",value:filters.billingStatus},{key:"expire_from",label:"Expiry from",value:filters.expireFrom},{key:"expire_to",label:"Expiry to",value:filters.expireTo},
  ].filter(item=>Boolean(item.value));
  const pageWindowStart = Math.max(1, Math.min(page - 2, totalPages - 4));
  const pageWindowEnd = Math.min(totalPages, pageWindowStart + 4);
  const sortUrl = (key: string) => {
    const params = directoryParams(1);
    params.set("sort",key);
    params.set("dir",sort===key&&direction==="asc"?"desc":"asc");
    return `${directoryPath}?${params.toString()}`;
  };
  const downloadCsv = () => {
    const headers = ["Customer Code","PPPoE Username","Client Name","Mobile","Zone","Sub Zone","Box","Client Type","Connection Type","Registered Address","Package","Speed Mbps","MikroTik Profile","Device MAC / Serial","Expire Date","Monthly Bill","Received","VAT","Due","Advance","Payment Date","Server","MikroTik Status","Last Seen","Billing Status","Client Status"].map(t);
    const rows = (data as any[]).map((c:any) => [c.client_code,c.username,c.name,c.mobile_number||c.phone,c.zone_name,c.sub_zone_name,c.box_name,c.client_type,c.connection_type,c.present_address||c.address,c.package_name,c.speed_mbps,c.mikrotik_profile,c.device_serial,c.expire_date,c.monthly_bill,c.received,t("Not tracked"),c.due,c.advance,c.last_payment,c.server_name,c.connection_status,c.last_online_at,c.billing_status,c.status]);
    const csv = "\uFEFF" + [headers,...rows].map((row:any[]) => row.map(value => `"${String(value??"").replaceAll('"','""')}"`).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
    const anchor = document.createElement("a"); anchor.href=url; anchor.download=`clients-page-${page}.csv`; anchor.click(); URL.revokeObjectURL(url);
  };
  const downloadExcel = () => {
    const headers = ["Customer Code","PPPoE Username","Client Name","Mobile","Zone","Sub Zone","Box","Client Type","Connection Type","Registered Address","Package","Speed Mbps","MikroTik Profile","Device MAC / Serial","Expire Date","Monthly Bill","Received","VAT","Due","Advance","Payment Date","Server","MikroTik Status","Last Seen","Billing Status","Client Status"].map(t);
    const rows = (data as any[]).map((c:any) => [c.client_code,c.username,c.name,c.mobile_number||c.phone,c.zone_name,c.sub_zone_name,c.box_name,c.client_type,c.connection_type,c.present_address||c.address,c.package_name,c.speed_mbps,c.mikrotik_profile,c.device_serial,c.expire_date,c.monthly_bill,c.received,t("Not tracked"),c.due,c.advance,c.last_payment,c.server_name,c.connection_status,c.last_online_at,c.billing_status,c.status]);
    const escape = (value:unknown) => String(value??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/\"/g,"&quot;");
    const row = (values:unknown[]) => "<Row>"+values.map(value=>"<Cell><Data ss:Type=\"String\">"+escape(value)+"</Data></Cell>").join("")+"</Row>";
    const workbook = '<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Clients"><Table>'+row(headers)+rows.map(row).join("")+'</Table></Worksheet></Workbook>';
    const url = URL.createObjectURL(new Blob(["\uFEFF"+workbook],{type:"application/vnd.ms-excel;charset=utf-8"}));
    const anchor = document.createElement("a"); anchor.href=url; anchor.download=`clients-page-${page}.xls`; anchor.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  const downloadInvoices = () => {
    if (!selected.length || !canBillingView) return;
    window.open("/billing/invoices/print?customer_ids="+selected.slice(0,100).join(","),"_blank","noopener,noreferrer");
  };
  const notifySelected = async (channel:"sms"|"email") => {
    if (!selected.length || !canNotify || bulkBusy) return;
    const label = channel === "sms" ? "SMS" : "Email";
    if (!window.confirm(t("Queue a {channel} notice for the latest unpaid or partially paid invoices of {count} selected clients? This will not create an invoice or payment.").replace("{channel}",label).replace("{count}",String(selected.length)))) return;
    setBulkBusy(true);
    try {
      const response = await fetch("/api/billing-notifications",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({ids:selected,channel})});
      const result = await response.json() as {success?:boolean;message?:string;error?:string;queued?:number;already_queued?:number;already_sent?:number;no_invoice?:number;no_contact?:number;failed?:number};
      if (!response.ok || !result.success) throw new Error(result.error||result.message||t("{channel} request failed").replace("{channel}",label));
      window.alert(`${result.message||t("Notification request processed.")}\n${t("Queued")}: ${result.queued||0} · ${t("Already queued")}: ${result.already_queued||0} · ${t("Already sent")}: ${result.already_sent||0} · ${t("No due invoice")}: ${result.no_invoice||0} · ${t("Missing contact")}: ${result.no_contact||0}${result.failed?" · "+t("Failed")+": "+result.failed:""}`);
      revalidator.revalidate();
    } catch (error) { window.alert(error instanceof Error?error.message:t("{channel} request failed").replace("{channel}",label)); }
    finally { setBulkBusy(false); }
  };
  const downloadInvoicesDisabled = !selected.length || !canBillingView;


  return (
    <div data-staff-list-root="clients" style={listConnectionStyle(listView)} {...billingReferenceWorkspaceAttrs("clients",true,filters.billingStatus)} className="customers-page customer-workspace" data-ref-filters={filterDrawer} data-erp-style="item:client-workspace">


      <nav className="roster-breadcrumb" aria-label={t("Breadcrumb")}><Link to="/">⌂</Link><span>{t("Clients")}</span><span>›</span><strong>{directoryTitle}</strong></nav>
      <header data-staff-head className="customer-header bl-head billing-reference-header">
        <div className="roster-page-title">
          <h1><span className="ref-heading-icon"><ReferenceIcon name="clients"/></span>{directoryTitle}</h1>
          <span className="roster-title-count">{t("Subscriber workspace")} · {t("Service, billing & network")}</span>
        </div>

        <BillingReferenceActions className="customer-reference-actions">
          {configuring&&listView.canManage&&<Link data-menu-key="clients-visible-settings" className="list-config-link" to="/settings/list-layout/clients">⚙ {t("List settings")}</Link>}
          <ListActions compact list="clients" mode="page" view={listView} selected={selected.length} commands={{
            excel:<button onClick={()=>void authorizedExport("clients.export","xls",downloadExcel)}/>,csv:<button onClick={()=>void authorizedExport("clients.export","csv",downloadCsv)}/>,print:<button onClick={()=>void authorizedExport("clients.export","print/pdf",()=>window.print())}/>,
            refresh:<button disabled={revalidator.state!=="idle"} onClick={()=>revalidator.revalidate()}/>,
            download:canBillingView&&<button disabled={downloadInvoicesDisabled} onClick={downloadInvoices}/>,
            sms:canNotify&&smsConfigured&&<button disabled={!selected.length||!smsConfigured||bulkBusy} onClick={()=>void notifySelected("sms")}/>,
            email:canNotify&&<button disabled={!selected.length||!emailConfigured||bulkBusy} onClick={()=>void notifySelected("email")}/>,
            ...Object.fromEntries(Object.keys(bulkActions).map(key=>["bulk-"+key,canBulk&&<button disabled={!selected.length} onClick={()=>{
              setBulkAction(key);setBulkValue(key==="set-status"?"inactive":key==="set-vip"?"true":"");setBulkOpen(true);
            }}/>])),
            clear:<button disabled={!selected.length} onClick={()=>{setSelected([]);setBulkMessage("");setBulkOpen(false);}}/>
          }}/>
        </BillingReferenceActions>
      </header>

      <StaffSummaryCards list="clients" owner={preferenceOwner}><section data-staff-kpis className="roster-kpis billing-reference-kpis" aria-label={t("Customer Summary")} data-erp-style="item:client-summary">
        <Link className="roster-kpi" data-menu-key="client-summary-total" data-card-title={t("Total Clients")} data-tone="blue" aria-current={!activeFilters.length?"page":undefined} to={directoryPath}><span className="roster-kpi-icon" aria-hidden="true"><ReferenceIcon name="clients"/></span><span><strong>{stats.presence.available?stats.presence.total.toLocaleString("en-BD"):"—"}</strong><small>{t("Total Clients")}</small></span></Link>
        {canFilterConnection&&<Link className="roster-kpi" data-menu-key="client-summary-online" data-card-title={t("Online Clients")} data-tone="green" aria-current={filters.connectionStatus==="online"?"page":undefined} to={directoryPath+"?connection_status=online"}><span className="roster-kpi-icon" aria-hidden="true"><ReferenceIcon name="online"/></span><span><strong>{stats.presence.available?stats.presence.online?.toLocaleString("en-BD")||"—":"—"}</strong><small>{t("Online Clients")}</small></span></Link>}
        {canFilterConnection&&<Link className="roster-kpi" data-menu-key="client-summary-offline" data-card-title={t("Offline Clients")} data-tone="red" aria-current={filters.connectionStatus==="offline"?"page":undefined} to={directoryPath+"?connection_status=offline"}><span className="roster-kpi-icon" aria-hidden="true"><ReferenceIcon name="offline"/></span><span><strong>{stats.presence.available?stats.presence.offline?.toLocaleString("en-BD")||"—":"—"}</strong><small>{t("Offline Clients")}</small></span></Link>}
        {!inactivePendingOnly&&stats.active!=null&&<Link className="roster-kpi" data-menu-key="client-summary-active" data-card-title={t("Active")} data-tone="purple" aria-current={filters.billingStatus==="active"?"page":undefined} to={directoryPath+"?billing_status=active"}><span className="roster-kpi-icon" aria-hidden="true"><ReferenceIcon name="paid"/></span><span><strong>{stats.active.toLocaleString("en-BD")}</strong><small>{t("Active")}</small></span></Link>}
        {canFilterAttention&&<Link className="roster-kpi" data-menu-key="client-summary-attention" data-card-title={t("Expired / Due")} data-tone="amber" aria-current={filters.attention==="expired_due"?"page":undefined} to={directoryPath+"?attention=expired_due"} title={t("Expired service date or unpaid invoice balance")}><span className="roster-kpi-icon" aria-hidden="true"><ReferenceIcon name="clock"/></span><span><strong>{stats.expiredDue?.toLocaleString("en-BD")??"—"}</strong><small>{t("Expired / Due")}</small></span></Link>}
        <Link className="roster-kpi" data-menu-key="client-summary-disabled" data-card-title={t("Disabled")} data-tone="purple" aria-current={filters.attention==="disabled"?"page":undefined} to={directoryPath+"?attention=disabled"} title={t("Blocked or deactivated client accounts")}><span className="roster-kpi-icon" aria-hidden="true"><ReferenceIcon name="disabled"/></span><span><strong>{stats.disabled?.toLocaleString("en-BD")??"—"}</strong><small>{t("Disabled")}</small></span></Link>
      {stats.newThisMonth!=null&&<div className="roster-kpi" data-menu-key="client-summary-new-month" data-card-title={t("New this month")} data-optional-card><span className="roster-kpi-icon" aria-hidden="true">＋</span><span><strong>{Number(stats.newThisMonth).toLocaleString("en-BD")}</strong><small>{t("New this month")}</small></span></div>}</section></StaffSummaryCards>
      <nav data-staff-filters className="roster-filterbar billing-reference-filters" data-filters-open={filterDrawer} aria-label={t("Client filters")} data-erp-style="item:client-filters"><BillingReferenceQuickFilters label={t("Client quick filters")} className="roster-tabs"><Link to={filterUrl({registered:"",pop_linked:"",expiring:"",expire_from:"",expire_to:"",billing_status:"",status:"",connection_status:"",payment_status:"",internet_state:"",attention:""})} aria-current={!filters.registered&&!filters.popLinked&&!filters.expiring&&!filters.billingStatus&&!status&&!filters.connectionStatus&&!filters.paymentStatus&&!filters.internetState&&!filters.attention?"page":undefined}>{t("All")}</Link>
          {canFilterConnection&&<Link to={filterUrl({connection_status:"online",payment_status:"",attention:""})} aria-current={filters.connectionStatus==="online"?"page":undefined}>{t("Online")}</Link>}
          {canFilterConnection&&<Link to={filterUrl({connection_status:"offline",payment_status:"",attention:""})} aria-current={filters.connectionStatus==="offline"?"page":undefined}>{t("Offline")}</Link>}
          {filterPayments&&<Link to={filterUrl({payment_status:"unpaid",connection_status:"",attention:""})} aria-current={filters.paymentStatus==="unpaid"?"page":undefined}>{t("Due")}</Link>}
          {sourceFieldVisible("c22")&&(["pending","free","inactive"] as const).filter(key=>!inactivePendingOnly||key!=="free").map(key=>
            <Link key={key} data-client-status-tab={key} aria-current={filters.billingStatus===key?"page":undefined}
              to={filterUrl({billing_status:key,status:"",payment_status:"",connection_status:"",internet_state:"",attention:""})}>
              {t(key==="pending"?"Pending":key==="free"?"Free":"Inactive")}
            </Link>)}
        </BillingReferenceQuickFilters><BillingReferenceFilterControls className="client-reference-filter-controls">
        <div className="list-search"><UnifiedSearchBar data-list-search form="client-list-filters" aria-label={t("Search")} name="q" key={search} defaultValue={search} maxLength={100} placeholder={t(canSearchMac?"Name / PPPoE / mobile / IP / MAC":canNetworkDetails?"Name / PPPoE / mobile / IP":"Name / code / PPPoE / mobile")} /></div>
        <button type="button" className="ref-client-filter" aria-expanded={filterDrawer} onClick={()=>setFilterDrawer(v=>!v)}>{t("Filter")}</button>
        {canFilterServer&&<select form="client-list-filters" name="router" aria-label={t("Router")} value={filters.routerId||""} onChange={e=>navigate(filterUrl({router:e.target.value}))}><option value="">{t("All Routers")}</option>{(filterOptions.routers||[]).filter((row:any)=>(!filters.branchId||String(row.branch_id)===filters.branchId)&&(!filters.popId||String(row.pop_id)===filters.popId)).map((row:any)=><option key={row.id} value={row.id}>{row.name} · #{row.id}</option>)}</select>}
        <select form="client-list-filters" name="zone" aria-label={t("Zone")} value={filters.zone} onChange={e=>navigate(filterUrl({zone:e.target.value,sub_zone:"",box:""}))}><option value="">{t("All Zones")}</option>{filterOptions.zones.map((row:any)=><option key={row.id} value={row.id}>{row.name}</option>)}</select>
        <select form="client-list-filters" name="sub_zone" aria-label={t("Sub Zone")} value={filters.subZone} onChange={e=>navigate(filterUrl({sub_zone:e.target.value,box:""}))}><option value="">{t("All Sub Zones")}</option>{filterOptions.subZones.filter((row:any)=>!filters.zone||String(row.parent_id)===filters.zone).map((row:any)=><option key={row.id} value={row.id}>{row.name}</option>)}</select>
        {canFilterServer&&<select form="client-list-filters" name="branch" aria-label={t("Branch")} value={filters.branchId||""} onChange={e=>navigate(filterUrl({branch:e.target.value,pop:"",router:""}))}><option value="">{t("All Branches")}</option>{(filterOptions.branches||[]).map((row:any)=><option key={row.id} value={row.id}>{row.name}</option>)}</select>}
        {canFilterServer&&<select form="client-list-filters" name="pop" aria-label={t("POP")} value={filters.popId||""} onChange={e=>navigate(filterUrl({pop:e.target.value,router:""}))}><option value="">{t("All POPs")}</option>{(filterOptions.pops||[]).filter((row:any)=>!filters.branchId||String(row.branch_id)===filters.branchId).map((row:any)=><option key={row.id} value={row.id}>{row.name}</option>)}</select>}
        <select form="client-list-filters" name="package" aria-label={t("Package")} value={filters.packageId} onChange={e=>navigate(filterUrl({package:e.target.value}))}><option value="">{t("All Packages")}</option>{filterOptions.packages.map((row:any)=><option key={row.id} value={row.id}>{row.name}</option>)}</select>
        {sourceFieldVisible("c22")&&<select form="client-list-filters" name="billing_status" aria-label={t("Billing Status")} value={filters.billingStatus} onChange={e=>navigate(filterUrl({billing_status:e.target.value,attention:""}))}>
          <option value="">{t("All client statuses")}</option>
          {statusChoices.map(option=><option key={option.value} value={option.value}>{option.label||option.value}</option>)}
        </select>}
        
        <ListColumns list="clients" view={listView} owner={preferenceOwner}/></BillingReferenceFilterControls></nav>
      <div className="client-workspace-context">
        <span>{t("Matching clients")}: <strong>{total.toLocaleString("en-BD")}</strong>{activeFilters.length>0&&<> · {activeFilters.length} {t("filters")}</>}</span>
        {canFilterConnection&&<Link data-menu-key="client-summary-unknown" to={directoryPath+"?connection_status=unknown"} title={t("Unverified or stale")}>{t("Unknown / Stale Clients")}: {stats.presence.available?stats.presence.unknown?.toLocaleString("en-BD")||"—":"—"}</Link>}
        {revalidator.state!=="idle"&&<span role="status">{t("Refreshing…")}</span>}
      </div>
      {activeFilters.length>0&&<nav className="client-active-filters" aria-label={t("Active filters")}>{activeFilters.map(item=><Link key={item.key} data-menu-key={"client-remove-filter-"+item.key} to={filterUrl({[item.key]:"",...(item.key==="zone"?{sub_zone:"",box:""}:item.key==="sub_zone"?{box:""}:item.key==="branch"?{pop:"",router:""}:item.key==="pop"?{router:""}:{})})} aria-label={t("Remove filter")+": "+t(item.label)}>{t(item.label)}: {item.name||item.value}<span aria-hidden="true">×</span></Link>)}<Link className="client-clear-filters" data-menu-key="client-clear-filters" to={directoryPath}>{t("Clear all")}</Link></nav>}
      {networkSearchAvailable===false&&<p className="client-workspace-alert" role="status">{t("Verified IP / MAC search is temporarily unavailable. Text search remains available.")}</p>}
      <div className="customer-card">
        <Form id="client-list-filters" method="get" action={directoryPath} style={{display:"grid",gap:12}}>
          <details className="list-filters">
            <summary style={{cursor:"pointer",color:"#21465e",fontWeight:700,fontSize:13}}>{t("Advanced Filters")}</summary>
                  <nav className="client-quick-filters" aria-label={t("Quick client filters")}>
        {filterInternet && <div role="group" aria-label={t("Internet ON/OFF")}>
          {["on","off"].map(state=><Link key={state} data-menu-key={"client-internet-"+state} aria-pressed={filters.internetState===state} title={t("Router-confirmed Internet setting")} to={filterUrl({internet_state:filters.internetState===state?"":state})}>{t(state==="on"?"Internet ON":"Internet OFF")}</Link>)}
        </div>}
        {filterPayments && <div role="group" aria-label={t("Payment Status")}>
          {["paid","partial","unpaid"].map(state=><Link key={state} data-menu-key={"client-payment-"+state} aria-pressed={filters.paymentStatus===state} to={filterUrl({payment_status:filters.paymentStatus===state?"":state})}>{t(state==="paid"?"Paid":state==="partial"?"Partially paid":"Unpaid")}</Link>)}
        </div>}
        {([
          {label:"All",params:{}},
          {label:"Online",params:{connection_status:"online"}},
          {label:"Offline",params:{connection_status:"offline"}},
          {label:"Blocked",params:{status:"blocked"}},
          {label:"Deactivated",params:{status:"deactivated"}},
          {label:"Waiver Clients",params:{status:"waiver"}},
          {label:"Expiring Soon",params:{expire_from:new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date()),expire_to:new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(Date.now()+7*86400000))}}
        ] as const).filter(item=>canFilterConnection||!["Online","Offline"].includes(item.label)).map(item=>{
          const current=directoryParams(1);
          ["page","connection_status","status","expire_from","expire_to","attention"].forEach(key=>current.delete(key));
          if(item.label==="All"){current.delete("payment_status");current.delete("internet_state");}
          Object.entries(item.params).forEach(([key,value])=>current.set(key,value));
          const active=item.label==="All"?!status&&!filters.connectionStatus&&!filters.expireFrom&&!filters.expireTo&&!filters.paymentStatus&&!filters.internetState:item.label==="Online"?filters.connectionStatus==="online":item.label==="Offline"?filters.connectionStatus==="offline":"status" in item.params?status===item.params.status:!!filters.expireFrom&&!!filters.expireTo;
          return <Link key={item.label} to={`${directoryPath}?${current.toString()}`} aria-current={active?"page":undefined} style={{padding:"9px 14px",borderRadius:999,border:active?"1px solid #0f5c89":"1px solid #d5e2eb",background:active?"#e6f4fb":"#fff",color:"#21465e",fontSize:12,fontWeight:700,textDecoration:"none"}}>{t(item.label)}</Link>;
        })}
      </nav>
            <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10,marginTop:12}}>
              {canFilterServer&&<label style={filterLabel}>{t("Server")}<select name="server" defaultValue={filters.server} style={filterControl}><option value="">{t("All Servers")}</option>{filterOptions.servers.map((x:any)=><option key={x.value} value={x.value}>{x.label||x.value}</option>)}</select></label>}
              <label style={filterLabel}>{t("Protocol Type")}<select name="protocol" defaultValue={filters.protocol} style={filterControl}><option value="">{t("All Protocols")}</option>{filterOptions.protocols.map((x:any)=><option key={x.value} value={x.value}>{x.label||x.value}</option>)}</select></label>
              <label style={filterLabel}>{t("Profile")}<select name="profile" defaultValue={filters.profile} style={filterControl}><option value="">{t("All Profiles")}</option>{filterOptions.profiles.map((x:any)=><option key={x.value} value={x.value}>{x.value}</option>)}</select></label>
              <label style={filterLabel}>{t("Box")}<select name="box" defaultValue={filters.box} style={filterControl}><option value="">{t("All Boxes")}</option>{filterOptions.boxes.map((x:any)=><option key={x.id} value={x.id}>{x.zone_name} / {x.sub_zone_name} / {x.name}</option>)}</select></label>
              {sourceFieldVisible("c5")&&<label style={filterLabel}>{t("Client Type")}<select name="client_type" defaultValue={filters.clientType} style={filterControl}><option value="">{t("All Client Types")}</option>{filterOptions.clientTypes.map((x:any)=><option key={x.value} value={x.value}>{x.label||x.value}</option>)}</select></label>
              }<label style={filterLabel}>{t("Connection Type")}<select name="connection_type" defaultValue={filters.connectionType} style={filterControl}><option value="">{t("All Connection Types")}</option>{filterOptions.connectionTypes.map((x:any)=><option key={x.value} value={x.value}>{x.label||x.value}</option>)}</select></label>
              {canFilterConnection&&<label style={filterLabel}>{t("MikroTik Status")}<select name="connection_status" defaultValue={filters.connectionStatus} style={filterControl}><option value="">{t("All Live Statuses")}</option><option value="online">{t("Online")}</option><option value="offline">{t("Offline")}</option><option value="unknown">{t("Unknown / stale")}</option></select></label>}
              <label style={filterLabel}>{t("Assigned To")}<select name="assigned_to" defaultValue={filters.assignedTo} style={filterControl}><option value="">{t("All Staff")}</option>{filterOptions.staff.map((x:any)=><option key={x.id} value={x.name}>{x.name}</option>)}</select></label>
              <label style={filterLabel}>{t("Expire Date From")}<input type="date" name="expire_from" defaultValue={filters.expireFrom} style={filterControl}/></label>
              <label style={filterLabel}>{t("Expire Date To")}<input type="date" name="expire_to" defaultValue={filters.expireTo} style={filterControl}/></label>
            </div>
            <div className="list-tools"><button type="submit">{t("Apply Filters")}</button><Link to={directoryPath}>{t("Clear")}</Link></div>
          </details>
          <input type="hidden" name="page" value="1"/>
          <input type="hidden" name="status" value={status}/>
          {filters.registered&&<input type="hidden" name="registered" value={filters.registered}/>}
          {filters.popLinked&&<input type="hidden" name="pop_linked" value={filters.popLinked}/>}
          {filters.expiring&&<input type="hidden" name="expiring" value={filters.expiring}/>}
          {filters.attention&&<input type="hidden" name="attention" value={filters.attention}/>}
          {filters.paymentStatus&&<input type="hidden" name="payment_status" value={filters.paymentStatus}/>}
          {filters.internetState&&<input type="hidden" name="internet_state" value={filters.internetState}/>}
          {sort!=="default"&&<input type="hidden" name="sort" value={sort}/>}<input type="hidden" name="dir" value={direction}/>
        </Form>
      </div>

      {canBulk && selected.length>0 && bulkOpen && listView.items.some(i=>i.id==="bulk-"+bulkAction) && <section className="customer-card list-selected"><h2>{t(listView.items.find(i=>i.id==="bulk-"+bulkAction)?.label||"Bulk Client Operations")}</h2><div className="list-tools">
        {bulkAction === "set-status" && <select value={bulkValue} onChange={e=>setBulkValue(e.target.value)} style={{padding:10,border:"1px solid #cbd5e1",borderRadius:8}}><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option></select>}
        {bulkAction === "set-box" && <select value={bulkValue} onChange={e=>setBulkValue(e.target.value)} style={{padding:10,border:"1px solid #cbd5e1",borderRadius:8}}><option value="">{t("Choose Box")}</option>{boxes.map((b:any)=><option key={b.id} value={b.id}>{b.zone_name} / {b.sub_zone_name} / {b.name}</option>)}</select>}
        {bulkAction === "set-district" && <input value={bulkDistrict} onChange={e=>setBulkDistrict(e.target.value)} maxLength={120} placeholder={t("District")} style={{padding:10,border:"1px solid #cbd5e1",borderRadius:8}}/>}
        {bulkAction === "set-thana" && <input value={bulkUpazila} onChange={e=>setBulkUpazila(e.target.value)} maxLength={120} placeholder={t("Upazila / Thana")} style={{padding:10,border:"1px solid #cbd5e1",borderRadius:8}}/>}
        {bulkAction === "assign-employee" && <select value={bulkValue} onChange={e=>setBulkValue(e.target.value)} style={{padding:10,border:"1px solid #cbd5e1",borderRadius:8}}><option value="">{t("Choose employee")}</option>{staff.map((s:any)=><option key={s.id} value={s.id}>{s.name}</option>)}</select>}
        {bulkAction === "set-package" && <select value={bulkValue} onChange={e=>setBulkValue(e.target.value)} style={{padding:10,border:"1px solid #cbd5e1",borderRadius:8}}><option value="">{t("Choose package")}</option>{filterOptions.packages.map((p:any)=><option key={p.id} value={p.id}>{p.name} · {p.speed_mbps} Mbps · ৳{p.price}</option>)}</select>}
        {bulkAction === "set-profile" && <select value={bulkValue} onChange={e=>setBulkValue(e.target.value)} style={{padding:10,border:"1px solid #cbd5e1",borderRadius:8}}><option value="">{t("Choose profile")}</option><option value="Home">{t("Home")}</option><option value="Corporate">{t("Corporate")}</option><option value="SME">{t("SME")}</option><option value="Reseller">{t("Reseller")}</option></select>}
        {bulkAction === "set-vip" && <select value={bulkValue} onChange={e=>setBulkValue(e.target.value)} style={{padding:10,border:"1px solid #cbd5e1",borderRadius:8}}><option value="true">{t("Mark VIP")}</option><option value="false">{t("Remove VIP")}</option></select>}
        {bulkAction === "extend-expiry" && <label>{t("Days")} <input type="number" min="1" max="365" value={bulkValue} onChange={e=>setBulkValue(e.target.value)} style={{width:80,padding:9,border:"1px solid #cbd5e1",borderRadius:8}}/></label>}
        <button type="button" disabled={bulkBusy || selected.length===0 || selected.length>100 || (bulkAction!=="extend-expiry" && !["set-district","set-thana"].includes(bulkAction) && !bulkValue) || (bulkAction==="set-district"&&!bulkDistrict.trim()) || (bulkAction==="set-thana"&&!bulkUpazila.trim())} onClick={()=>void runBulk()} className="customer-btn">{bulkBusy?t("Updating…"):t("Apply to selected")}</button>
        </div></section>}
      {bulkMessage&&<p role="status" className="customer-muted">{bulkMessage}</p>}

      <div data-staff-results className="customer-card">
        <StaffLedgerProvider list="clients" networkFields={ledgerNetwork} showPresence={canShowPresence&&listView.items.some(i=>i.id==="c20"&&i.place==="column"&&i.enabled!==false)} revalidate={revalidator.revalidate} owner={preferenceOwner} view={listView}><StaffListTools list="clients" selectionAction={canSync&&<SelectedSync list="clients" view={listView} ids={selected} onUpdated={()=>{setSelected([]);revalidator.revalidate()}}/>} tableId="customer-list-table" owner={preferenceOwner} allowedSort={allowedSort} limit={limit} title={directoryTitle}/>
        <div className="customer-table-wrap client-roster-wrap" role="region" aria-label={t("Customer List")}>
          <table id="customer-list-table" data-flat-ledger={referenceClient} className="customer-table client-roster-table">
            <thead>
              <tr>
                {canSelect && <th className="roster-select"><input type="checkbox" aria-label={t("Select up to 100 clients on this page")} title={t("Selection is limited to 100 clients at a time")} checked={allSelected} onChange={e=>togglePageSelection(e.target.checked)}/></th>}
                {referenceClient&&canShowPresence&&<th data-list-col="c19" className="ref-client-presence">{t("Status")}</th>}
                <StaffLedgerCells list="clients" view={listView}/><GroupedListCells groups={rosterGroups} list="clients" view={listView}>
                <th><Link to={sortUrl("code")}>{t("Customer Code")} ↕</Link></th>
                <th><Link to={sortUrl("username")}>{t("ID / PPPoE Username")} ↕</Link></th>
                <th>{t("Customer Name")}</th>
                <th>{t("Mobile Number")}</th>
                <th><Link to={sortUrl("zone")}>{t("Zone / Sub Zone / Box")} ↕</Link></th>
                <th>{t("Client Type")}</th>
                <th>{t("Connection Type")}</th>
                <th>{t("Registered Address")}</th>
                <th>{t("Package / Speed")}</th>
                <th>{t("MikroTik Profile")}</th>
                <th>{t("Device MAC / Serial")}</th>
                <th><Link to={sortUrl("expire")}>{t("Expire Date")} ↕</Link></th>
                <th>{t("Monthly Bill")}</th>
                <th>{t("Received")}</th>
                <th title={t("Issued VAT (all invoices)")}>{t("VAT")}</th>
                <th><Link to={sortUrl("due")}>{t("Due")} ↕</Link></th>
                <th>{t("Advance")}</th>
                <th>{t("Payment Date")}</th>
                <th>{t("Server")}</th>
                <th>{t("M.Status / Last Seen")}</th>
                <th>C.Status</th><th>R.Days</th>
                <th>{t("B.Status")}</th>
                <th>{t("Internet ON/OFF")}</th>
                <th>{t("Action")}</th>
                </GroupedListCells>
              </tr>
            </thead>

            <tbody>
              {data.length > 0 ? (
                data.map((customer: any) => (
                  <tr key={customer.id} data-client-id={customer.id} data-ref-expanded={expandedCards.includes(customer.id)}>
                    {canSelect && <td className="roster-select"><input type="checkbox" aria-label={`Select ${customer.name}`} checked={selected.includes(Number(customer.id))} disabled={!selected.includes(Number(customer.id))&&selected.length>=100} onChange={e=>toggleCustomerSelection(Number(customer.id),e.target.checked)}/></td>}
                    {referenceClient&&canShowPresence&&!expandedCards.includes(customer.id)&&<td data-list-col="c19" className="ref-client-presence"><span data-list-col="c20" data-line-state={customer.connection_status}>{t(customer.connection_status==="online"?"Online":customer.connection_status==="offline"?"Offline":"Unverified")}</span></td>}
                    <StaffLedgerCells list="clients" view={listView} row={customer}/><GroupedListCells groups={rosterGroups} list="clients" view={listView} row={customer}>
                    <td><CopyClientValue label={t("Code")} value={customer.client_code}/></td>
                    <td><div className="client-pppoe-line"><CopyClientValue label="PPP" value={customer.username} remote={canShowNetworkDetails?{ip:customer.live_traffic?.live_pppoe_ip,state:customer.live_traffic?.ip_state}:undefined}/>{canRevealSecret&&sourceFieldVisible("c1")&&<ClientSecretToggle customerId={Number(customer.id)} allowed={canRevealSecret}/>}</div></td>
                    <td><div className="roster-identity"><RosterPhoto id={Number(customer.id)} name={String(customer.name||"?")} photo={Number(customer.has_profile_photo)===1} className="roster-avatar"/><Link className="roster-name" to={`/customers/${customer.id}`}>{customer.name||t("Customer")}</Link></div>{canShowNetworkDetails&&<div className="roster-optical-link" data-list-col="c18"><div data-list-col="c19"><ClientNetworkDetails customerId={Number(customer.id)} allowed={canShowNetworkDetails} mode="optical"/></div></div>}</td>
                    <td><div className="roster-phone">{customer.mobile_number||customer.phone||"—"}{whatsAppUrl(customer.mobile_number||customer.phone||"")&&<a href={whatsAppUrl(customer.mobile_number||customer.phone)!} target="_blank" rel="noopener noreferrer" aria-label={t("Open WhatsApp")} title={t("Open WhatsApp")}><BrandIcon brand="whatsapp"/></a>}</div></td>
                    <td><span className="roster-code">⌖ {[customer.zone_name,customer.sub_zone_name,customer.box_name].filter(Boolean).join(" · ")||t("Not assigned")}</span></td>
                    <td>{customer.client_type||"—"}</td>
                    <td>{customer.connection_type||"—"}</td>
                    <td><span className="client-address" title={customer.present_address||customer.address||undefined}>{customer.present_address||customer.address||"—"}</span></td>
                    <td><span className="roster-package">{customer.package_name||t("No package")}{customer.speed_mbps&&!String(customer.package_name||"").toLowerCase().includes(String(customer.speed_mbps)+" mbps")?` · ${customer.speed_mbps} Mbps`:""}</span>{canShowNetworkDetails&&<div className="roster-bandwidth" data-list-col="c18"><div data-list-col="c19"><div className={"roster-traffic "+(customer.connection_status==="online"&&customer.live_traffic?.is_fresh?"is-fresh":"")} title={customer.live_traffic?.sampled_at||t("Waiting for fresh samples from this active PPPoE session")}>↓ {customer.connection_status==="online"&&customer.live_traffic?.is_fresh?formatTrafficRate(customer.live_traffic.download_bps):"—"} · ↑ {customer.connection_status==="online"&&customer.live_traffic?.is_fresh?formatTrafficRate(customer.live_traffic.upload_bps):"—"}{!(customer.connection_status==="online"&&customer.live_traffic?.is_fresh)&&<small> · {t("no fresh sample")}</small>}</div>{customer.connection_status==="online"&&customer.live_traffic?.is_fresh&&<ClientTrafficSparkline history={customer.live_traffic.rate_history||[]} compact/>}<ClientNetworkDetails customerId={Number(customer.id)} allowed={canShowNetworkDetails} mode="traffic" label={t("Live graph")}/></div></div>}</td>
                    <td>{customer.mikrotik_profile||"—"}</td>
                    <td><span className="client-device-id" title={t("Device MAC / Serial")}>{customer.device_serial||"—"}</span>{canShowNetworkDetails&&customer.live_traffic?.live_pppoe_mac&&<span className="client-live-address" data-list-col="c19">{t("Session MAC")}: {customer.live_traffic.live_pppoe_mac}</span>}</td>
                    <td><CustomerBillingSettings customerId={Number(customer.id)} customerName={customer.name} expiry={customer.expire_date} isVip={customer.is_vip===undefined?undefined:Number(customer.is_vip)===1} allowed={listView.items.some(item=>["extend-date","grace-date","edit"].includes(item.id))} from="clients" variant="inline"><span className={"roster-expiry "+(customerRemainingDays(customer.expire_date).startsWith("Expired")?"expired":"")}>{t("Exp")}: {customer.expire_date?String(customer.expire_date).slice(0,10):"—"} {customer.expire_date&&`(${customerRemainingDays(customer.expire_date)})`}</span></CustomerBillingSettings></td>
                    <td><strong>{money(customer.monthly_bill)}</strong>{customer.has_permanent_discount&&<small title={t("Permanent Discount")}> · {t("Permanent Discount")}</small>}</td>
                    <td>{money(customer.received)}</td>
                    <td title={t("Issued VAT (all invoices)")}>{customer.customer_vat==null?"—":Number(customer.customer_vat).toFixed(2)}</td>
                    <td><span className={Number(customer.due)>0?"roster-due":"roster-paid"}>{money(customer.due)}</span></td>
                    <td>{money(customer.advance)}</td>
                    <td>{customer.last_payment||"—"}</td>
                    <td><span className="roster-package" title={customer.directory_router_id?t("Router ID")+": "+customer.directory_router_id:undefined}>◉ {customer.directory_router_name||customer.server_name||t("Not assigned")}</span>{(customer.branch_name||customer.pop_name)&&<span className="client-router-location">{[customer.branch_name,customer.pop_name].filter(Boolean).join(" / ")}</span>}{canShowNetworkDetails&&<span className="client-live-address" data-list-col="c19"><CopyClientValue label="IP" value={customer.live_traffic?.live_pppoe_ip} remote={{ip:customer.live_traffic?.live_pppoe_ip,state:customer.live_traffic?.ip_state}}/></span>}</td>
                    <td>{!sourceFieldVisible("c23")&&canShowPresence&&<span data-list-col="c20"><ConnectionDuration presentation="status" status={customer.connection_status} since={customer.connection_status==="online"?customer.online_since:customer.connection_status==="offline"?customer.offline_since:undefined} history={customer.connection_history} neverLabel={t("Never connected")}/></span>}</td>
                    <td>{/* BEGIN owner-freeze: client-list-observed-badge */}{/* Connection status is displayed once in the Internet control column. */}{/* END owner-freeze: client-list-observed-badge */}</td>
                    <td>{customerRemainingDays(customer.expire_date)}</td>
                    <td><div><ConfiguredBillingStatus options={filterOptions.billingStatuses} value={customer.billing_status} customerId={Number(customer.id)} canEdit={canBulk&&listView.items.some(item=>item.id==="edit")}/>{filterPayments?<BillingStatusAction pendingCount={customer.pending_collection_count} billingStatus={customer.billing_status} customerId={Number(customer.id)} customerCode={customer.client_code||customer.username||""} customerName={customer.name||""} phone={customer.mobile_number||customer.phone||undefined} due={customer.due} received={customer.received} expiry={customer.expire_date} status={customer.list_payment_status||"no-invoice"} style={{color:receiveAction?.text||undefined,background:receiveAction?.background||undefined}} allowed={mayCollect} canViewPayments={canViewPayments} canEditPayment={canEditPayment}/>:null}</div></td>
                    <td>{/* BEGIN owner-freeze: client-list-internet-control */}<CustomerConnectionControl customerId={Number(customer.id)} customerName={customer.name||""} customerCode={customer.client_code||customer.username||""} observedStatus={canShowPresence?customer.connection_status:undefined} connectionHistory={canShowPresence?customer.connection_history:undefined} onlineSince={canShowPresence?customer.online_since:undefined} offlineSince={canShowPresence?customer.offline_since:undefined} statusVisible={canShowPresence} statusSourceColumns={["c19","c20"]} allowed={canBulk&&canSync} lazy compact presentation="list"/>{/* END owner-freeze: client-list-internet-control */}</td>
                    <td><div className="client-quick">{listView.items.some(item=>item.id==="package-scheduler")&&<Link className="btn-3d" data-client-action="package" title={t("Package Change")} to={"/customers/scheduler?customer_id="+customer.id+"&kind=package"}><QuickIcon path="M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10"/><span>{t("Package Change")}</span></Link>}{filterPayments&&Number(customer.due)>0&&<Link className="btn-3d" data-variant="plum" data-client-action="due" title={t("Due Invoice")} to={"/customers/"+customer.id+"?tab=invoices"}><QuickIcon path="M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6"/><span>{t("Due Invoice")}</span></Link>}</div><ListActions rowDetails={<button type="button" className="ref-client-expand roster-details-item" aria-expanded={expandedCards.includes(customer.id)} aria-label={t("Card details")+" · "+customer.name} onClick={event=>{const menu=event.currentTarget.closest("details");if(menu)menu.open=false;setExpandedCards(ids=>ids.includes(customer.id)?ids.filter(id=>id!==customer.id):[...ids,customer.id]);}}>{expandedCards.includes(customer.id)?t("Hide details"):t("Details")}</button>} list="clients" mode="row" view={listView} row={customer} exclude={["receive"]} commands={{status:canBulk&&<CustomerStatusToggle id={Number(customer.id)} status={String(customer.status||"")} allowed={canBulk}/>}}/></td>
                    </GroupedListCells>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={clientGroups.length+Number(canSelect)} style={{ textAlign: "center", padding: 35 }}>
                    {t("No customers found.")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div></StaffLedgerProvider>

        <div className="customer-pagination roster-footer">
          <label>{t("Show entries")}<select form="client-list-filters" name="limit" defaultValue={limit} aria-label={t("Show client entries")} onChange={e=>e.currentTarget.form?.requestSubmit()}>{[10,25,50,100,250,500,1000].map(n=><option key={n} value={n}>{n}</option>)}<option value="all">{t("All")}</option></select></label>
          <div className="customer-muted">
            {t("Showing {start} - {end} of {total} entries").replace("{start}",String(total===0?0:(page-1)*pageSize+1)).replace("{end}",String(Math.min(page*pageSize,total))).replace("{total}",String(total))}
          </div>

          <div className="customer-pages">
            <Link
              className={page <= 1 ? "disabled" : ""}
              to={pageUrl(Math.max(1,page - 1))}
            >
              {t("Previous")}
            </Link>
            {Array.from({length:pageWindowEnd-pageWindowStart+1},(_,index)=>pageWindowStart+index).map(number=><Link key={number} className={number===page?"current":""} to={pageUrl(number)}>{number}</Link>)}
            <Link
              className={page >= totalPages ? "disabled" : ""}
              to={pageUrl(Math.min(totalPages,page + 1))}
            >
              {t("Next")}
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

