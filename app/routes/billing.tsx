import {displayBdt} from "../lib/display-format";
import {studioFieldsFor, pageColumnsFor} from "../lib/ui-fields.server";
import {DynamicCustomFields} from "../components/DynamicCustomFields";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import {STAFF_CUSTOMER_SCOPE_SQL} from "../lib/customer-branch-scope.server";
import {PublishedFields} from "../components/PublishedFields";
import {formSections} from "../lib/ui-fields.server";
import { useUiLanguage } from "../lib/use-ui-language";
import { Form, useFetcher, useLoaderData, useRevalidator } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { useEffect, useState } from "react";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

const PAGE_SIZES = [10,25,50,100,250,500,1000];
export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env & AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) throw new Response("Unauthorized", { status: 401 });
  if (!hasPermission(session, "billing.view")) throw new Response("Billing view permission required", { status: 403 });
  const db = env.DB;
  const url = new URL(request.url);
  const page = Math.max(1, Math.floor(Number(url.searchParams.get("page")) || 1));
  const limitRaw=url.searchParams.get("limit")||"";
  const showAll=limitRaw.toLowerCase()==="all";
  const requestedLimit=Number(limitRaw)||100;
  const selectedLimit=PAGE_SIZES.includes(requestedLimit)?requestedLimit:100;
  const status = ["unpaid","partial","paid","overdue","cancelled"].includes(url.searchParams.get("status") || "") ? url.searchParams.get("status")! : "";
  const q = (url.searchParams.get("q") || "").trim().slice(0,100);
  const customerId = Number(url.searchParams.get("customer") || url.searchParams.get("customer_id") || 0);
  const clauses: string[] = ["i.archived_at IS NULL"];
  const admin=session.role==="admin"||session.role==="super_admin";
  const scope=admin?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL,scopeArgs=admin?[]:[session.staffId];
  const args:(string|number)[]=[...scopeArgs];if(!admin)clauses.push(STAFF_CUSTOMER_SCOPE_SQL);
  if (status) { clauses.push("i.status = ?"); args.push(status); }
  if (Number.isSafeInteger(customerId) && customerId > 0) { clauses.push("i.customer_id = ?"); args.push(customerId); }
  if (q) {
    const pattern = "%"+q+"%";
    clauses.push(`(
      i.invoice_number LIKE ? OR CAST(i.id AS TEXT) LIKE ? OR
      c.name LIKE ? OR c.phone LIKE ? OR c.email LIKE ? OR
      c.client_code LIKE ? OR c.username LIKE ? OR c.mobile_number LIKE ? OR
      c.address LIKE ? OR c.present_address LIKE ? OR c.permanent_address LIKE ? OR
      EXISTS (SELECT 1 FROM packages sp WHERE sp.id=c.package_id AND sp.name LIKE ?) OR
      EXISTS (SELECT 1 FROM payments pay WHERE pay.invoice_id=i.id AND pay.transaction_id LIKE ?) OR
      EXISTS (
        SELECT 1 FROM config_options sb
        LEFT JOIN config_options ssz ON ssz.id=sb.parent_id
        LEFT JOIN config_options sz ON sz.id=ssz.parent_id
        WHERE sb.id=c.box_id AND (sb.name LIKE ? OR ssz.name LIKE ? OR sz.name LIKE ?)
      )
    )`);
    args.push(...Array(16).fill(pattern));
  }
  const where = clauses.length ? "WHERE "+clauses.join(" AND ") : "";
  const count = await db.prepare(`SELECT COUNT(*) AS total FROM invoices i LEFT JOIN customers c ON c.id=i.customer_id ${where}`).bind(...args).first<{total:number}>();
  const total = Number(count?.total || 0);
  const limit = showAll ? Math.max(total,1) : selectedLimit;
  const pages = Math.max(1,Math.ceil(total/limit));
  const current = Math.min(page,pages);
  const {results: invoices} = await db.prepare(`
    SELECT i.id,i.invoice_number,i.customer_id,i.amount,i.status,i.issue_date,i.due_date,i.paid_date,
      i.payment_method,c.name AS customer_name,c.phone AS customer_phone,c.client_code,c.username,
      (SELECT n.status FROM invoice_notifications n WHERE n.invoice_id=i.id AND n.channel='sms' ORDER BY n.id DESC LIMIT 1) AS sms_status,
      (SELECT n.status FROM invoice_notifications n WHERE n.invoice_id=i.id AND n.channel='email' ORDER BY n.id DESC LIMIT 1) AS email_status
    FROM invoices i LEFT JOIN customers c ON c.id=i.customer_id ${where}
    ORDER BY i.created_at DESC,i.id DESC LIMIT ? OFFSET ?
  `).bind(...args,limit,(current-1)*limit).all();
  const {results: customers} = await db.prepare("SELECT id,name,phone,client_code,username,monthly_bill,package_id FROM customers c WHERE lower(trim(c.status)) = 'active' AND c.archived_at IS NULL"+scope+" ORDER BY name,id LIMIT 500").bind(...scopeArgs).all();
  const summary = await db.prepare(`SELECT
    COUNT(*) AS total,
    COALESCE(SUM(CASE WHEN i.status IN ('unpaid','partial','overdue') THEN MAX(i.amount-COALESCE((SELECT SUM(p.amount+COALESCE(p.discount_amount,0)) FROM payments p WHERE p.invoice_id=i.id AND lower(p.payment_status)='completed'),0),0) ELSE 0 END),0) AS due,
    COALESCE((SELECT SUM(p.amount+p.advance_amount) FROM payments p JOIN invoices i ON i.id=p.invoice_id JOIN customers c ON c.id=i.customer_id WHERE lower(p.payment_status)='completed' AND i.archived_at IS NULL ${scope}),0) AS collected
    FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.archived_at IS NULL ${scope}`).bind(...scopeArgs,...scopeArgs).first();
  
  return {hiddenCols:await pageColumnsFor(env,"/billing"),studio:await studioFieldsFor(env,"billing"),publishedSections:await formSections(db,"billing"),invoices,customers,summary,total,page:current,pages,limit,showAll,status,q,customerId:Number.isSafeInteger(customerId)&&customerId>0?customerId:null,canCreate:hasPermission(session,"billing.create_invoice")};
}

const money=(v:unknown)=>displayBdt(v||0, {minimumFractionDigits:2,maximumFractionDigits:2});
export default function BillingPage(){
   const { t } = useUiLanguage();
const data=useLoaderData<typeof loader>();
 const fetcher=useFetcher<any>();
 const revalidator=useRevalidator();
 const initialCustomer=data.customers.find((x:any)=>Number(x.id)===Number(data.customerId)) as any;
 const [customerId,setCustomerId]=useState(data.customerId?String(data.customerId):"");
 const [amount,setAmount]=useState(initialCustomer?String(initialCustomer.monthly_bill||""):"");
 const [dueDate,setDueDate]=useState("");
 const [notes,setNotes]=useState("");
 const [notice,setNotice]=useState("");
 useEffect(()=>{const customer=data.customers.find((x:any)=>Number(x.id)===Number(data.customerId)) as any;setCustomerId(data.customerId?String(data.customerId):"");setAmount(customer?String(customer.monthly_bill||""):"");},[data.customerId]);
 useEffect(()=>{ if(fetcher.data){const smsStatus=t(fetcher.data.sms_sent?"Sent":"Not sent");const emailRaw=String(fetcher.data.email_status||"unknown");const emailKey=emailRaw.toLowerCase();const emailStatus=emailKey==="sent"||emailKey==="not sent"||emailKey==="unknown"?t(emailKey==="sent"?"Sent":emailKey==="not sent"?"Not sent":"Unknown"):emailRaw;const successMessage=t("Invoice created. SMS: {sms} · Email: {email}").replace("{sms}",smsStatus).replace("{email}",emailStatus);setNotice(fetcher.data.success ? successMessage : (fetcher.data.message||fetcher.data.error||t("Invoice creation failed"))); if(fetcher.data.success){setCustomerId("");setAmount("");setDueDate("");setNotes("");revalidator.revalidate();}} },[fetcher.data]);
 const submit=(event:React.FormEvent<HTMLFormElement>)=>{event.preventDefault();setNotice("");const inputs=new FormData(event.currentTarget);const custom_fields=Object.fromEntries([...new Set([...inputs.keys()].filter(k=>k.startsWith("ui_field.")))].map(k=>[k.slice(9),inputs.getAll(k).map(String)]));fetcher.submit({custom_fields,studio_fields:Object.fromEntries(Array.from(inputs).filter(([k])=>k.startsWith("studio.")).map(([k,v])=>[k.slice(7),String(v)])),customer_id:Number(customerId),amount:Number(amount),due_date:dueDate,notes,...(inputs.get("billing_period")?{billing_period:String(inputs.get("billing_period"))}:{})},{method:"post",action:"/api/invoices",encType:"application/json"});};
 const show=(id:string)=>!data.hiddenCols?.includes(id);
 const pageUrl=(p:number)=>"/billing?page="+p+"&limit="+(data.showAll?"all":data.limit)+"&status="+encodeURIComponent(data.status)+"&q="+encodeURIComponent(data.q)+(data.customerId?"&customer="+data.customerId:"");
 return <div className="bill-page">
 <style>{`
 .bill-page{color:#1e293b}.bill-head{display:flex;justify-content:space-between;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:18px}.bill-head h1{font-size:24px;margin:0}.bill-muted{color:#718096;font-size:12px}.bill-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin:16px 0}.bill-stat,.bill-card{background:#fff;border:1px solid #e2e8f0;border-radius:11px;padding:15px}.bill-stat small{display:block;color:#64748b}.bill-stat strong{display:block;font-size:20px;margin-top:6px;overflow-wrap:anywhere}.bill-grid{display:grid;grid-template-columns:minmax(260px,340px) minmax(0,1fr);gap:14px;align-items:start}.bill-card h2{font-size:16px;margin:0 0 13px}.bill-form label{display:block;font-size:12px;font-weight:700;margin:10px 0 5px}.bill-form input,.bill-form select,.bill-form textarea,.bill-filter input,.bill-filter select{width:100%;border:1px solid #cbd5e1;border-radius:7px;padding:10px;background:#fff;color:#1e293b}.bill-form button{width:100%;border:0;border-radius:8px;background:#1d4ed8;color:#fff;padding:11px;margin-top:13px;font-weight:700}.bill-form button:disabled{opacity:.55}.bill-filter{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}.bill-filter input{flex:1;min-width:150px}.bill-filter select{width:auto}.bill-table-wrap{overflow:auto}.bill-table{width:100%;border-collapse:collapse;min-width:690px;font-size:12px}.bill-table th{text-align:left;background:#f8fafc;color:#475569;padding:11px 9px}.bill-table td{padding:11px 9px;border-bottom:1px solid #edf0f4}.bill-status{padding:4px 8px;border-radius:20px;background:#fff7ed;color:#9a5410;font-size:10px}.bill-status.paid{background:#dcfce7;color:#166534}.bill-pages{display:flex;justify-content:space-between;gap:10px;align-items:center;margin-top:13px;font-size:12px}.bill-pages a{border:1px solid #cbd5e1;border-radius:6px;padding:7px 10px}.bill-notice{background:#eff6ff;color:#1e40af;padding:10px;border-radius:8px;font-size:12px;margin:10px 0}.bill-empty{text-align:center;padding:24px;color:#94a3b8}@media(max-width:1100px){.bill-grid{grid-template-columns:1fr}.bill-stats{grid-template-columns:1fr 1fr 1fr}}@media(max-width:520px){.bill-stats{grid-template-columns:1fr}.bill-card{padding:12px}}`}</style>
 <header className="bill-head"><div><h1>{t("Billing & Invoice")}</h1><div className="bill-muted">{t("Invoice generation, due tracking and delivery status")}</div></div><a href="/billing/collections" style={{background:"#1e3a5f",color:"#fff",padding:"9px 13px",borderRadius:8,fontSize:12,fontWeight:700}}>{t("Daily Bill Collection →")}</a><a href="/billing/payment-settlements" style={{background:"#ecfdf5",color:"#047857",padding:"9px 13px",borderRadius:8,fontSize:12,fontWeight:700,border:"1px solid #b7edd5"}}>{t("Payment Settlements")}</a><a href="/billing/daily-operations" style={{background:"#eff6ff",color:"#164e91",padding:"9px 13px",borderRadius:8,fontSize:12,fontWeight:700,border:"1px solid #bfdbfe"}}>{t("Daily Billing Preview")}</a><span className="bill-muted">{data.total} invoices</span></header>
 <section className="bill-stats"><div className="bill-stat"><small>{t("Total invoices")}</small><strong>{Number((data.summary as any)?.total||0).toLocaleString("en-BD")}</strong></div><div className="bill-stat"><small>{t("Total collected")}</small><strong>{money((data.summary as any)?.collected)}</strong></div><div className="bill-stat"><small>{t("Outstanding due")}</small><strong>{money((data.summary as any)?.due)}</strong></div></section><div className="bill-muted">{t("Cash received is based on completed payment entries.")}</div>
 <div className="bill-grid" style={!data.canCreate?{gridTemplateColumns:"1fr"}:undefined}>{data.canCreate&&<section className="bill-card"><h2>{t("Create Invoice")}</h2><div className="bill-muted">{t("Customer bill will be saved before delivery attempts.")}</div>
 <form className="bill-form" onSubmit={submit}><label>{t("Customer *")}</label><select required value={customerId} onChange={e=>{setCustomerId(e.target.value);const c=data.customers.find((x:any)=>String(x.id)===e.target.value) as any;if(c)setAmount(String(c.monthly_bill||""));}}><option value="">{t("Select customer")}</option>{data.customers.map((c:any)=><option key={c.id} value={c.id}>{c.name} · {c.client_code||t("No Code")} · {c.phone||t("No mobile")} · #{c.id}</option>)}</select>
 <label>{t("Invoice amount (BDT) *")}</label><input type="number" min="0.01" max="100000000" step="0.01" required value={amount} onChange={e=>setAmount(e.target.value)} placeholder={t("e.g. 1000")}/>
 <label>{t("Billing Period")}</label><input type="month" name="billing_period"/><small>{t("Choose a month for recurring discount and VAT; leave blank for other charges.")}</small>
 <label>{t("Due date")}</label><input type="date" value={dueDate} onChange={e=>setDueDate(e.target.value)}/>
 <label>{t("Notes")}</label><textarea rows={3} maxLength={1000} value={notes} onChange={e=>setNotes(e.target.value)} placeholder={t("Optional note")}/>
 <PublishedFields sections={data.publishedSections}/>{data.studio&&<DynamicCustomFields key={fetcher.data?.invoice_number??"new"} view={data.studio}/>}<button type="submit" disabled={fetcher.state!=="idle"||!customerId||!amount}>{fetcher.state!=="idle"?t("Creating..."):t("Create & Send Invoice")}</button></form>
 {notice&&<div className="bill-notice" role="status">{notice}</div>}
 <p className="bill-muted">{t("SMS/Email delivery depends on provider configuration. Invoice link supports print / save as PDF.")}</p></section>}
 <section className="bill-card"><h2>{t("Invoice Records")}</h2><Form method="get" action="/billing" className="bill-filter"><UnifiedSearchBar name="q" defaultValue={data.q} placeholder={t("Search invoice, Customer Code, name, mobile, PPPoE, package, transaction ID...")} /><select name="status" defaultValue={data.status}><option value="">{t("All statuses")}</option><option value="unpaid">{t("Unpaid")}</option><option value="partial">{t("Partially Paid")}</option><option value="overdue">{t("Overdue")}</option><option value="paid">{t("Paid")}</option><option value="cancelled">{t("Cancelled")}</option></select>{data.customerId&&<input type="hidden" name="customer" value={data.customerId}/>}<label style={{display:"flex",alignItems:"center",gap:6,fontSize:12,margin:0,whiteSpace:"nowrap"}}>{t("Show entries")}<select name="limit" defaultValue={data.showAll?"all":String(data.limit)} onChange={e=>e.currentTarget.form?.requestSubmit()} style={{width:82,padding:"7px 8px"}}>{PAGE_SIZES.map(size=><option key={size} value={size}>{size.toLocaleString("en-BD")}</option>)}<option value="all">{t("All")}</option></select></label></Form>
 <div className="bill-table-wrap"><table className="bill-table"><thead><tr>{show("invoice")&&<th>{t("Invoice")}</th>}{show("customer")&&<th>{t("Customer")}</th>}{show("amount")&&<th>{t("Amount")}</th>}{show("due")&&<th>{t("Due")}</th>}{show("status")&&<th>{t("Status")}</th>}{show("sms")&&<th>{t("SMS")}</th>}{show("email")&&<th>{t("Email")}</th>}</tr></thead><tbody>{data.invoices.map((i:any)=><tr key={i.id}>{show("invoice")&&<td><b>{i.invoice_number}</b><div className="bill-muted">#{i.id}</div></td>}{show("customer")&&<td>{i.customer_name||"—"}<div className="bill-muted">{i.client_code ? `Code: ${i.client_code}` : ""}{i.customer_phone ? ` · ${i.customer_phone}` : ""}{i.username ? ` · PPPoE: ${i.username}` : ""}</div></td>}{show("amount")&&<td>{money(i.amount)}</td>}{show("due")&&<td>{i.due_date||"—"}</td>}{show("status")&&<td><span className={"bill-status "+(i.status==="paid"?"paid":"")}>{i.status}</span></td>}{show("sms")&&<td>{i.sms_status||"—"}</td>}{show("email")&&<td>{i.email_status||"—"}</td>}</tr>)}</tbody></table>{!data.invoices.length&&<div className="bill-empty">{t("No invoice records found.")}</div>}</div>
 <div className="bill-pages"><span>Page {data.page} of {data.pages} · {data.total} records</span><span><a href={pageUrl(Math.max(1,data.page-1))}>{t("Previous")}</a> <a href={pageUrl(Math.min(data.pages,data.page+1))}>{t("Next")}</a></span></div>
 </section></div></div>;
}
