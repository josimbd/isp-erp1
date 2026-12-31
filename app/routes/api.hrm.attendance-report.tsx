import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv,type StaffSession} from "../lib/auth.server";
import {monthlyWorkingDays,offOnDate,scheduledOffDates,rosterCoversMonth,type WeeklyRoster} from "../lib/hrm-weekly-off";
import {loadAbsenceCalendars} from "../lib/hrm-absence-calendar.server";
const json=(d:unknown,status=200)=>Response.json(d,{status,headers:{"Cache-Control":"no-store"}});
const admin=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
const validMonth=(s:string)=>/^20\d{2}-(0[1-9]|1[0-2])$/.test(s);
const validDate=(s:unknown):s is string=>typeof s==="string"&&/^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(s)&&!Number.isNaN(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const todayDhaka=()=>new Date(Date.now()+6*3600000).toISOString().slice(0,10);
const cell=(v:unknown)=>{const x=String(v??"");return '"'+(/^[\s]*[=+@-]/.test(x)?"'"+x:x).replaceAll('"','""')+'"';};
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 const dashboardSelf=new URL(request.url).searchParams.get("scope")==="self";
 if(dashboardSelf){
  if(!admin(s)&&!hasPermission(s,"hrm.attendance.self")&&!hasPermission(s,"hrm.attendance.report"))return json({success:false,error:"Attendance view permission required"},403);
  const monthSelf=new URL(request.url).searchParams.get("month")||new Date(Date.now()+6*3600000).toISOString().slice(0,7);
  if(!validMonth(monthSelf))return json({success:false,error:"Invalid report month"},400);
  const {results}=await env.DB.prepare("SELECT date,status,work_hours,overtime_hours,break_minutes FROM employee_attendance WHERE staff_id=? AND substr(date,1,7)=?").bind(s.staffId,monthSelf).all<{date:string;status:string;work_hours:number;overtime_hours:number;break_minutes:number|null}>();
  const roster=await env.DB.prepare("SELECT staff_id,weekday,effective_from FROM hrm_weekly_off_roster WHERE staff_id=? AND effective_from<=? ORDER BY effective_from DESC").bind(s.staffId,monthSelf+"-31").all<WeeklyRoster>();
  const summary=(results||[]).reduce((v,r)=>({staff:1,present:v.present+Number(["present","late","half_day"].includes(String(r.status).toLowerCase())),absent:v.absent+Number(String(r.status).toLowerCase()==="absent"&&!offOnDate(r.date,roster.results||[])),late:v.late+Number(String(r.status).toLowerCase()==="late"),hours:v.hours+Number(r.work_hours||0),overtime:v.overtime+Number(r.overtime_hours||0),lunchMinutes:v.lunchMinutes+Number(r.break_minutes||0),lunchDays:v.lunchDays+Number(Number(r.break_minutes||0)>0)}),{staff:1,present:0,absent:0,late:0,hours:0,overtime:0,lunchMinutes:0,lunchDays:0});
  const staffInfo=await env.DB.prepare("SELECT id,hire_date FROM staff WHERE id=?").bind(s.staffId).first<{id:number;hire_date:string|null}>();
  const calendar=(await loadAbsenceCalendars(env.DB,monthSelf,new Date(Date.now()+6*3600000).toISOString().slice(0,10),[{id:s.staffId,hire_date:staffInfo?.hire_date||null}])).get(s.staffId);
  return json({success:true,scope:"self",month:monthSelf,summary:{...summary,absent:calendar?.absentDates.length||0,unconfigured:calendar?.unconfiguredDates.length||0,unverified:calendar?.unverifiedDates.length||0},note:"Only past completed scheduled workdays can become automatically absent. Unconfigured rota and unverified days require HR review."});
 }
 if(!admin(s)&&!hasPermission(s,"hrm.attendance.report"))return json({success:false,error:"HR attendance report permission required"},403);
 const url=new URL(request.url),month=url.searchParams.get("month")||new Date(Date.now()+6*3600000).toISOString().slice(0,7);
 if(!validMonth(month))return json({success:false,error:"Invalid report month"},400);
 const requestedStaff=url.searchParams.get("staff_id");
 if(requestedStaff!==null){
  const staffId=Number(requestedStaff);
  if(!Number.isSafeInteger(staffId)||staffId<=0)return json({success:false,error:"Invalid staff ID"},400);
  if(url.searchParams.has("format"))return json({success:false,error:"Detail export is unavailable"},400);
  const authorized=await env.DB.prepare(`SELECT s.id,s.name,s.email AS staff_username,s.department,s.hire_date FROM staff s WHERE s.id=? AND s.is_active=1
   AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes member JOIN staff_branch_scopes viewer
    ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR member.pop_id=viewer.pop_id)
    WHERE member.staff_id=s.id AND viewer.staff_id=?))`).bind(staffId,admin(s)?1:0,s.staffId).first<{id:number;name:string;staff_username:string;department:string|null;hire_date:string|null}>();
  if(!authorized)return json({success:false,error:"Staff not found in your authorized scope"},404);
  const detail=await env.DB.prepare(`SELECT a.date,a.status,a.check_in,a.check_out,a.work_hours,a.overtime_hours,a.notes,a.break_minutes,
 (SELECT e.source FROM hrm_attendance_events e WHERE e.staff_id=a.staff_id AND substr(e.occurred_at,1,10)=a.date AND e.punch_type='check_in' AND e.processing_status='processed' ORDER BY e.occurred_at ASC,e.id ASC LIMIT 1) AS check_in_source,
 (SELECT e.source FROM hrm_attendance_events e WHERE e.staff_id=a.staff_id AND substr(e.occurred_at,1,10)=a.date AND e.punch_type='check_out' AND e.processing_status='processed' ORDER BY e.occurred_at DESC,e.id DESC LIMIT 1) AS check_out_source,
 (SELECT e.occurred_at FROM hrm_attendance_events e WHERE e.staff_id=a.staff_id AND substr(e.occurred_at,1,10)=a.date AND e.punch_type='break_start' AND e.processing_status='processed' ORDER BY e.occurred_at ASC,e.id ASC LIMIT 1) AS lunch_out,
 (SELECT e.occurred_at FROM hrm_attendance_events e WHERE e.staff_id=a.staff_id AND substr(e.occurred_at,1,10)=a.date AND e.punch_type='break_end' AND e.processing_status='processed' ORDER BY e.occurred_at DESC,e.id DESC LIMIT 1) AS lunch_in
 FROM employee_attendance a WHERE a.staff_id=? AND substr(a.date,1,7)=? ORDER BY a.date DESC LIMIT 31`).bind(staffId,month).all();
  const calendar=(await loadAbsenceCalendars(env.DB,month,new Date(Date.now()+6*3600000).toISOString().slice(0,10),[{id:staffId,hire_date:authorized.hire_date}])).get(staffId);
  const reviewMap=new Map((calendar?.reviewDecisions||[]).map(r=>[r.date,r]));
  const reviewedDetail=(detail.results||[]).map((r:any)=>{const review=reviewMap.get(String(r.date)),status=String(r.status||"").toLowerCase(),reviewable=!!review||["absent","unknown","missing","unverified","pending"].includes(status);return review?{...r,status:review.decision==="present"?"Present (HR reviewed)":"Absent (HR reviewed)",review_decision:review.decision,review_reason:review.reason,reviewed_by_name:review.reviewed_by_name,reviewed_at:review.reviewed_at,reviewable}: {...r,reviewable};});
  const virtual=(calendar?[
   ...calendar.absentDates.map(date=>{const review=reviewMap.get(date);return {date,status:review?"Absent (HR reviewed)":"Absent (calculated)",check_in:null,check_out:null,work_hours:0,overtime_hours:0,break_minutes:0,notes:review?"HR review: "+review.reason:"Past scheduled working day with no verified attendance; calculated only, not written to DB",review_decision:review?.decision||null,review_reason:review?.reason||null,reviewed_by_name:review?.reviewed_by_name||null,reviewed_at:review?.reviewed_at||null,reviewable:true};}),
   ...calendar.reviewedPresentDates.filter(date=>!detail.results?.some((d:any)=>String(d.date)===date)).map(date=>{const review=reviewMap.get(date);return {date,status:"Present (HR reviewed)",check_in:null,check_out:null,work_hours:0,overtime_hours:0,break_minutes:0,notes:"HR review: "+(review?.reason||""),review_decision:review?.decision||"present",review_reason:review?.reason||"",reviewed_by_name:review?.reviewed_by_name||null,reviewed_at:review?.reviewed_at||null,reviewable:true};}),
   ...calendar.scheduledOffDates.map(date=>({date,status:"Weekly Off",check_in:null,check_out:null,work_hours:0,overtime_hours:0,break_minutes:0,notes:"Scheduled weekly off; not Absent"})),
   ...calendar.paidLeaveDates.map(date=>({date,status:"Paid Leave",check_in:null,check_out:null,work_hours:0,overtime_hours:0,break_minutes:0,notes:"Approved paid leave; not Absent"})),
   ...calendar.unpaidLeaveDates.map(date=>({date,status:"Unpaid Leave",check_in:null,check_out:null,work_hours:0,overtime_hours:0,break_minutes:0,notes:"Approved unpaid leave; not Absent"})),
   ...calendar.holidayDates.map(date=>({date,status:"Holiday",check_in:null,check_out:null,work_hours:0,overtime_hours:0,break_minutes:0,notes:"Company/branch holiday; not Absent"})),
   ...calendar.unverifiedDates.map(date=>{const review=reviewMap.get(date);return {date,status:"Missing / Unverified",check_in:null,check_out:null,work_hours:0,overtime_hours:0,break_minutes:0,notes:review?"HR review: "+review.reason:"Recorded status has no reconciled leave or holiday evidence; HR review required",review_decision:review?.decision||null,review_reason:review?.reason||null,reviewed_by_name:review?.reviewed_by_name||null,reviewed_at:review?.reviewed_at||null,reviewable:true};})
  ]:[]);
  const recorded=new Set((detail.results||[]).map(d=>String(d.date)));
  const records=[...reviewedDetail,...virtual.filter(d=>!recorded.has(d.date))].sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  return json({success:true,month,staff:authorized,records,canReview:admin(s)||hasPermission(s,"hrm.weekly_off.manage"),unconfigured_dates:calendar?.unconfiguredDates||[],note:"HR review decisions are audited separately; source punch, attendance and payroll records are not rewritten."});
 }
 const isAdmin=admin(s);
 // Non-admin HR can only review staff sharing their explicitly assigned Branch / POP scope.
 const query=`SELECT s.id AS staff_id,s.name AS staff_name,s.email AS staff_username,s.department,s.hire_date,
 COUNT(CASE WHEN lower(e.status) IN ('present','late','half_day') THEN 1 END) AS present_days,
 COUNT(CASE WHEN lower(e.status)='absent' THEN 1 END) AS absent_days,
 COUNT(CASE WHEN lower(e.status)='late' THEN 1 END) AS late_days,
 COALESCE(SUM(e.work_hours),0) AS work_hours,COALESCE(SUM(e.overtime_hours),0) AS overtime_hours,
 COALESCE(SUM(e.break_minutes),0) AS lunch_minutes,COUNT(CASE WHEN e.break_minutes>0 THEN 1 END) AS lunch_days,
 COUNT(e.id) AS recorded_days
 FROM staff s LEFT JOIN employee_attendance e ON e.staff_id=s.id AND substr(e.date,1,7)=?
 WHERE s.is_active=1 AND (?=1 OR EXISTS (
 SELECT 1 FROM staff_branch_scopes member JOIN staff_branch_scopes viewer
 ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR member.pop_id=viewer.pop_id)
 WHERE member.staff_id=s.id AND viewer.staff_id=?))
 GROUP BY s.id,s.name,s.email,s.department,s.hire_date ORDER BY s.name,s.id LIMIT 1000`;
 const {results}=await env.DB.prepare(query).bind(month,isAdmin?1:0,s.staffId).all<any>();
 const [rosters,absenceRecords,dayRecords,workRule]=await Promise.all([
  env.DB.prepare("SELECT r.staff_id,r.weekday,r.effective_from FROM hrm_weekly_off_roster r JOIN staff s ON s.id=r.staff_id WHERE r.effective_from<=? AND s.is_active=1 AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes member JOIN staff_branch_scopes viewer ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR member.pop_id=viewer.pop_id) WHERE member.staff_id=s.id AND viewer.staff_id=?))").bind(month+"-31",isAdmin?1:0,s.staffId).all<WeeklyRoster>(),
  env.DB.prepare("SELECT e.staff_id,e.date FROM employee_attendance e JOIN staff s ON s.id=e.staff_id WHERE substr(e.date,1,7)=? AND lower(e.status)='absent' AND s.is_active=1 AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes member JOIN staff_branch_scopes viewer ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR member.pop_id=viewer.pop_id) WHERE member.staff_id=s.id AND viewer.staff_id=?))").bind(month,isAdmin?1:0,s.staffId).all<{staff_id:number;date:string}>(),
  env.DB.prepare("SELECT e.staff_id,e.date,e.status,e.work_hours,e.check_in,e.check_out FROM employee_attendance e JOIN staff s ON s.id=e.staff_id WHERE substr(e.date,1,7)=? AND s.is_active=1 AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes member JOIN staff_branch_scopes viewer ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR member.pop_id=viewer.pop_id) WHERE member.staff_id=s.id AND viewer.staff_id=?))").bind(month,isAdmin?1:0,s.staffId).all<{staff_id:number;date:string;status:string;work_hours:number;check_in:string|null;check_out:string|null}>(),
  env.DB.prepare("SELECT standard_work_hours FROM hrm_payroll_rules WHERE is_default=1 AND is_active=1 LIMIT 1").first<{standard_work_hours:number}>()
 ]);
 const standard=Math.max(1,Number(workRule?.standard_work_hours||8));
 const calendarMap=await loadAbsenceCalendars(env.DB,month,new Date(Date.now()+6*3600000).toISOString().slice(0,10),(results||[]).map(r=>({id:Number(r.staff_id),hire_date:r.hire_date||null})));
 const scopedRows=(results||[]).map((r:any)=>{
  const history=(rosters.results||[]).filter(v=>v.staff_id===r.staff_id);
  const offDates=scheduledOffDates(month,history);
  const days=(dayRecords.results||[]).filter(v=>v.staff_id===r.staff_id);
  const worked=days.filter(v=>offDates.includes(v.date)&&["present","late"].includes(String(v.status).toLowerCase())&&!!v.check_in&&!!v.check_out&&Number(v.work_hours)>=standard);
  const calendar=calendarMap.get(Number(r.staff_id));
  const reviewedPresentWithoutAttendance=(calendar?.reviewedPresentDates||[]).filter(date=>!days.some(v=>v.date===date&&(["present","late","half_day","work_from_home"].includes(String(v.status).toLowerCase())||!!v.check_in))).length;
  return {...r,present_days:Number(r.present_days||0)+reviewedPresentWithoutAttendance,absent_days:calendar?.absentDates.length||0,unconfigured_days:calendar?.unconfiguredDates.length||0,unverified_days:calendar?.unverifiedDates.length||0,paid_leave_days:calendar?.paidLeaveDates.length||0,unpaid_leave_days:calendar?.unpaidLeaveDates.length||0,scheduled_workdays:monthlyWorkingDays(month,history,4),weekly_off_days:rosterCoversMonth(month,history)?offDates.length:4,weekly_off_worked:worked.length};
 });
 const summary=scopedRows.reduce((v:any,r:any)=>({staff:v.staff+1,present:v.present+Number(r.present_days||0),absent:v.absent+Number(r.absent_days||0),unconfigured:v.unconfigured+Number(r.unconfigured_days||0),unverified:v.unverified+Number(r.unverified_days||0),paidLeave:v.paidLeave+Number(r.paid_leave_days||0),unpaidLeave:v.unpaidLeave+Number(r.unpaid_leave_days||0),scheduledWorkdays:v.scheduledWorkdays+Number(r.scheduled_workdays||0),weeklyOff:v.weeklyOff+Number(r.weekly_off_days||0),late:v.late+Number(r.late_days||0),hours:v.hours+Number(r.work_hours||0),overtime:v.overtime+Number(r.overtime_hours||0),lunchMinutes:v.lunchMinutes+Number(r.lunch_minutes||0),lunchDays:v.lunchDays+Number(r.lunch_days||0)}),{staff:0,present:0,absent:0,unconfigured:0,unverified:0,paidLeave:0,unpaidLeave:0,scheduledWorkdays:0,weeklyOff:0,late:0,hours:0,overtime:0,lunchMinutes:0,lunchDays:0});
 if(url.searchParams.get("format")==="csv"){
  if(!isAdmin&&!hasPermission(s,"hrm.attendance.export"))return json({success:false,error:"Attendance export permission required"},403);
  const fields=["Staff ID","Staff","Department","Recorded days","Scheduled workdays","Present","Absent","Paid leave","Unpaid leave","Needs Roster Review","Missing / Unverified","Late","Lunch minutes","Lunch days","Work hours","Overtime hours","Weekly off days","Weekly off worked"];
  const rows=scopedRows.map((r:any)=>[r.staff_id,r.staff_name,r.department,r.recorded_days,r.scheduled_workdays,r.present_days,r.absent_days,r.paid_leave_days,r.unpaid_leave_days,r.unconfigured_days,r.unverified_days,r.late_days,r.lunch_minutes,r.lunch_days,r.work_hours,r.overtime_hours,r.weekly_off_days,r.weekly_off_worked]);
  const csv=[fields,...rows].map(row=>row.map(cell).join(",")).join("\r\n");
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'hrm.attendance.export','hrm','attendance_month',?,?)").bind(s.staffId,month,JSON.stringify({staff:rows.length})).run();
  return new Response("\uFEFF"+csv,{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="JupiterBD-HRM-Attendance-'+month+'.csv"',"Cache-Control":"private, no-store"}});
 }
 return json({success:true,month,records:scopedRows,summary,canTrack:(isAdmin||hasPermission(s,"hrm.attendance.tracking.view"))&&await import("../lib/hrm-tracking-module.server").then(async m=>m.employeeTrackingAvailable()&&(hasPermission(s,"hrm.attendance.tracking.view")||!await env.DB.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(s.staffId).first())).catch(()=>false),canExport:isAdmin||hasPermission(s,"hrm.attendance.export"),note:"Past completed workdays without attendance count as Absent only after a staff weekly-off roster is active, excluding approved paid/unpaid leave, holidays and employment gaps. Pre-roster dates and unresolved statuses remain Needs Review. The current day is never marked Absent."});
}

export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return json({success:false,error:"Invalid request"},403);
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!admin(s)&&!hasPermission(s,"hrm.weekly_off.manage"))return json({success:false,error:"HR attendance review permission required"},403);
 let b:any;try{b=await request.json();}catch{return json({success:false,error:"Invalid JSON"},400);}
 if(b?.intent!=="review_day")return json({success:false,error:"Unknown attendance review action"},400);
 const staffId=Number(b.staff_id),date=b.work_date,decision=b.decision,reason=typeof b.reason==="string"?b.reason.trim():"";
 if(!Number.isSafeInteger(staffId)||staffId<1||!validDate(date)||date>=todayDhaka())return json({success:false,error:"Choose a completed past work date"},400);
 if(!["present","absent"].includes(decision))return json({success:false,error:"Choose Present or Absent"},400);
 if(reason.length<3||reason.length>500)return json({success:false,error:"HR review reason must be 3–500 characters"},400);
 const target=await env.DB.prepare(`SELECT s.id,s.hire_date FROM staff s WHERE s.id=? AND s.is_active=1 AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes member JOIN staff_branch_scopes viewer ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR member.pop_id=viewer.pop_id) WHERE member.staff_id=s.id AND viewer.staff_id=?))`).bind(staffId,admin(s)?1:0,s.staffId).first<{id:number;hire_date:string|null}>();
 if(!target)return json({success:false,error:"Staff not found in your authorized Branch / POP scope"},404);
 if(target.hire_date&&date<target.hire_date)return json({success:false,error:"Date is before the staff hire date"},409);
 const payrollLock=await env.DB.prepare("SELECT id FROM payroll WHERE staff_id=? AND month=? AND status IN ('pending','approved','paid') LIMIT 1").bind(staffId,date.slice(0,7)).first();
 if(payrollLock)return json({success:false,error:"Payroll is already generated or locked for this month"},409);
 const periods=await env.DB.prepare("SELECT start_date,end_date FROM hrm_employment_periods WHERE staff_id=?").bind(staffId).all<{start_date:string;end_date:string|null}>();
 if(periods.results?.length&&!periods.results.some(p=>date>=p.start_date&&(!p.end_date||date<=p.end_date)))return json({success:false,error:"Date is outside an active employment period"},409);
 const roster=await env.DB.prepare("SELECT staff_id,weekday,effective_from FROM hrm_weekly_off_roster WHERE staff_id=? AND effective_from<=? ORDER BY effective_from DESC").bind(staffId,date).all<WeeklyRoster>();
 if(!roster.results?.length)return json({success:false,error:"Assign the actual weekly-off roster before reviewing this date"},409);
 if(offOnDate(date,roster.results))return json({success:false,error:"Scheduled weekly-off dates cannot be classified as workday absence"},409);
 const [leave,holiday,attendance,punches,prior]=await Promise.all([
  env.DB.prepare("SELECT id FROM leave_requests WHERE staff_id=? AND status='approved' AND start_date<=? AND end_date>=? LIMIT 1").bind(staffId,date,date).first(),
  env.DB.prepare("SELECT e.id FROM hrm_calendar_events e WHERE e.event_type='holiday' AND e.is_active=1 AND e.start_date<=? AND e.end_date>=? AND (e.branch_id IS NULL OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=e.branch_id)) LIMIT 1").bind(date,date,staffId).first(),
  env.DB.prepare("SELECT status,check_in,check_out FROM employee_attendance WHERE staff_id=? AND date=?").bind(staffId,date).first<{status:string;check_in:string|null;check_out:string|null}>(),
  env.DB.prepare("SELECT COUNT(*) AS total FROM hrm_attendance_events WHERE staff_id=? AND substr(occurred_at,1,10)=? AND punch_type IN ('check_in','check_out')").bind(staffId,date).first<{total:number}>(),
  env.DB.prepare("SELECT decision,reason,reviewed_by,reviewed_at FROM hrm_attendance_day_reviews WHERE staff_id=? AND work_date=?").bind(staffId,date).first<any>()
 ]);
 if(leave)return json({success:false,error:"Approved leave dates cannot be overridden as workday attendance"},409);
 if(holiday)return json({success:false,error:"Company or branch holiday dates cannot be overridden as workday attendance"},409);
 if(attendance&&["leave","on_leave","holiday","weekly_off"].includes(String(attendance.status).toLowerCase()))return json({success:false,error:"Leave, holiday and weekly-off records cannot be overridden here"},409);
 if(decision==="absent"&&(Number(punches?.total||0)>0||!!attendance?.check_in||!!attendance?.check_out))return json({success:false,error:"Punch evidence exists; do not override it as Absent"},409);
 if(attendance&&["present","late","half_day","work_from_home"].includes(String(attendance.status).toLowerCase())&&decision==="absent")return json({success:false,error:"Recorded attendance cannot be reclassified as Absent"},409);
 if(attendance&&!prior&&! ["absent","unknown","missing","unverified","pending"].includes(String(attendance.status).toLowerCase()))return json({success:false,error:"Only a missing, unverified or recorded-absent workday can be reviewed"},409);
 const after={decision,reason,reviewed_by:s.staffId};
 await env.DB.batch([
  env.DB.prepare("INSERT INTO hrm_attendance_day_reviews(staff_id,work_date,decision,reason,reviewed_by,reviewed_at) VALUES(?,?,?,?,?,datetime('now')) ON CONFLICT(staff_id,work_date) DO UPDATE SET decision=excluded.decision,reason=excluded.reason,reviewed_by=excluded.reviewed_by,reviewed_at=datetime('now')").bind(staffId,date,decision,reason,s.staffId),
  env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,?,'hrm','attendance_day_review',?,?,?)").bind(s.staffId,prior?"hrm.attendance.review.updated":"hrm.attendance.review.created",String(staffId)+":"+date,prior?JSON.stringify(prior):null,JSON.stringify(after))
 ]);
 return json({success:true,message:decision==="present"?"HR review saved as Present; original attendance and punch evidence remain unchanged":"HR review saved as Absent; original attendance and punch evidence remain unchanged"});
}
