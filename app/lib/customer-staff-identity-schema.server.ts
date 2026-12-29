import {releaseFieldDefaults,releaseFields,releaseTenantSql} from "./customer-release-fields.ts";
export type StaffIdentitySchema="legacy"|"ready"|"partial";

export async function staffIdentitySchema(db:D1Database):Promise<StaffIdentitySchema>{
  const {results}=await db.prepare("PRAGMA table_info(customer_release_fields)").all<{name:string}>();
  if(!results.length){
    const {results:legacy}=await db.prepare("PRAGMA table_info(customers)").all<{name:string}>();
    return legacy.some(row=>["connected_by_staff_ids","assigned_to_staff_ids"].includes(row.name))?"partial":"legacy";
  }
  const columns=new Set(results.map(row=>row.name));
  return ["customer_id","tenant_id",...releaseFields].every(field=>columns.has(field))?"ready":"partial";
}
export async function readCustomerReleaseFields(db:D1Database,id:number){
  const schema=await staffIdentitySchema(db);
  if(schema!=="ready")return {...releaseFieldDefaults};
  const row=await db.prepare(`SELECT ${releaseFields.join(',')} FROM customer_release_fields WHERE customer_id=? AND tenant_id=${releaseTenantSql}`).bind(id).first();
  return {...releaseFieldDefaults,...(row??{})};
}
