import {useState} from "react";
import {useUiLanguage} from "../lib/use-ui-language";
import {displayBdt} from "../lib/display-format";
import "./payroll-drafts.css";
export type PayrollRow={id:number;staff_name:string;month:string;basic_salary:number;overtime_pay:number;overtime_hours:number;deductions:number;advance_minor?:number;net_salary:number;status:string;present_days:number;absent_days:number;mobile_days?:number;device_days?:number;mixed_days?:number};
const money=(value:number)=>displayBdt(value||0,{minimumFractionDigits:2,maximumFractionDigits:2});
export function PayrollDrafts({rows,month,setMonth,busy,generate,approve,reload}:{rows:PayrollRow[];month:string;setMonth:(month:string)=>void;busy:boolean;generate:()=>void;approve:(id:number)=>void;reload:()=>Promise<void>}){
 const {t,language}=useUiLanguage(),bn=language==="bn";
 const [editing,setEditing]=useState<{id:number;amount:string}|null>(null),[saving,setSaving]=useState(false),[error,setError]=useState("");
 async function saveAdvance(){
  if(!editing||saving)return;
  setSaving(true);setError("");
  try{
   const r=await fetch("/api/hrm/payroll",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation:"advance_recovery",payroll_id:editing.id,amount_minor:Math.round(Number(editing.amount)*100)})});
   const j=await r.json() as {success?:boolean;error?:string};
   if(!r.ok||!j.success)throw Error(j.error||"Could not update the advance deduction.");
   setEditing(null);await reload();
  }catch(e){setError(e instanceof Error?e.message:"Could not update the advance deduction.");}finally{setSaving(false);}
 }
 const total=(pick:(row:PayrollRow)=>number)=>money(rows.reduce((sum,row)=>sum+Number(pick(row)||0),0));
 const advance=(row:PayrollRow)=>Number(row.advance_minor||0)/100,other=(row:PayrollRow)=>Math.max(0,row.deductions-advance(row));
 return <section className="payroll-drafts">
  <header><div><h2>{t("Payroll Drafts")}</h2><p>{t("Generate one pending draft per active staff member; existing rows are never overwritten.")}</p></div>
   <div><input aria-label={t("Payroll month")} type="month" value={month} onChange={e=>setMonth(e.target.value)}/><button type="button" className="btn-3d" data-variant="plum" disabled={busy} onClick={generate}>{t("Generate Drafts")}</button></div></header>
  {error?<p role="alert">{t(error)}</p>:null}
  <div className="payroll-scroll"><table><thead><tr>{["Staff","Basic Salary","Overtime Pay","Absence Deduction","Advance Deduction","Net Salary","Attendance","Status","Actions"].map(x=><th key={x}>{t(x)}</th>)}</tr></thead>
   <tbody>{rows.map(p=><tr key={p.id}>
    <td data-label={t("Staff")}><strong>{p.staff_name}</strong><small>{p.month}</small></td><td data-label={t("Basic Salary")}>{money(p.basic_salary)}</td>
    <td data-label={t("Overtime Pay")}>{money(p.overtime_pay)}<small>{Number(p.overtime_hours||0).toFixed(2)} {t("hours")}</small></td>
    <td data-label={t("Absence Deduction")}>{money(other(p))}</td>
    <td data-label={t("Advance Deduction")}>{editing?.id===p.id?<form onSubmit={e=>{e.preventDefault();void saveAdvance();}}><input aria-label={t("Advance Deduction")} type="number" min="0" step="0.01" required value={editing.amount} onChange={e=>setEditing({id:p.id,amount:e.target.value})}/><button className="btn-3d" disabled={saving}>{t("Save")}</button><button type="button" className="btn-3d" data-variant="plain" onClick={()=>setEditing(null)}>{t("Cancel")}</button></form>
     :<>{money(advance(p))}{p.status==="pending"&&advance(p)>0?<button type="button" className="payroll-link" onClick={()=>setEditing({id:p.id,amount:String(advance(p))})}>{t("Change")}</button>:null}</>}</td>
    <td data-label={t("Net Salary")}><strong>{money(p.net_salary)}</strong></td>
    <td data-label={t("Attendance")}>{t("Present Days")}: {p.present_days} · {t("Absent")}: {p.absent_days}<small>{t("Mobile Days")}: {p.mobile_days??0} · {t("Device Days")}: {p.device_days??0} · {t("Both Sources")}: {p.mixed_days??0}</small></td>
    <td data-label={t("Status")}><span className="payroll-status" data-status={p.status}>{t(p.status)}</span></td>
    <td data-label={t("Actions")}><div className="payroll-actions">{p.status==="pending"?<button type="button" className="btn-3d" data-variant="success" disabled={busy} onClick={()=>approve(p.id)}>{t("Approve")}</button>:null}<a className="btn-3d" href={"/modules/hrm-payslip/"+p.id}>{bn?"পেস্লিপ":"Payslip"}</a></div></td></tr>)}
    {!rows.length?<tr><td colSpan={9}>{t("No payroll draft for this month.")}</td></tr>:null}</tbody>
   {rows.length?<tfoot><tr><th>{t("Total")}</th><td>{total(r=>r.basic_salary)}</td><td>{total(r=>r.overtime_pay)}</td><td>{total(other)}</td><td>{total(advance)}</td><td>{total(r=>r.net_salary)}</td><td colSpan={3}/></tr></tfoot>:null}</table></div>
  <p>{t("Payroll counts each employee/date once even when Mobile GPS and ZKTeco/Hikvision punches occur on the same date. Both Sources shows overlapping days; original source evidence is retained. Calculations use configured working days, overtime and explicitly recorded absent days. Payment is separate.")}</p>
 </section>;
}
