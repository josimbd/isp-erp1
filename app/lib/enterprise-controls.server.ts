import labels from "../config/enterprise-features.json";
import type {StaffSession} from "./auth.server";
import {installationTenant} from "./installation-identity.server";
import {paymentPortalTenant,type PaymentPolicyEnv} from "./payment-tenant-policy.server";
export type FeatureId=keyof typeof labels;
type Policy="allow"|"default_off"|"default_on"|"locked";
export type Controls=Record<string,Policy>;
export async function centralControls(env:PaymentPolicyEnv):Promise<Controls>{
 if(env.PAYMENT_POLICY_MODE!=="central_managed")return {};
 const tenant=await installationTenant(env);
 if(!env.PAYMENT_POLICY_DB)throw Error("Central registry unavailable");
 const now=Date.now(),db=env.PAYMENT_POLICY_DB;
 const rows=await db.prepare(`SELECT c.control_key,c.policy FROM saas_enterprise_controls c JOIN saas_tenants t ON t.tenant_id=c.tenant_id
  JOIN saas_licenses l ON l.tenant_id=t.tenant_id WHERE t.tenant_id=? AND t.state='active'
  AND l.starts_at_ms<=? AND (l.expires_at_ms IS NULL OR l.expires_at_ms>?)`).bind(tenant,now,now).all<{control_key:string;policy:Policy}>();
 const active=await db.prepare("SELECT 1 FROM saas_tenants t JOIN saas_licenses l ON l.tenant_id=t.tenant_id WHERE t.tenant_id=? AND t.state='active' AND l.starts_at_ms<=? AND (l.expires_at_ms IS NULL OR l.expires_at_ms>?)").bind(tenant,now,now).first();
 if(!active)throw Error("License inactive");
 return Object.fromEntries(rows.results.map(r=>[r.control_key,r.policy]));
}
export async function enterpriseFeatures(env:PaymentPolicyEnv){
 const tenant=paymentPortalTenant(env);
 const settings=tenant?await env.DB.prepare("SELECT key,value FROM settings WHERE key>=? AND key<?").bind("enterprise."+tenant+".","enterprise."+tenant+"/").all<{key:string;value:string}>():{results:[]};
 const local=new Map(settings.results.map(r=>[r.key,r.value]));
 const central=await centralControls(env);
 return (Object.entries(labels) as [FeatureId,string][]).map(([id,label])=>{
  const mode=central["feature."+id]||"allow",choice=local.get("enterprise."+tenant+"."+id);
  return {id,label,locked:mode==="locked",enabled:!!tenant&&mode!=="locked"&&(choice?choice==="on":(mode==="default_on"||(["network_device_workspace","mikrotik_workspace"].includes(id)&&mode==="allow")))};
 });
}
export async function canManageFeatures(env:PaymentPolicyEnv,actor:StaffSession){
 if(!paymentPortalTenant(env)||!["admin","super_admin"].includes(actor.role))return false;
 return !await env.DB.prepare("SELECT staff_id FROM enterprise_staff_scopes WHERE staff_id=? UNION ALL SELECT staff_id FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId,actor.staffId).first();
}
export async function saveFeature(env:PaymentPolicyEnv,actor:StaffSession,id:string,mode:string){
 if(!Object.hasOwn(labels,id)||!["on","off","inherit"].includes(mode))throw new Response("Invalid feature",{status:400});
 if(!await canManageFeatures(env,actor)||(await centralControls(env))["feature."+id]==="locked")throw new Response("Feature unavailable",{status:403});
 const tenant=await installationTenant(env),key="enterprise."+tenant+"."+id;
 if(tenant==="owner_standalone"&&id==="central_overview"){
  const {readOverviewSetting,overviewChange,commitOverviewSetting,nativeOverviewFence,overviewMode}=await import("./overview-setting.server");
  const before=await readOverviewSetting(env.DB);
  if(!before||!overviewMode(mode)||!await commitOverviewSetting(env.DB,before,overviewChange(before,mode,actor,"native","set",null),nativeOverviewFence(actor)))throw new Response("Settings changed. Reload before saving.",{status:409});
  return;
 }
 const write=mode==="inherit"?env.DB.prepare("DELETE FROM settings WHERE key=?").bind(key):env.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(key,mode);
 await env.DB.batch([write,env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'enterprise.feature.change','settings','tenant',?,?)").bind(actor.staffId,tenant,JSON.stringify({id,mode}))]);
}
export async function featureEnabled(env:PaymentPolicyEnv,id:FeatureId){
 try{return (await enterpriseFeatures(env)).some(row=>row.id===id&&row.enabled);}
 catch{return false;}
}
