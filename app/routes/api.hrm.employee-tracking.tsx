import type {LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";
import {deriveEmployeeDuty,type TrackingPunch,type TrackingDailyAttendance} from "../lib/hrm-employee-tracking";
const json=(d:unknown,status=200)=>Response.json(d,{status,headers:{"Cache-Control":"private, no-store"}});
type StaffInfo={id:number;name:string;department:string|null;email:string|null};
type EventRecord={id:number;staff_id:number;occurred_at:string;punch_type:string;source:string;processing_status:string;latitude:number|null;longitude:number|null;location_accuracy:number|null;selfie_r2_key:string|null;raw_payload_json:string|null};
type DailyRecord={staff_id:number;check_in:string|null;check_out:string|null;work_hours:number|null;break_minutes:number|null;status:string|null};
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 const isAdmin=(s.role==="admin"||s.role==="super_admin")&&!await env.DB.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(s.staffId).first();
 if(!isAdmin&&!hasPermission(s,"hrm.attendance.tracking.view"))return json({success:false,error:"Team employee tracking permission required"},403);
 const today=new Date(Date.now()+6*3600000).toISOString().slice(0,10);
 const url=new URL(request.url),date=url.searchParams.get("date")||today;
 if(!/^20[0-9]{2}-(0[1-9]|1[0-2])-([0-2][0-9]|3[01])$/.test(date)||Number.isNaN(Date.parse(date+"T00:00:00Z"))||new Date(date+"T00:00:00Z").toISOString().slice(0,10)!==date||date>today)
  return json({success:false,error:"Select a valid current or past Bangladesh calendar date"},400);
 // Each query repeats the authorization scope; no caller-provided staff ID can broaden it.
 const scope="((?=1 AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=?)) OR EXISTS (SELECT 1 FROM enterprise_staff_scopes member JOIN enterprise_staff_scopes viewer ON member.branch_id IS viewer.branch_id AND (viewer.pop_id IS NULL OR member.pop_id=viewer.pop_id) WHERE member.staff_id=s.id AND viewer.staff_id=?))";
 const scopeArgs=[isAdmin?1:0,s.staffId,s.staffId];
 const members=await env.DB.prepare("SELECT s.id,s.name,s.department,s.email FROM staff s WHERE s.is_active=1 AND "+scope+" ORDER BY s.name,s.id LIMIT 1000").bind(...scopeArgs).all<StaffInfo>();
 const [eventRows,dailyRows]=await Promise.all([
  env.DB.prepare("SELECT e.id,e.staff_id,e.occurred_at,e.punch_type,e.source,e.processing_status,e.latitude,e.longitude,e.location_accuracy,e.selfie_r2_key,e.raw_payload_json FROM hrm_attendance_events e JOIN staff s ON s.id=e.staff_id WHERE substr(e.occurred_at,1,10)=? AND s.is_active=1 AND "+scope+" ORDER BY e.occurred_at,e.id LIMIT 6000").bind(date,...scopeArgs).all<EventRecord>(),
  env.DB.prepare("SELECT a.staff_id,a.check_in,a.check_out,a.work_hours,a.break_minutes,a.status FROM employee_attendance a JOIN staff s ON s.id=a.staff_id WHERE a.date=? AND s.is_active=1 AND "+scope+" LIMIT 1000").bind(date,...scopeArgs).all<DailyRecord>()
 ]);
 const canSelfies=isAdmin||hasPermission(s,"hrm.attendance.events.view");
 const byStaff=new Map<number,TrackingPunch[]>();
 for(const e of eventRows.results||[]){
  let meta:any={};try{if(e.raw_payload_json)meta=JSON.parse(e.raw_payload_json)}catch{}
  const verified=e.processing_status==="processed";
  const validGps=verified&&typeof e.latitude==="number"&&Number.isFinite(e.latitude)&&Math.abs(e.latitude)<=90&&typeof e.longitude==="number"&&Number.isFinite(e.longitude)&&Math.abs(e.longitude)<=180;
  const punch:TrackingPunch={id:e.id,punch_type:e.punch_type,occurred_at:e.occurred_at,source:e.source,processing_status:e.processing_status,
   latitude:validGps?e.latitude:null,longitude:validGps?e.longitude:null,location_accuracy:validGps&&typeof e.location_accuracy==="number"&&Number.isFinite(e.location_accuracy)&&e.location_accuracy>=0?e.location_accuracy:null,
   location_name:validGps&&typeof meta?.attendance_location==="string"?meta.attendance_location:null,
   selfie_url:verified&&canSelfies&&e.selfie_r2_key?"/api/hrm/selfie/"+e.id:null};
  if(!byStaff.has(e.staff_id))byStaff.set(e.staff_id,[]);
  byStaff.get(e.staff_id)!.push(punch);
 }
 const daily=new Map((dailyRows.results||[]).map(r=>[r.staff_id,r] as const));
 const rows=(members.results||[]).map(person=>{
  const events=byStaff.get(person.id)||[],state=deriveEmployeeDuty(events,daily.get(person.id) as TrackingDailyAttendance|undefined,date===today);
  return {staff_id:person.id,staff_name:person.name,department:person.department,staff_username:person.email,...state,events};
 });
 const summary={total:rows.length,on_duty:0,on_lunch:0,checked_out:0,incomplete:0,no_punch:0,review_pending:0};
 for(const r of rows)summary[r.status]++;
 return json({success:true,date,scope:"authorized_team",rows,summary,refresh_seconds:30,
  truncated_staff:rows.length===1000,truncated_events:(eventRows.results||[]).length===6000,
  note:"Employee tracking uses only verified attendance punches; GPS is the location at the last verified punch, never continuous/live location tracking. No Punch does not mean Absent, leave or weekly off."});
}
