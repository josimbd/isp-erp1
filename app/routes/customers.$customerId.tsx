import {displayBdt,displayCalendarDate,displayMobile} from "../lib/display-format";
import {saleScope,clientSales} from "../lib/pos-sales.server";
import type { CollectorTelemetryEnv } from "../lib/collector-telemetry.server";
import {useRef} from "react";
import {featureEnabled} from "../lib/enterprise-controls.server";
import { BillReceiveButton } from "../components/BillReceiveButton";
import {attachEntryValues,entryValueTable} from "../lib/customer-entry-storage";
import {readEntryLayout} from "../lib/customer-entry.server";
import { ConnectionDuration } from "../components/connection-duration";
import { CustomerBillsPanel } from "../components/CustomerBillsPanel";
import { CustomerConnectionControl } from "../components/customer-connection-control";
import "../styles/client-premium.css";
import { useUiLanguage } from "../lib/use-ui-language";
import { useEffect } from "react";
import { Link, useLoaderData, useNavigation, useRevalidator, useSearchParams } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { decryptNid, maskNid } from "../lib/nid-encryption.server";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import {installationTenant} from "../lib/installation-identity.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { getLatestNidBackDocument } from "../lib/customer-documents.server";
import { buildTrafficSeries, parseTrafficTimestamp, trafficPointX } from "../lib/traffic-graph";
import { loadClientConnectionHistory, loadClientNetworkObservations } from "../lib/online-client-monitoring.server";
import { invoiceCustomerDue } from "../lib/invoice-editor.server";
import { receiptCancellationOptions } from "../lib/receive-cancel.server";
import { ReceiveCancel } from "../components/ReceiveCancel";
import { requirePrint } from "../lib/ui-settings.server";
import { paymentReviewAllowed } from "../lib/payment-review-scope.server";

// A retained PPPoE session is only historical until a fresh authenticated
// Router Agent observation confirms it. Never turn stale session/device rows
// into live online evidence merely because the old database status is active.
function freshCustomerObservation(value: unknown): boolean {
 if(!value) return false;
 const source=String(value).trim().replace(" ","T");
 const parsed=Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/i.test(source)?source:source+"Z");
 const age=Date.now()-parsed;
 return Number.isFinite(age)&&age>=-60000&&age<=5*60000;
}

export async function loader({ context, params, request }: LoaderFunctionArgs) {
 const id=Number(params.customerId);
 if(!Number.isSafeInteger(id)||id<=0) throw new Response("Customer not found",{status:404});
 const env=context.cloudflare.env as Env & CollectorTelemetryEnv & { NID_ENCRYPTION_KEY?: string };
 // Authenticate before querying any private customer data, including optional history.
 const staff=await getStaffSession(env as AuthEnv,request);
 if(!staff) throw new Response("Authentication required",{status:401});
 if(!hasPermission(staff,"customers.view")) throw new Response("Customer view permission required",{status:403});
 const db=env.DB;
 const canViewInvoices=hasPermission(staff,"billing.view"),canViewPayments=hasPermission(staff,"payments.view");
 if(staff.role!=="admin"&&staff.role!=="super_admin"){
  const scoped=await db.prepare(`SELECT c.id FROM customers c WHERE c.id=? AND ${STAFF_CUSTOMER_SCOPE_SQL}`).bind(id,staff.staffId).first();
  if(!scoped)throw new Response("Customer not found",{status:404});
 }
 const url=new URL(request.url);
 const validDate=(value:string|null)=>value&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&!Number.isNaN(Date.parse(value))?value:null;
 const from=validDate(url.searchParams.get("from"));
 const to=validDate(url.searchParams.get("to"));
 const rangeValid=!from||!to||from<=to;
 // Preserve selected history dates in the URL while the overview always reads current totals.
 const usageFrom=url.searchParams.get("tab")==="monitoring"?null:from;
 const usageTo=url.searchParams.get("tab")==="monitoring"?null:to;

 // Keep the core profile accessible even if optional package/location tables lag a migration.
 let customer:any;
 try {
  customer=await db.prepare(`
 SELECT bstatus.name AS configured_billing_label,bstatus.description AS configured_billing_details,c.*,CASE WHEN p.display_on_profile=1 THEN p.name END AS package_name,CASE WHEN p.display_on_profile=1 THEN p.speed_mbps END AS speed_mbps,p.mikrotik_router_id AS package_mikrotik_router_id,b.name AS box_name,sz.name AS sub_zone_name,z.name AS zone_name
 FROM customers c LEFT JOIN packages p ON p.id=c.package_id
 LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box'
 LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone'
 LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' LEFT JOIN config_options bstatus ON bstatus.category='billing-status' AND bstatus.status='active' AND lower(coalesce(nullif(bstatus.code,''),bstatus.name))=lower(c.billing_status) WHERE c.id=?`).bind(id).first<any>();
 } catch (error) {
  console.error("Customer profile enriched lookup failed; retrying without optional location joins",error);
  try {
   customer=await db.prepare("SELECT c.*,CASE WHEN p.display_on_profile=1 THEN p.name END AS package_name,CASE WHEN p.display_on_profile=1 THEN p.speed_mbps END AS speed_mbps,p.mikrotik_router_id AS package_mikrotik_router_id FROM customers c LEFT JOIN packages p ON p.id=c.package_id WHERE c.id=?").bind(id).first<any>();
  } catch {
   customer=await db.prepare("SELECT * FROM customers WHERE id=?").bind(id).first<any>();
  }
 }
 if(!customer) throw new Response("Customer not found",{status:404});
 await attachEntryValues(db,customer);
 customer.connection_status="unknown";
 customer.connection_checked_at=null;
 customer.connection_session_id=null;
 try {
  let state:any;
  try {
   state=await db.prepare("SELECT connection_status,online_since,offline_since,last_checked_at,last_session_id FROM customer_connection_state WHERE customer_id=?").bind(id).first<any>();
  } catch (error) {
   const message=String(error instanceof Error?error.message:error).toLowerCase();
   if(!(/no such column|has no column named/.test(message)&&message.includes("online_since")))throw error;
   // A legacy D1 can still provide verified live status without a duration.
   state=await db.prepare("SELECT connection_status,NULL AS online_since,offline_since,last_checked_at,last_session_id FROM customer_connection_state WHERE customer_id=?").bind(id).first<any>();
  }
  if(state){
   customer.connection_status=freshCustomerObservation(state.last_checked_at)&&["online","offline"].includes(String(state.connection_status||"").toLowerCase())?String(state.connection_status).toLowerCase():"unknown";
   customer.connection_checked_at=state.last_checked_at||null;
   customer.connection_session_id=state.last_session_id||null;
   customer.online_since=state.online_since;
   customer.offline_since=state.offline_since;
  }
 } catch(error){ console.error("Optional connection duration lookup unavailable",error); }
 customer.connection_history=(await loadClientConnectionHistory(db,[id],{staffId:staff.staffId,allBranches:staff.role==="admin"||staff.role==="super_admin"},Date.now(),env)).get(id);
 let canViewNid=hasPermission(staff,"customers.nid.view");
 if(canViewNid && (customer.nid_number_ciphertext || customer.nid_number)){
  try {
   await db.prepare("INSERT INTO customer_nid_staff_access_logs(customer_id,staff_id,access_type) VALUES(?,?,'staff_view')").bind(id,staff!.staffId).run();
  } catch (error) {
   // Fail closed: an unavailable audit table must not reveal sensitive NID data
   // or prevent the rest of the customer profile from rendering.
   console.error("Customer NID access audit unavailable; NID reveal denied",error);
   canViewNid=false;
  }
 }
 if(customer.nid_number_ciphertext){
  try {
   const decrypted=await decryptNid(String(customer.nid_number_ciphertext),env.NID_ENCRYPTION_KEY);
   customer.nid_number=canViewNid?decrypted:maskNid(decrypted);
  } catch { customer.nid_number="[Encrypted NID unavailable]"; }
 } else if(customer.nid_number&&!canViewNid) { customer.nid_number=maskNid(String(customer.nid_number)); }
 delete customer.nid_number_ciphertext;
 delete customer.pppoe_secret_ciphertext;
 delete customer.connected_by_staff_ids;
 delete customer.assigned_to_staff_ids;
 // Discount rule metadata (especially the private note) is only projected by the authorized Edit loader.
 for(const key of ["discount_type","discount_value","discount_note","vat_enabled"])delete customer[key];
 if(!canViewInvoices&&!canViewPayments){for(const key of ["monthly_bill","balance","advance","due","received"])delete customer[key];}
 let nidBackAvailable=false;
 let nidBackUnavailable=false;
 if(canViewNid){
  try { nidBackAvailable=Boolean(await getLatestNidBackDocument(db,id)); }
  catch { nidBackUnavailable=true; }
 }
 // Secondary customer tabs must never prevent the core profile from opening.
 // Missing optional tables/columns are logged and shown as empty sections until migrated.
 const safeRows = async (label:string, query:any) => {
  try {
   const result=await query;
   return Array.isArray(result?.results)?result.results:[];
  } catch (error) {
   console.error(`Customer profile optional query failed [${label}]`,error);
   return [];
  }
 };
 const [invoiceBalance,payments,tickets,legacyUsage,legacySessions,agentUsage,agentSessions,audit,messages,devices,deviceHistory]=await Promise.all([
 canViewInvoices?invoiceCustomerDue(db,staff,id).catch(error=>{console.error("Customer invoice balance unavailable",error);return null;}):Promise.resolve(null),
 canViewPayments?safeRows("payments",db.prepare("SELECT p.id,p.invoice_id,(p.amount+p.advance_amount) AS amount,p.advance_amount,p.payment_method,p.transaction_id,p.reference,p.payment_date,p.created_at,p.payment_status,p.entry_by,p.received_by,p.approved_by,p.approved_at,p.notes,p.discount_amount,eb.name AS entry_by_name,rb.name AS received_by_name,ab.name AS approved_by_name FROM payments p LEFT JOIN staff eb ON eb.id=p.entry_by LEFT JOIN staff rb ON rb.id=p.received_by LEFT JOIN staff ab ON ab.id=p.approved_by WHERE p.customer_id=? AND (? IS NULL OR date(p.payment_date)>=?) AND (? IS NULL OR date(p.payment_date)<=?) ORDER BY p.payment_date DESC,p.id DESC LIMIT 500").bind(id,from,from,to,to).all()):Promise.resolve([]),
 safeRows("tickets",db.prepare("SELECT id,ticket_number,subject,priority,status,created_at,updated_at FROM tickets WHERE customer_id=? AND (? IS NULL OR date(created_at)>=?) AND (? IS NULL OR date(created_at)<=?) ORDER BY id DESC LIMIT 500").bind(id,from,from,to,to).all()),
 env.COLLECTOR_TELEMETRY_MODE?Promise.resolve([]):safeRows("legacyUsage",db.prepare("SELECT date,download_bytes,upload_bytes,total_bytes,peak_download_mbps,online_hours,ip_address FROM bandwidth_usage WHERE customer_id=? AND (? IS NULL OR date>=?) AND (? IS NULL OR date<=?) ORDER BY date DESC LIMIT 500").bind(id,usageFrom,usageFrom,usageTo,usageTo).all()),
 env.COLLECTOR_TELEMETRY_MODE?Promise.resolve([]):safeRows("legacySessions",db.prepare("SELECT session_start,session_end,duration_sec,download_bytes,upload_bytes,ip_address,status FROM bandwidth_sessions WHERE customer_id=? AND (? IS NULL OR date(session_start)>=?) AND (? IS NULL OR date(session_start)<=?) ORDER BY session_start DESC LIMIT 500").bind(id,usageFrom,usageFrom,usageTo,usageTo).all()),
 env.COLLECTOR_TELEMETRY_MODE?Promise.resolve([]):safeRows("agentUsage",db.prepare(`WITH ordered AS (
  SELECT id,router_id,session_id,date(sampled_at) AS usage_date,sampled_at,remote_ip,
    download_bytes_total,upload_bytes_total,download_bytes_delta,upload_bytes_delta,
    LAG(sampled_at) OVER(PARTITION BY router_id,session_id ORDER BY sampled_at,id) AS previous_sampled_at,
    LAG(download_bytes_total) OVER(PARTITION BY router_id,session_id ORDER BY sampled_at,id) AS previous_download_bytes_total
  FROM network_pppoe_usage_samples
  WHERE customer_id=? AND (? IS NULL OR date(sampled_at)>=?) AND (? IS NULL OR date(sampled_at)<=?)
), ranked AS (
  SELECT *,ROW_NUMBER() OVER(PARTITION BY usage_date ORDER BY sampled_at DESC,id DESC) AS ip_rank FROM ordered
), daily AS (
  SELECT usage_date,SUM(MAX(0,download_bytes_delta)) AS download_bytes,
    SUM(MAX(0,upload_bytes_delta)) AS upload_bytes,
    MAX(CASE WHEN previous_sampled_at IS NOT NULL
      AND (julianday(sampled_at)-julianday(previous_sampled_at))*86400.0 BETWEEN 1 AND 180
      THEN MAX(0,download_bytes_total-previous_download_bytes_total)*8.0/
        ((julianday(sampled_at)-julianday(previous_sampled_at))*86400.0*1000000.0) END) AS peak_download_mbps,
    MAX(CASE WHEN ip_rank=1 THEN remote_ip END) AS ip_address
  FROM ranked GROUP BY usage_date
)
SELECT daily.usage_date AS date,daily.download_bytes,daily.upload_bytes,
  daily.download_bytes+daily.upload_bytes AS total_bytes,daily.peak_download_mbps,
  (SELECT ROUND(SUM(MAX(0,(julianday(
      CASE WHEN s.ended_at IS NULL OR s.ended_at>datetime(daily.usage_date,'+1 day')
        THEN datetime(daily.usage_date,'+1 day') ELSE s.ended_at END)
    - julianday(CASE WHEN s.started_at<datetime(daily.usage_date)
        THEN datetime(daily.usage_date) ELSE s.started_at END))*86400.0))/3600.0,2)
   FROM network_pppoe_sessions s
   WHERE s.customer_id=? AND s.started_at<datetime(daily.usage_date,'+1 day')
     AND COALESCE(s.ended_at,datetime('now'))>datetime(daily.usage_date)) AS online_hours,
  daily.ip_address
FROM daily ORDER BY daily.usage_date DESC LIMIT 500`).bind(id,usageFrom,usageFrom,usageTo,usageTo,id).all()),
 env.COLLECTOR_TELEMETRY_MODE?Promise.resolve([]):safeRows("agentSessions",db.prepare("SELECT id,pppoe_username,caller_id,started_at AS session_start,ended_at AS session_end,duration_seconds AS duration_sec,download_bytes,upload_bytes,remote_ip AS ip_address,last_seen_at,updated_at,status FROM network_pppoe_sessions WHERE customer_id=? AND (? IS NULL OR date(started_at)>=?) AND (? IS NULL OR date(started_at)<=?) ORDER BY started_at DESC LIMIT 500").bind(id,usageFrom,usageFrom,usageTo,usageTo).all()),
 safeRows("audit",db.prepare("SELECT a.id,a.action,a.changes_json,a.created_at,s.name AS created_by_name FROM customer_audit_logs a LEFT JOIN staff s ON s.id=CAST(json_extract(a.changes_json,'$.created_by_staff_id') AS INTEGER) WHERE a.customer_id=? AND (? IS NULL OR date(a.created_at)>=?) AND (? IS NULL OR date(a.created_at)<=?) ORDER BY a.created_at DESC,a.id DESC LIMIT 500").bind(id,from,from,to,to).all()),
 canViewInvoices?safeRows("messages",db.prepare("SELECT n.id,n.channel,n.recipient,n.status,n.detail,n.created_at,i.invoice_number FROM invoice_notifications n JOIN invoices i ON i.id=n.invoice_id WHERE i.customer_id=? AND (? IS NULL OR date(n.created_at)>=?) AND (? IS NULL OR date(n.created_at)<=?) ORDER BY n.created_at DESC,n.id DESC LIMIT 500").bind(id,from,from,to,to).all()):Promise.resolve([]),
 safeRows("devices",db.prepare("SELECT id,customer_id,device_type,ownership,mac_address,ip_address,hostname,brand,model,serial_number,firmware_version,pppoe_username,router_id,olt_name,pon_port,connection_source,status,last_seen_at,notes,created_at,updated_at FROM customer_network_devices WHERE customer_id=? AND status!='retired' ORDER BY CASE status WHEN 'online' THEN 0 WHEN 'offline' THEN 1 ELSE 2 END,last_seen_at DESC,id DESC").bind(id).all()),
 safeRows("deviceHistory",(async()=>{
  // Optional history is scoped to the authenticated installation and the
  // customer already authorized above. Missing history is not invented.
  const tenant=await installationTenant(env as AuthEnv);
  const exists=await db.prepare("SELECT 1 FROM sqlite_schema WHERE name='customer_connected_device_history' AND type='table'").first();
  if(!exists)return {results:[]};
  return db.prepare("SELECT h.id,h.event_type,h.old_mac_address,h.new_mac_address,h.source,h.created_at FROM customer_connected_device_history h JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=h.tenant_id WHERE h.tenant_id=? AND h.customer_id=? ORDER BY h.created_at DESC,h.id DESC LIMIT 100").bind(tenant,id).all();
 })())
 ]);
 // Current ledger totals also refresh when an issued bill is edited in another tab.
 // A missing or restricted ledger is unknown, never a fabricated zero balance.
 customer.balance=invoiceBalance;
 const historySelected=canViewPayments&&url.searchParams.get("tab")==="payments";
 const [cancelOptions,canPrintReceipt]=historySelected?await Promise.all([
   invoiceBalance==null?Promise.resolve({}):receiptCancellationOptions(env as AuthEnv,staff,id,from,to,payments).catch(()=>({})),
   Promise.all([requirePrint(db,staff,"receipt"),paymentReviewAllowed(db,id,staff)]).then(([,allowed])=>allowed).catch(()=>false)
 ]):[{},false] as const;
 // Read-only source diagnostics: router heartbeat, session verification and
 // accounting are independent signals. Do not invent client connectivity from
 // a healthy router or enable disabled collectors without admin consent.
 const monitoringSources:any={
   routerName:null,routerAgentLastSeen:null,routerAgentVersion:null,
   telemetryLinked:false,telemetryLastSeen:null,accountingState:"Not configured",
   lastUsageSample:null,
 };
 const sourceRouterId=Number(customer.mikrotik_router_id||customer.package_mikrotik_router_id||0);
 if(Number.isSafeInteger(sourceRouterId)&&sourceRouterId>0){
  try {
   const router=await db.prepare("SELECT r.name,t.last_seen_at AS agent_last_seen_at,t.agent_version FROM erp_mikrotik_routers r LEFT JOIN mikrotik_router_agent_tokens t ON t.router_id=r.id WHERE r.id=?").bind(sourceRouterId).first<any>();
   if(router){
    monitoringSources.routerName=String(router.name||"Router #"+sourceRouterId);
    monitoringSources.routerAgentLastSeen=router.agent_last_seen_at||null;
    monitoringSources.routerAgentVersion=router.agent_version||null;
   }
  }catch(error){console.error("Customer Monitoring router diagnostic unavailable",error);}
  try {
   const source=await db.prepare("SELECT n.id,n.last_seen_at AS last_seen_at,s.accounting_enabled,s.session_enabled,s.usage_enabled FROM network_ingest_routers n LEFT JOIN btrc_accounting_router_settings s ON s.router_id=n.id WHERE n.mikrotik_router_id=? AND n.is_active=1 ORDER BY n.id ASC LIMIT 2").bind(sourceRouterId).all<any>();
   const rows=source.results||[];
   if(rows.length===1){
    monitoringSources.telemetryLinked=true;
    monitoringSources.telemetryLastSeen=rows[0].last_seen_at||null;
    monitoringSources.accountingState=Number(rows[0].accounting_enabled)===1&&
      (Number(rows[0].session_enabled)===1||Number(rows[0].usage_enabled)===1)?"Enabled":"Disabled or not configured";
   } else if(rows.length>1) monitoringSources.accountingState="Multiple active router mappings — review required";
  }catch(error){monitoringSources.accountingState="Configuration unavailable";console.error("Customer Monitoring accounting diagnostic unavailable",error);}
 }
 try {
  const sample=await db.prepare("SELECT MAX(sampled_at) AS last_sample FROM network_pppoe_usage_samples WHERE customer_id=?").bind(id).first<any>();
  monitoringSources.lastUsageSample=sample?.last_sample||null;
 }catch(error){console.error("Customer Monitoring usage freshness diagnostic unavailable",error);}
 // Merge legacy billing telemetry with Router Agent records by date/session; Router Agent values win only when they represent the same period.
 const collectorUsage=env.COLLECTOR_TELEMETRY_MODE
   ? await safeRows("collectorUsage",import("../lib/collector-telemetry.server")
       .then(({readCollectorUsage})=>readCollectorUsage(env,id,90))
       .then(rows=>({results:rows.filter(row=>(!usageFrom||row.date>=usageFrom)&&(!usageTo||row.date<=usageTo))})))
   : [];
 const usageByDate=new Map<string,any>();
 for(const row of legacyUsage) usageByDate.set(String(row.date),row);
 for(const row of agentUsage) usageByDate.set(String(row.date),row);
 for(const row of collectorUsage) usageByDate.set(String(row.date),row);
 const usage=[...usageByDate.values()].sort((a:any,b:any)=>String(b.date).localeCompare(String(a.date))).slice(0,500);
 const localHistory=env.COLLECTOR_TELEMETRY_MODE?await import("../lib/collector-telemetry.server")
   .then(({readCollectorCustomerHistory})=>readCollectorCustomerHistory(env,id,usageFrom?usageFrom+"T00:00:00+06:00":"",
     usageTo?new Date(Date.parse(usageTo+"T00:00:00+06:00")+86400000).toISOString():""))
   .catch(error=>{console.error("Collector customer history unavailable",error);return {traffic:[],sessions:[]};}):null;
 const liveTrafficSamples=localHistory?.traffic??await safeRows("liveTrafficSamples",db.prepare(`WITH recent AS (
 SELECT id,router_id,session_id,sampled_at,download_bytes_total,upload_bytes_total
 FROM network_pppoe_usage_samples WHERE customer_id=? ORDER BY sampled_at DESC,id DESC LIMIT 120
 ), deltas AS (
 SELECT router_id,session_id,sampled_at,download_bytes_total,upload_bytes_total,
 LAG(sampled_at) OVER(PARTITION BY router_id,session_id ORDER BY sampled_at,id) AS prev_at,
 LAG(download_bytes_total) OVER(PARTITION BY router_id,session_id ORDER BY sampled_at,id) AS prev_down,
 LAG(upload_bytes_total) OVER(PARTITION BY router_id,session_id ORDER BY sampled_at,id) AS prev_up
 FROM recent
 )
 SELECT router_id,session_id,sampled_at,prev_at,download_bytes_total,upload_bytes_total,
 CASE WHEN (julianday(sampled_at)-julianday(prev_at))*86400 BETWEEN 1 AND 180 AND download_bytes_total>=prev_down THEN (download_bytes_total-prev_down)*8.0/((julianday(sampled_at)-julianday(prev_at))*86400) END AS download_bps,
 CASE WHEN (julianday(sampled_at)-julianday(prev_at))*86400 BETWEEN 1 AND 180 AND upload_bytes_total>=prev_up THEN (upload_bytes_total-prev_up)*8.0/((julianday(sampled_at)-julianday(prev_at))*86400) END AS upload_bps
 FROM deltas ORDER BY sampled_at DESC LIMIT 60`).bind(id).all());
 // The shared roster reader verifies router, subscriber identity and freshness.
 // Keep an assigned address and an old session address out of the live IP field.
 const networkObservation=["monitoring","usage","devices"].includes(url.searchParams.get("tab")||"")
  ? (await loadClientNetworkObservations(db,[id],{staffId:staff.staffId,allBranches:staff.role==="admin"||staff.role==="super_admin"},false)).observations.get(id)||null
  : null;
 const sessionsByKey=new Map<string,any>();
 for(const row of legacySessions) sessionsByKey.set(String(row.session_start)+"|"+String(row.ip_address||""),row);
 for(const row of agentSessions) sessionsByKey.set(String(row.session_start)+"|"+String(row.ip_address||""),row);
 for(const row of localHistory?.sessions??[]) sessionsByKey.set(JSON.stringify([row.router_id,row.session_id,row.session_start]),row);
 const sessions=[...sessionsByKey.values()].sort((a:any,b:any)=>String(b.session_start).localeCompare(String(a.session_start))).slice(0,500);
 // Use the authenticated PPPoE caller MAC as a connected endpoint when no richer inventory record exists.
 const knownDeviceMacs=new Set(devices.map((device:any)=>String(device.mac_address||"").replace(/[^0-9a-f]/gi,"").toUpperCase()).filter(Boolean));
 for(const session of sessions){
  const mac=String(session.caller_id||"").trim();
  const normalizedMac=mac.replace(/[^0-9a-f]/gi,"").toUpperCase();
  if(String(session.status||"").toLowerCase()!=="active"||!normalizedMac||knownDeviceMacs.has(normalizedMac))continue;
  knownDeviceMacs.add(normalizedMac);
  const sessionFresh=freshCustomerObservation(session.last_seen_at)&&customer.connection_status==="online";
  devices.push({id:"pppoe-session-"+String(session.id||normalizedMac),customer_id:id,device_type:"PPPoE endpoint",ownership:"unknown",mac_address:mac,ip_address:session.ip_address||null,hostname:"PPPoE endpoint · "+String(session.pppoe_username||customer.username||""),brand:null,model:null,serial_number:null,firmware_version:null,pppoe_username:session.pppoe_username||customer.username||null,router_id:session.router_id||null,olt_name:null,pon_port:null,connection_source:"MikroTik PPPoE session",status:sessionFresh?"online":"stale / unverified",last_seen_at:session.last_seen_at||session.updated_at||session.session_start,notes:null,created_at:session.session_start,updated_at:session.last_seen_at||session.updated_at||session.session_start});
 }
 // The intended ERP profile is not proof that the RouterOS PPP secret applied
 // it. Show the latest acknowledged value and any profile warning separately.
 const routerAgentState = await db.prepare("SELECT profile_name,service_enabled,last_checked_at FROM customer_mikrotik_agent_state WHERE customer_id=?")
   .bind(id).first<any>().catch(() => null);
 const lastPppoeCommand = await db.prepare("SELECT status,last_error,completed_at FROM mikrotik_agent_commands WHERE customer_id=? ORDER BY id DESC LIMIT 1")
   .bind(id).first<any>().catch(() => null);
 const inventoryDevices=url.searchParams.get("tab")==="devices"
   ?await import("../lib/inventory-stock-operations.server").then(m=>m.customerInventoryDevices(env as AuthEnv,staff,id)).catch(()=>null):null;
 const customData:Record<string,string>=JSON.parse(customer.custom_form_data||"{}");
 const extraRows=Object.keys(customData).length?(await readEntryLayout(db)).fields.filter(f=>f.kind!=="standard" && customData[f.id]!==undefined).map(f=>[f.label,customData[f.id]] as [string,string]):[];
 const salesScope=canViewInvoices&&canViewPayments?await saleScope(env as AuthEnv,staff,{profile:true}).catch(()=>null):null;
 const salesPage=Number(url.searchParams.get("sales_page"));
 const sales=salesScope&&url.searchParams.get("tab")==="sales"&&rangeValid
   ?await clientSales(db,salesScope,id,from,to,Number.isSafeInteger(salesPage)&&salesPage>0&&salesPage<=Number.MAX_SAFE_INTEGER/25?salesPage:1).catch(()=>null):null;
 return {sales,canSell:!!salesScope,cancelOptions:cancelOptions as Record<string,string>,canPrintReceipt,showTimeline:await featureEnabled(env as AuthEnv,"client_timeline"),canReceivePayment:Boolean(staff&&hasPermission(staff,"payments.view")&&hasPermission(staff,"payments.create")),canViewInvoices,canViewPayments,extraRows,customer,payments,tickets,usage,liveTrafficSamples,networkObservation,sessions,audit,messages,devices,deviceHistory,inventoryDevices,monitoringSources,routerAgentState,lastPppoeCommand,from,to,rangeValid,nidBackAvailable,nidBackUnavailable,canViewSensitiveDocuments:canViewNid,canToggle: Boolean(staff && (staff.role === "admin" || staff.role === "super_admin" || hasPermission(staff,"customers.update"))), canInternet: Boolean(staff && hasPermission(staff,"customers.update") && hasPermission(staff,"network.mikrotik.manage"))};
}
const money=(v:any)=>v==null||v===""?"—":displayBdt(v);
const date=(v:unknown)=>displayCalendarDate(v,true);
function monitoringDate(value:unknown,compact=false):string {
 // A billing/usage calendar date is not a UTC timestamp and must not shift days.
 if(typeof value==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(value))return displayCalendarDate(value);
 const time=parseTrafficTimestamp(value);
 if(!Number.isFinite(time))return "—";
 return new Date(time).toLocaleString("en-GB",{
  timeZone:"Asia/Dhaka",hour12:false,day:"2-digit",month:"short",year:compact?undefined:"numeric",
  hour:"2-digit",minute:"2-digit",second:"2-digit",
 })+(compact?"":" (Asia/Dhaka)");
}
const safeChanges=(value:any)=>{try{const parsed=JSON.parse(String(value||"{}"));return parsed&&typeof parsed==="object"&&!Array.isArray(parsed)?parsed:{}}catch{return {}};};
// Historical audit entries may contain either {from,to} objects or legacy scalar values.
const auditValue=(value:any,side:"from"|"to")=>{const selected=value!==null&&typeof value==="object"&&!Array.isArray(value)?value[side]:side==="to"?value:undefined;return selected===null||selected===undefined||typeof selected==="string"||typeof selected==="number"||typeof selected==="boolean"?selected:undefined;};
const bytes=(v:any)=>{let n=Number(v||0);if(n<1024)return n+" B";const u=["KB","MB","GB","TB"];let i=0;n/=1024;while(n>=1024&&i<3){n/=1024;i++;}return n.toFixed(2)+" "+u[i];};
const formatDuration=(value:any)=>{let seconds=Math.max(0,Math.floor(Number(value)||0));const days=Math.floor(seconds/86400),hours=Math.floor(seconds%86400/3600),minutes=Math.floor(seconds%3600/60);seconds%=60;if(days)return `${days}d ${hours}h ${minutes}m`;if(hours)return `${hours}h ${minutes}m`;if(minutes)return `${minutes}m ${seconds}s`;return `${seconds}s`;};
const th:any={padding:10,background:"#24465e",color:"#fff",fontSize:11,textAlign:"left",whiteSpace:"nowrap"};
const td:any={padding:10,borderBottom:"1px solid #edf1f5",fontSize:12,verticalAlign:"top"};
function Info({items}:any){const {t}=useUiLanguage();return <div className="cp-info">{items.map(([k,v]:any)=><div key={k}><small>{t(String(k))}</small><b>{v==null||v===""?"—":String(v)}</b></div>)}</div>}
function profileStatus(value:any,t:(source:string)=>string){if(typeof value!=="string")return value;const normalized=value.trim().toLowerCase();return ["active","inactive","pending","paid","unpaid","overdue","online","offline","unknown","completed","failed","cancelled","canceled","partial","disabled","enabled","closed","open","stale","resolved"].includes(normalized)?t(normalized):value}
function Table({headers,rows,empty}:any){const {t}=useUiLanguage();
 if(!rows.length)return <p role="status" style={{margin:"8px 0",padding:10,minWidth:0,maxWidth:"100%",boxSizing:"border-box",whiteSpace:"normal",overflowWrap:"anywhere",fontSize:13,lineHeight:1.5,color:"var(--jos-muted, #64748b)"}}>{t(empty||"No records found.")}</p>;
 return <div style={{overflowX:"auto"}}><table style={{width:"100%",minWidth:600,borderCollapse:"collapse"}}><thead><tr>{headers.map((x:string)=><th key={x} style={th}>{t(x)}</th>)}</tr></thead><tbody>{rows.map((r:any)=><tr key={r.id}>{r.cells.map((v:any,i:number)=><td key={i} style={td}>{v==null?"—":headers[i]==="Status"||headers[i]==="Connection Status"?profileStatus(v,t):v}</td>)}</tr>)}</tbody></table></div>;
}
type CustomerTrafficSample={sampled_at:string;prev_at?:string|null;router_id?:number|null;session_id?:string|null;download_bps:number|null;upload_bps:number|null;download_bytes_total?:number|null;upload_bytes_total?:number|null};
type CustomerTrafficState={connection_status?:string;connection_checked_at?:string|null;connection_session_id?:string|null;online_since?:string|null;offline_since?:string|null};

function CustomerTrafficGraph({samples,customer}:{samples:CustomerTrafficSample[];customer:CustomerTrafficState}){
 const {t}=useUiLanguage();
 const series=buildTrafficSeries(samples,{
  timestamp:p=>p.sampled_at,rx:p=>p.download_bps,tx:p=>p.upload_bps,
  identity:p=>JSON.stringify([p.router_id??null,p.session_id??null]),
  maxGapMs:180000,
  adjacent:(previous,current)=>parseTrafficTimestamp(current.prev_at)===parseTrafficTimestamp(previous.sampled_at),
 });
 const status=freshCustomerObservation(customer.connection_checked_at)&&["online","offline"].includes(customer.connection_status||"")?customer.connection_status!:"unknown";
 const latest=series.observations[series.observations.length-1];
 const sessionStart=parseTrafficTimestamp(customer.online_since);
 // A reset/first sample must supersede an older valid rate, including after a reconnect.
 const sessionId=customer.connection_session_id;
 const currentSession=latest&&(!sessionId||sessionId===latest.sample.session_id)&&(Number.isFinite(sessionStart)?parseTrafficTimestamp(latest.sample.prev_at)>=sessionStart:Boolean(sessionId));
 const trafficFresh=status==="online"&&latest&&latest.rx!==null&&latest.tx!==null&&freshCustomerObservation(latest.sample.sampled_at)&&currentSession;
 const high=Math.max(1,...series.points.flatMap(p=>[p.rx,p.tx]));
 const axisDivisor=high>=1e6?1e6:high>=1e3?1e3:1;
 const axisUnit=axisDivisor===1e6?"Mbps":axisDivisor===1e3?"Kbps":"bps";
 const rate=(value:number)=>value===0?"0.00 Mbps":value>=1e6?(value/1e6).toFixed(2)+" Mbps":value>=1e3?(value/1e3).toFixed(1)+" Kbps":Math.round(value)+" bps";
 const total=(value:unknown)=>trafficFresh&&value!==null&&value!==undefined&&Number.isSafeInteger(Number(value))&&Number(value)>=0?bytes(value):"—";
 const width=560,height=235,pad=48;
 const checkedAt=parseTrafficTimestamp(customer.connection_checked_at);
 const start=series.startTime??0;
 // Extend a confirmed offline chart to its check time without inventing zero-rate samples.
 const end=status==="offline"&&Number.isFinite(checkedAt)?Math.max(series.endTime??start,checkedAt):series.endTime??start;
 const x=(time:number)=>trafficPointX(time,start,end,width,pad);
 const y=(rate:number)=>175-rate/high*145;
 const line=(field:"rx"|"tx")=>series.points.map(p=>(p.segmentStart?"M":"L")+x(p.time).toFixed(2)+","+y(p[field]).toFixed(2)).join(" ");
 const stamp=(value:unknown)=>monitoringDate(value,true);
 const notice=status==="offline"?"Offline — the graph below shows recorded history. No current traffic rate is available.":status==="unknown"?"Current connection status is unverified. The graph below shows recorded history.":trafficFresh?"Recent measured traffic — gaps indicate missing samples or session changes.":"Online — waiting for consecutive samples from the current session.";
 return <div className="cp-traffic-card" data-erp-style="item:customer-traffic-graph" data-traffic-state={status}>
  <div className="cp-traffic-heading"><strong>{t("PPPoE Traffic Graph")}</strong><span className="cp-monitoring-badge" data-fresh={trafficFresh?"true":"false"}>{trafficFresh?t("Fresh"):t("Historical / stale")}</span></div>
  <div className="cp-traffic-rates">
   <div data-erp-style="item:customer-traffic-download"><small>↓ {t("Download")}</small><strong data-current-rate="download">{trafficFresh?rate(latest.rx!):"—"}</strong><span>{t("Session downloaded")}: {total(latest?.sample.download_bytes_total)}</span></div>
   <div data-erp-style="item:customer-traffic-upload"><small>↑ {t("Upload")}</small><strong data-current-rate="upload">{trafficFresh?rate(latest.tx!):"—"}</strong><span>{t("Session uploaded")}: {total(latest?.sample.upload_bytes_total)}</span></div>
  </div>
  <p className="cp-traffic-notice" data-erp-style="item:customer-traffic-notice">{t(notice)}</p>
  {series.points.length?<svg viewBox={"0 0 "+width+" "+height} role="img" aria-label={t("Recorded subscriber download and upload speeds")} className="cp-traffic-chart">
   {[0,0.5,1].map(fraction=><g key={fraction}><line x1={pad} y1={y(high*fraction)} x2={width-pad} y2={y(high*fraction)} stroke="var(--jos-line, #dfe5eb)"/><text x={3} y={y(high*fraction)+4} fill="var(--jos-muted, #64748b)" fontSize={14}>{(high*fraction/axisDivisor).toFixed(1)}</text></g>)}
   <text x={3} y={17} fill="var(--jos-muted, #64748b)" fontSize={14}>{axisUnit}</text>
   <path data-recorded-series="download" d={line("rx")} fill="none" stroke="var(--jos-cyan, #0098d2)" strokeWidth={2.5}/>
   <path data-recorded-series="upload" d={line("tx")} fill="none" stroke="var(--cp-traffic-upload, #8c258e)" strokeWidth={2.5}/>
   {series.points.map((p,index)=><g key={index}>
    <circle cx={x(p.time)} cy={y(p.rx)} r={2.5} fill="var(--jos-cyan, #0098d2)"><title>{t("Download")+" "+rate(p.rx)+" · "+stamp(p.time)}</title></circle>
    <circle cx={x(p.time)} cy={y(p.tx)} r={2.5} fill="var(--cp-traffic-upload, #8c258e)"><title>{t("Upload")+" "+rate(p.tx)+" · "+stamp(p.time)}</title></circle>
   </g>)}
   <text x={pad} y={height-12} fill="var(--jos-muted, #64748b)" fontSize={13}>{stamp(start)}</text>
   <text x={width-pad} y={height-12} textAnchor="end" fill="var(--jos-muted, #64748b)" fontSize={13}>{stamp(end)}</text>
  </svg>:<div className="cp-traffic-empty" role="status"><strong>{t("Waiting for traffic data")}</strong><span>{t("Waiting for consecutive PPPoE accounting samples.")}</span></div>}
  <div className="cp-traffic-legend"><span>● {t("Download")}</span><span>● {t("Upload")}</span><span>{series.points.length} {t("measured intervals")}</span></div>
  <div className="cp-traffic-timestamp"><span>{t("Latest PPPoE Usage Sample")}</span><strong>{latest?stamp(latest.time):t("No sample")}</strong></div>
  <details className="cp-traffic-details"><summary>{t("Measurement details")}</summary><p>{t("Last Verified Check")}: {stamp(customer.connection_checked_at)} (Asia/Dhaka)</p><p>{t("Gaps are not measured zero traffic. Recorded zero values remain visible.")}</p></details>
 </div>;
}

export default function CustomerProfile(){
   const { t, language } = useUiLanguage(), bn=language==="bn";
const timelineDialog=useRef<HTMLDialogElement>(null);
const {sales,canSell,cancelOptions,canPrintReceipt,showTimeline,canReceivePayment,canViewInvoices,canViewPayments,extraRows,customer:c,payments,tickets,usage,liveTrafficSamples,networkObservation,sessions,audit,messages,devices,deviceHistory,inventoryDevices,monitoringSources,routerAgentState,lastPppoeCommand,from,to,rangeValid,nidBackAvailable,nidBackUnavailable,canViewSensitiveDocuments,canInternet}=useLoaderData<typeof loader>();
 const revalidator=useRevalidator();
 const navigation=useNavigation();
 const [params,setParams]=useSearchParams();
 const tabs=[["service","Service Information"],["monitoring","Monitoring"],["network","Network & Product Information"],["personal","Personal Information"],["invoices","Generated & Updated Bill/Invoices"],["payments","Received Bill History"],["sales","Product & Service Sales Invoices"],["tickets","Complain History"],["remarks","Remarks History"],["messages","Message History"],["changelog","Customer Change Log"],["statuslog","Customer Enable/Disable Log"]].filter(([key])=>key!=="sales"||canSell).filter(([key])=>key!=="invoices"||canViewInvoices).filter(([key])=>key!=="payments"||canViewPayments);
 const monitoringTabs=[["monitoring","Overview / Live Traffic"],["usage","Usage & Sessions"],["devices","Connected Devices"]];
 const active=params.get("tab")||"service";
 const totals=sales?.rows[0];
 const salesUrl=(page:number)=>"?"+new URLSearchParams({...Object.fromEntries(params),tab:"sales",sales_page:String(page)});
 const monitoringActive=monitoringTabs.some(([key])=>key===active);
 useEffect(()=>{
   if(!monitoringActive)return;
   let stopped=false,inFlight=false;
   let timer:ReturnType<typeof window.setInterval>|undefined;
   const refresh=async()=>{
     if(stopped||document.visibilityState!=="visible"||revalidator.state!=="idle"||navigation.state!=="idle"||inFlight)return;
     inFlight=true;
     try{await revalidator.revalidate();}catch{/* React Router owns loader error presentation. */}
     finally{inFlight=false;}
   };
   const startTimer=()=>{timer=window.setInterval(()=>{void refresh();},30_000);};
   const visibilityChanged=()=>{
     if(timer!==undefined)window.clearInterval(timer);
     timer=undefined;
     if(!stopped&&document.visibilityState==="visible"){startTimer();void refresh();}
   };
   if(document.visibilityState==="visible")startTimer();
   document.addEventListener("visibilitychange",visibilityChanged);
   return()=>{stopped=true;if(timer!==undefined)window.clearInterval(timer);document.removeEventListener("visibilitychange",visibilityChanged);};
 },[active,monitoringActive,c.id,revalidator,navigation.state]);
 const setTab=(k:string)=>setParams(k==="service"?{}:{tab:k});
 const monitoringParams=(tab:string)=>{const next=new URLSearchParams(params);next.set("tab",tab);return next;};
 const info=(items:any)=><Info items={items}/>;
 const section=(name:string,body:any)=><section style={{marginBottom:18}}><h2 className="cp-bar">{t(name)}</h2>{body}</section>;
 const invoiceStatusFilter=params.get("invoice_status")||"all";
 const paymentRows=active==="payments"&&canViewPayments?payments.map((p:any)=>{
   const reversed=p.payment_status==="reversed", approved=p.payment_status==="completed"&&p.approved_at;
   const amount=(value:number)=>reversed?<><strong>{money(0)}</strong> <del>{money(value)}</del></>:money(value);
   const snapshot=cancelOptions[p.id];
   const status=reversed?<strong>{bn?"বাতিল":"Reversed"}</strong>
     :approved?<strong style={{color:"var(--jos-success,#168151)"}}>✓ {bn?"অনুমোদিত":"Approved"}</strong>
     :p.payment_status==="pending"?<strong style={{color:"var(--jos-due,#8b500e)"}}>{bn?"বিল এন্ট্রি হয়েছে · পেন্ডিং":"Bill entered · Pending"}</strong>
     :p.payment_status;
   return {id:p.id,cells:[
     <>{date(p.payment_date)}<br/><small>{t("Entry Time")} {date(p.created_at)}</small></>,
     p.received_by_name||t("Not recorded"),
     <div style={{maxWidth:180,whiteSpace:"normal",overflowWrap:"anywhere"}}>{p.payment_method} · {t("Invoice")} #{p.invoice_id}<br/>
       <small>{p.reference||p.transaction_id}{p.reference&&p.transaction_id&&<><br/>{p.transaction_id}</>}</small></div>,
     p.entry_by_name||t("Not recorded"),p.approved_by_name||t("Not recorded"),
     <div style={{maxWidth:190,whiteSpace:"normal",overflowWrap:"anywhere"}}>{p.notes||"—"}</div>,
     amount(p.discount_amount),amount(p.amount),amount(Number(p.amount)+Number(p.discount_amount)),
     status,
     <div style={{display:"flex",alignItems:"center",gap:8}}>
       {canPrintReceipt&&approved&&<a data-menu-key="profile-receipt-print" href={"/billing/payment-receipt?payment_id="+p.id} target="_blank" rel="noopener noreferrer">{t("Receipt")}</a>}
       {snapshot&&approved&&<ReceiveCancel key={snapshot} customerId={Number(c.id)} customerName={String(c.name||"")}
         invoiceId={Number(p.invoice_id)} paymentId={Number(p.id)} amount={Number(p.amount)} discount={Number(p.discount_amount)} snapshot={snapshot}/>}
       {reversed&&<span aria-label={bn?"বাতিল":"Reversed"}>✕</span>}
     </div>
   ]};
 }):[];
 const events=showTimeline?[
  {stamp:c.created_at,title:"Customer created",detail:c.name},
  ...audit.filter((a:any)=>a.action!=="customer_created").map((a:any)=>({stamp:a.created_at,title:"Profile activity",detail:a.action})),
  ...(canViewPayments?payments.map((p:any)=>({stamp:p.payment_date,title:"Payment",detail:money(p.amount)+" · "+p.payment_status})):[]),
  ...tickets.map((t:any)=>({stamp:t.created_at,title:"Support ticket",detail:t.ticket_number+" · "+t.status})),
 ].filter(e=>e.stamp).sort((a,b)=>String(b.stamp).localeCompare(String(a.stamp))):[];
 const ticketRows=tickets.map((t:any)=>({id:t.id,cells:[t.ticket_number,t.subject,t.priority,t.status,date(t.created_at),date(t.updated_at)]}));
 const formatPeakMbps=(value:any)=>{if(value==null||value==="")return "—";const n=Number(value);return Number.isFinite(n)?n.toFixed(2):"—";};
 const formatOnlineHours=(value:any)=>{if(value==null||value==="")return "—";const n=Number(value);return Number.isFinite(n)?formatDuration(Math.round(Math.max(0,n)*60)*60):"—";};
 const usageRows=usage.map((u:any)=>({id:u.date,cells:[u.date,bytes(u.download_bytes),bytes(u.upload_bytes),bytes(u.total_bytes),formatPeakMbps(u.peak_download_mbps),formatOnlineHours(u.online_hours),u.ip_address]}));

  // Totals are calculated only from recorded daily rows; missing samples remain unknown.
  const usagePeriodTotals=(()=>{
    const bdNow=new Date(Date.now()+6*3600000);
    const today=bdNow.toISOString().slice(0,10);
    const weekStart=new Date(bdNow.getTime()-6*86400000).toISOString().slice(0,10);
    const month=today.slice(0,7);
    const lastMonth=new Date(Date.UTC(bdNow.getUTCFullYear(),bdNow.getUTCMonth()-1,1)).toISOString().slice(0,7);
    const periods=[{label:"Today",match:(d:string)=>d===today},{label:"Last 7 Days",match:(d:string)=>d>=weekStart&&d<=today},{label:"This Month",match:(d:string)=>d.startsWith(month)},{label:"Last Month",match:(d:string)=>d.startsWith(lastMonth)}];
    return periods.map(period=>{
      const rows=usage.filter((u:any)=>period.match(String(u.date||"")));
      return {label:period.label,days:rows.length,download:rows.reduce((sum:number,u:any)=>sum+Math.max(0,Number(u.download_bytes)||0),0),upload:rows.reduce((sum:number,u:any)=>sum+Math.max(0,Number(u.upload_bytes)||0),0)};
    });
  })();
  const usageSummary=<div className="cp-usage-summary" data-erp-style="item:customer-monitoring-usage-summary">{usagePeriodTotals.map(p=><div key={p.label}><small>{t(p.label)}</small><strong>{p.days?bytes(p.download+p.upload):"—"}</strong><span>{p.days?`↓ ${bytes(p.download)} · ↑ ${bytes(p.upload)}`:t("No recorded usage")}</span><span>{p.days} {t("recorded days")}</span></div>)}</div>;

  const trafficGraph=<CustomerTrafficGraph samples={liveTrafficSamples} customer={c}/>;
 const currentStatus=freshCustomerObservation(c.connection_checked_at)&&["online","offline"].includes(c.connection_status)?c.connection_status:"unknown";
 const liveIp=networkObservation?.ip_state==="live"?networkObservation.live_pppoe_ip:null;
 const ipState=networkObservation?.ip_state;
 const ipStatusLabel=t(ipState==="live"?"Fresh PPPoE sample":ipState==="stale"?"Stale accounting":ipState==="ambiguous"?"Multiple active sessions":ipState==="offline"?"Session no longer current":ipState==="unavailable"?"Accounting unavailable":"Waiting for accounting");
 const monitoringSessionStatus=(s:any)=>{
  const stored=String(s.status||"unknown").toLowerCase();
  if(stored==="active"||stored==="online"){
   return freshCustomerObservation(s.last_seen_at)&&c.connection_status==="online"?"Active (verified)":"Stale / unverified";
  }
  return s.status||"unknown";
 };
 const monitoringDeviceStatus=(d:any)=>{
  const stored=String(d.status||"unknown").toLowerCase();
  return stored==="online"&&!freshCustomerObservation(d.last_seen_at)?"Stale / unverified":d.status||"Unknown";
 };
 const sessionRows=sessions.map((s:any,i:number)=>({id:i,cells:[monitoringDate(s.session_start),monitoringDate(s.session_end),formatDuration(s.duration_sec),bytes(s.download_bytes),bytes(s.upload_bytes),s.ip_address,monitoringSessionStatus(s)]}));
 const deviceRows=devices.map((d:any)=>({id:d.id,cells:[d.hostname||"—",d.mac_address||"—",d.ip_address||"—",d.device_type||"—",d.ownership||"unknown",d.brand||"—",d.model||"—",d.serial_number||"—",d.pppoe_username||"—",monitoringDeviceStatus(d),d.connection_source||"—",monitoringDate(d.last_seen_at)]}));
 const deviceHistoryRows=deviceHistory.map((h:any)=>({id:h.id,cells:[monitoringDate(h.created_at),h.event_type,h.old_mac_address,h.new_mac_address,h.source]}));
 return <main className="customer-profile">{showTimeline&&<><button onClick={()=>timelineDialog.current?.showModal()}>Client 360° timeline / গ্রাহকের ইতিহাস</button>
 <dialog ref={timelineDialog} aria-label="Client timeline"><header><h2>{c.name} · Client 360°</h2><form method="dialog"><button>Close / বন্ধ</button></form></header>
 <ol>{events.map((e,i)=><li key={i}><time>{date(e.stamp)}</time> · <strong>{e.title}</strong> · {e.detail}</li>)}</ol></dialog></>}<style>{`
 .customer-profile{max-width:1280px;margin:auto;color:#243448;min-width:0}.cp-layout{display:grid;grid-template-columns:225px minmax(0,1fr);gap:15px;align-items:start}.cp-side,.cp-main{background:white;border:1px solid #dfe5eb;border-radius:9px;overflow:hidden}.cp-cover{height:70px;background:#21465e}.cp-avatar{width:92px;height:92px;border-radius:50%;border:5px solid white;background:#e3e9ee;color:#21465e;display:grid;place-items:center;font-size:30px;font-weight:800;margin:-43px auto 10px;position:relative}.cp-name{text-align:center;font-size:18px;margin:0 8px 12px}.cp-summary{padding:0 13px 14px}.cp-summary>div{display:flex;justify-content:space-between;gap:8px;padding:8px 0;border-bottom:1px solid #edf1f5;font-size:11px}.cp-summary>div>b{text-align:right;overflow-wrap:anywhere}.cp-summary>.cp-connection-row{align-items:flex-start;flex-wrap:wrap}.cp-summary>.cp-connection-row>.connection-list-control{flex:0 0 auto;max-width:100%;margin-inline-start:auto}.cp-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;margin-top:12px}.cp-summary .cp-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));width:100%;justify-content:stretch;align-items:stretch}.cp-actions a{background:#21465e;color:white;text-align:center;padding:10px 5px;border-radius:5px;font-size:11px;font-weight:700;min-width:0;overflow-wrap:anywhere}.cp-tabs{display:flex;flex-wrap:wrap;gap:0 17px;padding:12px 15px 0;border-bottom:1px solid #e5eaf0}.cp-tabs a{font-size:11px;color:#64748b;padding:9px 0;border-bottom:2px solid transparent}.cp-tabs a.active{color:#21465e;border-color:#159cc1;font-weight:800}.cp-content{padding:15px}.cp-bar{background:#21465e;color:white;border-radius:7px;padding:9px 12px;font-size:12px;margin:0 0 12px}.cp-info{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));border:1px solid #edf1f5}.cp-info>div{display:flex;justify-content:space-between;gap:10px;padding:11px;background:#f6f8fa;border-bottom:1px solid white;font-size:11px}.cp-info>div:nth-child(4n+2),.cp-info>div:nth-child(4n+3){background:#e9eef2}.cp-info small{color:#536273}.cp-info b{text-align:right;overflow-wrap:anywhere;font-weight:600}.cp-muted{font-size:11px;color:#64748b;line-height:1.5}
 .cp-monitoring-nav{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;min-width:0;margin:0 0 16px}
 .cp-monitoring-nav a{display:flex;align-items:center;justify-content:center;box-sizing:border-box;min-width:0;min-height:44px;padding:10px 12px;border:1px solid var(--jos-line,#ded7e1);border-radius:8px;background:var(--jos-paper,#fff);color:var(--jos-ink,#292334);font-size:13px;font-weight:700;line-height:1.4;text-align:center;text-decoration:none;white-space:normal;overflow-wrap:anywhere}
 .cp-monitoring-nav a:hover{background:var(--jos-nav-active,#f0e2ef);color:var(--jos-nav-current,#632567)}
 .cp-monitoring-nav a[aria-current="page"]{background:var(--jos-nav-active,#f0e2ef);color:var(--jos-nav-current,#632567);border-color:var(--jos-plum,#8c258e);box-shadow:inset 0 -2px var(--jos-plum,#8c258e)}
 .cp-monitoring-nav a:focus-visible{outline:2px solid var(--jos-cyan,#0098d2);outline-offset:2px}
 .cp-monitoring-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin:0 0 12px;padding-bottom:12px;border-bottom:1px solid var(--jos-line,#ded7e1)}
 .cp-monitoring-head h2{margin:0;font-size:18px;line-height:1.35;color:var(--jos-ink,#292334)}
 .cp-monitoring-head p{margin:4px 0 0;font-size:12px;color:var(--jos-muted,#605a67)}
 .cp-monitoring-head button{min-height:44px;padding:9px 12px;border:1px solid var(--jos-action,#006785);border-radius:8px;background:var(--jos-action,#006785);color:var(--jos-action-text,#fff);font-size:13px;font-weight:700;cursor:pointer}
 .cp-monitoring-head button:disabled{opacity:.65;cursor:wait}
 .customer-profile .cp-monitoring-content .cp-bar{font-size:14px!important;padding:9px 12px!important;line-height:1.4!important;margin-bottom:10px}
 .cp-connectivity{margin:0 0 18px;border:1px solid var(--jos-line,#ded7e1);border-radius:12px;background:var(--jos-paper,#fff);overflow:hidden}
 .cp-connectivity-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:13px 14px;border-bottom:1px solid var(--jos-line,#ded7e1);background:var(--jos-nav,#fbf8fb)}
 .cp-connectivity-heading h2{font-size:12px;line-height:1.4;margin:0 0 6px;color:var(--jos-muted,#605a67);font-weight:600}
 .cp-connectivity-heading strong{font-size:17px;line-height:1.3;overflow-wrap:anywhere;color:var(--jos-ink,#292334)}
 .cp-connectivity-heading p{margin:5px 0 0;font-size:12px;line-height:1.4;color:var(--jos-muted,#605a67);overflow-wrap:anywhere}
 .cp-connectivity-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));margin:0;padding:4px 14px 12px;gap:0 16px}
 .cp-connectivity-grid>div{min-width:0;padding-top:12px}
 .cp-connectivity-grid dt{font-size:12px;color:var(--jos-muted,#605a67);line-height:1.4;margin:0 0 5px}
 .cp-connectivity-grid dd{margin:0;font-size:14px;font-weight:700;line-height:1.45;color:var(--jos-ink,#292334);overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
 .cp-connectivity-grid small{display:block;margin-top:3px;font-size:11px;line-height:1.4;color:var(--jos-muted,#605a67)}
 .cp-monitoring-badge{display:inline-flex;align-items:center;flex-shrink:0;padding:5px 9px;border:1px solid var(--jos-line,#ded7e1);border-radius:20px;background:var(--jos-nav,#fbf8fb);color:var(--jos-muted,#605a67);font-size:12px;font-weight:700;line-height:1.4}
 .cp-monitoring-badge[data-status="online"],.cp-monitoring-badge[data-fresh="true"]{color:#176d48;background:#e6f7ef;border-color:#b5dfca}
 .cp-monitoring-badge[data-status="offline"]{color:#9b2b49;background:#fff0f3;border-color:#efd3dc}
 .cp-monitoring-badge[data-fresh="false"]{color:var(--jos-due,#865025);background:var(--jos-due-wash,#fbf1e5)}
 .j-shell[data-theme="dark"] .cp-monitoring-badge[data-status="online"],.j-shell[data-theme="dark"] .cp-monitoring-badge[data-fresh="true"]{color:#9ae9bf;background:#193e32;border-color:#356d55}
 .j-shell[data-theme="dark"] .cp-monitoring-badge[data-status="offline"]{color:#ffb4ca;background:#482a38;border-color:#785065}
 .cp-traffic-card{--cp-traffic-upload:var(--jos-plum,#8c258e);padding:14px;border:1px solid var(--jos-line,#ded7e1);border-radius:12px;background:var(--jos-paper,#fff);color:var(--jos-ink,#292334)}
 .j-shell[data-theme="dark"] .cp-traffic-card{--cp-traffic-upload:var(--jos-chrome-accent,#d8a6e7)}
 .j-shell[data-theme="dark"][data-customized="yes"] .cp-traffic-card{--cp-traffic-upload:var(--erp-primary,var(--jos-plum,#d8a6e7))}
 .cp-traffic-heading{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;font-size:13px;line-height:1.4}
 .cp-traffic-rates{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-top:12px}
 .cp-traffic-rates>div{display:flex;min-width:0;flex-direction:column;gap:5px;border:1px solid var(--jos-line,#ded7e1);border-top:3px solid var(--jos-cyan,#0098d2);border-radius:9px;background:var(--jos-nav,#fbf8fb);padding:11px}
 .cp-traffic-rates>div:nth-child(2){border-top-color:var(--cp-traffic-upload,#8c258e)}
 .cp-traffic-rates small{font-size:12px;line-height:1.4;color:var(--jos-muted,#605a67)}
 .cp-traffic-rates strong{font-size:22px;line-height:1.2;font-weight:800;color:var(--jos-ink,#292334);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
 .cp-traffic-rates span{font-size:11px;color:var(--jos-muted,#605a67);line-height:1.4;overflow-wrap:anywhere}
 .cp-traffic-notice{font-size:12px;line-height:1.5;color:var(--jos-muted,#605a67);margin:12px 0}
 .cp-traffic-chart{width:100%;height:auto;display:block}
 .cp-traffic-empty{display:flex;min-height:120px;flex-direction:column;align-items:center;justify-content:center;gap:8px;border:1px dashed var(--jos-line,#ded7e1);border-radius:8px;padding:14px;text-align:center;color:var(--jos-muted,#605a67);font-size:12px;line-height:1.5}
 .cp-traffic-empty strong{font-size:14px;color:var(--jos-ink,#292334)}
 .cp-traffic-legend{display:flex;flex-wrap:wrap;gap:8px 14px;font-size:12px;line-height:1.5;color:var(--jos-muted,#605a67)}
 .cp-traffic-legend>span:first-child{color:var(--jos-action,#006785)}
 .cp-traffic-legend>span:nth-child(2){color:var(--cp-traffic-upload,#8c258e)}
 .cp-traffic-timestamp{display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px 12px;margin-top:10px;padding-top:10px;border-top:1px solid var(--jos-line,#ded7e1);font-size:12px;line-height:1.5;color:var(--jos-muted,#605a67)}
 .cp-traffic-timestamp strong{font-weight:600;color:var(--jos-ink,#292334)}
 .cp-traffic-details{font-size:12px;line-height:1.5;color:var(--jos-muted,#605a67);margin-top:8px}
 .cp-traffic-details summary{cursor:pointer;min-height:44px;display:flex;align-items:center;gap:7px;font-weight:600}
 .cp-traffic-details summary::before,.cp-monitoring-details>summary::before{content:"+";font-size:18px;color:var(--jos-action,#006785)}
 .cp-traffic-details[open] summary::before,.cp-monitoring-details[open]>summary::before{content:"−"}
 .cp-traffic-details p{margin:4px 0 8px}
 .cp-usage-summary{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:16px}
 .cp-usage-summary>div{display:flex;min-width:0;flex-direction:column;gap:5px;padding:12px;border:1px solid var(--jos-line,#ded7e1);border-radius:10px;background:var(--jos-nav,#fbf8fb)}
 .cp-usage-summary small{font-size:12px;font-weight:700;line-height:1.4;color:var(--jos-ink,#292334)}
 .cp-usage-summary strong{font-size:19px;line-height:1.25;font-weight:800;color:var(--jos-ink,#292334);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
 .cp-usage-summary span{font-size:11px;line-height:1.45;color:var(--jos-muted,#605a67);overflow-wrap:anywhere}
 .cp-monitoring-details{border:1px solid var(--jos-line,#ded7e1);border-radius:10px;margin-top:10px;padding:0 12px;background:var(--jos-paper,#fff)}
 .cp-monitoring-details>summary{display:flex;align-items:center;gap:9px;cursor:pointer;min-height:48px;font-size:13px;font-weight:700;line-height:1.4;color:var(--jos-ink,#292334);list-style:none}
 .cp-monitoring-details>summary::-webkit-details-marker,.cp-traffic-details summary::-webkit-details-marker{display:none}
 .cp-monitoring-details[open]{padding-bottom:12px}
 .cp-monitoring-details .cp-info{margin-bottom:12px}
 .cp-monitoring-details p,.cp-monitoring-details a{font-size:12px;line-height:1.5}
 .cp-monitoring-details a{color:var(--jos-action,#006785)}
 .cp-monitoring-head button:focus-visible,.cp-monitoring-details summary:focus-visible,.cp-traffic-details summary:focus-visible{outline:2px solid var(--jos-cyan,#0098d2);outline-offset:3px}
 @media(max-width:800px){.cp-connectivity-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.cp-usage-summary{grid-template-columns:repeat(2,minmax(0,1fr))}}
 @media(max-width:420px){.cp-monitoring-head{gap:8px}.cp-monitoring-head h2{font-size:16px}.cp-monitoring-head button{font-size:12px;padding:8px 10px}.cp-traffic-card{padding:11px}.cp-traffic-rates strong{font-size:20px}.cp-connectivity-heading{padding:12px}.cp-connectivity-grid{padding-inline:12px;gap:0 12px}}

 @media(max-width:1100px){
  .customer-profile .cp-layout{grid-template-columns:minmax(0,1fr)!important;gap:12px}
  .customer-profile .cp-side{display:block;width:100%;min-width:0}
  .customer-profile .cp-cover{display:block;height:48px}
  .customer-profile .cp-avatar{width:68px;height:68px;margin:-32px auto 8px;font-size:23px}
  .customer-profile .cp-name{text-align:center;margin:0 8px 10px;font-size:17px}
  .customer-profile .cp-summary{padding:0 12px 12px}
  .customer-profile .cp-summary>div:not(.cp-actions){display:flex;justify-content:space-between;gap:12px}
  .customer-profile .cp-actions{display:grid!important;grid-template-columns:repeat(3,minmax(0,1fr))!important;gap:7px;width:100%;margin-top:12px}
  .customer-profile .cp-actions a{display:flex;align-items:center;justify-content:center;min-height:42px;padding:8px 5px;font-size:11px;white-space:normal;overflow-wrap:anywhere}
  .customer-profile .cp-main{width:100%;min-width:0}
  .customer-profile .cp-tabs{display:flex;flex-wrap:nowrap;overflow-x:auto;overflow-y:hidden;gap:0 18px;padding:8px 12px 0;white-space:nowrap;scrollbar-width:thin;-webkit-overflow-scrolling:touch}
  .customer-profile .cp-tabs a{flex:0 0 auto;white-space:nowrap;padding:11px 0}
  .customer-profile .cp-content{padding:12px;min-width:0}
  .customer-profile .cp-info{grid-template-columns:repeat(2,minmax(0,1fr))}
 }
 @media(max-width:600px){
  .customer-profile .cp-monitoring-nav{grid-template-columns:repeat(2,minmax(0,1fr))}
  .customer-profile .cp-monitoring-nav a:first-child{grid-column:1 / -1}
  .customer-profile .cp-info{grid-template-columns:minmax(0,1fr)}
  .customer-profile .cp-info>div{min-width:0;gap:8px}
  .customer-profile .cp-info small{max-width:48%;overflow-wrap:anywhere}
  .customer-profile .cp-info b{max-width:52%;overflow-wrap:anywhere}
  .customer-profile .cp-bar{font-size:12px}
  .customer-profile .cp-content{padding:10px}
  .customer-profile .cp-actions{grid-template-columns:repeat(2,minmax(0,1fr))!important}
 }
 @media(min-width:1101px){.customer-profile .cp-layout{grid-template-columns:225px minmax(0,1fr)}}

 `}</style>
 <div style={{display:"flex",justifyContent:"space-between",gap:10,flexWrap:"wrap",marginBottom:12}}><div><Link to="/customers" style={{fontSize:12,color:"#2563eb"}}>{t("← Client List")}</Link><div className="cp-muted">{t("Client > Client List > Profile")}</div></div><Link to={`/customers/${c.id}/edit`} style={{background:"#21465e",color:"#fff",padding:"9px 12px",borderRadius:6,fontSize:11,fontWeight:700}}>{t("Edit Customer")}</Link></div>
 <div className="cp-layout"><aside className="cp-side"><div className="cp-cover"/><div className="cp-avatar">{String(c.name||"C").trim().split(/\\s+/).slice(0,2).map((x:string)=>x[0]).join("").toUpperCase()}</div><div><h1 className="cp-name">{c.name}</h1><div className="cp-summary"><div><span>{t("Customer Code")}</span><b>{c.client_code||"—"}</b></div><div><span>{t("Client ID / PPPoE")}</span><b>{c.username||"—"}</b></div><div><span>{t("Billing Status")}</span><b title={c.configured_billing_details||undefined}>{c.configured_billing_label||"—"}</b>{c.configured_billing_details&&<small>{c.configured_billing_details}</small>}</div><div><span>{t("Client Status")}</span><b>{c.status?profileStatus(String(c.status),t):"—"}</b></div>{canInternet?<div className="cp-connection-row"><span>{t("Internet ON/OFF")}</span><CustomerConnectionControl customerId={Number(c.id)} customerName={c.name||""} customerCode={c.client_code||c.username||""} observedStatus={c.connection_status} connectionHistory={c.connection_history} onlineSince={c.connection_history?.currentSessionStartedAt??null} offlineSince={c.offline_since} allowed={canInternet} compact presentation="list"/></div>:null}<div><span>{t("Creation Date")}</span><b>{date(c.created_at)}</b></div><div className="cp-actions"><a href={`tel:${encodeURIComponent(c.phone||"")}`}>{t("Call")}</a><a href={`sms:${encodeURIComponent(c.phone||"")}`}>{t("Send SMS")}</a><Link to="/billing">{t("Invoice Management")}</Link><Link to="/billing/list">{t("Billing List")}</Link><Link to="/support">{t("Support Tickets")}</Link><Link to="/customers">{t("Client List")}</Link></div></div></div></aside>
 <section className="cp-main" id="customer-profile-monitoring"><nav className="cp-tabs" aria-label={t("Client Profile")}>{tabs.map(([k,label])=>{const current=k==="monitoring"?monitoringActive:active===k;return <a key={k} href={k==="service"?"?":"?tab="+k} className={current?"active":""} aria-current={current?"page":undefined} data-menu-key={k==="monitoring"?"customer-profile-monitoring":undefined} data-erp-style={k==="monitoring"?"item:customer-profile-monitoring":undefined} onClick={e=>{e.preventDefault();setTab(k);}}>{t(label)}</a>;})}</nav><div className={"cp-content"+(monitoringActive?" cp-monitoring-content":"")}>
 {monitoringActive&&<div data-erp-style="item:customer-profile-monitoring-navigation">
  <div className="cp-monitoring-head"><div><h2>{t("Network Monitoring")}</h2><p>{t("Auto refresh every 30 seconds")}</p></div><button type="button" data-menu-key="customer-monitoring-refresh" data-erp-style="item:customer-monitoring-refresh" onClick={()=>revalidator.revalidate()} disabled={revalidator.state!=="idle"}>{revalidator.state==="idle"?t("Refresh Monitoring"):t("Refreshing…")}</button></div>
  <nav className="cp-monitoring-nav" aria-label={t("Monitoring")}>{monitoringTabs.map(([key,label])=><a key={key} href={"?"+monitoringParams(key)} aria-current={active===key?"page":undefined} data-menu-key={"customer-monitoring-"+key} data-erp-style={"item:customer-monitoring-"+key} onClick={e=>{e.preventDefault();setParams(monitoringParams(key));}}>{t(label)}</a>)}</nav>
 </div>}
 {active==="service"&&<>{section("Internet Service Information",info([["Package",c.package_name],["Client Profile",c.client_profile],["MikroTik / RADIUS Profile",c.mikrotik_profile],["Last Router-Verified Profile",routerAgentState?.profile_name],["Last Router ACK",date(routerAgentState?.last_checked_at)],["PPPoE Command Status",lastPppoeCommand?.status==="completed"?(lastPppoeCommand.last_error?t("Applied with warning"):t("Router acknowledged")):lastPppoeCommand?.status?profileStatus(String(lastPppoeCommand.status),t):"—"],["PPPoE Sync Warning",lastPppoeCommand?.last_error||"—"],["Joining Date",date(c.connection_date)],["Client Type",c.client_type],["Billing Start Month",c.billing_start_month],["Username / IP",c.username],["Expire Date",c.expire_date],["Monthly Bill",money(c.monthly_bill)],["Balance Due",money(c.balance)],["Reference By",c.reference_by],["Connection Setup By",c.connected_by],["Assigned To Employees",c.assigned_to],["Server",c.server_name],["Protocol",c.protocol_type],["Connection Type",c.connection_type]]))}{section("Installation Charge Information",<p className="cp-muted">{t("Installation-charge fields are not currently available in the customer database. No amounts are assumed.")}</p>)}</>}
 {active==="devices"&&<>{Array.isArray(inventoryDevices)&&section("Inventory-assigned devices",<><p className="cp-muted">{t("Inventory records only; these do not indicate live network status.")}</p><Table headers={["Product","Serial Number","MAC Address","Status","Location","Warranty expiry"]} rows={inventoryDevices.map(d=>({id:d.id,cells:[d.product,d.serial_number,d.mac_address||"—",d.status,d.location,d.warranty_expires_at||"—"]}))} empty="No inventory devices assigned to this customer."/></>)}{section("Connected Devices",<><p className="cp-muted">{t("Devices reported for this customer. Check Last Seen for freshness.")}</p><Table headers={["Device Name","Device MAC Address","IP Address","Device Type","Ownership","Brand/Vendor","Model","Serial Number","PPPoE Username","Connection Status","Source","Last Seen"]} rows={deviceRows} empty="No verified connected device has been discovered yet. Device data will appear when PPPoE/DHCP/ARP or OLT discovery integration is enabled."/></>)}{section("Device Change History",<Table headers={["Date","Event","Previous MAC","Current MAC","Source"]} rows={deviceHistoryRows} empty="No device history is recorded. History appears after a new device is discovered or changed."/>)}</>}
 {active==="network"&&<>{section("Network & Product Information",info([["Zone",c.zone_name],["Sub Zone",c.sub_zone_name],["Box",c.box_name],["Server",c.server_name],["Protocol",c.protocol_type],["Connection",c.connection_type],["Device Type",c.device_type],["Vendor",c.vendor],["Device Serial",c.device_serial],["Fiber Code",c.fiber_code],["Core Number",c.core_number],["Core Color",c.core_color],["Cable Requirement (m)",c.cable_requirement_m],["Latitude",c.latitude],["Longitude",c.longitude]]))}<p className="cp-muted">{t("Live ONU/MikroTik status will appear after the router and OLT integrations are connected.")}</p></>}
 {active==="personal" && extraRows.length>0 && section("Custom fields",info(extraRows))}
 {active==="personal"&&<>{section("Personal Information",info([["Name",c.name],["Phone",c.phone],["Mobile",c.mobile_number],["Email",c.email],["Gender",c.gender],["Date of Birth",c.date_of_birth],["NID",c.nid_number],["Registration Form",c.registration_form_no],["Occupation",c.occupation],["Father",c.father_name],["Mother",c.mother_name],["District",c.district],["Upazila",c.upazila],["Present Address",c.present_address||c.address],["Permanent Address",c.permanent_address],["Road",c.road_number],["House",c.house_number],["Special Note",c.special_note]]))}{section("Customer Documents",<div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:14}}>{([["photo","Customer Photo",Boolean(c.customer_photo_key)],["nid","NID Front",Boolean(c.nid_photo_key)],["nid-back","NID Back",nidBackAvailable]] as const).map(([kind,label,key])=><div key={kind}><strong style={{display:"block",marginBottom:8}}>{label}</strong>{kind!=="photo"&&!canViewSensitiveDocuments?<p className="cp-muted">{t("NID view permission required.")}</p>:kind==="nid-back"&&nidBackUnavailable?<p className="cp-muted">{t("Saved back image status is unavailable. Try again later.")}</p>:key?<a href={`/api/customer-documents/${c.id}/${kind}`} target="_blank" rel="noopener noreferrer"><img src={`/api/customer-documents/${c.id}/${kind}`} alt={label} loading="lazy" style={{width:"100%",maxWidth:260,maxHeight:260,objectFit:"contain",border:"1px solid #dfe5eb",borderRadius:8}}/></a>:<p className="cp-muted">Not uploaded.</p>}</div>)}</div>)}</>}
 {(active!=="sales"||canSell)&&["invoices","payments","tickets","remarks","messages","changelog","statuslog","sales","usage"].includes(active)&&<form method="get" style={{display:"flex",flexWrap:"wrap",alignItems:"end",gap:10,marginBottom:16,padding:12,background:"#f4f7fb",borderRadius:8}}>
 <input type="hidden" name="tab" value={active}/>
 {active==="invoices"&&<><input type="hidden" name="invoice_status" value={invoiceStatusFilter}/><input type="hidden" name="invoice_q" value={params.get("invoice_q")||""}/></>}
 <label>{t("From Date")} <input type="date" name="from" defaultValue={from||""}/></label>
 <label>{t("To Date")} <input type="date" name="to" defaultValue={to||""}/></label>
 <button type="submit">{t("Filter Dates")}</button><Link to={`/customers/${c.id}?tab=${active}`}>{t("Clear Dates")}</Link>
 {!rangeValid&&<span role="alert">{t("Start date must not be after end date.")}</span>}
 {active==="remarks"&&<small>{t("Historical records are not yet available for this tab; dates will apply when its data source is connected.")}</small>}
 </form>}
 {active==="invoices"&&(canViewInvoices?<><BillReceiveButton id={Number(c.id)} paid={false} allowed={canReceivePayment} customerName={String(c.name||"")} customerCode={String(c.client_code||"")} phone={String(c.mobile_number||c.phone||"")} label={t("Receive Bill")} /><CustomerBillsPanel customerId={Number(c.id)} from={from} to={to} initialQuery={params.get("invoice_q")||""} initialStatus={invoiceStatusFilter}/></>:<p role="alert">{t("Billing view permission required")}</p>)}
 {active==="payments"&&canViewPayments&&section("Received Bill History",<>
   <div style={{display:"flex",alignItems:"center",flexWrap:"wrap",gap:12,marginBlock:10}}>
     {canReceivePayment&&<BillReceiveButton id={Number(c.id)} paid={false} allowed customerName={String(c.name||"")}
       customerCode={String(c.client_code||"")} phone={String(c.mobile_number||c.phone||"")} label={t("Receive Bill")} />}
     {canViewInvoices&&c.balance!=null&&<strong>{t("Balance Due")} {money(c.balance)}</strong>}
   </div>
   <Table headers={["Payment Date","Received By","Payment Info","Entry By","Approved By","Remarks","Discount","Received","Total","Status","Action"]} rows={paymentRows}/>
 </>)}
 {active==="tickets"&&section("Complain History",<Table headers={["Ticket","Subject","Priority","Status","Created","Updated"]} rows={ticketRows}/>)}
 {active==="usage"&&<>{section("Recorded Traffic Usage",usageSummary)}{section("Daily Data Usage",<Table headers={["Date","Download","Upload","Total","Peak Mbps","Online Hours","IP"]} rows={usageRows} empty="No usage telemetry recorded for this customer."/>)}{section("Session History",<Table headers={["Start","End","Duration","Download","Upload","IP","Status"]} rows={sessionRows} empty="No MikroTik/RADIUS session history available."/>)}</>}
 {active==="monitoring"&&<>
  <section className="cp-connectivity" aria-label={t("Connectivity Information")} data-erp-style="item:customer-monitoring-connectivity">
   <div className="cp-connectivity-heading"><div><h2>{t("Connectivity Information")}</h2><strong>{c.name||"—"}</strong><p>{c.client_code||"—"}{c.phone?" · "+displayMobile(c.phone):""}</p></div><span className="cp-monitoring-badge" data-status={currentStatus}>{t(currentStatus==="online"?"Online":currentStatus==="offline"?"Offline":"Unknown")}</span></div>
   <dl className="cp-connectivity-grid">
    <div data-erp-style="item:customer-monitoring-username"><dt>{t("PPPoE Username")}</dt><dd>{c.username||"—"}</dd></div>
    <div data-erp-style="item:customer-monitoring-ip"><dt>{t("Live PPPoE IP")}</dt><dd>{liveIp||"—"}</dd>{!liveIp&&<small>{ipStatusLabel}</small>}</div>
    <div data-erp-style="item:customer-monitoring-router"><dt>{t("Mapped Router")}</dt><dd>{monitoringSources.routerName||"—"}</dd></div>
    <div data-erp-style="item:customer-monitoring-package"><dt>{t("Package")}</dt><dd>{c.package_name||"—"}</dd></div>
    <div data-erp-style="item:customer-monitoring-duration"><dt>{t("Verified")+" "+t("Duration")}</dt><dd>{currentStatus==="online"||currentStatus==="offline"||c.connection_history?.state==="never"?<ConnectionDuration status={currentStatus} since={currentStatus==="online"?c.connection_history?.currentSessionStartedAt:c.offline_since} history={c.connection_history} neverLabel={t("Never connected")}/>:"—"}</dd></div>
    <div data-erp-style="item:customer-monitoring-checked"><dt>{t("Last Verified Check")}</dt><dd>{monitoringDate(c.connection_checked_at,true)}</dd><small>Asia/Dhaka</small></div>
   </dl>
  </section>
  {section("Client Traffic",trafficGraph)}
  {section("Recorded Traffic Usage",usageSummary)}
  <details className="cp-monitoring-details" data-erp-style="item:customer-monitoring-diagnostics"><summary>{t("Monitoring Data Sources")}</summary>
   {info([
    ["Mapped Router",monitoringSources.routerName||t("Not mapped / unavailable")],
    ["Router Agent",!monitoringSources.routerAgentLastSeen?t("No authenticated poll recorded"):freshCustomerObservation(monitoringSources.routerAgentLastSeen)?t("Online — heartbeat received"):t("Stale — no recent heartbeat")],
    ["Router Agent Last Poll",monitoringDate(monitoringSources.routerAgentLastSeen)],
    ["Router Agent Version",monitoringSources.routerAgentVersion||"—"],
    ["HTTPS Telemetry",!monitoringSources.telemetryLinked?t("Not linked"):freshCustomerObservation(monitoringSources.telemetryLastSeen)?t("Receiving recent samples"):t("Stale — no recent samples")],
    ["PPPoE Accounting Settings",monitoringSources.accountingState],
    ["Latest PPPoE Usage Sample",monitoringDate(monitoringSources.lastUsageSample)],
    ["OLT Optical",t("Separate verified read-only LAN SNMP collector required")],
   ])}
   <p className="cp-muted">{t("Connection status and traffic samples update separately. A recent online check does not mean current traffic data is available.")}</p>
   {section("Monitoring Summary",info([["Current PPPoE Status",currentStatus==="online"?t("Online (recent Router Agent observation)"):currentStatus==="offline"?t("Offline (recent Router Agent observation)"):t("Unknown — no fresh verified session observation")],["Speed (Mbps)",c.speed_mbps],["Latest Recorded Session",sessions.length?monitoringDate(sessions[0].session_start):t("No session data")],["Latest Usage Date",usage.length?usage[0].date:t("No usage data")],["Device Records (may be historical)",devices.length]]))}
   <p className="cp-muted">{t("Router Agent observation — duration begins at first verified transition")}</p>
  </details>
  <details className="cp-monitoring-details" data-erp-style="item:customer-monitoring-location"><summary>{t("Customer Location")}</summary>{info([["Latitude",c.latitude],["Longitude",c.longitude]])}{Number.isFinite(Number(c.latitude))&&Number.isFinite(Number(c.longitude))&&c.latitude!=null&&c.longitude!=null&&Math.abs(Number(c.latitude))<=90&&Math.abs(Number(c.longitude))<=180?<p><a href={`https://www.openstreetmap.org/?mlat=${encodeURIComponent(String(c.latitude))}&mlon=${encodeURIComponent(String(c.longitude))}#map=16/${encodeURIComponent(String(c.latitude))}/${encodeURIComponent(String(c.longitude))}`} target="_blank" rel="noopener noreferrer">{t("View saved customer pin on map")}</a></p>:<p className="cp-muted">{t("Customer GPS location has not been saved.")}</p>}</details>
 </>}
 {active==="remarks"&&section("Remarks History",<>{info([["Current Customer Remark",c.special_note||t("No remark recorded")]])}<p className="cp-muted">{t("Historical remarks are not stored in a dedicated customer-remarks table yet. This view does not invent historical entries.")}</p></>)}
 {active==="messages"&&section("Message History",<Table headers={["Date","Channel","Recipient","Status","Invoice","Details"]} rows={messages.map((m:any)=>({id:m.id,cells:[date(m.created_at),m.channel,m.recipient,m.status,m.invoice_number,m.detail]}))} empty="No SMS or email delivery records found."/>) }
  {active==="changelog"&&section("Customer Change Log",<Table headers={["Date","Action","Details"]} rows={(audit.some((a:any)=>a.action==="customer_created")?audit:[{id:"customer-created-fallback",action:"customer_created",created_at:c.created_at,changes_json:"{}"},...audit]).map((a:any)=>{const details=safeChanges(a.changes_json);const created=a.action==="customer_created";const description=created?`${t("Created by")}: ${a.created_by_name||`${t("Staff ID")} ${details.created_by_staff_id??"—"}`} (${profileStatus(details.created_by_role||"staff",t)})`:Object.entries(details).filter(([k])=>!["created_by_staff_id","created_by_role"].includes(k)).map(([k,v]:any)=>`${["status","billing_status"].includes(k)?t(k==="status"?"Client Status":"Billing Status"):k}: ${["status","billing_status"].includes(k)?profileStatus(auditValue(v,"from"),t):auditValue(v,"from")??"—"} → ${["status","billing_status"].includes(k)?profileStatus(auditValue(v,"to"),t):auditValue(v,"to")??"—"}`).join("; ");return {id:a.id,cells:[date(a.created_at),created?t("Customer Created"):a.action,description||"—"]};})} empty="No customer creation or change records found."/>) }
 {active==="statuslog"&&section("Customer Enable/Disable Log",<Table headers={["Date","Status Change"]} rows={audit.filter((a:any)=>{const changes=safeChanges(a.changes_json);return Object.keys(changes).some(k=>["status","billing_status"].includes(k));}).map((a:any)=>({id:a.id,cells:[date(a.created_at),Object.entries(safeChanges(a.changes_json)).filter(([k])=>["status","billing_status"].includes(k)).map(([k,v]:any)=>`${t(k==="status"?"Client Status":"Billing Status")}: ${profileStatus(auditValue(v,"from"),t)??"—"} → ${profileStatus(auditValue(v,"to"),t)??"—"}`).join("; ")]}))} empty="No customer enable/disable changes recorded."/>) }
 {active==="sales"&&canSell&&section("Product & Service Sales Invoices",<div data-section-key="client-pos-sales">
   <Link className="cp-btn" data-menu-key="client-new-sale" to={"/inventory/pos?new=sale&subscriber="+c.id}>＋ {t("New Sale")}</Link>
   {rangeValid&&(!sales?<p role="alert">{t("Sales history is temporarily unavailable.")}</p>:<>
     {totals&&<div className="cp-info">
       <div><span>{t("Sales")}</span><strong>{money(totals.billed/100)}</strong></div>
       <div><span>{t("Paid")}</span><strong>{money(totals.received==null?null:totals.received/100)}</strong></div>
       <div><span>{t("Sales due")}</span><strong>{money(totals.outstanding==null?null:totals.outstanding/100)}</strong></div>
       {totals.unknown>0&&<p>{t("Excluded from paid and due because payment was not recorded")} · {totals.unknown}</p>}
     </div>}
     <Table headers={["Date","Invoice","Branch","Products","Services","Total","Paid","Due","Status"]} empty={t("No sales found")}
       rows={sales.rows.map(r=>({id:r.id,cells:[date(r.issued_at),<Link to={"/inventory/pos?invoice="+r.id}>#{r.id}</Link>,r.branch,
         money((r.goods??0)/100),money((r.services??0)/100),money(r.total/100),money(r.paid==null?null:r.paid/100),
         money(r.paid==null?null:(r.total-r.paid)/100),t(r.paid==null?"Not recorded":r.paid===r.total?"Paid":r.paid?"Partial":"Due")]}))}/>
     {sales.page>1&&<Link to={salesUrl(sales.page-1)}>{t("Previous")}</Link>}{" "}
     {totals&&totals.n>sales.page*25&&<Link to={salesUrl(sales.page+1)}>{t("Next")}</Link>}
   </>)}
 </div>)}
 </div></section></div></main>;
}
