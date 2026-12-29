import {installationTenant} from "./installation-identity.server";
import type {StaffSession} from "./auth.server";
import type {PaymentPolicyEnv} from "./payment-tenant-policy.server";
import {STAFF_CUSTOMER_SCOPE_SQL} from "./customer-branch-scope.server";
import {confirmedSyntheticKeyPrefix,confirmedSyntheticExclusionSql,validActivationSql,netTariffKeyPrefix} from "./btrc-client-eligibility";
import {published} from "./ui-settings.server";
import {textPdf} from "../../packages/portable-log-agent/forensics.mjs";

export const reportHeaders={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"};
const denied=(message:string,status:number)=>new Response(message,{status,headers:reportHeaders});
/** The legacy BTRC tables are installation-local; never assume tenant_id columns. */
export async function requireBtrcTenant(env:PaymentPolicyEnv){
 const tenant=await installationTenant(env);
 const authority=await env.DB.prepare("SELECT tenant_id FROM reseller_wallet_installation WHERE singleton=1").first<{tenant_id:string}>();
 if(authority?.tenant_id!==tenant)throw denied("Installation identity unavailable or mismatched",403);
 return tenant;
}
/** Historic snapshots and upstream records contain no provable row-level Branch/POP identity. */
export async function requireTenantReportAccess(env:PaymentPolicyEnv,session:StaffSession){
 const tenant=await requireBtrcTenant(env);
 const scope=await env.DB.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(session.staffId).first();
 if(scope||!["admin","super_admin"].includes(session.role))throw denied("This installation-wide report requires an unrestricted administrator",403);
 return tenant;
}
const exclusionPrefix=confirmedSyntheticKeyPrefix;
type ConfirmedSynthetic={customer_id:number;client_code:string};
export async function readConfirmedSynthetic(env:PaymentPolicyEnv,tenant:string):Promise<ConfirmedSynthetic[]>{
 const row=await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(exclusionPrefix+tenant).first<{value:string}>();
 if(!row)return [];
 const list:unknown=JSON.parse(row.value);
 if(!Array.isArray(list)||list.length>500||list.some(r=>!Number.isSafeInteger(r?.customer_id)||r.customer_id<=0||typeof r.client_code!=="string"||!r.client_code))throw denied("Invalid saved BTRC test exclusions",503);
 return list;
}
export async function saveConfirmedSynthetic(env:PaymentPolicyEnv,tenant:string,actor:number,raw:string){
 if(raw.length>10000)throw denied("Too many exclusions",400);
 const fields=raw.trim()?raw.trim().split(/[\s,]+/):[];
 const ids=[...new Set(fields.map(Number))];
 if(fields.some(x=>!/^\d+$/.test(x))||ids.length>500||ids.some(x=>!Number.isSafeInteger(x)||x<=0))throw denied("Invalid customer IDs",400);
 const next:ConfirmedSynthetic[]=[];
 for(let i=0;i<ids.length;i+=50){
  const segment=ids.slice(i,i+50);
  const r=await env.DB.prepare("SELECT id AS customer_id,client_code FROM customers WHERE id IN ("+segment.map(()=>"?").join(",")+") AND archived_at IS NULL AND trim(COALESCE(client_code,''))<>'' AND EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?)").bind(...segment,tenant).all<ConfirmedSynthetic>();
  next.push(...r.results);
 }
 if(next.length!==ids.length)throw denied("One or more IDs are unavailable in this installation",400);
 const previous=await readConfirmedSynthetic(env,tenant);
 const scope="EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?)";
 const result=await env.DB.batch([
  env.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE "+scope+" ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE settings.value=?").bind(exclusionPrefix+tenant,JSON.stringify(next),tenant,JSON.stringify(previous)),
  env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) SELECT ?,?,?,?,?,?,? WHERE changes()=1 AND "+scope).bind(actor,"btrc.test_exclusion.save","btrc","report_settings",tenant,JSON.stringify(previous),JSON.stringify(next),tenant)
 ]);
 if(result[0]?.meta.changes!==1)throw denied("Settings changed; reload before saving",409);
}
export async function readVerifiedNetTariff(env:PaymentPolicyEnv,tenant:string){
 const row=await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(netTariffKeyPrefix+tenant).first<{value:string}>();
 return row?.value==="1";
}
export async function saveVerifiedNetTariff(env:PaymentPolicyEnv,tenant:string,actor:number,verified:boolean){
 const old=await readVerifiedNetTariff(env,tenant);
 const scope="EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?)";
 const result=await env.DB.batch([
  env.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE "+scope+" ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE settings.value=?").bind(netTariffKeyPrefix+tenant,verified?"1":"0",tenant,old?"1":"0"),
  env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) SELECT ?,?,?,?,?,?,? WHERE changes()=1 AND "+scope).bind(actor,"btrc.net_tariff.verify","btrc","report_settings",tenant,JSON.stringify({verified_net_tariff:old}),JSON.stringify({verified_net_tariff:verified}),tenant)
 ]);
 if(result[0]?.meta.changes!==1)throw denied("Settings changed; reload before saving",409);
}
export async function customerReportScope(env:PaymentPolicyEnv,session:StaffSession){
 const tenant=await requireBtrcTenant(env);
 await readConfirmedSynthetic(env,tenant); // Reject malformed stored exclusions, rather than silently ignoring them.
 const eligibility=validActivationSql+" AND c.connection_date<=? AND "+confirmedSyntheticExclusionSql;
 const today=new Date(Date.now()+21600000).toISOString().slice(0,10),netTariff=await readVerifiedNetTariff(env,tenant);
 const assigned=await env.DB.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(session.staffId).first();
 if(!assigned&&["admin","super_admin"].includes(session.role))return {sql:eligibility,values:[today] as unknown[],netTariff};
 return {sql:STAFF_CUSTOMER_SCOPE_SQL+" AND "+eligibility,values:[session.staffId,today] as unknown[],netTariff};
}
export function reportCsvCell(value:unknown){let s=String(value??"");if(typeof value!=="number"&&/^[\s\u0000-\u001f]*[=+@-]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';}
export function csvReport(headers:readonly string[],rows:readonly unknown[][],name:string){
 return new Response("\uFEFF"+[headers.join(","),...rows.map(row=>row.map(reportCsvCell).join(","))].join("\r\n"),{headers:{...reportHeaders,"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="'+name+'.csv"'}});
}
/** Only the verified installation's published white-label identity is used.
 * Never fall back to the vendor's built-in default brand for an unconfigured tenant.
 */
export async function reportBrandHeader(env:PaymentPolicyEnv){
 await requireBtrcTenant(env);
 const snapshot=await published(env.DB);
 const brand=snapshot.revision?snapshot.config.branding:null;
 const fallback=await env.DB.prepare("SELECT value FROM settings WHERE key='organization_name'").first<{value:string}>();
 return [brand?.companyName||fallback?.value||"",brand?.address||"",brand?.helpline||""].map(v=>v.trim()).filter(Boolean);
}
export async function brandedPdfReport(env:PaymentPolicyEnv,headers:readonly string[],rows:readonly unknown[][],name:string,title:string,chartLines:readonly string[]=[]){
 return pdfReport(headers,rows,name,title,await reportBrandHeader(env),chartLines);
}
export function pdfReport(headers:readonly string[],rows:readonly unknown[][],name:string,title:string,brand:string[]=[],chartLines:readonly string[]=[]){
 // Use a field/value layout rather than clipping wide tables. Code point
 // escapes preserve non-ASCII values losslessly; CSV remains UTF-8.
 if(rows.length>2000)throw denied("PDF export exceeds 2,000 records; narrow the report period or use CSV",422);
 const lines=[...brand,title,"Non-ASCII/control characters are escaped as Unicode code points. CSV is UTF-8.","Records: "+rows.length,"",...chartLines,...(chartLines.length?["","Recorded evidence table",""]:[])];
 for(let i=0;i<rows.length;i++){
  lines.push("Record "+(i+1));
  for(let j=0;j<headers.length;j++) lines.push(headers[j]+": "+String(rows[i][j]??""));
  lines.push("");
 }
 let body:Uint8Array<ArrayBuffer>;
 try{body=textPdf(lines,50000);}catch{throw denied("PDF exceeds bounded export; narrow your report or use CSV",422);}
 return new Response(body,{headers:{...reportHeaders,"Content-Type":"application/pdf","Content-Disposition":'attachment; filename="'+name+'.pdf"'}});
}
const key=(tenant:string)=>"btrc.upstream.defaults.v1."+tenant;
export type UpstreamDefaults={operator_type:string;bw_distribution_point:string;operator_name:string};
export async function readUpstreamDefaults(env:PaymentPolicyEnv,tenant:string):Promise<UpstreamDefaults>{
 const row=await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key(tenant)).first<{value:string}>();
 if(!row)return {operator_type:"",bw_distribution_point:"",operator_name:""};
 const raw=JSON.parse(row.value) as UpstreamDefaults;
 if(!validDefaults(raw))throw denied("Saved BTRC defaults invalid",503);
 return raw;
}
function validDefaults(v:UpstreamDefaults){return !!v&&["operator_type","bw_distribution_point","operator_name"].every(k=>typeof v[k as keyof UpstreamDefaults]==="string"&&v[k as keyof UpstreamDefaults].length<=200);}
export async function saveUpstreamDefaults(env:PaymentPolicyEnv,tenant:string,value:UpstreamDefaults){
 if(!validDefaults(value))throw denied("Invalid BTRC default values",400);
 await env.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(key(tenant),JSON.stringify(value),tenant).run();
}
