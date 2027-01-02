import {displayBdt} from "../lib/display-format";
import type {LoaderFunctionArgs} from "react-router";
import {useLoaderData} from "react-router";
import "../styles/print-sheet.css";
import {useUiLanguage} from "../lib/use-ui-language";
import {getStaffSession,hasPermission,type AuthEnv,type StaffSession} from "../lib/auth.server";
import {advanceRecoveryReady,payrollAdvanceTotal} from "../lib/hrm-payroll-advance.server";
import {hrmFinanceScope} from "../lib/hrm-finance-scope.server";
const admin=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
const money=(v:unknown)=>displayBdt(v||0, {minimumFractionDigits:2,maximumFractionDigits:2});
export async function loader({request,context,params}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)throw new Response("Authentication required",{status:401});
 const id=Number(params.payrollId);
 if(!Number.isSafeInteger(id)||id<1)throw new Response("Invalid payslip ID",{status:404});
 const advances=await advanceRecoveryReady(env.DB)?payrollAdvanceTotal("p"):"0";
 const row=await env.DB.prepare(`SELECT ${advances} AS advance_minor,p.id,p.staff_id,st.name AS staff_name,st.department,st.email,p.month,p.basic_salary,p.overtime_pay,p.deductions,p.bonus,p.net_salary,p.present_days,p.absent_days,p.overtime_hours,p.status,p.generated_at,p.approved_at,p.paid_date,
 d.payment_method,d.payment_reference,d.payment_date,d.recorded_at
 FROM payroll p JOIN staff st ON st.id=p.staff_id LEFT JOIN hrm_payroll_disbursements d ON d.payroll_id=p.id WHERE p.id=?`).bind(id).first<any>();
 if(!row)throw new Response("Payslip not found",{status:404});
 const own=row.staff_id===s.staffId;
 const selfAllowed=own&&(admin(s)||hasPermission(s,"hrm.payroll.payslip.self"));
 const reviewer=admin(s)||hasPermission(s,"hrm.payroll.view");
 if(!selfAllowed&&!reviewer)throw new Response("Payslip permission denied",{status:403});
 if(!own){
  const scope=hrmFinanceScope(s,"p.staff_id");
  const scoped=await env.DB.prepare("SELECT 1 FROM payroll p WHERE p.id=? AND "+scope.sql).bind(id,...scope.args).first();
  if(!scoped)throw new Response("Payslip outside permitted Branch/POP scope",{status:403});
 }
 if(own&&!reviewer&&!["approved","paid"].includes(row.status))throw new Response("Payslip is available to staff after approval",{status:403});
 return Response.json({payroll:row,viewer:s.staffId},{headers:{"Cache-Control":"private, no-store"}});
}
export default function PayrollPayslip(){
 const {t:translate}=useUiLanguage();
 const {payroll:p}=useLoaderData<typeof loader>() as {payroll:{id:number;staff_id:number;staff_name:string;department:string|null;month:string;basic_salary:number;overtime_pay:number;deductions:number;advance_minor:number;bonus:number;net_salary:number;present_days:number;absent_days:number;overtime_hours:number;status:string;approved_at:string|null;paid_date:string|null;payment_date:string|null;payment_method:string|null;payment_reference:string|null}};
 const advance=Number(p.advance_minor||0)/100;
 const t:React.CSSProperties={padding:"10px 11px",borderBottom:"1px solid #e1e7ee",fontSize:13};
 return <main className="print-sheet payslip" style={{maxWidth:780,margin:"0 auto",color:"#18364d",background:"#fff",padding:25,borderRadius:13,border:"1px solid #dee6ee"}}>
  <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,flexWrap:"wrap"}}>
   <div><h1 style={{fontSize:25,margin:"0 0 4px"}}>{translate("JupiterBD · Salary Payslip")}</h1><p style={{margin:0,fontSize:12,color:"#64748b"}}>{translate("Confidential HR & Payroll statement")}</p></div>
   <button type="button" className="btn-3d print-hide" data-variant="plum" onClick={()=>window.print()}>{translate("Print / Save as PDF")}</button>
  </div>
  <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:12,margin:"23px 0",fontSize:13}}>
   <div><strong>{translate("Employee")}</strong><div>{p.staff_name}</div><div style={{color:"#64748b"}}>{p.department||"—"} · Staff #{p.staff_id}</div></div>
   <div><strong>{translate("Pay Period")}</strong><div>{p.month}</div><div style={{color:"#64748b"}}>Payslip #{p.id} · {translate(p.status.toLowerCase())}</div></div>
  </div>
  <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}><thead><tr style={{textAlign:"left",background:"#f0f6fa"}}><th style={t}>{translate("Salary Component")}</th><th style={{...t,textAlign:"right"}}>{translate("Amount (BDT)")}</th></tr></thead><tbody>
   <tr><td style={t}>{translate("Basic Monthly Salary")}</td><td style={{...t,textAlign:"right"}}>{money(p.basic_salary)}</td></tr>
   <tr><td style={t}>{translate("Overtime Pay")} ({Number(p.overtime_hours||0).toFixed(2)} {translate("hours")})</td><td style={{...t,textAlign:"right"}}>{money(p.overtime_pay)}</td></tr>
   <tr><td style={t}>{translate("Bonus")}</td><td style={{...t,textAlign:"right"}}>{money(p.bonus)}</td></tr>
   <tr><td style={t}>{translate("Absence & other deductions")}</td><td style={{...t,textAlign:"right"}}>-{money(Math.max(0,p.deductions-advance))}</td></tr>
   {advance>0?<tr><td style={t}>{translate("Salary advance deduction")}</td><td style={{...t,textAlign:"right"}}>-{money(advance)}</td></tr>:null}
   <tr style={{fontWeight:800,background:"#f3f8fb"}}><td style={t}>{translate("Net Salary")}</td><td style={{...t,textAlign:"right",fontSize:17}}>{money(p.net_salary)}</td></tr>
  </tbody></table>
  <p style={{fontSize:12,color:"#64748b"}}>{translate("Recorded attendance")}: {p.present_days} {translate("present days")} · {p.absent_days} {translate("absent days")}. {translate("Mobile and biometric punches from the same date count as one salary day.")}</p>
  <section style={{marginTop:17,padding:14,background:"#f7fafc",borderRadius:9,fontSize:12,lineHeight:1.9}}>
   <strong>{translate("Status")}: {translate(p.status.toLowerCase())}</strong><div>{translate("Approved at")}: {p.approved_at||translate("Not approved")}</div>
   {p.status==="paid"?<><div>{translate("Recorded Payment Date")}: {p.payment_date||p.paid_date||"—"}</div><div>{translate("Payment Method")}: {p.payment_method?translate(p.payment_method.replaceAll("_"," ")):"—"}</div><div>{translate("External Payment Reference")}: {p.payment_reference||"—"}</div></>:<div>{translate("Not marked paid. This payslip does not prove payment.")}</div>}
  </section>
  <p style={{fontSize:11,color:"#718096",marginTop:17}}>{translate("Generated from approved JupiterBD ERP HR records. Employer confirmation and actual payment evidence are maintained separately; this page is private and should not be shared publicly.")}</p>
 </main>;
}
