import {moduleKeys,type ModuleKey} from "../config/modules.registry";
import featureLabels from "../config/enterprise-features.json";
import {hasPermission} from "./auth.server";
import {authority,isLicenseAuthority,type LicenseEnv} from "./commercial-license-config.server";
import {enterpriseFeatures,type FeatureId} from "./enterprise-controls.server";
import {moduleAccess} from "./module-access.server";
import {paymentPortalTenant} from "./payment-tenant-policy.server";
import type {HubContext} from "./system-hub-access.server";
import {readHealth,readSmsHealthSwitch} from "../../src/core/health.server";
import type {OverviewControl} from "./module-health-control.server";
import type {ModuleName} from "../../src/core/eventBus";

export type HealthState="readable"|"recent_error"|"stale"|"unavailable"|"unknown"|"not_checked";
export type ModuleHealthRow={id:ModuleKey|"auth";configuration:"core"|"entitled"|"denied"|"unknown";health:HealthState;probe:ModuleName|null;lastErrorAt:string|null;recentErrorMinimum:1|null};
export type FeatureHealthRow={id:FeatureId|"sms_module";label:string;configuration:"active"|"disabled"|"locked"|"unknown"};
export type ModuleHealthReview={releaseSha:string|null;checkedAt:string;modules:ModuleHealthRow[];features:FeatureHealthRow[];rollback:"HOLD";mutations:false;overviewControl:OverviewControl|null};
const windowMs=24*60*60_000;
const core=new Set<ModuleHealthRow["id"]>(["auth","dashboard","clients","billing"]);
const probes:Partial<Record<ModuleHealthRow["id"],ModuleName>>={auth:"AUTH",clients:"CLIENT_POP",billing:"BILLING",mikrotik:"MIKROTIK_API",olt_onu:"OLT_SNMP",notifications:"SMS_SWITCH",hrm:"ATTENDANCE",customer_portal:"UI_PORTAL"};

// A tenant superadmin or a re-created standalone environment is not the primary authority.
export function moduleHealthAllowed(c:HubContext){
 const env=c.env as LicenseEnv&{ERP_INSTALL_MODE?:string};
 return c.tenant==="owner_standalone"&&paymentPortalTenant(env)===c.tenant&&!env.ERP_INSTALL_MODE&&isLicenseAuthority(env)&&c.actor.role==="super_admin"&&hasPermission(c.actor,"roles.manage")&&c.auth.staff_passkey_required===1&&!!c.pin&&c.scope?.origin===authority&&c.scope.tenantId===c.tenant&&c.scope.staffId===c.actor.staffId&&c.credential?.origin===authority;
}
export const runningModuleBuildSha=()=>{const sha=import.meta.env?.VITE_JUPITERBD_RELEASE_SHA;return typeof sha==="string"&&/^[a-f0-9]{40}$/.test(sha)?sha:null;};
const validStamp=(value:unknown)=>{
 if(typeof value!=="string"||value.length!==24)return null;
 const ms=Date.parse(value);return Number.isFinite(ms)&&new Date(ms).toISOString()===value?ms:null;
};
export async function moduleHealthReview(c:HubContext):Promise<ModuleHealthReview>{
 if(!moduleHealthAllowed(c))throw new Response(null,{status:403});
 const [access,flags,sms]=await Promise.all([
  moduleAccess(c.env).catch(()=>null),enterpriseFeatures(c.env).catch(()=>null),
  readSmsHealthSwitch(c.env)
 ]);
 const flagById=new Map(flags?.map(row=>[row.id,row]));
 const features:FeatureHealthRow[]=[...(Object.entries(featureLabels) as [FeatureId,string][]).map(([id,label]):FeatureHealthRow=>{
  const row=flagById.get(id);return {id,label,configuration:row?row.locked?"locked":row.enabled?"active":"disabled":"unknown"};
 }),{id:"sms_module",label:"SMS module",configuration:sms}];
 const featureOn=(id:FeatureId)=>flagById.get(id)?.enabled===true;
 const canProbe=(id:ModuleHealthRow["id"])=>id==="auth"||!!access?.has(id)&&
  (id!=="mikrotik"||featureOn("mikrotik_workspace")&&featureOn("network_device_workspace"))&&
  (id!=="olt_onu"||featureOn("network_device_workspace"))&&(id!=="notifications"||sms==="active");
 const selected=Object.entries(probes).filter(([id])=>canProbe(id as ModuleHealthRow["id"])).map(([,probe])=>probe);
 const observed=await readHealth(c.env,c.tenant,selected).catch(()=>[]);
 const now=Date.now();
 const modules:ModuleHealthRow[]=["auth",...moduleKeys].map((id):ModuleHealthRow=>{
  const key=id as ModuleHealthRow["id"],probe=probes[key]??null;
  const configuration=key==="auth"?"core":!access?"unknown":!access.has(key)?"denied":core.has(key)?"core":"entitled";
  const row=probe?observed.find(item=>item.module===probe):undefined;
  let health:HealthState=probe?canProbe(key)?"unknown":"not_checked":"unknown",lastErrorAt:string|null=null,recentErrorMinimum:1|null=null;
  if(row?.status==="readable")health="readable";
  if(row?.status==="unavailable")health="unavailable";
  if(row?.status==="recent-error"){
   const stamp=validStamp(row.timestamp);
   if(stamp!==null&&stamp<=now){lastErrorAt=row.timestamp;health=stamp>=now-windowMs?"recent_error":"stale";recentErrorMinimum=health==="recent_error"?1:null;}
  }
  return {id:key,configuration,health,probe,lastErrorAt,recentErrorMinimum};
 });
 const overviewControl=await import("./module-health-control.server").then(m=>m.readOverviewControl(c)).catch(()=>null);
 return {releaseSha:runningModuleBuildSha(),checkedAt:new Date(now).toISOString(),modules,features,rollback:"HOLD",mutations:false,overviewControl};
}
