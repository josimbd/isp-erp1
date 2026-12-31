import type {EmployeeTrackingRead,TrackingReader} from "./hrm-tracking-contract";

// Both package parts are required. Presence is not permission.
const modules=import.meta.glob<{createEmployeeTrackingReader(deps:TrackingReader["deps"]):EmployeeTrackingRead}>("../../src/modules/hrm-employee-tracking/reader.server.ts");
const views=import.meta.glob("../../src/modules/hrm-employee-tracking/EmployeeTracking.tsx");
const load=modules["../../src/modules/hrm-employee-tracking/reader.server.ts"];
export function employeeTrackingAvailable(){
 return !!load&&Object.hasOwn(views,"../../src/modules/hrm-employee-tracking/EmployeeTracking.tsx");
}
export async function employeeTrackingReader(deps:TrackingReader["deps"]){
 if(!employeeTrackingAvailable()||!load)throw deps.json({success:false,error:"Employee tracking unavailable"},404);
 return (await load()).createEmployeeTrackingReader(deps);
}
