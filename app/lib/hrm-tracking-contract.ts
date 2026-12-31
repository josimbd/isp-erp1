import type {ComponentType,ComponentProps} from "react";
import type {UnifiedSearchBar} from "../components/UnifiedSearchBar";
import type {AuthEnv,StaffSession,hasPermission} from "./auth.server";

export type TrackingPunch={
 id:number;punch_type:string;occurred_at:string;source:string;processing_status:string;
 latitude:number|null;longitude:number|null;location_accuracy:number|null;location_name?:string|null;selfie_url?:string|null
};
export type TrackingDailyAttendance={check_in:string|null;check_out:string|null;work_hours:number|null;break_minutes:number|null;status:string|null};
export type EmployeeDutyState="no_punch"|"on_duty"|"on_lunch"|"checked_out"|"incomplete"|"review_pending";
export type TrackingReader={env:AuthEnv;actor:StaffSession;deps:{hasPermission:typeof hasPermission;json:(body:unknown,status?:number)=>Response}};
export type EmployeeTrackingRead=(env:AuthEnv,actor:StaffSession,isAdmin:boolean,request:Request)=>Promise<Response>;
export type EmployeeTrackingProps={Search:ComponentType<ComponentProps<typeof UnifiedSearchBar>>;onUnavailable:()=>void};
