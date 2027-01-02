import type {ActionFunctionArgs} from "react-router";
import {isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {identifyKioskStaff} from "../lib/hrm-kiosk-pin.server";
import {readPunchForm,recordMobilePunch} from "../lib/hrm-mobile-punch.server";
import {allowedPunches,bdWorkDate} from "../lib/hrm-punch-state";
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
/** No staff session here: the registered browser cookie, allow-list and PIN authorize each request. */
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return json({success:false,error:"Invalid request"},403);
 const env=context.cloudflare.env as AuthEnv;
 try{
  if(!(request.headers.get("Content-Type")||"").toLowerCase().startsWith("application/json")){
   const form=await readPunchForm(request);if(form instanceof Response)return form;
   const staff=await identifyKioskStaff(env,request,form.get("staff_id"),form.get("pin"));
   if(staff instanceof Response)return staff;
   return await recordMobilePunch(env,request,staff,staff.kiosk,form);
  }
  const body=await request.json().catch(()=>null) as {staff_id?:unknown;pin?:unknown}|null;
  if(!body||typeof body!=="object")return json({success:false,error:"Invalid request"},400);
  const staff=await identifyKioskStaff(env,request,body.staff_id,body.pin);
  if(staff instanceof Response)return staff;
  const day=bdWorkDate(Date.now());
  const [row,events]=await Promise.all([
   env.DB.prepare("SELECT check_in,check_out FROM employee_attendance WHERE staff_id=? AND date=?").bind(staff.staffId,day).first<{check_in:string|null;check_out:string|null}>(),
   env.DB.prepare("SELECT occurred_at,punch_type,processing_status FROM hrm_attendance_events WHERE staff_id=? AND substr(occurred_at,1,10)=? AND processing_status IN ('processed','pending') ORDER BY occurred_at,id LIMIT 301").bind(staff.staffId,day).all<{occurred_at:string;punch_type:string;processing_status:string}>()
  ]);
  return json({success:true,staff:{id:staff.staffId,name:staff.name},day,attendance:row,events:events.results,allowed:allowedPunches(row,events.results,true),now:Date.now()});
 }catch{return json({success:false,error:"Kiosk attendance is temporarily unavailable. Please try again."},503);}
}
