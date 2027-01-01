import {currentStaffPermissions,type StaffSession} from "./auth.server";

// Reuse the same current database permission calculation as interactive
// sessions and existing scheduled work; no role or grant is manufactured.
export async function automationActor(db:D1Database,id:number,authorizedMs:number):Promise<StaffSession|null>{
 const row=await db.prepare(`SELECT s.id,s.name,s.email,s.role FROM staff s
 LEFT JOIN hrm_staff_account_controls a ON a.staff_id=s.id
 WHERE s.id=? AND s.is_active=1 AND coalesce(a.login_enabled,1)=1 AND coalesce(a.revoked_after_ms,0)<?`)
 .bind(id,authorizedMs).first<{id:number;name:string;email:string;role:string}>();
 if(!row)return null;
 return {staffId:row.id,name:row.name,email:row.email,role:row.role,permissions:await currentStaffPermissions(db,row.id,row.role)};
}
// Only a complete, installed schema is remembered; tables are never removed.
const automationReady=new WeakSet<D1Database>();
export async function automationSchema(db:D1Database){
 if(automationReady.has(db))return true;
 const row=await db.prepare("SELECT count(*) n FROM sqlite_schema WHERE type='table' AND name IN ('network_config_backup_schedules','network_config_backup_schedule_runs','collector_host_alert_settings','collector_host_alert_deliveries')").first<{n:number}>();
 if(row?.n!==4)return false;
 automationReady.add(db);return true;
}
