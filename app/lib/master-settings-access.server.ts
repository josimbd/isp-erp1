import {paymentPortalTenant} from "./payment-tenant-policy.server";
import {centralControls, type Controls} from "./enterprise-controls.server";
import type {AuthEnv, StaffSession} from "./auth.server";
import {settingsAreaForPath,type PlatformSettingsArea} from "./master-settings-groups";

/** Platform ownership is not a tenant role or an assignable wildcard permission. */
export async function platformSettingsOwner(env:AuthEnv,actor:StaffSession){
 if(actor.role!=="super_admin"||paymentPortalTenant(env)!=="owner_standalone")return false;
 return Boolean(await env.DB.prepare(`SELECT 1 FROM staff s LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id
  WHERE s.id=? AND s.role='super_admin' AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1
  AND NOT EXISTS (SELECT 1 FROM enterprise_staff_scopes e WHERE e.staff_id=s.id)
  AND NOT EXISTS (SELECT 1 FROM staff_branch_scopes b WHERE b.staff_id=s.id)
  AND NOT EXISTS (SELECT 1 FROM staff_direct_pop_scopes p WHERE p.staff_id=s.id)`).bind(actor.staffId).first().catch(()=>null));
}
export async function settingsAreaAccess(env:AuthEnv,actor:StaffSession,area:PlatformSettingsArea,known?:Controls|null){
 if(await platformSettingsOwner(env,actor))return true;
 // Only narrowly tenant-owned UI controls can be delegated by an explicit
 // central subscription capability. Infrastructure stays platform-owned.
 if(area!=="ui_studio"||env.PAYMENT_POLICY_MODE!=="central_managed"||!["admin","super_admin"].includes(actor.role))return false;
 const controls=known===undefined?await centralControls(env).catch(()=>null):known;
 if(controls?.["feature.tenant_ui_studio"]!=="default_on")return false;
 if(!await tenantSettingsAdmin(env,actor))return false;
 const tenant=paymentPortalTenant(env);
 return !!tenant&&await env.DB.prepare("SELECT value FROM settings WHERE key=?")
  .bind("enterprise."+tenant+".tenant_ui_studio").first<{value:string}>().then(row=>!row||row.value==="on").catch(()=>false);
}
export async function guardPlatformSettings(env:AuthEnv,actor:StaffSession,pathname:string){
 const area=settingsAreaForPath(pathname);
 if(area&&!await settingsAreaAccess(env,actor,area)){
  throw new Response("Platform settings access required",{status:403,headers:{"Cache-Control":"private,no-store"}});
 }
}

export async function tenantSettingsAdmin(env:AuthEnv,actor:StaffSession){
 if(!["admin","super_admin"].includes(actor.role)||!paymentPortalTenant(env))return false;
 return !await env.DB.prepare(`SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=?
  UNION ALL SELECT 1 FROM staff_branch_scopes WHERE staff_id=?
  UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=? LIMIT 1`)
 .bind(actor.staffId,actor.staffId,actor.staffId).first().catch(()=>({denied:true}));
}

export function tenantStudioKindAllowed(kind:FormDataEntryValue|string|null,op:FormDataEntryValue|string|null){
 return (kind==="theme"&&(op==="save"||op==="reset"))||(kind==="text"&&op==="save");
}
