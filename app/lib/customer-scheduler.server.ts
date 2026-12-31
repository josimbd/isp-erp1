import {belowBuyRate,priceLockMessage} from "./price-lock.server";
import { currentStaffPermissions, digestHex, hasPermission, type StaffSession } from "./auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "./customer-branch-scope.server";
import { requestConnection, type DesiredConnection } from "./customer-connection.server";
import { listActionGranted, listFieldsGranted, readListLayout } from "./list-layout.server";
import { columnNames } from "./list-layout";
import { mergeTable, tableSettings, readListPolicyGuard } from "./ui-table.server";

export type ScheduleKind = "package" | "status";
type Value = string | number | null;
type ScheduleCustomer = Record<string, any> & { id:number; name:string };
export type ScheduledAction = {
 id:number; schedule_number:string; customer_id:number; action_kind:ScheduleKind;
 scheduled_at:string; status:string; target_package_id:number|null; target_connection_state:DesiredConnection|null;
 requested_by_staff_id:number; authorized_at_ms:number; expected_snapshot:string; target_snapshot:string|null;
 version:number; result_state:string; result_message:string|null; execution_key:string|null;
 control_version:number|null; agent_command_id:number|null;
};
const requiredPermissions = ["customers.view", "customers.update", "network.mikrotik.manage"];
const schemaColumns = ["action_kind","target_package_id","target_connection_state","requested_by_staff_id","authorized_at_ms",
 "expected_snapshot","target_snapshot","version","result_state","result_message","execution_key","control_version","agent_command_id"];
const admin = (session:StaffSession) => session.role === "admin" || session.role === "super_admin";
export const canSchedule = (session:StaffSession) => requiredPermissions.every(permission => hasPermission(session,permission));
export const schedulerPermissionError="This schedule is unavailable under the current customer field or action permissions.";
type SourceAccess={allowed:boolean;condition:string;values:Value[];permissions:string[]};
/** Same source/action grants as the roster. Hiding a control is presentation,
 * never a new authorization rule. A policy publish during execution fails CAS.
 */
export async function schedulerSourceAccess(db:D1Database,actor:StaffSession,kind:ScheduleKind):Promise<SourceAccess>{
 const before=await readListPolicyGuard(db),permissions=new Set<string>(requiredPermissions);let allowed=canSchedule(actor);
 for(const list of ["clients","billing"] as const){
  const layout=await mergeTable(db,list,await readListLayout(db,list),await tableSettings(db,list));
  const fields=["Customer Name","ID / PPPoE","ID / PPPoE Username","Server","M.Status / Last Seen","Internet ON/OFF",
   ...(kind==="package"?["Package / Speed","Package","MikroTik Profile","Monthly Bill"]:[])];
  const id=kind+"-scheduler";
  allowed=allowed&&listActionGranted(actor,layout,id)&&listFieldsGranted(actor,list,layout,fields);
  for(const item of layout.items){
   if(item.id!==id&&!(item.place==="column"&&fields.includes(columnNames[list][Number(item.id.slice(1))])))continue;
   if(item.permission)permissions.add(item.permission);
   if(item.resourcePermission)permissions.add(item.resourcePermission);
  }
 }
 const after=await readListPolicyGuard(db);
 return {allowed:allowed&&before.stamp===after.stamp,condition:after.condition,values:after.values,permissions:[...permissions]};
}
export const schedulerUnavailable = "Automatic scheduling needs the reviewed scheduler database update. Existing appointments remain available. No schedule or router change has been made.";
export async function schedulerSchemaReady(db:D1Database):Promise<boolean> {
 const columns = await db.prepare("SELECT name FROM pragma_table_info('customer_schedules')").all<{name:string}>();
 const available = new Set((columns.results||[]).map(row=>row.name));
 return schemaColumns.every(column=>available.has(column));
}
export function schedulerKind(value:unknown):ScheduleKind|null { return value === "package" || value === "status" ? value : null; }
export function schedulerDate(value:unknown,now=new Date()):string|null {
 const local=String(value||"");
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local))return null;
 const milliseconds=Date.parse(local+":00+06:00");
 if(!Number.isFinite(milliseconds)||new Date(milliseconds+6*3600000).toISOString().slice(0,16)!==local)return null;
 const delta=milliseconds-now.getTime();
 if(delta<60000||delta>90*86400000)return null;
 return new Date(milliseconds).toISOString().slice(0,19).replace("T"," ");
}
export function scheduleDhakaTime(value:string):string {
 const milliseconds=Date.parse(value.replace(" ","T")+"Z");
 return Number.isFinite(milliseconds)?new Date(milliseconds+6*3600000).toISOString().slice(0,16).replace("T"," "):value;
}

/** Exact scoped customer only. Never return credentials, NID or another client's data. */
export async function schedulerCustomer(db:D1Database,session:StaffSession,id:number):Promise<ScheduleCustomer|null> {
 const row=await db.prepare(`SELECT c.id,c.name,c.username,c.package_id,c.monthly_bill,c.status,c.billing_status,
  c.updated_at,c.protocol_type,c.mikrotik_router_id,c.mikrotik_profile,c.expire_date,
  p.name AS package_name,p.price AS package_price,p.mikrotik_profile_name AS package_profile,
  p.mikrotik_router_id AS package_router_id,
  r.id AS router_id,r.name AS router_name,r.branch_id,r.pop_id,r.connection_mode,r.is_active AS router_active,
  t.is_active AS agent_active,t.last_seen_at AS agent_seen,
  ctrl.version AS control_version,ctrl.desired_state,ctrl.sync_state,ctrl.requested_pppoe_username AS control_username,
  (SELECT COUNT(*) FROM customers other WHERE other.archived_at IS NULL AND
   lower(trim(other.username))=lower(trim(c.username))) AS username_count,
  (SELECT COUNT(*) FROM customer_network_devices d WHERE d.customer_id=c.id AND d.router_id IS NOT NULL
   AND d.status!='retired' AND d.router_id<>r.id) AS conflicting_devices,
  (SELECT COUNT(*) FROM mikrotik_agent_commands q WHERE q.customer_id=c.id AND q.status IN ('pending','claimed')) AS active_commands,
  CASE WHEN EXISTS(SELECT 1 FROM mikrotik_router_connection_modes m WHERE m.router_id=r.id)
   THEN EXISTS(SELECT 1 FROM mikrotik_router_connection_modes m WHERE m.router_id=r.id AND m.mode_key='outbound_agent' AND m.enabled=1)
   ELSE 1 END AS outbound_enabled
  FROM customers c LEFT JOIN packages p ON p.id=c.package_id
  LEFT JOIN erp_mikrotik_routers r ON r.id=COALESCE(NULLIF(c.mikrotik_router_id,0),NULLIF(p.mikrotik_router_id,0))
  LEFT JOIN mikrotik_router_agent_tokens t ON t.router_id=r.id
  LEFT JOIN customer_connection_control ctrl ON ctrl.customer_id=c.id
  WHERE c.id=? AND c.archived_at IS NULL AND (?=1 OR ${STAFF_CUSTOMER_SCOPE_SQL})`)
  .bind(id,admin(session)?1:0,session.staffId).first<ScheduleCustomer>();
 return row;
}
const customerColumns = ["id","username","package_id","monthly_bill","status","billing_status","updated_at","protocol_type",
 "mikrotik_router_id","mikrotik_profile","expire_date"] as const;
const packageColumns = {package_name:"name",package_price:"price",package_profile:"mikrotik_profile_name",package_router_id:"mikrotik_router_id"} as const;
type Snapshot = { customer:Record<string,Value>; package:Record<string,Value>; router:{id:number;branch_id:Value;pop_id:Value};
 control:{version:number;desired:Value;username:Value} };
function snapshot(row:ScheduleCustomer):Snapshot {
 return {customer:Object.fromEntries(customerColumns.map(key=>[key,row[key]??null])),
  package:Object.fromEntries(Object.keys(packageColumns).map(key=>[key,row[key]??null])),
  router:{id:Number(row.router_id||0),branch_id:row.branch_id??null,pop_id:row.pop_id??null},
  control:{version:Number(row.control_version||0),desired:row.desired_state??null,username:row.control_username??null}};
}
export async function schedulerSnapshotKey(row:ScheduleCustomer):Promise<string> { return digestHex(JSON.stringify(snapshot(row))); }
export function schedulerEligibility(row:ScheduleCustomer,kind:ScheduleKind):string|null {
 if(String(row.protocol_type||"").trim().toLowerCase()!=="pppoe"||!String(row.username||"").trim())return "This client needs a PPPoE username and protocol before automatic scheduling.";
 if(Number(row.username_count)!==1||Number(row.conflicting_devices)!==0)return "Resolve the duplicate PPPoE username or conflicting router assignment before scheduling.";
 if(!row.router_id||Number(row.router_active)!==1)return "Assign this client to its active MikroTik router before scheduling.";
 if(row.connection_mode!=="router_agent"||Number(row.agent_active)!==1||Number(row.outbound_enabled)!==1)return "Automatic schedules currently require this client's enabled Router Agent connection. Other router connection modes remain available in the Internet ON/OFF control.";
 if(Number(row.active_commands)>0||row.sync_state==="pending")return "Wait for the current router request to finish before creating another schedule.";
 if(kind==="package"&&(row.sync_state!=="synced"||!["on","off"].includes(row.desired_state)||row.control_username!==String(row.username).trim()))
  return "Use the client's Internet ON/OFF control and wait for verified synchronization before scheduling a package. The package change will preserve that Internet setting.";
 return null;
}
type TargetPackage = { id:number;name:string;price:number;mikrotik_router_id:number;mikrotik_profile_name:string };
export async function schedulerPackages(db:D1Database,routerId:number):Promise<TargetPackage[]> {
 return (await db.prepare(`SELECT p.id,p.name,p.price,p.mikrotik_router_id,p.mikrotik_profile_name
  FROM packages p WHERE p.is_active=1 AND p.mikrotik_router_id=? AND p.price>=0
  AND trim(COALESCE(p.mikrotik_profile_name,''))<>'' AND EXISTS(SELECT 1 FROM mikrotik_ppp_profiles pp
   WHERE pp.router_id=p.mikrotik_router_id AND pp.profile_name=p.mikrotik_profile_name)
  ORDER BY p.name,p.id LIMIT 200`).bind(routerId).all<TargetPackage>()).results||[];
}
function permissionSql(permission:string):string {
 // Same effective role/override semantics as currentStaffPermissions, including
 // a wildcard grant and explicit HRM denies. Keys here are server constants.
 const key=permission.replaceAll("'","''");
 return `EXISTS(SELECT 1 FROM permissions perm WHERE perm.permission_key IN ('${key}','*') AND (
  EXISTS(SELECT 1 FROM hrm_staff_permission_overrides ov WHERE ov.staff_id=actor.id AND ov.permission_id=perm.id AND ov.allowed=1)
  OR (NOT EXISTS(SELECT 1 FROM hrm_staff_permission_overrides ov WHERE ov.staff_id=actor.id AND ov.permission_id=perm.id)
   AND EXISTS(SELECT 1 FROM staff_role_assignments sa JOIN roles role ON role.id=sa.role_id
    JOIN role_permissions rp ON rp.role_id=role.id AND rp.permission_id=perm.id AND rp.allowed=1 WHERE sa.staff_id=actor.id))))`;
}
/** Rechecked inside the mutation transaction, including a concurrent revoke or scope change. */
function actorGuard(staffId:number,authorizedAt:number,permissions=requiredPermissions):{sql:string;values:Value[]} {
 return {sql:`EXISTS(SELECT 1 FROM staff actor LEFT JOIN hrm_staff_account_controls account ON account.staff_id=actor.id
  WHERE actor.id=? AND actor.is_active=1 AND COALESCE(account.login_enabled,1)=1
  AND COALESCE(account.revoked_after_ms,0)<?
  AND (actor.role IN ('admin','super_admin') OR (${permissions.map(permissionSql).join(" AND ")}))
  AND (actor.role IN ('admin','super_admin') OR ${STAFF_CUSTOMER_SCOPE_SQL}))`,values:[staffId,authorizedAt,staffId]};
}
function customerGuard(expected:Snapshot,staffId:number,authorizedAt:number,kind:ScheduleKind,target:TargetPackage|null,access:SourceAccess):{sql:string;values:Value[]} {
 const actor=actorGuard(staffId,authorizedAt,access.permissions);
 const conditions=customerColumns.map(column=>`c.${column} IS ?`);
 const values:Value[]=customerColumns.map(column=>expected.customer[column]);
 for(const [key,column] of Object.entries(packageColumns)){conditions.push(`p.${column} IS ?`);values.push(expected.package[key]);}
 conditions.push("r.id=? AND r.branch_id IS ? AND r.pop_id IS ?");values.push(expected.router.id,expected.router.branch_id,expected.router.pop_id);
 conditions.push("COALESCE(ctrl.version,0)=? AND ctrl.desired_state IS ? AND ctrl.requested_pppoe_username IS ?");
 values.push(expected.control.version,expected.control.desired,expected.control.username);
 if(kind==="package")conditions.push("ctrl.sync_state='synced'");
 if(target){conditions.push(`EXISTS(SELECT 1 FROM packages target JOIN mikrotik_ppp_profiles pp
   ON pp.router_id=target.mikrotik_router_id AND pp.profile_name=target.mikrotik_profile_name
   WHERE target.id=? AND target.name=? AND target.price=? AND target.is_active=1
   AND target.mikrotik_router_id=? AND target.mikrotik_profile_name=?)`);
  values.push(target.id,target.name,target.price,target.mikrotik_router_id,target.mikrotik_profile_name);}
 return {sql:`EXISTS(SELECT 1 FROM customers c LEFT JOIN packages p ON p.id=c.package_id
  JOIN erp_mikrotik_routers r ON r.id=COALESCE(NULLIF(c.mikrotik_router_id,0),NULLIF(p.mikrotik_router_id,0))
  JOIN mikrotik_router_agent_tokens t ON t.router_id=r.id AND t.is_active=1
  LEFT JOIN customer_connection_control ctrl ON ctrl.customer_id=c.id
  WHERE c.archived_at IS NULL AND r.is_active=1 AND r.connection_mode='router_agent'
  AND lower(trim(c.protocol_type))='pppoe' AND trim(COALESCE(c.username,''))<>''
  AND NOT EXISTS(SELECT 1 FROM customers other WHERE other.id<>c.id AND other.archived_at IS NULL AND lower(trim(other.username))=lower(trim(c.username)))
  AND NOT EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.customer_id=c.id AND d.router_id IS NOT NULL AND d.status!='retired' AND d.router_id<>r.id)
  AND NOT EXISTS(SELECT 1 FROM mikrotik_agent_commands q WHERE q.customer_id=c.id AND q.status IN ('pending','claimed'))
  AND (NOT EXISTS(SELECT 1 FROM mikrotik_router_connection_modes m WHERE m.router_id=r.id)
   OR EXISTS(SELECT 1 FROM mikrotik_router_connection_modes m WHERE m.router_id=r.id AND m.mode_key='outbound_agent' AND m.enabled=1))
  AND ${conditions.join(" AND ")} AND ${actor.sql} AND ${access.condition})`,values:[...values,...actor.values,...access.values]};
}
function scheduleAudit(db:D1Database,actor:number,customerId:number,action:string,detail:unknown,condition:string,values:Value[]) {
 return db.prepare(`INSERT INTO customer_audit_logs(customer_id,actor_staff_id,action,changes_json)
  SELECT ?,?,?,? WHERE ${condition}`).bind(customerId,actor,action,JSON.stringify(detail),...values);
}
type CreateSchedule = { kind:ScheduleKind;customerId:number;scheduledAt:string;snapshotKey:string;
 targetPackageId:number|null;targetState:DesiredConnection|null;notes:string;number:string };
export async function createCustomerSchedule(db:D1Database,session:StaffSession,input:CreateSchedule,now=new Date(),authorizationStartedAt=now.getTime()):Promise<{success?:boolean;duplicate?:boolean;error?:string;status?:number}> {
 if(!canSchedule(session))return {error:"Customer and MikroTik permissions required.",status:403};
 if(!await schedulerSchemaReady(db))return {error:schedulerUnavailable,status:503};
 const access=await schedulerSourceAccess(db,session,input.kind);
 if(!access.allowed)return {error:schedulerPermissionError,status:403};
 const customer=await schedulerCustomer(db,session,input.customerId);
 if(!customer)return {error:"Customer unavailable in your assigned Branch/POP.",status:404};
 const existing=await db.prepare("SELECT id,customer_id,requested_by_staff_id,action_kind,scheduled_at,target_package_id,target_connection_state,notes FROM customer_schedules WHERE schedule_number=?")
  .bind(input.number).first<{id:number;customer_id:number;requested_by_staff_id:number;action_kind:string;scheduled_at:string;target_package_id:number|null;target_connection_state:string|null;notes:string|null}>();
 if(existing)return existing.customer_id===input.customerId&&existing.requested_by_staff_id===session.staffId&&existing.action_kind===input.kind
  &&scheduleDhakaTime(existing.scheduled_at)===input.scheduledAt.replace("T"," ")&&existing.target_package_id===input.targetPackageId
  &&existing.target_connection_state===input.targetState&&(existing.notes||"")===input.notes
  ?{success:true,duplicate:true}:{error:"Schedule reference is already in use. Reload this customer.",status:409};
 const problem=schedulerEligibility(customer,input.kind);
 if(problem)return {error:problem,status:409};
 if(await schedulerSnapshotKey(customer)!==input.snapshotKey)return {error:"Customer or Internet settings changed. Reload and review the schedule again.",status:409};
 const scheduledAt=schedulerDate(input.scheduledAt,now);
 if(!scheduledAt)return {error:"Choose a valid Bangladesh date and time at least one minute ahead and within 90 days.",status:400};
 if(!/^JBD-SCH-[0-9a-f-]{36}$/i.test(input.number)||input.notes.length>1500)return {error:"Invalid schedule reference or notes.",status:400};
 let target:TargetPackage|null=null;
 if(input.kind==="package"){
  target=(await schedulerPackages(db,Number(customer.router_id))).find(pkg=>pkg.id===input.targetPackageId)||null;
  if(!target||!Number.isFinite(target.price)||target.id===customer.package_id)return {error:"Choose a different active package with a verified profile on this client's router.",status:400};
  const floor=await belowBuyRate(db,{packageId:target.id,routerId:Number(customer.router_id),amount:target.price});
  if(floor!==null)return {error:priceLockMessage(floor,false),status:409};
 }else if(!input.targetState||!["on","off"].includes(input.targetState))return {error:"Choose Internet ON or OFF.",status:400};
 else if(customer.control_username===String(customer.username).trim()&&customer.desired_state===input.targetState)
  return {error:"This Internet setting is already requested. Choose a change to schedule.",status:409};
 const expected=snapshot(customer),authorizedAt=authorizationStartedAt;
 if(!Number.isSafeInteger(authorizedAt)||authorizedAt<=0||authorizedAt>now.getTime())return {error:"Invalid authorization timestamp. Reload this customer.",status:400};
 const guard=customerGuard(expected,session.staffId,authorizedAt,input.kind,target,access);
 const insert=db.prepare(`INSERT OR IGNORE INTO customer_schedules(schedule_number,customer_id,purpose,scheduled_at,notes,
  action_kind,target_package_id,target_connection_state,requested_by_staff_id,authorized_at_ms,expected_snapshot,target_snapshot)
  SELECT ?,?,'other',?,?,?,?,?,?,?,?,? WHERE ${guard.sql}`)
  .bind(input.number,input.customerId,scheduledAt,input.notes||null,input.kind,target?.id||null,input.kind==="status"?input.targetState:null,
   session.staffId,authorizedAt,JSON.stringify(expected),target?JSON.stringify(target):null,...guard.values);
 const result=await db.batch([insert,scheduleAudit(db,session.staffId,input.customerId,"customer-schedule-created",{
  schedule:input.number,kind:input.kind,scheduled_at_utc:scheduledAt,target_package_id:target?.id||null,
  target_connection_state:input.kind==="status"?input.targetState:null,existing_invoices_changed:false,billing_lifecycle_changed:false
 },"changes()=1",[])]);
 return Number(result[0].meta?.changes)===1?{success:true}:{error:"Another schedule or customer change was saved. Reload before trying again.",status:409};
}
export async function cancelCustomerSchedule(db:D1Database,session:StaffSession,customerId:number,kind:ScheduleKind,id:number,version:number,authorizationStartedAt=Date.now()):Promise<{success?:boolean;error?:string;status?:number}> {
 if(!canSchedule(session))return {error:"Customer and MikroTik permissions required.",status:403};
 if(!await schedulerSchemaReady(db))return {error:schedulerUnavailable,status:503};
 const access=await schedulerSourceAccess(db,session,kind);
 if(!access.allowed)return {error:schedulerPermissionError,status:403};
 if(!await schedulerCustomer(db,session,customerId))return {error:"Customer unavailable in your assigned Branch/POP.",status:404};
 const actor=actorGuard(session.staffId,authorizationStartedAt,access.permissions);
 const result=await db.batch([
  db.prepare(`UPDATE customer_schedules SET status='cancelled',result_state='cancelled',result_message='Cancelled before execution',
   version=version+1,updated_at=datetime('now') WHERE id=? AND customer_id=? AND action_kind=? AND version=?
   AND status='scheduled' AND result_state='scheduled' AND EXISTS(SELECT 1 FROM customers c WHERE c.id=customer_schedules.customer_id AND c.archived_at IS NULL AND ${actor.sql}) AND ${access.condition}`)
   .bind(id,customerId,kind,version,...actor.values,...access.values),
  scheduleAudit(db,session.staffId,customerId,"customer-schedule-cancelled",{schedule_id:id,expected_version:version},"changes()=1",[])
 ]);
 return Number(result[0].meta?.changes)===1?{success:true}:{error:"Schedule has changed or already executed. Reload to see its current result.",status:409};
}
async function currentActor(db:D1Database,row:ScheduledAction):Promise<StaffSession|null> {
 const staff=await db.prepare(`SELECT s.id,s.name,s.email,s.role,s.is_active,COALESCE(a.login_enabled,1) AS login_enabled,
  COALESCE(a.revoked_after_ms,0) AS revoked_after_ms FROM staff s LEFT JOIN hrm_staff_account_controls a ON a.staff_id=s.id WHERE s.id=?`)
  .bind(row.requested_by_staff_id).first<{id:number;name:string;email:string;role:string;is_active:number;login_enabled:number;revoked_after_ms:number}>();
 if(!staff||staff.is_active!==1||staff.login_enabled!==1||Number(staff.revoked_after_ms)>=row.authorized_at_ms)return null;
 const actor={staffId:staff.id,name:staff.name,email:staff.email,role:staff.role,permissions:await currentStaffPermissions(db,staff.id,staff.role)};
 return canSchedule(actor)?actor:null;
}
async function blockSchedule(db:D1Database,row:ScheduledAction,reason:string) {
 const result=await db.batch([
  db.prepare(`UPDATE customer_schedules SET status='cancelled',result_state='blocked',result_message=?,version=version+1,updated_at=datetime('now')
   WHERE id=? AND version=? AND status='scheduled' AND result_state='scheduled'`).bind(reason,row.id,row.version),
  scheduleAudit(db,row.requested_by_staff_id,row.customer_id,"customer-schedule-blocked",{schedule_id:row.id,reason},"changes()=1",[])
 ]);
 return Number(result[0].meta?.changes)===1;
}
function acceptedStatements(db:D1Database,row:ScheduledAction,key:string,routerId:number,controlVersion:number,detail:unknown):D1PreparedStatement[] {
 const gate="EXISTS(SELECT 1 FROM customer_schedules WHERE id=? AND execution_key=?)";
 return [
  db.prepare(`UPDATE customer_schedules SET status='completed',result_state='queued',result_message=?,execution_key=?,control_version=?,
   version=version+1,updated_at=datetime('now') WHERE id=? AND version=? AND status='scheduled' AND changes()=1`)
   .bind(row.action_kind==="package"?"Package and monthly bill saved; router profile queued":"Internet request queued; waiting for verified router acknowledgement",key,controlVersion,row.id,row.version),
  db.prepare(`INSERT INTO mikrotik_agent_commands(router_id,customer_id,operation,status)
   SELECT ?,?,'sync','pending' WHERE ${gate}`).bind(routerId,row.customer_id,row.id,key),
  db.prepare(`UPDATE customer_schedules SET agent_command_id=last_insert_rowid() WHERE id=? AND execution_key=? AND changes()=1`).bind(row.id,key),
  scheduleAudit(db,row.requested_by_staff_id,row.customer_id,"customer-schedule-executed",detail,gate,[row.id,key])
 ];
}
/** Five-minute cron entry. No outgoing network request and no synthetic ACK.
 * At most 20 exact customers; mutations, command queue and audit commit together.
 */
export async function runCustomerSchedules(env:{DB:D1Database},when:Date):Promise<{checked:number;queued:number;blocked:number}> {
 const db=env.DB,summary={checked:0,queued:0,blocked:0};
 if(!Number.isFinite(when.getTime())||!await schedulerSchemaReady(db))return summary;
 // A delayed platform delivery must not execute using an old nominal cron time.
 when=new Date(Math.max(when.getTime(),Date.now()));
 const due=await db.prepare(`SELECT * FROM customer_schedules WHERE action_kind IN ('package','status')
  AND status='scheduled' AND result_state='scheduled' AND scheduled_at<=? ORDER BY scheduled_at,id LIMIT 20`)
  .bind(when.toISOString().slice(0,19).replace("T"," ")).all<ScheduledAction>();
 for(const row of due.results||[]){
  summary.checked++;
  try{
   const block=async(reason:string)=>{if(await blockSchedule(db,row,reason))summary.blocked++;};
   const dueMs=Date.parse(row.scheduled_at.replace(" ","T")+"Z");
   if(!Number.isFinite(dueMs)||when.getTime()-dueMs>15*60000){await block("Missed the 15-minute execution window. Review and create a new schedule.");continue;}
   const actor=await currentActor(db,row);
   if(!actor){await block("The requesting staff member's access changed. A permitted staff member must review and reschedule.");continue;}
   const access=await schedulerSourceAccess(db,actor,row.action_kind);
   if(!access.allowed){await block(schedulerPermissionError);continue;}
   const customer=await schedulerCustomer(db,actor,row.customer_id);
   if(!customer){await block("Customer is unavailable or outside the requesting staff member's current Branch/POP.");continue;}
   const problem=schedulerEligibility(customer,row.action_kind);
   if(problem){await block(problem);continue;}
   if(JSON.stringify(snapshot(customer))!==row.expected_snapshot){await block("Customer, package, mapping or Internet settings changed after scheduling. Review and reschedule.");continue;}
   const seen=Date.parse(String(customer.agent_seen||"").replace(" ","T")+"Z");
   if(!Number.isFinite(seen)||when.getTime()-seen>120000||seen-when.getTime()>30000){await block("Router Agent was not recently online at the scheduled time. Review and reschedule.");continue;}
   let target:TargetPackage|null=null;
   if(row.action_kind==="package"){
    target=(await schedulerPackages(db,Number(customer.router_id))).find(pkg=>pkg.id===row.target_package_id)||null;
    if(!target||JSON.stringify(target)!==row.target_snapshot){await block("The target package or verified router profile changed. Review and reschedule.");continue;}
    if(await belowBuyRate(db,{packageId:target.id,routerId:Number(customer.router_id),amount:target.price})!==null){await block("The package price is below the POP buy rate. Review and reschedule.");continue;}
   }else if(!row.target_connection_state||!["on","off"].includes(row.target_connection_state)){await block("Invalid scheduled Internet setting. Review and reschedule.");continue;}
   const expected=snapshot(customer),guard=customerGuard(expected,actor.staffId,row.authorized_at_ms,row.action_kind,target,access);
   const scheduleCondition="EXISTS(SELECT 1 FROM customer_schedules WHERE id=? AND version=? AND status='scheduled' AND result_state='scheduled')";
   const condition=scheduleCondition+" AND "+guard.sql,values:Value[]=[row.id,row.version,...guard.values],key=crypto.randomUUID();
   const detail={schedule_id:row.id,kind:row.action_kind,target_package_id:target?.id||null,target_connection_state:row.target_connection_state,
    billing_lifecycle_changed:false,existing_invoices_changed:false,router_result:"queued"};
   if(row.action_kind==="status"){
    const response=await requestConnection(db,row.customer_id,row.target_connection_state!,actor.staffId,expected.control.version,{
     condition,bindings:values,afterAccepted:version=>acceptedStatements(db,row,key,expected.router.id,version,detail)
    });
    if(!response.ok){await block("A concurrent customer, permission or Internet change prevented execution. Review and reschedule.");continue;}
   }else{
    const targetPackage=target!;
    const statements=[db.prepare(`UPDATE customers SET package_id=?,monthly_bill=?,mikrotik_profile=?,updated_at=datetime('now')
     WHERE id=? AND ${condition}`).bind(targetPackage.id,targetPackage.price,targetPackage.mikrotik_profile_name,row.customer_id,...values),
     ...acceptedStatements(db,row,key,expected.router.id,expected.control.version,detail)];
    statements.push(db.prepare(`INSERT INTO package_changes(customer_id,old_package_id,new_package_id,old_package_name,new_package_name,
     change_type,old_price,new_price,price_difference,requested_by,staff_id,notes)
     SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM customer_schedules WHERE id=? AND execution_key=?)`)
     .bind(row.customer_id,customer.package_id??null,targetPackage.id,customer.package_name??null,targetPackage.name,
      !customer.package_id?"new":targetPackage.price>Number(customer.monthly_bill||0)?"upgrade":targetPackage.price<Number(customer.monthly_bill||0)?"downgrade":"lateral",
      Number(customer.monthly_bill||0),targetPackage.price,targetPackage.price-Number(customer.monthly_bill||0),"staff_schedule",actor.staffId,
      "Scheduled package change "+row.schedule_number,row.id,key));
    const result=await db.batch(statements);
    if(Number(result[0].meta?.changes)!==1){await block("A concurrent customer, permission or package change prevented execution. Review and reschedule.");continue;}
   }
   summary.queued++;
  }catch(error){
   // A failed D1 batch rolls back every mutation. Leave the schedule pending so
   // the next bounded cron can retry within its original execution window.
   console.error("Customer schedule execution failed",{scheduleId:row.id,error:error instanceof Error?error.message:String(error)});
  }
 }
 return summary;
}
export async function customerScheduleRows(db:D1Database,customerId:number,kind:ScheduleKind) {
 return (await db.prepare(`SELECT s.id,s.schedule_number,s.customer_id,s.action_kind,s.scheduled_at,s.status,s.version,
  s.target_package_id,s.target_connection_state,s.result_state,s.result_message,s.control_version,s.agent_command_id,
  json_extract(s.target_snapshot,'$.name') AS target_package_name,json_extract(s.target_snapshot,'$.price') AS target_price,
  q.status AS command_status,q.last_error AS command_error,
  CASE WHEN s.action_kind='status' AND ctrl.version=s.control_version AND ctrl.sync_state='synced'
   AND ctrl.desired_state=s.target_connection_state AND ctrl.requested_pppoe_username=trim(c.username) THEN 1
   WHEN s.action_kind='package' AND q.status='completed' AND q.last_error IS NULL AND observed.last_command_id=s.agent_command_id
   AND observed.profile_name=json_extract(s.target_snapshot,'$.mikrotik_profile_name') THEN 1 ELSE 0 END AS router_confirmed
  FROM customer_schedules s JOIN customers c ON c.id=s.customer_id
  LEFT JOIN customer_connection_control ctrl ON ctrl.customer_id=s.customer_id
  LEFT JOIN mikrotik_agent_commands q ON q.id=s.agent_command_id AND q.customer_id=s.customer_id
  LEFT JOIN customer_mikrotik_agent_state observed ON observed.customer_id=s.customer_id
  WHERE s.customer_id=? AND s.action_kind=? ORDER BY s.id DESC LIMIT 50`).bind(customerId,kind).all()).results||[];
}
