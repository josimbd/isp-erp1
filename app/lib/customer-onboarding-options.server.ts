import {retailPriceJoins,retailPriceSql} from "./customer-package-price.server";
import type {PackageBinding} from "./package-network";
import type { StaffSession } from "./auth.server";

export type CustomerConnector = {id:number;name:string;role:string;phone:string|null;ambiguous:boolean};

/** This installation's staff directory is isolated in its ERP D1. The
 * authenticated caller's effective branch/POP grants still restrict selection,
 * including explicitly scoped administrators. Staff onboarding starts inactive;
 * only the existing approved HR employment lifecycle can make staff active. */
export async function customerConnectorOptions(db:D1Database,actor:StaffSession):Promise<CustomerConnector[]> {
  const admin=["admin","super_admin"].includes(actor.role)&&!await db.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId).first();
  const scope=admin?"1=1":`(s.id=? OR (s.role NOT IN ('admin','super_admin') AND EXISTS (
    SELECT 1 FROM enterprise_staff_scopes member JOIN enterprise_staff_scopes viewer ON viewer.branch_id IS member.branch_id
    AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id) WHERE member.staff_id=s.id AND viewer.staff_id=?)))`;
  const rows=await db.prepare(`SELECT s.id,trim(s.name) AS name,s.role,s.phone,
    EXISTS(SELECT 1 FROM staff other WHERE other.id<>s.id AND other.is_active=1
      AND lower(trim(other.name))=lower(trim(s.name))) AS ambiguous
    FROM staff s WHERE s.is_active=1 AND trim(s.name)<>'' AND ${scope} ORDER BY name COLLATE NOCASE,s.id`)
    .bind(...(admin?[]:[actor.staffId,actor.staffId])).all<Omit<CustomerConnector,"ambiguous">&{ambiguous:number}>();
  // Ambiguous names remain selectable by primary key, never through the
  // name-only compatibility path. Keep human-readable legacy display names.
  return rows.results.map(row=>({...row,ambiguous:!!row.ambiguous||row.name.includes(";")}));
}
export async function customerConnectors(db:D1Database,actor:StaffSession) {
  const admin=["admin","super_admin"].includes(actor.role);
  const scope=admin?"1=1":`(s.id=? OR (s.role NOT IN ('admin','super_admin') AND EXISTS (
    SELECT 1 FROM enterprise_staff_scopes member JOIN enterprise_staff_scopes viewer ON viewer.branch_id IS member.branch_id
    AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id) WHERE member.staff_id=s.id AND viewer.staff_id=?)))`;
  const rows=await db.prepare(`SELECT DISTINCT trim(s.name) AS name FROM staff s WHERE s.is_active=1 AND trim(s.name)<>'' AND ${scope} ORDER BY name COLLATE NOCASE`)
    .bind(...(admin?[]:[actor.staffId,actor.staffId])).all<{name:string}>();
  return rows.results.map(row=>row.name);
}
export function parseCustomerStaffIds(value:unknown):number[]|null {
  if (typeof value!=="string") return null;
  try {
    const ids:unknown=JSON.parse(value);
    if (!Array.isArray(ids)||ids.length>10||ids.some(id=>!Number.isSafeInteger(id)||id<1)||new Set(ids).size!==ids.length) return null;
    return ids;
  } catch { return null; }
}

export function resolveCustomerConnectorSelection(
  names:string[],idFields:string[],available:CustomerConnector[],requireIds=false
):{names:string;ids:number[]} {
  const submittedNames=names.map(name=>name.trim()).filter(Boolean);
  if(submittedNames.length>10 || idFields.length>10)
    throw Error("Select fewer employees (up to 10 per field).");
  if(idFields.some(value=>!/^([1-9]\d*)$/.test(value)||!Number.isSafeInteger(Number(value)))||
      new Set(idFields).size!==idFields.length)
    throw Error("Select an active employee from the list.");
  let matched:CustomerConnector[];
  if(idFields.length||requireIds){
    const rows=idFields.map(id=>available.find(row=>row.id===Number(id)));
    if(rows.some(row=>!row))throw Error("Select an active employee from the list.");
    matched=rows as CustomerConnector[];
    // Do not allow client-provided display names to select or spoof an identity.
    // A repeated name is intentionally supported when distinct IDs were supplied.
    if(JSON.stringify(submittedNames.slice().sort())!==JSON.stringify(matched.map(row=>row.name).sort()))
      throw Error("Select an active employee from the list.");
  }else{
    const uniqueNames=[...new Set(submittedNames)];
    const rows=uniqueNames.map(name=>available.find(row=>row.name===name&&!row.ambiguous));
    // Legacy name-only clients can resolve only a globally unambiguous active staff member.
    if(rows.some(row=>!row))throw Error("Select an active employee from the list.");
    matched=rows as CustomerConnector[];
  }
  const joined=matched.map(row=>row.name).join("; ");
  if(joined.length>150)throw Error("Select fewer employees (up to 10 per field).");
  return {names:joined,ids:matched.map(row=>row.id)};
}
export async function customerPackages(db:D1Database,actor:StaffSession) {
  const admin=["admin","super_admin"].includes(actor.role)&&!await db.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId).first();
  const scope=admin?"1=1":`EXISTS(SELECT 1 FROM enterprise_staff_scopes sc WHERE sc.staff_id=? AND sc.branch_id IS r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id))`;
  const read=(modeColumn:string)=>db.prepare(`SELECT p.id,p.name,p.speed_mbps,${retailPriceSql} AS price,p.mikrotik_router_id AS router_id,${modeColumn},p.network_protocol,p.pppoe_server,p.ip_pool,p.mikrotik_profile_name AS profile_name,r.name AS server_name FROM packages p
    LEFT JOIN erp_mikrotik_routers r ON r.id=p.mikrotik_router_id AND r.is_active=1 ${retailPriceJoins} WHERE p.is_active=1 AND ${scope} ORDER BY p.price,p.name`)
    .bind(...(admin?[]:[actor.staffId])).all<PackageBinding & {name:string;speed_mbps:number;price:number}>();
  try{return await read("p.client_form_mode");}
  catch(error){
    if(!/no such column: p\.client_form_mode\b/i.test(String(error)))throw error;
    return read("NULL AS client_form_mode");
  }
}
