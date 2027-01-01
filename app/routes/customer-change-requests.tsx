import { useUiLanguage } from "../lib/use-ui-language";
import { Form, Link, redirect, useActionData, useLoaderData } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";

import { getStaffSession, type AuthEnv } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
async function customerScope(env:Env, request:Request) {
 const staff=await getStaffSession(env as AuthEnv,request);
 if(!staff) throw new Response("Unauthorized",{status:401});
 return staff.role==="admin"||staff.role==="super_admin"?{sql:"1=1",args:[]}:{sql:STAFF_CUSTOMER_SCOPE_SQL,args:[staff.staffId]};
}
export async function loader({context,request}:LoaderFunctionArgs) {
 const env=context.cloudflare.env as Env;
 const scope=await customerScope(env,request);
 const [customers,packages,requests]=await Promise.all([
  env.DB.prepare(`SELECT c.id,c.name,c.phone,c.package_id FROM customers c WHERE ${scope.sql} ORDER BY c.name LIMIT 1000`).bind(...scope.args).all(),
  env.DB.prepare("SELECT id,name,price FROM packages WHERE is_active=1 ORDER BY name").all(),
  env.DB.prepare(`SELECT r.*,c.name AS customer_name,c.phone,p.name AS requested_package FROM customer_change_requests r JOIN customers c ON c.id=r.customer_id LEFT JOIN packages p ON p.id=r.requested_package_id WHERE ${scope.sql} ORDER BY r.created_at DESC LIMIT 200`).bind(...scope.args).all()
 ]);
 return {customers:customers.results,packages:packages.results,requests:requests.results};
}
export async function action({context,request}:ActionFunctionArgs) {
 const env=context.cloudflare.env as Env; const f=await request.formData();
 const customerId=Number(f.get("customer_id")); const type=String(f.get("request_type")||"");
 const rawPackage=String(f.get("requested_package_id")||""); const packageId=rawPackage?Number(rawPackage):null;
 const details=String(f.get("details")||"").trim().slice(0,2000);
 if(!Number.isSafeInteger(customerId)||customerId<=0) return {error:"একজন বৈধ Customer নির্বাচন করুন।"};
 if(!["package_change","relocation","service_change","disconnection"].includes(type)) return {error:"Request type সঠিক নয়।"};
 const scope=await customerScope(env,request);
 const customer=await env.DB.prepare(`SELECT c.id,c.package_id FROM customers c WHERE c.id=? AND ${scope.sql}`).bind(customerId,...scope.args).first<{id:number;package_id:number|null}>();
 if(!customer) return {error:"Customer পাওয়া যায়নি।"};
 if(type==="package_change" && (!packageId||!Number.isSafeInteger(packageId)||packageId<=0)) return {error:"নতুন Package নির্বাচন করুন।"};
 if(packageId!==null){const pkg=await env.DB.prepare("SELECT id FROM packages WHERE id=? AND is_active=1").bind(packageId).first();if(!pkg)return {error:"Package পাওয়া যায়নি।"};}
 const number="JBD-CHG-"+crypto.randomUUID().slice(0,8).toUpperCase();
 await env.DB.prepare("INSERT INTO customer_change_requests(request_number,customer_id,request_type,current_package_id,requested_package_id,details) VALUES(?,?,?,?,?,?)").bind(number,customerId,type,customer.package_id,packageId,details||null).run();
 return redirect("/customers/change-requests");
}
export default function ChangeRequestsPage(){
  const { t } = useUiLanguage();
 const {customers,packages,requests}=useLoaderData<typeof loader>(); const result=useActionData<typeof action>();
 const field={width:"100%",padding:10,border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:8,boxSizing:"border-box" as const};
 return <div className="erp-fluid-workspace"><Link to="/customers" style={{color:"#941b81"}}>{t("← Client List")}</Link><h1>{t("Customer Change Requests")}</h1><p style={{color:"var(--jos-muted)"}}>{t("Package পরিবর্তন, relocation, service change ও disconnection আবেদন নথিভুক্ত করুন।")}</p>
 <section style={{background:"var(--bg-surface,var(--jos-paper))",padding:18,border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:12,marginBottom:18}}>{result?.error&&<p role="alert" style={{color:"#b91c1c"}}>{result.error}</p>}
 <Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(210px,1fr))",gap:12}}>
 <label>{t("Customer")}<select name="customer_id" required style={field}><option value="">{t("Select customer")}</option>{customers.map((c:any)=><option key={c.id} value={c.id}>#{c.id} · {c.name} · {c.phone}</option>)}</select></label>
 <label>{t("Request Type")}<select name="request_type" required style={field}><option value="package_change">{t("Package Change")}</option><option value="relocation">{t("Relocation")}</option><option value="service_change">{t("Service Change")}</option><option value="disconnection">{t("Disconnection")}</option></select></label>
 <label>{t("Requested Package")}<select name="requested_package_id" style={field}><option value="">{t("Not applicable")}</option>{packages.map((p:any)=><option key={p.id} value={p.id}>{p.name} · ৳{p.price}</option>)}</select></label>
 <label style={{gridColumn:"1/-1"}}>{t("Details")}<textarea name="details" maxLength={2000} style={field}/></label><button type="submit" style={{padding:"11px 18px",background:"#941b81",color:"#fff",border:0,borderRadius:8,fontWeight:700}}>{t("Submit Request")}</button></Form></section>
 <section style={{background:"var(--bg-surface,var(--jos-paper))",padding:18,border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:12,overflowX:"auto"}}><h2>{t("Recent Requests")} ({requests.length})</h2><table style={{width:"100%",borderCollapse:"collapse",minWidth:750}}><thead><tr>{["Request","Customer","Phone","Type","New Package","Status","Created"].map(x=><th key={x} style={{textAlign:"left",padding:10,borderBottom:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))"}}>{x}</th>)}</tr></thead><tbody>{requests.map((r:any)=><tr key={r.id}>{[r.request_number,r.customer_name,r.phone,r.request_number.startsWith("REG-")?t("Client Registration"):r.request_type.replaceAll("_"," "),r.requested_package||"—",r.status,r.created_at].map((v:any,i)=><td key={i} style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{v}</td>)}</tr>)}{requests.length===0&&<tr><td colSpan={7} style={{padding:20,textAlign:"center"}}>{t("No requests yet.")}</td></tr>}</tbody></table></section></div>;
}
