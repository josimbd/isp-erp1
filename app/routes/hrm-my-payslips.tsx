import { StudioTable } from "../components/StudioTable";
import type {LoaderFunctionArgs} from "react-router";
import {useLoaderData} from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)throw new Response("Authentication required",{status:401});
 if(s.role!=="admin"&&s.role!=="super_admin"&&!hasPermission(s,"hrm.payroll.payslip.self"))throw new Response("My Payslip permission required",{status:403});
 const {results}=await env.DB.prepare("SELECT id,month,net_salary,status,approved_at,paid_date FROM payroll WHERE staff_id=? AND status IN ('approved','paid') ORDER BY month DESC,id DESC LIMIT 72").bind(s.staffId).all();
 return Response.json({name:s.name,payslips:results||[]},{headers:{"Cache-Control":"private, no-store"}});
}
export default function MyPayslips(){
 const {t}=useUiLanguage();
 const {name,payslips}=useLoaderData<typeof loader>() as {name:string;payslips:{id:number;month:string;net_salary:number;status:string;approved_at:string|null;paid_date:string|null}[]};
 return <main className="erp-fluid-workspace" style={{display:"grid",gap:15,color:"var(--color-text-main,var(--jos-ink))"}}>
  <header><div style={{fontSize:12,color:"var(--jos-muted)"}}>{t("JupiterBD ERP / HR & Payroll / Staff Self Service")}</div><h1 style={{fontSize:25,margin:"5px 0"}}>{t("My Payslips")}</h1><p style={{fontSize:13,color:"var(--jos-muted)",margin:0}}>{t("Approved and paid salary statements for")} {name}. {t("Your own records only; pending drafts are not published to Staff.")}</p></header>
  <section style={{background:"var(--bg-surface,var(--jos-paper))",border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:12,padding:16,overflowX:"auto"}}>
   <StudioTable tableId="t1" style={{borderCollapse:"collapse",width:"100%",minWidth:550,fontSize:13}}><thead><tr style={{background:"var(--workspace-soft-surface,color-mix(in srgb,var(--bg-surface,var(--jos-paper)) 94%,var(--color-text-main,var(--jos-ink))))",textAlign:"left"}}>{["Salary Month","Net Salary","Status","Payment Date","Payslip"].map(x=><th key={x} style={{padding:11}}>{t(x)}</th>)}</tr></thead><tbody>
   {payslips.map((p:any)=><tr key={p.id} style={{borderBottom:"1px solid #e5ebf2"}}><td style={{padding:11}}>{p.month}</td><td style={{padding:11}}>৳{Number(p.net_salary||0).toLocaleString("en-BD",{minimumFractionDigits:2})}</td><td style={{padding:11,color:p.status==="paid"?"#087443":"#976022",fontWeight:700}}>{t(p.status)}</td><td style={{padding:11}}>{p.paid_date||t("Not yet paid")}</td><td style={{padding:11}}><a href={"/modules/hrm-payslip/"+p.id} style={{color:"#176a91",fontWeight:700}}>{t("Print / Save PDF")}</a></td></tr>)}
   {!payslips.length?<tr><td colSpan={5} style={{padding:18,color:"var(--jos-muted)"}}>{t("No approved payslip available yet.")}</td></tr>:null}
  </tbody></StudioTable>
  </section>
 </main>;
}
