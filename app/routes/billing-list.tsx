import {displayBdt,displayCalendarDate,displayMobile} from "../lib/display-format";
import {saleScope} from "../lib/pos-sales.server";
import {fillDiscountIndicators,discountSchemaReady} from "../lib/permanent-discount.server";
import {cascade} from "../lib/cascade.server";
import {authorizedExport} from "../lib/transfer-access";
import {useLocalSettingsControls} from "../components/StudioWorkspace";
import { loadPendingCollections } from "../lib/pending-collections.server";
import {allowedLedgerNetwork,ledgerFieldOn} from "../lib/ledger-network";
import {fillLedgerNetwork} from "../lib/ledger-network.server";
import {RosterPhoto,StaffLedgerCells,StaffLedgerProvider} from "../components/StaffLedgerCells";
import {StaffSummaryCards} from "../components/StaffSummaryCards";
import { StaffListTools } from "../components/StaffListTools";
import { BillingReferenceActions, BillingReferenceAddClient, BillingReferenceQuickFilters, BillingReferenceFilterControls, listConnectionStyle, billingReferenceWorkspaceAttrs } from "../components/BillingReferenceListFrame";
import {ReferenceIcon} from "../components/ReferenceDesign";
import {ConfiguredBillingStatus} from "../components/ConfiguredBillingStatus";
import {directoryStatusFilters,directoryStatusOptions} from "../lib/billing-status";
import {billingChoicesSql} from "../lib/configuration-options";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import { CustomerBillingSettings } from "../components/CustomerBillingSettings";
import { bulkActions, columnNames } from "../lib/list-layout";
import { ListColumns, ListActions, SelectedSync, ListActionDisclosure, ListPageDisclosure, GroupedListCells } from "../components/ListColumns";
import {mergeTable,tableSettings} from "../lib/ui-table.server";
import { listForStaff,readListLayout } from "../lib/list-layout.server";
// BEGIN owner-freeze: billing-list-control-import
import { CustomerConnectionControl, CustomerConnectionBulkControl } from "../components/customer-connection-control";
// END owner-freeze: billing-list-control-import
import { BillingStatusAction } from "../components/BillingStatusAction";
import { ClientNetworkDetails, ClientRemoteIpLink, ClientTrafficSparkline } from "../components/ClientNetworkDetails";
import { BrandIcon, PaymentMethodBadge } from "../components/BrandIcon";
import { loadClientConnectionHistory, loadClientNetworkObservations } from "../lib/online-client-monitoring.server";
import { VERIFIED_CUSTOMER_ONU_SQL } from "../lib/verified-customer-onu.server";
import {useStaffListRefresh} from "../components/use-staff-list-refresh";
import { useUiLanguage } from "../lib/use-ui-language";
import { Form, Link, useLoaderData, useSearchParams, useRevalidator, useNavigation } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { useState, type ComponentPropsWithoutRef } from "react";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { getSmsConfig } from "../lib/sms";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { invoiceEmailReady } from "../lib/email";

const billingGroups = [
  {id:"identity",label:"Client / PPPoE / Code",columns:[2,1,0]},
  {id:"contact",label:"Contact & Location",columns:[3,4],secondary:[7]},
  {id:"package",label:"Package & Live Bandwidth",columns:[8,9],secondary:[5,6]},
  {id:"payment",label:"Payment & Expiry",columns:[14,16,10],secondary:[11,12,13,15],labels:[10]},
  {id:"network",label:"Router / OLT / ONU",columns:[17]},
  {id:"control",label:"ON / OFF",columns:[18]},
  {id:"status",label:"Status",columns:[19]},
];
const PAGE_SIZES = [10, 25, 50, 100, 250, 500, 1000];
const textParam = (v: string | null) => (v || "").trim().slice(0, 80);
export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env & AuthEnv;
  // A transient failure in this second session read is not revocation.
  // Preserve real 401/403 decisions while making infrastructure failure retryable.
  const session = await getStaffSession(env, request, false, {throwOnError:true})
    .catch(() => { throw new Response("Session verification temporarily unavailable", {status:503}); });
  if (!session) throw new Response("Unauthorized", { status: 401 });
  if (!hasPermission(session, "billing.view")) throw new Response("Billing view permission required", { status: 403 });
  const db = env.DB;
  const adminScope = session.role === "admin" || session.role === "super_admin";
  const scopeArgs = adminScope ? [] : [session.staffId];
  // Reuse one authenticated customer scope for rows, ledger aggregates and menus.
  // A permission wildcard grants actions, never company-wide Branch/POP access.
  const scopeCte = adminScope ? "" : `WITH visible_billing_customers AS (
    SELECT c.id FROM customers c WHERE ${STAFF_CUSTOMER_SCOPE_SQL}
  ) `;
  const customerScope = adminScope ? "" : " AND c.id IN (SELECT id FROM visible_billing_customers)";
  const invoiceScope = adminScope ? "" : " AND i.customer_id IN (SELECT id FROM visible_billing_customers)";
  const paymentScope = adminScope ? "" : " AND customer_id IN (SELECT id FROM visible_billing_customers)";
  const u = new URL(request.url);
  const currentPeriod = new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka",year:"numeric",month:"2-digit"}).format(new Date());
  const requestedPeriod = u.searchParams.get("period") || currentPeriod;
  if (!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(requestedPeriod)||Number(requestedPeriod.slice(0,4))<2000||Number(requestedPeriod.slice(0,4))>2100) throw new Response("Invalid billing month",{status:400});
  const billingPeriod = requestedPeriod;
  const page = Math.max(1, Math.floor(Number(u.searchParams.get("page")) || 1));
  const uiTable=await tableSettings(db,"billing");
  const layout=await mergeTable(db,"billing",await readListLayout(db,"billing"),uiTable);
  const readable=(label:string)=>{const field=layout.items.find(item=>item.place==="column"&&columnNames.billing[Number(item.id.slice(1))]===label);return !field||[field.permission,field.resourcePermission].every(key=>!key||hasPermission(session,key));};
  const showPhoto=hasPermission(session,"customers.view")&&readable("Customer Name")&&!layout.items.some(item=>item.place==="column"&&item.id==="c"+columnNames.billing.indexOf("Customer Name")&&item.enabled===false);
  const canFilterConnection=readable("M.Status / Last Seen")&&!layout.items.some(item=>item.place==="column"&&item.enabled===false&&columnNames.billing[Number(item.id.slice(1))]==="M.Status / Last Seen");
  const limitRaw = u.searchParams.get("limit") || String(uiTable?.pageSize||50);
  const showAll = limitRaw.toLowerCase() === "all";
  const limitRawNumber = Number(limitRaw) || 50;
  const selectedLimit = PAGE_SIZES.includes(limitRawNumber) ? limitRawNumber : 50;
  const sortOptions:Record<string,string>={username:"c.username",zone:"z.name",expire:"c.expire_date",due:"period_due",name:"c.name COLLATE NOCASE",code:"c.client_code COLLATE NOCASE",package:"p.name COLLATE NOCASE",amount:"period_amount",received:"period_received",state:"period_payment_status",presence:"connection_status",server:"c.server_name COLLATE NOCASE",month:"CASE WHEN period_inv.invoice_count>0 THEN 1 ELSE 0 END",date:"bill_due_date",monthly:"c.monthly_bill",phone:"COALESCE(NULLIF(c.mobile_number,''),c.phone)",clientType:"c.client_type COLLATE NOCASE",connectionType:"c.connection_type COLLATE NOCASE",speed:"p.speed_mbps",advance:"COALESCE(pay.advance,0)",paymentDate:"(SELECT MAX(p2.payment_date) FROM payments p2 JOIN invoices i2 ON i2.id=p2.invoice_id AND i2.customer_id=p2.customer_id WHERE p2.customer_id=c.id AND lower(p2.payment_status)='completed' AND i2.archived_at IS NULL AND i2.status<>'cancelled' AND COALESCE(i2.billing_period,substr(i2.issue_date,1,7))=?)"};
  const sortKey=Object.prototype.hasOwnProperty.call(sortOptions,u.searchParams.get("sort")||"")?u.searchParams.get("sort")!:"default";
  const sortDirection=u.searchParams.get("dir")==="asc"?"ASC":"DESC";
  const {billing,account}=directoryStatusFilters(u.searchParams);
  const canFilterBilling=readable("B.Status")&&!layout.items.some(item=>item.id==="c19"&&item.enabled===false);
  if(billing&&!canFilterBilling)throw new Response("Filter permission required",{status:403});
  const f = {
    q:textParam(u.searchParams.get("q")), method:textParam(u.searchParams.get("payment_method")).toLowerCase(), server:textParam(u.searchParams.get("server")),
    protocol:textParam(u.searchParams.get("protocol")), zone:textParam(u.searchParams.get("zone")),
    sub:textParam(u.searchParams.get("sub_zone")), box:textParam(u.searchParams.get("box")),
    pkg:textParam(u.searchParams.get("package")), billing,
    payment:textParam(u.searchParams.get("payment_status")), live:textParam(u.searchParams.get("connection_status")), connection:textParam(u.searchParams.get("connection_type")),
    client:textParam(u.searchParams.get("client_type")), status:account,
    from:textParam(u.searchParams.get("expire_from")), to:textParam(u.searchParams.get("expire_to"))
  };
  if(f.method && !["cash","bkash","nagad","bank"].includes(f.method.toLowerCase())) throw new Response("Invalid payment method",{status:400});
  if((f.method&&!readable("Payment Date"))||(f.payment&&(!readable("Due")||!readable("Received"))))throw new Response("Filter permission required",{status:403});
  if((f.server&&!readable("Server"))||(f.live&&!canFilterConnection))throw new Response("Filter permission required",{status:403});
  if(sortKey==="due"&&!readable("Due"))throw new Response("Sort permission required",{status:403});
  const sortFields:Record<string,string[]>={name:["Customer Name"],code:["Customer Code"],username:["ID / PPPoE"],zone:["Zone"],package:["Package"],amount:["Monthly Bill"],received:["Received"],due:["Due"],state:["Due","Received","B.Status"],presence:["M.Status / Last Seen"],server:["Server"],expire:["Expire Date"],date:["Monthly Bill"],month:["Monthly Bill"],monthly:["Monthly Bill"],phone:["Mobile Number"],clientType:["Client Type"],connectionType:["Connection Type"],speed:["Speed"],advance:["Advance"],paymentDate:["Payment Date"]};
  const allowedSort=Object.fromEntries(Object.entries(sortFields).map(([key,fields])=>[key,fields.every(label=>readable(label)&&!layout.items.some(item=>item.place==="column"&&columnNames.billing[Number(item.id.slice(1))]===label&&item.enabled===false))]));
  if(allowedSort[sortKey]===false)throw new Response("Sort permission required",{status:403});
  // Rows and filters use the same bounded observation window. A future or
  // invalid timestamp is not evidence of an Online/Offline connection.
  const observedStatusSql="CASE WHEN ccs.connection_status IN ('online','offline') AND julianday(ccs.last_checked_at) BETWEEN julianday('now','-5 minutes') AND julianday('now') THEN ccs.connection_status ELSE 'unknown' END";
  const periodPaymentStatusSql="CASE WHEN COALESCE(period_inv.invoice_count,0)=0 THEN 'no-invoice' WHEN COALESCE(period_inv.due,0)=0 THEN 'paid' WHEN COALESCE(period_inv.partial_count,0)>0 OR COALESCE(period_inv.paid_count,0)>0 THEN 'partial' ELSE 'unpaid' END";
  // Membership is independent of invoices and the requested filter. A debt
  // or an old bookmark never brings a non-billable client into this list.
  const billableClientSql = `lower(trim(coalesce(c.billing_status,''))) IN ('active','expired','due')
    AND lower(trim(coalesce(c.status,''))) IN ('active','expired','due')
    AND lower(trim(coalesce(c.client_type,''))) NOT IN ('free','personal')`;
  const where:string[]=["c.archived_at IS NULL" + customerScope, billableClientSql,"COALESCE(period_inv.invoice_count,0)>0"]; const args:(string|number)[]=[];
  const networkFieldVisible=(label:string)=>{const field=layout.items.find(item=>item.place==="column"&&columnNames.billing[Number(item.id.slice(1))]===label);return Boolean(field?.enabled&&field.showByDefault!==false&&readable(label));};
  const canSearchNetwork=hasPermission(session,"network.nms.view")&&(adminScope||hasPermission(session,"customers.view"))&&networkFieldVisible("Server")&&networkFieldVisible("M.Status / Last Seen");
  let networkSearchAvailable=false;
  if(f.q){
    const pattern="%"+f.q+"%",terms:string[]=[];
    for(const [label,columns] of [["Customer Code",["c.client_code"]],["ID / PPPoE",["c.username"]],["Customer Name",["c.name","c.email"]],["Mobile Number",["c.phone","c.mobile_number"]],["Package",["p.name"]],["Zone",["b.name","sz.name","z.name"]]] as Array<[string,string[]]>){
      if(!readable(label))continue;
      for(const column of columns){terms.push(column+" LIKE ?");args.push(pattern);}
    }
    if(canSearchNetwork){
      for(const column of ["c.fiber_code","c.device_serial","c.server_name"]){terms.push(column+" LIKE ?");args.push(pattern);}
      const normalized=f.q.replace(/[:\-\s]/g,"").toUpperCase();
      const macTerm=/^[0-9A-F]{4,12}$/.test(normalized)?"%"+normalized+"%":null;
      if(macTerm){terms.push("replace(replace(replace(upper(c.device_serial),':',''),'-',''),' ','') LIKE ?");args.push(macTerm);}
      const mappingFrom=`FROM nms_onu_pppoe_mappings m
        JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)
        JOIN nms_olt_onus o ON o.id=m.onu_id JOIN network_devices d ON d.id=o.olt_device_id`;
      // Prepare a zero-row read first: optional/older NMS schemas must not break
      // normal customer search or silently weaken mapping checks.
      try{
        await db.prepare(`SELECT d.name,o.onu_key,o.pon_port_key,o.serial_number,o.learned_mac
          FROM customers c LEFT JOIN packages p ON p.id=c.package_id
          JOIN nms_onu_pppoe_mappings m ON m.customer_id=c.id
          JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)
          JOIN nms_olt_onus o ON o.id=m.onu_id JOIN network_devices d ON d.id=o.olt_device_id
          WHERE ${VERIFIED_CUSTOMER_ONU_SQL} LIMIT 0`)
          .bind(adminScope?1:0,session.staffId).all();
        networkSearchAvailable=true;
      }catch{networkSearchAvailable=false;}
      if(networkSearchAvailable){
        terms.push(`EXISTS(SELECT 1 ${mappingFrom} WHERE ${VERIFIED_CUSTOMER_ONU_SQL}
          AND (d.name LIKE ? OR o.onu_key LIKE ? OR (o.pon_port_key||'/'||o.onu_key) LIKE ? OR o.serial_number LIKE ? OR o.learned_mac LIKE ?
            ${macTerm?"OR replace(replace(replace(upper(o.learned_mac),':',''),'-',''),' ','') LIKE ?":""}))`);
        args.push(adminScope?1:0,session.staffId,...Array(5).fill(pattern),...(macTerm?[macTerm]:[]));
      }
    }
    where.push(terms.length?"("+terms.join(" OR ")+")":"0");
  }
  for(const [col,val] of [["c.server_name",f.server],["c.protocol_type",f.protocol],["lower(trim(COALESCE(c.billing_status,'')))",f.billing],["c.connection_type",f.connection],["c.client_type",f.client],["c.status",f.status]] as Array<[string,string]>) if(val){where.push(col+" = ?");args.push(val);}
  for(const [col,val] of [["z.id",f.zone],["sz.id",f.sub],["b.id",f.box],["c.package_id",f.pkg]] as Array<[string,string]>) if(val){where.push(col+" = ?");args.push(Number(val));}
  if(f.from){where.push("date(c.expire_date)>=date(?)");args.push(f.from);}
  if(f.to){where.push("date(c.expire_date)<=date(?)");args.push(f.to);}
  if(["paid","partial","unpaid","no-invoice"].includes(f.payment)){where.push(periodPaymentStatusSql+"=?");args.push(f.payment);}
  if(f.payment==="overdue")where.push("period_inv.is_overdue=1 AND period_inv.due>0");
  if(f.payment==="due")where.push("COALESCE(period_inv.due,0)>0");
  if(f.payment==="billed")where.push("COALESCE(period_inv.invoice_count,0)>0");
  if(f.payment==="collected")where.push("COALESCE(period_inv.received,0)>0");
  if(f.method){where.push("EXISTS(SELECT 1 FROM payments method_pay JOIN invoices method_bill ON method_bill.id=method_pay.invoice_id AND method_bill.customer_id=method_pay.customer_id WHERE method_pay.customer_id=c.id AND lower(method_pay.payment_status)='completed' AND CASE WHEN lower(method_pay.payment_method)='bank_transfer' THEN 'bank' ELSE lower(method_pay.payment_method) END=? AND method_bill.archived_at IS NULL AND method_bill.status<>'cancelled' AND COALESCE(method_bill.billing_period,substr(method_bill.issue_date,1,7))=?)");args.push(f.method.toLowerCase(),billingPeriod);}
  if(["online","offline","unknown"].includes(f.live)){
    where.push(observedStatusSql+" = ?");
    args.push(f.live);
  }
  const w=where.length?"WHERE "+where.join(" AND "):"";
  const fiscalReady=readable("VAT")&&await discountSchemaReady(db);
  const joins=`FROM customers c
    LEFT JOIN packages p ON p.id=c.package_id
    LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box'
    LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone'
    LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone'
    LEFT JOIN (SELECT i.customer_id,COUNT(*) invoice_count,
      SUM(CASE WHEN i.status='paid' THEN 1 ELSE 0 END) paid_count,
      SUM(CASE WHEN i.status='partial' THEN 1 ELSE 0 END) partial_count,
      SUM(CASE WHEN i.status IN ('unpaid','partial','overdue') THEN MAX(i.amount-COALESCE((SELECT SUM(py.amount+py.discount_amount) FROM payments py WHERE py.invoice_id=i.id AND lower(py.payment_status)='completed'),0),0) ELSE 0 END) due,
      SUM(CASE WHEN i.status='paid' THEN i.amount ELSE 0 END) paid
      FROM invoices i WHERE i.archived_at IS NULL ${invoiceScope} GROUP BY i.customer_id) inv ON inv.customer_id=c.id
    LEFT JOIN (SELECT customer_id,SUM(amount+advance_amount) received,SUM(advance_amount) advance,MAX(payment_date) last_payment FROM payments WHERE payment_status='completed' ${paymentScope} GROUP BY customer_id) pay ON pay.customer_id=c.id
    LEFT JOIN customer_connection_state ccs ON ccs.customer_id=c.id
    LEFT JOIN (SELECT i.customer_id,COUNT(*) invoice_count,
      SUM(i.amount) amount,${fiscalReady?"CASE WHEN count(i.vat_amount)=count(*) THEN sum(i.vat_amount) ELSE NULL END":"NULL"} AS vat_amount,MIN(CASE WHEN i.status IN ('unpaid','partial','overdue') THEN i.due_date END) bill_due_date,MAX(CASE WHEN i.status='overdue' THEN 1 ELSE 0 END) is_overdue,
      SUM(CASE WHEN i.status='paid' THEN 1 ELSE 0 END) paid_count,
      SUM(CASE WHEN i.status='partial' THEN 1 ELSE 0 END) partial_count,
      SUM(COALESCE((SELECT SUM(py.amount+py.advance_amount) FROM payments py WHERE py.invoice_id=i.id AND py.customer_id=i.customer_id AND lower(py.payment_status)='completed'),0)) received,
      SUM(CASE WHEN i.status IN ('unpaid','partial','overdue') THEN MAX(i.amount-COALESCE((SELECT SUM(py.amount+py.discount_amount) FROM payments py WHERE py.invoice_id=i.id AND py.customer_id=i.customer_id AND lower(py.payment_status)='completed'),0),0) ELSE 0 END) due
      FROM invoices i WHERE i.archived_at IS NULL AND i.status<>'cancelled' AND COALESCE(i.billing_period,substr(i.issue_date,1,7))=? ${invoiceScope} GROUP BY i.customer_id) period_inv ON period_inv.customer_id=c.id`;
  const count=await db.prepare(scopeCte + `SELECT COUNT(*) total ${joins} ${w}`).bind(...scopeArgs,billingPeriod,...args).first<{total:number}>();
  const total=Number(count?.total||0), limit=showAll?Math.max(total,1):selectedLimit, pages=Math.max(1,Math.ceil(total/limit)), current=Math.min(page,pages);
  const orderBy=sortKey==="default"?"c.created_at DESC,c.id DESC":`${sortOptions[sortKey]} ${sortDirection},c.created_at DESC,c.id DESC`;
   const rows=await db.prepare(scopeCte + `SELECT c.id,c.client_code,c.username,c.name,c.phone,c.mobile_number,c.address,c.status,c.billing_status,${showPhoto?"CASE WHEN substr(c.customer_photo_key,1,10)='customers/' AND length(c.customer_photo_key)>10 THEN 1 ELSE 0 END":"0"} AS has_profile_photo,${observedStatusSql} connection_status,ccs.connection_status AS observed_connection_status,ccs.last_online_at,ccs.last_checked_at,ccs.offline_since,ccs.online_since,ccs.status_source,c.server_name,c.protocol_type,c.connection_type,c.client_type,c.client_profile,c.is_vip,c.assigned_to,c.expire_date,c.monthly_bill,p.name package_name,p.speed_mbps,b.name box_name,sz.name sub_zone_name,z.name zone_name,COALESCE(pay.advance,0) advance,COALESCE(inv.due,0) due,COALESCE(pay.received,0) received,pay.last_payment,
      CASE WHEN inv.due>0 AND inv.partial_count>0 THEN 'partial' WHEN inv.due>0 THEN 'unpaid' WHEN inv.due=0 AND inv.paid_count>0 THEN 'paid' END AS list_payment_status
      ,period_inv.bill_due_date AS bill_due_date,COALESCE(period_inv.invoice_count,0) period_invoice_count,COALESCE(period_inv.amount,0) period_amount,period_inv.vat_amount period_vat,COALESCE(period_inv.received,0) period_received,COALESCE(period_inv.due,0) period_due,
      ${periodPaymentStatusSql} AS period_payment_status
    ${joins} ${w} ORDER BY ${orderBy} LIMIT ? OFFSET ?`).bind(...scopeArgs,billingPeriod,...args,...(sortKey==="paymentDate"?[billingPeriod]:[]),limit,(current-1)*limit).all();
  const periodSummary=await db.prepare(scopeCte+`SELECT COUNT(*) total_clients,
    ${canFilterConnection?`COUNT(CASE WHEN ${observedStatusSql}='online' THEN 1 END) online_clients, COUNT(CASE WHEN ${observedStatusSql}='offline' THEN 1 END) offline_clients,`:""}
    COALESCE(SUM(period_inv.invoice_count),0) total_bills,SUM(CASE WHEN period_inv.invoice_count>0 THEN 1 ELSE 0 END) billed_clients,
    SUM(CASE WHEN ${periodPaymentStatusSql}='paid' THEN 1 ELSE 0 END) paid_clients,
    SUM(CASE WHEN ${periodPaymentStatusSql}='unpaid' THEN 1 ELSE 0 END) unpaid_clients,
    SUM(CASE WHEN ${periodPaymentStatusSql}='partial' THEN 1 ELSE 0 END) partial_clients,
    SUM(CASE WHEN ${periodPaymentStatusSql}='no-invoice' THEN 1 ELSE 0 END) no_invoice_clients,
    SUM(CASE WHEN period_inv.due>0 THEN 1 ELSE 0 END) due_clients,SUM(CASE WHEN period_inv.is_overdue=1 AND period_inv.due>0 THEN 1 ELSE 0 END) overdue_clients,COALESCE(SUM(period_inv.amount),0) billed_amount,
    COALESCE(SUM(period_inv.received),0) collected,COALESCE(SUM(period_inv.due),0) due
    ${joins} WHERE c.archived_at IS NULL ${customerScope} AND ${billableClientSql}`).bind(...scopeArgs,billingPeriod).first();
  // Latest completed receipt for this invoice month; pending entries never look paid.
  type PeriodReceipt={customer_id:number;id:number;payment_method:string|null;payment_date:string|null;approved_at:string|null};
  const periodRows=rows.results as any[];
  for(let offset=0;offset<periodRows.length;offset+=90){
    const ids=periodRows.slice(offset,offset+90).map(row=>Number(row.id));
    const receipts=await db.prepare(`SELECT customer_id,id,payment_method,payment_date,approved_at FROM (
      SELECT p.customer_id,p.id,p.payment_method,p.payment_date,p.approved_at,ROW_NUMBER() OVER(PARTITION BY p.customer_id ORDER BY p.payment_date DESC,p.id DESC) receipt_rank
      FROM payments p JOIN invoices i ON i.id=p.invoice_id AND i.customer_id=p.customer_id
      WHERE p.customer_id IN (${ids.map(()=>"?").join(",")}) AND lower(p.payment_status)='completed'
      AND i.archived_at IS NULL AND i.status<>'cancelled' AND COALESCE(i.billing_period,substr(i.issue_date,1,7))=?
    ) WHERE receipt_rank=1`).bind(...ids,billingPeriod).all<PeriodReceipt>();
    const receiptRows=(receipts.results||[]) as PeriodReceipt[];
    const receiptMap=new Map<number,PeriodReceipt>(receiptRows.map((receipt:PeriodReceipt):[number,PeriodReceipt]=>[Number(receipt.customer_id),receipt]));
    for(const row of periodRows.slice(offset,offset+90)){const receipt=receiptMap.get(Number(row.id));row.period_payment_method=receipt?.payment_method||null;row.period_last_payment=receipt?.payment_date||null;row.period_receipt_payment_id=receipt?.approved_at?receipt.id:null;}
  }
  const summary=await db.prepare(scopeCte + `SELECT
    (SELECT COUNT(DISTINCT i.customer_id) FROM invoices i WHERE i.archived_at IS NULL AND COALESCE(i.billing_period,substr(i.issue_date,1,7))=? AND i.status='paid'
      AND NOT EXISTS(SELECT 1 FROM invoices oi WHERE oi.customer_id=i.customer_id AND oi.archived_at IS NULL AND COALESCE(oi.billing_period,substr(oi.issue_date,1,7))=? AND oi.status IN ('unpaid','partial','overdue')) ${invoiceScope}) paid_clients,
    (SELECT COUNT(DISTINCT i.customer_id) FROM invoices i WHERE i.archived_at IS NULL AND COALESCE(i.billing_period,substr(i.issue_date,1,7))=? AND i.status IN ('unpaid','partial','overdue') ${invoiceScope}) unpaid_clients,
    (SELECT COALESCE(SUM(p.amount+p.advance_amount),0) FROM payments p WHERE lower(p.payment_status)='completed' AND substr(p.payment_date,1,7)=? ${paymentScope}) received,
    (SELECT COALESCE(SUM(MAX(i.amount-COALESCE((SELECT SUM(py.amount+py.discount_amount) FROM payments py WHERE py.invoice_id=i.id AND lower(py.payment_status)='completed'),0),0)),0) FROM invoices i WHERE i.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue') ${invoiceScope}) due,
    (SELECT COALESCE(SUM(i.amount),0) FROM invoices i WHERE i.archived_at IS NULL AND i.status<>'cancelled' AND COALESCE(i.billing_period,substr(i.issue_date,1,7))=? ${invoiceScope}) generated,
    (SELECT COALESCE(SUM(advance_amount),0) FROM payments WHERE payment_status='completed' ${paymentScope}) advance,
    (SELECT COALESCE(SUM(c.monthly_bill),0) FROM customers c WHERE c.archived_at IS NULL AND c.status='active' ${customerScope}) monthly`).bind(...scopeArgs,billingPeriod,billingPeriod,billingPeriod,billingPeriod,billingPeriod).first();
  // Legacy geography/package tables have no independent customer ownership.
  // Follow the customer-list policy: scoped menus use visible customer references.
  const boxScope = adminScope ? "" : ` AND EXISTS(SELECT 1 FROM customers c WHERE c.box_id=b.id ${customerScope})`;
  const zoneScope = adminScope ? "" : ` AND EXISTS(SELECT 1 FROM customers c
    JOIN config_options b ON b.id=c.box_id AND b.category='box'
    JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone'
    WHERE sz.parent_id=z.id ${customerScope})`;
  const subZoneScope = adminScope ? "" : ` AND EXISTS(SELECT 1 FROM customers c
    JOIN config_options b ON b.id=c.box_id AND b.category='box'
    WHERE b.parent_id=sz.id ${customerScope})`;
  const packageScope = adminScope ? "" : ` AND EXISTS(SELECT 1 FROM customers c WHERE c.package_id=p.id ${customerScope})`;
  const [servers,protocols,zones,subs,boxes,packages,billings,connections,clients,staff]=await Promise.all([
    readable("Server")?db.prepare(scopeCte + "SELECT DISTINCT c.server_name value FROM customers c WHERE "+billableClientSql+" AND c.archived_at IS NULL AND c.server_name IS NOT NULL AND trim(c.server_name)<>''" + customerScope + " ORDER BY value").bind(...scopeArgs).all():Promise.resolve({results:[]}),
    db.prepare(scopeCte + "SELECT lower(coalesce(nullif(o.code,''),replace(o.name,' ','-'))) AS value,o.name AS label FROM config_options o WHERE o.category='protocol-type' AND o.status='active'" + (adminScope ? "" : " AND EXISTS(SELECT 1 FROM customers c WHERE c.archived_at IS NULL AND c.protocol_type=lower(coalesce(nullif(o.code,''),replace(o.name,' ','-')))"+customerScope+")") + " ORDER BY o.name").bind(...scopeArgs).all<any>(),
    db.prepare(scopeCte + "SELECT z.id,z.name FROM config_options z WHERE z.category='zone' AND z.status='active'" + zoneScope + " ORDER BY z.name").bind(...scopeArgs).all(),
    db.prepare(scopeCte + "SELECT sz.id,sz.name,sz.parent_id FROM config_options sz WHERE sz.category='sub-zone' AND sz.status='active'" + subZoneScope + " ORDER BY sz.name").bind(...scopeArgs).all(),
    db.prepare(scopeCte + "SELECT b.id,b.name,b.parent_id FROM config_options b WHERE b.category='box' AND b.status='active'" + boxScope + " ORDER BY b.name").bind(...scopeArgs).all(),
    db.prepare(scopeCte + "SELECT p.id,p.name FROM packages p WHERE p.is_active=1" + packageScope + " ORDER BY p.name").bind(...scopeArgs).all(),
    canFilterBilling ? db.prepare(billingChoicesSql).all<{value:string;label:string}>() : Promise.resolve({results:[]}),
    db.prepare(scopeCte + "SELECT o.name AS value,o.name AS label FROM config_options o WHERE o.category='connection-type' AND o.status='active'" + (adminScope ? "" : " AND EXISTS(SELECT 1 FROM customers c WHERE c.archived_at IS NULL AND c.connection_type=o.name"+customerScope+")") + " ORDER BY o.name").bind(...scopeArgs).all<any>(),
    db.prepare(scopeCte + "SELECT o.name AS value,o.name AS label FROM config_options o WHERE o.category='client-type' AND o.status='active'" + (adminScope ? "" : " AND EXISTS(SELECT 1 FROM customers c WHERE c.archived_at IS NULL AND c.client_type=o.name"+customerScope+")") + " ORDER BY o.name").bind(...scopeArgs).all<any>(),
    db.prepare(adminScope ? "SELECT id,name FROM staff WHERE is_active=1 ORDER BY name" : `SELECT s.id,s.name FROM staff s WHERE s.is_active=1 AND EXISTS(
      SELECT 1 FROM staff_branch_scopes viewer JOIN staff_branch_scopes member
        ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id)
      WHERE viewer.staff_id=? AND member.staff_id=s.id
    ) ORDER BY s.name`).bind(...scopeArgs).all()
  ]);
  // A bulk summary may contain several customers: disclose it only if every
  // recorded target remains visible. Empty, corrupt or legacy unknown targets
  // fail closed for scoped staff; no audit history is modified or removed.
  const safeTargets = "CASE WHEN json_valid(a.target_ids_json) THEN a.target_ids_json ELSE '[]' END";
  const auditScope = adminScope ? "" : ` WHERE json_type(${safeTargets})='array'
    AND json_array_length(${safeTargets})>0
    AND NOT EXISTS(SELECT 1 FROM json_each(${safeTargets}) target
      WHERE target.type!='integer' OR target.value NOT IN (SELECT id FROM visible_billing_customers))`;
  const auditRows=await db.prepare(scopeCte + "SELECT a.id,a.actor_name,a.action,a.summary,a.affected_count,a.created_at FROM customer_bulk_audit a" + auditScope + " ORDER BY a.id DESC LIMIT 25").bind(...scopeArgs).all();
  const canBulk=hasPermission(session,"customers.update");
  const canPay=hasPermission(session,"payments.create");
  const canNotify=hasPermission(session,"billing.create_invoice");
  const canSync=hasPermission(session,"network.mikrotik.manage");
  const smsConfig=canNotify?await getSmsConfig(db):null;
  const integrationEnv=env as Env & {RESEND_API_KEY?:string;INVOICE_FROM_EMAIL?:string};
  const smsConfigured=Boolean(smsConfig?.apiUrl);
  const emailConfigured=await invoiceEmailReady(integrationEnv as Env);
  // Cache online_since is first-observed time; unknown current starts stay null.
  for(const row of rows.results as any[])row.online_since=null;
  if(readable("M.Status / Last Seen")&&rows.results.length){
    const history=await loadClientConnectionHistory(db,(rows.results as any[]).map(row=>Number(row.id)),{staffId:session.staffId,allBranches:adminScope},Date.now(),env);
    for(const row of rows.results as any[]){row.connection_history=history.get(Number(row.id));row.online_since=row.connection_history?.currentSessionStartedAt??null;}
  }
  const listView=await listForStaff(db,session,"billing",rows.results,layout,env);
  const rights=await cascade(env,session);
  if(!rights.allowed.has("clients.phone"))for(const row of rows.results){
    Object.assign(row,{phone:null,mobile_number:null,customer_phone:null});
  }
  listView.items=listView.items.filter(i=>{
    if(["excel","csv","print"].includes(i.id))return rights.allowed.has("billing.export");
    if(i.id==="download")return rights.allowed.has("billing.print");
    if(i.id==="import")return rights.allowed.has("clients.import");
    if(i.id.startsWith("bulk-"))return rights.allowed.has("clients.bulk");
    return true;
  });
  // New presentation aliases obey the original column's server-side permissions.
  const canNetworkDetails=(adminScope||(hasPermission(session,"customers.view")&&hasPermission(session,"network.nms.view")))&&readable("Server")&&readable("M.Status / Last Seen");
  if(canNetworkDetails&&rows.results.length){
    const observations=await loadClientNetworkObservations(db,(rows.results as any[]).map(row=>Number(row.id)),{staffId:session.staffId,allBranches:adminScope},false,Date.now(),true);
    for(const row of rows.results as any[]){const sample=observations.observations.get(Number(row.id));row.live_traffic=sample?{live_pppoe_ip:sample.ip_state==="live"?sample.live_pppoe_ip:null,ip_state:sample.ip_state,...(readable("Package")?{download_bps:sample.download_bps,upload_bps:sample.upload_bps,rate_sampled_at:sample.rate_sampled_at,rate_history:sample.rate_history||[]}:{})}:null;}
  }
  const underlying=canNetworkDetails?await mergeTable(db,"clients",await readListLayout(db,"clients"),await tableSettings(db,"clients")):null;
  const macField=underlying?.items.find(i=>i.id==="c10"&&i.place==="column");
  const ledgerNetwork=allowedLedgerNetwork(canNetworkDetails&&ledgerFieldOn(listView,"c17")&&ledgerFieldOn(listView,"c18"),
   !!macField&&macField.enabled&&[macField.permission,macField.resourcePermission].every(p=>!p||hasPermission(session,p)),adminScope,
   (adminScope||hasPermission(session,"network.olt.view"))&&listView.items.some(i=>i.id==="laser"),ledgerFieldOn(listView,"c8"));
  await fillLedgerNetwork(db,rows.results,{staffId:session.staffId,allBranches:adminScope},ledgerNetwork,u.searchParams.get("ledger_info"));
  if(readable("Monthly Bill"))await fillDiscountIndicators(db,session,rows.results as any[]);
  const aliases:Record<string,string[]>= {"Customer Name":["has_profile_photo"],"Monthly Bill":["period_amount","period_invoice_count"],"VAT":["period_vat"],"Due":["period_due","period_payment_status"],"Received":["period_received","period_payment_status"],"Payment Date":["period_last_payment","period_payment_method","period_receipt_payment_id"],"M.Status / Last Seen":["last_online_at","status_source","connection_history"]};
  for(const [label,keys] of Object.entries(aliases))if(!readable(label))for(const row of rows.results as any[])for(const key of keys)delete row[key];
  if(!hasPermission(session,"payments.view"))for(const row of rows.results as any[])delete row.period_receipt_payment_id;
  // Legacy response totals are still part of the loader payload. Redact them
  // along with the visible month totals, rather than only hiding their UI.
  if(!hasPermission(session,"billing.summary.view")){
    for(const key of ["generated","monthly","due","received","advance"])if(summary)Reflect.deleteProperty(summary,key);
    for(const key of ["billed_amount","due","collected"])if(periodSummary)Reflect.deleteProperty(periodSummary,key);
  }
  const summaryFields:Record<string,string[]>={"Monthly Bill":["generated","monthly"],"Due":["due"],"Received":["received"],"Advance":["advance"]};
  for(const [label,keys] of Object.entries(summaryFields))if(!readable(label)&&summary)for(const key of keys)delete (summary as any)[key];
  if(periodSummary&&!readable("Monthly Bill"))delete (periodSummary as any).billed_amount;
  if(!readable("Expire Date")||!readable("Due"))for(const row of rows.results as any[])delete row.bill_due_date;
  if(periodSummary&&!readable("Due"))delete (periodSummary as any).due;
  if(periodSummary&&!readable("Received"))delete (periodSummary as any).collected;
  const canFilterPayment=readable("Due")&&readable("Received");
  if(hasPermission(session,"payments.view")&&canFilterPayment&&canFilterBilling)
    await loadPendingCollections(db,session,rows.results as {id:number}[],billingPeriod);
  if(!canFilterPayment){
    for(const key of ["paid_clients","unpaid_clients"])if(summary)delete (summary as any)[key];
    for(const key of ["paid_clients","unpaid_clients","partial_clients","due_clients","overdue_clients","no_invoice_clients"])if(periodSummary)delete (periodSummary as any)[key];
  }
  const canSell=hasPermission(session,"inventory.pos.manage") && !!await saleScope(env,session,{profile:false,rights}).catch(()=>null);
  return {canSell,allowedSort,preferenceOwner:String((env as {PAYMENT_POLICY_TENANT_ID?:string}).PAYMENT_POLICY_TENANT_ID||u.hostname)+":"+session.staffId,listView,rows:rows.results,summary,periodSummary,currentPeriod,ledgerNetwork,canNetworkDetails,canSearchNetwork,networkSearchAvailable,canFilterPayment,canFilterMethod:readable("Payment Date"),canFilterServer:readable("Server"),canFilterConnection,canCreateClient:hasPermission(session,"customers.view")&&hasPermission(session,"customers.create"),canGenerate:adminScope&&hasPermission(session,"billing.create_invoice"),canDiscount:hasPermission(session,"payments.discount.apply"),canViewPayments:hasPermission(session,"payments.view"),canEditPayment:hasPermission(session,"payments.remarks.edit")||hasPermission(session,"payments.assign_receiver"),total,pages,page:current,limit,showAll,f,billingPeriod,sortKey,sortDirection:sortDirection.toLowerCase(),servers:servers.results,protocols:protocols.results,zones:zones.results,subs:subs.results,boxes:boxes.results,packages:packages.results,billings:canFilterBilling?billings.results:[],canFilterBilling,connections:connections.results,clients:clients.results.filter((option:any)=>!["free","personal"].includes(String(option.value).trim().toLowerCase())),staff:staff.results,auditRows:auditRows.results,canBulk,canPay,canNotify,canSync,smsConfigured,emailConfigured};
}
const money=(v:unknown)=>displayBdt(v||0, {maximumFractionDigits:2});
const dateText=displayCalendarDate;
export default function BillingListPage(){
  const configuring=useLocalSettingsControls();
  const { t, language } = useUiLanguage();

  const localizedKnownStatus = (value: unknown) => {
    const raw=String(value??"").trim(), key=raw.toLowerCase();
    const labels:Record<string,string>={active:"Active",inactive:"Inactive",blocked:"Blocked",left:"Left",online:"Online",offline:"Offline",unknown:"Unknown",pending:"Pending",paid:"Paid",due:"Due",unpaid:"Unpaid",partial:"Partially Paid",overdue:"Overdue",failed:"Failed",completed:"Completed"};
    return labels[key]?t(labels[key]):raw||t("Unknown");
  };
  const d=useLoaderData<typeof loader>(); const [params]=useSearchParams(); const [expanded,setExpanded]=useState(false); const [mobileFilters,setMobileFilters]=useState(false),[openCards,setOpenCards]=useState<number[]>([]); const [selected,setSelected]=useState<number[]>([]); const [selectionNotice,setSelectionNotice]=useState(""); const [bulkBusy,setBulkBusy]=useState(false); const [bulkBox,setBulkBox]=useState(""); const [bulkStaff,setBulkStaff]=useState(""); const [extendDays,setExtendDays]=useState("30"); const [bulkTargetStatus,setBulkTargetStatus]=useState(""); const [bulkProfile,setBulkProfile]=useState(""); const [bulkDistrict,setBulkDistrict]=useState(""); const [bulkUpazila,setBulkUpazila]=useState(""); const revalidator=useRevalidator();
  const [bulkMode,setBulkMode]=useState("");
  const navigation=useNavigation();
  useStaffListRefresh({revalidator,navigation,root:'[data-billing-reference-workspace="billing"]',revision:d.rows,busy:bulkBusy});

  const urlFor=(p:number)=>{const x=new URLSearchParams(params);x.set("page",String(p));return "/billing/list?"+x.toString();};
  const pageItems=(()=>{if(d.pages<=7)return Array.from({length:d.pages},(_,i)=>i+1);const items=[1];const start=Math.max(2,d.page-1);const end=Math.min(d.pages-1,d.page+1);if(start>2)items.push(0);for(let p=start;p<=end;p++)items.push(p);if(end<d.pages-1)items.push(0);items.push(d.pages);return items;})();
  const sortUrl=(key:string)=>{const x=new URLSearchParams(params);const dir=params.get("sort")===key&&params.get("dir")==="asc"?"desc":"asc";x.set("sort",key);x.set("dir",dir);x.set("page","1");return "/billing/list?"+x.toString();};
  const sortLabel=(key:string,label:string)=><Link to={sortUrl(key)} style={{color:"inherit",textDecoration:"none"}}>{label} {d.sortKey===key?(d.sortDirection==="asc"?"↑":"↓"):"↕"}</Link>;
  const csv=()=>{const h=["Customer Code","PPPoE Username","Customer Name","Mobile","Zone","Sub Zone","Box","Package","Speed","Client Profile","VIP","Invoice Month","Invoice Amount","Collected","Due","Payment Method","Payment Date","Expire Date","Payment Status"];const rows=(d.rows as any[]).map(r=>[r.client_code,r.username,r.name,r.mobile_number||r.phone,r.zone_name,r.sub_zone_name,r.box_name,r.package_name,r.speed_mbps,r.client_profile,r.is_vip?"Yes":"No",d.billingPeriod,r.period_amount,r.period_received,r.period_due,r.period_payment_method,r.period_last_payment,r.expire_date,r.period_payment_status]);const q=(v:unknown)=>'"'+String(v??"").replace(/"/g,'""')+'"';const blob=new Blob(["\uFEFF"+[h,...rows].map(a=>a.map(q).join(",")).join("\r\n")],{type:"text/csv;charset=utf-8"});const a=document.createElement("a");const u=URL.createObjectURL(blob);a.href=u;a.download="jupiterbd-billing-list.csv";a.click();URL.revokeObjectURL(u);};
  const excel=()=>{const h=["Customer Code","PPPoE Username","Customer Name","Mobile","Zone","Sub Zone","Box","Package","Speed","Client Profile","VIP","Invoice Month","Invoice Amount","Collected","Due","Payment Method","Payment Date","Expire Date","Payment Status"];const rows=(d.rows as any[]).map(r=>[r.client_code,r.username,r.name,r.mobile_number||r.phone,r.zone_name,r.sub_zone_name,r.box_name,r.package_name,r.speed_mbps,r.client_profile,r.is_vip?"Yes":"No",d.billingPeriod,r.period_amount,r.period_received,r.period_due,r.period_payment_method,r.period_last_payment,r.expire_date,r.period_payment_status]);const x=(v:unknown)=>String(v??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");const row=(values:unknown[])=>"<Row>"+values.map(v=>"<Cell><Data ss:Type=\"String\">"+x(v)+"</Data></Cell>").join("")+"</Row>";const xml='<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Billing"><Table>'+row(h)+rows.map(row).join("")+'</Table></Worksheet></Workbook>';const blob=new Blob(["\uFEFF"+xml],{type:"application/vnd.ms-excel;charset=utf-8"});const a=document.createElement("a");const u=URL.createObjectURL(blob);a.href=u;a.download="jupiterbd-billing-list.xls";a.click();setTimeout(()=>URL.revokeObjectURL(u),1000);};
    const downloadInvoices=()=>{if(!selected.length)return;const ids=selected.slice(0,100).join(",");window.open("/billing/invoices/print?customer_ids="+ids,"_blank","noopener,noreferrer");};
  const s:any=d.summary||{};
  const ps:any=d.periodSummary||{};
  const periodLabel=new Date(d.billingPeriod+"-01T00:00:00Z").toLocaleDateString("en-GB",{month:"short",year:"numeric",timeZone:"UTC"});
  const allClientsLabel=language==="bn"?"সব":"All";
  const canDownloadInvoice=d.canBulk&&d.listView.items.some(i=>i.id==="download"&&i.enabled!==false&&i.place==="selected");
  const invoiceLabel=<><ReferenceIcon name="invoice"/><span>{t("Invoice")}</span></>;
  const invoiceAction=d.listView.items.find(i=>i.id==="invoices"&&i.enabled!==false&&i.href&&["row","row-button"].includes(i.place));
  const billedMonthLabel=language==="bn"?"এই মাসে বিল হয়েছে":"Billed this month";
  const noInvoiceLabel=language==="bn"?`${periodLabel} মাসে ইনভয়েস নেই`:`No invoice for ${periodLabel}`;
  const packageChargeLabel=language==="bn"?"মাসিক প্যাকেজ মূল্য":"Monthly package charge";
  const periodUrl=(step:number)=>{const [year,month]=d.billingPeriod.split("-").map(Number);return filterUrl({period:new Date(Date.UTC(year,month-1+step,1)).toISOString().slice(0,7)});};
  const referenceInvoice=d.listView.rosterOrder==="reference"||(!d.listView.rosterOrder&&d.listView.revision===0);
  const invoiceGroups=referenceInvoice?billingGroups.map(g=>({...g,label:({identity:"Customer",package:"Package",status:"Payment",control:"Connection"} as Record<string,string>)[g.id]||g.label})):billingGroups;
  const rowView={...d.listView,items:d.listView.items.filter(item=>item.id!=="receive")};
  const [copyNotice,setCopyNotice]=useState("");
  const copyValue=async(value:string)=>{try{await navigator.clipboard.writeText(value);setCopyNotice(t("Copied"));}catch{setCopyNotice(t("Copy unavailable"));}};
  const whatsapp=(value:unknown)=>{if(typeof value!=="string"||!/^\+?[0-9 ()-]+$/.test(value.trim()))return null;let number=value.replace(/\D/g,"");if(/^01\d{9}$/.test(number))number="88"+number;return /^\d{8,15}$/.test(number)?"https://wa.me/"+number:null;};
  const receiveAction=d.listView.items.find(item=>item.id==="receive"&&item.enabled!==false);
  const mayCollect=Boolean(d.canPay&&d.canViewPayments&&receiveAction);
  const sourceFieldVisible=(id:string)=>d.listView.items.some(item=>item.id===id&&item.place==="column");
  const canShowPresence=sourceFieldVisible("c18");
  const canShowNetworkDetails=d.canNetworkDetails&&sourceFieldVisible("c17")&&canShowPresence;
  const observedPresence=(row:any):"online"|"offline"|"unknown"|null=>{
    if(!canShowPresence)return null;
    const raw=String(row.last_checked_at||"").trim().replace(" ","T");
    const checked=Date.parse(/(?:Z|[+-]\d\d:\d\d)$/i.test(raw)?raw:raw+"Z");
    const status=String(row.connection_status||"").toLowerCase(),now=Date.now();
    return Number.isFinite(checked)&&checked<=now&&checked>=now-300_000&&(status==="online"||status==="offline")?status:"unknown";
  };
  const expiryDays=(value:unknown)=>{const day=String(value||"").slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(day))return null;const expires=Date.parse(day+"T00:00:00Z"),today=Date.parse(new Date(Date.now()+6*3600000).toISOString().slice(0,10)+"T00:00:00Z");return Number.isFinite(expires)?Math.round((expires-today)/86400000):null;};
  const expiryState=(value:unknown)=>{const days=expiryDays(value);return days===null?"unknown":days<0?"expired":"future";};
  const expiryLabel=(value:unknown)=>{if(!value)return t("Not set");const day=String(value).slice(0,10),remaining=expiryDays(value);return remaining===null?day:remaining<0?day+" · "+t("Expired"):day+" · "+remaining+"d";};
  const paymentBadge=(r:any)=>{
    if(!r.period_payment_status||!sourceFieldVisible("c19"))return null;
    const state=Number(r.period_due)>0&&expiryState(r.bill_due_date)==="expired"?"expired":r.period_payment_status;
    return <span className="bill-state" data-payment-state={state}>{t(({paid:"Paid",unpaid:"Due",partial:"Partial",expired:"Expired","no-invoice":"No Invoice"} as Record<string,string>)[state]||state)}</span>;
  };
  const trafficRate=(value:unknown)=>typeof value==="number"&&Number.isFinite(value)?(value/1_000_000).toLocaleString("en-BD",{maximumFractionDigits:1})+" Mbps":"—";
  const pageIds=(d.rows as any[]).map(r=>Number(r.id));
  const filterUrl=(values:Record<string,string>)=>{const x=new URLSearchParams(params);for(const [key,value] of Object.entries(values)){if(value)x.set(key,value);else x.delete(key);}x.set("page","1");return "/billing/list?"+x.toString();};
  const toggleAll=(checked:boolean)=>{if(!checked){setSelected([]);setSelectionNotice("");return;}setSelected(pageIds.slice(0,100));setSelectionNotice(pageIds.length>100?t("Bulk actions are limited to 100 clients at a time."):"");};
  const toggleOne=(id:number,checked:boolean)=>{if(checked&&selected.length>=100&&!selected.includes(id)){setSelectionNotice(t("Bulk actions are limited to 100 clients at a time."));return;}setSelectionNotice("");setSelected(old=>checked?[...new Set([...old,id])]:old.filter(x=>x!==id));};
  const toggleCustomerStatus=async(id:number,current:string)=>{if(bulkBusy||!d.canBulk)return;const next=current==="active"?"inactive":"active";setBulkBusy(true);try{const response=await fetch("/api/customers/bulk",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"set-status",ids:[id],status:next})});const result=await response.json() as {success?:boolean;message?:string};if(!response.ok||!result.success)throw new Error(result.message||t("Status update failed"));revalidator.revalidate();}catch(error){window.alert(error instanceof Error?error.message:t("Status update failed"));}finally{setBulkBusy(false);}};
  const notifySelected=async(channel:"sms"|"email")=>{if(!selected.length||bulkBusy||!d.canNotify)return;const label=channel==="sms"?"SMS":"Email";if(!window.confirm(t("Queue a {channel} notice for the latest unpaid or partially paid invoices of {count} selected clients? A background worker will send the message. No invoice or payment will be created.").replace("{channel}",label).replace("{count}",String(selected.length))))return;setBulkBusy(true);try{const response=await fetch("/api/billing-notifications",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({ids:selected,channel})});const result=await response.json() as {success?:boolean;message?:string;error?:string;queued?:number;already_queued?:number;already_sent?:number;no_invoice?:number;no_contact?:number;failed?:number};if(!response.ok||!result.success)throw new Error(result.error||result.message||t("{channel} request failed").replace("{channel}",label));window.alert((result.message||t("Notification request processed."))+"\\n"+t("Queued")+": "+(result.queued||0)+" · "+t("Already queued")+": "+(result.already_queued||0)+" · "+t("Already sent")+": "+(result.already_sent||0)+" · "+t("No due invoice")+": "+(result.no_invoice||0)+" · "+t("Missing contact")+": "+(result.no_contact||0)+(result.failed?" · "+t("Failed")+": "+result.failed:""));revalidator.revalidate();}catch(error){window.alert(error instanceof Error?error.message:t("Notification request failed"));}finally{setBulkBusy(false);}};

  const runBulk = async (action: string, extra: Record<string, unknown>, label: string) => {
    if (!selected.length || bulkBusy) return;
    if (!window.confirm(`${selected.length} selected customer(s): ${label}?`)) return;
    setBulkBusy(true);
    try {
      const response = await fetch("/api/customers/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ids: selected, ...extra })
      });
      const result = await response.json() as { success?: boolean; message?: string; updated?: number };
      if (!response.ok || !result.success) throw new Error(result.message || "Bulk update failed");
      window.alert(`${result.updated || 0} customer(s) updated.`);
      setSelected([]);
      revalidator.revalidate();
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Bulk update failed");
    } finally { setBulkBusy(false); }
  };
  const pageCommands={
    excel:<button onClick={()=>void authorizedExport("billing.export","xls",excel)}/>,csv:<button onClick={()=>void authorizedExport("billing.export","csv",csv)}/>,print:<button onClick={()=>void authorizedExport("billing.export","print/pdf",()=>window.print())}/>,
    refresh:<button disabled={revalidator.state!=="idle"} onClick={()=>revalidator.revalidate()}/>,
    download:d.canBulk&&<button disabled={!selected.length||bulkBusy} onClick={downloadInvoices}/>,
    sms:d.canNotify&&d.smsConfigured&&<button disabled={!selected.length||!d.smsConfigured||bulkBusy} onClick={()=>notifySelected("sms")}/>,
    email:d.canNotify&&d.emailConfigured&&<button disabled={!selected.length||!d.emailConfigured||bulkBusy} onClick={()=>notifySelected("email")}/>,
    ...Object.fromEntries(Object.keys(bulkActions).map(key=>["bulk-"+key,d.canBulk&&<button disabled={!selected.length} onClick={()=>setBulkMode(key)}/>])),
    clear:<button disabled={!selected.length||bulkBusy} onClick={()=>{setSelected([]);setBulkMode("");}}/>
  };
  const exportItems=d.listView.items.filter(item=>item.id==="excel"||item.id==="csv");
  // Keep the shared action renderer, including original keys, permissions and
  // selected-client commands. Every saved layout uses the requested V4 header.
  const exportView={...d.listView,canManage:false,items:exportItems.map(item=>({...item,place:"toolbar" as const}))};
  const moreView={...d.listView,canManage:false,items:d.listView.items.filter(item=>item.place==="selected"||(["toolbar","menu"].includes(item.place)&&!["excel","csv",...(referenceInvoice?["refresh"]:[])].includes(item.id))).map(item=>item.place==="menu"?{...item,place:"toolbar" as const}:item)};
  return <main data-staff-list-root="billing" style={listConnectionStyle(d.listView)} {...billingReferenceWorkspaceAttrs("billing",true,d.f.billing)} className="bl-page" data-reference-invoice={referenceInvoice} data-bill-filters={mobileFilters} data-erp-style="item:billing-list"><style>{`
.bl-page{width:100%;min-width:0;max-width:100%;color:var(--jos-ink,#24334a);font-size:13px;line-height:1.4}
.bl-page *{box-sizing:border-box}.bl-page :is(h1,h2,p){margin:0}.bl-head{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:16px}.bl-head h1{font-size:22px;line-height:1.2;font-weight:800}.bl-breadcrumb{display:flex;gap:8px;font-size:11px;color:var(--jos-muted,#64748b);margin-bottom:7px}.bl-muted{font-size:11px;color:var(--jos-muted,#64748b)}
.bl-card{background:var(--jos-paper,#fff);border:1px solid var(--jos-line,#d7ddeb);border-radius:var(--billing-reference-panel-radius,12px);padding:12px;margin-bottom:12px;min-width:0}.bl-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid var(--jos-line,#d7ddeb);border-radius:8px;background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a);padding:8px 12px;font:inherit;font-size:12px;font-weight:700;cursor:pointer;min-height:38px;text-decoration:none}.bl-blue{background:var(--jos-action,#006785);color:var(--jos-action-text,#fff)}.bl-btn:disabled{opacity:.55;cursor:not-allowed}.bl-page :is(button,a,select,input,summary):focus-visible{outline:2px solid var(--jos-cyan,#0098d2);outline-offset:3px}
.bl-stats{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:10px;margin-bottom:10px}.bl-stat{display:flex;gap:10px;align-items:center;text-decoration:none;color:var(--jos-ink,#24334a);border:1px solid var(--jos-line,#d7ddeb);border-radius:12px;padding:12px 14px;min-width:0;min-height:76px;background:var(--jos-paper,#fff);}.bl-stat[aria-disabled=true]{pointer-events:none}.bl-stat[aria-current=page]{outline:2px solid var(--jos-cyan,#0098d2);outline-offset:1px}.bl-stat-icon{display:grid;place-items:center;width:34px;height:34px;flex:none;border-radius:50%;background:var(--jos-wash,#edf4ff);color:var(--jos-action,#006785);font-size:20px;font-weight:800}.bl-stat[data-status=paid] .bl-stat-icon{color:#169b61;background:#e3f8ed}.bl-stat[data-status=due] .bl-stat-icon{color:#df3d62;background:#ffedf2}.bl-stat[data-status=partial] .bl-stat-icon{color:#c68a13;background:#fff5d9}.bl-stat small{font-size:11px;color:var(--jos-muted,#64748b)}.bl-stat strong{display:block;font-size:20px;line-height:1.2;margin:4px 0;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}.bl-overview-more{margin:0 0 12px;font-size:12px;color:var(--jos-muted,#64748b)}.bl-overview-more>summary{cursor:pointer;padding:4px 0}.bl-overview-more .bl-stats{grid-template-columns:repeat(3,minmax(0,1fr));margin-top:8px}
.bl-quickbar{margin:0}.bl-quick-pills{display:flex;gap:7px;flex-wrap:wrap}.bl-quick-pills a{display:inline-flex;align-items:center;justify-content:center;min-height:36px;padding:6px 12px;border-radius:8px;border:1px solid var(--jos-line,#d7ddeb);background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a);font-size:12px;font-weight:700;text-decoration:none}.bl-quick-pills a[aria-disabled=true]{pointer-events:none;opacity:.5}.bl-quick-pills a.is-active{background:var(--jos-action,#006785);color:var(--jos-action-text,#fff);border-color:transparent}.bl-filter-toggle{display:flex;align-items:center;justify-content:space-between;gap:8px}.bl-filter-toggle>div{min-width:0}.bl-filter-toggle .bl-btn{font-size:11px;flex:none}.bl-filter-toggle{flex-wrap:wrap}.bl-fields,.bl-bulk-tools{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px 12px}.bl-field{min-width:0}.bl-field label{display:block;font-size:11px;color:var(--jos-muted,#64748b);margin-bottom:4px}.bl-field input,.bl-field select{width:100%;min-width:0;min-height:38px;border:1px solid var(--jos-line,#d7ddeb);border-radius:7px;padding:7px 9px;background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a);font:inherit;font-size:12px}.bl-filter-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:10px}.bl-bulk-tools .bl-field{padding:10px;border:1px solid var(--jos-line,#d7ddeb);border-radius:8px}.bl-bulk-tools button{margin-top:8px}
.bl-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 10px}.bl-toolbar>form:first-child label{display:flex;align-items:center;gap:6px;white-space:nowrap}.bl-toolbar select{min-height:36px;width:76px;border:1px solid var(--jos-line,#d7ddeb);border-radius:7px;padding:6px;background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a)}.bl-toolbar .list-search{margin-left:auto}.bl-toolbar .list-search input{width:100%;min-width:0}.bl-roster-card{padding:0}.bl-roster-card>.bl-toolbar{padding:10px 12px;margin:0}.bl-wrap{max-width:100%;overflow-x:auto}.bl-table:not(.client-roster-table){border-collapse:collapse;width:100%;font-size:12px}.bl-table:not(.client-roster-table) :is(td,th){padding:10px;text-align:left;border-bottom:1px solid var(--jos-line,#d7ddeb)}
.bl-code{font-weight:700}.bl-pill{display:inline-flex;align-items:center;padding:3px 7px;border-radius:6px;font-size:11px;font-weight:700;background:var(--jos-wash,#eef3f8);color:var(--jos-ink,#24334a)}.bl-due{color:#b42335;background:#ffedf0}.bl-paid{color:#166534;background:#e6f7ed}.j-shell[data-theme=dark] .bl-due{color:#ffb4c6;background:#482b3b}.j-shell[data-theme=dark] .bl-paid{color:#9ae7c1;background:#173f35}.bl-row-actions{display:flex;gap:5px;align-items:center;flex-wrap:wrap}.bl-status-toggle{border:1px solid var(--jos-line,#d7ddeb);border-radius:999px;padding:5px 9px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-weight:700;font-size:11px;white-space:nowrap;background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a);min-height:30px}.bl-status-toggle.is-on{color:#15803d}.bl-status-toggle.is-off{color:#b42335}.bl-toggle-dot{width:7px;height:7px;border-radius:50%;background:currentColor}.bl-status-toggle:disabled{opacity:.5;cursor:wait}
.bl-pages{display:flex;justify-content:space-between;gap:10px;align-items:center;padding:12px;flex-wrap:wrap;font-size:11px;color:var(--jos-muted,#64748b)}.bl-pages>span:last-child{display:flex;gap:4px;align-items:center;flex-wrap:wrap}.bl-pages a{display:inline-flex;align-items:center;justify-content:center;min-width:32px;min-height:34px;padding:5px 8px;border:1px solid var(--jos-line,#d7ddeb);border-radius:6px;text-decoration:none;color:var(--jos-ink,#24334a);background:var(--jos-paper,#fff)}.bl-pages a[aria-current=page]{background:var(--jos-action,#006785);color:var(--jos-action-text,#fff);border-color:transparent}.bl-pages a[aria-disabled=true]{opacity:.45;pointer-events:none}.bl-page-ellipsis{padding:0 3px}
@media(max-width:1250px){.bl-stats{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media(max-width:900px){.bl-fields,.bl-bulk-tools{grid-template-columns:repeat(2,minmax(0,1fr))}.bl-head h1{font-size:23px}.bl-stats{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:600px){.bl-head{gap:10px;margin-bottom:12px}.bl-head h1{font-size:22px}.bl-stat{padding:10px;min-height:70px}.bl-stat strong{font-size:20px}.bl-stats{gap:8px}.bl-overview-more .bl-stats{grid-template-columns:1fr}.bl-quick-pills{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}.bl-quick-pills a{padding:6px;font-size:11px}.bl-card{padding:10px}.bl-roster-card{padding:0}.bl-filter-toggle .bl-muted{display:none}.bl-toolbar .list-search{flex-basis:100%;max-width:none;order:-1;margin:0}.bl-page input[type=search]{font-size:16px}.bl-pages{justify-content:center;text-align:center}.bl-fields{grid-template-columns:repeat(2,minmax(0,1fr))}.bl-bulk-tools{grid-template-columns:1fr}}
.bl-head h1{border-left:4px solid #2586f5;padding-left:10px}.bl-head-actions{display:flex;gap:8px;align-items:center;margin-left:auto}.bl-period{display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:11px;color:var(--jos-muted,#64748b);margin-top:8px}.bl-period nav{display:flex;align-items:center;gap:10px}.bl-period nav a{display:grid;place-items:center;width:26px;height:26px;border:1px solid var(--jos-line,#d7ddeb);border-radius:6px;background:var(--jos-paper,#fff);font-size:20px;text-decoration:none;color:var(--jos-ink,#24334a)}.bl-period-note{font-size:10px;color:var(--jos-muted,#64748b);padding:0 0 8px}.bl-page .bl-main-filters{display:grid;grid-template-columns:minmax(160px,1fr) repeat(3,minmax(85px,.4fr)) 36px;gap:6px;min-width:0;margin:0}.bl-main-filters .bl-search-box{position:relative;min-width:0}.bl-main-filters input[type=search]{width:100%;height:36px;min-height:36px;border:1px solid var(--jos-line,#d7ddeb);border-radius:8px;padding:8px 50px 8px 12px;font:inherit;font-size:12px;background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a)}.bl-main-filters kbd{position:absolute;right:8px;top:11px;font-size:9px;color:var(--jos-muted,#64748b);pointer-events:none}.bl-main-filters select{width:100%;min-width:0;height:36px;min-height:36px;padding:6px;border:1px solid var(--jos-line,#d7ddeb);border-radius:8px;background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a);font:inherit;font-size:11px}.bl-payment-line{font-size:12px;font-weight:800;white-space:nowrap}.bl-payment-line.is-paid{color:#198754}.bl-payment-line.is-due{color:#d22c4f}.bl-payment-line.is-partial{color:#b5790b}.bl-payment-meta{display:flex;gap:7px;align-items:center;flex-wrap:wrap;font-size:10px}.bl-expiry{display:inline-flex;font-size:10px;font-weight:700;padding:3px 7px;border:1px solid transparent;border-radius:999px}.bl-expiry.is-future{color:#166534;background:#e6f7ed;border-color:#bde6ce}.bl-expiry.is-expired{color:#b42335;background:#ffedf0;border-color:#f3c1ca}.bl-expiry.is-unknown{color:var(--jos-muted,#64748b);background:var(--jos-wash,#eef3f8)}.bl-observed-status{display:block;width:fit-content;margin-top:4px;padding:2px 9px;border-radius:999px;font-size:10px;font-weight:700;color:var(--jos-muted,#64748b);background:var(--jos-wash,#eef3f8)}.bl-observed-status.is-online{color:#166534;background:#e6f7ed}.bl-observed-status.is-offline{color:#b42335;background:#ffedf0}.bl-optical-link{display:inline-block;margin-top:3px;font-size:10px}.j-shell[data-theme=dark] .bl-expiry.is-future,.j-shell[data-theme=dark] .bl-observed-status.is-online{color:#9ae7c1;background:#173f35;border-color:#2b6352}.j-shell[data-theme=dark] .bl-expiry.is-expired,.j-shell[data-theme=dark] .bl-observed-status.is-offline{color:#ffb4c6;background:#482b3b;border-color:#794254}.bl-page-size{white-space:nowrap}.bl-page-size select{height:32px;min-width:58px;background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a);border:1px solid var(--jos-line,#d7ddeb);border-radius:6px}

@media(max-width:600px){.bl-head-actions{margin:0}.bl-page .bl-stat{padding:10px 8px;gap:6px}.bl-stat-icon{width:27px;height:27px;font-size:17px}.bl-stat strong{font-size:18px}.bl-stat small{font-size:10px}.bl-page .bl-main-filters{flex-basis:100%}.bl-main-filters input[type=search]{font-size:16px;padding-right:8px}.bl-main-filters kbd{display:none}.bl-main-filters select{font-size:11px}.bl-period{font-size:10px;gap:8px}}
.bl-live-rates{font-size:10px;line-height:1.4;color:var(--jos-muted,#64748b);margin-top:4px}.bl-live-rates>span:first-child{color:var(--jos-action,#006785)}.bl-live-rates>span:last-of-type{color:#159457}.bl-no-traffic{font-size:9px;color:var(--jos-muted,#64748b)}.bl-phone{display:flex;align-items:center;gap:6px}.bl-whatsapp{color:#159457!important;font-size:17px;text-decoration:none}.bl-pppoe{font-size:10px;color:var(--jos-muted,#64748b)}.bl-copy{border:0;background:transparent;color:var(--jos-action,#006785);font-size:12px;margin-left:4px;padding:3px;cursor:pointer}.bl-copy-notice:empty{display:none}.bl-copy-notice{position:fixed;bottom:18px;right:18px;z-index:99;background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a);padding:8px 12px;border:1px solid var(--jos-line,#d7ddeb);border-radius:8px}.j-shell[data-theme=dark] .bl-payment-line.is-paid{color:#8ee0b5}.j-shell[data-theme=dark] .bl-payment-line.is-due{color:#ff9cb5}.j-shell[data-theme=dark] .bl-payment-line.is-partial{color:#f7ce77}
.bl-page .bl-filter{border:0;border-radius:0;padding:0;margin:0 0 10px;min-width:0}.j-shell[data-theme] .bl-page .bl-filter{background:transparent!important}.bl-filterbar{display:grid;grid-template-columns:minmax(0,1fr) auto auto;align-items:center;gap:8px;min-width:0}.bl-filterbar .bl-search-submit{width:36px;min-width:36px;height:36px;min-height:36px;padding:0}.bl-filterbar .bl-quick-pills{display:flex;flex-wrap:nowrap;gap:5px}.bl-filterbar .bl-quick-pills a{gap:5px;min-height:36px;padding:5px 9px;font-size:11px;white-space:nowrap}.bl-filter-tools{display:flex;align-items:center;gap:5px}.bl-filter-tools .bl-btn,.bl-page .bl-filter-tools .list-columns>summary{display:flex;align-items:center;justify-content:center;width:36px;min-width:36px;height:36px;min-height:36px;padding:0;border:1px solid var(--jos-line,#d7ddeb);border-radius:8px;background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a)}.bl-filter-tools .bl-btn[aria-expanded=true]{border-color:var(--jos-action,#006785);color:var(--jos-action,#006785);background:var(--jos-wash,#edf4ff)}.bl-columns-control{display:block}.bl-page .bl-filter-tools .list-columns>summary{font-size:0;list-style:none}.bl-filter-tools .list-columns>summary::-webkit-details-marker{display:none}.bl-filter-tools .list-columns>summary::before{content:'⚙';font-size:17px;line-height:1}.bl-filter-tools .list-column-options{inset-inline-start:auto;inset-inline-end:0}.bl-advanced-filters{margin-top:10px;padding:12px;border:1px solid var(--jos-line,#d7ddeb);border-radius:10px;background:var(--jos-paper,#fff)}
.bl-reference-actions{flex-wrap:wrap;gap:var(--billing-reference-action-gap,6px)}.bl-reference-actions>.bl-btn,.bl-reference-actions>.list-menu>summary{display:flex;align-items:center;min-height:34px;padding:7px 10px;font-size:11px;border-radius:var(--billing-reference-action-radius,7px);line-height:1.3}.bl-reference-actions .roster-menu-panel>.list-tools{display:grid;gap:2px;margin:0}.bl-reference-actions .roster-menu-panel>.list-tools>:is(a,button){display:block;width:100%;min-height:32px;padding:7px 9px;text-align:start;justify-content:flex-start;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;font-size:12px;line-height:1.3;text-decoration:none}.bl-reference-actions .roster-menu-panel>.list-tools>:is(a,button):hover{background:var(--jos-wash,#edf4ff)}
.bl-period-note{display:flex;align-items:center;justify-content:space-between;gap:6px 16px;flex-wrap:wrap}.bl-invoice-scope{display:flex;gap:12px;flex-wrap:wrap}.bl-invoice-scope a{color:var(--jos-action,#075af2);text-decoration:none}.bl-invoice-scope a[aria-current=page]{font-weight:750;text-decoration:underline}.bl-payment-line.is-unbilled{color:var(--jos-muted,#64748b);white-space:normal;font-weight:650}.bl-package-charge{display:block;font-size:10px;color:var(--jos-muted,#64748b);margin-top:3px}
@media(max-width:1100px){.bl-filterbar{grid-template-columns:minmax(0,1fr) auto}.bl-page .bl-main-filters{grid-column:1/-1}.bl-filterbar .bl-quick-pills{gap:6px}.bl-filter-tools{justify-self:end}}
@media(max-width:600px){.bl-page .bl-main-filters{grid-template-columns:repeat(3,minmax(0,1fr)) 36px}.bl-main-filters .bl-search-box{grid-column:1/4}.bl-main-filters .bl-search-submit{grid-column:4;grid-row:1}.bl-main-filters select{grid-row:2}.bl-main-filters select:last-of-type{grid-column:3/5}.bl-filterbar{gap:7px}.bl-filterbar .bl-quick-pills{gap:4px}.bl-filterbar .bl-quick-pills a{padding:5px 7px;font-size:10px}.bl-filter-tools{gap:4px}.bl-filter-tools .bl-btn,.bl-page .bl-filter-tools .list-columns>summary{width:32px;min-width:32px}.bl-advanced-filters{padding:10px}}
@media print{.bl-no-print,.bl-filter,.bl-toolbar,.bl-pages{display:none!important}}
  `}</style>

  <header className="bl-topbar bl-no-print" data-staff-head>
    <div className="bl-head">
      <div><div className="bl-breadcrumb"><span>{t("Billing")}</span><span>›</span><strong>{t("Billing List")}</strong></div><h1><span className="ref-heading-icon"><ReferenceIcon name="card"/></span>{t("Billing List")}</h1><p className="ref-bill-intro">{t("Manage client bills, payments and service status")}</p><div className="bl-period"><nav aria-label={t("Billing month")}><Link to={periodUrl(-1)} aria-label={t("Previous month")}>‹</Link><strong>{periodLabel}</strong><Link to={periodUrl(1)} aria-label={t("Next month")}>›</Link></nav><span>{t("Total Bills")}: <b>{Number(ps.total_bills||0).toLocaleString("en-BD")}</b> · {t("Paid Clients")}: <b>{ps.paid_clients??"—"}</b> · {t("Due Clients")}: <b>{ps.unpaid_clients??"—"}</b> · {t("Partial")}: <b>{ps.partial_clients??"—"}</b></span></div></div>
      <BillingReferenceActions>
        <BillingReferenceAddClient allowed={d.canCreateClient} label={t("Add Client")} />
        {d.canSell&&<Link className="bl-btn bl-blue" data-menu-key="billing-new-sale" to="/inventory/pos?new=sale">＋ {t("New Sale")}</Link>}
        {referenceInvoice&&d.listView.items.some(i=>i.id==="refresh"&&["menu","toolbar"].includes(i.place))&&<div className="ref-bill-refresh"><ListActions list="billing" mode="page" view={{...d.listView,canManage:false,items:d.listView.items.filter(i=>i.id==="refresh").map(i=>({...i,place:"toolbar" as const}))}} commands={pageCommands}/></div>}
          {exportItems.length>0&&<ListActionDisclosure className="list-menu roster-page-export" summary={t("Export")} summaryProps={{"data-menu-key":"billing-export"} as ComponentPropsWithoutRef<"summary">}><ListActions list="billing" mode="page" view={exportView} commands={pageCommands}/></ListActionDisclosure>}
          <ListPageDisclosure available={d.canGenerate||moreView.items.some(item=>item.place==="toolbar")||d.listView.canManage||selected.length>0} className="list-menu roster-page-more" summary="⋯" summaryProps={{"data-menu-key":"billing-tools","aria-label":t("Tools"),title:t("Tools")} as ComponentPropsWithoutRef<"summary">}>
            {d.canGenerate&&<Link data-menu-key="billing-generate-bill" to={"/billing/run?period="+d.billingPeriod}>{t("Monthly billing schedule")}</Link>}
            <ListActions list="billing" mode="page" view={moreView} selected={selected.length} commands={pageCommands}/>
            {configuring&&d.listView.canManage&&<><Link data-menu-key="billing-settings" to="/settings/list-layout/billing">{t("Customize list")}</Link><Link data-menu-key="billing-action-settings" to="/settings/list-layout/billing?tab=row-actions">{t("Customize actions")}</Link></>}
          </ListPageDisclosure>
      </BillingReferenceActions>
    </div>
  </header>
  <span className="bl-copy-notice" role="status" aria-live="polite">{copyNotice}</span>
  {selectionNotice&&<p className="bl-muted" role="status" style={{color:"#92400e"}}>{selectionNotice}</p>}



  {d.canBulk && selected.length>0 && bulkMode && d.listView.items.some(i=>i.id==="bulk-"+bulkMode) && <section className="bl-card list-selected">
    <h2>{t(d.listView.items.find(i=>i.id==="bulk-"+bulkMode)?.label||"Bulk Client Operations")}</h2>
    <div className="bl-bulk-tools">
    {bulkMode==="set-box"&&<div className="bl-field" style={{minWidth:190,flex:"1 1 190px"}}>
      <label>{t("Bulk Zone / Box Change")}</label>
      <select value={bulkBox} onChange={e=>setBulkBox(e.currentTarget.value)}>
        <option value="">{t("Select destination Box")}</option>
        {(d.boxes as any[]).map((x:any)=>{const sub=(d.subs as any[]).find((row:any)=>Number(row.id)===Number(x.parent_id));const zone=(d.zones as any[]).find((row:any)=>Number(row.id)===Number(sub?.parent_id));return <option key={x.id} value={x.id}>{[zone?.name,sub?.name,x.name].filter(Boolean).join(" / ")}</option>;})}
      </select>
      <button className="bl-btn" disabled={!selected.length||!bulkBox||bulkBusy} onClick={()=>runBulk("set-box",{boxId:Number(bulkBox)},"move to selected Box")}>{t("Bulk Box Change")}</button>
    </div>}
    {bulkMode==="set-district"&&<div className="bl-field" style={{minWidth:170,flex:"1 1 170px"}}>
      <label>{t("District")}</label>
      <input value={bulkDistrict} maxLength={120} onChange={e=>setBulkDistrict(e.currentTarget.value)} placeholder={t("District")}/>
      <button className="bl-btn" disabled={!selected.length||!bulkDistrict.trim()||bulkBusy} onClick={()=>runBulk("set-location",{field:"district",value:bulkDistrict.trim()},"change district to "+bulkDistrict.trim())}>{t("Bulk District Change")}</button>
    </div>}
    {bulkMode==="set-thana"&&<div className="bl-field" style={{minWidth:170,flex:"1 1 170px"}}>
      <label>{t("Upazila / Thana")}</label>
      <input value={bulkUpazila} maxLength={120} onChange={e=>setBulkUpazila(e.currentTarget.value)} placeholder={t("Upazila / Thana")}/>
      <button className="bl-btn" disabled={!selected.length||!bulkUpazila.trim()||bulkBusy} onClick={()=>runBulk("set-location",{field:"upazila",value:bulkUpazila.trim()},"change Upazila/Thana to "+bulkUpazila.trim())}>{t("Bulk Thana Change")}</button>
    </div>}
    {bulkMode==="assign-employee"&&<div className="bl-field" style={{minWidth:190,flex:"1 1 190px"}}>
      <label>{t("Assign to Employee")}</label>
      <select value={bulkStaff} onChange={e=>setBulkStaff(e.currentTarget.value)}>
        <option value="">{t("Select Employee")}</option>
        {(d.staff as any[]).map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}
      </select>
      <button className="bl-btn" disabled={!selected.length||!bulkStaff||bulkBusy} onClick={()=>runBulk("assign-employee",{staffId:Number(bulkStaff)},"assign employee")}>{t("Assign to Employee")}</button>
    </div>}
    {bulkMode==="extend-expiry"&&<div className="bl-field" style={{minWidth:150,flex:"1 1 150px"}}>
      <label>{t("Extend Billing Date (Days)")}</label>
      <input type="number" min="1" max="365" value={extendDays} onChange={e=>setExtendDays(e.currentTarget.value)}/>
      <button className="bl-btn" disabled={!selected.length||!extendDays||Number(extendDays)<1||Number(extendDays)>365||bulkBusy} onClick={()=>runBulk("extend-expiry",{days:Number(extendDays)},`extend expiry by ${extendDays} days`)}>{t("Bulk Billing Date Extend")}</button>
    </div>}
    {bulkMode==="set-status"&&<div className="bl-field" style={{minWidth:160,flex:"1 1 160px"}}>
      <label>{t("Bulk Status Change")}</label>
      <select value={bulkTargetStatus} onChange={e=>setBulkTargetStatus(e.currentTarget.value)}><option value="">{t("Select Status")}</option><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option></select>
      <button className="bl-btn" disabled={!selected.length||!bulkTargetStatus||bulkBusy} onClick={()=>runBulk("set-status",{status:bulkTargetStatus},"change status to "+bulkTargetStatus)}>{t("Bulk Status Change")}</button>
    </div>}
    {bulkMode==="set-profile"&&<div className="bl-field" style={{minWidth:170,flex:"1 1 170px"}}>
      <label>{t("Bulk Profile Change")}</label>
      <select value={bulkProfile} onChange={e=>setBulkProfile(e.currentTarget.value)}><option value="">{t("Select Profile")}</option>{["Home","Corporate","SME","Reseller"].map(profile=><option key={profile} value={profile}>{t(profile)}</option>)}</select>
      <button className="bl-btn" disabled={!selected.length||!bulkProfile||bulkBusy} onClick={()=>runBulk("set-profile",{profile:bulkProfile},"change client profile to "+bulkProfile)}>{t("Bulk Profile Change")}</button>
    </div>}
    {bulkMode==="set-vip"&&<div className="bl-field" style={{minWidth:220,flex:"1 1 220px"}}>
      <label>{t("VIP Client")}</label>
      <div style={{display:"flex",gap:6,flexWrap:"wrap"}}><button className="bl-btn" disabled={!selected.length||bulkBusy} onClick={()=>runBulk("set-vip",{vip:true},"mark selected clients as VIP")}>{t("Bulk Update to VIP Client")}</button><button className="bl-btn" disabled={!selected.length||bulkBusy} onClick={()=>runBulk("set-vip",{vip:false},"remove VIP status from selected clients")}>{t("Bulk Remove from VIP Client")}</button></div>
    </div>}
    </div></section>}
  <StaffSummaryCards list="billing" owner={d.preferenceOwner}><nav data-staff-kpis className="bl-stats" aria-label={t("Billing summary")} data-erp-style="item:billing-list-summary">
    {[
      {label:language==="bn"?"মোট বিল":"Total Billed",value:ps.billed_amount,filter:"billed",kind:"balance",icon:"invoice"},
      {label:t("Collected"),value:ps.collected,filter:"collected",kind:"collected",icon:"paid"},
      {label:t("Due"),value:ps.due,filter:"due",kind:"outstanding",icon:"due",key:"billing-summary-due-amount"},
      {label:t("Expired"),value:ps.overdue_clients,filter:"overdue",kind:"overdue",icon:"clock",count:true},
      {label:t("Total Bills"),value:ps.total_bills,filter:"billed",kind:"all",icon:"invoice",optional:true,count:true},
      {label:t("Paid Clients"),value:ps.paid_clients,filter:"paid",kind:"paid",icon:"paid",optional:true,count:true},
      {label:t("Unpaid / Due"),value:ps.unpaid_clients,filter:"unpaid",kind:"due",icon:"due",optional:true,count:true},
      {label:t("Partial Paid"),value:ps.partial_clients,filter:"partial",kind:"partial",icon:"clock",optional:true,count:true},
    ].filter(card=>card.value!=null).map(card=>{
      const props={"data-card-title":card.label,"data-status":card.kind,"data-menu-key":card.key,"data-optional-card":card.optional,className:"bl-stat",title:card.kind==="overdue"?t("Overdue"):card.label};
      const content=<><span className="bl-stat-icon" aria-hidden="true"><ReferenceIcon name={card.icon as ComponentPropsWithoutRef<typeof ReferenceIcon>["name"]}/></span>
        <span className="bill-figure"><small>{card.label}</small><strong>{card.count?Number(card.value).toLocaleString("en-BD"):money(card.value)}</strong></span></>;
      return d.canFilterPayment?<Link key={card.kind} {...props} aria-current={d.f.payment===card.filter?"page":undefined} to={filterUrl({payment_status:card.filter})}>{content}</Link>:<div key={card.kind} {...props}>{content}</div>;
    })}
  {d.canFilterConnection&&(["online","offline"] as const).map(state=>{const label=t(state==="online"?"Online Clients":"Offline Clients");return <Link key={state} className="bl-stat" data-menu-key={"billing-summary-"+state} data-card-title={label} data-optional-card data-connection-card={state} preventScrollReset to={filterUrl({connection_status:state,page:"1"})}><span className="bl-stat-icon" aria-hidden="true"><ReferenceIcon name={state}/></span><span><strong>{ps[state+"_clients"]==null?"—":Number(ps[state+"_clients"]).toLocaleString("en-BD")}</strong><small>{label}</small></span></Link>})}</nav></StaffSummaryCards>
  <div className="bl-period-note"><span>{periodLabel} · {t("Collections and dues for this invoice month")}</span>{d.canFilterPayment&&<nav className="bl-invoice-scope" aria-label={language==="bn"?"মাসিক ইনভয়েসের পরিসর":"Monthly invoice coverage"}><Link data-menu-key="billing-billed-month" aria-current={d.f.payment==="billed"?"page":undefined} to={filterUrl({payment_status:"billed"})}>{billedMonthLabel} <b>{Number(ps.billed_clients||0).toLocaleString("en-BD")}</b></Link><span data-menu-key="billing-no-invoice">{t("No Invoice")} <b>{Number(ps.no_invoice_clients||0).toLocaleString("en-BD")}</b></span></nav>}</div>
  <section data-staff-filters className="bl-filter"><BillingReferenceQuickFilters label={t("Billing quick filters")}>
    <Link preventScrollReset aria-current={!d.f.payment?"page":undefined} className={!d.f.payment?"is-active":""} to={filterUrl({payment_status:""})}>{allClientsLabel} <b>{Number(ps.billed_clients||0).toLocaleString("en-BD")}</b></Link>
    {d.canFilterPayment&&<Link preventScrollReset aria-current={d.f.payment==="paid"?"page":undefined} className={d.f.payment==="paid"?"is-active bl-paid-pill":"bl-paid-pill"} to={filterUrl({payment_status:"paid"})}>{t("Paid")} <b>{ps.paid_clients??"—"}</b></Link>}
    {d.canFilterPayment&&<Link preventScrollReset aria-current={d.f.payment==="unpaid"?"page":undefined} className={d.f.payment==="unpaid"?"is-active bl-due-pill":"bl-due-pill"} to={filterUrl({payment_status:"unpaid"})}>{t("Due")} <b>{ps.unpaid_clients??"—"}</b></Link>}
    {d.canFilterPayment&&<Link preventScrollReset aria-current={d.f.payment==="partial"?"page":undefined} className={d.f.payment==="partial"?"is-active bl-partial-pill":"bl-partial-pill"} to={filterUrl({payment_status:"partial"})}>{t("Partial")} <b>{ps.partial_clients??"—"}</b></Link>}
      </BillingReferenceQuickFilters><h2 className="ref-ledger-title">{t("Filters")}</h2>
    <BillingReferenceFilterControls>
      <Form method="get" action="/billing/list" className="bl-main-filters" data-filters-open={mobileFilters} role="search" aria-label={t("Billing List")} data-erp-style="item:billing-list-search">
        <input type="hidden" name="limit" value={d.showAll?"all":String(d.limit)}/><input type="hidden" name="period" value={d.billingPeriod}/>
        {Array.from(params.entries()).filter(([key])=>!["limit","period","page","q","zone","package","payment_method"].includes(key)).map(([key,value])=><input key={key} type="hidden" name={key} value={value}/>)}
        <UnifiedSearchBar id="billing-list-search-input" data-list-search name="q" aria-label={t("Search")} defaultValue={d.f.q} placeholder={t(d.canSearchNetwork?"Name, code, PPPoE, mobile, MAC, OLT/ONU…":"Name, code, PPPoE, mobile…")} />
        <button type="button" className="ref-mobile-filter" aria-expanded={mobileFilters} onClick={()=>setMobileFilters(v=>!v)}>{t("Filter")}</button>
        <select aria-label={t("Zone")} name="zone" defaultValue={d.f.zone}><option value="">{t("All Zones")}</option>{(d.zones as any[]).map(zone=><option key={zone.id} value={zone.id}>{zone.name}</option>)}</select>
        <select aria-label={t("Package")} name="package" defaultValue={d.f.pkg}><option value="">{t("All Packages")}</option>{(d.packages as any[]).map(pkg=><option key={pkg.id} value={pkg.id}>{pkg.name}</option>)}</select>
    {d.canFilterMethod&&<select aria-label={t("Payment Method")} name="payment_method" defaultValue={d.f.method}><option value="">{t("All Methods")}</option>{[["cash","Cash"],["bkash","bKash"],["nagad","Nagad"],["bank","Bank"]].map(([value,label])=><option key={value} value={value}>{t(label)}</option>)}</select>}
      </Form>

      <div className="bl-filter-tools">
        <button type="button" className="bl-btn bl-advanced-toggle" aria-label={t("Advanced Filters")} title={t("Advanced Filters")} aria-expanded={expanded} aria-controls="billing-advanced-filters" onClick={()=>setExpanded(v=>!v)}><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2.5" fill="var(--jos-paper,#fff)"/><circle cx="15" cy="17" r="2.5" fill="var(--jos-paper,#fff)"/></svg></button>
        <div className="bl-columns-control" title={t("Column Visibility")}><ListColumns list="billing" view={d.listView} owner={d.preferenceOwner}/></div>
      </div>
    </BillingReferenceFilterControls>
    {expanded&&<Form id="billing-advanced-filters" className="bl-advanced-filters" method="get" action="/billing/list">
      <input type="hidden" name="limit" value={d.showAll?"all":String(d.limit)}/><input type="hidden" name="period" value={d.billingPeriod}/><input type="hidden" name="payment_method" value={d.f.method}/><input type="hidden" name="sort" value={d.sortKey}/><input type="hidden" name="dir" value={d.sortDirection}/>
      <div className="bl-fields">
    {d.canFilterServer&&<div className="bl-field"><label>{t("Server")}</label><select name="server" defaultValue={d.f.server}><option value="">{t("All Servers")}</option>{(d.servers as any[]).map(x=><option key={x.value} value={x.value}>{x.label||x.value}</option>)}</select></div>}
        <div className="bl-field"><label>{t("Protocol Type")}</label><select name="protocol" defaultValue={d.f.protocol}><option value="">{t("All Protocols")}</option>{(d.protocols as any[]).map(x=><option key={x.value} value={x.value}>{x.value}</option>)}</select></div>
        <div className="bl-field"><label>{t("Zone")}</label><select name="zone" defaultValue={d.f.zone}><option value="">{t("All Zones")}</option>{(d.zones as any[]).map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
        <div className="bl-field"><label>{t("Sub Zone")}</label><select name="sub_zone" defaultValue={d.f.sub}><option value="">{t("All Sub Zones")}</option>{(d.subs as any[]).filter((x:any)=>!d.f.zone||String(x.parent_id)===d.f.zone).map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
        <div className="bl-field"><label>{t("Box")}</label><select name="box" defaultValue={d.f.box}><option value="">{t("All Boxes")}</option>{(d.boxes as any[]).filter((x:any)=>!d.f.sub||String(x.parent_id)===d.f.sub).map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
        <div className="bl-field"><label>{t("Package")}</label><select name="package" defaultValue={d.f.pkg}><option value="">{t("All Packages")}</option>{(d.packages as any[]).map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
        {d.canFilterBilling!==false&&<div className="bl-field"><label>{t("Billing Status")}</label><select name="billing_status" aria-label={t("Billing Status")} key={d.f.billing} defaultValue={d.f.billing}><option value="">{t("All")}</option>{directoryStatusOptions([...d.billings,{value:"expired",label:t("Expired")},{value:"due",label:t("Due")}],language==="bn").filter(option=>["active","expired","due"].includes(option.value)).map(x=><option key={x.value} value={x.value}>{x.label}</option>)}</select></div>}
    {d.canFilterPayment&&<div className="bl-field"><label>{t("Payment Status")}</label><select name="payment_status" defaultValue={d.f.payment}><option value="">{allClientsLabel}</option><option value="billed">{billedMonthLabel}</option><option value="paid">{t("Paid")}</option><option value="unpaid">{t("Unpaid")}</option><option value="partial">{t("Partially Paid")}</option><option value="due">{t("Outstanding balance")}</option></select></div>}
    {d.canFilterConnection&&<div className="bl-field"><label>{t("Connection Snapshot")}</label><select name="connection_status" defaultValue={d.f.live}><option value="">{t("All statuses")}</option><option value="online">{t("Online")}</option><option value="offline">{t("Offline")}</option><option value="unknown">{t("Unknown")}</option></select></div>}
        <div className="bl-field"><label>{t("Connection Type")}</label><select name="connection_type" defaultValue={d.f.connection}><option value="">{t("All")}</option>{(d.connections as any[]).map(x=><option key={x.value} value={x.value}>{x.value}</option>)}</select></div>
        <div className="bl-field"><label>{t("Client Type")}</label><select name="client_type" defaultValue={d.f.client}><option value="">{t("All")}</option>{(d.clients as any[]).map(x=><option key={x.value} value={x.value}>{x.value}</option>)}</select></div>
        {d.f.status&&<input type="hidden" name="customer_status" value={d.f.status}/>}
        <div className="bl-field"><label>{t("Expire From")}</label><input type="date" name="expire_from" defaultValue={d.f.from}/></div>
        <div className="bl-field"><label>{t("Expire To")}</label><input type="date" name="expire_to" defaultValue={d.f.to}/></div>
      </div>
      <input type="hidden" name="q" value={d.f.q}/>
      <div className="bl-filter-actions"><Link className="bl-btn" to="/billing/list">{t("Reset")}</Link><button className="bl-btn bl-blue" type="submit">{t("Apply Filters")}</button></div>
    </Form>}
  </section>

  <section data-staff-results className="bl-card bl-roster-card">
    <div className="ref-mobile-list-title"><h2>{t("Billing List")} <small>({Number(d.total||0).toLocaleString("en-BD")})</small></h2><label><span className="sr-only">{t("Invoice Month")}</span><input type="month" aria-label={t("Invoice Month")} value={d.billingPeriod} onChange={e=>{if(/^\d{4}-\d{2}$/.test(e.target.value))window.location.assign(filterUrl({period:e.target.value}))}}/></label></div>


    <StaffLedgerProvider list="billing" networkFields={d.ledgerNetwork} showPresence={canShowPresence} revalidate={revalidator.revalidate} owner={d.preferenceOwner} view={d.listView}><StaffListTools list="billing" selectionAction={d.canSync&&<SelectedSync list="billing" view={d.listView} ids={selected} disabled={bulkBusy} onUpdated={()=>revalidator.revalidate()}/>} tableId="billing-list-table" title="Billing Collection List" owner={d.preferenceOwner} allowedSort={d.allowedSort} limit={d.showAll?"all":d.limit}/><div className="bl-wrap client-roster-wrap"><table id="billing-list-table" data-flat-ledger={referenceInvoice} className="bl-table client-roster-table">
      <thead><tr>
        <th className="roster-select"><input aria-label={t("Select up to 100 customers on this page")} type="checkbox" checked={pageIds.length>0&&pageIds.slice(0,100).every(id=>selected.includes(id))} onChange={e=>toggleAll(e.currentTarget.checked)}/></th>
        <StaffLedgerCells list="billing" view={d.listView}/><GroupedListCells list="billing" view={d.listView} groups={invoiceGroups}>
        <th>{t("Customer Code")}</th><th>{sortLabel("username","ID / PPPoE")}</th><th>{t("Customer Name")}</th><th>{t("Mobile Number")}</th>
        <th>{sortLabel("zone",t("Zone"))}</th><th>{t("Client Type")}</th><th>{t("Connection Type")}</th><th>{t("Registered Address")}</th>
        <th>{t("Package")}</th><th>{t("Speed")}</th><th>{sortLabel("expire",t("Expire Date"))}</th><th>{t("Monthly Bill")}</th><th>{t("Received")}</th>
        <th>{t("VAT")}</th><th>{sortLabel("due",t("Due"))}</th><th>{t("Advance")}</th><th>{t("Payment Date")}</th><th>{t("Server")}</th><th>{t("M.Status / Last Seen")}</th><th>{t("B.Status")}</th></GroupedListCells>{referenceInvoice&&[["c0","Customer Code","code"],["c11","Invoice Month","month"],["c11","Amount","amount"],["c12","Paid Amount","received"],["c14","Due Amount","due"],["c19","Billing Status","state"],["c10","Bill due","date"]].filter(([field])=>sourceFieldVisible(field)).map(([field,label,key])=><th key={key} scope="col" data-list-col={field} className={"ref-invoice-cell ref-invoice-"+key}>{t(label)}</th>)}<th className="roster-group roster-actions" data-roster-group="actions">{t("Action")}</th>
      </tr></thead><tbody>
        {(d.rows as any[]).map((r,index)=><tr key={r.id} data-client-id={r.id} data-ref-expanded={openCards.includes(r.id)}>
          <td className="roster-select"><span className="ref-bill-serial">{(d.page-1)*d.limit+index+1}</span><input aria-label={t("Select customer {name}").replace("{name}",String(r.name||""))} type="checkbox" checked={selected.includes(Number(r.id))} onChange={e=>toggleOne(Number(r.id),e.currentTarget.checked)}/></td>
          <StaffLedgerCells list="billing" view={d.listView} row={r}/><GroupedListCells list="billing" view={d.listView} groups={invoiceGroups} row={r}>
          <td><span className="roster-code"><ReferenceIcon name="person"/>{t("Code")}: {r.client_code||"—"}</span>{r.client_code&&<button type="button" className="bl-copy" title={t("Copy customer code")} aria-label={t("Copy customer code")} onClick={()=>copyValue(r.client_code)}>⧉</button>}{Number(r.is_vip)===1&&<div className="bl-muted">{t("VIP Client")}</div>}</td><td><span className="bl-pppoe">PPP: {canShowNetworkDetails&&r.username?<ClientRemoteIpLink ip={r.live_traffic?.ip_state==="live"?r.live_traffic?.live_pppoe_ip:null} state={r.live_traffic?.ip_state} sourceColumns={["c17","c18"]}>{r.username}</ClientRemoteIpLink>:r.username||"—"}</span>{r.username&&<button type="button" className="bl-copy" title={t("Copy PPPoE username")} aria-label={t("Copy PPPoE username")} onClick={()=>copyValue(r.username)}>⧉</button>}</td><td><div className="bl-identity roster-identity"><RosterPhoto id={Number(r.id)} name={String(r.name||"?")} photo={Number(r.has_profile_photo)===1} className="bl-avatar roster-avatar"/><Link className="roster-name" to={"/customers/"+r.id}>{r.name}</Link></div>{sourceFieldVisible("c3")&&<span className="ref-bill-phone" data-list-col="c3">{r.mobile_number||r.phone}</span>}{canShowNetworkDetails&&<div className="bl-optical-link" data-list-col="c17"><div data-list-col="c18"><ClientNetworkDetails customerId={Number(r.id)} allowed={canShowNetworkDetails} mode="optical"/></div></div>}</td>
          <td><span className="bl-phone">{displayMobile(r.mobile_number||r.phone)}{whatsapp(r.mobile_number||r.phone)&&<a className="bl-whatsapp" href={whatsapp(r.mobile_number||r.phone)!} target="_blank" rel="noopener noreferrer" title={t("Open WhatsApp")} aria-label={t("Open WhatsApp")}><BrandIcon brand="whatsapp"/></a>}</span></td><td><span className="roster-code">⌖ {[r.zone_name,r.sub_zone_name,r.box_name].filter(Boolean).join(" · ")||t("Not assigned")}</span></td>
          <td>{r.client_type||"—"}{r.client_profile&&<div className="bl-muted">{t(r.client_profile)}</div>}</td><td>{r.connection_type||"—"}</td><td>{r.address||"—"}</td><td><span className="roster-package"><ReferenceIcon name="online"/>{r.package_name||"—"}</span>{canShowNetworkDetails&&<div data-list-col="c17"><div data-list-col="c18"><div className="bl-live-rates"><span>↓ {trafficRate(r.live_traffic?.download_bps)}</span> · <span>↑ {trafficRate(r.live_traffic?.upload_bps)}</span>{!r.live_traffic?.rate_sampled_at&&<small className="bl-no-traffic"> · {t("no fresh sample")}</small>}</div>{r.live_traffic?.rate_sampled_at&&<ClientTrafficSparkline history={r.live_traffic.rate_history||[]} compact/>}<ClientNetworkDetails customerId={Number(r.id)} allowed={canShowNetworkDetails} mode="traffic" label={t("Live graph")}/></div></div>}</td><td>{r.speed_mbps?r.speed_mbps+" Mbps":"—"}</td>
          <td><CustomerBillingSettings customerId={Number(r.id)} customerName={r.name} expiry={r.expire_date} isVip={r.is_vip===undefined?undefined:Number(r.is_vip)===1} allowed={d.listView.items.some(item=>["extend-date","grace-date","edit"].includes(item.id))} from="billing" variant="inline"><span className={"bl-expiry is-"+expiryState(r.expire_date)}>{expiryLabel(r.expire_date)}</span></CustomerBillingSettings></td><td>{money(r.period_amount)}{r.has_permanent_discount&&<small title={t("Permanent Discount")}> · {t("Permanent Discount")}</small>}</td><td>{money(r.period_received)}</td><td title={r.period_vat==null?t("VAT is not tracked in this ledger"):undefined}>{r.period_vat==null?"—":money(r.period_vat)}</td>
          <td><span title={r.period_payment_status==="no-invoice"?noInvoiceLabel:undefined} className={"bl-payment-line "+(r.period_payment_status==="no-invoice"?"is-unbilled":r.period_payment_status==="partial"?"is-partial":Number(r.period_due)>0?"is-due":"is-paid")}>{r.period_payment_status==null?"—":r.period_payment_status==="paid"?money(r.period_received):r.period_payment_status==="partial"?t("Partial")+": "+money(r.period_due):r.period_payment_status==="unpaid"?t("Due")+": "+money(r.period_due):t("No Invoice")}</span>{r.period_payment_status==="no-invoice"&&sourceFieldVisible("c11")&&r.monthly_bill!=null&&<small className="bl-package-charge" data-list-col="c11" title={packageChargeLabel} aria-label={packageChargeLabel+": "+money(r.monthly_bill)}>{t("Package")}: {money(r.monthly_bill)}</small>}</td><td>{money(r.advance)}</td><td><span className="bl-payment-meta">{r.period_payment_method&&<PaymentMethodBadge method={r.period_payment_method}/>}{r.period_last_payment&&<span>{dateText(r.period_last_payment)}</span>}</span></td><td><span className="roster-package">◉ {r.server_name||t("Not assigned")}</span></td>
          <td>{/* BEGIN owner-freeze: billing-list-internet-control */}<CustomerConnectionControl customerId={Number(r.id)} customerName={r.name||""} customerCode={r.client_code||r.username||""} observedStatus={observedPresence(r)} connectionHistory={r.connection_history} onlineSince={canShowPresence?r.online_since:undefined} offlineSince={r.offline_since} statusVisible={canShowPresence} allowed={d.canBulk&&d.canSync} lazy compact presentation="list"/>{/* END owner-freeze: billing-list-internet-control */}</td>

          <td>{paymentBadge(r)}<ConfiguredBillingStatus options={d.billings as {value:string;label:string}[]} value={r.billing_status} customerId={Number(r.id)} canEdit={d.canBulk&&d.listView.items.some(item=>item.id==="edit")}/><div className="bill-controls">{r.period_payment_status?<BillingStatusAction collectLabel={language==="bn"?"বিল আদায়":"Collect Bill"} pendingCount={r.pending_collection_count} billingStatus={r.billing_status} compactActions={referenceInvoice&&!openCards.includes(r.id)} customerId={Number(r.id)} customerCode={r.client_code||r.username||""} customerName={r.name||""} phone={r.mobile_number||r.phone||undefined} due={r.period_due} received={r.period_received} expiry={r.expire_date} period={d.billingPeriod} status={r.period_payment_status||"no-invoice"} style={{color:receiveAction?.text||undefined,background:receiveAction?.background||undefined}} allowed={mayCollect} canViewPayments={d.canViewPayments} canEditPayment={d.canEditPayment} receiptPaymentId={r.period_receipt_payment_id}/>:<span>—</span>}{invoiceAction?<Link className="bill-invoice" title={t("Invoice")} data-menu-key="billing-invoices" to={invoiceAction.href.replaceAll("{id}",encodeURIComponent(String(r.id)))} aria-label={t("Invoice")+" · "+(r.name||r.client_code||"")}>{invoiceLabel}</Link>:
            canDownloadInvoice&&r.period_invoice_count>0&&<a className="bill-invoice" data-menu-key="billing-download" href={"/billing/invoices/print?customer_ids="+encodeURIComponent(r.id)} target="_blank" rel="noopener noreferrer" title={t("Invoices")+" · "+r.name} aria-label={t("Invoice")+" · "+(r.name||r.client_code||"")}>{invoiceLabel}</a>}</div>{/* BEGIN owner-freeze: billing-list-observed-badge */}{/* Connection status is displayed once beneath the Internet control. */}{/* END owner-freeze: billing-list-observed-badge */}</td>
          </GroupedListCells>
          {referenceInvoice&&<>
            {sourceFieldVisible("c0")&&<td className="ref-invoice-cell ref-invoice-code" data-list-col="c0"><span>{r.client_code||"—"}</span></td>}
            {sourceFieldVisible("c11")&&<><td className="ref-invoice-cell ref-invoice-month" data-list-col="c11">{periodLabel}</td><td className="ref-invoice-cell ref-invoice-amount" data-list-col="c11">{r.period_invoice_count===0?"—":money(r.period_amount)}</td></>}
            {sourceFieldVisible("c12")&&<td className="ref-invoice-cell ref-invoice-received" data-list-col="c12">{money(r.period_received)}</td>}
            {sourceFieldVisible("c14")&&<td className="ref-invoice-cell ref-invoice-due" data-list-col="c14">{money(r.period_due)}</td>}
            {sourceFieldVisible("c19")&&<td className="ref-invoice-cell ref-invoice-state" data-list-col="c19">{paymentBadge(r)}</td>}
            {sourceFieldVisible("c10")&&<td className="ref-invoice-cell ref-invoice-date" data-list-col="c10"><ReferenceIcon name="calendar"/>{r.bill_due_date?t("Bill due"):t("Expiry")} · {String(r.bill_due_date||r.expire_date||"—").slice(0,10)}</td>}
          </>}
          <td className="roster-group roster-actions" data-roster-label={t("Action")} data-roster-group="actions"><ListActions rowDetails={referenceInvoice?<button type="button" className="ref-mobile-card-toggle roster-details-item" aria-expanded={openCards.includes(r.id)} aria-label={t("Card details")+" · "+r.name} onClick={event=>{const menu=event.currentTarget.closest("details");if(menu)menu.open=false;setOpenCards(ids=>ids.includes(r.id)?ids.filter(id=>id!==r.id):[...ids,r.id]);}} title={t("Details")}>{openCards.includes(r.id)?t("Hide details"):t("Details")}</button>:undefined} list="billing" mode="row" view={rowView} row={r} receiveAllowed={mayCollect} receivePeriod={d.billingPeriod} commands={{status:d.canBulk&&<button type="button" className={"bl-status-toggle "+(r.status==="active"?"is-on":"is-off")} disabled={bulkBusy} aria-label={t(r.status==="active"?"Set customer inactive (stops future invoices)":"Set customer active (resumes future billing)")} aria-pressed={r.status==="active"} title={t("Customer Status")+": "+t(r.status==="active"?"Active":"Inactive")} onClick={()=>toggleCustomerStatus(Number(r.id),String(r.status||"inactive"))}><span className="bl-toggle-dot"/>{localizedKnownStatus(r.status==="active"?"active":"inactive")}</button>}}/></td>

        </tr>)}
        {!d.rows.length&&<tr><td colSpan={22} style={{textAlign:"center",padding:25,color:"#94a3b8"}}>{t("No billing records found.")}</td></tr>}
      </tbody></table></div></StaffLedgerProvider>
    <div className="bl-pages"><Form className="bl-page-size" method="get" action="/billing/list"><input type="hidden" name="period" value={d.billingPeriod}/>{Array.from(params.entries()).filter(([key])=>!["limit","page","period"].includes(key)).map(([key,value])=><input key={key} type="hidden" name={key} value={value}/>)}<label>{t("Show")} <select name="limit" defaultValue={d.showAll?"all":String(d.limit)} onChange={event=>event.currentTarget.form?.requestSubmit()}>{PAGE_SIZES.map(size=><option key={size} value={size}>{size}</option>)}<option value="all">{t("All")}</option></select> {t("per page")}</label></Form><span>{t("Showing {start}–{end} of {total} customers · Page {page} of {pages}").replace("{start}",String(d.total?(d.page-1)*d.limit+1:0)).replace("{end}",String(Math.min(d.page*d.limit,d.total))).replace("{total}",String(d.total)).replace("{page}",String(d.page)).replace("{pages}",String(d.pages))}</span><span><Link aria-disabled={d.page<=1} to={urlFor(Math.max(1,d.page-1))}>{t("Previous")}</Link>{pageItems.map((page,index)=>page===0?<span className="bl-page-ellipsis" key={`ellipsis-${index}`}>…</span>:<Link key={page} aria-current={page===d.page?"page":undefined} to={urlFor(page)}>{page}</Link>)}<Link aria-disabled={d.page>=d.pages} to={urlFor(Math.min(d.pages,d.page+1))}>{t("Next")}</Link></span></div>
    <details className="bl-card" style={{marginTop:14}}>
      <summary style={{cursor:"pointer",fontSize:12,fontWeight:700}}>{t("Recent Bulk Operation Audit")}</summary>
      <div className="bl-wrap"><table className="bl-table" style={{minWidth:650}}><thead><tr><th>{t("Date / Time")}</th><th>{t("Performed By")}</th><th>{t("Action")}</th><th>{t("Details")}</th><th>{t("Customers Updated")}</th></tr></thead><tbody>
        {(d.auditRows as any[]).map((a:any)=><tr key={a.id}><td>{String(a.created_at||"").slice(0,19)}</td><td>{a.actor_name}</td><td>{a.action}</td><td>{a.summary}</td><td>{a.affected_count}</td></tr>)}
        {!(d.auditRows as any[]).length&&<tr><td colSpan={5} style={{textAlign:"center"}}>{t("No bulk operations recorded yet.")}</td></tr>}
      </tbody></table></div>
    </details>
  </section>
  {selected.length>0&&<div className="roster-bulk-bar" role="region" aria-label={t("Selected clients")}>
    <strong>{selected.length} {t("selected")}</strong>
    {d.canNotify&&d.smsConfigured&&d.listView.items.some(item=>item.id==="sms")&&<button type="button" disabled={!d.smsConfigured||bulkBusy} onClick={()=>notifySelected("sms")}>{t("Send Bulk SMS")}</button>}
    <CustomerConnectionBulkControl ids={selected} allowed={d.canBulk&&d.canSync&&d.listView.items.some(item=>item.id==="c18")} onUpdated={()=>revalidator.revalidate()}/>
    <button type="button" onClick={()=>{setSelected([]);setBulkMode("");}}>{t("Clear Selection")}</button>
  </div>}
  </main>;
}
