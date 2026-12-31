import type {LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";
export {default} from "../components/StaffAttendancePunch";
export async function loader({context,request}:LoaderFunctionArgs){
 const s=await getStaffSession(context.cloudflare.env as AuthEnv,request);
 if(!s)throw new Response("Authentication required",{status:401});
 if(s.role!=="admin"&&s.role!=="super_admin"&&!hasPermission(s,"hrm.attendance.self"))
  throw new Response("Ask an administrator to enable your own HRM Attendance permission.",{status:403});
 return {staffName:s.name,staffId:s.staffId};
}

export { OptionalModuleBoundary as ErrorBoundary } from "../components/OptionalModuleBoundary";
