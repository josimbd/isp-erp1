import {vatSchemaReady} from "../lib/billing-discount";
import {useStaffListRefresh} from "../components/use-staff-list-refresh";
import {displayBdt,displayCalendarDate} from "../lib/display-format";
import {cascade} from "../lib/cascade.server";
import {authorizedExport} from "../lib/transfer-access";
import {SandboxCollectionHistory} from "../components/NagadSandboxRunner";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import { usePreferenceMenu } from "../components/use-preference-menu";
import "../styles/bill-receive.css";
import "../styles/daily-collection.css";
import { publishCustomerUpdate } from "../lib/customer-updates";
import { readReferencedMonths } from "../lib/payment-referenced-months";
import {requirePrint} from "../lib/ui-settings.server";
import { QuickCollectDialog, type BillingStatusActionProps } from "../components/BillingStatusAction";
import { useUiLanguage } from "../lib/use-ui-language";
import { translateText } from "../locales";
import { Form, Link, useLoaderData, useNavigation, useRevalidator } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { readProviderPaymentHistory,providerHistoryCsv,paymentSourceSql,paymentSourceKeys,sandboxPaymentSql,invoiceReportingDueSql } from "../lib/provider-payment-history.server";
import { paymentStaffDirectorySql } from "../lib/payment-staff.server";
import { useEffect, useRef, useState } from "react";

const PAGE_SIZES = [10,25,50,100,250,500,1000];
const METHODS = ["cash", "bank", "bank_transfer", "bkash", "nagad", "upay", "rocket", "sslcommerz", "manual_send_money", "other"];
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 const db=env.DB;
 const session=await getStaffSession(env,request);
 if(!session || !hasPermission(session,"payments.view")) throw new Response("Payment view permission required",{status:403});
 const rights=await cascade(env,session);
 const exportAllowed=rights.allowed.has("payments.export"),printAllowed=rights.allowed.has("payments.print");
 const canApprove=hasPermission(session,"payments.approve");
 const canCreate=hasPermission(session,"payments.create");
 const canCreateInvoice=hasPermission(session,"billing.view")&&hasPermission(session,"billing.create_invoice");
 const canAssignReceiver=hasPermission(session,"payments.assign_receiver");
 const canBackdate=hasPermission(session,"payments.date.backdate");
 const canDiscount=hasPermission(session,"payments.discount.apply");
 const canEditRemarks=hasPermission(session,"payments.remarks.edit");
 const canEditPending=canCreate&&hasPermission(session,"payments.entry.edit");
 const canWithdraw=rights.owner&&canApprove&&hasPermission(session,"payments.refund");
 const canMatch=hasPermission(session,"billing.view")&&hasPermission(session,"customers.view")&&rights.pathLevel("/billing/payment-matching")>=3;
 const canReassign=canMatch&&hasPermission(session,"payments.reassign.request");
 const canChooseDirect=canReassign&&hasPermission(session,"payments.reassign.direct");
 const canReviewMoves=canMatch&&hasPermission(session,"payments.reassign.approve");
 const url=new URL(request.url);
 const receiptLookup=url.searchParams.get("view")==="approved-receipt";
 const receiptPeriod=url.searchParams.get("billing_period");
 if(receiptLookup&&(!/^[1-9]\d*$/.test(url.searchParams.get("customer_id")||"")||!Number.isSafeInteger(Number(url.searchParams.get("customer_id")))))throw new Response("Valid customer id required",{status:400});
 if(receiptLookup&&receiptPeriod!==null&&!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(receiptPeriod))throw new Response("Valid billing month required",{status:400});
  const page=Math.max(1,Number.parseInt(url.searchParams.get("page")||"1",10)||1);
  const limitRaw=url.searchParams.get("limit")||"";
  const showAll=limitRaw.toLowerCase()==="all";
  const requestedLimit=Number(limitRaw)||25;
  const selectedLimit=PAGE_SIZES.includes(requestedLimit)?requestedLimit:25;
 const todayDhaka=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka"}).format(new Date());
 const discounted=url.searchParams.get("discounted")==="1";
 const dashboardCalendar=url.searchParams.get("calendar")==="dhaka";
 const periodRaw=url.searchParams.get("period");
 const period=["daily","monthly","yearly","custom"].includes(periodRaw||"")?(periodRaw||""):(url.searchParams.has("from")||url.searchParams.has("to")?"custom":"daily");
 const periodValue=(url.searchParams.get("period_value")||(!periodRaw?todayDhaka:"")).slice(0,10);
 let from=(url.searchParams.get("from")||"").slice(0,10);
 let to=(url.searchParams.get("to")||"").slice(0,10);
 if(period==="daily"){const day=/^\d{4}-\d{2}-\d{2}$/.test(periodValue)?periodValue:todayDhaka;from=day;to=day;}
 if(period==="monthly"&&/^\d{4}-\d{2}$/.test(periodValue)){const [y,m]=periodValue.split("-").map(Number);from=periodValue+"-01";to=new Date(Date.UTC(y,m,0)).toISOString().slice(0,10);}
 if(period==="yearly"&&/^\d{4}$/.test(periodValue)){from=periodValue+"-01-01";to=periodValue+"-12-31";}
 const methodFilter=(url.searchParams.get("method")||"").toLowerCase();
 const method=methodFilter.startsWith("source:")?"":methodFilter;
 const source=methodFilter.startsWith("source:")?methodFilter.slice(7):url.searchParams.get("source")||"";
 if(source&&!paymentSourceKeys.some(k=>k===source))throw new Response("Invalid payment source filter",{status:400});
 const status=(url.searchParams.get("status")||"").toLowerCase();
 const tab=url.searchParams.get("tab");
 const collectionTab=tab==="webhook"||tab==="paybill"?tab:"collected";
 function staffFilter(key:string){
   const values=url.searchParams.getAll(key);
   if(values.length===1&&values[0]==="")return [];
   if(values.some(value=>!/^[1-9]\d*$/.test(value)||!Number.isSafeInteger(Number(value))))
     throw new Response("Invalid staff filter",{status:400});
   return [...new Set(values)];
 }
 const receivedBy=staffFilter("received_by"),approvedBy=staffFilter("approved_by"),entryBy=staffFilter("entry_by");
 const username=(url.searchParams.get("username")||"").trim().slice(0,80);
 const q=(url.searchParams.get("q")||"").trim().slice(0,100);
 const zone=(url.searchParams.get("zone")||"").trim().slice(0,20);
 // Exact links from the rosters filter the ledger. customer_id continues
 // to open the collection form, while month is the original invoice month.
 const filterCustomerId=url.searchParams.get("filter_customer_id");
 const month=url.searchParams.get("month");
 if(filterCustomerId!==null&&(!/^[1-9]\d*$/.test(filterCustomerId)||!Number.isSafeInteger(Number(filterCustomerId))||url.searchParams.getAll("filter_customer_id").length!==1))
   throw new Response("Invalid collection customer",{status:400});
 if(month!==null&&(!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month)||url.searchParams.getAll("month").length!==1))
   throw new Response("Invalid invoice month",{status:400});
 if((month||filterCustomerId)&&url.searchParams.has("customer_id"))throw new Response("Conflicting collection filters",{status:400});
 const paymentId=url.searchParams.get("payment_id");
 if(paymentId!==null&&(!filterCustomerId||!/^[1-9]\d*$/.test(paymentId)||!Number.isSafeInteger(Number(paymentId))||url.searchParams.getAll("payment_id").length!==1))
   throw new Response("Invalid payment entry",{status:400});
 const invoiceFilter=(filterCustomerId?" AND i.customer_id=?":"")+(month?" AND COALESCE(i.billing_period,substr(i.issue_date,1,7))=?":"");
 const invoiceArgs=[...(filterCustomerId?[Number(filterCustomerId)]:[]),...(month?[month]:[])];
 const where:string[]=[]; const args:(string|number)[]=[];
 if(discounted)where.push("coalesce(p.discount_amount,0)>0");
 if(dashboardCalendar)where.push(`NOT ${sandboxPaymentSql("p")}`);
 const receiptDate=dashboardCalendar?"date(p.payment_date,'+6 hours')":"date(p.payment_date)";
 if(paymentId){where.push("p.id=?");args.push(Number(paymentId));}
 if(invoiceFilter){
   where.push("p.customer_id=c.id AND i.customer_id=p.customer_id AND c.archived_at IS NULL AND i.archived_at IS NULL AND (i.status IN ('paid','partial','unpaid','overdue') OR (i.status='cancelled' AND lower(p.payment_status)='reversed'))"+invoiceFilter);
   args.push(...invoiceArgs);
 }
 if(from && /^\d{4}-\d{2}-\d{2}$/.test(from)){where.push(receiptDate+">=date(?)");args.push(from);}
 if(to && /^\d{4}-\d{2}-\d{2}$/.test(to)){where.push(receiptDate+"<=date(?)");args.push(to);}
 if(method==="bank_all")where.push("lower(p.payment_method) IN ('bank','bank_transfer')");
 else if(METHODS.includes(method)){where.push("lower(p.payment_method)=?");args.push(method);}
 if(["completed","pending","failed","refunded","rejected","reversed"].includes(status)){where.push("lower(p.payment_status)=?");args.push(status);}
 if(/^\d+$/.test(zone)){where.push("z.id=?");args.push(Number(zone));}
 // One binding per selected role keeps the query within D1's parameter limit.
 const staffMembership=" IN (SELECT value FROM json_each(?))";
 const staffBinding=(ids:string[])=>JSON.stringify(ids.map(Number));
 const staffConditions:string[]=[],staffArgs:string[]=[];
 for(const [column,ids] of [["p.received_by",receivedBy],["p.approved_by",approvedBy],["p.entry_by",entryBy]] as const){
   if(ids.length){
     staffConditions.push(column+staffMembership);
     staffArgs.push(staffBinding(ids));
   }
 }
 where.push(...staffConditions);
 args.push(...staffArgs);
 if(username){where.push("(c.username LIKE ? OR c.client_code LIKE ?)");args.push("%"+username+"%","%"+username+"%");}
 if(q){where.push("(c.name LIKE ? OR c.phone LIKE ? OR c.client_code LIKE ? OR c.username LIKE ? OR i.invoice_number LIKE ? OR p.reference LIKE ? OR p.transaction_id LIKE ? OR p.notes LIKE ?)");args.push(...Array(8).fill("%"+q+"%"));}
 // Scope every collection row, count and monetary aggregate before pagination.
 // Use the existing router -> Branch/POP policy, and fail closed for unmapped clients.
 const adminScope=session.role==="admin"||session.role==="super_admin";
 const staffCustomerScopeSql=STAFF_CUSTOMER_SCOPE_SQL;
 const scopeArgs=adminScope?[]:[session.staffId];
 const initialCustomerId=Number(url.searchParams.get("customer_id"));
 const initialCustomer=Number.isSafeInteger(initialCustomerId)&&initialCustomerId>0?await db.prepare("SELECT c.id,c.client_code,c.username,c.name,c.phone,c.monthly_bill,c.expire_date,c.billing_status,COALESCE(NULLIF(c.present_address,''),c.address) AS address,z.name AS zone_name,p.name AS package_name FROM customers c LEFT JOIN packages p ON p.id=c.package_id LEFT JOIN config_options bx ON bx.id=c.box_id LEFT JOIN config_options sz ON sz.id=bx.parent_id LEFT JOIN config_options z ON z.id=sz.parent_id WHERE c.id=? AND c.archived_at IS NULL"+(adminScope?"":" AND "+staffCustomerScopeSql)).bind(initialCustomerId,...scopeArgs).first<any>():null;
 if(url.searchParams.has("customer_id")){
   if(!initialCustomer)throw new Response("Customer unavailable",{status:404});
 }
 // This disclosure returns only an existing approved receipt ID for the exact
 // authorized customer. The receipt page still enforces its print and scope checks.
 if(receiptLookup&&initialCustomer){
   const approvedReceipt=await db.prepare(`SELECT p.id FROM payments p
     JOIN invoices i ON i.id=p.invoice_id AND i.customer_id=p.customer_id AND i.archived_at IS NULL
     JOIN customers c ON c.id=p.customer_id AND c.archived_at IS NULL
     WHERE p.customer_id=? AND lower(p.payment_status)='completed' AND p.approved_at IS NOT NULL
       ${receiptPeriod?" AND COALESCE(i.billing_period,substr(i.issue_date,1,7))=?":""}
       ${adminScope?"":" AND "+staffCustomerScopeSql}
     ORDER BY datetime(p.approved_at) DESC,p.payment_date DESC,p.id DESC LIMIT 1
   `).bind(initialCustomerId,...(receiptPeriod?[receiptPeriod]:[]),...scopeArgs).first<{id:number}>();
   return Response.json({customer_id:initialCustomerId,billing_period:receiptPeriod,receipt_payment_id:approvedReceipt?.id??null},{headers:{"Cache-Control":"no-store"}});
 }
 const referencedMonthsAvailable=(initialCustomer||collectionTab==="collected")&&(await db.prepare("PRAGMA table_info(payments)").all<{name:string}>()).results.some(column=>column.name==="referenced_months_json");
 const staffStatement=db.prepare(paymentStaffDirectorySql(adminScope));
 const {results:staff}=await (adminScope?staffStatement:staffStatement.bind(...scopeArgs)).all();
 // Pay-linked customers must not be restricted by the general 500-invoice list.
 if(initialCustomer){
   const entryPeriod=receiptPeriod;
   if(entryPeriod!==null&&!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(entryPeriod))throw new Response("Valid billing month required",{status:400});
   const vatAvailable=hasPermission(session,"billing.view")&&await vatSchemaReady(db);
   const {results:customerInvoices}=await db.prepare(`
     SELECT ${vatAvailable?"i.vat_amount,":""}i.id,i.invoice_number,i.customer_id,i.amount,i.status,c.name AS customer_name,c.phone AS customer_phone,c.client_code,c.username,
     COALESCE((SELECT SUM(p.amount+p.discount_amount) FROM payments p WHERE p.invoice_id=i.id AND lower(p.payment_status) IN ('completed','pending')),0) AS received,
     c.monthly_bill,pkg.name AS package_name,COALESCE(i.billing_period,substr(i.issue_date,1,7)) AS billing_period
     FROM invoices i JOIN customers c ON c.id=i.customer_id LEFT JOIN packages pkg ON pkg.id=i.package_id
     WHERE i.customer_id=? AND i.archived_at IS NULL AND c.archived_at IS NULL AND (i.status IN ('unpaid','partial','overdue') OR ${entryPeriod?
       "i.status='paid'" : "i.id=(SELECT MAX(last.id) FROM invoices last WHERE last.customer_id=c.id AND last.archived_at IS NULL AND last.status='paid')"})
       ${entryPeriod?" AND COALESCE(i.billing_period,substr(i.issue_date,1,7))=?":""} ${adminScope?"":" AND "+staffCustomerScopeSql}
     ORDER BY i.due_date ASC,i.id DESC
   `).bind(initialCustomerId,...(entryPeriod?[entryPeriod]:[]),...scopeArgs).all();
   let canPrintInvoice=false;
   if(hasPermission(session,"billing.view")){
     try{await requirePrint(db,session,"invoice");canPrintInvoice=true;}catch{/* Unavailable print entitlement does not block collection. */}
   }
   const entryRequest=url.searchParams.get("collection_request");
   return {initialCustomer,invoices:customerInvoices,entry_period:entryPeriod,
     entry_request:entryRequest!==null&&/^[1-9]\d{0,9}$/.test(entryRequest)?entryRequest:null,staff,staffId:session.staffId,entryByName:session.name,
     canCreate,canCreateInvoice,canAssignReceiver,canBackdate,canDiscount,canEditRemarks,canPrintInvoice,referencedMonthsAvailable};
 }
 // Provider exports and histories use only their own scoped row set.
 if(collectionTab!=="collected"){
   const canReviewUnmatched=!invoiceFilter&&session.role==="super_admin"&&hasPermission(session,"payments.unmatched.view");
   let providerCanPrint=false;
   try{await requirePrint(db,session,"receipt");providerCanPrint=true;}catch{/* Denied printing does not block history. */}
   if(url.searchParams.get("provider_export")==="print"&&!providerCanPrint)throw new Response("Print permission required",{status:403});
   let webhookTenant:string|undefined;
   if(collectionTab==="webhook"&&canReviewUnmatched&&hasPermission(session,"payments.unmatched.assign")&&hasPermission(session,"payment.approve_settlement")){
     try{const {access}=await import("../lib/payments-suite-control.server");const ctx=await access(env,request);if(ctx.manage&&ctx.edit)webhookTenant=ctx.tenant;}catch{/* No direct merchant queue disclosure without existing suite permissions. */}
   }
   const provider=await readProviderPaymentHistory(db,{webhookTenant,paymentSource:source,tab:collectionTab,url,actorId:session.staffId,admin:adminScope,allowUnmatched:canReviewUnmatched,
     from,to,status,method,q,username,zone,paymentId,filterCustomerId,month,receivedBy,approvedBy,entryBy});
   if(url.searchParams.get("provider_export")==="csv")return new Response(providerHistoryCsv(provider.rows),{headers:{
     "Content-Type":"text/csv; charset=utf-8","Content-Disposition":"attachment; filename=jupiterbd-provider-collection.csv","Cache-Control":"private, no-store"
   }});
   return {discounted,dashboardCalendar,exportAllowed,printAllowed,collectionTab,provider,providerCanPrint,canReviewUnmatched,canTransferWebhook:!!webhookTenant,canAssignUnmatched:canReviewUnmatched&&hasPermission(session,"payments.unmatched.assign"),
     filterCustomerId,month,paymentId,staff,staffId:session.staffId,payments:[],summary:null,due:null,
     from,to,period,periodValue,status,method,source,receivedBy,approvedBy,entryBy,username,q,zone,total:provider.total,page:provider.page,pages:provider.pages,limit:provider.limit};
 }
 // A correlated expression avoids multiplying ledger rows or changing totals.
 const hasSourceOrders=Number((await db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('payment_checkout_attempts','payment_merchant_accounts')").first<{n:number}>())?.n)===2;
 const realReceipt=`NOT ${sandboxPaymentSql("p")}`;
 const sourceExpr=`CASE WHEN ${sandboxPaymentSql("p")} THEN 'sandbox' ELSE COALESCE((SELECT ${paymentSourceSql(hasSourceOrders)} FROM payment_settlements s WHERE s.payment_id=p.id AND s.customer_id=p.customer_id AND s.invoice_id=p.invoice_id),CASE WHEN lower(trim(p.payment_method)) IN ('cash','bank','bank_transfer','manual_send_money') OR p.entry_by IS NOT NULL THEN 'cash_manual' ELSE 'unknown' END) END`;
 if(source){where.push(sourceExpr+"=?");args.push(source);}
 // Preserve explicit, scoped Sandbox audit history, but never admit test rows
 // into the ordinary collection ledger or its pagination and money totals.
 if(source!=="sandbox")where.push(realReceipt);
 const scopedWhere=[...where,...(adminScope?[]:[staffCustomerScopeSql])];
 const clause=scopedWhere.length?"WHERE "+scopedWhere.join(" AND "):"";
 const scopedArgs=[...args,...scopeArgs];
 const channelTotalsPromise=db.prepare(`SELECT ${sourceExpr} AS payment_source,lower(p.payment_method) AS method,
 COUNT(CASE WHEN lower(p.payment_status)='completed' AND ${realReceipt} THEN 1 END) AS transactions,
 COALESCE(SUM(CASE WHEN lower(p.payment_status)='completed' AND ${realReceipt} THEN p.amount+COALESCE(p.advance_amount,0) ELSE 0 END),0) AS received,
 COALESCE(SUM(CASE WHEN lower(p.payment_status)='completed' AND ${realReceipt} THEN p.amount+COALESCE(p.advance_amount,0) ELSE 0 END),0) AS method_received
 FROM payments p LEFT JOIN customers c ON c.id=p.customer_id LEFT JOIN invoices i ON i.id=p.invoice_id LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box' LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' ${clause} GROUP BY 1,2`).bind(...scopedArgs).all<{payment_source:string;method:string;transactions:number;received:number;method_received:number}>();
 const dueStatement=db.prepare(`SELECT COALESCE(SUM(${invoiceReportingDueSql('i')}),0) AS due FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.archived_at IS NULL AND c.archived_at IS NULL AND i.status IN ('paid','unpaid','partial','overdue') ${invoiceFilter} ${adminScope?"":" AND "+staffCustomerScopeSql}`);
 const duePromise=(invoiceArgs.length||scopeArgs.length?dueStatement.bind(...invoiceArgs,...scopeArgs):dueStatement).first();
 const invoices:unknown[]=[]; // invoice data is loaded only for the chosen customer
 const zonesStatement=db.prepare(adminScope
   ?"SELECT id,name FROM config_options WHERE category='zone' AND status='active' ORDER BY name"
   :`SELECT z.id,z.name FROM config_options z WHERE z.category='zone' AND z.status='active'
      AND EXISTS(SELECT 1 FROM customers c JOIN config_options box ON box.id=c.box_id AND box.category='box'
        JOIN config_options subzone ON subzone.id=box.parent_id AND subzone.category='sub-zone'
        WHERE subzone.parent_id=z.id AND ${staffCustomerScopeSql})
      ORDER BY z.name`);
 const summaryPromise=db.prepare(`SELECT COUNT(*) AS transactions,
   COUNT(CASE WHEN lower(p.payment_status)='pending' AND ${realReceipt} THEN 1 END) AS pending_transactions,
   COALESCE(SUM(CASE WHEN lower(p.payment_status)='pending' AND ${realReceipt} THEN p.amount+COALESCE(p.advance_amount,0) ELSE 0 END),0) AS pending_amount,
   COALESCE(SUM(CASE WHEN lower(p.payment_status)='pending' AND ${realReceipt} THEN p.discount_amount ELSE 0 END),0) AS pending_discount,
   COUNT(CASE WHEN lower(p.payment_status)='completed' AND ${realReceipt} THEN 1 END) AS completed_transactions,COALESCE(SUM(CASE WHEN lower(p.payment_status)='completed' AND ${realReceipt} THEN p.amount+COALESCE(p.advance_amount,0) ELSE 0 END),0) AS received,COALESCE(SUM(CASE WHEN lower(p.payment_status)='completed' AND ${realReceipt} THEN p.discount_amount ELSE 0 END),0) AS discount FROM payments p LEFT JOIN customers c ON c.id=p.customer_id LEFT JOIN invoices i ON i.id=p.invoice_id LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box' LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' ${clause}`).bind(...scopedArgs).first();
 const [summary,{results:channelTotals},due,{results:zones}]=await Promise.all([summaryPromise,channelTotalsPromise,duePromise,(adminScope?zonesStatement:zonesStatement.bind(...scopeArgs)).all()]);
 const total=Number((summary as {transactions?:number}|null)?.transactions||0); const limit=showAll?Math.max(total,1):selectedLimit; const pages=Math.max(1,Math.ceil(total/limit)); const current=Math.min(page,pages);
 const {results:payments}=await db.prepare(`
   SELECT ${sourceExpr} AS payment_source,p.id,p.invoice_id,p.customer_id,p.received_by,p.entry_by,p.approved_by,(p.amount+p.advance_amount) AS amount,p.amount AS applied_amount,p.advance_amount,p.discount_amount,p.payment_method,p.transaction_id,p.reference,p.payment_date,p.payment_status,p.approved_at,p.notes,p.created_at,(SELECT s.status FROM payment_settlements s WHERE s.payment_id=p.id) AS settlement_status,
   ${referencedMonthsAvailable?"p.referenced_months_json,":""}
   ${canEditPending||canWithdraw||canReassign?`CASE WHEN p.payment_status IN ('pending','completed') AND p.entry_by IS NOT NULL
     THEN EXISTS(SELECT 1 FROM erp_audit_logs ac WHERE ac.module='payments' AND ac.entity_type='payment' AND ac.action='payment.created'
       AND ac.actor_staff_id=p.entry_by AND ac.entity_id=p.transaction_id) ELSE 0 END AS manual_entry,`:""}
   c.name AS customer_name,c.phone AS customer_phone,c.client_code,c.username,c.monthly_bill,
   i.invoice_number,i.amount AS invoice_amount,COALESCE(i.billing_period,substr(i.issue_date,1,7)) AS billing_period,pkg.name AS package_name,z.name AS zone_name,
   CASE WHEN i.id IS NULL OR i.status='cancelled' THEN NULL ELSE ${invoiceReportingDueSql('i')} END AS balance_due,
   se.name AS entry_by_name,sr.name AS received_by_name,sa.name AS approved_by_name
  FROM payments p
  LEFT JOIN customers c ON c.id=p.customer_id
  LEFT JOIN invoices i ON i.id=p.invoice_id LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box' LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone'
  LEFT JOIN staff sr ON sr.id=p.received_by
  LEFT JOIN staff se ON se.id=p.entry_by
  LEFT JOIN staff sa ON sa.id=p.approved_by
  LEFT JOIN packages pkg ON pkg.id=i.package_id
  ${clause}
  ORDER BY p.payment_date DESC,p.id DESC LIMIT ? OFFSET ?
 `).bind(...scopedArgs,limit,(current-1)*limit).all();
  const paymentIds=(payments as any[]).map(p=>Number(p.id));
  const historyChunks: number[][]=[];
  for(let i=0;i<paymentIds.length;i+=90)historyChunks.push(paymentIds.slice(i,i+90));
  const histories=await Promise.all(historyChunks.map(ids=>db.prepare(`SELECT payment_id,id,field_name,old_value,new_value,created_at,changed_by_name FROM (SELECT h.payment_id,h.id,h.field_name,h.old_value,h.new_value,h.created_at,s.name AS changed_by_name,ROW_NUMBER() OVER (PARTITION BY h.payment_id ORDER BY h.created_at DESC,h.id DESC) AS row_number FROM payment_change_history h LEFT JOIN staff s ON s.id=h.changed_by WHERE h.payment_id IN (${ids.map(()=>"?").join(",")})) WHERE row_number<=30 ORDER BY created_at DESC,id DESC`).bind(...ids).all()));
  const historiesByPayment=new Map<number,any[]>();
  for(const batch of histories)for(const history of batch.results as any[]){const list=historiesByPayment.get(Number(history.payment_id))||[];if(list.length<30)list.push(history);historiesByPayment.set(Number(history.payment_id),list);}
  (payments as any[]).forEach((p:any)=>p.change_history=historiesByPayment.get(Number(p.id))||[]);


 const grouped=(key:"payment_source"|"method",field:"received"|"method_received")=>{
   const result=new Map<string,{transactions:number;received:number}>();
   for(const row of channelTotals){const total=result.get(row[key])??{transactions:0,received:0};total.transactions+=Number(row.transactions);total.received+=Number(row[field]);result.set(row[key],total);}
   return [...result.entries()].map(([value,total])=>({[key]:value,...total})).sort((a,b)=>b.received-a.received);
 };
 const methodTotals=grouped("method","method_received"),sourceTotals=grouped("payment_source","received");
  return {discounted,dashboardCalendar,exportAllowed,printAllowed,collectionTab,canViewSandbox:adminScope&&hasPermission(session,"payment.configure")&&hasPermission(session,"payments.settlement.settings"),filterCustomerId,month,paymentId,canSelfApprove:canApprove&&adminScope,canEditPending,canWithdraw,canReassign,canChooseDirect,canReviewMoves,todayDhaka,payments:payments.map(({referenced_months_json,...p}:any)=>({...p,customer_phone:rights.allowed.has("clients.phone")?p.customer_phone:null,referenced_months:readReferencedMonths(referenced_months_json)})),referencedMonthsAvailable,invoices,staff,zones,summary,methodTotals,sourceTotals,due,total,page:current,pages,limit,showAll,from,to,period,periodValue,method,source,status,receivedBy,approvedBy,entryBy,username,q,zone,canApprove,canCreate,canAssignReceiver,canBackdate,canDiscount,canEditRemarks,entryByName:session.name,staffId:session.staffId,initialCustomer};
}
const SOURCE_LABELS:Record<string,string>={
 bkash_pgw:"bKash PGW (Popup)",nagad_pgw:"Nagad PGW (Checkout)",bkash_paybill:"bKash PayBill",nagad_paybill:"Nagad PayBill",merchant_webhook:"Merchant Webhook (Direct Payment)",cash_manual:"Cash / Manual",sandbox:"Sandbox Test",unknown:"Not recorded"
};
const sourceLabel=(key:string)=>SOURCE_LABELS[key]||SOURCE_LABELS.unknown;
function SourceBadge({source}:{source:string}){return <span className={"collection-source-badge source-"+(Object.hasOwn(SOURCE_LABELS,source)?source:"unknown")}>{sourceLabel(source)}</span>}
const money=(v:unknown)=>displayBdt(v||0, {minimumFractionDigits:2,maximumFractionDigits:2});
const csvCell=(v:unknown)=>'"'+String(v??"").replace(/"/g,'""')+'"';
type StaffOption={id:number;name:string};
const staffLabel=(staff:StaffOption)=>staff.name+" · #"+staff.id;

type StaffFilterName = "received_by" | "approved_by" | "entry_by";
type StaffFilters = Record<StaffFilterName, string[]>;
function staffIds(value: string[] | string | undefined): string[] {
  return Array.isArray(value) ? value : value ? [value] : [];
}

function StaffFilter({staff, name, label, placeholder, selected, onChange}: {
  staff: StaffOption[]; name: StaffFilterName; label: string; placeholder: string;
  selected: string[]; onChange: (ids: string[]) => void;
}) {
  const {t} = useUiLanguage();
  const menu = usePreferenceMenu();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const names = new Map(staff.map(member => [String(member.id), staffLabel(member)]));
  // A previously applied filter may refer to a staff member no longer in the directory.
  for (const id of selected) if (!names.has(id)) names.set(id, "#" + id);
  const selection = selected.map(id => names.get(id)).join(", ");
  const term = query.trim().toLocaleLowerCase();
  const matches = open ? [...names].filter(([, text]) => text.toLocaleLowerCase().includes(term)) : [];
  return <fieldset className="filter-field collection-staff-filter" data-menu-key={"collection-filter-" + name}>
    <legend>{label}</legend>
    {selected.map(id => <input key={id} type="hidden" name={name} value={id}/>)}
    <details ref={menu.ref} data-staff-filter={name} onToggle={event => {
      setOpen(event.currentTarget.open);
      if (!event.currentTarget.open) setQuery("");
    }}>
      <summary aria-label={label + ": " + (selection || placeholder)} title={selection || placeholder}>
        <span className="collection-staff-selection">{selection || placeholder}</span>
        {selected.length > 1 && <b aria-hidden="true">{selected.length}</b>}
      </summary>
      {open && <div className="collection-staff-panel">
        <input type="search" aria-label={t("Search staff")} placeholder={t("Search staff")} value={query}
          onChange={event => setQuery(event.currentTarget.value)}
          onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }}/>
        <div className="collection-staff-options">
          {matches.map(([id, text]) => <label key={id} className="collection-staff-option">
            <input type="checkbox" value={id} checked={selected.includes(id)} onChange={event =>
              onChange(event.currentTarget.checked ? [...selected, id] : selected.filter(value => value !== id))}/>
            {text}
          </label>)}
          {!matches.length && <small role="status">{t("No available employees")}</small>}
        </div>
        <div className="collection-staff-actions">
          <button type="button" disabled={!selected.length} onClick={() => onChange([])}>{t("Clear")}</button>
          <button type="button" onClick={() => menu.close(true)}>{t("Done")}</button>
        </div>
      </div>}
    </details>
  </fieldset>;
}

function StaffPicker({staff,name,initial="",label,placeholder,originalName}:{
 staff:StaffOption[];name:string;initial:string;label:string;placeholder:string;originalName?:string;
}){
 const {t}=useUiLanguage();
 const [selected,setSelected]=useState(initial);
 const original=staff.find(member=>String(member.id)===initial);
 const initialLabel=original?staffLabel(original):initial?(originalName?originalName+" · ":"")+"#"+initial:"";
 return <label className="filter-field"><span>{label}</span>
   <input list="collection-staff-options" autoComplete="off" defaultValue={initialLabel} placeholder={placeholder}
     onChange={event=>{
       const input=event.currentTarget,term=input.value.trim().toLocaleLowerCase();
       const exact=staff.find(member=>staffLabel(member).toLocaleLowerCase()===term||String(member.id)===term.replace(/^#/,""));
       const names=exact?[]:staff.filter(member=>member.name.toLocaleLowerCase()===term);
       const id=term===""?"":term===initialLabel.toLocaleLowerCase()?initial:exact?String(exact.id):names.length===1?String(names[0].id):null;
       input.setCustomValidity(id===null?t("Select staff"):"");
       if(id!==null)setSelected(id);
     }}/>
   <input type="hidden" name={name} value={selected}/>
 </label>;
}
function pendingSnapshot(p:any){
 return {id:p.id,invoice_id:p.invoice_id,customer_id:p.customer_id,entry_by:p.entry_by,received_by:p.received_by,
   amount:p.applied_amount,advance_amount:p.advance_amount,discount_amount:p.discount_amount,
   payment_method:p.payment_method,payment_date:p.payment_date};
}
type ReviewAction="approve"|"reject"|"edit"|"withdraw";
type AccountOption={id:number;account_name:string};
export default function DailyCollection(){
 const data=useLoaderData<typeof loader>();
 const ledgerKey=JSON.stringify([data.collectionTab,data.filterCustomerId,data.month,data.paymentId,data.page,data.limit,data.from,data.to,data.method,data.source,data.status,data.receivedBy,data.approvedBy,data.entryBy,data.username,data.q,data.zone,data.provider?.filters,data.provider?.print]);
 return <CollectionView key={data.initialCustomer?.id??ledgerKey} data={data}/>;
}
function CollectionView({data}:{data:any}){
 const {t,language,word}=useUiLanguage(),bn=language==="bn";
 const linked=data.initialCustomer;
 const appliedStaff: StaffFilters = {
   received_by: staffIds(data.receivedBy), approved_by: staffIds(data.approvedBy), entry_by: staffIds(data.entryBy),
 };
 const [staffDraft, setStaffDraft] = useState(appliedStaff);
 const staffDirty = (Object.keys(appliedStaff) as StaffFilterName[]).some(name =>
   appliedStaff[name].length !== staffDraft[name].length || staffDraft[name].some(id => !appliedStaff[name].includes(id)));
 const appliedStaffPairs = Object.entries(appliedStaff).flatMap(([name, ids]) => ids.map(id => [name, id]));
 const appliedStaffInputs = appliedStaffPairs.map(([name, id]) => <input key={name + ":" + id} type="hidden" name={name} value={id}/>);
 const pageTotals=(data.payments||[]).reduce((totals:any,p:any)=>{
   const completed=p.payment_status==="completed",pending=p.payment_status==="pending";
   if(completed)totals.monthlyBill+=Number(p.monthly_bill||0);
   if(completed){totals.received+=Number(p.amount||0);totals.discount+=Number(p.discount_amount||0);}
   if(pending){totals.pending+=Number(p.amount||0);totals.pendingDiscount+=Number(p.discount_amount||0);}
   return totals;
 },{monthlyBill:0,received:0,discount:0,pending:0,pendingDiscount:0});
 const exactFilters=<>{data.discounted&&<input type="hidden" name="discounted" value="1"/>}
   {data.dashboardCalendar&&<input type="hidden" name="calendar" value="dhaka"/>}{data.filterCustomerId&&<input type="hidden" name="filter_customer_id" value={data.filterCustomerId}/>}
   {data.month&&<input type="hidden" name="month" value={data.month}/>}
   {data.paymentId&&<input type="hidden" name="payment_id" value={data.paymentId}/>}</>;
 const pendingHref=(p:any)=>"/billing/collections?period=custom&status=pending&filter_customer_id="+Number(p.customer_id)
   +(p.billing_period?"&month="+encodeURIComponent(p.billing_period):"")+"&payment_id="+Number(p.id);
 const revalidator=useRevalidator();
 const navigation=useNavigation();
 const collectionTab:"collected"|"webhook"|"paybill"=data.collectionTab??"collected";
 const provider=data.provider;
 const fields:Partial<NonNullable<typeof provider>["filters"]>=provider?.filters||{};
 const providerHref=(changes:Record<string,string>={},staff=appliedStaff)=>{
   const params=new URLSearchParams(Object.entries(staff).flatMap(([name,ids])=>ids.map(id=>[name,id])));
   for(const [key,value] of Object.entries({tab:collectionTab,period:"custom",period_value:data.periodValue,from:data.from,to:data.to,
     status:data.status,method:data.method,source:data.source,username:data.username,q:data.q,zone:data.zone,limit:String(data.limit||25),
     filter_customer_id:data.filterCustomerId,month:data.month,payment_id:data.paymentId,reseller:fields.reseller,responsible_staff:fields.responsible,
     pop:fields.pop,payment_from:fields.paymentFrom,channel:fields.channel,...changes}))if(value)params.set(key,String(value));
   return "/billing/collections?"+params.toString();
 };
 const providerLabel=(value:string|undefined)=>value==="paybill"?"Paybill":value==="webhook"?"Webhook":t("Not recorded");
 const providerOptions=(options:any[])=>options.map(({id,name}:any)=><option key={id} value={id}>{name}</option>);

 const historyKey = collectionTab === "paybill"
   ? "Customer-initiated Paybill transactions from connected payment gateways will appear here."
   : "Gateway callback transactions from bKash, Nagad or SSLCommerz will appear here.";
 const savedDescription = word(historyKey);
 // Keep the tenant's editable dictionary key while replacing the old integration placeholder.
 const historyDescription = savedDescription && savedDescription !== translateText(historyKey,language)
   ? savedDescription
   : collectionTab==="paybill"?t("Paybill history matching the current filters. Older transactions without verified channel evidence are marked Not recorded."):t("Provider settlement history matching the current filters.");
 const [providerDetail,setProviderDetail]=useState<any>(null);
 const [settlementRow,setSettlementRow]=useState<any>(null);
 const [settlementQuery,setSettlementQuery]=useState("");
 const [settlementCustomer,setSettlementCustomer]=useState<any>(null);
 const [settlementInvoice,setSettlementInvoice]=useState("");
 const [settlementInvoices,setSettlementInvoices]=useState<any[]>([]);
 const [settlementResults,setSettlementResults]=useState<any[]>([]);
 const [settlementNotice,setSettlementNotice]=useState("");
 const [settlementBusy,setSettlementBusy]=useState(false);
 const [settlementSearchLoading,setSettlementSearchLoading]=useState(false);
 const [settlementInvoiceLoading,setSettlementInvoiceLoading]=useState(false);
 const settlementSubmitting=useRef(false);
 const canTransferRow=(row:any)=>!!row&&data.canAssignUnmatched&&(
  row.kind==="unmatched"&&row.status==="unmatched"||
  row.kind==="webhook"&&data.canTransferWebhook&&["received","pending","review"].includes(row.status)
 );
 const matchesSettlementCustomer=(row:any,customer:any)=>Boolean(customer&&String(customer.client_code||"").trim())&&(
  row?.kind==="webhook"||String(row?.entered_customer_code||"").trim().toLowerCase()===String(customer.client_code||"").trim().toLowerCase()
 );
 const eligibleSettlementInvoices=settlementInvoices.filter(i=>settlementCustomer&&Number(i.customer_id)===Number(settlementCustomer.id)&&["unpaid","partial","overdue"].includes(i.status)&&Number.isFinite(Number(i.amount)-Number(i.received||0))&&Number(settlementRow?.amount)>0&&Number(i.amount)-Number(i.received||0)>=Number(settlementRow.amount));
 const settlementBadge=(row:any)=>{
  const state=row.settlement_status;
  const terminal=(status:unknown)=>status==="rejected"?"Rejected":status==="refunded"?"Refunded":status==="reversed"?"Reversed":status==="failed"?"Failed":"";
  const label=terminal(row.payment_status)||terminal(state)||(state==="auto_settled"?"Automatically Settled":state==="manual_settled"?"Manually Settled":row.status==="resolved"?"Resolved":row.status==="assigned_pending"?"Pending Approval":row.kind==="webhook"||row.status==="unmatched"||row.payment_status==="pending"?"Payment Unsettled":row.payment_status==="completed"&&row.approved_at?"Completed":"Attention Required");
  const tone=label==="Automatically Settled"||label==="Manually Settled"||label==="Completed"?"":label==="Payment Unsettled"||label==="Pending Approval"?"pending":"rejected";
  return <span className={"status "+tone} title={String(state||row.status||row.payment_status||t("Not recorded"))}>{t(label)}</span>;
 };
 useEffect(()=>{
  if(!settlementRow||settlementCustomer||settlementQuery.trim().length<3){setSettlementResults([]);setSettlementSearchLoading(false);return;}
  const ctrl=new AbortController();
  setSettlementSearchLoading(true);
  const timer=setTimeout(async()=>{try{
   const response=await fetch("/api/payments?view=collection-customers&q="+encodeURIComponent(settlementQuery.trim()),{credentials:"same-origin",cache:"no-store",signal:ctrl.signal});
   const result=await response.json() as Record<string, any>;
   if(!ctrl.signal.aborted){
    if(!response.ok||!result.success||!Array.isArray(result.data))throw Error("Customer search unavailable");
    setSettlementResults(result.data);
   }
  }catch{if(!ctrl.signal.aborted){setSettlementResults([]);setSettlementNotice(t("Customer search unavailable. Try again."));}}
  finally{if(!ctrl.signal.aborted)setSettlementSearchLoading(false);}},160);
  return()=>{clearTimeout(timer);ctrl.abort();};
 },[settlementRow,settlementQuery,settlementCustomer]);
 useEffect(()=>{
  if(!settlementRow||!settlementCustomer){setSettlementInvoiceLoading(false);return;}
  const ctrl=new AbortController(),customer=settlementCustomer,row=settlementRow;
  setSettlementInvoiceLoading(true);
  void (async()=>{
   try{
    const r=await fetch("/api/payments?view=transfer-invoices&customer_id="+encodeURIComponent(String(customer.id)),{credentials:"same-origin",cache:"no-store",signal:ctrl.signal,headers:{"Accept":"application/json"}});
    if(!r.ok)throw Error("Payable invoices unavailable");
    const j=await r.json() as Record<string,any>;
    if(Number(j.customer_id)!==Number(customer.id)||!Array.isArray(j.invoices))throw Error("Customer invoice lookup did not match");
    if(ctrl.signal.aborted)return;
    const invoices=j.invoices.filter((i:any)=>Number(i.customer_id)===Number(customer.id));
    setSettlementInvoices(invoices);
    const eligible=invoices.filter((i:any)=>["unpaid","partial","overdue"].includes(i.status)&&Number.isFinite(Number(i.amount)-Number(i.received||0))&&Number(row.amount)>0&&Number(i.amount)-Number(i.received||0)>=Number(row.amount));
    if(eligible.length===1)setSettlementInvoice(String(eligible[0].id));
    if(!eligible.length)setSettlementNotice(t("No payable invoices for this customer."));
   }catch{if(!ctrl.signal.aborted){setSettlementInvoices([]);setSettlementNotice(t("Could not load payable invoices. Try selecting the customer again."));}}
   finally{if(!ctrl.signal.aborted)setSettlementInvoiceLoading(false);}
  })();
  return()=>ctrl.abort();
 },[settlementRow,settlementCustomer]);
 const chooseSettlementCustomer=(customer:any)=>{
  if(settlementSubmitting.current||!canTransferRow(settlementRow)||!matchesSettlementCustomer(settlementRow,customer))return;
  setSettlementCustomer(customer);setSettlementResults([]);setSettlementInvoice("");setSettlementInvoices([]);setSettlementNotice("");setSettlementInvoiceLoading(true);
 };
 const closeSettlement=()=>{
  if(settlementSubmitting.current)return;
  setSettlementRow(null);setSettlementCustomer(null);setSettlementQuery("");setSettlementResults([]);setSettlementInvoice("");setSettlementInvoices([]);setSettlementNotice("");
 };
 const openSettlement=(row:any)=>{
  if(!canTransferRow(row)||settlementSubmitting.current)return;
  setSettlementRow(row);setSettlementQuery(row.entered_customer_code||"");setSettlementCustomer(null);setSettlementInvoice("");setSettlementInvoices([]);setSettlementResults([]);setSettlementNotice("");
 };
 const assignSettlement=async()=>{
  if(!canTransferRow(settlementRow)||!matchesSettlementCustomer(settlementRow,settlementCustomer)||!eligibleSettlementInvoices.some(i=>String(i.id)===settlementInvoice)||settlementBusy||settlementInvoiceLoading||settlementSubmitting.current)return;
  settlementSubmitting.current=true;setSettlementBusy(true);setSettlementNotice("");
  try{
   if(settlementRow.kind==="webhook"){
    const form=new FormData();form.set("intent","webhook_approve");form.set("trx",settlementRow.transaction_reference);form.set("customer_code",settlementCustomer.client_code);form.set("invoice_id",settlementInvoice);
    // Reuse the verified provider settlement intent; its result may remain Requested.
    const r=await fetch("/api/payments?view=webhook-transfer",{method:"POST",credentials:"same-origin",body:form});
    const j=await r.json() as Record<string,any>;
    if(!r.ok||!j.ok)throw Error(j.note||"Webhook transfer unavailable");
    setSettlementNotice(j.note||t("Review retained"));setSettlementRow(null);void revalidator.revalidate();return;
   }
   const r=await fetch("/api/unmatched-payments",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({unmatched_payment_id:settlementRow.id,invoice_id:Number(settlementInvoice)})});
   const j=await r.json() as Record<string, any>;if(!r.ok||!j.success)throw Error(j.error||"Assignment failed");
   setSettlementNotice(j.message||t("Submitted for independent approval"));setSettlementRow(null);revalidator.revalidate();
  }catch(e){setSettlementNotice(e instanceof Error?e.message:t("Assignment failed"));}
  finally{settlementSubmitting.current=false;setSettlementBusy(false);}
 };
 const [customerModal,setCustomerModal]=useState(false);
 const [customerQuery,setCustomerQuery]=useState("");
 const [customerResults,setCustomerResults]=useState<any[]>([]); const [customerLoading,setCustomerLoading]=useState(false);
 const opener=useRef<HTMLElement|null>(null);
 const [collect,setCollect]=useState<BillingStatusActionProps|null>(()=>linked&&data.canCreate
   ?{customerId:Number(linked.id),customerName:linked.name,customerCode:linked.client_code,phone:linked.phone,period:data.entry_period||undefined,status:"unpaid",allowed:true,canViewPayments:true}:null);
 const openCollection=(customer:any, trigger?:HTMLElement, status:BillingStatusActionProps["status"]="unpaid")=>{
   const id=Number(customer.id);
   if(!data.canCreate||!Number.isSafeInteger(id)||id<=0)return;
   if(trigger)opener.current=trigger;
   setCustomerModal(false);setCustomerQuery("");setCustomerResults([]);
   setCollect({customerId:id,customerName:customer.name||"",customerCode:customer.client_code||"",phone:customer.phone,status,allowed:true,canViewPayments:true});
 };
 const restoreFocus=()=>{if(typeof window!=="undefined")window.requestAnimationFrame(()=>opener.current?.focus());};
 const closeCollection=()=>{setCollect(null);restoreFocus();};
 const closePicker=()=>{setCustomerModal(false);setCustomerQuery("");restoreFocus();};
 const [selection,setSelection]=useState<number[]>([]);
 const [review,setReview]=useState<ReviewAction|null>(null);
 const [reviewRows,setReviewRows]=useState<any[]>([]);
 const [options,setOptions]=useState<AccountOption[]|null>(null);
 const [accountId,setAccountId]=useState("");
 const reviewRow=reviewRows[0];
 const [rejectReason,setRejectReason]=useState("");
 const [bulkBusy,setBulkBusy]=useState(false);
 const [bulkNotice,setBulkNotice]=useState("");
 const [submittedClient,setSubmittedClient]=useState<number|null>(null);
 const reviewDialog=useRef<HTMLDialogElement>(null),reviewLock=useRef(false);
 const ledgerReady=()=>!reviewLock.current&&!document.querySelector('dialog[open],[role="dialog"],.collection details[open]')&&
   !document.activeElement?.closest('form,input,textarea,select,[contenteditable="true"]')&&
   !Array.from(document.querySelectorAll('.collection .filters :is(input,select),.collection .list-search input')).some(field=>{
     if(field instanceof HTMLSelectElement){
       const initial=Array.from(field.options).find(option=>option.defaultSelected)??field.options[0];
       return field.value!==(initial?.value??"");
     }
     return field instanceof HTMLInputElement&&field.value!==field.defaultValue;
   });
 useStaffListRefresh({revalidator,navigation,root:".collection",revision:data,busy:!!(linked||staffDirty||collectionTab!=="collected"||customerModal||collect||review||bulkBusy||selection.length||settlementRow||providerDetail||settlementBusy),guard:ledgerReady});

 const isOwn=(p:any)=>p.entry_by===data.staffId||p.received_by===data.staffId;
 const canReview=(p:any)=>data.canApprove&&p.payment_status==="pending"&&
   (!isOwn(p)||(data.canSelfApprove&&!p.settlement_status&&p.entry_by===data.staffId&&p.received_by===data.staffId));
 const eligible=(data.payments||[]).filter(canReview);
 const pendingPageIds:number[]=eligible.map((p:any)=>Number(p.id));
 const selected=eligible.filter((p:any)=>selection.includes(Number(p.id)));
 const includesOwn=selected.some(isOwn);
 const selectedPaymentIds:number[]=selected.map((p:any)=>Number(p.id));
 const allPendingSelected=!!pendingPageIds.length&&selected.length===pendingPageIds.length;
 const ordinary=(p:any)=>!!p.manual_entry&&!p.settlement_status&&p.payment_source==="cash_manual";
 const canEdit=(p:any)=>data.canEditPending&&ordinary(p)&&p.payment_status==="pending";
 const canWithdraw=(p:any)=>data.canWithdraw&&ordinary(p)&&p.payment_status==="pending"&&p.entry_by===data.staffId;
 const startReview=(decision:ReviewAction,rows:any[])=>{
   if(!rows.length||bulkBusy)return;
   setReviewRows(rows);setOptions(null);setAccountId("");setBulkNotice("");setRejectReason("");setReview(decision);
 };
 const openReview=(decision:"approve"|"reject",id?:number)=>{
   if(!data.canApprove||bulkBusy||(decision==="reject"&&(id===undefined?includesOwn:eligible.some((p:any)=>p.id===id&&isOwn(p)))))return;
   if(id!==undefined)setSelection([id]);
   startReview(decision,id===undefined?selected:eligible.filter((p:any)=>p.id===id));
 };
 const togglePayment=(id:number,checked:boolean)=>setSelection(checked?[...selectedPaymentIds,id]:selectedPaymentIds.filter(x=>x!==id));
 const invalidSelection=selection.length!==selected.length||!selected.length||selected.length>100;
 useEffect(()=>{
   const dialog=reviewDialog.current;
   if(!review||!dialog)return;
   dialog.showModal();
   if(review==="reject"||review==="withdraw")dialog.querySelector<HTMLTextAreaElement>("#payment-reject-reason")?.focus();
   return ()=>dialog.close();
 },[review]);
 const cancelling=review==="reject"||review==="withdraw";
 const needsAccount=review==="approve"&&options!==null;
 const invalidReview=!reviewRow||reviewRows.length>100||
   (review==="edit"?!canEdit(reviewRow):review==="withdraw"?!canWithdraw(reviewRow):
     !data.canApprove||reviewRows.some(p=>!canReview(p)||(review==="reject"&&isOwn(p))))||
   ((cancelling||needsAccount)&&!rejectReason.trim())||(needsAccount&&!accountId);
 const submitReview=async(form:HTMLFormElement)=>{
  if(!review||invalidReview||reviewLock.current||bulkBusy)return;
  const decision=review,rows=reviewRows,reason=rejectReason.trim();
  const fields=new FormData(form);
  const expected=rows.length===1?pendingSnapshot(reviewRow):undefined;
  const body=decision==="edit"?{
    intent:"update",payment_id:reviewRow.id,expected,amount:Number(fields.get("amount")),
    ...(fields.has("advance_amount")?{advance_amount:Number(fields.get("advance_amount"))}:{}),
    ...(fields.has("discount_amount")?{discount_amount:Number(fields.get("discount_amount"))}:{}),
    payment_method:fields.get("payment_method"),payment_date:fields.get("payment_date")
  }:{payment_ids:rows.map(p=>Number(p.id)),decision,expected,
    ...(cancelling||needsAccount?{reason}:{}),...(needsAccount?{finance_account_id:Number(accountId)}:{})};
  reviewLock.current=true;setBulkBusy(true);setBulkNotice("");
  try{
   const response=await fetch(decision==="edit"?"/api/payments":"/api/payments/approvals",{
     method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
   const result=await response.json() as {success?:boolean;error?:string;accounts?:AccountOption[]};
   if(decision==="approve"&&response.status===409&&Array.isArray(result.accounts)){
     setOptions(result.accounts);setAccountId("");return;
   }
   if(!response.ok||!result.success)throw new Error(result.error||"Payment decision failed");
   setBulkNotice(decision==="edit"?(bn?"বিল সংশোধন হয়েছে। অনুমোদন বাকি।":"Payment updated. Approval is still pending."):
     decision==="approve"?(bn?"বিল এন্ট্রি অনুমোদিত হয়েছে।":"Payment approved."):(bn?"এন্ট্রি বাতিল হয়েছে। কারণ সংরক্ষিত আছে।":"Entry cancelled. The reason was recorded."));
   setSelection([]);setReview(null);setRejectReason("");setSubmittedClient(null);
   for(const id of new Set<number>(rows.map((p:any)=>Number(p.customer_id))))publishCustomerUpdate(id,"payment");
   void revalidator.revalidate();
  }catch(error){setBulkNotice(error instanceof Error?error.message:"Check the payment history before retrying.");}
  finally{reviewLock.current=false;setBulkBusy(false);}
 };
 useEffect(()=>{if(!customerModal)return;const term=customerQuery.trim();if(term.length<2){setCustomerResults([]);setCustomerLoading(false);return;}const controller=new AbortController();setCustomerLoading(true);const timer=setTimeout(async()=>{try{const response=await fetch("/api/payments?view=collection-customers&q="+encodeURIComponent(term),{credentials:"same-origin",cache:"no-store",signal:controller.signal});const json=await response.json() as {success?:boolean;data?:any[]};if(!controller.signal.aborted)setCustomerResults(response.ok&&json.success?json.data||[]:[]);}catch(e){if(!(e instanceof DOMException&&e.name==="AbortError"))setCustomerResults([]);}finally{if(!controller.signal.aborted)setCustomerLoading(false);}},160);return()=>{clearTimeout(timer);controller.abort();};},[customerModal,customerQuery]);

 const updatePayment=async(paymentId:number,values:Record<string,unknown>)=>{const response=await fetch("/api/payments",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({intent:"update",payment_id:paymentId,...values})});const result=await response.json() as {success?:boolean;message?:string;error?:string};setBulkNotice(result.message||result.error||"Update complete");if(response.ok&&result.success)revalidator.revalidate();};
 const pageUrl=(p:number)=>{const params=new URLSearchParams(appliedStaffPairs);if(data.discounted)params.set("discounted","1");if(data.dashboardCalendar)params.set("calendar","dhaka");params.set("page",String(p));params.set("limit",data.showAll?"all":String(data.limit));if(data.initialCustomer?.id)params.set("customer_id",String(data.initialCustomer.id));for(const [k,v] of [["payment_id",data.paymentId],["filter_customer_id",data.filterCustomerId],["month",data.month],["from",data.from],["to",data.to],["period",data.period],["period_value",data.periodValue],["method",data.method],["source",data.source],["status",data.status],["username",data.username],["q",data.q],["zone",data.zone]])if(v)params.set(k,v);return "/billing/collections?"+params.toString();};
  const pageItems=(()=>{if(data.pages<=7)return Array.from({length:data.pages},(_,i)=>i+1);const items=[1];const start=Math.max(2,data.page-1);const end=Math.min(data.pages-1,data.page+1);if(start>2)items.push(0);for(let page=start;page<=end;page++)items.push(page);if(end<data.pages-1)items.push(0);items.push(data.pages);return items;})();
 const exportCsv=()=>{const rows=[["Date","Customer Code","PPPoE Username","Customer Name","Mobile","Remarks","Monthly Bill","Received","Discount","Balance Due","Payment Method","Payment Source / Channel","Created By","Received By","Reviewed By","Status","Invoice Month","Transaction ID","Reference","Reversed receipt","Reversed discount"],...data.payments.map((p:any)=>[p.payment_date,p.client_code,p.username,p.customer_name,p.customer_phone,p.notes,p.monthly_bill,p.payment_status==="reversed"?0:p.amount,p.payment_status==="reversed"?0:p.discount_amount,p.balance_due,p.payment_method,sourceLabel(p.payment_source),p.entry_by_name,p.received_by_name,p.approved_by_name,p.payment_status,p.billing_period,p.transaction_id,p.reference,p.payment_status==="reversed"?p.amount:"",p.payment_status==="reversed"?p.discount_amount:""])];const csv="\uFEFF"+rows.map((row:any[])=>row.map(csvCell).join(",")).join("\r\n");const url=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8;"}));const a=document.createElement("a");a.href=url;a.download="jupiterbd-daily-bill-collection.csv";a.click();URL.revokeObjectURL(url);};
 const collectionFilters=(<Form method="get" action="/billing/collections" className="filters" key={providerHref()}>{exactFilters}
    {data.discounted&&<span>{t("Discount")} · {t("This month")}</span>}<input type="hidden" name="tab" value={collectionTab}/>
    {collectionTab==="collected"&&<input type="hidden" name="limit" value={data.showAll?"all":data.limit}/>}{data.initialCustomer?.id&&<input type="hidden" name="customer_id" value={data.initialCustomer.id}/>}<input type="hidden" name="period" value="custom"/><input type="hidden" name="period_value" value={data.periodValue}/><input type="hidden" name="zone" value={data.zone}/>{collectionTab==="collected"?<input type="hidden" name="q" value={data.q}/>:<label className="filter-field"><span>{t("Search")}</span><input type="search" name="q" defaultValue={data.q} placeholder={t("Client code or transaction ID")}/></label>}
    {collectionTab==="collected"?<label className="filter-field"><span>{t("USERNAME")}</span><input name="username" defaultValue={data.username} placeholder={t("All User / Customer Code / PPPoE")}/></label>:<input type="hidden" name="username" value={data.username}/>}
    <label className="filter-field"><span>{t("FROM DATE")}</span><input type="date" name="from" defaultValue={data.from}/></label>
    <label className="filter-field"><span>{t("TO DATE")}</span><input type="date" name="to" defaultValue={data.to}/></label>
    {([["received_by","RECEIVED BY","All Received By"],["approved_by","APPROVED BY","All Approved By"],["entry_by","ENTRY BY","All Entry By"]] as const).map(([name, label, placeholder]) =>
      <StaffFilter key={name} name={name} staff={data.staff} label={t(label)} placeholder={t(placeholder)} selected={staffDraft[name]}
        onChange={ids => setStaffDraft(current => ({...current, [name]: ids}))}/>)}
    {collectionTab==="collected"?<>
    <label className="filter-field"><span>{t("TRANS. STATUS")}</span><select name="status" defaultValue={data.status}><option value="">{t("All Status")}</option><option value="completed">{t("Completed")}</option><option value="pending">{t("Pending")}</option><option value="failed">{t("Failed")}</option><option value="refunded">{t("Refunded")}</option><option value="rejected">{t("Rejected")}</option><option value="reversed">{bn?"আদায় বাতিল":"Reversed"}</option></select></label>

    </>:<>
    <label className="filter-field"><span>{t("Reseller")}</span><select name="reseller" defaultValue={fields.reseller}><option value="">{t("All Resellers")}</option>{providerOptions(provider?.options.resellers||[])}</select></label>
    <label className="filter-field"><span>{t("Assigned Staff")}</span><select name="responsible_staff" defaultValue={fields.responsible}><option value="">{t("All Staff")}</option>{providerOptions(provider?.options.staff||[])}</select></label>
    <label className="filter-field"><span>POP</span><select name="pop" defaultValue={fields.pop}><option value="">{t("All POPs")}</option>{providerOptions(provider?.options.pops||[])}</select></label>
    <label className="filter-field"><span>{t("Payment Status")}</span><select name="status" defaultValue={data.status}><option value="">{t("All Status")}</option>{["completed","pending","failed","refunded","rejected","reversed","unmatched","assigned_pending","resolved"].map(value=><option key={value} value={value}>{value.replaceAll("_"," ")}</option>)}</select></label>

    <label className="filter-field"><span>{t("Show entries")}</span><select name="limit" defaultValue={data.limit}>{[10,25,50,100].map(count=><option key={count} value={count}>{count}</option>)}</select></label>
    {fields.channel&&<input type="hidden" name="channel" value={fields.channel}/>}
    </>}
    <label className="filter-field"><span>{t("PAYMENT METHOD")}</span><select name="method" defaultValue={data.source?"source:"+data.source:fields.paymentFrom||data.method}><option value="">{t("All Payment Methods")}</option><option value="cash">{t("Cash")}</option><option value="source:bkash_pgw">bKash PGW</option><option value="source:nagad_pgw">Nagad PGW</option><option value="upay">upay PGW</option><option value="source:bkash_paybill">bKash PayBill</option><option value="source:nagad_paybill">Nagad PayBill</option><option value="source:merchant_webhook">{t("Merchant Webhook")}</option><option value="bank_all">{t("Bank")}</option><option value="bank_transfer">{t("Bank Transfer")}</option><option value="bank">{t("Bank (legacy exact)")}</option><option value="bkash">{t("bKash (all records)")}</option><option value="nagad">{t("Nagad (all records)")}</option><option value="rocket">Rocket</option><option value="sslcommerz">SSLCommerz</option><option value="manual_send_money">Manual Send Money</option><option value="other">Other</option><option value="source:cash_manual">{t("Cash / Manual")}</option><option value="source:sandbox">{t("Sandbox Test")}</option><option value="source:unknown">Not recorded</option></select></label>
    <button className="filter-submit" type="submit">{t("Apply Filters")}</button>
    <a className="filter-clear" href={"/billing/collections"+(collectionTab==="collected"?"":"?tab="+collectionTab)}>{bn?"ফিল্টার মুছুন":"Clear Filters"}</a>
  </Form>);
 return <main className="collection">
 <datalist id="collection-staff-options">{(data.staff as StaffOption[]).map(member=><option key={member.id} value={staffLabel(member)}/>)}</datalist>
 {!provider?.print&&<style>{` .collection .receipt-copy-print{position:fixed;left:-10000px;top:0;width:700px;background:#fff;color:#111;padding:28px;font:14px/1.5 Arial,sans-serif}.collection .receipt-copy-print h1{font-size:22px;margin:0 0 8px}.collection .receipt-copy-print .pending-mark{padding:10px;border:2px solid #b45309;color:#92400e;font-weight:800;text-align:center;margin:14px 0}.collection .receipt-copy-print table{min-width:0;width:100%;font-size:13px}.collection .receipt-copy-print th,.collection .receipt-copy-print td{background:#fff;color:#111;border:1px solid #cbd5e1;padding:8px;text-align:left}.collection .receipt-copy-panel{padding:12px;background:#fffbeb;border:1px solid #fcd34d;border-radius:8px;margin:12px 0}.collection .receipt-copy-panel button{margin-top:8px;background:#92400e}@media print{body *{visibility:hidden!important}.collection .receipt-copy-print,.collection .receipt-copy-print *{visibility:visible!important}.collection .receipt-copy-print{position:fixed;left:0;top:0;width:auto;min-width:0;right:0;padding:24px;z-index:999999}.collection .receipt-copy-print table{min-width:0}}`}</style>}
 <style>{`@media print{.provider-print .provider-screen-only,.provider-print .filters,.provider-print .customer-modal{display:none!important}.provider-print .tablewrap{overflow:visible!important}.provider-print .tablewrap>table.provider-history{width:100%!important;min-width:0!important;font-size:8px}.provider-print .tablewrap td,.provider-print .tablewrap th{white-space:normal!important;overflow-wrap:anywhere}.provider-print .stats{break-inside:avoid}}`}</style>
 <style>{`
 .collection{color:#1e293b}.collection h1:where(:not(.quick-collect-dialog *)){font-size:24px;margin:0}.collection .muted{font-size:12px;color:#64748b}.collection .head{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px}.collection .tabs{display:flex;gap:8px;overflow:auto;margin:10px 0 16px}.collection .tabs .tab{cursor:pointer;min-height:unset;flex:0 0 auto}.collection .tabs .tab:focus-visible{outline:2px solid #941b81;outline-offset:2px}.collection .provider-panel{min-width:0}.collection .provider-panel .notice{margin:10px 0 14px}.collection .tab{white-space:nowrap;border:1px solid #d8e0e9;border-radius:8px;padding:9px 13px;background:#fff;color:#334155;font-size:12px;font-weight:700}.collection .tab.active{background:var(--erp-primary,#0088CC);color:var(--erp-buttonText,#fff);border-color:var(--erp-primary,#0088CC)}.collection .tab:disabled{opacity:.55}.collection .stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin:14px 0}.collection .stat,.collection .panel{background:white;border:1px solid #e2e8f0;border-radius:10px;padding:15px}.collection .stat strong{display:block;font-size:22px;margin-top:5px}.collection .layout{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;align-items:start}.collection h2:where(:not(.quick-collect-dialog *)){font-size:16px;margin:0 0 12px}.collection label:where(:not(.quick-collect-dialog *)){display:block;font-size:12px;font-weight:700;margin:10px 0 5px}.collection input:where(:not(.quick-collect-dialog *)),.collection select:where(:not(.quick-collect-dialog *)),.collection textarea:where(:not(.quick-collect-dialog *)){box-sizing:border-box;width:100%;padding:9px;border:1px solid #cbd5e1;border-radius:7px;background:#fff;color:#1e293b;font-size:12px}.collection button:where(:not(.quick-collect-dialog *)){border:0;border-radius:8px;padding:12px 16px;background:var(--erp-primary,#0088CC);color:var(--erp-buttonText,#fff);font-weight:800;font-size:14px;cursor:pointer;min-height:44px}.collection button:where(:not(.quick-collect-dialog *)):disabled{opacity:.5;cursor:not-allowed}.collection form button[type=submit]:where(:not(.quick-collect-dialog *)){width:100%;margin-top:16px;background:var(--erp-secondary,#7A2382);min-height:50px;font-size:16px;font-weight:800;letter-spacing:.2px;box-shadow:0 3px 8px #941b8133}.collection .filters{display:grid;grid-template-columns:repeat(4,minmax(120px,1fr));gap:8px;margin-bottom:12px}.collection .actions{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin:12px 0}.collection .actions .receive-cta{background:var(--erp-secondary,#7A2382);padding:13px 20px;min-height:48px;font-size:15px;font-weight:900;box-shadow:0 3px 9px #941b8133}.collection .actions .export-action{font-size:13px;font-weight:800}.collection .tablewrap{overflow:auto}.collection .tablewrap > table{border-collapse:collapse;width:100%;min-width:1040px;font-size:11px}.collection .tablewrap > table th{background:var(--erp-primary,#0088CC);color:var(--erp-buttonText,#fff);text-align:left;padding:10px 8px;white-space:nowrap}.collection .tablewrap > table td{padding:9px 8px;border-bottom:1px solid #edf0f4;vertical-align:top}.collection .small{font-size:10px;color:#64748b;margin-top:3px}.collection .status{display:inline-block;border-radius:20px;padding:4px 7px;background:#dcfce7;color:#166534;font-size:10px}.collection .status.pending{background:#fef3c7;color:#92400e}.collection .status.rejected{background:#fee2e2;color:#991b1b}.collection .notice{background:#eff6ff;color:#1e40af;padding:10px;border-radius:7px;font-size:12px;margin-top:10px}.collection .customer-modal{position:fixed;inset:0;background:#0f172a99;z-index:10000;display:flex;align-items:center;justify-content:center;padding:14px}.collection .customer-dialog{background:#fff;border-radius:12px;width:min(560px,100%);max-height:85vh;overflow:auto;padding:18px;box-shadow:0 20px 60px #0005}.collection .customer-result{display:block;width:100%;text-align:left;background:#fff!important;color:#1e293b!important;border:1px solid #dbe3ed!important;margin-top:8px;padding:12px!important;min-height:unset!important}.collection .customer-result strong{font-size:14px}.collection .customer-result span{display:block;color:#64748b;font-size:12px;margin-top:4px}.collection .customer-selected{padding:12px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;margin:12px 0;font-size:13px}.collection .modal-head{display:flex;justify-content:space-between;align-items:center;gap:10px}.collection .pages{display:flex;justify-content:space-between;gap:10px;margin-top:12px;font-size:12px}.collection .pages a{padding:7px;border:1px solid #cbd5e1;border-radius:6px}.collection .unavailable{font-size:11px;color:#64748b;padding:9px 12px;border:1px dashed #cbd5e1;border-radius:8px}@media(max-width:1050px){.collection .filters{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:600px){.collection{font-size:13px}.collection h1:where(:not(.quick-collect-dialog *)){font-size:20px}.collection .head{gap:8px;margin-bottom:10px}.collection .head .muted{font-size:11px;line-height:1.35}.collection .stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin:10px 0}.collection .stat{padding:10px;min-width:0}.collection .stat strong{font-size:17px;line-height:1.25;margin-top:4px}.collection .stat .muted{font-size:11px}.collection .panel{padding:10px}.collection .filters{grid-template-columns:minmax(0,1fr);gap:8px}.collection .filters input,.collection .filters select{min-height:38px;padding:8px 10px;font-size:13px}.collection .filters button{min-height:42px;font-size:14px;padding:9px 12px}.collection .head h1{font-size:20px}.collection .muted{font-size:11px}.collection h2:where(:not(.quick-collect-dialog *)){font-size:15px;margin-bottom:9px}.collection .tabs{gap:6px;margin:8px 0 10px;padding-bottom:3px}.collection .tab{font-size:12px;padding:8px 10px}.collection .unavailable{font-size:11px;padding:8px 9px;flex:0 0 145px;line-height:1.3}.collection .method-summary{grid-template-columns:repeat(2,minmax(0,1fr))!important}.collection .tablewrap{max-width:100%;overflow-x:auto;overscroll-behavior-x:contain;-webkit-overflow-scrolling:touch;border:1px solid #e2e8f0;border-radius:8px}.collection .tablewrap > table{width:max-content;min-width:1100px;font-size:11px}.collection .tablewrap > table th{font-size:11px;padding:9px 8px}.collection .tablewrap > table td{font-size:11px;padding:9px 8px;white-space:nowrap}.collection .small{font-size:10px}.collection .pages{font-size:11px;flex-wrap:wrap;align-items:center}.collection .actions{display:grid;grid-template-columns:1fr 1fr;gap:7px;margin:9px 0}.collection .actions .receive-cta{grid-column:1/-1;width:100%;box-sizing:border-box;min-height:42px;font-size:14px;padding:10px 14px}.collection .actions button{min-height:38px;font-size:11px;padding:8px}.collection .customer-dialog{padding:12px}.collection .customer-dialog input,.collection .customer-dialog select,.collection .customer-dialog textarea{font-size:16px;min-height:42px}.collection .customer-dialog label{font-size:12px}.collection .customer-result{padding:10px!important}.collection .customer-result span{font-size:11px}}@media print{.collection .head a,.collection .tabs,.collection .layout>section:first-child,.collection .filters,.collection .actions,.collection .pages{display:none!important}.collection .layout{display:block}.collection .panel{border:0;padding:0}.collection .tablewrap > table{min-width:0;font-size:8px}.collection .tablewrap > table th,.collection .tablewrap > table td{padding:5px}}
 `}</style>
  <style>{`
    .collection .breadcrumb{display:flex;align-items:center;gap:8px;margin:0 0 8px;color:#64748b;font-size:12px}.collection .breadcrumb strong{color:#334155}
    .collection .head{justify-content:flex-start;margin-bottom:10px}.collection .head h1{display:flex;align-items:center;gap:8px}.collection .total-badge{font-size:13px;font-weight:700;color:#64748b}
    .collection .stats{gap:10px;margin:8px 0 12px}
    .collection .stats .stat{border:1px solid var(--surface-border,var(--jos-line));border-radius:var(--radius-card,10px);min-height:0;padding:9px 13px;box-shadow:none}
    .collection .stats .stat[data-summary="received"]{background:var(--bg-surface,var(--jos-paper));color:var(--jos-ink);border-inline-start:3px solid var(--color-primary)}
    .collection .stats .stat[data-summary="discount"]{background:var(--bg-surface,var(--jos-paper));color:var(--jos-ink);border-inline-start:3px solid var(--color-accent)}
    .collection .stats .stat[data-summary="due"]{background:var(--bg-surface,var(--jos-paper));color:var(--jos-due);border-inline-start:3px solid var(--jos-due)}
    .collection .stats .stat .muted{color:var(--jos-muted)}.collection .stats .stat strong{font-size:21px;color:inherit}
    .collection .panel{border:1px solid #e2e8f0;border-radius:5px;padding:12px}.collection h2:where(:not(.quick-collect-dialog *)){font-size:15px;margin:0 0 10px}.collection .filters{grid-template-columns:repeat(4,minmax(130px,1fr));gap:8px 10px;margin:0 0 10px}.collection .filter-field{display:block;min-width:0;margin:0;font-size:10px;color:#596579;font-weight:700}.collection .filter-field span{display:block;margin-bottom:4px}.collection .filter-field input,.collection .filter-field select{height:35px;padding:6px 8px;border-radius:4px;font-size:11px}.collection .filters .filter-submit{align-self:end;width:auto;min-width:112px;height:35px;min-height:35px;margin:0;padding:7px 12px;border-radius:4px;background:#941b81;font-size:12px;letter-spacing:0;box-shadow:none}
    .collection .actions{gap:7px;margin:10px 0}.collection .actions button{min-height:36px;padding:8px 12px;border-radius:4px;font-size:11px}.collection .actions .receive-cta{min-height:36px;padding:8px 14px;font-size:12px;box-shadow:none}.collection .actions .export-action{font-size:11px}.collection .table-toolbar{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin:8px 0;font-size:11px}.collection .table-toolbar form,.collection .table-toolbar label{display:flex;align-items:center;gap:6px;margin:0}.collection .table-toolbar label{white-space:nowrap;font-size:11px}.collection .table-toolbar input,.collection .table-toolbar select{width:auto;height:32px;padding:5px 8px;border-radius:4px;font-size:11px}.collection .table-toolbar input[type=search]{width:min(260px,48vw)}
     .collection .tablewrap{max-width:100%;overflow:auto;overscroll-behavior-x:contain;-webkit-overflow-scrolling:touch;border:1px solid #e2e8f0;border-radius:4px}.collection .tablewrap > table{width:max-content;min-width:1460px;border-collapse:collapse;font-size:11px}.collection .tablewrap > table th{background:#24465e;padding:9px 8px}.collection .tablewrap > table td{padding:8px;border-bottom:1px solid #e9edf1;white-space:nowrap}.collection .tablewrap > table tfoot td{background:#f3f6f9;font-weight:700;border-top:1px solid #dbe2ea}.collection .status{border-radius:3px}.collection .pages{font-size:11px;flex-wrap:wrap}.collection .pages>span:last-child{display:flex;align-items:center;gap:4px;flex-wrap:wrap}.collection .pages a{min-width:32px;text-align:center;text-decoration:none;color:#334155;background:#fff;border-radius:4px}.collection .pages a[aria-current="page"]{background:#24465e;border-color:#24465e;color:#fff;font-weight:700}.collection .pages a[aria-disabled="true"]{opacity:.5}.collection .page-ellipsis{padding:0 3px;color:#64748b}
    @media(max-width:1000px){.collection .filters{grid-template-columns:repeat(2,minmax(0,1fr))}}
    @media(max-width:600px){.collection .stats{grid-template-columns:repeat(2,minmax(0,1fr))}.collection .stats .stat:last-child{grid-column:1/-1}.collection .filters{grid-template-columns:1fr}.collection .table-toolbar{align-items:stretch}.collection .table-toolbar form{justify-content:space-between}.collection .table-toolbar input[type=search]{width:100%}}
  `}</style>

  {!linked&&<><div className="breadcrumb"><span>{t("Billing")}</span><span>›</span><strong>{t("Daily Bill Collection")}</strong></div>
  <header className="head"><div><h1>▤ {t("Daily Bill Collection")} <span className="total-badge">{data.total} {t("records")}</span></h1><div className="muted">{t("Collection Ledger")}</div></div></header>
 <nav className="tabs" aria-label={t("Payment collection type")} aria-busy={navigation.state!=="idle"}>{([["collected","Collected Bills"],["webhook","Webhook Payments"],["paybill","Paybill Payments"]] as const).map(([tab,label])=>{const active=collectionTab===tab;return <Link key={tab} prefetch={staffDirty?"none":"intent"} to={providerHref({tab,page:"1",provider_export:"",source:"",reseller:"",responsible_staff:"",pop:"",payment_from:"",channel:""},staffDraft)} className={"tab "+(active?"active":"")} aria-current={active?"page":undefined} onClick={event=>{if(active)event.preventDefault();}}>{t(label)}</Link>})}{navigation.state!=="idle"&&<span className="tab-loading" role="status">{t("Loading…")}</span>}</nav>
  {collectionTab==="collected"&&<section className="stats"><div className="stat" data-summary="received"><span className="muted">{t("Received")}</span><strong>{money(data.summary?.received)}</strong><span className="muted">{Number(data.summary?.completed_transactions||0)} {t("completed transactions")}</span></div><div className="stat" data-summary="discount"><span className="muted">{t("Discount")}</span><strong>{money(data.summary?.discount)}</strong><span className="muted">{t("Completed transaction discounts")}</span></div><div className="stat" data-summary="due"><span className="muted">{t("Due")}</span><strong>{money(data.due?.due)}</strong><span className="muted">{data.month||data.filterCustomerId?(bn?"নির্বাচিত বিলের বকেয়া":"Selected invoices outstanding"):t("Across unpaid / partial invoices")}</span></div></section>}
 {collectionTab==="collected"&&data.canViewSandbox&&!linked&&<SandboxCollectionHistory/>}
 {collectionTab==="collected"?<div className="layout">
  <section className="panel"><h2>{t("Collection Ledger")}</h2>
  {collectionFilters}
  <div className="actions">
    {data.exportAllowed&&<button className="export-action" type="button" onClick={()=>void authorizedExport("payments.export","csv",exportCsv)}>{t("Generate CSV")}</button>}
    {data.exportAllowed&&<button className="export-action" type="button" onClick={()=>void authorizedExport("payments.export","print/pdf",()=>window.print())}>{t("Generate PDF")}</button>}
    {data.canCreate&&<button className="receive-cta" data-menu-key="daily-receive-bill" type="button" onClick={e=>{opener.current=e.currentTarget;setCustomerQuery("");setCustomerModal(true);}}>{t("＋ Receive Bill")}</button>}
    {data.canReviewMoves&&<Link data-menu-key="daily-review-moves" to="/billing/payment-matching#reviews">{bn?"ট্রান্সফার অনুমোদন":"Review transfers"}</Link>}
    {data.canApprove&&<>
      <button type="button" data-menu-key="daily-approve" data-help-with-selection="" disabled={invalidSelection||bulkBusy} onClick={()=>openReview("approve")}>✓ {t("Approve Selected Transaction")} ({selected.length})</button>
      <button type="button" data-menu-key="daily-reject" style={{background:"#b91c1c"}} data-help-with-selection="" disabled={invalidSelection||bulkBusy||includesOwn} onClick={()=>openReview("reject")}>✕ {t("Reject Selected")} ({selected.length})</button>
      <button type="button" data-help-with-selection="" disabled={!selection.length||bulkBusy} onClick={()=>setSelection([])}>{t("Clear Selection")}</button>
    </>}
  </div>
  {(data.filterCustomerId||data.month||Number(data.summary?.pending_transactions)>0)&&<div className="entry-info">
    {data.filterCustomerId&&<strong>{bn?"গ্রাহক":"Customer"} · {data.payments?.[0]?.client_code||"#"+data.filterCustomerId} {data.payments?.[0]?.customer_name}</strong>}
    {data.month&&<span>{t("Invoice Month")} · {data.month}</span>}
    {data.paymentId&&<strong>{bn?"এন্ট্রি":"Entry"} #{data.paymentId}</strong>}
    {Number(data.summary?.pending_transactions)>0&&<span data-collection-pending="">
      {bn?"বিল এন্ট্রি হয়েছে · অনুমোদনের অপেক্ষায়":"Bill entered · Pending approval"} ({data.summary.pending_transactions}) · {money(data.summary.pending_amount)}
      {Number(data.summary.pending_discount)>0&&<> · {t("Discount")} {money(data.summary.pending_discount)}</>}
    </span>}
  </div>}
  {submittedClient&&<p className="notice" role="status">{bn?"বিল এন্ট্রি হয়েছে।":"Bill entry submitted."} <Link to={"/billing/collections?period=custom&filter_customer_id="+submittedClient}>{bn?"এন্ট্রি দেখুন":"View entries"}</Link></p>}
  {bulkNotice&&!review&&<p className="notice" role="status">{bulkNotice}</p>}
  {selected.length>100&&<p role="alert">{bn?"একবারে সর্বোচ্চ ১০০টি এন্ট্রি বাছুন।":"Select up to 100 entries at a time."}</p>}
  <div className="table-toolbar">
    <Form method="get" action="/billing/collections">{exactFilters}<input type="hidden" name="period" value={data.period}/><input type="hidden" name="period_value" value={data.periodValue}/><input type="hidden" name="zone" value={data.zone}/><input type="hidden" name="from" value={data.from}/><input type="hidden" name="to" value={data.to}/>{appliedStaffInputs}<input type="hidden" name="username" value={data.username}/><input type="hidden" name="status" value={data.status}/><input type="hidden" name="method" value={data.method}/><input type="hidden" name="source" value={data.source||""}/><input type="hidden" name="q" value={data.q}/>{data.initialCustomer?.id&&<input type="hidden" name="customer_id" value={data.initialCustomer.id}/>}<label>{t("Show entries")} <select name="limit" defaultValue={data.showAll?"all":String(data.limit)} onChange={e=>e.currentTarget.form?.requestSubmit()}>{PAGE_SIZES.map(size=><option key={size} value={size}>{size.toLocaleString("en-BD")}</option>)}<option value="all">{t("All")}</option></select></label></Form>
    <Form method="get" action="/billing/collections" className="list-search" role="search" aria-label={t("Daily Bill Collection")} data-erp-style="item:collection-list-search">{exactFilters}<input type="hidden" name="period" value={data.period}/><input type="hidden" name="period_value" value={data.periodValue}/><input type="hidden" name="zone" value={data.zone}/><input type="hidden" name="from" value={data.from}/><input type="hidden" name="to" value={data.to}/>{appliedStaffInputs}<input type="hidden" name="username" value={data.username}/><input type="hidden" name="status" value={data.status}/><input type="hidden" name="method" value={data.method}/><input type="hidden" name="source" value={data.source||""}/><input type="hidden" name="limit" value={data.showAll?"all":data.limit}/>{data.initialCustomer?.id&&<input type="hidden" name="customer_id" value={data.initialCustomer.id}/>}<UnifiedSearchBar name="q" aria-label={t("Search")} defaultValue={data.q} placeholder={t("Search...")} /></Form>
  </div>
  <div className="tablewrap"><table className="collection-ledger"><thead><tr><th><input type="checkbox" aria-label={t("Select all pending on this page")} checked={allPendingSelected}
      disabled={!pendingPageIds.length||bulkBusy} onChange={e=>setSelection(e.target.checked?pendingPageIds:[])}/></th><th>{t("Date")}</th><th>{t("C.Code")}</th><th>{t("UserName")}</th><th>{t("Cus. Name")}</th><th>{t("Mobile No.")}</th><th>{t("Note / Remarks")}</th><th>{t("M. Bill")}</th><th>{bn?"মোট আদায়":"Total received"}</th><th>{t("VAT")}</th><th>{t("Discount")}</th><th>{bn?"বাকি (অনুমোদিত)":"Due after approvals"}</th><th>{t("Payment Method")}</th><th>{t("Received By")}</th><th>{t("Approved By")}</th><th>{t("Entry By")}</th><th>{t("Action")}</th></tr></thead><tbody>{data.payments?.map((p:any)=>{
    const pending=p.payment_status==="pending",approved=p.payment_status==="completed"&&!!p.approved_at;
    const reversed=p.payment_status==="reversed";
    const netAmount=(value:number)=>reversed?<>{money(0)} {Number(value)>0&&<s title={bn?"বাতিলের আগের পরিমাণ":"Original amount before reversal"}>{money(value)}</s>}</>:money(value);
    const entryBy=p.entry_by_name||t("Not recorded"),receiver=p.received_by_name||t("Not recorded");
    const pendingLabel=(bn?"বিল এন্ট্রি হয়েছে · অনুমোদনের অপেক্ষায়":"Bill entered · Pending approval")+" #"+p.id+" · "+(bn?"এন্ট্রি করেছেন":"Created by")+" "+entryBy+" · "+t("Received By")+" "+receiver;
    return <tr key={p.id} data-entry-state={p.payment_status} data-entry-id={p.id}>
      <td>{canReview(p)?<input type="checkbox" aria-label={t("Select payment")+" "+p.id} disabled={bulkBusy}
        checked={selectedPaymentIds.includes(Number(p.id))} onChange={e=>togglePayment(Number(p.id),e.target.checked)}/>:<span>—</span>}</td>
      <td>{displayCalendarDate(p.payment_date,true)}<div className="small">{t("Entry Time")}: {displayCalendarDate(p.created_at,true)}</div></td>
      <td><b>{p.client_code||"—"}</b></td><td>{p.username||"—"}</td>
      <td>{p.customer_name||"—"}</td><td>{p.customer_phone||"—"}</td>
      <td className="entry-notes">{p.notes||"—"}
        {p.referenced_months?.length>0&&<small>{bn?"উল্লেখিত মাস":"Referenced months"}: {p.referenced_months.join(", ")} · {bn?"অন্য ইনভয়েস পরিশোধ নয়":"Not separate invoice payments"}</small>}
        {(data.canEditRemarks||data.canAssignReceiver)&&(!reversed||p.change_history?.length>0)&&<details><summary>{reversed?t("History"):t("Edit / history")}</summary>
          {!reversed&&<form onSubmit={e=>{
            e.preventDefault();const f=new FormData(e.currentTarget);
            const receiver=f.get("received_by");
            void updatePayment(Number(p.id),{...(data.canEditRemarks?{notes:String(f.get("notes")||"")}:{}) ,
              ...(data.canAssignReceiver&&typeof receiver==="string"&&receiver!==String(p.received_by??"")?{received_by:receiver}:{})});
          }}>
            {data.canEditRemarks&&<label>{t("Remark")}<textarea name="notes" defaultValue={p.notes||""} maxLength={500}/></label>}
            {data.canAssignReceiver&&<StaffPicker key={p.received_by??""} staff={data.staff} name="received_by" initial={String(p.received_by??"")}
              originalName={p.received_by_name} label={t("Received By")} placeholder={t("Not assigned")}/>}
            <button type="submit">{t("Save")}</button>
          </form>}
          {(p.change_history||[]).map((h:any)=><div className="small" key={h.created_at+h.field_name}>{h.created_at} · {h.changed_by_name||t("Not recorded")} · {h.field_name}: {h.old_value||"—"} → {h.new_value||"—"}</div>)}
        </details>}
      </td>
      <td>{money(p.monthly_bill)}<div className="small">{p.package_name||"—"} · {p.billing_period||"—"}</div></td>
      <td>{netAmount(p.amount)}
        {pending&&p.customer_id&&<a className="entry-pending" data-menu-key="daily-pending-entry" href={pendingHref(p)} title={pendingLabel} aria-label={pendingLabel}><span aria-hidden="true">◷</span> {t("Pending")}</a>}
        {!reversed&&Number(p.advance_amount)>0&&<div className="small">{bn?"বিলে":"To invoice"}: {money(p.applied_amount)} · {t("Advance")}: {money(p.advance_amount)}</div>}
      </td>
      <td title={t("VAT is not tracked in this ledger")}>—</td><td>{netAmount(p.discount_amount)}</td>
      <td title={bn?"অনুমোদিত আদায়ের পর বাকি":"Due after approvals"}>{p.balance_due==null?"—":money(p.balance_due)}</td>
      <td>{p.payment_method||"—"}<div><SourceBadge source={p.payment_source}/></div><div className="small">{p.transaction_id||p.reference||"—"}</div>
        {p.transaction_id&&p.reference&&p.reference!==p.transaction_id&&<div className="small">{t("Reference")} · {p.reference}</div>}</td>
      <td>{receiver}</td>
      <td>{p.approved_by_name||t("Not recorded")}</td>
      <td>{entryBy}</td>
      <td>
        <span className={"status "+(pending?"pending":p.payment_status==="rejected"||reversed?"rejected":"")}>
          {approved&&<span className="entry-approved" role="img" aria-label={t("Approved")} title={t("Approved")}>✓ </span>}{reversed?(bn?"আদায় বাতিল":"Reversed"):p.payment_status||t("Unknown")}
        </span>
        {p.settlement_status&&<div>{settlementBadge(p)}</div>}
        {canReview(p)&&<>
          <button type="button" data-menu-key="daily-approve-entry" className="entry-approve" aria-label={"Approve payment "+p.id}
            style={{display:"block",marginTop:4,padding:"5px 8px",fontSize:10,background:"#15803d"}}
            disabled={bulkBusy} onClick={()=>openReview("approve",Number(p.id))}>✓ {t("Approve")}</button>
          {!isOwn(p)&&<button type="button" data-menu-key="daily-delete-entry" className="entry-delete" aria-label={"Reject payment "+p.id}
            title={bn?"অপেক্ষমাণ এন্ট্রি বাতিল":"Delete pending entry"} disabled={bulkBusy} onClick={()=>openReview("reject",Number(p.id))}
            style={{display:"block",marginTop:4,padding:"5px 8px",fontSize:10,background:"#b91c1c"}}>
            <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>
            </svg> {t("Reject")}</button>}
        </>}
        {canEdit(p)&&<button type="button" className="entry-change" data-menu-key="daily-edit-pending"
          onClick={()=>startReview("edit",[p])}>{bn?"এডিট":"Edit pending"}</button>}
        {canWithdraw(p)&&<button type="button" className="entry-change" data-menu-key="daily-withdraw"
          onClick={()=>startReview("withdraw",[p])}>{bn?"এন্ট্রি বাতিল":"Cancel entry"}</button>}
        {data.canReassign&&ordinary(p)&&p.payment_status==="completed"&&p.approved_at&&Number(p.advance_amount)===0&&
          <Link className="entry-change" data-menu-key="daily-reassign"
            title={data.canChooseDirect?(bn?"টাকা সরানোর আগে অনুমোদনের নিয়ম যাচাই করুন।":"Check the approval mode before confirming."):(bn?"দ্বিতীয় অনুমোদন প্রয়োজন।":"Requires a second reviewer.")}
            to={"/billing/payment-matching?payment_id="+p.id+"#transfer"}>
            {bn?"অন্য ক্লায়েন্টে ট্রান্সফার":"Transfer to client"}</Link>}
        {!reversed&&data.canCreate&&p.customer_id&&<button type="button" className="bill-receive-button" data-collection-row-receive=""
          onClick={e=>openCollection({id:p.customer_id,name:p.customer_name,client_code:p.client_code,phone:p.customer_phone},e.currentTarget,p.balance_due===0&&p.payment_status==="completed"?"paid":"unpaid")}>{t("Receive Bill")}</button>}
        {p.payment_status==="completed"&&p.approved_at&&p.invoice_id&&<a href={"/billing/payment-receipt?payment_id="+encodeURIComponent(String(p.id))} data-menu-key="print-receipt" target="_blank" rel="noopener noreferrer" style={{display:"block",marginTop:5,color:"#075985",fontWeight:700,fontSize:10}}>{t("Print Receipt")}</a>}
      </td>
    </tr>;
  })}</tbody>
  <tfoot><tr><td colSpan={7}>{t("Current page totals")} · {t("Completed")}</td><td>{money(pageTotals.monthlyBill)}</td>
    <td>{money(pageTotals.received)}</td><td>—</td><td>{money(pageTotals.discount)}</td><td colSpan={6}></td></tr>
    {pageTotals.pending>0&&<tr><td colSpan={8}>{t("Pending")}</td><td>{money(pageTotals.pending)}</td><td>—</td><td>{money(pageTotals.pendingDiscount)}</td><td colSpan={6}></td></tr>}
  </tfoot></table>
  {!data.payments?.length&&<p className="muted" style={{textAlign:"center",padding:20}}>{t("No collection records found.")}</p>}</div>
  <div className="pages"><span>Showing {data.total?((data.page-1)*data.limit+1):0}–{Math.min(data.page*data.limit,data.total)} of {data.total} records · Page {data.page} of {data.pages}</span><span><a aria-disabled={data.page<=1} href={pageUrl(Math.max(1,data.page-1))}>{t("Previous")}</a>{pageItems.map((page,index)=>page===0?<span className="page-ellipsis" key={`page-ellipsis-${index}`}>…</span>:<a key={page} aria-current={page===data.page?"page":undefined} href={pageUrl(page)}>{page}</a>)}<a aria-disabled={data.page>=data.pages} href={pageUrl(Math.min(data.pages,data.page+1))}>{t("Next")}</a></span></div>
 </section></div>:<section className={"panel provider-panel"+(provider?.print?" provider-print":"")}><h2 id="provider-history-title">{collectionTab==="webhook"?t("Webhook Payment History"):t("Paybill Payment History")}</h2>
 {collectionFilters}
 <p className="muted">{historyDescription}</p>
 {settlementNotice&&!settlementRow&&<p role="status">{settlementNotice}</p>}
 {collectionTab==="webhook"&&<p className="muted provider-screen-only">{t("This tab preserves the existing history. Type For identifies verified Paybill transactions; missing evidence is marked Not recorded.")}</p>}
 {provider&&<><div className="stats provider-stats">
 <div className="stat">{t("Filtered amount")}<strong>{money(provider.stats.amount)}</strong></div>
 <div className="stat">{t("Completed amount")}<strong>{money(provider.stats.completed)}</strong></div>
 <div className="stat">{t("Pending review")}<strong>{money(provider.stats.attention)}</strong></div>
 </div>
 <div className="actions provider-screen-only">{provider.print?<button type="button" onClick={()=>window.print()}>{t("Print / Save PDF")}</button>:<>
 {data.exportAllowed&&<a className="export-action" href={providerHref({provider_export:"csv"})}>{t("Export CSV")}</a>}
 {data.printAllowed&&data.providerCanPrint&&<a className="export-action" target="_blank" rel="noopener" href={providerHref({provider_export:"print"})}>{t("Print / PDF")}</a>}</>}</div>
 <div className="tablewrap" role="region" aria-labelledby="provider-history-title" tabIndex={0}><table className="provider-history" aria-labelledby="provider-history-title"><thead><tr>
 {["Date / Time","Gateway / Source","TrxID","From Wallet","Customer Code","Customer","Amount","Payment Status","Type For","TrxStatus"].map(label=><th key={label} scope="col">{t(label)}</th>)}{!provider.print&&<th className="provider-screen-only" scope="col">{t("Action")}</th>}
 </tr></thead><tbody>
 {provider.rows.map((row:any)=><tr key={row.kind+row.id}><td>{displayCalendarDate(row.payment_date,true)}</td><td>{row.payment_method}<div><SourceBadge source={row.payment_source}/></div></td><td>{row.transaction_reference||"—"}</td><td>{row.payer_phone||t("Not recorded")}</td><td>{row.client_code||"—"}</td><td>{row.customer_name||"—"}</td><td>{money(row.amount)}</td><td>{row.payment_status||"—"}</td><td>{providerLabel(row.channel)}</td><td>{settlementBadge(row)}{row.status&&<div className="small">{row.status.replaceAll("_"," ")}</div>}</td>
 {!provider.print&&<td className="provider-screen-only"><button type="button" onClick={()=>setProviderDetail(row)}>{t("Transaction Details")}</button>
 {canTransferRow(row)&&<button type="button" onClick={()=>openSettlement(row)}><span aria-hidden="true">⇄ </span>{t("Transfer payment")}</button>}</td>}</tr>)}
 </tbody></table></div>
 {!provider.rows.length&&<p className="history-empty" role="status">{t("No collection records found.")}</p>}
 {!provider.print&&<div className="pages" aria-label={t("Payment history pages")}><span>Showing {provider.total?(provider.page-1)*provider.limit+1:0}–{Math.min(provider.page*provider.limit,provider.total)} of {provider.total} records · Page {provider.page} of {provider.pages}</span><span>{provider.page>1&&<a href={providerHref({page:String(provider.page-1)})}>{t("Previous")}</a>}{provider.page<provider.pages&&<a href={providerHref({page:String(provider.page+1)})}>{t("Next")}</a>}</span></div>}
 </>}
 {!data.canReviewUnmatched&&<p className="muted provider-screen-only">{t("Unassigned payment review requires installation super-admin permission.")}</p>}
 {providerDetail&&<div className="customer-modal provider-screen-only" role="dialog" aria-modal="true" aria-label={t("Transaction Details")}><div className="customer-dialog" style={{maxWidth:560}}><h2>{t("Transaction Details")}</h2><dl>{[["Transaction ID",providerDetail.transaction_reference],["From Wallet",providerDetail.payer_phone],["Amount",money(providerDetail.amount)],["Reference",providerDetail.receipt_number],["Tran Date",providerDetail.payment_date],["Timestamp",providerDetail.recorded_at],["Gateway",providerDetail.payment_method],["Type For",providerLabel(providerDetail.channel)],["Payment Status",providerDetail.payment_status],["Customer Code",providerDetail.client_code],["POP",providerDetail.pop_name],["Reseller",providerDetail.reseller_name],["Updated On",providerDetail.updated_at]].map(([label,value])=><div key={label}><dt>{t(label)}</dt><dd>{value||t("Not recorded")}</dd></div>)}</dl>{settlementBadge(providerDetail)}<p><button type="button" onClick={()=>setProviderDetail(null)}>Close</button></p></div></div>}
 {settlementRow&&<div className="customer-modal" role="dialog" aria-modal="true" aria-label={t(settlementRow.kind==="webhook"?"Webhook Payment Transferring":"Payment Settlement")} onKeyDown={e=>{if(e.key==="Escape"&&!settlementBusy)closeSettlement();}}><div className="customer-dialog transfer-dialog" style={{maxWidth:650}}><div className="modal-head"><h2>{t(settlementRow.kind==="webhook"?"Webhook Payment Transferring":"Payment Settlement")}</h2><button type="button" disabled={settlementBusy} onClick={closeSettlement} aria-label={t("Close")}>×</button></div><p className="transfer-payment-summary"><strong>{t("Received")} {money(settlementRow.amount)}</strong><span>{t("TrxID")}: {settlementRow.transaction_reference||t("Not recorded")}</span><span>{t("From Wallet")}: {settlementRow.payer_phone||t("Not recorded")}</span>{settlementBadge(settlementRow)}</p><label>{t("Client ID / Name / Mobile")}<input type="search" autoFocus disabled={settlementBusy} value={settlementQuery} placeholder={t("Enter at least 3 characters")} onChange={e=>{setSettlementQuery(e.target.value);setSettlementCustomer(null);setSettlementInvoice("");setSettlementInvoices([]);setSettlementResults([]);setSettlementNotice("");}} /></label>
 {settlementQuery.trim().length<3&&!settlementCustomer&&<p className="muted">{t("Enter at least 3 characters")}</p>}
 {settlementSearchLoading&&!settlementCustomer&&<p className="muted" role="status">{t("Searching customers…")}</p>}
 {settlementQuery.trim().length>=3&&!settlementCustomer&&!settlementSearchLoading&&!settlementResults.length&&!settlementNotice&&<p className="muted">{t("No customer found. Try another code, name or mobile.")}</p>}
 {settlementQuery.trim().length>=3&&!settlementCustomer&&settlementResults.map(customer=><button type="button" key={customer.id} className="customer-result" disabled={settlementBusy||!matchesSettlementCustomer(settlementRow,customer)} onClick={()=>chooseSettlementCustomer(customer)}>{customer.client_code||customer.id} · {customer.name} · {customer.mobile_number||customer.phone}{!matchesSettlementCustomer(settlementRow,customer)&&<span> · {t("Original customer code required")}</span>}</button>)}
 {settlementCustomer&&<><p>{settlementCustomer.name} · {settlementCustomer.client_code} · {settlementCustomer.mobile_number||settlementCustomer.phone}</p><p>{t("Package")}: {settlementCustomer.package_name||t("Not recorded")} · {t("Expiry")}: {settlementCustomer.expire_date||t("Not recorded")}</p><label>{t("Invoice / Due")}<select disabled={settlementBusy||settlementInvoiceLoading} value={settlementInvoice} onChange={e=>setSettlementInvoice(e.target.value)}><option value="">{t("Select payable invoice")}</option>{eligibleSettlementInvoices.map(i=><option key={i.id} value={i.id}>{i.invoice_number} · {t("Due")} {money(Number(i.amount)-Number(i.received||0))}</option>)}</select></label>{settlementInvoiceLoading&&<p role="status">{t("Loading…")}</p>}</>}
 <p className="muted">{t(settlementRow.kind==="webhook"?"The selected invoice is settled only after independent provider verification. Otherwise the transaction remains Requested.":"Existing unmatched records require assignment and independent approval. The original customer-code rule remains enforced.")}</p>
 {settlementNotice&&<p role="status">{settlementNotice}</p>}<div className="transfer-payment-actions"><button type="button" disabled={!eligibleSettlementInvoices.some(i=>String(i.id)===settlementInvoice)||settlementBusy||settlementInvoiceLoading||!canTransferRow(settlementRow)} onClick={()=>void assignSettlement()}>{t(settlementRow.kind==="webhook"?"Verify & Transfer":"Submit for approval")}</button> <button type="button" disabled={settlementBusy} onClick={closeSettlement}>{t("Close")}</button></div></div></div>}
 </section>}
 {review&&<dialog ref={reviewDialog} className="customer-dialog entry-review" aria-labelledby="review-title" aria-describedby="review-summary" aria-busy={bulkBusy}
    onCancel={e=>{e.preventDefault();if(!bulkBusy)setReview(null);}}>
   <form onSubmit={e=>{e.preventDefault();void submitReview(e.currentTarget);}}>
    <div className="modal-head"><h2 id="review-title">{cancelling?(bn?"এন্ট্রি বাতিল করবেন?":"Cancel pending entry?"):
      review==="edit"?(bn?"বিল এডিট":"Edit pending bill"):t("Confirm Approval")}</h2>
      <button type="button" disabled={bulkBusy} onClick={()=>setReview(null)} aria-label={t("Close")}>×</button></div>
    <p id="review-summary"><strong>{reviewRows.length} · {money(reviewRows.reduce((sum,p)=>sum+Number(p.amount||0),0))}</strong></p>
    <ul>{reviewRows.map(p=><li key={p.id}>#{p.id} · {p.client_code||p.customer_name} · {money(p.amount)} · {p.payment_method} · {p.entry_by_name||t("Not recorded")}</li>)}</ul>
    {review==="edit"&&reviewRow&&<div className="entry-fields">
      <label>{bn?"বিলে জমা":"Invoice amount received"}<input name="amount" type="number" step="0.01" min={Number(reviewRow.advance_amount)>0?0:0.01} required defaultValue={reviewRow.applied_amount}/></label>
      {Number(reviewRow.advance_amount)>0&&<label>{t("Advance")}<input name="advance_amount" type="number" step="0.01" min="0" required defaultValue={reviewRow.advance_amount}/></label>}
      {data.canDiscount&&<label>{t("Discount")}<input name="discount_amount" type="number" step="0.01" min="0" required defaultValue={reviewRow.discount_amount}/></label>}
      <label>{t("Payment Method")}<select name="payment_method" required defaultValue={reviewRow.payment_method}>
        {METHODS.filter(method=>method!=="upay"&&(method!=="sslcommerz"||method===reviewRow.payment_method)).map(method=>
          <option key={method} value={method}>{t(method.replaceAll("_"," "))}</option>)}</select></label>
      <label>{t("Payment Date")}<input name="payment_date" type="date" required max={data.todayDhaka}
        readOnly={!data.canBackdate&&String(reviewRow.payment_date).slice(0,10)!==data.todayDhaka} min={data.canBackdate?undefined:String(reviewRow.payment_date).slice(0,10)} defaultValue={String(reviewRow.payment_date).slice(0,10)}/></label>
    </div>}
    {review==="approve"&&reviewRows.some(isOwn)&&<p>{bn?"নিজের বিল অনুমোদনের তথ্য অডিট লগে থাকবে।":"Your self-approval will be recorded in the audit log."}</p>}
    {needsAccount&&<div className="entry-fields">
      <p role="alert">{bn?"এই পদ্ধতির সক্রিয় হিসাব নেই। টাকা যে হিসাবে পেয়েছেন সেটি বাছুন।":"No matching account. Select the account that actually received this payment."}</p>
      {options?.length?<label>{bn?"জমার হিসাব":"Receiving account"}<select data-menu-key="daily-post-account" required value={accountId} onChange={e=>setAccountId(e.target.value)}>
        <option value="">{bn?"হিসাব বাছুন":"Choose account"}</option>
        {options.map(a=><option value={a.id} key={a.id}>{a.account_name}</option>)}</select></label>:
        <p>{bn?"এই ISP-র সক্রিয় সাধারণ হিসাব প্রয়োজন।":"An active ISP-wide finance account is required."}</p>}
    </div>}
    {cancelling&&<p>{bn?"মূল এন্ট্রি ও বাতিলের কারণ সংরক্ষিত থাকবে।":"The original entry and cancellation reason will be retained."}</p>}
    {(cancelling||needsAccount)&&<label>{bn?"কারণ":t("Reason")}<textarea id="payment-reject-reason" rows={3} maxLength={500} required value={rejectReason} onChange={e=>setRejectReason(e.target.value)}/></label>}
    {bulkNotice&&<p role="alert">{bulkNotice}</p>}
    <footer><button type="button" disabled={bulkBusy} onClick={()=>setReview(null)}>{t("Close")}</button>
      <button type="submit" data-decision={review} disabled={bulkBusy||invalidReview}>
        {bulkBusy?"…":cancelling?(bn?"বাতিল নিশ্চিত করুন":"Confirm cancellation"):review==="edit"?t("Save"):t("Confirm Approval")}</button></footer>
   </form>
 </dialog>}
 </>}
 {linked&&<div className="linked-collection"><div className="customer-dialog receive-card">
    <div className="modal-head"><h1>{t("Bill Receive")}</h1><Link to="/billing/collections">{t("Daily Bill Collection")} ↗</Link></div>
    <strong>{linked.name} · {linked.client_code}</strong>
    <p><Link to={"/customers/"+linked.id+"?tab=payments"}>{t("Payment history")} ↗</Link></p>
    {data.canCreate&&<button type="button" onClick={e=>{opener.current=e.currentTarget;setCollect({customerId:Number(linked.id),customerName:linked.name,customerCode:linked.client_code,phone:linked.phone,
      period:data.entry_period||undefined,status:"unpaid",allowed:true,canViewPayments:true});}}>{t("Receive Bill")}</button>}
  </div></div>}
 {customerModal&&<div className="customer-modal" role="dialog" aria-modal="true" aria-label={t("Select customer for Receive Bill")}
   onClick={e=>{if(e.target===e.currentTarget)closePicker();}} onKeyDown={e=>{if(e.key==="Escape")closePicker();}}>
   <div className="customer-dialog receive-card"><div className="modal-head"><h2>{t("Select customer for Receive Bill")}</h2>
     <button type="button" onClick={closePicker} aria-label={t("Close")}>✕</button></div>
    <label>{t("Search Customer")}<input autoFocus value={customerQuery} onChange={e=>{setCustomerResults([]);setCustomerQuery(e.target.value);}}
      placeholder={t("Enter Customer Code / Name / Mobile")} /></label>
    {customerLoading&&<p className="muted">{t("Searching customers…")}</p>}
    {!customerLoading&&customerQuery.trim().length>=2&&customerResults.length===0&&<p className="muted">{t("No customer found. Try another code, name or mobile.")}</p>}
    {customerQuery.trim().length>=2&&customerResults.map(customer=><button data-collection-customer-result="" type="button" className="customer-result"
      key={customer.id} onClick={()=>openCollection(customer)}><strong>{customer.username||customer.name} ({customer.client_code||"—"})</strong><span>{customer.name} · {customer.phone||"—"}</span></button>)}
   </div>
 </div>}
 {collect&&data.canCreate&&<QuickCollectDialog key={collect.customerId+":"+(collect.period||"all")} {...collect}
    onClose={closeCollection} onSubmitted={()=>{setSubmittedClient(collect.customerId);publishCustomerUpdate(collect.customerId,"payment");void revalidator.revalidate();}} />}
 </main>;
}
