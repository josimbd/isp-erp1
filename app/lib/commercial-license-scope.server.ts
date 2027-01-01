import {moduleKeys,isModuleKey,type ModuleKey} from "../config/modules.registry";
import type {AuthEnv} from "./auth.server";

// What a licence is bound to besides its domain and key. null means the licence sets
// no limit, as for licences issued before these fields existed.
export type LicenseScope={tenantId:string|null;expiryDate:string|null;modules:ModuleKey[]|null;clientLimit:number|null};
export const tenantFormat=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
export const maxClientLimit=1_000_000;

export const licenseClaim=(scope:LicenseScope)=>({
 tenant_id:scope.tenantId,expiry_date:scope.expiryDate,module_flags:scope.modules,client_limit:scope.clientLimit
});
// Reads the signed claim. A malformed claim is refused; a module this build does not know yet is skipped.
export function readLicenseClaim(value:unknown):LicenseScope{
 if(value===undefined)return {tenantId:null,expiryDate:null,modules:null,clientLimit:null};
 const c=value as Record<string,unknown>;
 if(!c||typeof c!=="object"||
   c.tenant_id!==null&&(typeof c.tenant_id!=="string"||!tenantFormat.test(c.tenant_id))||
   typeof c.expiry_date!=="string"||!/^\d{4}-\d\d-\d\d$/.test(c.expiry_date)||
   c.module_flags!==null&&(!Array.isArray(c.module_flags)||c.module_flags.length>200||c.module_flags.some(m=>typeof m!=="string"))||
   c.client_limit!==null&&!validClientLimit(c.client_limit))throw Error("Invalid license scope");
 return {tenantId:c.tenant_id as string|null,expiryDate:c.expiry_date,
  modules:c.module_flags&&(c.module_flags as string[]).filter(isModuleKey),clientLimit:c.client_limit as number|null};
}
export const validClientLimit=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=1&&n<=maxClientLimit;
// Registry order, no duplicates. The dashboard cannot be switched off.
export function modulesFrom(value:unknown):ModuleKey[]|null{
 if(!Array.isArray(value)||new Set(value).size!==value.length||!value.every(isModuleKey)||!value.includes("dashboard"))return null;
 return moduleKeys.filter(key=>value.includes(key));
}

// The licence gate runs before every route and job and records the verified scope here,
// per installation origin. The authority itself is never limited.
type Installation=AuthEnv&{MASTER_INSTALLATION?:string;ERP_INSTALL_ORIGIN?:string};
const verified=new Map<string,LicenseScope>();
export function rememberLicenseScope(origin:string,scope:LicenseScope){
 if(verified.size>=128&&!verified.has(origin))verified.delete(verified.keys().next().value!);
 verified.set(origin,scope);
}
export function licenseScope(env:Installation):LicenseScope|null{
 const origin=env.ERP_INSTALL_ORIGIN||env.STAFF_WEBAUTHN_ORIGIN;
 return env.MASTER_INSTALLATION==="true"||!origin?null:verified.get(origin)??null;
}
export function licensedModules(env:Installation):ReadonlySet<string>|null{
 const modules=licenseScope(env)?.modules;
 return modules?new Set(modules):null;
}

// Archived and Left clients do not count. Existing clients are never changed, and a Left client can
// always come back: the limit only stops adding more.
const clientCount=`(SELECT count(*) FROM customers WHERE archived_at IS NULL AND lower(trim(coalesce(status,'')))<>'left' AND lower(trim(coalesce(billing_status,'')))<>'left')`;
const limitMessage=(limit:number)=>`Client limit reached: this license allows ${limit} clients. Existing clients keep working. / ক্লায়েন্ট সীমা পূর্ণ: এই লাইসেন্সে ${limit} জন ক্লায়েন্ট রাখা যায়। আগের ক্লায়েন্টদের সেবা চালু থাকবে।`;
// The guard runs last in the write's own transaction, so an import or two people adding at once
// cannot pass the limit. An installation already above a lowered limit may still save, but not grow.
// SQLite has no RAISE outside triggers; the overflow rolls the batch back.
export async function clientLimit(env:Installation):Promise<{full:string|null;guard:D1PreparedStatement[]}>{
 const limit=licenseScope(env)?.clientLimit;
 if(!limit)return {full:null,guard:[]};
 const used=Number((await env.DB.prepare(`SELECT ${clientCount} AS used`).first<{used:number}>())?.used)||0;
 return {full:used>=limit?limitMessage(limit):null,
  guard:[env.DB.prepare(`SELECT CASE WHEN ${clientCount}>? THEN abs(-9223372036854775808) END`).bind(Math.max(limit,used))]};
}
export function clientLimitFailure(env:Installation,error:unknown):string|null{
 const limit=licenseScope(env)?.clientLimit;
 return limit&&/integer overflow/i.test(String(error))?limitMessage(limit):null;
}
