import {releaseTenantSql} from "./customer-release-fields.ts";
import { STAFF_CUSTOMER_SCOPE_SQL } from './customer-branch-scope.server.ts';
import {staffIdentitySchema} from './customer-staff-identity-schema.server.ts';
import type { StaffSession } from './auth.server';

type Access={actor:StaffSession;tenant:string;unrestricted:boolean};
type Employee={id:number;name:string;department:string};

// Match the canonical Branch/POP scope. A scoped administrator is not global.
export async function leftGlobalAccess(db:D1Database,actor:StaffSession){
 if(!['admin','super_admin'].includes(actor.role))return false;
 const row=await db.prepare(`SELECT staff_id FROM enterprise_staff_scopes WHERE staff_id=? UNION ALL SELECT staff_id FROM staff_branch_scopes WHERE staff_id=? LIMIT 1`).bind(actor.staffId,actor.staffId).first();
 return !row;
}

const employeeGlobalSql=`s.role IN ('admin','super_admin') AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes es WHERE es.staff_id=s.id) AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes bs WHERE bs.staff_id=s.id)`;
const employeeCustomerScope=STAFF_CUSTOMER_SCOPE_SQL.replace('scoped_staff.staff_id=?','scoped_staff.staff_id=s.id');
const employeeScope=`((${employeeGlobalSql}) OR ${employeeCustomerScope})`;

// A staff destination is only valid if the requested customer's mapped POP is
// visible to that employee. A non-global actor cannot enumerate the whole directory.
export async function leftEmployees(db:D1Database,access:Access){
 const actorScope=access.unrestricted?'1=1':STAFF_CUSTOMER_SCOPE_SQL;
 return (await db.prepare(`SELECT s.id,s.name,COALESCE(s.department,'') AS department,s.is_active,
   (s.is_active=1 AND EXISTS(SELECT 1 FROM customer_left_history h JOIN customers c ON c.id=h.customer_id WHERE c.archived_at IS NULL AND h.recovery_status='nonrecovered' AND ${actorScope} AND ${employeeScope})) AS can_assign FROM staff s
   WHERE ${access.unrestricted?'1=1':`s.id=? OR EXISTS(SELECT 1 FROM customer_left_history h JOIN customers c ON c.id=h.customer_id WHERE c.archived_at IS NULL AND ${actorScope} AND (${employeeScope} OR h.assigned_staff_id=s.id OR h.recovered_by_staff_id=s.id OR EXISTS(SELECT 1 FROM customer_left_workflow_events e,json_each(e.staff_ids_json) team WHERE e.tenant_id=? AND e.history_id=h.id AND e.intent='assign' AND team.value=s.id)))`}
   ORDER BY s.is_active DESC,s.name COLLATE NOCASE,s.id`).bind(...(access.unrestricted?[]:[access.actor.staffId,access.actor.staffId,access.actor.staffId,access.tenant])).all<Employee&{is_active:number;can_assign:number}>()).results;
}

function positiveIds(values:FormDataEntryValue[],max:number){
 const ids=[...new Set(values.map(v=>typeof v==='string'&&/^\d+$/.test(v)?Number(v):NaN))];
 return ids.length>=1&&ids.length<=max&&ids.every(id=>Number.isSafeInteger(id)&&id>0)?ids:null;
}
const error=(message:string,status=400)=>Response.json({error:message},{status,headers:{'Cache-Control':'private, no-store'}});

/** One transaction: the first statement inserts workflow event rows only when
 * every selected history row and employee still passes the database scope/status
 * predicates. Every subsequent mutation/audit is conditional on that event set.
 * A stale/mixed/out-of-scope batch therefore changes nothing, including audit.
 * No Billing, payment, SMS or physical network operation is performed. */
export async function mutateLeftWorkflow(db:D1Database,access:Access,form:FormData){
 const intent=String(form.get('intent')||'');
 if(!['assign','recover','reconnect'].includes(intent))return error('Unsupported action.');
 const ids=positiveIds(intent==='assign'?form.getAll('history_ids'):form.getAll('history_id'),intent==='assign'?100:1);
 if(!ids)return error(intent==='assign'?'Select 1–100 valid left-client records.':'Invalid left-client record.');
 let team:Employee[]=[];
 const identity=intent==='assign'?await staffIdentitySchema(db):'legacy';
 if(identity==='partial')return error('Employee identity settings changed. Reload before saving.',409);
 const department=String(form.get('department')||'');
 if(department.length>100)return error('Invalid department.');
 if(intent==='assign'){
  const staffIds=positiveIds(form.getAll('assigned_staff_id'),10);
  if(!staffIds)return error('Select 1–10 active employees.');
  const rows=(await db.prepare(`SELECT id,name,COALESCE(department,'') AS department FROM staff WHERE is_active=1 AND id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(staffIds)).all<Employee>()).results;
  const map=new Map(rows.map(row=>[row.id,row]));
  if(staffIds.some(id=>!map.has(id)))return error('Select only active employees.');
  team=staffIds.map(id=>map.get(id)!);
  if(department&&team.some(s=>s.department!==department))return error('Employees must match the selected department.');
  const names=team.map(s=>s.name);
  if(names.some(n=>!n||/[;,]|\|\|/.test(n))||(identity==='legacy'&&new Set(names).size!==names.length)||names.join('; ').length>150)return error('Employee names are ambiguous or too long. Select fewer employees.');
 }
 const op=crypto.randomUUID(),{tenant,actor}=access,staffJson=JSON.stringify(team.map(s=>s.id)),staffNames=team.map(s=>s.name).join('; ');
 const actorScope=access.unrestricted?`EXISTS(SELECT 1 FROM staff s WHERE s.id=? AND s.is_active=1 AND ${employeeGlobalSql})`:`EXISTS(SELECT 1 FROM staff s WHERE s.id=? AND s.is_active=1) AND ${STAFF_CUSTOMER_SCOPE_SQL}`;
 const status=intent==='reconnect'?`h.recovery_status='recovered' AND c.status='left' AND NOT EXISTS(SELECT 1 FROM customer_left_history newer WHERE newer.customer_id=c.id AND (newer.id>h.id OR newer.recovery_status='nonrecovered'))`:`h.recovery_status='nonrecovered'`;
 const destination=intent==='assign'?`AND (SELECT COUNT(*) FROM json_each(?) team JOIN staff s ON s.id=json_extract(team.value,'$.id') WHERE s.is_active=1 AND s.name=json_extract(team.value,'$.name') AND COALESCE(s.department,'')=json_extract(team.value,'$.department') AND ${employeeScope})=?`:'';
 const guard=db.prepare(`WITH eligible AS (SELECT h.id FROM customer_left_history h JOIN customers c ON c.id=h.customer_id
   WHERE c.archived_at IS NULL AND h.id IN (SELECT value FROM json_each(?)) AND ${actorScope} AND ${status} ${destination})
  INSERT INTO customer_left_workflow_events(tenant_id,operation_id,history_id,actor_staff_id,intent,staff_ids_json,staff_names,department)
  SELECT ?,?,id,?,?,?,?,? FROM eligible WHERE (SELECT count(*) FROM eligible)=?`)
  .bind(JSON.stringify(ids),actor.staffId,...(access.unrestricted?[]:[actor.staffId]),...(intent==='assign'?[JSON.stringify(team),team.length]:[]),tenant,op,actor.staffId,intent,staffJson,staffNames,department,ids.length);
 const eventIds=`SELECT history_id FROM customer_left_workflow_events WHERE tenant_id=? AND operation_id=?`;
 const customerIds=`SELECT h.customer_id FROM customer_left_history h WHERE h.id IN (${eventIds})`;
 const statements:D1PreparedStatement[]=[guard];
 if(intent==='assign'){
  // Preserve the legacy primary FK and the customer's existing semicolon-separated
  // staff name format while retaining the complete assignment in history.
  statements.push(db.prepare(`UPDATE customer_left_history SET assigned_staff_id=?,updated_at=datetime('now') WHERE id IN (${eventIds})`).bind(team[0].id,tenant,op),
   ...(identity==='ready'?[db.prepare(`INSERT INTO customer_release_fields(customer_id,tenant_id,assigned_to_staff_ids)
     SELECT id,${releaseTenantSql},? FROM customers WHERE id IN (${customerIds})
     ON CONFLICT(customer_id) DO UPDATE SET tenant_id=excluded.tenant_id,assigned_to_staff_ids=excluded.assigned_to_staff_ids`).bind(staffJson,tenant,op)]:[]),
   db.prepare(`UPDATE customers SET assigned_to=?,updated_at=datetime('now') WHERE id IN (${customerIds})`).bind(staffNames,tenant,op));
 }else if(intent==='recover'){
  statements.push(db.prepare(`UPDATE customer_left_history SET recovery_status='recovered',recovered_at=datetime('now'),recovered_by_staff_id=?,updated_at=datetime('now') WHERE id IN (${eventIds})`).bind(actor.staffId,tenant,op));
 }else{
  // Explicit status restoration, separate from asset/debt recovery. Existing
  // billing classification and observed network state deliberately stay unchanged.
  statements.push(db.prepare(`UPDATE customers SET status='active',updated_at=datetime('now') WHERE id IN (${customerIds}) AND status='left'`).bind(tenant,op));
 }
 const auditAction=intent==='assign'?'left_clients_assigned':intent==='recover'?'client_recovered':'left_client_status_restored';
 statements.push(db.prepare(`INSERT INTO customer_audit_logs(customer_id,actor_staff_id,action,changes_json)
   SELECT h.customer_id,?,?,json_object('history_id',h.id,'operation_id',?,'staff_ids',json(?)) FROM customer_left_history h WHERE h.id IN (${eventIds})`).bind(actor.staffId,auditAction,op,staffJson,tenant,op));
 const bulkAction=intent==='assign'?'assign-employee':'set-status';
 const summary=intent==='assign'?'Left clients assigned to '+staffNames:intent==='recover'?'Left client recovery recorded (status unchanged)':'Left client customer status restored (billing/network unchanged)';
 statements.push(db.prepare(`INSERT INTO customer_bulk_audit(actor_staff_id,actor_name,actor_email,action,summary,target_ids_json,affected_count)
  SELECT ?,?,?,?,?,json_group_array(DISTINCT h.customer_id),count(DISTINCT h.customer_id) FROM customer_left_history h WHERE h.id IN (${eventIds}) HAVING count(*)>0`).bind(actor.staffId,actor.name,actor.email,bulkAction,summary,tenant,op));
 const result=await db.batch(statements);
 if(Number(result[0]?.meta?.changes)!==ids.length)return error('Selection changed, is already recovered, or falls outside the authorized employee/customer scope. No changes made.',409);
 return null;
}

// Read-only totals: repeated historical events for a customer must not multiply
// the current monetary balances. Keep negative (credit) balances unchanged.
export function leftPageTotals(rows:ReadonlyArray<{customer_id:unknown;monthly_bill?:unknown;balance?:unknown}>){
 const seen=new Set<string>();let monthly=0,due=0;
 const cents=(value:unknown)=>{const n=Number(value);return Number.isFinite(n)?Math.round(n*100):0;};
 for(const row of rows){const id=String(row.customer_id);if(seen.has(id))continue;seen.add(id);monthly+=cents(row.monthly_bill);due+=cents(row.balance);}
 return {customers:seen.size,monthly:monthly/100,due:due/100};
}

// CSV strings beginning with a spreadsheet formula prefix are forced to text.
// Actual numeric values remain numeric, including negative account credits.
export function safeLeftExportCell(value:unknown){
 if(typeof value==='number'&&Number.isFinite(value))return value;
 const text=String(value??'');return /^[\s\u0000-\u001f]*[=+@-]/.test(text)||/^[\t\r\n]/.test(text)?"'"+text:text;
}
