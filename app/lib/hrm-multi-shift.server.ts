import {paymentPortalTenant} from "./payment-tenant-policy.server";
import type {AuthEnv} from "./auth.server";
export function shiftKey(env:AuthEnv){const tenant=paymentPortalTenant(env);return tenant?"hrm.multiple-shifts."+tenant:null}
/** On unless an administrator switched it off for this installation. */
export async function multiShiftEnabled(env:AuthEnv){
 const key=shiftKey(env);if(!key)return false;
 return (await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key).first<{value:string}>())?.value!=="0";
}
