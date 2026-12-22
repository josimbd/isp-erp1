import {STAFF_CUSTOMER_SCOPE_SQL} from "../lib/customer-branch-scope.server";
import {customerConnectorOptions} from "../lib/customer-onboarding-options.server";
import {billingChoicesSql} from "../lib/configuration-options";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import { BillingReferenceActions, BillingReferenceAddClient, BillingReferenceQuickFilters, BillingReferenceFilterControls, billingReferenceWorkspaceAttrs } from "../components/BillingReferenceListFrame";
import { useUiLanguage } from "../lib/use-ui-language";
import { Form, Link, useActionData, useLoaderData, useNavigate, useNavigation } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useState } from "react";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

const PAGE_SIZES=[10,25,50,100,250,500,1000] as const;
const DEFAULT_PAGE_SIZE=100;
type FilterState={billing:string;q:string;zone:string;connection:string;clientType:string;packageId:string;protocol:string;from:string;to:string;assigned:string;recovery:string;recoveredBy:string};
function safeDate(value:string){return /^\d{4}-\d{2}-\d{2}$/.test(value)?value:"";}
function csvCell(value:unknown){let text=String(value??"");if(/^[\s\u0000-\u001f]*[=+@-]/.test(text))text="'"+text;return '"'+text.replaceAll('"','""')+'"';}
function queryFor(f:FilterState){
 const conditions=["c.archived_at IS NULL"];
 const params:(string|number)[]=[];
 if(f.q){conditions.push("(c.name LIKE ? OR c.phone LIKE ? OR c.client_code LIKE ? OR c.username LIKE ?)");const term=`%${f.q}%`;params.push(term,term,term,term);}
 if(f.zone){conditions.push("z.id=?");params.push(Number(f.zone));}
 if(f.billing){conditions.push("lower(c.billing_status)=lower(?)");params.push(f.billing);}
 if(f.connection){conditions.push("c.connection_type=?");params.push(f.connection);}
 if(f.clientType){conditions.push("c.client_type=?");params.push(f.clientType);}
 if(f.packageId){conditions.push("c.package_id=?");params.push(Number(f.packageId));}
 if(f.protocol){conditions.push("c.protocol_type=?");params.push(f.protocol);}
 if(f.from){conditions.push("date(h.left_at)>=date(?)");params.push(f.from);}
 if(f.to){conditions.push("date(h.left_at)<=date(?)");params.push(f.to);}
 if(f.assigned){conditions.push("h.assigned_staff_id=?");params.push(Number(f.assigned));}
 if(f.recovery){conditions.push("h.recovery_status=?");params.push(f.recovery);}
 if(f.recoveredBy){conditions.push("h.recovered_by_staff_id=?");params.push(Number(f.recoveredBy));}
 return {where:"WHERE "+conditions.join(" AND "),params};
}
function filtersFrom(url:URL):FilterState{return {billing:(url.searchParams.get("billing_status")||"").slice(0,30),q:(url.searchParams.get("q")||"").trim().slice(0,100),zone:(url.searchParams.get("zone")||"").slice(0,12),connection:(url.searchParams.get("connection")||"").slice(0,60),clientType:(url.searchParams.get("client_type")||"").slice(0,60),packageId:(url.searchParams.get("package")||"").slice(0,12),protocol:(url.searchParams.get("protocol")||"").slice(0,40),from:safeDate(url.searchParams.get("from")||""),to:safeDate(url.searchParams.get("to")||""),assigned:(url.searchParams.get("assigned")||"").slice(0,12),recovery:["recovered","nonrecovered"].includes(url.searchParams.get("recovery")||"")?url.searchParams.get("recovery")||"":"",recoveredBy:(url.searchParams.get("recovered_by")||"").slice(0,12)};}

export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 const session=await getStaffSession(env,request);
 if(!session)throw new Response("Unauthorized",{status:401});
 if(!hasPermission(session,"customers.view"))throw new Response("Forbidden",{status:403});
 const url=new URL(request.url),filters=filtersFrom(url),{where,params}=queryFor(filters),db=env.DB;
 const exportCsv=url.searchParams.get("format")==="csv";
 if(exportCsv&&!hasPermission(session,"customers.export"))throw new Response("Export permission required",{status:403});
 const page=Math.max(1,Math.floor(Number(url.searchParams.get("page"))||1));
 const requestedPageSize=Number(url.searchParams.get("limit")||DEFAULT_PAGE_SIZE);
 const pageSize=PAGE_SIZES.some(size=>size===requestedPageSize)?requestedPageSize:DEFAULT_PAGE_SIZE;
 const isHead=session.role==="admin"||session.role==="super_admin";
 if(!isHead)params.push(session.staffId);
 const accessWhere=where+(isHead?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL);
 // A billing classification can be listed without inventing a disconnection or recovery event.
 const base=`FROM customers c LEFT JOIN customer_left_history h ON h.customer_id=c.id LEFT JOIN packages p ON p.id=c.package_id LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box' LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone' LEFT JOIN staff assigned ON assigned.id=h.assigned_staff_id LEFT JOIN staff recovered ON recovered.id=h.recovered_by_staff_id ${accessWhere} AND (h.id IS NOT NULL OR (lower(trim(COALESCE(c.status,'')))='left' OR lower(trim(COALESCE(c.billing_status,'')))='left'))`;
 const select=`SELECT h.id AS history_id,c.id AS customer_id,h.left_at,h.recovery_status,h.recovered_at,h.assigned_staff_id,h.recovered_by_staff_id,assigned.name AS assigned_name,recovered.name AS recovered_by_name,c.client_code,c.username,c.name,c.phone,c.address,c.connection_type,c.client_type,c.protocol_type,c.server_name,(SELECT o.name FROM config_options o WHERE o.category='billing-status' AND o.status='active' AND lower(coalesce(nullif(o.code,''),o.name))=lower(c.billing_status) LIMIT 1) AS billing_status,c.monthly_bill,c.balance,c.status AS customer_status,p.name AS package_name,p.speed_mbps,b.name AS box_name,sz.name AS sub_zone_name,z.name AS zone_name ${base}`;
 if(exportCsv){
  const rows=await db.prepare(select+" ORDER BY h.left_at DESC,h.id DESC LIMIT 5000").bind(...params).all<any>();
  const columns:[string,string][]=[["Customer Code","client_code"],["PPPoE Username","username"],["Client Name","name"],["Mobile","phone"],["Zone","zone_name"],["Sub Zone","sub_zone_name"],["Box","box_name"],["Connection Type","connection_type"],["Client Type","client_type"],["Protocol Type","protocol_type"],["Package","package_name"],["Speed Mbps","speed_mbps"],["Monthly Bill","monthly_bill"],["Due","balance"],["Server","server_name"],["Billing Status","billing_status"],["Left Date","left_at"],["Recovery Status","recovery_status"],["Assigned To","assigned_name"],["Recovered By","recovered_by_name"]];
  const lines=[columns.map(([label])=>csvCell(label)).join(","),...(rows.results||[]).map((row:any)=>columns.map(([,key])=>csvCell(row[key])).join(","))];
  return new Response("\uFEFF"+lines.join("\r\n"),{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":"attachment; filename=left-clients.csv","Cache-Control":"no-store"}});
 }
 const count=await db.prepare("SELECT COUNT(*) AS total "+base).bind(...params).first<any>();
 const total=Number(count?.total||0),totalPages=Math.max(1,Math.ceil(total/pageSize)),currentPage=Math.min(page,totalPages);
 const [rows,zones,connections,clientTypes,protocols,packages,staff,billings]=await Promise.all([
  db.prepare(select+" ORDER BY h.left_at DESC,h.id DESC LIMIT ? OFFSET ?").bind(...params,pageSize,(currentPage-1)*pageSize).all<any>(),
  db.prepare("SELECT id,name FROM config_options WHERE category='zone' AND status='active' ORDER BY name").all(),
  db.prepare("SELECT name,name AS value FROM config_options WHERE category='connection-type' AND status='active' ORDER BY name").all(),
  db.prepare("SELECT name,name AS value FROM config_options WHERE category='client-type' AND status='active' ORDER BY name").all(),
  db.prepare("SELECT name,lower(coalesce(nullif(code,''),replace(name,' ','-'))) AS value FROM config_options WHERE category='protocol-type' AND status='active' ORDER BY name").all(),
  db.prepare("SELECT id,name FROM packages WHERE is_active=1 ORDER BY name").all(),
  db.prepare("SELECT id,name,is_active FROM staff ORDER BY is_active DESC,name").all(),db.prepare(billingChoicesSql).all()
 ]);
 const canManage=session.role==="admin"||session.role==="super_admin"||hasPermission(session,"customers.update");
 return {billings:billings.results,rows:rows.results||[],filters,total,page:currentPage,pageSize,totalPages,canCreateClient:hasPermission(session,"customers.create"),zones:zones.results||[],connections:connections.results||[],clientTypes:clientTypes.results||[],protocols:protocols.results||[],packages:packages.results||[],staff:staff.results||[],canManage,canExport:hasPermission(session,"customers.export")};
}

export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return Response.json({error:"Invalid request"},{status:403});
 const env=context.cloudflare.env as AuthEnv,session=await getStaffSession(env,request);
 if(!session)return Response.json({error:"Authentication required"},{status:401});
 if(!(session.role==="admin"||session.role==="super_admin"||hasPermission(session,"customers.update")))return Response.json({error:"Customer update permission required"},{status:403});
 const form=await request.formData(),intent=String(form.get("intent")||""),db=env.DB;
 if(!["admin","super_admin"].includes(session.role)||(intent==="assign"&&!!await db.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(session.staffId).first())){
  const ids=intent==="assign"?form.getAll("history_ids"):[form.get("history_id")];
  const unique=[...new Set(ids.map(Number))];
  if(!unique.length||unique.length>100||unique.some(id=>!Number.isSafeInteger(id)||id<=0))return Response.json({error:"Invalid selection."},{status:400});
  const allowed=await db.prepare(`SELECT count(*) AS n FROM customer_left_history h JOIN customers c ON c.id=h.customer_id WHERE h.id IN (${unique.map(()=>"?").join(",")}) AND ${STAFF_CUSTOMER_SCOPE_SQL}`).bind(...unique,session.staffId).first<{n:number}>();
  if(allowed?.n!==unique.length)return Response.json({error:"Selection outside your customer scope."},{status:403});
 }
 if(intent==="assign"){
  const historyIds=[...new Set(form.getAll("history_ids").map(Number))],staffId=Number(form.get("assigned_staff_id")||0);
  if(!historyIds.length||historyIds.length>100||historyIds.some(x=>!Number.isSafeInteger(x)||x<1))return Response.json({error:"Select 1–100 left-client records."},{status:400});
   const staff=(await customerConnectorOptions(db,session)).find(member=>member.id===staffId);
  if(!staff)return Response.json({error:"Select an active employee."},{status:400});
  const marks=historyIds.map(()=>"?").join(",");
  const customers=await db.prepare(`SELECT DISTINCT customer_id FROM customer_left_history WHERE id IN (${marks}) AND recovery_status='nonrecovered'`).bind(...historyIds).all<any>();
  const customerIds=(customers.results||[]).map((x:any)=>Number(x.customer_id));
  if(!customerIds.length)return Response.json({error:"Select at least one client that has not been recovered."},{status:400});
   const statements=[db.prepare(`UPDATE customer_left_history SET assigned_staff_id=?,updated_at=datetime('now') WHERE id IN (${marks}) AND recovery_status='nonrecovered'`).bind(staffId,...historyIds),db.prepare("UPDATE customers SET assigned_to=?,assigned_to_staff_ids=?,updated_at=datetime('now') WHERE id IN (SELECT value FROM json_each(?))").bind(staff.name,JSON.stringify([staff.id]),JSON.stringify(customerIds)),db.prepare("INSERT INTO customer_bulk_audit(actor_staff_id,actor_name,actor_email,action,summary,target_ids_json,affected_count) VALUES(?,?,?,?,?,?,?)").bind(session.staffId,session.name,session.email,"assign-employee","Left clients assigned to "+staff.name+" (#"+staff.id+")",JSON.stringify(customerIds),customerIds.length)];
  await db.batch(statements);
  return Response.redirect(new URL(request.url).toString(),303);
 }
 if(intent==="recover"){
  const historyId=Number(form.get("history_id")||0);
  if(!Number.isSafeInteger(historyId)||historyId<1)return Response.json({error:"Invalid left-client record."},{status:400});
  const row=await db.prepare("SELECT customer_id FROM customer_left_history WHERE id=? AND recovery_status='nonrecovered'").bind(historyId).first<any>();
  if(!row)return Response.json({error:"This record is already recovered or unavailable."},{status:409});
  const customerId=Number(row.customer_id);
  await db.batch([
   db.prepare("UPDATE customer_left_history SET recovery_status='recovered',recovered_at=datetime('now'),recovered_by_staff_id=?,updated_at=datetime('now') WHERE id=? AND recovery_status='nonrecovered'").bind(session.staffId,historyId),
   db.prepare("UPDATE customers SET status='active',updated_at=datetime('now') WHERE id=? AND status='left'").bind(customerId),
   db.prepare("INSERT INTO customer_audit_logs(customer_id,actor_staff_id,action,changes_json) VALUES(?,?,?,?)").bind(customerId,session.staffId,"client_recovered",JSON.stringify({history_id:historyId,recovered_by_staff_id:session.staffId})),
   db.prepare("INSERT INTO customer_bulk_audit(actor_staff_id,actor_name,actor_email,action,summary,target_ids_json,affected_count) VALUES(?,?,?,?,?,?,1)").bind(session.staffId,session.name,session.email,"set-status","Left client recovered",JSON.stringify([customerId]))
  ]);
  return Response.redirect(new URL(request.url).toString(),303);
 }
 return Response.json({error:"Unsupported action."},{status:400});
}

export default function CustomersLeftPage(){
 const {t}=useUiLanguage();
 const d=useLoaderData<typeof loader>();
 const actionData=useActionData<typeof action>() as {error?:string}|undefined;
 const navigation=useNavigation(),navigate=useNavigate();
 const [expandedCards,setExpandedCards]=useState<string[]>([]);
 const field:React.CSSProperties={padding:"8px 9px",border:"1px solid #cbd5e1",borderRadius:7,minWidth:0,width:"100%",background:"#fff"};
 const buildUrl=(extra:Record<string,string>)=>{const p=new URLSearchParams();for(const [k,v] of Object.entries({q:d.filters.q,limit:String(d.pageSize),billing_status:d.filters.billing,zone:d.filters.zone,connection:d.filters.connection,client_type:d.filters.clientType,package:d.filters.packageId,protocol:d.filters.protocol,from:d.filters.from,to:d.filters.to,assigned:d.filters.assigned,recovery:d.filters.recovery,recovered_by:d.filters.recoveredBy,...extra}))if(v)p.set(k,v);return "/customers/left?"+p.toString();};
 const csvUrl=buildUrl({format:"csv"});
 const pageUrl=(n:number)=>buildUrl({page:String(n)});
 return <main data-billing-reference-list="left" {...billingReferenceWorkspaceAttrs("left")} className="left-clients" style={{maxWidth:1300,margin:"0 auto",color:"var(--jos-ink,#1E293B)"}}>
  <style>{`@media print{.left-no-print{display:none!important}.left-clients{max-width:none!important}.left-clients table{min-width:0!important;font-size:9px!important}.left-clients th,.left-clients td{padding:4px!important}}`}</style>
  <header data-left-list-header style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,flexWrap:"wrap",marginBottom:14}}><div><div style={{fontSize:11,color:"#718096"}}>{t("JupiterBD ERP / Clients")}</div><h1 style={{fontSize:21,margin:"4px 0"}}>{t("Left Clients")}</h1><p style={{fontSize:12,color:"#64748b",margin:0}}>{d.total.toLocaleString("en-BD")} {t("records · recovery history is retained")}</p></div><BillingReferenceActions className="left-no-print"><BillingReferenceAddClient allowed={d.canCreateClient} label={t("Add Client")}/>{d.canManage&&<a href="#left-assign-form" className="left-assign-jump">{t("Assign To Employee")}</a>}{d.canExport&&<a href={csvUrl} style={actionButton}>{t("Excel / CSV")}</a>}<button type="button" onClick={()=>window.print()} style={actionButton}>{t("PDF / Print")}</button></BillingReferenceActions></header>
  {actionData?.error&&<div role="alert" style={{padding:9,background:"#fff1f0",color:"#a33b35",borderRadius:7,marginBottom:10}}>{actionData.error}</div>}
  <section data-left-list-filters className="left-no-print billing-reference-left-filters" style={card}><BillingReferenceQuickFilters label={t("Left client quick filters")} className="left-reference-pills"><Link to={buildUrl({recovery:""})} aria-current={!d.filters.recovery?"page":undefined}>{t("All")}</Link><Link to={buildUrl({recovery:"nonrecovered"})} aria-current={d.filters.recovery==="nonrecovered"?"page":undefined}>{t("Not Recovered")}</Link><Link to={buildUrl({recovery:"recovered"})} aria-current={d.filters.recovery==="recovered"?"page":undefined}>{t("Recovered")}</Link></BillingReferenceQuickFilters><BillingReferenceFilterControls className="left-reference-filterbar"><Form method="get" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(150px,1fr))",gap:8,alignItems:"end"}}>
   <label style={label}>{t("Search")}<UnifiedSearchBar name="q" defaultValue={d.filters.q} placeholder={t("Name, phone, code or PPPoE")} /></label>
   <label style={label}>{t("Zone")}<select name="zone" defaultValue={d.filters.zone} style={field}><option value="">{t("All zones")}</option>{d.zones.map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
   <label style={label}>{t("Billing Status")}<select name="billing_status" defaultValue={d.filters.billing} style={field}><option value="">{t("All")}</option>{d.billings.map((x:any)=><option key={x.value} value={x.value}>{x.label}</option>)}</select></label>
   <label style={label}>{t("Connection Type")}<select name="connection" defaultValue={d.filters.connection} style={field}><option value="">{t("All")}</option>{d.connections.map((x:any)=><option key={x.name} value={x.value||x.name}>{x.name}</option>)}</select></label>
   <label style={label}>{t("Client Type")}<select name="client_type" defaultValue={d.filters.clientType} style={field}><option value="">{t("All")}</option>{d.clientTypes.map((x:any)=><option key={x.name} value={x.value||x.name}>{x.name}</option>)}</select></label>
   <label style={label}>{t("Package")}<select name="package" defaultValue={d.filters.packageId} style={field}><option value="">{t("All")}</option>{d.packages.map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
   <label style={label}>{t("Protocol")}<select name="protocol" defaultValue={d.filters.protocol} style={field}><option value="">{t("All")}</option>{d.protocols.map((x:any)=><option key={x.name} value={x.value||x.name}>{x.name}</option>)}</select></label>
   <label style={label}>{t("From Left Date")}<input type="date" name="from" defaultValue={d.filters.from} style={field}/></label><label style={label}>{t("To Left Date")}<input type="date" name="to" defaultValue={d.filters.to} style={field}/></label>
   <label style={label}>{t("Assigned To")}<select name="assigned" defaultValue={d.filters.assigned} style={field}><option value="">{t("All employees")}</option>{d.staff.map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
   <label style={label}>{t("Recovery Status")}<select name="recovery" defaultValue={d.filters.recovery} style={field}><option value="">{t("All")}</option><option value="recovered">{t("Recovered")}</option><option value="nonrecovered">{t("Not Recovered")}</option></select></label>
   <label style={label}>{t("Recovered By")}<select name="recovered_by" defaultValue={d.filters.recoveredBy} style={field}><option value="">{t("All employees")}</option>{d.staff.map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
   <button style={actionButton}>{t("Apply Filters")}</button><Link to="/customers/left" style={{...actionButton,textAlign:"center"}}>{t("Clear")}</Link>
  </Form></BillingReferenceFilterControls></section>
  <section data-left-list-results style={{...card,padding:0,overflow:"hidden"}}>
   {d.canManage&&<Form id="left-assign-form" method="post" className="left-no-print" style={{display:"flex",gap:8,alignItems:"end",flexWrap:"wrap",padding:12,borderBottom:"1px solid #e2e8f0"}}><input type="hidden" name="intent" value="assign"/><label style={label}>{t("Assign selected left clients")}<select name="assigned_staff_id" required defaultValue="" style={{...field,minWidth:200}}><option value="">{t("Choose employee")}</option>{d.staff.filter((x:any)=>x.is_active).map((x:any)=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label><span style={{fontSize:11,color:"#64748b"}}>{t("Select up to 100 rows below, then use Assign.")}</span><button style={actionButton} disabled={navigation.state!=="idle"}>{t("Assign")}</button></Form>}
   <div className="left-table-toolbar left-no-print">
     <label className="left-page-size">{t("Show")}
       <select aria-label={t("Entries per page")} value={d.pageSize} onChange={e=>navigate(buildUrl({limit:e.currentTarget.value,page:"1"}))}>
         {PAGE_SIZES.map(size=><option key={size} value={size}>{size.toLocaleString("en-BD")}</option>)}
       </select> {t("entries")}
     </label>
     <Form method="get" action="/customers/left" className="left-table-search" role="search" aria-label={t("Search left clients")}>
       {Object.entries({limit:String(d.pageSize),billing_status:d.filters.billing,zone:d.filters.zone,connection:d.filters.connection,client_type:d.filters.clientType,package:d.filters.packageId,protocol:d.filters.protocol,from:d.filters.from,to:d.filters.to,assigned:d.filters.assigned,recovery:d.filters.recovery,recovered_by:d.filters.recoveredBy}).filter(([,value])=>Boolean(value)).map(([key,value])=><input type="hidden" name={key} value={value} key={key}/>)}
       <UnifiedSearchBar name="q" key={d.filters.q} defaultValue={d.filters.q} placeholder={t("Search code, PPPoE, name or mobile")} maxLength={100}/>
     </Form>
   </div>
   <div className="left-billing-scroll" style={{overflowX:"auto"}}><table className="left-card-table" style={{width:"100%",minWidth:1250,borderCollapse:"collapse",fontSize:12}} aria-label={t("Left Clients")}><thead><tr style={{background:"var(--erp-primary,#0088CC)",color:"var(--erp-buttonText,#fff)",textAlign:"left"}}>{d.canManage&&<th scope="col" style={th}><input type="checkbox" aria-label={t("Select all left clients on this page")} onChange={e=>document.querySelectorAll<HTMLInputElement>('.left-card-table tbody input[name="history_ids"]').forEach(input=>{if(!input.disabled)input.checked=e.currentTarget.checked;})}/></th>}{["Client Code","ID / PPPoE","Client Name","Mobile","Zone / Sub Zone","Connection","Client Type","Package / Speed","M. Bill","Due","Server","Billing","Left Date","Recovery","Assigned","Recovered By","Action"].map(x=><th key={x} scope="col" data-left-aux={["Recovery","Assigned","Recovered By"].includes(x)?"true":undefined} style={th}>{t(x==="Client Code"?"C.Code":x==="ID / PPPoE"?"ID/IP":x==="Connection"?"Connection Type":x==="Billing"?"B.Status":x)}</th>)}</tr></thead><tbody>{d.rows.map((r:any)=><tr key={r.history_id??("billing-"+r.customer_id)} data-left-row="true" data-left-expanded={expandedCards.includes(String(r.history_id??("billing-"+r.customer_id)))}>
    {d.canManage&&<td style={td} data-left-field="select"><input form="left-assign-form" type="checkbox" disabled={!r.history_id} name="history_ids" aria-label={`Select left client ${r.customer_id}`} value={r.history_id}/></td>}
    <td style={td} data-left-field="code">{r.client_code||"—"}</td><td style={td} data-left-field="username" data-left-detail="true" data-left-label={t("ID / PPPoE")}>{r.username||"—"}<small style={{display:"block",color:"#64748b"}}>#{r.customer_id}</small></td><td style={td} data-left-field="name"><span className="left-card-avatar" aria-hidden="true">{String(r.name||"?").trim().split(/\s+/u).slice(0,2).map((word:string)=>Array.from(word)[0]).join("")}</span><Link to={`/customers/${r.customer_id}`}>{r.name}</Link></td><td style={td} data-left-field="phone" data-left-detail="true" data-left-label={t("Mobile")}>{r.phone||"—"}</td><td style={td} data-left-field="zone" data-left-detail="true" data-left-label={t("Zone / Sub Zone")}>{[r.zone_name,r.sub_zone_name,r.box_name].filter(Boolean).join(" / ")||"—"}</td><td style={td} data-left-field="connection" data-left-detail="true" data-left-label={t("Connection")}>{r.connection_type||"—"}{r.history_id&&<span className={"left-recovery-chip "+(r.recovery_status==="recovered"?"recovered":"outstanding")}>{t(r.recovery_status==="recovered"?"Recovered":"Not Recovered")}</span>}</td><td style={td} data-left-field="clientType" data-left-detail="true" data-left-label={t("Client Type")}>{r.client_type||"—"}</td><td style={td} data-left-field="package">{r.package_name||"—"}{r.speed_mbps?` / ${r.speed_mbps} Mbps`:""}</td><td style={td} data-left-field="monthly" data-left-detail="true" data-left-label={t("M. Bill")}>৳{Number(r.monthly_bill||0).toLocaleString("en-BD")}</td><td style={td} data-left-field="balance">৳{Number(r.balance||0).toLocaleString("en-BD")}</td><td style={td} data-left-field="server" data-left-detail="true" data-left-label={t("Server")}>{r.server_name||"—"}</td><td style={td} data-left-field="billing">{r.billing_status||"—"}</td><td style={td} data-left-field="date">{String(r.left_at||"").slice(0,10)}</td><td style={td} data-left-field="recovery" data-left-aux="true" data-left-detail="true" data-left-label={t("Recovery")}>{!r.history_id?"—":r.recovery_status==="recovered"?"Recovered":"Not Recovered"}</td><td style={td} data-left-field="assigned" data-left-aux="true" data-left-detail="true" data-left-label={t("Assigned")}>{r.assigned_name||"—"}</td><td style={td} data-left-field="recovered" data-left-aux="true" data-left-detail="true" data-left-label={t("Recovered By")}>{r.recovered_by_name||"—"}</td><td style={td} data-left-field="action"><button type="button" className="left-card-toggle" aria-label={t("Details")+" · "+r.name} aria-expanded={expandedCards.includes(String(r.history_id??("billing-"+r.customer_id)))} onClick={()=>{const key=String(r.history_id??("billing-"+r.customer_id));setExpandedCards(ids=>ids.includes(key)?ids.filter(id=>id!==key):[...ids,key]);}}>⋮</button><div className="left-row-actions-panel" hidden={!expandedCards.includes(String(r.history_id??("billing-"+r.customer_id)))}><strong>{t("Recovery details")}</strong><span>{t("Recovery")}: {t(r.recovery_status==="recovered"?"Recovered":"Not Recovered")}</span><span>{t("Assigned")}: {r.assigned_name||"—"}</span><span>{t("Recovered By")}: {r.recovered_by_name||"—"}</span></div>{r.recovery_status==="nonrecovered"&&d.canManage?<Form method="post" onSubmit={e=>{if(!window.confirm(t("Mark this customer recovered and return it to Active status?")))e.preventDefault();}}><input type="hidden" name="intent" value="recover"/><input type="hidden" name="history_id" value={r.history_id}/><button style={actionButton}>{t("Recover")}</button></Form>:"—"}</td>
   </tr>)}{!d.rows.length&&<tr><td style={{...td,textAlign:"center",padding:24}} colSpan={d.canManage?18:17}>{t("No left-client records match these filters.")}</td></tr>}</tbody></table></div>
   <footer className="left-no-print" style={{padding:12,display:"flex",justifyContent:"space-between",gap:8,alignItems:"center",flexWrap:"wrap",fontSize:12,color:"#64748b"}}><span>{t("Showing")} {d.total?((d.page-1)*d.pageSize+1):0}–{Math.min(d.page*d.pageSize,d.total)} {t("of")} {d.total}</span><span style={{display:"flex",gap:8}}><Link aria-disabled={d.page<=1} to={pageUrl(Math.max(1,d.page-1))} style={actionButton}>{t("Previous")}</Link><span style={{padding:8}}>{d.page} / {d.totalPages}</span><Link aria-disabled={d.page>=d.totalPages} to={pageUrl(Math.min(d.totalPages,d.page+1))} style={actionButton}>{t("Next")}</Link></span></footer>
  </section>
 </main>;
}
const card:React.CSSProperties={background:"#fff",border:"1px solid #dce6ed",borderRadius:10,padding:12,marginBottom:12};
const label:React.CSSProperties={display:"grid",gap:4,fontSize:11,fontWeight:700,color:"#52677c"};
const th:React.CSSProperties={padding:"8px 9px",borderBottom:"1px solid #49677b",whiteSpace:"nowrap"};
const td:React.CSSProperties={padding:"8px 9px",borderBottom:"1px solid #e8edf1",verticalAlign:"top",whiteSpace:"nowrap"};
const actionButton:React.CSSProperties={padding:"8px 11px",border:0,borderRadius:7,background:"var(--erp-primary,#0088CC)",color:"var(--erp-buttonText,#fff)",fontWeight:700,fontSize:12,cursor:"pointer",textDecoration:"none"};

