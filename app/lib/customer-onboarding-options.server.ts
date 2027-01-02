import {retailPriceJoins,retailPriceSql} from "./customer-package-price.server";
import type {PackageBinding} from "./package-network";
import type { StaffSession } from "./auth.server";

export type CustomerConnector = {id:number;name:string;role:string;ambiguous:boolean};

export function customerConnectorScope(actor:StaffSession){
  const sql=`((?=1 AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=?))
    OR s.id=? OR (s.role NOT IN ('admin','super_admin') AND EXISTS (
    SELECT 1 FROM enterprise_staff_scopes member JOIN enterprise_staff_scopes viewer ON viewer.branch_id IS member.branch_id
    AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id) WHERE member.staff_id=s.id AND viewer.staff_id=?)))`;
  return {sql,args:[["admin","super_admin"].includes(actor.role)?1:0,actor.staffId,actor.staffId,actor.staffId]};
}

export async function customerConnectorOptions(db:D1Database,actor:StaffSession):Promise<CustomerConnector[]> {
  const scope=customerConnectorScope(actor);
  const rows=await db.prepare(`SELECT s.id,trim(s.name) AS name,s.role,
    EXISTS(SELECT 1 FROM staff other WHERE other.id<>s.id AND other.is_active=1
      AND lower(trim(other.name))=lower(trim(s.name))) AS ambiguous
    FROM staff s WHERE s.is_active=1 AND trim(s.name)<>'' AND ${scope.sql} ORDER BY name COLLATE NOCASE,s.id`)
    .bind(...scope.args).all<Omit<CustomerConnector,"ambiguous">&{ambiguous:number}>();
  return rows.results.map(row=>({...row,ambiguous:!!row.ambiguous||/[;,]|\|\|/.test(row.name)}));
}

export async function customerConnectors(db:D1Database,actor:StaffSession) {
  return (await customerConnectorOptions(db,actor)).filter(row=>!row.ambiguous).map(row=>row.name);
}

export const staffAssignmentFields=["connected_by","assigned_to"] as const;
export type StaffAssignmentField=typeof staffAssignmentFields[number];
export type StaffAssignment={names:string;members:{id:number;name:string}[]};
export {staffIdentitySchema} from "./customer-staff-identity-schema.server";
import {staffIdentitySchema} from "./customer-staff-identity-schema.server";

const representable=(name:string)=>name.length<=150&&!/[;,]|\|\|/.test(name);
export function parseCustomerStaffIds(value:unknown):number[]|null{
  if(typeof value!=="string")return null;
  try{const ids:unknown=JSON.parse(value);return Array.isArray(ids)&&ids.length<=10&&ids.every(id=>Number.isSafeInteger(id)&&id>0)&&new Set(ids).size===ids.length?ids:null;}catch{return null;}
}

export function resolveStaffAssignment(names:string[],ids:string[],options:CustomerConnector[],requireIds=false):StaffAssignment{
  const selected=names.map(name=>name.trim()).filter(Boolean);
  if(selected.length>10||ids.length>10)throw Error("Select fewer employees (up to 10 per field).");
  if(ids.some(id=>!/^([1-9]\d*)$/.test(id)||!Number.isSafeInteger(Number(id)))||new Set(ids).size!==ids.length)throw Error("Select an active employee from the list.");
  const chosen=ids.length||requireIds?ids.map(id=>options.find(row=>row.id===Number(id)&&representable(row.name))):
    [...new Set(selected)].map(name=>options.find(row=>row.name===name&&!row.ambiguous&&representable(row.name)));
  if(chosen.some(row=>!row))throw Error("Select an active employee from the list.");
  const members=chosen.map(row=>({id:row!.id,name:row!.name}));
  if((ids.length||requireIds)&&JSON.stringify(selected.slice().sort())!==JSON.stringify(members.map(row=>row.name).sort()))throw Error("Select matching employee identities and names.");
  const joined=members.map(row=>row.name).join("; ");
  if(joined.length>150)throw Error("Select fewer employees (up to 10 per field).");
  return {names:joined,members};
}

export function assignmentIds(assignment:StaffAssignment){return JSON.stringify(assignment.members.map(row=>row.id));}
export async function assignmentSnapshot(name:unknown,ids:unknown){
  const bytes=new TextEncoder().encode(JSON.stringify([name??null,ids??null]));
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),byte=>byte.toString(16).padStart(2,"0")).join("");
}

export async function staffPickerOptions(db:D1Database,actor:StaffSession){
  const [schema,options]=await Promise.all([staffIdentitySchema(db),customerConnectorOptions(db,actor)]);
  return {schema,names:options.filter(row=>!row.ambiguous&&representable(row.name)).map(row=>row.name),
    identities:schema==="ready"?options.filter(row=>representable(row.name)):null};
}

export async function existingStaffAssignment(name:unknown,ids:unknown,options:CustomerConnector[]){
  const parsed=parseCustomerStaffIds(ids);
  const names=String(name??"").split(/\s*(?:\|\||[;,])\s*/).filter(Boolean);
  const matches=parsed?.map(id=>options.find(row=>row.id===id))??[];
  const resolved=parsed!==null&&matches.every(Boolean)&&JSON.stringify(matches.map(row=>row!.name))===JSON.stringify(names);
  return {initialIds:resolved?parsed!:[],unresolved:!resolved&&Boolean(names.length||ids!=null),previous:await assignmentSnapshot(name,ids)};
}

// The same authorization and exact identity/name match is checked inside the write.
export function staffAssignmentGuard(actor:StaffSession,assignment:StaffAssignment){
  const scope=customerConnectorScope(actor);
  return {sql:`(SELECT count(*) FROM json_each(?) a JOIN staff s ON s.id=json_extract(a.value,'$.id') AND s.is_active=1 AND trim(s.name)=json_extract(a.value,'$.name') WHERE ${scope.sql})=?`,
    args:[JSON.stringify(assignment.members),...scope.args,assignment.members.length]};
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

export type RouterPlaces=Record<string,string>;
/** Branch / POP follows the client's router, the same source staff scope uses. */
export async function routerPlaces(db:D1Database,actor:StaffSession):Promise<RouterPlaces>{
  const admin=["admin","super_admin"].includes(actor.role)&&!await db.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId).first();
  const scope=admin?"1=1":"EXISTS(SELECT 1 FROM enterprise_staff_scopes sc WHERE sc.staff_id=? AND sc.branch_id IS r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id))";
  const rows=await db.prepare(`SELECT r.id,b.name AS branch,p.name AS pop FROM erp_mikrotik_routers r LEFT JOIN branches b ON b.id=r.branch_id LEFT JOIN pops p ON p.id=r.pop_id
    WHERE r.is_active=1 AND (b.id IS NOT NULL OR p.id IS NOT NULL) AND ${scope}`).bind(...(admin?[]:[actor.staffId])).all<{id:number;branch:string|null;pop:string|null}>();
  return Object.fromEntries(rows.results.map(r=>[String(r.id),[r.branch,r.pop].filter(Boolean).join(" / ")]));
}
