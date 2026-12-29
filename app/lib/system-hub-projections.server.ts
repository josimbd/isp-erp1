import type {HubContext} from "./system-hub-access.server";
import {hasPermission} from "./auth.server";
import {platformSettingsOwner} from "./master-settings-access.server";
import {readStorageGovernance} from "./storage-governance.server";
import {readStorageRoutingDraft} from "./storage-routing-draft.server";

export const hubSections=["overview","vault","sessions","audit","backup","storage","collector","constitution","security-monitor","licenses","module-health","release-tracker"] as const;
export type HubSection=typeof hubSections[number];
export const hubSection=(v:string|null):HubSection=>hubSections.includes(v as HubSection)?v as HubSection:"overview";
type Metric={label:string;value:number|string|null};
export type HubProjection={section:HubSection;metrics:Metric[];rows?:Record<string,string|number|null>[];externalTrackerUrl?:string;links?:{to:string;label:string}[]};
export function releaseTrackerUrl(raw:unknown){
 if(typeof raw!=="string"||raw.length>512)return null;
 try{
  const url=new URL(raw);
  return url.protocol==="https:"&&!url.username&&!url.password&&!url.port&&!url.search&&!url.hash&&url.pathname==="/"&&url.hostname.endsWith(".chatgpt.site")?url.origin+"/":null;
 }catch{return null;}
}
const numberOrNull=(v:unknown)=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0?v:null;
const timestamp=(v:unknown)=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0&&v<=8640000000000000?new Date(v).toISOString():typeof v==="string"&&/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z?$/.test(v)?v:null;
const eventLabels=new Set(["login","login_success","login_failed","logout","login_attempt","session_revoked","session_expired","password_change","passkey_enrolled","login_denied","failed","success"]);
const auditActions=new Set(["system_hub.pin.enroll","system_hub.pin.reset","system_hub.unlock","system_hub.audit.review","account.passkey.enroll","profile.password.change","staff.session.revoke","staff.session.logout"]);
const auditEntityTypes=new Set(["staff","session","account","storage","backup","collector","node","security","configuration","system"]);
const eventLabel=(v:unknown)=>typeof v==="string"&&eventLabels.has(v)?v:"Other";
const auditLabel=(v:unknown)=>typeof v==="string"&&auditActions.has(v)?v:"Other";
const safeId=(v:unknown)=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0?v:typeof v==="string"&&/^(?:[0-9]{1,20}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.test(v)?v:null;
const maskedIp=(v:unknown)=>typeof v==="string"&&/^(?:\d{1,3}\.){3}\d{1,3}$/.test(v)?v.split(".").slice(0,3).join(".")+".*":typeof v==="string"&&/^[a-f0-9:]{2,45}$/i.test(v)&&v.includes(":")?"IPv6 (masked)":null;
const browser=(v:unknown)=>typeof v==="string"?/Edg\//.test(v)?"Edge":/Firefox\//.test(v)?"Firefox":/Chrome\//.test(v)?"Chrome":/Safari\//.test(v)?"Safari":"Other":null;
const roles=new Set(["super_admin","admin","manager","staff","billing","support","technician","pop_admin","reseller","hrm"]);
const count=async(c:HubContext,sql:string,...args:(string|number)[])=>numberOrNull(await c.env.DB.prepare(sql).bind(...args).first<number>("n").catch(()=>null));
/** Owner standalone context is verified by the access service before calling.
 * Never select encrypted envelopes, arbitrary settings values, contact values,
 * payment details, raw before/after data or raw session identifiers. */
export async function hubProjection(c:HubContext,section:HubSection):Promise<HubProjection>{
 const metrics:Metric[]=[],links:{to:string;label:string}[]=[];
 if(section==="overview")return {section,metrics:[{label:"Owner-only session",value:"Verified"},{label:"Backup and storage",value:"Native modules"},{label:"Credential values",value:"Never shown"}]};
 if(section==="vault"){
  const smsPrefix="sms_vault:"+c.tenant+":",storagePrefix="storage.provider.credentials.v1."+c.tenant+".";
  metrics.push({label:"Encrypted payment profiles",value:await count(c,"SELECT count(*) n FROM payment_merchant_accounts WHERE encrypted_credentials IS NOT NULL AND encryption_iv IS NOT NULL")},
   {label:"bKash V2 encrypted profiles",value:await count(c,"SELECT count(*) n FROM bkash_v2_credential_vault WHERE tenant_id=?",c.tenant)},
   {label:"SMS encrypted profile entries",value:await count(c,"SELECT count(*) n FROM settings WHERE substr(key,1,length(?))=? AND instr(substr(key,length(?)+1),':')=0",smsPrefix,smsPrefix,smsPrefix)},
   {label:"Storage credential envelopes",value:await count(c,"SELECT count(*) n FROM settings WHERE substr(key,1,length(?))=?",storagePrefix,storagePrefix)},
   {label:"Encrypted SNMP device credentials",value:await count(c,"SELECT count(*) n FROM network_device_snmp_credentials")});
  if(hasPermission(c.actor,"payment.view")||hasPermission(c.actor,"payments.settlement.view"))links.push({to:"/settings/payments",label:"Open native Payment Gateways"});
  if(hasPermission(c.actor,"backup.view"))links.push({to:"/storage-governance",label:"Open native Storage Governance"});
  return {section,metrics,links};
 }
 if(section==="sessions"){
  const result=await c.env.DB.prepare("SELECT s.staff_id,st.role,st.is_active,COALESCE(a.login_enabled,1) AS login_enabled,COALESCE(a.revoked_after_ms,0) AS account_revoked_after_ms,s.created_at_ms,s.last_activity_at_ms,s.expires_at_ms,s.revoked_at_ms FROM staff_auth_session_records s JOIN staff st ON st.id=s.staff_id LEFT JOIN hrm_staff_account_controls a ON a.staff_id=st.id WHERE s.tenant_id=? ORDER BY s.last_activity_at_ms DESC LIMIT 50").bind(c.tenant).all<Record<string,unknown>>();
  const logs=await c.env.DB.prepare("SELECT a.staff_id,s.role,a.event_type,a.ip_address,a.user_agent,a.created_at FROM staff_login_activity a LEFT JOIN staff s ON s.id=a.staff_id WHERE COALESCE(a.actor_type,'staff')='staff' ORDER BY a.id DESC LIMIT 50").all<Record<string,unknown>>();
  return {section,metrics:[{label:"Active staff sessions",value:await count(c,"SELECT count(*) n FROM staff_auth_session_records s JOIN staff st ON st.id=s.staff_id LEFT JOIN hrm_staff_account_controls a ON a.staff_id=st.id WHERE s.tenant_id=? AND s.revoked_at_ms IS NULL AND s.expires_at_ms>? AND st.is_active=1 AND COALESCE(a.login_enabled,1)=1 AND s.created_at_ms>COALESCE(a.revoked_after_ms,0)",c.tenant,Date.now())}],rows:[
   ...result.results.map(r=>({source:"Session",staff_id:safeId(r.staff_id),role:typeof r.role==="string"&&roles.has(r.role)?r.role:null,status:r.is_active!==1||r.login_enabled!==1?"Disabled":r.revoked_at_ms!==null||Number(r.created_at_ms)<=Number(r.account_revoked_after_ms)?"Revoked":Number(r.expires_at_ms)<=Date.now()?"Expired":"Active",login_at:timestamp(r.created_at_ms),last_active:timestamp(r.last_activity_at_ms),revoked_at:timestamp(r.revoked_at_ms??(Number(r.created_at_ms)<=Number(r.account_revoked_after_ms)?r.account_revoked_after_ms:null)),ip:null,browser:null})),
   ...logs.results.map(r=>({source:"Login event",staff_id:safeId(r.staff_id),role:typeof r.role==="string"&&roles.has(r.role)?r.role:null,status:eventLabel(r.event_type),login_at:timestamp(r.created_at),last_active:null,revoked_at:null,ip:maskedIp(r.ip_address),browser:browser(r.user_agent)}))
  ]};
 }
 if(section==="release-tracker"){
  const url=releaseTrackerUrl(c.env.SYSTEM_HUB_RELEASE_TRACKER_URL);
  return {section,metrics:[],...(url?{externalTrackerUrl:url}:{})};
 }
 if(section==="audit"||section==="module-health")return {section,metrics:[]};
 if(section==="licenses"){
  if(hasPermission(c.actor,"settings.subscription.manage"))links.push({to:"/settings/software-subscription",label:"Open software subscription preferences"});
  return {section,metrics,links};
 }
 if(section==="backup"){
  if(hasPermission(c.actor,"backup.view")){
   metrics.push({label:"Existing backup run records",value:await count(c,"SELECT count(*) n FROM erp_backup_runs")},{label:"Recovery agent jobs",value:await count(c,"SELECT count(*) n FROM recovery_agent_jobs WHERE tenant_id=?",c.tenant)});
   links.push({to:"/backup-settings",label:"Open native Backup & Recovery"},{to:"/settings/disaster-recovery",label:"Open native Disaster Recovery"});
  }
  return {section,metrics,links};
 }
 if(section==="storage"){
  if(hasPermission(c.actor,"backup.view")){
   const [governance,routing]=await Promise.all([readStorageGovernance(c.env.DB),readStorageRoutingDraft(c.env,c.tenant).catch(()=>null)]);
   metrics.push({label:"Observed D1 bytes",value:governance.d1_bytes},{label:"Observed D1 quota percent",value:governance.d1_usage_percent},{label:"Saved routing profiles (draft)",value:routing?.draft.profiles.length??null});
   links.push({to:"/storage-governance",label:"Open native Storage Governance"});
  }
  return {section,metrics,links};
 }
 if(section==="collector"){
  if(hasPermission(c.actor,"cache.server.license"))links.push({to:"/settings/cache-licenses",label:"Open native Cache License Manager"},{to:"/settings/cache-enrollment",label:"Open native Cache Node Enrollment"});
  const {canOperateCollector}=await import("./collector-profiles.server");
  if(await canOperateCollector(c.env,c.actor)){
   metrics.push({label:"Enabled enrolled collectors",value:await count(c,"SELECT count(*) n FROM collector_hosts WHERE tenant_id=? AND enabled=1 AND token_hash IS NOT NULL",c.tenant)});
   links.push({to:"/network/collector/ubuntu",label:"Open native Collector & Nodes"});
  }
  return {section,metrics,links};
 }
 if(section==="constitution"||section==="security-monitor"){
  if(!await platformSettingsOwner(c.env,c.actor))return {section,metrics};
  links.push(section==="constitution"?{to:"/settings/ai-constitution",label:"Open native AI & System Rules"}:{to:"/settings/security-audit-monitor",label:"Open native Platform Security Audit Monitor"});
  return {section,metrics,links};
 }
 return {section,metrics};
}
/** Redacted operational audit review; no customer-row reads or raw details. */
export async function hubAuditReview(c:HubContext){
 const rows=await c.env.DB.prepare("SELECT id,actor_staff_id,action,module,entity_type,created_at FROM erp_audit_logs WHERE module IN ('system_hub','account','security','storage','network','backup','erp') ORDER BY id DESC LIMIT 50").all<Record<string,unknown>>();
 return rows.results.map(r=>({source:"ERP",actor:safeId(r.actor_staff_id),module:typeof r.module==="string"&&["system_hub","account","security","storage","network","backup","erp"].includes(r.module)?r.module:null,action:auditLabel(r.action),entity_type:typeof r.entity_type==="string"&&auditEntityTypes.has(r.entity_type)?r.entity_type:null,created_at:timestamp(r.created_at)}));
}
