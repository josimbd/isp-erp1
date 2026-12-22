import { type AuthEnv, type StaffSession } from "../../app/lib/auth.server";
import { tenantSettingsAdmin } from "../../app/lib/master-settings-access.server";

// Reuse canonical customer and ERP audit sources. Explicitly omit before/after
// payloads, credentials, IP details and customer documents. Tenant databases
// remain separate; scoped administrators are not granted the company feed.
export async function canReadOperationalAudit(env:AuthEnv,session:StaffSession){
 return tenantSettingsAdmin(env,session);
}
type StoredAudit={id:number;source:"erp"|"customer";actor_staff_id:number|null;actor_label:string;action:string;module:string;entity_type:string|null;entity_id:string|null;created_at:string};
export async function readOperationalAudit(env:AuthEnv,session:StaffSession,limit=200){
 if(!await canReadOperationalAudit(env,session))throw new Response("Forbidden",{status:403});
 if(!Number.isSafeInteger(limit)||limit<1||limit>200)throw new Response("Invalid audit limit",{status:400});
 // Subqueries take bounded recent rows per source before the merge.
 const {results}=await env.DB.prepare(`SELECT * FROM (
   SELECT 'erp' AS source,a.id,a.actor_staff_id,
     COALESCE(s.name,'System / unavailable') AS actor_label,a.action,a.module,a.entity_type,CAST(a.entity_id AS TEXT) AS entity_id,a.created_at
   FROM erp_audit_logs a LEFT JOIN staff s ON s.id=a.actor_staff_id
   WHERE a.module IN ('customer','customers','billing','storage') OR a.entity_type='commercial_license'
   ORDER BY a.id DESC LIMIT ?
  ) UNION ALL SELECT * FROM (
   SELECT 'customer' AS source,a.id,a.actor_staff_id,
     COALESCE(s.name,'System / unavailable') AS actor_label,a.action,'customers' AS module,'customer' AS entity_type,CAST(a.customer_id AS TEXT) AS entity_id,a.created_at
   FROM customer_audit_logs a LEFT JOIN staff s ON s.id=a.actor_staff_id
   ORDER BY a.id DESC LIMIT ?
  ) ORDER BY created_at DESC,id DESC,source LIMIT ?`).bind(limit,limit,limit).all<StoredAudit>();
 // References are only projected if numeric or a canonical UUID. Never return
 // arbitrary free-form identifiers, which may include credentials or contacts.
 return results.map(row=>({
   source:row.source,id:row.id,actor_staff_id:row.actor_staff_id,actor_label:row.actor_label,
   action:row.action,module:row.module,entity_type:row.entity_type,
   entity_id:row.entity_id && /^(?:[0-9]{1,20}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(row.entity_id)?row.entity_id:null,
   created_at:row.created_at,
 }));
}
