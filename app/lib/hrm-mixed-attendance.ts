export const MIXED_ATTENDANCE_SETTING="hrm.attendance.mixed_source_tolerance_seconds";
export const MAX_MIXED_ATTENDANCE_SECONDS=300;
export function mixedAttendanceSeconds(value:unknown){
 if(typeof value!=="number"&&typeof value!=="string")return 0;
 if(typeof value==="string"&&!/^\d+$/.test(value))return 0;
 const seconds=Number(value);
 return Number.isSafeInteger(seconds)&&seconds>=0&&seconds<=MAX_MIXED_ATTENDANCE_SECONDS?seconds:0;
}
export async function readMixedAttendanceSeconds(db:D1Database){
 const row=await db.prepare("SELECT value FROM settings WHERE key=?").bind(MIXED_ATTENDANCE_SETTING).first<{value:string}>().catch(()=>null);
 return mixedAttendanceSeconds(row?.value);
}
