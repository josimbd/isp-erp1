import {fillIssuedVat} from "../lib/permanent-discount.server";
import {displayBdt} from "../lib/display-format";
import { loadPendingCollections } from "../lib/pending-collections.server";
import {readCollectorPresence,type CollectorTelemetryEnv} from "../lib/collector-telemetry.server";
import {allowedLedgerNetwork,ledgerFieldOn} from "../lib/ledger-network";
import {fillLedgerNetwork} from "../lib/ledger-network.server";
import {ReferenceIcon} from "../components/ReferenceDesign";
import {RosterPhoto,StaffLedgerCells,StaffLedgerProvider} from "../components/StaffLedgerCells";
import {StaffSummaryCards} from "../components/StaffSummaryCards";
import {useStaffListRefresh} from "../components/use-staff-list-refresh";
import { StaffListTools } from "../components/StaffListTools";
import { BillingReferenceActions, BillingReferenceAddClient, BillingReferenceQuickFilters, BillingReferenceFilterControls, listConnectionStyle, billingReferenceWorkspaceAttrs } from "../components/BillingReferenceListFrame";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import { CustomerBillingSettings } from "../components/CustomerBillingSettings";
import type { LoaderFunctionArgs } from "react-router";
import { Form, Link, redirect, useLoaderData, useNavigation, useRevalidator } from "react-router";
import { useContext, useEffect, useState, type ComponentPropsWithoutRef } from "react";
import { translateText } from "../locales";
import { UiLanguageContext } from "../lib/ui-language-context";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { VERIFIED_CUSTOMER_ONU_SQL } from "../lib/verified-customer-onu.server";
import { findVerifiedSessionCustomers, loadClientConnectionHistory, loadClientNetworkObservations, parseSessionSearch, type ClientNetworkObservation } from "../lib/online-client-monitoring.server";
import type { ConnectionHistory } from "../lib/connection-duration";
import { ConnectionDuration } from "../components/connection-duration";
import {billingStatusLabel} from "../lib/billing-status";
import { columnNames } from "../lib/list-layout";
import { listForStaff, readListLayout } from "../lib/list-layout.server";
import { mergeTable, tableSettings } from "../lib/ui-table.server";
// BEGIN owner-freeze: monitoring-list-control-import
import { CustomerConnectionControl, CustomerConnectionBulkControl } from "../components/customer-connection-control";
// END owner-freeze: monitoring-list-control-import
import { ClientNetworkDetails, ClientRemoteIpLink, ClientTrafficSparkline } from "../components/ClientNetworkDetails";
import { BrandIcon, PaymentMethodBadge } from "../components/BrandIcon";
import { BillingStatusAction } from "../components/BillingStatusAction";
import { ListActions, SelectedSync, ListColumns, ListPageDisclosure } from "../components/ListColumns";
import "../styles/client-roster.css";

type Option={id:number;name:string;parent_id?:number|null};
type CompactOptical={customer_id:number;olt_name:string;pon_port_key:string;onu_key:string;rx_power_dbm:number|null;status:string|null;last_seen_at:string|null;router_bridge_interface:string|null;router_vlan_id:number|null};
type Client={
 id:number;name:string;phone:string|null;client_code:string|null;username:string|null;has_profile_photo?:number;
 server_name:string|null;protocol_type:string|null;connection_type:string|null;
 mikrotik_profile:string|null;zone_name:string|null;sub_zone_name:string|null;
 box_name:string|null;package_name:string|null;live_status:string;
 last_checked_at:string|null;online_since:string|null;offline_since:string|null;olt_name?:string|null;
 customer_vat?:number|null;pending_collection_count?:number; billing_status?:string|null;payment_status?:"paid"|"partial"|"unpaid"|"no-invoice";due?:number;received?:number;
 expire_date?:string|null;last_payment?:string|null;payment_method?:string|null;
 network?:ClientNetworkObservation;
 connection_history?:ConnectionHistory;
 compactOptical?:CompactOptical;
};
const legacyLive="CASE WHEN julianday(ccs.last_checked_at) BETWEEN julianday('now','-5 minutes') AND julianday('now') AND ccs.connection_status IN ('online','offline') THEN ccs.connection_status ELSE 'unknown' END";
const cleanId=(v:string)=>/^[1-9]\d{0,9}$/.test(v)&&Number.isSafeInteger(Number(v));

export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv, db=env.DB;
 const session=await getStaffSession(env,request,false,{throwOnError:true})
  .catch(()=>{throw new Response("Session verification temporarily unavailable; retry shortly",{status:503,headers:{"Cache-Control":"private, no-store"}});});
 if(!session)throw redirect("/login");
 const admin=session.role==="admin"||session.role==="super_admin";
 if(!admin&&!hasPermission(session,"customers.view")&&!hasPermission(session,"customers.list"))
   throw new Response("Customer monitoring view permission required",{status:403});
 const canCreateClient=hasPermission(session,"customers.create");
 const canOlt=admin||hasPermission(session,"network.olt.view");
 const canAccounting=admin||hasPermission(session,"btrc.accounting.view");
 const canInternet=admin||(hasPermission(session,"customers.update")&&hasPermission(session,"network.mikrotik.manage"));
 const canViewPayments=hasPermission(session,"payments.view");
 const canEditPayment=canViewPayments&&(hasPermission(session,"payments.remarks.edit")||hasPermission(session,"payments.assign_receiver"));
 // Shared row actions and payment fields use the published source-list grants.
 const layouts=await Promise.all((["clients","billing"] as const).map(async list=>({list,
  layout:await mergeTable(db,list,await readListLayout(db,list),await tableSettings(db,list))})));
 const permitted=(permission:string|undefined)=>!permission||hasPermission(session,permission);
 const fieldsPermitted=(labels:string[])=>layouts.every(({list,layout})=>labels.every(label=>{
   const field=layout.items.find(item=>item.id==="c"+columnNames[list].indexOf(label));
   return !field||(permitted(field.permission)&&permitted(field.resourcePermission));
 }));
 const canViewBillingStatus=(hasPermission(session,"billing.view")||canViewPayments)&&fieldsPermitted(["Due","Received","B.Status"]);
 const canNetworkDetails=(admin||(hasPermission(session,"customers.view")&&hasPermission(session,"network.nms.view")))&&fieldsPermitted(["Server","M.Status / Last Seen"]);
 const canSearchMac=canNetworkDetails&&fieldsPermitted(["Device MAC / Serial"]);
 const canViewExpiry=canViewBillingStatus&&fieldsPermitted(["Expire Date","R.Days"]);
 const canViewPaymentMetadata=canViewBillingStatus&&canViewPayments&&fieldsPermitted(["Payment Date"]);
 const ledgerPermitted=(labels:string[])=>fieldsPermitted(labels)&&layouts.every(({list,layout})=>labels.every(label=>!layout.items.some(field=>field.id==="c"+columnNames[list].indexOf(label)&&field.enabled===false)));
 const ledgerFields:Record<string,boolean>={address:ledgerPermitted(["Registered Address"]),presence:ledgerPermitted(["M.Status / Last Seen"]),billState:canViewBillingStatus&&ledgerPermitted(["B.Status"]),code:ledgerPermitted(["Customer Code"]),username:ledgerPermitted(["ID / PPPoE Username","ID / PPPoE"]),name:ledgerPermitted(["Customer Name"]),phone:ledgerPermitted(["Mobile Number"]),zone:ledgerPermitted(["Zone / Sub Zone / Box","Zone"]),clientType:ledgerPermitted(["Client Type"]),connectionType:ledgerPermitted(["Connection Type"]),package:ledgerPermitted(["Package / Speed","Package"]),speed:ledgerPermitted(["Package / Speed","Speed"]),expire:canViewExpiry&&ledgerPermitted(["Expire Date"]),monthly:canViewBillingStatus&&ledgerPermitted(["Monthly Bill"]),received:canViewBillingStatus&&ledgerPermitted(["Received"]),vat:canViewBillingStatus&&ledgerPermitted(["VAT"]),due:canViewBillingStatus&&ledgerPermitted(["Due"]),advance:canViewPaymentMetadata&&ledgerPermitted(["Advance"]),paymentDate:canViewPaymentMetadata&&ledgerPermitted(["Payment Date"]),server:canNetworkDetails&&ledgerPermitted(["Server"])};
 const canPay=canViewBillingStatus&&canViewPayments&&hasPermission(session,"payments.create")&&layouts.every(({layout})=>{
   const action=layout.items.find(item=>item.id==="receive");
   return Boolean(action?.enabled&&permitted(action.permission)&&permitted(action.resourcePermission));
 });
 const actionView=await listForStaff(db,session,"clients",[],layouts.find(source=>source.list==="clients")!.layout,env);
 if(!canNetworkDetails)actionView.items=actionView.items.filter(item=>item.id!=="laser");
 const notLeft="lower(trim(COALESCE(c.status,'')))<>'left' AND lower(trim(COALESCE(c.billing_status,'')))<>'left'";
 const scope=(admin?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL)+" AND "+notLeft,scopeArgs=admin?[]:[session.staffId];
 const customerFrom=" FROM customers c LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box' LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone'";
 const visibleCustomers=" WHERE c.archived_at IS NULL"+scope;
 const url=new URL(request.url);
 const networkView=url.searchParams.get("view")==="network";
 const canReadCompactOptical=canOlt&&canNetworkDetails;
 const val=(key:string,max=100)=>String(url.searchParams.get(key)||"").trim().slice(0,max);
 const f={q:val("q",80),server:val("server"),protocol:val("protocol"),status:val("status",12),
          zone:val("zone",12),sub_zone:val("sub_zone",12),box:val("box",12),
          connection_type:val("connection_type"),olt:val("olt",12),interface:networkView&&canReadCompactOptical?val("interface",64):""};
 if(!["","online","offline","unknown"].includes(f.status))f.status="";
 const pageRaw=Number(val("page",8)||"1"),page=Number.isSafeInteger(pageRaw)?Math.max(1,Math.min(100000,pageRaw)):1;
 const [oltsR,zonesR,subZonesR,boxesR,serversR,protocolsR,typesR]=await Promise.all([
  canOlt?db.prepare("SELECT d.id,d.name FROM network_devices d WHERE (d.device_type='olt' OR (d.device_type IS NULL AND lower(d.type)='olt')) AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=? AND s.branch_id=d.branch_id AND (s.pop_id IS NULL OR s.pop_id=d.pop_id))) ORDER BY d.name LIMIT 300").bind(admin?1:0,session.staffId).all<Option>():Promise.resolve({results:[] as Option[]}),
  db.prepare("SELECT DISTINCT z.id,z.name"+customerFrom+visibleCustomers+" AND z.status='active' ORDER BY z.name").bind(...scopeArgs).all<Option>(),
  db.prepare("SELECT DISTINCT sz.id,sz.name,sz.parent_id"+customerFrom+visibleCustomers+" AND sz.status='active' ORDER BY sz.name").bind(...scopeArgs).all<Option>(),
  db.prepare("SELECT DISTINCT b.id,b.name,b.parent_id"+customerFrom+visibleCustomers+" AND b.status='active' ORDER BY b.name").bind(...scopeArgs).all<Option>(),
  db.prepare("SELECT DISTINCT c.server_name AS value FROM customers c"+visibleCustomers+" AND trim(coalesce(c.server_name,''))<>'' ORDER BY value LIMIT 200").bind(...scopeArgs).all<{value:string}>(),
  db.prepare("SELECT DISTINCT c.protocol_type AS value FROM customers c"+visibleCustomers+" AND trim(coalesce(c.protocol_type,''))<>'' ORDER BY value LIMIT 50").bind(...scopeArgs).all<{value:string}>(),
  db.prepare("SELECT DISTINCT c.connection_type AS value FROM customers c"+visibleCustomers+" AND trim(coalesce(c.connection_type,''))<>'' ORDER BY value LIMIT 100").bind(...scopeArgs).all<{value:string}>()
 ]);
 const olts=oltsR.results||[];
 // Recorded bridge-interface choices use the same verified customer/ONU
 // identity guard as the row. They are not inferred physical switch ports.
 const interfaceJoin=`FROM customers c LEFT JOIN packages p ON p.id=c.package_id
   JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id) AND r.is_active=1
   JOIN nms_onu_pppoe_mappings m ON m.customer_id=c.id
   JOIN nms_olt_onus o ON o.id=m.onu_id JOIN network_devices d ON d.id=o.olt_device_id
   WHERE ${VERIFIED_CUSTOMER_ONU_SQL}${scope}`;
 let interfaceOptions:string[]=[],interfaceSourceUnavailable=false;
 if(networkView&&canReadCompactOptical){
   try{
    const records=await db.prepare("SELECT DISTINCT m.router_bridge_interface AS value "+interfaceJoin+" AND trim(coalesce(m.router_bridge_interface,''))<>'' ORDER BY value LIMIT 300").bind(admin?1:0,session.staffId,...scopeArgs).all<{value:string}>();
    interfaceOptions=(records.results||[]).map(row=>row.value);
   }catch{interfaceSourceUnavailable=true;}
 }
 if(f.olt&&(!canOlt||!cleanId(f.olt)||!olts.some(o=>o.id===Number(f.olt))))
   throw new Response("OLT not accessible",{status:403});
 for(const k of ["zone","sub_zone","box"] as const)if(f[k]&&!cleanId(f[k]))throw new Response("Invalid location filter",{status:400});
 const conditions=["c.archived_at IS NULL",notLeft,...(admin?[]:[STAFF_CUSTOMER_SCOPE_SQL])],args:(string|number)[]=[...scopeArgs];
 for(const [key,col] of [["server","c.server_name"],["protocol","c.protocol_type"],["connection_type","c.connection_type"],["zone","z.id"],["sub_zone","sz.id"],["box","b.id"]] as const){
  if(!f[key])continue;
  conditions.push(col+"=?");
  args.push(["zone","sub_zone","box"].includes(key)?Number(f[key]):f[key]);
 }
 if(f.olt){conditions.push("EXISTS(SELECT 1 FROM pon_port_customers pc JOIN olt_pon_ports p ON p.id=pc.pon_port_id WHERE pc.customer_id=c.id AND p.device_id=?)");args.push(Number(f.olt));}
 if(f.interface){
   if(interfaceSourceUnavailable)conditions.push("1=0");
   else if(!interfaceOptions.includes(f.interface))conditions.push("1=0");
   else{conditions.push("c.id IN (SELECT c.id "+interfaceJoin+" AND m.router_bridge_interface=?)");args.push(admin?1:0,session.staffId,...scopeArgs,f.interface);}
 }
 let networkSearchUnavailable=false;
 if(f.q){
  const term="%"+f.q+"%";
  const alternatives=["c.name LIKE ?","c.client_code LIKE ?","c.username LIKE ?","c.phone LIKE ?"];
  args.push(term,term,term,term);
  const search=canNetworkDetails?parseSessionSearch(f.q,canSearchMac):null;
  if(search){
   const matched=await findVerifiedSessionCustomers(db,search,{staffId:session.staffId,allBranches:admin});
   networkSearchUnavailable=!matched.available;
   if(matched.ids.length){
    // One bound JSON array, not a variable-length IN parameter list. All
    // matching IDs still pass the outer roster scope and existing filters.
    alternatives.push("c.id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))");
    args.push(JSON.stringify(matched.ids));
   }
  }
  conditions.push("("+alternatives.join(" OR ")+")");
 }
 const receiverEnv=env as CollectorTelemetryEnv;
 const receiverMode=receiverEnv.COLLECTOR_SESSION_PAGE_STORAGE==="receiver";
 const live=receiverMode?"COALESCE(presence.state,'unknown')":legacyLive;
 const lastSeen=receiverMode?"datetime(presence.observed_at_ms/1000,'unixepoch') AS last_checked_at,NULL AS online_since,NULL AS offline_since":"ccs.last_checked_at,ccs.online_since,ccs.offline_since";
 const from=" FROM customers c "+(receiverMode?
  "LEFT JOIN presence ON presence.customer=c.id "+
  "AND presence.router=COALESCE(NULLIF(c.mikrotik_router_id,0),(SELECT p.mikrotik_router_id FROM packages p WHERE p.id=c.package_id)) "+
  "AND presence.username=lower(trim(c.username)) ":
  "LEFT JOIN customer_connection_state ccs ON ccs.customer_id=c.id ")+
  "LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box' LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone'";
 const presenceQuery=receiverMode?`WITH presence AS MATERIALIZED (
  SELECT json_extract(value,'$[0]') customer,json_extract(value,'$[1]') router,
    json_extract(value,'$[2]') username,json_extract(value,'$[3]') state,json_extract(value,'$[4]') observed_at_ms
  FROM json_each(?)
 ) `:"";
 let presenceArgs:string[]=[];
 if(receiverMode){
  try{
   const routers=(await db.prepare(`SELECT DISTINCT b.router_id,b.published_generation
     FROM customers c LEFT JOIN packages pkg ON pkg.id=c.package_id
     JOIN erp_mikrotik_routers r ON r.id=COALESCE(NULLIF(c.mikrotik_router_id,0),pkg.mikrotik_router_id) AND r.is_active=1
     JOIN reseller_wallet_installation i ON i.singleton=1
     JOIN mikrotik_agent_sync_batches b ON b.router_id=r.id AND b.tenant_id=i.tenant_id AND b.stream='sessions'
     JOIN mikrotik_router_agent_tokens t ON t.router_id=r.id AND t.is_active=1
       AND (t.token_hash=b.published_token_hash OR t.pending_token_hash=b.published_token_hash)
     WHERE c.archived_at IS NULL AND b.published_generation IS NOT NULL AND b.published_at_ms>=?
     AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>i.tenant_id)
     ${scope} LIMIT 501`).bind(Date.now()-120000,...scopeArgs).all<{router_id:number;published_generation:string}>()).results;
   if(routers.length>500)throw Error("Collector presence router limit exceeded");
   presenceArgs=[JSON.stringify(await readCollectorPresence(receiverEnv,routers.map(r=>[r.router_id,r.published_generation])))];
   if(new TextEncoder().encode(presenceArgs[0]).byteLength>1_800_000)throw Error("Collector presence roster too large");
  }catch{
   if(f.status&&f.status!=="unknown")throw new Response("Collector presence filter temporarily unavailable.",{status:503});
   presenceArgs=["[]"];
  }
 }
 const where=" WHERE "+conditions.join(" AND ");
 const summary=await db.prepare(presenceQuery+"SELECT COUNT(*) AS total,SUM(CASE WHEN "+live+"='online' THEN 1 ELSE 0 END) AS online,SUM(CASE WHEN "+live+"='offline' THEN 1 ELSE 0 END) AS offline,SUM(CASE WHEN "+live+"='unknown' THEN 1 ELSE 0 END) AS unknown"+from+where).bind(...presenceArgs,...args).first<{total:number;online:number;offline:number;unknown:number}>();
 const stats={total:Number(summary?.total||0),online:Number(summary?.online||0),offline:Number(summary?.offline||0),unknown:Number(summary?.unknown||0)};
 const matching=f.status?stats[f.status as "online"|"offline"|"unknown"]:stats.total;
 const n=Number(val("limit",4)||100),pageSize=[10,25,50,100].includes(n)?n:100;
 const totalPages=Math.max(1,Math.ceil(matching/pageSize)),currentPage=Math.min(page,totalPages);
 const sortKey=val("sort",16),sortDir=val("dir",4)==="asc"?"ASC":"DESC";
 const sortMap:Record<string,string>={name:"c.name COLLATE NOCASE",zone:"z.name COLLATE NOCASE",package:"COALESCE(NULLIF(c.mikrotik_profile,''),pkg.name) COLLATE NOCASE",server:"c.server_name COLLATE NOCASE",expire:"c.expire_date",presence:"live_status",state:"sort_balance.payment_status",due:"sort_balance.due",received:"sort_balance.received",code:"c.client_code",username:"c.username",phone:"c.phone",clientType:"c.client_type",connectionType:"c.connection_type",speed:"pkg.speed_mbps",monthly:"c.monthly_bill",advance:"advance",paymentDate:"(SELECT MAX(py.payment_date) FROM payments py JOIN invoices i ON i.id=py.invoice_id AND i.customer_id=py.customer_id WHERE py.customer_id=c.id AND lower(py.payment_status)='completed' AND i.archived_at IS NULL AND i.status IN ('paid','unpaid','partial','overdue'))"};
 const allowedSort:Record<string,boolean>={...ledgerFields,presence:ledgerPermitted(["M.Status / Last Seen"]),state:canViewBillingStatus&&ledgerPermitted(["Due","Received","B.Status"])};
 const sort=Object.prototype.hasOwnProperty.call(sortMap,sortKey)?sortKey:"";
 if(sort&&!allowedSort[sort])throw new Response("Sort permission required",{status:403});
 const balanceQuery=`invoice_balances AS (
    SELECT i.customer_id,i.id,i.status,ROUND(i.amount*100) AS amount_cents,
     COALESCE(SUM(ROUND(py.amount*100)+ROUND(COALESCE(py.discount_amount,0)*100)),0) AS settled_cents,
     COALESCE(SUM(ROUND(py.amount*100)+ROUND(COALESCE(py.advance_amount,0)*100)),0) AS received_cents
    FROM invoices i JOIN scoped_clients scoped ON scoped.id=i.customer_id
    LEFT JOIN payments py ON py.invoice_id=i.id AND py.customer_id=i.customer_id AND lower(py.payment_status)='completed'
    WHERE i.archived_at IS NULL AND i.status IN ('paid','unpaid','partial','overdue')
    GROUP BY i.id,i.customer_id,i.status,i.amount
   ), customer_balances AS (
    SELECT scoped.id,
     COALESCE(SUM(CASE WHEN invoice.status IN ('unpaid','partial','overdue') THEN MAX(invoice.amount_cents-invoice.settled_cents,0) ELSE 0 END),0) AS due_cents,
     COALESCE(SUM(invoice.received_cents),0) AS received_cents,
     COUNT(CASE WHEN invoice.status='paid' OR invoice.amount_cents>0 THEN 1 END) AS billable_count,
     MAX(CASE WHEN invoice.status IN ('unpaid','partial','overdue') AND invoice.settled_cents>0 AND invoice.amount_cents>invoice.settled_cents THEN 1 ELSE 0 END) AS partly_settled
    FROM scoped_clients scoped LEFT JOIN invoice_balances invoice ON invoice.customer_id=scoped.id GROUP BY scoped.id
   ) SELECT id,due_cents/100.0 AS due,received_cents/100.0 AS received,
    CASE WHEN partly_settled=1 THEN 'partial' WHEN due_cents>0 THEN 'unpaid'
     WHEN billable_count>0 THEN 'paid' ELSE 'no-invoice' END AS payment_status
   FROM customer_balances`;
 const byBalance=sort==="state"||sort==="due"||sort==="received";
 const sortJoin=byBalance?" LEFT JOIN (WITH scoped_clients AS (SELECT c.id FROM customers c WHERE c.archived_at IS NULL"+scope+"), "+balanceQuery+") sort_balance ON sort_balance.id=c.id":"";
 const orderBy=sort?sortMap[sort]+" "+sortDir+",c.id DESC":"c.id DESC";
 const ledgerProjection=[ledgerFields.billState&&!networkView?"c.billing_status,":"",ledgerFields.name&&hasPermission(session,"customers.view")?"CASE WHEN substr(c.customer_photo_key,1,10)='customers/' AND length(c.customer_photo_key)>10 THEN 1 ELSE 0 END AS has_profile_photo,":"",ledgerFields.address?"c.address,":"",ledgerFields.clientType?"c.client_type,":"",ledgerFields.speed?"pkg.speed_mbps,":"",ledgerFields.monthly?"c.monthly_bill,":"",ledgerFields.advance?"(SELECT SUM(py.advance_amount) FROM payments py WHERE py.customer_id=c.id AND lower(py.payment_status)='completed') AS advance,":""].join("");
 const result=await db.prepare(presenceQuery+"SELECT "+ledgerProjection+"c.id,c.name,c.phone,c.client_code,c.username,c.server_name,c.protocol_type,c.connection_type,c.mikrotik_profile,pkg.name AS package_name,"+(canViewExpiry?"c.expire_date,":"")+"b.name AS box_name,sz.name AS sub_zone_name,z.name AS zone_name,"+live+" AS live_status,"+lastSeen+from+" LEFT JOIN packages pkg ON pkg.id=c.package_id"+sortJoin+where+(f.status?" AND "+live+"=?":"")+" ORDER BY "+orderBy+" LIMIT "+pageSize+" OFFSET ?").bind(...presenceArgs,...(byBalance?scopeArgs:[]),...args,...(f.status?[f.status]:[]),(currentPage-1)*pageSize).all<Client>();
 const clients=result.results||[];
 if(ledgerFields.vat)await fillIssuedVat(db,session,clients);
 if(canViewBillingStatus&&clients.length){
  // Only enrich this already scoped page. Recheck scope in the same statement
  // and join payments by both invoice and customer so a mismatched legacy entry
  // cannot change another subscriber's balance. Pending payments never settle it.
  for(let offset=0;offset<clients.length;offset+=90){
   const batch=clients.slice(offset,offset+90),ids=batch.map(client=>client.id);
   type PaymentSummary={id:number;due:number;received:number;payment_status:NonNullable<Client["payment_status"]>};
   const balances=await db.prepare(`WITH scoped_clients AS (
    SELECT c.id FROM customers c WHERE c.archived_at IS NULL AND c.id IN (${ids.map(()=>"?").join(",")})${scope}
   ), ${balanceQuery}`).bind(...ids,...scopeArgs).all<PaymentSummary>();
   const byId=new Map<number,PaymentSummary>((balances.results||[]).map((row:PaymentSummary)=>[row.id,row]));
   for(const client of batch){const balance=byId.get(client.id);if(balance){client.due=balance.due;client.received=balance.received;client.payment_status=balance.payment_status;}}
   if(canViewPaymentMetadata){
    type Receipt={customer_id:number;payment_method:string|null;payment_date:string|null};
    const receipts=await db.prepare(`SELECT customer_id,payment_method,payment_date FROM (
     SELECT py.customer_id,py.payment_method,py.payment_date,
      ROW_NUMBER() OVER(PARTITION BY py.customer_id ORDER BY py.payment_date DESC,py.id DESC) receipt_rank
     FROM payments py JOIN invoices i ON i.id=py.invoice_id AND i.customer_id=py.customer_id
     JOIN customers c ON c.id=py.customer_id
     WHERE c.archived_at IS NULL AND c.id IN (${ids.map(()=>"?").join(",")})${scope}
      AND i.archived_at IS NULL AND i.status IN ('paid','unpaid','partial','overdue') AND lower(py.payment_status)='completed'
    ) WHERE receipt_rank=1`).bind(...ids,...scopeArgs).all<Receipt>();
    const receiptsById=new Map<number,Receipt>((receipts.results||[]).map((receipt:Receipt)=>[receipt.customer_id,receipt]));
    for(const client of batch){const receipt=receiptsById.get(client.id);client.last_payment=receipt?.payment_date||null;client.payment_method=receipt?.payment_method||null;}
   }
  }
 }
 const network=await loadClientNetworkObservations(db,clients.map(c=>c.id),{staffId:session.staffId,allBranches:admin},admin,Date.now(),true,networkView&&canSearchMac);
 for(const client of clients){client.network=network.observations.get(client.id);client.online_since=null;}
 if(canNetworkDetails){
  const history=await loadClientConnectionHistory(db,clients.map(c=>c.id),{staffId:session.staffId,allBranches:admin},Date.now(),env);
  for(const client of clients){const evidence=history.get(client.id);client.connection_history=evidence;client.online_since=evidence?.currentSessionStartedAt??null;}
 }
 if(canOlt&&clients.length&&olts.length){
  const ids=clients.map(c=>c.id),lookup=new Map<number,string>();
  for(let offset=0;offset<ids.length;offset+=90){
   const batch=ids.slice(offset,offset+90);
   const mapped=await db.prepare("SELECT pc.customer_id,MIN(p.device_id) AS device_id FROM pon_port_customers pc JOIN olt_pon_ports p ON p.id=pc.pon_port_id JOIN network_devices d ON d.id=p.device_id WHERE pc.customer_id IN ("+batch.map(()=>"?").join(",")+") AND (d.device_type='olt' OR (d.device_type IS NULL AND lower(d.type)='olt')) AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=? AND s.branch_id=d.branch_id AND (s.pop_id IS NULL OR s.pop_id=d.pop_id))) "+(f.olt?" AND p.device_id=? ":"")+"GROUP BY pc.customer_id").bind(...batch,admin?1:0,session.staffId,...(f.olt?[Number(f.olt)]:[])).all<{customer_id:number;device_id:number}>();
   for(const row of mapped.results||[])lookup.set(row.customer_id,olts.find(d=>d.id===row.device_id)?.name||"—");
  }
  for(const c of clients)c.olt_name=lookup.get(c.id)||null;
 }
 // The compact view reuses exactly the existing authorized customer page.
 // Read ONU observations only for a permitted, explicit compact view, never
 // by a user-supplied customer ID, and reuse the existing verified identity guard.
 let compactOpticalAvailable=true;
 if(networkView&&canReadCompactOptical&&clients.length){
  const found=new Map<number,CompactOptical>();
  try{
   for(let offset=0;offset<clients.length;offset+=90){
    const ids=clients.slice(offset,offset+90).map(c=>c.id);
    const result=await db.prepare(`SELECT m.customer_id,d.name AS olt_name,o.pon_port_key,o.onu_key,o.rx_power_dbm,o.status,o.last_seen_at,m.router_bridge_interface,m.router_vlan_id
      FROM nms_onu_pppoe_mappings m JOIN customers c ON c.id=m.customer_id
      LEFT JOIN packages p ON p.id=c.package_id
      JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id) AND r.is_active=1
      JOIN nms_olt_onus o ON o.id=m.onu_id JOIN network_devices d ON d.id=o.olt_device_id
      WHERE m.customer_id IN (${ids.map(()=>"?").join(",")}) AND ${VERIFIED_CUSTOMER_ONU_SQL}${scope}`)
      .bind(...ids,admin?1:0,session.staffId,...scopeArgs).all<CompactOptical>();
    for(const row of result.results||[])found.set(row.customer_id,row);
   }
   for(const c of clients){const row=found.get(c.id);if(row)c.compactOptical=row;}
  }catch{compactOpticalAvailable=false;}
 }
 const ledgerNetwork=allowedLedgerNetwork(canNetworkDetails&&ledgerPermitted(["Server","M.Status / Last Seen"])&&ledgerFieldOn(actionView,"c19"),canSearchMac&&ledgerPermitted(["Device MAC / Serial"]),admin,canReadCompactOptical&&actionView.items.some(i=>i.id==="laser"),ledgerFields.speed);
 if(!networkView&&canViewPayments&&canViewBillingStatus&&ledgerFields.billState)
  await loadPendingCollections(db,session,clients);
 if(!networkView)await fillLedgerNetwork(db,clients,{staffId:session.staffId,allBranches:admin},ledgerNetwork,url.searchParams.get("ledger_info"));
 return {ledgerNetwork,ledgerFields,preferenceOwner:String((env as {PAYMENT_POLICY_TENANT_ID?:string}).PAYMENT_POLICY_TENANT_ID||url.hostname)+":"+session.staffId,pageSize,allowedSort,sort,sortDir,networkView,canReadCompactOptical,compactOpticalAvailable,canSearchMac,networkSearchUnavailable,interfaceSourceUnavailable,clients,stats,options:{interfaces:interfaceOptions,olts,zones:zonesR.results||[],subZones:subZonesR.results||[],boxes:boxesR.results||[],servers:(serversR.results||[]).map(o=>o.value),protocols:(protocolsR.results||[]).map(o=>o.value),types:(typesR.results||[]).map(o=>o.value)},
         f,matching,currentPage,totalPages,actionView,canOlt,canCreateClient,canAccounting,canInternet,canNetworkDetails,canViewBillingStatus,canViewExpiry,canViewPaymentMetadata,canPay,canViewPayments,canEditPayment,canViewAllocatedIp:admin,availability:network.availability};
}
function bd(v:string|null){
 if(!v)return "—";
 const n=v.replace(" ","T"),d=new Date(/(?:Z|[+-]\d\d:\d\d)$/.test(n)?n:n+"Z");
 return Number.isFinite(d.getTime())?d.toLocaleString("en-GB",{timeZone:"Asia/Dhaka",day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit",hour12:false}):"—";
}
const monitoringStyles=`
.ocm-page{--ocm-paper:var(--jos-paper,#fff);--ocm-soft:var(--jos-wash,#edf4ff);--ocm-ink:var(--jos-ink,#142440);--ocm-muted:var(--jos-muted,#64748b);--ocm-line:var(--jos-line,#dce5f1);--ocm-accent:var(--jos-action,#1266ed);max-width:100%;min-width:0;color:var(--ocm-ink);font-size:13px;line-height:1.4}
.ocm-page *{box-sizing:border-box}.ocm-page :is(h1,h2,p,dl){margin:0}.ocm-page a{text-decoration:none}.ocm-page a:hover{text-decoration:underline}.ocm-muted{color:var(--ocm-muted)}.ocm-sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.ocm-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}.ocm-heading h1{font-size:22px;line-height:1.2;font-weight:800}.ocm-live-note{display:flex;align-items:center;gap:7px;margin-top:8px!important;font-size:11px;color:var(--ocm-muted)}.ocm-live-note:before{content:"";width:6px;height:6px;border-radius:50%;background:var(--ocm-accent);flex:none}.ocm-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.ocm-page .ocm-btn{display:inline-flex;justify-content:center;align-items:center;gap:6px;min-height:34px;padding:7px 10px;border:1px solid var(--ocm-line);border-radius:7px;background:var(--ocm-paper);color:var(--ocm-ink);font-family:inherit;font-size:11px;line-height:1.3;font-weight:700;cursor:pointer;text-align:center;text-decoration:none}.ocm-page .ocm-btn-primary{background:var(--ocm-accent);color:var(--jos-action-text,#fff);border-color:transparent}.ocm-page .ocm-btn:disabled{opacity:.65;cursor:wait}.ocm-page :is(a,button,summary,input,select):focus-visible{outline:2px solid var(--ocm-accent);outline-offset:3px}
.ocm-page .ocm-refresh-control[aria-disabled=true]{opacity:.65;cursor:wait}.ocm-refresh-icon{display:inline-grid;place-items:center;flex:0 0 1em;width:1em;height:1em;line-height:1}.ocm-refresh-icon[data-refreshing]{animation:ocm-refresh-spin .9s linear infinite}@keyframes ocm-refresh-spin{to{transform:rotate(360deg)}}@media(prefers-reduced-motion:reduce){.ocm-refresh-icon[data-refreshing]{animation:none}}
.ocm-stats{grid-template-columns:repeat(4,minmax(0,1fr))}.ocm-stat[aria-current=page]{border-color:var(--ocm-accent);box-shadow:0 0 0 1px var(--ocm-accent)}.ocm-stat[data-status=online] .roster-kpi-icon{color:#169647;background:#e2f8e8}.ocm-stat[data-status=offline] .roster-kpi-icon{color:#dc3c5b;background:#ffe8ed}.ocm-stat[data-status=unknown] .roster-kpi-icon{color:#b98408;background:#fff5d4}
.ocm-filters{margin:10px 0;min-width:0}.ocm-filter-form{display:grid;grid-template-columns:minmax(0,1fr) auto 36px;align-items:center;gap:7px}.ocm-quick-filters{display:grid;grid-template-columns:minmax(150px,1fr) repeat(2,minmax(90px,.4fr)) 36px;gap:6px;min-width:0}.ocm-field{display:grid;gap:5px;min-width:0;font-size:11px;font-weight:600;color:var(--ocm-muted)}.ocm-search-field{position:relative}.ocm-search-field kbd{position:absolute;right:9px;top:11px;font-size:9px;pointer-events:none;color:var(--ocm-muted)}.ocm-page .ocm-input{font:inherit;font-size:11px;line-height:1.4;font-weight:400;width:100%;min-width:0;height:36px;padding:7px 9px;border:1px solid var(--ocm-line);border-radius:8px;background:var(--ocm-paper);color:var(--ocm-ink)}.ocm-search-field .ocm-input{padding-right:49px}.ocm-page .ocm-input::placeholder{color:var(--ocm-muted);opacity:1}.ocm-search-submit{width:36px!important;min-height:36px!important;padding:0!important}.ocm-tabs{flex-wrap:nowrap;gap:5px}.ocm-tabs a{min-height:36px;padding:6px 8px;font-size:11px}
.ocm-advanced{position:relative;min-width:0}.ocm-advanced>summary{display:flex;align-items:center;justify-content:center;position:relative;width:36px;height:36px;border:1px solid var(--ocm-line);border-radius:8px;background:var(--ocm-paper);font-size:17px;cursor:pointer;list-style:none}.ocm-advanced>summary::-webkit-details-marker{display:none}.ocm-filter-count{position:absolute;right:-4px;top:-5px;background:var(--ocm-accent);color:var(--jos-action-text,#fff);border-radius:10px;padding:0 4px;font-size:9px;line-height:14px}.ocm-advanced-panel{position:absolute;z-index:40;top:calc(100% + 6px);right:0;width:min(680px,calc(100vw - 40px));padding:12px;border:1px solid var(--ocm-line);border-radius:10px;background:var(--ocm-paper);box-shadow:0 8px 24px #17305120}.ocm-filter-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}.ocm-filter-tools{display:flex;gap:8px;justify-content:flex-end;align-items:center;margin-top:12px}.ocm-filter-tools>a{font-size:11px;color:var(--ocm-muted)}.ocm-active-filters{grid-column:1/-1;display:flex;gap:6px;flex-wrap:wrap}.ocm-active-filters a{display:inline-flex;align-items:center;gap:8px;padding:4px 8px;font-size:10px;border:1px solid var(--ocm-line);border-radius:7px;background:var(--ocm-paper);color:var(--ocm-ink);max-width:100%;overflow-wrap:anywhere}.ocm-active-filters a>span:last-child{font-size:14px}
.ocm-results{overflow:visible;min-width:0}.ocm-phone{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.ocm-whatsapp{display:inline-flex;align-items:center;justify-content:center;min-width:18px;min-height:18px}.ocm-identity{display:grid;gap:2px;min-width:0}.ocm-identity small{font-size:10px;color:var(--ocm-muted);overflow-wrap:anywhere}.ocm-code{display:flex;align-items:center;gap:4px;flex-wrap:wrap}.ocm-copy{border:0;background:transparent;color:var(--ocm-accent);font-size:10px;padding:1px;line-height:1;cursor:pointer}.ocm-optical{font-size:10px;margin-top:2px}.ocm-status{display:inline-flex;align-items:center;max-width:100%;font-size:10px;line-height:1.3;font-weight:700;border-radius:20px;padding:2px 9px;background:var(--ocm-soft);color:var(--ocm-muted);white-space:nowrap}.ocm-status[data-status=online]{color:#166534;background:#e6f7ed}.ocm-status[data-status=offline]{color:#b42335;background:#ffedf0}.ocm-status[data-status=unknown]{color:var(--ocm-muted);background:var(--ocm-soft)}.j-shell[data-theme=dark] .ocm-status[data-status=online]{color:#9ae7c1;background:#173f35}.j-shell[data-theme=dark] .ocm-status[data-status=offline]{color:#ffb4c6;background:#482b3b}
.ocm-rate{display:flex;gap:8px;font-size:10px;line-height:1.4;margin-top:2px}.ocm-rate strong{font-weight:650;font-variant-numeric:tabular-nums;white-space:nowrap}.ocm-down{color:var(--ocm-accent)}.ocm-up{color:#159457}.ocm-traffic-meta{font-size:10px;margin-top:2px}.ocm-observation{color:var(--ocm-muted);font-size:10px}.ocm-payment-main{display:flex;align-items:center;gap:4px 6px;flex-wrap:wrap}.ocm-payment-value{font-size:12px;font-weight:800}.ocm-payment-value[data-payment=paid]{color:#198754}.ocm-payment-value[data-payment=unpaid]{color:#d22c4f}.ocm-payment-value[data-payment=partial]{color:#b5790b}.ocm-payment-value[data-payment=no-invoice]{font-size:11px;font-weight:600;color:var(--ocm-muted)}.ocm-payment-date{font-size:10px;color:var(--ocm-muted);white-space:nowrap}.ocm-expiry{display:inline-flex;gap:4px;font-size:10px;margin-top:4px;color:#15803d}.ocm-expiry.expired{color:#c52c48}.ocm-expiry.unknown{color:var(--ocm-muted)}.j-shell[data-theme=dark] .ocm-payment-value[data-payment=paid],.j-shell[data-theme=dark] .ocm-expiry{color:#8ee0b5}.j-shell[data-theme=dark] .ocm-payment-value[data-payment=unpaid],.j-shell[data-theme=dark] .ocm-expiry.expired{color:#ff9cb5}.j-shell[data-theme=dark] .ocm-payment-value[data-payment=partial]{color:#f7ce77}
.ocm-details{position:relative;margin-top:2px;min-width:0}.ocm-details>summary{display:inline-flex;align-items:center;gap:4px;cursor:pointer;font-size:10px;color:var(--ocm-muted);list-style:none}.ocm-details>summary::-webkit-details-marker{display:none}.ocm-details>summary:after{content:"⌄"}.ocm-details[open]>summary:after{content:"⌃"}.ocm-details>div{position:absolute;z-index:30;top:100%;left:0;width:230px;max-width:calc(100vw - 40px);padding:10px;background:var(--ocm-paper);border:1px solid var(--ocm-line);border-radius:9px;box-shadow:0 8px 24px #17305120}.ocm-monitor-link{display:inline-flex;align-items:center;gap:5px;min-height:28px;font-size:11px;font-weight:700;color:var(--ocm-accent)}.ocm-detail-grid{display:grid;gap:8px;margin-top:8px!important}.ocm-detail-grid>div{min-width:0}.ocm-detail-grid dt{color:var(--ocm-muted);font-size:10px}.ocm-detail-grid dd{margin:2px 0 0;overflow-wrap:anywhere;font-size:11px}.ocm-detail-grid small{display:block;color:var(--ocm-muted);font-size:10px;margin-top:2px}
.ocm-empty{padding:28px 16px;text-align:center;color:var(--ocm-muted);font-size:13px}.ocm-pagination{margin-top:4px}.ocm-source{margin-top:12px;padding:2px 12px;border:1px solid var(--ocm-line);border-radius:10px;color:var(--ocm-muted);font-size:11px;background:var(--ocm-paper)}.ocm-source>summary{cursor:pointer;min-height:32px;display:flex;align-items:center;gap:8px;font-weight:650}.ocm-source>summary:after{content:"⌄";margin-left:auto}.ocm-source[open]>summary:after{content:"⌃"}.ocm-source>div{padding:2px 0 10px;display:grid;gap:8px}.ocm-source a{color:var(--ocm-accent);text-decoration:underline}.ocm-notice{margin:8px 0!important;padding:8px 12px;border:1px solid var(--ocm-line);border-radius:8px;background:var(--ocm-soft);color:var(--ocm-muted);font-size:11px}.ocm-copy-notice:empty{display:none}.ocm-copy-notice{position:fixed;bottom:16px;right:16px;z-index:50;padding:8px 12px;border:1px solid var(--ocm-line);border-radius:8px;background:var(--ocm-paper)}
@media(min-width:1201px){.j-shell .j-content .ocm-page .client-roster-table [data-roster-group=actions]{width:82px}}
@media(max-width:1200px){.ocm-details>div{position:static;width:auto;max-width:100%;margin-top:5px;box-shadow:none}.ocm-details>summary{min-height:24px}.ocm-filter-form{grid-template-columns:minmax(0,1fr) 36px}.ocm-quick-filters{grid-column:1/-1}.ocm-tabs{justify-self:start}.ocm-advanced{justify-self:end}.ocm-page .ocm-stats{grid-template-columns:repeat(4,minmax(0,1fr))}}
@media(max-width:600px){.ocm-heading{gap:12px}.ocm-heading>.ocm-actions{width:100%;justify-content:flex-end}.ocm-page .ocm-stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.ocm-quick-filters{grid-template-columns:repeat(2,minmax(0,1fr)) 36px}.ocm-search-field{grid-column:1/3}.ocm-quick-filters>.ocm-search-submit{grid-column:3;grid-row:1}.ocm-quick-filters>.ocm-field:not(.ocm-search-field){grid-row:2}.ocm-quick-filters>.ocm-field:nth-last-child(2){grid-column:2/4}.ocm-search-field .ocm-input{font-size:16px;padding-right:9px}.ocm-search-field kbd{display:none}.ocm-tabs{width:auto}.ocm-tabs a{padding:6px;font-size:10px}.ocm-filter-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.ocm-pagination{flex-wrap:wrap}.ocm-page .roster-name{font-size:14px}}
.ocm-compact-wrap{--compact-paper:#fff;--compact-ink:#19364d;--compact-muted:#64798d;--compact-border:#dce5ee;--compact-surface:#f3f7fb;border:1px solid var(--compact-border);border-radius:9px;background:var(--compact-paper);color:var(--compact-ink);min-width:0}
.j-shell[data-theme="dark"] .ocm-compact-wrap{--compact-paper:#132336;--compact-ink:#e5edf5;--compact-muted:#a8bbce;--compact-border:#2c4259;--compact-surface:#192c40}
.ocm-compact-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px;border-bottom:1px solid var(--compact-border);flex-wrap:wrap}.ocm-compact-toolbar strong{font-size:15px}
/* BEGIN owner-freeze: connection-monitoring-compact-badge-exclusion */
.ocm-compact-wrap small:not(.connection-status-badge){display:block;color:var(--compact-muted);font-size:11px;margin-top:3px}
/* END owner-freeze: connection-monitoring-compact-badge-exclusion */

.ocm-list-view-settings{display:inline-flex;align-items:center;gap:5px;flex-wrap:wrap;min-width:0}.ocm-list-view-settings>.list-columns>summary,.ocm-list-view-settings>.roster-page-more>summary{display:inline-flex;align-items:center;justify-content:center;min-height:34px;padding:5px 9px;border:1px solid var(--ocm-line,var(--ref-line,#dce5f1));border-radius:7px;background:var(--ocm-paper,var(--ref-white,#fff));color:inherit;font-size:12px;cursor:pointer;list-style:none}.ocm-list-view-settings>.roster-page-more>summary{width:34px;padding:0;font-size:18px}.ocm-list-view-settings .list-column-options{right:0;left:auto;max-width:min(310px,calc(100vw - 32px));z-index:1200}.ocm-list-view-settings .roster-menu-panel>a{display:block;min-height:34px;padding:7px 9px;text-decoration:none;color:inherit;font-size:12px}.ocm-list-view-settings .roster-menu-panel>a:hover{background:var(--jos-wash,#edf4ff)}@media(max-width:600px){.ocm-list-view-settings>.list-columns>summary,.ocm-list-view-settings>.roster-page-more>summary{min-height:32px;font-size:11px}.ocm-list-view-settings>.roster-page-more>summary{font-size:17px}}
.ocm-column-menu{position:relative}.ocm-column-menu summary{cursor:pointer;border:1px solid var(--compact-border);border-radius:5px;padding:8px 11px;background:var(--compact-surface);font-size:12px;font-weight:600;list-style:none}.ocm-column-menu>div{position:absolute;right:0;top:calc(100% + 5px);z-index:20;background:var(--compact-paper);box-shadow:0 6px 18px #06192e24;border:1px solid var(--compact-border);border-radius:7px;min-width:210px;padding:9px}.ocm-column-menu label{display:flex;align-items:center;gap:7px;padding:6px;font-size:12px}.ocm-column-menu input{margin:0;accent-color:#1689d5}
.ocm-compact-scroll{overflow-x:auto;max-width:100%}.ocm-compact-wrap table{border-collapse:collapse;width:100%;min-width:660px;text-align:left;font-size:12px;color:var(--compact-ink)}.ocm-compact-wrap th{background:var(--compact-surface);font-size:11px;color:var(--compact-muted);font-weight:650;padding:9px 11px;white-space:nowrap}.ocm-compact-wrap td{padding:8px 11px;border-top:1px solid var(--compact-border);vertical-align:middle;white-space:nowrap}.ocm-compact-wrap .roster-identity{min-width:140px}.ocm-compact-wrap .ocm-rate{white-space:nowrap}.ocm-optical-value{display:inline-block;border-radius:4px;background:#d9f6e8;color:#086c45;font-size:11px;padding:4px 6px}.ocm-optical-value[data-level="warning"]{background:#fff1ce;color:#8a5b05}.ocm-optical-value[data-level="unknown"]{background:var(--compact-surface);color:var(--compact-muted)}.ocm-optical-value[data-level="loss"]{background:#fee2e2;color:#991b1b}.j-shell[data-theme="dark"] .ocm-optical-value[data-level="loss"]{background:#4a1b25;color:#fecaca}.j-shell[data-theme="dark"] .ocm-optical-value[data-level="normal"]{background:#164a37;color:#b5f3d5}.j-shell[data-theme="dark"] .ocm-optical-value[data-level="warning"]{background:#4b3614;color:#ffdc97}
@media(max-width:600px){.ocm-compact-toolbar{padding:9px}.ocm-compact-toolbar strong{font-size:13px}.ocm-column-menu>div{left:0;right:auto}.ocm-compact-wrap td,.ocm-compact-wrap th{padding:8px}}

/* Reference control panel: one title, one filter bar, clear rows and a top-right column menu. */
.ocm-reference-panel .ocm-heading h1{font-size:clamp(21px,2.2vw,30px);letter-spacing:-.45px;color:var(--ocm-ink)}.ocm-reference-panel .ocm-router-context{margin:5px 0 0;font-weight:650;font-size:13px;color:var(--ocm-ink)}.ocm-reference-panel .ocm-filter-form{grid-template-columns:minmax(0,1fr) 36px auto;gap:8px;align-items:center}.ocm-reference-panel .ocm-quick-filters{grid-template-columns:minmax(150px,2fr) repeat(4,minmax(92px,1fr)) 36px;align-items:center;gap:8px}.ocm-reference-panel .ocm-quick-filters[data-compact-filters="3"]{grid-template-columns:minmax(150px,2fr) repeat(3,minmax(92px,1fr)) 36px}.ocm-reference-panel .ocm-quick-filters[data-compact-filters="2"]{grid-template-columns:minmax(150px,2fr) repeat(2,minmax(92px,1fr)) 36px}.ocm-reference-panel .ocm-quick-filters .ocm-input{font-size:13px;min-height:39px;height:39px;border-radius:6px}.ocm-reference-panel .ocm-search-submit{height:39px}.ocm-reference-panel .ocm-column-menu{color:var(--ocm-ink);--compact-border:var(--ocm-line);--compact-paper:var(--ocm-paper);--compact-surface:var(--ocm-soft);justify-self:end}.ocm-reference-panel .ocm-column-menu summary{white-space:nowrap;min-height:38px;box-sizing:border-box;background:var(--ocm-paper);border:1px solid var(--ocm-line);font-size:13px;display:flex;align-items:center;gap:8px}.ocm-reference-panel .ocm-column-menu>div{z-index:90;width:224px;max-width:calc(100vw - 32px);box-sizing:border-box}.ocm-reference-panel .ocm-column-menu label{font-size:13px;min-height:27px}.ocm-reference-panel .ocm-compact-wrap{border-radius:11px;padding:12px;box-sizing:border-box}.ocm-reference-panel .ocm-compact-wrap table{min-width:900px;font-size:13px}.ocm-reference-panel .ocm-compact-wrap thead th{color:var(--compact-ink);padding:11px 12px;font-size:12px;font-weight:700}.ocm-reference-panel .ocm-compact-wrap thead th:first-child{border-radius:7px 0 0 7px}.ocm-reference-panel .ocm-compact-wrap thead th:last-child{border-radius:0 7px 7px 0}.ocm-reference-panel .ocm-compact-wrap td{padding:15px 12px;border-bottom:1px solid var(--compact-border);border-top:0}.ocm-reference-panel .ocm-reference-client{display:grid;gap:3px;justify-items:start;min-width:145px}.ocm-reference-panel .ocm-reference-client .roster-name{font-size:14px;color:var(--compact-ink);font-weight:700}.ocm-reference-panel .ocm-reference-username{background:var(--compact-surface);color:var(--compact-ink);border-radius:14px;padding:2px 8px;font-size:12px}.ocm-reference-panel .ocm-reference-index{color:var(--compact-muted);font-variant-numeric:tabular-nums}.ocm-reference-panel .ocm-rate{display:grid;gap:3px;font-size:12px}.ocm-reference-panel .ocm-optical-value{font-size:12px;padding:5px 10px;border-radius:14px}.ocm-reference-panel .ocm-status{border-radius:14px;padding:5px 9px}.ocm-reference-panel .ocm-reference-actions{display:flex;align-items:center;gap:6px}.ocm-reference-panel .ocm-pagination{justify-content:space-between}
@media(max-width:1050px){.ocm-reference-panel .ocm-filter-form{grid-template-columns:minmax(0,1fr) 36px auto}.ocm-reference-panel .ocm-quick-filters{grid-column:1/-1}.ocm-reference-panel .ocm-advanced{grid-column:2}.ocm-reference-panel .ocm-column-menu{grid-column:3}}
@media(max-width:600px){.ocm-reference-panel .ocm-filter-form{grid-template-columns:minmax(0,1fr) 36px auto}.ocm-reference-panel .ocm-quick-filters[data-compact-filters]{grid-template-columns:repeat(2,minmax(0,1fr)) 36px;gap:6px}.ocm-reference-panel .ocm-quick-filters>.ocm-field:not(.ocm-search-field){grid-row:auto;grid-column:auto}.ocm-reference-panel .ocm-quick-filters>.ocm-field:nth-last-child(2){grid-column:1/-1}.ocm-reference-panel .ocm-search-field{grid-column:1/3}.ocm-reference-panel .ocm-quick-filters>.ocm-search-submit{grid-column:3;grid-row:1}.ocm-reference-panel .ocm-column-menu>div{right:0;left:auto}.ocm-reference-panel .ocm-compact-wrap{padding:6px}.ocm-reference-panel .ocm-compact-wrap td{padding:11px 9px}}
@media(prefers-reduced-motion:reduce){.ocm-page *{scroll-behavior:auto}}
`;
export default function OnlineClientMonitoring(){
 const language=useContext(UiLanguageContext);
 const tr=(text:string)=>translateText(text,language);
 const {ledgerNetwork,ledgerFields:publishedFields,preferenceOwner,pageSize=100,allowedSort,sort,sortDir,networkView=false,canReadCompactOptical=false,compactOpticalAvailable=true,canSearchMac=false,networkSearchUnavailable=false,interfaceSourceUnavailable=false,clients,stats,options,f,matching,currentPage,totalPages,actionView,canOlt,canCreateClient,canAccounting,canInternet,canNetworkDetails,canViewBillingStatus,canViewExpiry,canViewPaymentMetadata,canPay,canViewPayments,canEditPayment,canViewAllocatedIp,availability}=useLoaderData<typeof loader>();
 // A partial or legacy field map must not restore billing headings or extras
 // after the independent financial grant was removed.
 const ledgerFields=canViewBillingStatus?publishedFields:{...publishedFields,billState:false,
  monthly:false,received:false,vat:false,due:false,advance:false,paymentDate:false,expire:false};
 const revalidator=useRevalidator(),navigation=useNavigation();
 const [detailRow,setDetailRow]=useState<number|null>(null);
 const [selected,setSelected]=useState<number[]>([]),[copyNotice,setCopyNotice]=useState("");
 const defaultCompactColumns=["router","olt","switch","optical","traffic"];
 const [compactColumns,setCompactColumns]=useState<string[]>(defaultCompactColumns);
 useStaffListRefresh({revalidator,navigation,root:".ocm-page",revision:clients});
 useEffect(()=>{setSelected(previous=>canInternet?previous.filter(id=>clients.some(client=>client.id===id)):[]);},[clients,canInternet]);
 const copy=async(value:string)=>{try{await navigator.clipboard.writeText(value);setCopyNotice(tr("Copied"));}catch{setCopyNotice(tr("Copy unavailable"));}};
 const ipState=(value:ClientNetworkObservation["ip_state"]|undefined)=>tr(value==="live"?"Fresh PPPoE sample":value==="stale"?"Stale accounting":value==="ambiguous"?"Multiple active sessions":value==="offline"?"Session no longer current":value==="unavailable"?"Accounting unavailable":"Waiting for accounting");
 const rate=(value:number|null|undefined)=>value===null||value===undefined?"—":(value/1_000_000).toLocaleString("en-BD",{maximumFractionDigits:1})+" Mbps";
 const money=(value:number|undefined)=>value==null?"—":displayBdt(value, {maximumFractionDigits:2});
 const shortDate=(value:string|null|undefined)=>{const day=String(value||"").slice(0,10),date=new Date(day+"T00:00:00Z");return Number.isFinite(date.getTime())?date.toLocaleDateString(language==="bn"?"bn-BD":"en-GB",{day:"2-digit",month:"short",timeZone:"UTC"}):"—";};
 const expiry=(client:Client)=>{const day=String(client.expire_date||"").slice(0,10),end=Date.parse(day+"T00:00:00Z"),today=Date.parse(new Date(Date.now()+6*3600000).toISOString().slice(0,10)+"T00:00:00Z");const days=Number.isFinite(end)?Math.round((end-today)/86400000):null;return <span className={"ocm-expiry "+(days==null?"unknown":days<0?"expired":"future")} title={client.expire_date||tr("Not set")}>{tr("Exp")}: {shortDate(client.expire_date)}{days!==null?" · "+(days<0?tr("Expired"):days+"d"):""}</span>;};
 const pageLink=(page:number,status=f.status)=>{const p=new URLSearchParams();if(sort){p.set("sort",sort);p.set("dir",sortDir.toLowerCase())}if(pageSize!==100)p.set("limit",String(pageSize));for(const [k,v] of Object.entries(f))if(v&&k!=="status")p.set(k,v);if(status)p.set("status",status);if(networkView)p.set("view","network");p.set("page",String(page));return "/network/online-clients?"+p.toString();};
 const changeView=(compact:boolean)=>{const p=new URLSearchParams();if(sort){p.set("sort",sort);p.set("dir",sortDir.toLowerCase())}if(pageSize!==100)p.set("limit",String(pageSize));for(const [k,v] of Object.entries(f))if(v)p.set(k,v);if(compact)p.set("view","network");p.set("page",String(currentPage));return "/network/online-clients?"+p.toString();};
 const select=(name:string,values:{value:string;label:string}[],all:string)=><select name={name} className="ocm-input" defaultValue={String(f[name as keyof typeof f]||"")} key={name+":"+f[name as keyof typeof f]}><option value="">{tr(all)}</option>{values.map(v=><option key={v.value} value={v.value}>{v.label}</option>)}</select>;
 const nameOpt=(items:Option[])=>items.map(i=>({value:String(i.id),label:i.name})),stringOpt=(items:string[])=>items.map(i=>({value:i,label:i}));
 const filterFields=[
   {name:"server",label:"Server",values:stringOpt(options.servers),all:"All Servers"},
   ...(networkView&&canReadCompactOptical?[{name:"interface",label:"Recorded router interface",values:stringOpt(options.interfaces||[]),all:"All recorded interfaces"}]:[]),
   {name:"zone",label:"ZONE",values:nameOpt(options.zones),all:"All Zones"},
   {name:"protocol",label:"PROTOCOL",values:stringOpt(options.protocols),all:"All Protocols"},
   {name:"sub_zone",label:"SUB ZONE",values:nameOpt(options.subZones),all:"All Sub Zones"},
   {name:"box",label:"BOX",values:nameOpt(options.boxes),all:"All Boxes"},
   {name:"connection_type",label:"CONNECTION TYPE",values:stringOpt(options.types),all:"All Connection Types"},
   ...(canOlt?[{name:"olt",label:"OLT",values:nameOpt(options.olts),all:"All OLTs"}]:[])
 ];
 const primaryFields=networkView?filterFields.filter(field=>["server","interface","olt"].includes(field.name)):filterFields.slice(0,2),advancedFields=filterFields.filter(field=>!primaryFields.includes(field)),activeFilters=filterFields.filter(field=>f[field.name as keyof typeof f]),activeAdvanced=advancedFields.filter(field=>f[field.name as keyof typeof f]);
 const removeFilter=(name:string)=>{const p=new URLSearchParams();if(sort){p.set("sort",sort);p.set("dir",sortDir.toLowerCase())}if(pageSize!==100)p.set("limit",String(pageSize));for(const [key,value] of Object.entries(f))if(value&&key!==name)p.set(key,value);if(networkView)p.set("view","network");return "/network/online-clients"+(p.size?"?"+p.toString():"");};
 const statusBadge=(client:Client)=><ConnectionDuration status={client.live_status} since={canNetworkDetails?(client.live_status==="online"?client.online_since:client.live_status==="offline"?client.offline_since:undefined):undefined} history={canNetworkDetails?client.connection_history:undefined} presentation="status" neverLabel={tr("Never connected")}/>;
 const identity=(client:Client)=><><div className="roster-identity"><RosterPhoto id={client.id} name={String(client.name||"C")} photo={Number(client.has_profile_photo)===1} className="roster-avatar"/><div className="ocm-identity"><Link className="roster-name" to={"/customers/"+client.id}>{client.name}</Link><small className="ocm-code">PPP: <ClientRemoteIpLink ip={client.network?.live_pppoe_ip} state={client.network?.ip_state}>{client.username||"—"}</ClientRemoteIpLink>{client.username&&<button type="button" className="ocm-copy" aria-label={tr("Copy PPPoE username")} onClick={()=>void copy(client.username!)}>⧉</button>}<span>· {tr("Code")}: {client.client_code||"—"}</span>{client.client_code&&<button type="button" className="ocm-copy" aria-label={tr("Copy customer code")} onClick={()=>void copy(client.client_code!)}>⧉</button>}</small></div></div>{canNetworkDetails&&<div className="ocm-optical"><ClientNetworkDetails customerId={client.id} allowed={canNetworkDetails}/></div>}</>;
 const sampleNote=(client:Client)=>client.network?.rate_sampled_at?tr("Traffic updated {time}").replace("{time}",bd(client.network.rate_sampled_at)):tr(client.network?.ip_state==="stale"?"Traffic sample is old":client.network?.ip_state==="live"?"Waiting for speed samples":"No current traffic sample")+(client.network?.ip_state==="stale"&&client.network.ip_checked_at?" · "+bd(client.network.ip_checked_at):"");
 const monitoringLink=(client:Client)=><Link className="ocm-monitor-link" data-menu-key="client-monitoring-profile" to={"/customers/"+client.id+"?tab=monitoring#customer-profile-monitoring"}>{tr("Monitoring")} <span aria-hidden="true">↗</span></Link>;
 const clientDetails=(client:Client)=><details className="ocm-details" data-erp-style="item:client-monitoring-details"><summary>{tr("Details")}</summary><div>{monitoringLink(client)}<dl className="ocm-detail-grid">
   <div><dt>{tr("Phone")}</dt><dd>{client.phone||"—"}</dd></div>
   <div><dt>{tr("Code / PPPoE")}</dt><dd>{client.client_code||"—"} / {client.username||"—"}</dd></div>
   <div><dt>{tr("Zone / Sub Zone / Box")}</dt><dd>{[client.zone_name,client.sub_zone_name,client.box_name].filter(Boolean).join(" / ")||"—"}</dd></div>
   <div><dt>{tr("Server / Protocol")}</dt><dd>{[client.server_name,client.protocol_type].filter(Boolean).join(" / ")||"—"}</dd></div>
   <div><dt>{tr("Connection Type")}</dt><dd>{client.connection_type||"—"}</dd></div>
   {canOlt&&<div><dt>{tr("OLT Mapping")}</dt><dd>{client.olt_name||tr("Unmapped")}</dd></div>}
   <div><dt>{tr("Last Checked")}</dt><dd>{bd(client.last_checked_at)}</dd></div>
   <div><dt>{tr("Live PPPoE IP")}</dt><dd>{client.network?.live_pppoe_ip||"—"}<small>{ipState(client.network?.ip_state)} · {bd(client.network?.ip_checked_at||null)}</small></dd></div>
   <div><dt>{tr("Live Bandwidth")}</dt><dd className="ocm-observation">{sampleNote(client)}</dd></div>
   {canViewAllocatedIp&&<div data-erp-style="item:client-saved-ip"><dt>{tr("Saved allocation")}</dt><dd>{client.network?.allocated_ip||"—"}<small>{tr(availability.allocations?"Saved allocation, not live IP":"Saved allocation unavailable")}</small></dd></div>}
  </dl></div></details>;
 const optionalColumns=[{key:"router",label:"Router / Interface",allowed:true},{key:"olt",label:"OLT / PON / ONU",allowed:canReadCompactOptical},{key:"switch",label:"Switch Port",allowed:canReadCompactOptical},{key:"optical",label:"Optical Power (dBm)",allowed:canReadCompactOptical},{key:"traffic",label:"Live speed",allowed:true},{key:"ip",label:"Live PPPoE IP",allowed:true},{key:"mac",label:"PPPoE Caller MAC",allowed:canSearchMac},{key:"package",label:"Package / Profile",allowed:true}].filter(item=>item.allowed);
 const shown=(key:string)=>optionalColumns.some(item=>item.key===key)&&compactColumns.includes(key);
 const columnMenu=<details className="ocm-column-menu"><summary>{tr("Customize Columns")} <span aria-hidden="true">⌄</span></summary><div>{optionalColumns.map(item=><label key={item.key}><input type="checkbox" checked={shown(item.key)} onChange={e=>setCompactColumns(previous=>e.target.checked?[...new Set([...previous,item.key])]:previous.filter(key=>key!==item.key))}/>{tr(item.label)}</label>)}<button type="button" className="ocm-btn" onClick={()=>setCompactColumns(defaultCompactColumns)}>{tr("Reset")}</button></div></details>;
 const opticalRecent=(value:string|null|undefined)=>{if(!value)return false;const raw=value.replace(" ","T"),at=Date.parse(/(?:Z|[+-]\d\d:\d\d)$/i.test(raw)?raw:raw+"Z");return Number.isFinite(at)&&at<=Date.now()&&at>=Date.now()-300000;};
 const opticalCell=(c:Client)=>{
  const row=c.compactOptical;
  if(!row)return <span className="ocm-muted">{tr(compactOpticalAvailable?"No verified mapping":"Unavailable")}</span>;
  if(!opticalRecent(row.last_seen_at))return <span className="ocm-muted">{tr("Stale / unknown")}</span>;
  // Never present a retained RX value as a current healthy reading when the
  // independently observed ONU state is LOS, offline, or unknown.
  if(row.status==="los")return <strong className="ocm-optical-value" data-level="loss" title={bd(row.last_seen_at)}>LOS</strong>;
  if(row.status!=="online")return <span className="ocm-muted" title={bd(row.last_seen_at)}>{tr(row.status==="offline"?"Offline":"Unknown")}</span>;
  const rx=row.rx_power_dbm,valid=typeof rx==="number"&&Number.isFinite(rx);
  return <><strong className="ocm-optical-value" data-level={!valid?"unknown":rx < -27?"warning":"normal"} title={bd(row.last_seen_at)}>{valid?rx.toFixed(1)+" dBm":"—"}</strong><small>{tr("Online")}</small></>;
 };
 return <main data-staff-list-root={networkView?undefined:"monitoring"} style={listConnectionStyle(actionView)} {...billingReferenceWorkspaceAttrs("monitoring",!networkView)} className={networkView?"ocm-page ocm-reference-panel":"ocm-page"} data-erp-style="item:network-online-clients">
  <style>{monitoringStyles}</style>
  <header data-staff-head className="ocm-heading bl-head billing-reference-header"><div><div className="roster-breadcrumb"><span>{tr("Network / Client Monitoring")}</span></div><div className="roster-page-title"><h1>{!networkView&&<span className="ref-heading-icon"><ReferenceIcon name="activity"/></span>}{networkView?tr("Client, Port & ONU Control Panel"):tr("Online Clients Monitoring")}</h1></div>{networkView&&<p className="ocm-router-context">{tr("Router")}: {f.server||tr("All Servers")}</p>}<p className="ocm-live-note">{tr("Auto-refresh every 30 seconds")} · {tr("Verified within 5 min")}</p></div><BillingReferenceActions className="ocm-actions"><BillingReferenceAddClient allowed={canCreateClient} label={tr("Add Client")} /><Link className="ocm-btn" to={changeView(!networkView)}>{tr(networkView?"Standard client view":"Client, Port & ONU View")}</Link>{!networkView&&<div className="ocm-list-view-settings" data-menu-key="monitoring-list-view-settings"><ListColumns list="clients" scope="monitoring" view={actionView} owner={preferenceOwner}/><ListPageDisclosure available={actionView.canManage} className="list-menu roster-page-more" summary="⋯" summaryProps={{"data-menu-key":"monitoring-tools","aria-label":tr("Tools"),title:tr("Tools")} as ComponentPropsWithoutRef<"summary">}><Link data-menu-key="monitoring-client-settings" to="/settings/list-layout/clients">{tr("Customize list")+" · "+tr("Client List")}</Link><Link data-menu-key="monitoring-action-settings" to="/settings/list-layout/clients?tab=row-actions">{tr("Customize actions")+" · "+tr("Client List")}</Link></ListPageDisclosure></div>}{canOlt&&<Link data-menu-key="client-monitoring-olt" className="ocm-btn" to="/network/olt-dashboard">{tr("OLT Dashboard")}</Link>}<button data-erp-style="item:client-monitoring-refresh" className="ocm-btn ocm-btn-primary ocm-refresh-control" onClick={()=>{if(revalidator.state==="idle"&&navigation.state==="idle")void revalidator.revalidate();}} aria-disabled={revalidator.state!=="idle"||navigation.state!=="idle"} aria-busy={revalidator.state!=="idle"} type="button"><span className="ocm-refresh-icon" data-refreshing={revalidator.state!=="idle"?"":undefined} aria-hidden="true">↻</span>{tr("Refresh")}</button><span role="status" className="ocm-sr-only">{revalidator.state!=="idle"?tr("Refreshing…"):""}</span></BillingReferenceActions></header>
  <span className="ocm-copy-notice" role="status" aria-live="polite">{copyNotice}</span>
  <StaffSummaryCards list="monitoring" owner={preferenceOwner}><nav data-staff-kpis className="ocm-stats roster-kpis billing-reference-kpis" aria-label={tr("Connection status")} data-erp-style="item:client-monitoring-summary">{([["Total Users",stats.total,"","clients"],["Online Users",stats.online,"online","online"],["Offline Users",stats.offline,"offline","offline"],["Unknown / Stale",stats.unknown,"unknown","unknown"]] as const).map(([name,value,status,icon])=><Link key={name} className="ocm-stat roster-kpi" data-card-title={tr(name)} data-status={status||"all"} data-menu-key={"client-monitoring-status-"+(status||"all")} aria-current={f.status===status?"page":undefined} to={pageLink(1,status)}><span className="roster-kpi-icon" aria-hidden="true"><ReferenceIcon name={icon}/></span><span><strong>{Number(value).toLocaleString("en-BD")}</strong><small>{tr(name)}</small></span></Link>)}<div className="ocm-stat roster-kpi" data-menu-key="client-monitoring-online-percent" data-card-title={tr("Online percentage")} data-optional-card><span className="roster-kpi-icon" aria-hidden="true">%</span><span><strong>{stats.total?Math.round(stats.online*100/stats.total)+"%":"—"}</strong><small>{tr("Online percentage")}</small></span></div></nav></StaffSummaryCards>
  {interfaceSourceUnavailable&&<p className="ocm-notice" role="status">{tr("Recorded interface data unavailable; no physical port is inferred.")}</p>}
  {networkSearchUnavailable&&<p className="ocm-notice" role="status">{tr("Network search unavailable. Name, code, PPPoE and phone search still works.")}</p>}
  {(!availability.sessions||!availability.usage)&&<p className="ocm-notice" role="status">{tr("Some accounting data is unavailable. Client monitoring will retry automatically.")}</p>}
  <section data-staff-filters className="ocm-filters" data-erp-style="item:client-monitoring-filters" aria-label={tr("Filters")}>{!networkView&&<BillingReferenceQuickFilters label={tr("Connection status")} className="roster-tabs ocm-tabs">{([["All",stats.total,""],["Online",stats.online,"online"],["Offline",stats.offline,"offline"],["Unknown",stats.unknown,"unknown"]] as const).map(([name,value,status])=><Link key={name} aria-current={f.status===status?"page":undefined} to={pageLink(1,status)}>{tr(name)} <b>{value}</b></Link>)}</BillingReferenceQuickFilters>}<BillingReferenceFilterControls className="ocm-reference-filterbar"><Form method="get" action="/network/online-clients" className="ocm-filter-form" role="search"><input type="hidden" name="limit" value={pageSize}/>{sort&&<><input type="hidden" name="sort" value={sort}/><input type="hidden" name="dir" value={sortDir.toLowerCase()}/></>}{!networkView&&<input type="hidden" name="status" value={f.status}/>} {networkView&&<input type="hidden" name="view" value="network"/>}<div className="ocm-quick-filters" data-compact-filters={networkView?primaryFields.length+1:undefined}><label className="ocm-field ocm-search-field"><span className="ocm-sr-only">{tr("CLIENT / PPPoE")}</span><UnifiedSearchBar className="ocm-input" data-list-search="online-clients" name="q" key={"q:"+f.q} maxLength={80} defaultValue={f.q} placeholder={tr(canSearchMac?"Code / PPPoE / name / phone / MAC / IP":canNetworkDetails?"Code / PPPoE / name / phone / IP":"Code / PPPoE / name / phone")} /></label>{primaryFields.map(field=><label className="ocm-field" key={field.name}><span className="ocm-sr-only">{tr(field.label)}</span>{select(field.name,field.values,field.all)}</label>)}{networkView&&<label className="ocm-field"><span className="ocm-sr-only">{tr("Status")}</span>{select("status",[{value:"online",label:tr("Online")},{value:"offline",label:tr("Offline")},{value:"unknown",label:tr("Unknown")}],"All Statuses")}</label>}<button type="submit" className="ocm-btn ocm-btn-primary ocm-search-submit" data-erp-style="item:client-monitoring-apply" aria-label={tr("Apply Filters")} title={tr("Apply Filters")}>⌕</button></div><details className="ocm-advanced"><summary aria-label={tr("Advanced Filters")} title={tr("Advanced Filters")}><span aria-hidden="true">☷</span>{activeAdvanced.length>0&&<span className="ocm-filter-count">{activeAdvanced.length}</span>}</summary><div className="ocm-advanced-panel"><div className="ocm-filter-grid">{advancedFields.map(field=><label className="ocm-field" key={field.name}>{tr(field.label)}{select(field.name,field.values,field.all)}</label>)}</div><div className="ocm-filter-tools"><Link to={networkView?"/network/online-clients?view=network":"/network/online-clients"}>{tr("Reset")}</Link><button type="submit" className="ocm-btn ocm-btn-primary">{tr("Apply Filters")}</button></div></div></details>{networkView&&columnMenu}{activeFilters.length>0&&<nav className="ocm-active-filters" aria-label={tr("Active filters")}>{activeFilters.map(field=><Link key={field.name} to={removeFilter(field.name)} aria-label={tr("Remove filter: {filter}").replace("{filter}",tr(field.label))}><span>{tr(field.label)}: {field.values.find(option=>option.value===f[field.name as keyof typeof f])?.label||f[field.name as keyof typeof f]}</span><span aria-hidden="true">×</span></Link>)}</nav>}</Form></BillingReferenceFilterControls></section>
  <section data-staff-results className="ocm-results" data-erp-style="item:client-monitoring-results"><StaffLedgerProvider list="monitoring" networkFields={ledgerNetwork} showPresence={ledgerFields?.presence===true} revalidate={revalidator.revalidate} owner={preferenceOwner} view={actionView} fields={ledgerFields}>{!networkView&&<StaffListTools list="monitoring" selectionAction={canInternet&&<SelectedSync list="monitoring" view={actionView} ids={selected} onUpdated={()=>revalidator.revalidate()}/>} tableId="monitoring-list-table" title="Client Monitoring List" allowedSort={allowedSort} owner={preferenceOwner} limit={pageSize}/>}{networkView?<div className="ocm-compact-wrap">

   {canReadCompactOptical&&!compactOpticalAvailable&&<p role="status" className="ocm-notice">{tr("Optical data unavailable; other client information is unchanged.")}</p>}
   <div className="ocm-compact-scroll"><table aria-label={tr("Client, Port & ONU Control Panel")}><thead><tr><th scope="col">#</th><th scope="col">{tr("Client & Username")}</th>{shown("router")&&<th>{tr("Router / Interface")}</th>}{shown("olt")&&<th>{tr("OLT / PON / ONU")}</th>}{shown("switch")&&<th>{tr("Switch Port")}</th>}{shown("optical")&&<th>{tr("Optical Power (dBm)")}</th>}{shown("traffic")&&<th>{tr("Live speed")}</th>}{shown("ip")&&<th>{tr("Live PPPoE IP")}</th>}{shown("mac")&&<th>{tr("PPPoE Caller MAC")}</th>}{shown("package")&&<th>{tr("Package / Profile")}</th>}<th data-roster-group="control">{tr(canInternet?"ON / OFF":"Connection status")}</th><th>{tr("Action")}</th></tr></thead><tbody>{clients.map((c,index)=><tr key={c.id} data-client-id={c.id}>
    <td className="ocm-reference-index">{(currentPage-1)*pageSize+index+1}</td><td><div className="ocm-reference-client"><Link className="roster-name" to={"/customers/"+c.id}>{c.name}</Link><span className="ocm-reference-username"><ClientRemoteIpLink ip={c.network?.live_pppoe_ip} state={c.network?.ip_state}>{c.username||"—"}</ClientRemoteIpLink></span><small>{tr("Code")}: {c.client_code||"—"}</small>{canNetworkDetails&&<ClientNetworkDetails customerId={c.id} allowed={canNetworkDetails} mode="diagnostics" modal customerName={c.name} pppoeUsername={c.username} label={tr("Traffic & ONU Diagnostics")}/>}</div></td>{shown("router")&&<td><strong>{c.server_name||"—"}</strong>{canReadCompactOptical&&<small title={tr("Recorded bridge interface; not a verified physical switch port")}>{c.compactOptical?.router_bridge_interface||"—"}{c.compactOptical?.router_vlan_id!=null?" · VLAN "+c.compactOptical.router_vlan_id:""}</small>}</td>}
    {shown("olt")&&<td><strong>{c.compactOptical?.olt_name||"—"}</strong><small>{c.compactOptical?[c.compactOptical.pon_port_key,c.compactOptical.onu_key].filter(Boolean).join(" / "):"—"}</small></td>}
    {shown("switch")&&<td title={tr("No verified physical switch port mapping")}><span className="ocm-muted">—</span></td>}{shown("optical")&&<td>{opticalCell(c)}</td>}{shown("traffic")&&<td><div className="ocm-rate" title={sampleNote(c)}><span className="ocm-down">↓ <strong>{rate(c.network?.download_bps)}</strong></span><span className="ocm-up">↑ <strong>{rate(c.network?.upload_bps)}</strong></span></div></td>}
    {shown("ip")&&<td>{c.network?.live_pppoe_ip||"—"}<small>{ipState(c.network?.ip_state)}</small></td>}{shown("mac")&&<td>{c.network?.live_pppoe_mac||"—"}</td>}{shown("package")&&<td>{c.mikrotik_profile||c.package_name||"—"}</td>}
    <td data-roster-group="control">{canInternet?<>{/* BEGIN owner-freeze: monitoring-compact-internet-control */}<CustomerConnectionControl customerId={c.id} customerName={c.name||undefined} customerCode={c.client_code||undefined} observedStatus={c.live_status} connectionHistory={canNetworkDetails?c.connection_history:undefined} onlineSince={canNetworkDetails?c.online_since:undefined} offlineSince={canNetworkDetails?c.offline_since:undefined} allowed={canInternet} lazy compact presentation="list"/>{/* END owner-freeze: monitoring-compact-internet-control */}</>:statusBadge(c)}</td>
    <td><div className="ocm-reference-actions"><ListActions returnTo="monitoring" list="clients" mode="row" view={actionView} row={{...c,connection_status:c.live_status}} exclude={["receive"]} commands={{}}/></div></td>
   </tr>)}</tbody></table></div>{!clients.length&&<p className="ocm-empty">{tr("No matching clients.")}</p>}
   </div>:clients.length>0?<div className="client-roster-wrap"><table id="monitoring-list-table" data-flat-ledger="true" className="client-roster-table" aria-label={tr("Online Clients Monitoring")}><thead><tr>{canInternet&&<th className="roster-select"><input type="checkbox" aria-label={tr("Select all clients on this page")} checked={clients.length>0&&clients.every(client=>selected.includes(client.id))} onChange={event=>setSelected(event.target.checked?clients.map(client=>client.id):[])}/></th>}<StaffLedgerCells list="monitoring" view={actionView} fields={ledgerFields}/><th scope="col" data-roster-group="identity">{tr("Client / PPPoE / Code")}</th><th scope="col" data-roster-group="contact">{tr("Contact & Location")}</th><th scope="col" data-roster-group="package">{tr("Package & Live Bandwidth")}</th><th scope="col" data-roster-group="payment">{tr("Payment & Expiry")}</th><th scope="col" data-roster-group="network">{tr("Router / OLT / ONU")}</th><th scope="col" data-roster-group="control">{tr(canInternet?"ON / OFF":"Connection status")}</th><th scope="col" data-roster-group="status">{tr("Status")}</th><th scope="col" data-roster-group="actions">{tr("Action")}</th></tr></thead><tbody>{clients.map(client=><tr key={client.id} data-client-id={client.id} data-ref-expanded={detailRow===client.id}>
   {canInternet&&<td className="roster-select"><input type="checkbox" aria-label={tr("Select")+" "+client.name} checked={selected.includes(client.id)} onChange={event=>setSelected(previous=>event.target.checked?[...new Set([...previous,client.id])]:previous.filter(id=>id!==client.id))}/></td>}
   <StaffLedgerCells list="monitoring" view={actionView} fields={ledgerFields} row={client}/><td className="roster-group" data-roster-group="identity" data-roster-label={tr("Client")}>{identity(client)}</td>
   <td className="roster-group" data-roster-group="contact" data-roster-label={tr("Contact & Location")}><div className="roster-group-content"><span className="ocm-phone">{client.phone?<><a href={"tel:"+encodeURIComponent(client.phone)}>{client.phone}</a>{/\d{10,}/.test(client.phone.replace(/\D/g,""))&&<a className="ocm-whatsapp" href={"https://wa.me/"+(client.phone.replace(/\D/g,"").startsWith("0")?"88":"")+client.phone.replace(/\D/g,"")} target="_blank" rel="noopener noreferrer" title={tr("Open WhatsApp")} aria-label={tr("Open WhatsApp")}><BrandIcon brand="whatsapp"/></a>}</>:"—"}</span><small className="roster-code">⌖ {[client.zone_name,client.sub_zone_name,client.box_name].filter(Boolean).join(" · ")||tr("Not assigned")}</small></div></td>
   <td className="roster-group" data-roster-group="package" data-roster-label={tr("Package & Live Bandwidth")} data-erp-style="item:client-live-traffic"><span className="roster-package">{client.mikrotik_profile||client.package_name||"—"}</span><div className="ocm-rate" title={sampleNote(client)}><span className="ocm-down" title={tr("Download")}>↓ <strong>{rate(client.network?.download_bps)}</strong></span><span className="ocm-up" title={tr("Upload")}>↑ <strong>{rate(client.network?.upload_bps)}</strong></span></div><ClientTrafficSparkline history={client.network?.rate_history} compact/><div className="ocm-traffic-meta"><ClientNetworkDetails customerId={client.id} allowed={canNetworkDetails} mode="traffic" label={tr("Live graph")}/></div></td>
   <td className="roster-group" data-roster-group="payment" data-roster-label={tr("Payment & Expiry")}>{canViewBillingStatus?<><div className="ocm-payment-main"><strong className="ocm-payment-value" data-payment={client.payment_status}>{client.payment_status==="paid"?money(client.received):client.payment_status==="partial"?tr("Partial")+": "+money(client.due):client.payment_status==="unpaid"?tr("Due")+": "+money(client.due):client.payment_status==="no-invoice"?tr("No Invoice"):"—"}</strong>{canViewPaymentMetadata&&client.payment_method&&<PaymentMethodBadge method={client.payment_method}/>} {canViewPaymentMetadata&&client.last_payment&&<span className="ocm-payment-date" title={client.last_payment}>{shortDate(client.last_payment)}</span>}</div>{canViewExpiry&&<CustomerBillingSettings customerId={client.id} customerName={client.name} expiry={client.expire_date} allowed={actionView.items.some(item=>["extend-date","grace-date","edit"].includes(item.id))} from="monitoring" variant="inline">{expiry(client)}</CustomerBillingSettings>}</>:<span className="ocm-muted">—</span>}</td>
   <td className="roster-group" data-roster-group="network" data-roster-label={tr("Router / OLT / ONU")} data-erp-style="item:client-live-pppoe-ip"><div className="roster-group-content"><span className="roster-package">◉ {client.server_name||tr("Not assigned")}</span>{canOlt&&<small className="ocm-muted">{tr("OLT")}: {client.olt_name||tr("Unmapped")}</small>}{clientDetails(client)}</div></td>
   <td className="roster-group" data-roster-group="control" data-roster-label={tr(canInternet?"ON / OFF":"Connection status")}>{canInternet?<>{/* BEGIN owner-freeze: monitoring-list-internet-control */}<CustomerConnectionControl customerId={client.id} customerName={client.name||undefined} customerCode={client.client_code||undefined} observedStatus={client.live_status} connectionHistory={canNetworkDetails?client.connection_history:undefined} onlineSince={canNetworkDetails?client.online_since:undefined} offlineSince={canNetworkDetails?client.offline_since:undefined} allowed={canInternet} lazy compact presentation="list"/>{/* END owner-freeze: monitoring-list-internet-control */}</>:statusBadge(client)}</td>
   <td className="roster-group" data-roster-group="status" data-roster-label={tr("Status")}><div className="roster-group-content">{canViewBillingStatus&&client.billing_status?.trim()&&<span className="customer-status" data-service-state={client.billing_status.trim().toLowerCase()}>{billingStatusLabel(client.billing_status,language==="bn")}</span>}{canViewBillingStatus&&client.payment_status&&<BillingStatusAction pendingCount={client.pending_collection_count} billingStatus={client.billing_status} customerId={client.id} customerCode={client.client_code||client.username||""} customerName={client.name} phone={client.phone||undefined} due={client.due} received={client.received} expiry={canViewExpiry?client.expire_date||undefined:undefined} status={client.payment_status} allowed={canPay&&canViewPayments} canViewPayments={canViewPayments} canEditPayment={canEditPayment}/>}</div></td>
   <td className="roster-group roster-actions" data-roster-group="actions" data-roster-label={tr("Action")}><ListActions rowDetails={<button type="button" className="roster-details-item" aria-expanded={detailRow===client.id} onClick={e=>{const menu=e.currentTarget.closest("details");if(menu)menu.open=false;setDetailRow(value=>value===client.id?null:client.id)}}>{tr(detailRow===client.id?"Hide details":"Details")}</button>} returnTo="monitoring" list="clients" mode="row" view={actionView} row={{...client,connection_status:client.live_status}} exclude={["receive"]} commands={{}}/></td>
  </tr>)}</tbody></table></div>:<p className="ocm-empty">{tr("No matching clients.")}</p>}<nav className="ocm-pagination roster-footer" aria-label={tr("Pagination")}><span>{tr("Showing {shown} of {total} clients").replace("{shown}",clients.length.toLocaleString("en-BD")).replace("{total}",matching.toLocaleString("en-BD"))}</span><div className="ocm-actions"><span>{tr("Page {current} / {total}").replace("{current}",String(currentPage)).replace("{total}",String(totalPages))}</span>{currentPage>1&&<Link className="ocm-btn" to={pageLink(currentPage-1)}>{tr("Previous")}</Link>}{currentPage<totalPages&&<Link className="ocm-btn" to={pageLink(currentPage+1)}>{tr("Next")}</Link>}</div></nav></StaffLedgerProvider></section>
  {canInternet&&selected.length>0&&<aside className="roster-bulk-bar" aria-label={tr("Selected clients")}><strong>{selected.length} {tr("selected")}</strong><CustomerConnectionBulkControl ids={selected} allowed={canInternet} onUpdated={()=>revalidator.revalidate()}/><button type="button" onClick={()=>setSelected([])}>{tr("Clear Selection")}</button></aside>}
  <details className="ocm-source" data-erp-style="item:client-monitoring-source"><summary>{tr("About monitoring data")}</summary><div><p>{tr("Status uses checks received within the last 5 minutes. Older checks appear as Unknown.")}</p><p>{tr("A client can be online while traffic samples are unavailable. Download, upload and live IP appear only after valid recent measurements arrive.")}</p>{canAccounting&&<Link to="/network/accounting">{tr("View accounting source status")}</Link>}<p>{tr("PPPoE status is not optical LOS, RX or TX verification.")} {canInternet?tr("Internet requests wait for router acknowledgement. Billing status is unchanged."):tr("Read-only monitoring. You do not have permission to change Internet ON/OFF.")}</p><p>{tr("Live PPPoE IP is the subscriber address. Destination IP, port and ASN require separate verified flow records and are not inferred from a PPPoE session.")}</p></div></details>
 </main>;
}
