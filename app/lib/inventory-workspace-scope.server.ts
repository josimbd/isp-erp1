import type {AuthEnv,StaffSession} from "./auth.server";
import {installationTenant} from "./installation-identity.server";
import {tenantSettingsAdmin} from "./master-settings-access.server";

export async function inventoryGlobalAccess(env:AuthEnv,actor:StaffSession){
 return ["admin","super_admin"].includes(actor.role)&&await tenantSettingsAdmin(env,actor);
}

export async function inventoryProjectionFilter(env:AuthEnv,itemAlias:"i"){
 const products=await env.DB.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='inv_products'").first();
 if(!products)return {sql:"",bindings:[] as string[]};
 return {sql:` AND NOT EXISTS(SELECT 1 FROM inv_products p WHERE p.legacy_item_id=${itemAlias}.id AND p.tenant_id<>?)`,bindings:[await installationTenant(env)]};
}
