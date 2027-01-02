import {installationTenant} from "./installation-identity.server";
import type {PaymentPolicyEnv} from "./payment-tenant-policy.server";
import {getPaymentSettlementScope} from "./payment-settlement.server";
import {defaultTemplate,parseTemplate,type Template} from "./expired-portal";
import {published} from "./ui-settings.server";

export async function billingAudience(env:PaymentPolicyEnv,customer:number|null) {
  const tenant=await installationTenant(env);
  if(customer===null)return {tenant,branch:null,pop:null,reseller:null,scope:"public"};
  const [network,affiliate]=await Promise.all([
    getPaymentSettlementScope(env.DB,customer,null),
    env.DB.prepare("SELECT a.reseller_id,r.status FROM expired_portal_reseller_customers a LEFT JOIN bw_resellers r ON r.id=a.reseller_id WHERE a.tenant_id=? AND a.customer_id=?").bind(tenant,customer).first<{reseller_id:number;status:string}>()
  ]);
  const pop=network.pop_id,branch=network.branch_id,reseller=affiliate?.reseller_id??null;
  // An inactive affiliate or ambiguous router never becomes an unscoped payer.
  const ownedDirect=!branch&&pop?await env.DB.prepare("SELECT 1 FROM pops WHERE id=? AND branch_id IS NULL AND status='active' AND archived_at IS NULL").bind(pop).first():null;
  const scope=(!branch&&!ownedDirect)||affiliate&&affiliate.status!=="active"?"unresolved":reseller?"reseller:"+reseller:pop?"pop:"+pop:"tenant";
  return {tenant,branch,pop,reseller,scope};
}
export type Audience=Awaited<ReturnType<typeof billingAudience>>;
export type Stored={template:Template;revision:number;grantor:number};
export async function readTemplate(db:D1Database,tenant:string,scope:string):Promise<Stored|null>{
  const row=await db.prepare("SELECT enabled,branding_enabled,overrides_enabled,identity_json,expired_portal_blocks,portal_custom_links,revision,published_by FROM expired_portal_templates WHERE tenant_id=? AND scope=?").bind(tenant,scope).first<{enabled:number;branding_enabled:number;overrides_enabled:number;identity_json:string;expired_portal_blocks:string;portal_custom_links:string;revision:number;published_by:number}>();
  if(!row)return null;
  const identity=JSON.parse(row.identity_json);
  return {template:parseTemplate({enabled:!!row.enabled,branding:!!row.branding_enabled,overrides:!!row.overrides_enabled,identity,design:identity.design,blocks:JSON.parse(row.expired_portal_blocks),links:JSON.parse(row.portal_custom_links)}),revision:row.revision,grantor:row.published_by};
}
export async function seedTemplate(db:D1Database){
  const result=defaultTemplate();
  const [brand,org]=await Promise.all([published(db),db.prepare("SELECT value FROM settings WHERE key='organization_name'").first<{value:string}>()]);
  result.identity.name=org?.value??"";
  if(brand.revision) {
    const b=brand.config.branding;
    result.identity.name=b.companyName||result.identity.name;
    if(b.logoMode==="uploaded"&&b.logoAsset)result.identity.logo="/ui-assets/"+b.logoAsset;
    if(b.faviconMode==="uploaded"&&b.faviconAsset)result.identity.favicon="/ui-assets/"+b.faviconAsset;
  }
  return result;
}
export async function resolvedTemplate(env:PaymentPolicyEnv,a:Audience){
  const main=await readTemplate(env.DB,a.tenant,"tenant");
  if(main?.template.overrides&&a.scope!=="unresolved"){
    // A subscriber may have both affiliations. Reseller wins, then the verified POP.
    const candidates=[a.reseller&&"reseller:"+a.reseller,a.pop&&"pop:"+a.pop].filter((s):s is string=>typeof s==="string");
    for(const scope of candidates){
      const local=await readTemplate(env.DB,a.tenant,scope);
      if(local?.template.enabled&&local.template.branding)return {...local,scope};
    }
  }
  return main?{...main,scope:"tenant"}:{template:await seedTemplate(env.DB),scope:"system",revision:0,grantor:0};
}
export async function validScope(db:D1Database,scope:string) {
  if(scope==="tenant")return true;
  const match=/^(pop|reseller):([1-9]\d{0,12})$/.exec(scope);if(!match)return false;
  const sql=match[1]==="pop"?"SELECT 1 FROM pops WHERE id=? AND status='active' AND archived_at IS NULL":"SELECT 1 FROM bw_resellers WHERE id=? AND status='active'";
  return !!await db.prepare(sql).bind(Number(match[2])).first();
}
