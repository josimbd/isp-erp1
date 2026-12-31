import type {LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";
import {moduleGate} from "../lib/module-access.server";
import {employeeTrackingReader} from "../lib/hrm-tracking-module.server";

const json=(d:unknown,status=200)=>Response.json(d,{status,headers:{"Cache-Control":"private, no-store"}});
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 const denied=await moduleGate(env,"/api/hrm/employee-tracking");
 if(denied)return denied;
 const isAdmin=(s.role==="admin"||s.role==="super_admin")&&!await env.DB.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(s.staffId).first();
 if(!isAdmin&&!hasPermission(s,"hrm.attendance.tracking.view"))return json({success:false,error:"Team employee tracking permission required"},403);
 try{return await (await employeeTrackingReader({hasPermission,json}))(env,s,isAdmin,request);}
 catch(error){if(error instanceof Response)return error;return json({success:false,error:"Employee tracking temporarily unavailable"},503);}
}
