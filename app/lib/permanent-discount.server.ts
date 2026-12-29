import {releaseFieldSql} from "./customer-release-fields";
import {staffIdentitySchema} from "./customer-staff-identity-schema.server";
import {selectSql} from "./btrc-client-report-data";
import {verifiedNetTariffSql} from "./btrc-client-eligibility";
import {installationTenant} from "./installation-identity.server";
import {hasPermission,type AuthEnv,type StaffSession} from "./auth.server";
import {permanentDiscountPermission,readPermanentDiscount,recurringDiscountReady,billingVatPermission,type VatOverride,vatSchemaReady,parseVatOverride} from "./billing-discount";
import {STAFF_CUSTOMER_SCOPE_SQL} from "./customer-branch-scope.server";
export async function discountSchemaReady(db:D1Database){
  if(!await recurringDiscountReady(db))return false;
  if(await staffIdentitySchema(db)!=="ready")throw Error("Incomplete permanent discount migration");
  return true;
}
export async function discountAccess(env:AuthEnv,session:StaffSession){
  if(!hasPermission(session,permanentDiscountPermission)||!await discountSchemaReady(env.DB))return null;
  const tenant=await installationTenant(env);
  const authority=await env.DB.prepare("SELECT tenant_id FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?").bind(tenant).first();
  return authority?tenant:null;
}
export async function discountInput(env:AuthEnv,session:StaffSession,form:FormData,current?:{vat_enabled?:number}){
  const rule=readPermanentDiscount(form);
  if(!rule)return null;
  const tenant=await discountAccess(env,session);
  if(!tenant)throw new Response("Permanent discount permission required",{status:403});
  let vat:VatOverride|undefined;
  if(await vatSchemaReady(env.DB)){
    const submitted=form.has("vat_policy_present")||form.has("vat_enabled")||form.has("vat_rate_override")||form.has("vat_mode_override");
    if(submitted){
      if(!hasPermission(session,billingVatPermission))throw new Response("VAT management permission required",{status:403});
      if(form.get("vat_policy_present")!=="1")throw new Response("VAT controls changed. Reload before saving.",{status:409});
      vat=parseVatOverride(form);
    }else{
      // An authorized discount-only edit cannot turn off a pre-existing VAT policy.
      rule.vat_enabled=current?.vat_enabled===1?1:0;
    }
  }
  return {rule,tenant,vat};
}
export async function discountRates(env:AuthEnv,session:StaffSession,ids:number[]){
  if(!await discountAccess(env,session))return null;
  if(!ids.length)return {};
  const result:Record<number,number>={};
  for(let offset=0;offset<ids.length;offset+=50){const batch=ids.slice(offset,offset+50);const rates=await env.DB.prepare("SELECT package_id,vat_percent FROM package_configuration_details WHERE package_id IN ("+batch.map(()=>"?").join(",")+")").bind(...batch).all<{package_id:number;vat_percent:number}>();for(const row of rates.results)result[row.package_id]=row.vat_percent;}
  return result;
}
export function discountCustomerGuard(session:StaffSession){
  return session.role==="admin"||session.role==="super_admin"
    ? {sql:"(NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=?) OR "+STAFF_CUSTOMER_SCOPE_SQL+")",args:[session.staffId,session.staffId]}
    : {sql:STAFF_CUSTOMER_SCOPE_SQL,args:[session.staffId]};
}

export function discountedSubtotalSql(base:string){return `max(0,round((${base})*100)-min(round((${base})*100),CASE ${releaseFieldSql("discount_type")} WHEN 'percent' THEN round(round((${base})*100)*${releaseFieldSql("discount_value")}/100) ELSE round(${releaseFieldSql("discount_value")}*100) END))/100.0`;}
function vatPolicySql(){
 const fields="customer_release_fields e WHERE e.customer_id=c.id AND e.tenant_id=(SELECT tenant_id FROM reseller_wallet_installation WHERE singleton=1)";
 return {
 rate:`coalesce((SELECT e.vat_rate_override FROM ${fields}),(SELECT vat_percent FROM package_configuration_details WHERE package_id=c.package_id),0)`,
 mode:`coalesce((SELECT e.vat_mode_override FROM ${fields}),(SELECT vat_mode FROM package_configuration_details WHERE package_id=c.package_id),'excluded')`,
 };
}
export function discountedNetSql(base:string,vatPolicy=false){
 const net=discountedSubtotalSql(base);
 if(!vatPolicy)return net;
 const {rate,mode}=vatPolicySql();
 return `CASE WHEN ${releaseFieldSql("vat_enabled")}=1 AND ${mode}='included' THEN round(round((${net})*100)*100/(100+${rate}))/100.0 ELSE ${net} END`;
}
export function discountedTotalSql(base:string,vatPolicy=false){
 const net=discountedSubtotalSql(base);
 if(vatPolicy){
  const {rate,mode}=vatPolicySql();
  return `CASE WHEN ${releaseFieldSql("vat_enabled")}=1 AND ${mode}='excluded' THEN round(${net}+round(round((${net})*100)*${rate}/100)/100.0,2) ELSE ${net} END`;
 }
 return `round(${net}+round(round((${net})*100)*CASE WHEN ${releaseFieldSql("vat_enabled")}=1 THEN coalesce((SELECT vat_percent FROM package_configuration_details WHERE package_id=c.package_id),0) ELSE 0 END/100)/100.0,2)`;}

export async function fillDiscountIndicators(db:D1Database,session:StaffSession,rows:{id:number;has_permanent_discount?:boolean}[]){
 if(!rows.length||!await discountSchemaReady(db))return;
 const guard=discountCustomerGuard(session);
 for(let offset=0;offset<rows.length;offset+=80){
  const batch=rows.slice(offset,offset+80);
  const result=await db.prepare(`SELECT c.id FROM customers c WHERE ${releaseFieldSql("discount_value")}>0 AND c.id IN (${batch.map(()=>"?").join(",")}) AND ${guard.sql}`).bind(...batch.map(r=>r.id),...guard.args).all<{id:number}>();
  const eligible=new Set(result.results.map(r=>r.id));
  for(const row of batch)row.has_permanent_discount=eligible.has(Number(row.id));
 }
}
export type InvoiceDiscountBreakdown={billing_period:string;base_amount:number;discount_amount:number;net_amount:number;vat_amount:number;amount:number};
export async function customerDiscountBreakdown(db:D1Database,customerId:number){
 if(!await discountSchemaReady(db))return [];
 return (await db.prepare("SELECT i.billing_period,i.base_amount,i.discount_amount,i.net_amount,i.vat_amount,i.amount FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.customer_id=? AND c.archived_at IS NULL AND i.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue') AND i.base_amount IS NOT NULL AND i.net_amount IS NOT NULL ORDER BY i.issue_date DESC,i.id DESC LIMIT 24").bind(customerId).all<InvoiceDiscountBreakdown>()).results;
}

export async function btrcCurrentSubscriberSelect(db:D1Database){return await discountSchemaReady(db)?selectSql.replace(verifiedNetTariffSql,`CASE WHEN ${releaseFieldSql("vat_enabled")}=1 OR (${verifiedNetTariffSql}) IS NOT NULL THEN ${discountedNetSql("round(c.monthly_bill,2)",await vatSchemaReady(db))} ELSE NULL END`):selectSql;}

/** Read only issued VAT for the scoped ledger; unknown historical amounts stay unknown. */
export async function fillIssuedVat(db:D1Database,session:StaffSession,rows:{id:number;customer_vat?:number|null}[]){
 if(!rows.length||!await vatSchemaReady(db))return;
 const guard=discountCustomerGuard(session);
 for(let offset=0;offset<rows.length;offset+=50){
  const batch=rows.slice(offset,offset+50);
  const result=await db.prepare(`SELECT c.id,CASE WHEN COUNT(i.id)>0 AND COUNT(i.vat_amount)=COUNT(i.id)
   THEN SUM(round(i.vat_amount*100))/100.0 ELSE NULL END AS vat
   FROM customers c LEFT JOIN invoices i ON i.customer_id=c.id AND i.archived_at IS NULL AND i.status IN ('paid','unpaid','partial','overdue')
   WHERE c.archived_at IS NULL AND c.id IN (${batch.map(()=>"?").join(",")}) AND ${guard.sql} GROUP BY c.id`)
   .bind(...batch.map(r=>r.id),...guard.args).all<{id:number;vat:number|null}>();
  const byId=new Map(result.results.map(r=>[r.id,r.vat]));
  for(const row of batch)row.customer_vat=byId.get(Number(row.id))??null;
 }
}
