import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import {hrmFinanceScope} from "../lib/hrm-finance-scope.server";
import {monthlyWorkingDays,type WeeklyRoster} from "../lib/hrm-weekly-off";
import {advanceRecoveryReady,advanceTenant,applyAdvanceRecovery,payrollAdvanceTotal} from "../lib/hrm-payroll-advance.server";
import {loadAbsenceCalendars} from "../lib/hrm-absence-calendar.server";
function allowed(session:any, permission:string){return session.role==="admin"||session.role==="super_admin"||hasPermission(session,permission);}
function validMonth(value:unknown):value is string{return typeof value==="string"&&/^20\d{2}-(0[1-9]|1[0-2])$/.test(value);}
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session)return Response.json({success:false,error:"Authentication required"},{status:401});
 if(!allowed(session,"hrm.payroll.view"))return Response.json({success:false,error:"HRM payroll view permission required"},{status:403});
 const month=new URL(request.url).searchParams.get("month");
 if(!validMonth(month))return Response.json({success:false,error:"A valid payroll month (YYYY-MM) is required."},{status:400});
 const scope=hrmFinanceScope(session,"p.staff_id");
 const advances=await advanceRecoveryReady(env.DB);
 const {results}=await env.DB.prepare(`SELECT p.id,p.staff_id,s.name AS staff_name,p.month,${advances?payrollAdvanceTotal("p"):"0"} AS advance_minor,p.basic_salary,p.overtime_pay,p.deductions,p.bonus,p.net_salary,p.status,p.present_days,p.absent_days,p.overtime_hours,p.generated_at,
 (SELECT COUNT(DISTINCT substr(e.occurred_at,1,10)) FROM hrm_attendance_events e WHERE e.staff_id=p.staff_id AND substr(e.occurred_at,1,7)=p.month AND e.processing_status='processed' AND e.source='Mobile GPS') AS mobile_days,
 (SELECT COUNT(DISTINCT substr(e.occurred_at,1,10)) FROM hrm_attendance_events e WHERE e.staff_id=p.staff_id AND substr(e.occurred_at,1,7)=p.month AND e.processing_status='processed' AND e.source IN ('ZKTeco','Hikvision')) AS device_days,
 (SELECT COUNT(DISTINCT substr(m.occurred_at,1,10)) FROM hrm_attendance_events m WHERE m.staff_id=p.staff_id AND m.processing_status='processed' AND m.source='Mobile GPS' AND substr(m.occurred_at,1,7)=p.month AND EXISTS(SELECT 1 FROM hrm_attendance_events d WHERE d.staff_id=m.staff_id AND d.processing_status='processed' AND d.source IN ('ZKTeco','Hikvision') AND substr(d.occurred_at,1,10)=substr(m.occurred_at,1,10))) AS mixed_days
 FROM payroll p JOIN staff s ON s.id=p.staff_id WHERE p.month=? AND ${scope.sql} ORDER BY s.name`).bind(month,...scope.args).all();
 return Response.json({success:true,payroll:results||[]},{headers:{"Cache-Control":"no-store"}});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return Response.json({success:false,error:"Invalid request"},{status:403});
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session)return Response.json({success:false,error:"Authentication required"},{status:401});
 if(!allowed(session,"hrm.payroll.generate"))return Response.json({success:false,error:"HRM payroll generation permission required"},{status:403});
 let body:any;try{body=await request.json();}catch{return Response.json({success:false,error:"Invalid JSON"},{status:400});}
 if(body?.operation==="advance_recovery"){
  const payrollId=body.payroll_id,amount=body.amount_minor;
  if(!Number.isSafeInteger(payrollId)||payrollId<1||!Number.isSafeInteger(amount)||amount<0||amount>100000000000)return Response.json({success:false,error:"Enter a valid advance deduction amount."},{status:400});
  const tenant=await advanceTenant(env);
  if(!tenant)return Response.json({success:false,error:"Salary advances are switched off."},{status:409});
  const draftScope=hrmFinanceScope(session,"p.staff_id");
  const draft=await env.DB.prepare("SELECT p.staff_id FROM payroll p WHERE p.id=? AND p.status='pending' AND "+draftScope.sql).bind(payrollId,...draftScope.args).first<{staff_id:number}>();
  if(!draft)return Response.json({success:false,error:"Only a pending payroll draft can be changed."},{status:409});
  if(draft.staff_id===session.staffId)return Response.json({success:false,error:"You cannot change your own salary."},{status:403});
  return await applyAdvanceRecovery(env.DB,tenant,payrollId,amount,session.staffId)?Response.json({success:true,message:"Advance deduction updated."}):Response.json({success:false,error:"Payroll status changed. Refresh and try again."},{status:409});
 }
 const month=body?.month;if(!validMonth(month))return Response.json({success:false,error:"A valid payroll month (YYYY-MM) is required."},{status:400});
 const [year,monthNumber]=month.split("-").map(Number);const periodStart=month+"-01";const periodEnd=new Date(Date.UTC(year,monthNumber,0)).toISOString().slice(0,10);
 const rule=await env.DB.prepare("SELECT monthly_working_days,standard_work_hours,overtime_multiplier,absent_deduction_enabled FROM hrm_payroll_rules WHERE is_default=1 AND is_active=1 LIMIT 1").first<any>();
 const workHours=Math.max(1,Number(rule?.standard_work_hours||8));const multiplier=Math.max(1,Number(rule?.overtime_multiplier||1.5));
 const scope=hrmFinanceScope(session,"s.id");
 const {results}=await env.DB.prepare(`SELECT s.id,s.salary,s.hire_date,COALESCE(SUM(CASE WHEN lower(e.status) IN ('present','late','half_day') THEN 1 ELSE 0 END),0) AS present_days,COALESCE(SUM(CASE WHEN lower(e.status)='absent' THEN 1 ELSE 0 END),0) AS absent_days,COALESCE(SUM(e.overtime_hours),0) AS overtime_hours FROM staff s LEFT JOIN employee_attendance e ON e.staff_id=s.id AND substr(e.date,1,7)=? WHERE s.is_active=1 AND ${scope.sql} GROUP BY s.id,s.salary,s.hire_date`).bind(month,...scope.args).all<any>();
 const [rosterResult]=await Promise.all([
  env.DB.prepare("SELECT r.staff_id,r.weekday,r.effective_from FROM hrm_weekly_off_roster r JOIN staff s ON s.id=r.staff_id WHERE r.effective_from<=? AND s.is_active=1 AND "+scope.sql).bind(periodEnd,...scope.args).all<WeeklyRoster>()
 ]);
 const calendars=await loadAbsenceCalendars(env.DB,month,new Date(Date.now()+6*3600000).toISOString().slice(0,10),(results||[]).map(r=>({id:Number(r.id),hire_date:r.hire_date||null})));
 const advancesFor=await advanceTenant(env);
 let created=0,existing=0,skippedNeedsRoster=0;
 for(const row of results||[]){
  const salary=Math.max(0,Number(row.salary||0));
  const history=(rosterResult.results||[]).filter(r=>r.staff_id===row.id);
  const workingDays=monthlyWorkingDays(month,history,4);
  const attendanceCalendar=calendars.get(Number(row.id));
  if((attendanceCalendar?.unconfiguredDates.length||0)>0){skippedNeedsRoster++;continue;}
  // Verified past working days without a punch are absent. Weekly offs, leave and holidays are excluded.
  const absent=attendanceCalendar?.absentDates.length||0;
  const present=Number(row.present_days||0),overtime=Number(row.overtime_hours||0);
  const deduction=Number(rule?.absent_deduction_enabled===0?0:(salary/workingDays)*absent);
  const overtimePay=salary/(workingDays*workHours)*overtime*multiplier;
  const net=Math.max(0,salary+overtimePay-deduction);
  const [result]=await env.DB.batch([
   env.DB.prepare("INSERT OR IGNORE INTO payroll(staff_id,month,basic_salary,overtime_pay,deductions,bonus,net_salary,status,period_start,period_end,present_days,absent_days,overtime_hours,generated_at,generated_by) SELECT s.id,?,?,?,?,0,?,'pending',?,?,?,?,?,datetime('now'),? FROM staff s WHERE s.id=? AND s.is_active=1 AND s.salary IS ? AND "+scope.sql).bind(month,salary,overtimePay,deduction,net,periodStart,periodEnd,present,absent,overtime,session.staffId,row.id,row.salary,...scope.args),
   env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) SELECT ?,'hrm.payroll.draft.generated','hrm','payroll',?,NULL,? WHERE changes()=1").bind(session.staffId,String(row.id),JSON.stringify({month,status:"pending",basic_salary:salary,overtime_pay:overtimePay,deductions:deduction,net_salary:net,present_days:present,absent_days:absent,overtime_hours:overtime,working_days:workingDays}))
  ]);
  if(Number(result.meta?.changes||0)>0){
   created++;
   const draft=advancesFor?await env.DB.prepare("SELECT id FROM payroll WHERE staff_id=? AND month=? AND status='pending'").bind(row.id,month).first<{id:number}>():null;
   if(advancesFor&&draft)await applyAdvanceRecovery(env.DB,advancesFor,draft.id,100000000000,session.staffId);
  }else existing++;
 }
 return Response.json({success:true,message:"Payroll draft generated. Existing payroll rows were left unchanged. Working days use the four-off calendar, and past missed workdays count as absent after the roster starts. Employees with missing roster dates are skipped pending HR review. Existing payroll records were not modified; approval and payment are separate.",created,existing,skippedNeedsRoster,month},{headers:{"Cache-Control":"no-store"}});
}
