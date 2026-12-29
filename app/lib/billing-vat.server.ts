import {billingVatPermission,vatMode,vatRate,vatSchemaReady,type VatOverride,type VatPolicy} from "./billing-discount";
import {hasPermission,type AuthEnv,type StaffSession} from "./auth.server";
import {installationTenant} from "./installation-identity.server";
import {tenantSettingsAdmin} from "./master-settings-access.server";
import {releaseTenantSql} from "./customer-release-fields";
const prefix="billing.vat.preset.v1.";
export async function readVatPreset(env:AuthEnv){
 const tenant=await installationTenant(env);
 const row=await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(prefix+tenant).first<{value:string}>();
 if(row){
  const value=JSON.parse(row.value);
  return {tenant,stored:row.value,preset:{rate:vatRate(String(value.rate)),mode:vatMode(value.mode)}};
 }
 // Preserve a prior configured tenant profile's rate without turning VAT on.
 let preset:VatPolicy|null=null;
 try{
  const draft=await env.DB.prepare("SELECT tax_enabled,tax_rate_bps,tax_inclusive FROM tenant_localization_settings WHERE tenant_id=?").bind(tenant).first<{tax_enabled:number;tax_rate_bps:number;tax_inclusive:number}>();
  if(draft&&(draft.tax_enabled===1||draft.tax_rate_bps>0)&&Number.isInteger(draft.tax_rate_bps)&&draft.tax_rate_bps>=0&&draft.tax_rate_bps<=10000&&(draft.tax_inclusive===0||draft.tax_inclusive===1))preset={rate:draft.tax_rate_bps/100,mode:draft.tax_inclusive===1?"included":"excluded"};
 }catch(error){if(!/no such (?:table|column):/i.test(String(error)))throw error;}
 return {tenant,stored:null,preset};
}
export async function vatSettings(env:AuthEnv,actor:StaffSession){
 if(!hasPermission(actor,billingVatPermission)||!await tenantSettingsAdmin(env,actor)||!await vatSchemaReady(env.DB))return null;
 const {stored,preset}=await readVatPreset(env);
 return {stored,preset};
}
export async function saveVatPreset(env:AuthEnv,actor:StaffSession,form:FormData){
 if(!await vatSettings(env,actor))throw new Response("VAT settings permission required",{status:403});
 const current=await readVatPreset(env),mode=vatMode(form.get("vat_mode")),rate=vatRate(form.get("vat_rate"));
 if(form.get("vat_previous")!==(current.stored??""))throw new Response("VAT settings changed. Reload before saving.",{status:409});
 const value=JSON.stringify({rate,mode}),key=prefix+current.tenant;
 if(value===current.stored)return;
 const write=current.stored===null
 ?env.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING").bind(key,value)
 :env.DB.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND value=?").bind(value,key,current.stored);
 const result=await env.DB.batch([write,env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'billing.vat.preset.save','billing','settings',?,? WHERE changes()=1").bind(actor.staffId,key,value)]);
 if(!result.every(r=>r.success&&r.meta?.changes===1))throw new Response("VAT settings changed. Reload before saving.",{status:409});
}
export async function readVatOverride(db:D1Database,customerId:number):Promise<VatOverride>{
 const row=await db.prepare("SELECT vat_rate_override AS rate,vat_mode_override AS mode FROM customer_release_fields WHERE customer_id=? AND tenant_id="+releaseTenantSql).bind(customerId).first<VatOverride>();
 return {rate:row?.rate??null,mode:row?.mode??null};
}
export async function clientVatContext(env:AuthEnv,actor:StaffSession,ids:number[],customerId?:number){
 if(!await vatSchemaReady(env.DB))return undefined;
 if(!hasPermission(actor,billingVatPermission))return {canManage:false as const};
 const {preset}=await readVatPreset(env),packages:Record<number,VatPolicy>={};
 for(let offset=0;offset<ids.length;offset+=50){
  const batch=ids.slice(offset,offset+50);
  const result=await env.DB.prepare("SELECT package_id,vat_percent,vat_mode FROM package_configuration_details WHERE package_id IN ("+batch.map(()=>"?").join(",")+")").bind(...batch).all<{package_id:number;vat_percent:number;vat_mode:VatPolicy["mode"]|null}>();
  for(const row of result.results)packages[row.package_id]={rate:row.vat_percent,mode:row.vat_mode??"excluded"};
 }
 return {canManage:true as const,preset,packages,override:customerId?await readVatOverride(env.DB,customerId):{rate:null,mode:null}};
}
export async function hasVatRate(db:D1Database,packageId:number|null,override:VatOverride){
 return override.rate!==null||Boolean(packageId&&await db.prepare("SELECT 1 FROM package_configuration_details WHERE package_id=?").bind(packageId).first());
}
