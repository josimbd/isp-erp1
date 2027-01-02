import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {recordMobilePunch} from "../lib/hrm-mobile-punch.server";
import {multiShiftEnabled} from "../lib/hrm-multi-shift.server";
import {allowedPunches,bdWorkDate,walkSessions} from "../lib/hrm-punch-state";
import {resolveSharedKiosk,type KioskContext} from "../lib/hrm-shared-kiosk.server";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
const admin=(s:any)=>s.role==="admin"||s.role==="super_admin";
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session)return Response.json({success:false,error:"Authentication required"},{status:401});
 if(!admin(session)&&!hasPermission(session,"hrm.attendance.self"))return Response.json({success:false,error:"Staff Attendance permission not granted. Ask Admin to allow hrm.attendance.self for your assigned role.",required_permission:"hrm.attendance.self"},{status:403});
 let kiosk:KioskContext|null;
 try{kiosk=await resolveSharedKiosk(env,request,session.staffId);}catch{return Response.json({success:false,error:"This browser kiosk is not authorized for your employee account. Ask Admin."},{status:403,headers:{"Cache-Control":"no-store"}});}
 const url=new URL(request.url);const month=url.searchParams.get("month")||new Date(Date.now()+6*3600000).toISOString().slice(0,7);
 if(!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month))return Response.json({success:false,error:"Invalid month"},{status:400});
 const {results}=await env.DB.prepare("SELECT id,staff_id,date,check_in,check_out,status,gross_hours,break_minutes,work_hours,overtime_hours FROM employee_attendance WHERE staff_id=? AND substr(date,1,7)=? ORDER BY date DESC LIMIT 40").bind(session.staffId,month).all();
 const punches=await env.DB.prepare("SELECT id,occurred_at,punch_type,source,processing_status FROM hrm_attendance_events WHERE staff_id=? AND substr(occurred_at,1,7)=? ORDER BY occurred_at DESC,id DESC LIMIT 160").bind(session.staffId,month).all();
 const repeated=Boolean(kiosk)||await multiShiftEnabled(env);
 const today=bdWorkDate(Date.now());
 const daily=repeated?(await env.DB.prepare("SELECT occurred_at,punch_type,processing_status FROM hrm_attendance_events WHERE staff_id=? AND substr(occurred_at,1,10)=? AND processing_status IN ('processed','pending') ORDER BY occurred_at,id LIMIT 301").bind(session.staffId,today).all<{occurred_at:string;punch_type:string;processing_status:string}>()).results:[];
 const row=(results||[]).find(r=>r.date===today) as {check_in:string|null;check_out:string|null}|undefined;
 const multiShift=repeated&&(Boolean(kiosk)||daily.length>300||walkSessions(row,daily)!==null);
 const allowedToday=multiShift&&daily.length<=300?allowedPunches(row,daily,true):multiShift?{check_in:false,check_out:false,break_start:false,break_end:false}:undefined;
 return Response.json({success:true,attendance:results||[],punches:punches.results||[],sharedKiosk:Boolean(kiosk),multiShift,allowedToday},{headers:{"Cache-Control":"no-store"}});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return Response.json({success:false,error:"Invalid request"},{status:403});
 const env=context.cloudflare.env as AuthEnv;const session=await getStaffSession(env,request);
 if(!session)return Response.json({success:false,error:"Authentication required"},{status:401});
 if(!admin(session)&&!hasPermission(session,"hrm.attendance.self"))return Response.json({success:false,error:"Staff Attendance permission not granted. Ask Admin to allow hrm.attendance.self for your assigned role.",required_permission:"hrm.attendance.self"},{status:403});
 let kiosk:KioskContext|null;
 try{kiosk=await resolveSharedKiosk(env,request,session.staffId);}catch{return Response.json({success:false,error:"This browser kiosk is not authorized for your employee account. Ask Admin."},{status:403,headers:{"Cache-Control":"no-store"}});}
 return recordMobilePunch(env,request,session,kiosk);
}
