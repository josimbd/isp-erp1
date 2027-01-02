import type {SafetyBackupReview,SafetyBackupEnv} from "./platform-backup-review.server";
import type {ModuleHealthReview} from "./module-health-review.server";
import type {ReleaseTrackerReview} from "./system-hub-tracker.server";
import type {HubContext} from "./system-hub-access.server";
import type {GatewayCenter} from "./system-hub-gateways.server";
import {hasPermission} from "./auth.server";
import {platformSettingsOwner} from "./master-settings-access.server";
import {readStorageGovernance} from "./storage-governance.server";
import {readStorageRoutingDraft} from "./storage-routing-draft.server";

export const hubSections=["overview","vault","sessions","audit","backup","storage","collector","constitution","security-monitor","module-health","branding","billing","pop-policy","gateways","gateway-center","sms-resale","hrm","ai-training","isp-packages","release-tracker"] as const;
export type HubSection=typeof hubSections[number];
export const hubSection=(v:string|null):HubSection=>hubSections.includes(v as HubSection)?v as HubSection:"overview";
type Metric={label:string;value:number|string|null};
export type HubProjection={section:HubSection;metrics:Metric[];gatewayCenter?:GatewayCenter;safetyBackup?:SafetyBackupReview;moduleHealth?:ModuleHealthReview;releaseReview?:ReleaseTrackerReview;rows?:Record<string,string|number|null>[];links?:{to:string;label:string}[]};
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
// Optional modules may not be migrated on every installation; their metric is then omitted.
const optionalCount=async(c:HubContext,sql:string,...args:(string|number)[])=>{try{return await count(c,sql,...args);}catch{return null;}};
async function settingValues(c:HubContext,keys:string[]){
 try{
  const rows=await c.env.DB.prepare(`SELECT key,value FROM settings WHERE key IN (${keys.map(()=>"?").join(",")})`).bind(...keys).all<{key:string;value:string}>();
  return new Map(rows.results.map(row=>[row.key,row.value]));
 }catch{return new Map<string,string>();}
}
const onOff=(v:string|undefined,on:string)=>v===undefined?null:v===on?"On":"Off";
const days=(v:string|undefined)=>v!==undefined&&/^\d{1,2}$/.test(v)?Number(v):null;
function vatPresetLabel(raw:string|undefined){
 if(!raw)return "Not set";
 try{const v=JSON.parse(raw);return typeof v?.rate==="number"&&v.rate>=0&&v.rate<=100&&(v.mode==="included"||v.mode==="excluded")?v.rate+"% · "+(v.mode==="included"?"VAT Included":"VAT Excluded"):"Not set";}catch{return "Not set";}
}
/** Links only point at module-owned settings; this hub never duplicates their controls. */
async function commandCenter(c:HubContext,section:HubSection):Promise<HubProjection>{
 const metrics:Metric[]=[],links:{to:string;label:string}[]=[],can=(p:string)=>hasPermission(c.actor,p);
 const optional=(label:string,value:number|string|null)=>{if(value!==null)metrics.push({label,value});};
 if(section==="branding"){
  if(can("ui.customize"))links.push({to:"/settings/customizer",label:"Open native Appearance Studio"});
  links.push({to:"/settings/invoice-brand",label:"Open native Invoice & Receipt Branding"});
  if(can("ui.brand.assets"))links.push({to:"/settings/mobile-presentation",label:"Open native Mobile App Branding"});
  return {section,metrics,links};
 }
 if(section==="billing"){
  const s=await settingValues(c,["billing.vat.preset.v1."+c.tenant,"auto_off_enabled","auto_off_grace_days","suspend_grace_days","billing.prorate_activation_cycle","billing.free_zero_invoice"]);
  metrics.push({label:"ISP VAT preset",value:vatPresetLabel(s.get("billing.vat.preset.v1."+c.tenant))},
   {label:"Automatic Internet OFF",value:onOff(s.get("auto_off_enabled"),"true")??"Off"},
   {label:"Internet OFF grace days",value:days(s.get("auto_off_grace_days"))??7},
   {label:"Billing suspension grace days",value:days(s.get("suspend_grace_days"))??7},
   {label:"Pro-rata first bill",value:onOff(s.get("billing.prorate_activation_cycle"),"1")??"Off"});
  optional("Free clients ৳0 record",onOff(s.get("billing.free_zero_invoice"),"1"));
  optional("VIP clients (never auto OFF)",await optionalCount(c,"SELECT count(*) n FROM customers WHERE archived_at IS NULL AND coalesce(is_vip,0)=1"));
  optional("No VAT packages",await optionalCount(c,"SELECT count(*) n FROM package_configuration_details WHERE vat_exempt=1"));
  if(can("settings.billing_grace.manage"))links.push({to:"/settings/billing-grace",label:"Open native Billing, Grace & Pro-rata"});
  if(can("billing.vat.manage"))links.push({to:"/settings/master",label:"Open native VAT Preset"});
  if(can("roles.manage"))links.push({to:"/configuration/package",label:"Open native Package VAT"});
  if(can("billing.view"))links.push({to:"/billing/run",label:"Open native Billing Schedule"});
  return {section,metrics,links};
 }
 if(section==="pop-policy"){
  optional("Branches",await optionalCount(c,"SELECT count(*) n FROM branches"));
  optional("POPs",await optionalCount(c,"SELECT count(*) n FROM pops"));
  if(can("branches.view")||can("branches.manage"))links.push({to:"/branches",label:"Open native Branch & POP Policy"});
  links.push({to:"/settings/enterprise-control",label:"Open native Enterprise Control"});
  return {section,metrics,links};
 }
 if(section==="gateways"){
  optional("Encrypted payment profiles",await optionalCount(c,"SELECT count(*) n FROM payment_merchant_accounts WHERE encrypted_credentials IS NOT NULL AND encryption_iv IS NOT NULL"));
  const s=await settingValues(c,["sms_module_enabled"]);
  optional("SMS module",onOff(s.get("sms_module_enabled"),"1"));
  if(can("payment.view")||can("payments.settlement.view"))links.push({to:"/settings/payments",label:"Open native Payment Gateways"});
  if(can("roles.manage"))links.push({to:"/settings/sms-management",label:"Open native SMS & WhatsApp"});
  return {section,metrics,links};
 }
 if(section==="hrm"){
  optional("Attendance devices",await optionalCount(c,"SELECT count(*) n FROM hrm_attendance_devices"));
  if(can("hrm.devices.manage"))links.push({to:"/settings/attendance-shifts",label:"Open native Attendance Shifts"},{to:"/modules/hrm-attendance-devices",label:"Open native Kiosk & Attendance Devices"},{to:"/modules/hrm-device-enrollment",label:"Open native Kiosk Enrollment"});
  links.push({to:"/modules/hrm-locations",label:"Open native Attendance Locations"});
  return {section,metrics,links};
 }
 // ai-training: entries are listed by the native AI Command Center API under its own permissions.
 optional("Approved knowledge",await optionalCount(c,"SELECT count(DISTINCT solution_id) n FROM ai_learned_solutions WHERE tenant_id=? AND origin='TENANT' AND status='APPROVED'",c.tenant));
 optional("Switched OFF",await optionalCount(c,"SELECT count(*) n FROM ai_training_knowledge WHERE tenant_id=? AND enabled=0",c.tenant));
 links.push({to:"/settings/ai-command-center",label:"Open native AI Command Center"});
 return {section,metrics,links};
}
/** Owner standalone context is verified by the access service before calling.
 * Never select encrypted envelopes, arbitrary settings values, contact values,
 * payment details, raw before/after data or raw session identifiers. */
export async function hubProjection(c:HubContext,section:HubSection):Promise<HubProjection>{
 const metrics:Metric[]=[],links:{to:string;label:string}[]=[];
 if(section==="release-tracker"){
  const {readReleaseReview}=await import("./system-hub-tracker.server");
  return {section,metrics,releaseReview:await readReleaseReview(c)};
 }
 if(section==="isp-packages")return {section,metrics};
 if(section==="overview")return {section,metrics:[{label:"Owner-only session",value:"Verified"},{label:"Backup and storage",value:"Native modules"},{label:"Credential values",value:"Never shown"}]};
 if(["branding","billing","pop-policy","gateways","hrm","ai-training"].includes(section))return commandCenter(c,section);
 if(section==="sms-resale")return {section,metrics:[{label:"Credential values",value:"Never shown"}]};
 if(section==="gateway-center"){
  const {gatewayCenter}=await import("./system-hub-gateways.server");
  const center=await gatewayCenter(c);
  metrics.push({label:"Gateways set up",value:center.rows.filter(r=>r.setup!=="Not set up").length},
   {label:"Gateways live",value:center.rows.filter(r=>r.mode.startsWith("Live")||r.mode==="On").length},
   {label:"Errors (7 days)",value:center.errors.length},
   {label:"Credential values",value:"Never shown"});
  return {section,metrics,gatewayCenter:center};
 }
 if(section==="module-health"){
  const {moduleHealthReview}=await import("./module-health-review.server");
  return {section,metrics,moduleHealth:await moduleHealthReview(c)};
 }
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
 if(section==="audit")return {section,metrics:[]};
 if(section==="backup"){
  if(hasPermission(c.actor,"backup.view")){
   const {readSafetyBackupReview}=await import("./platform-backup-review.server");
   const safetyBackup=await readSafetyBackupReview(c.env as SafetyBackupEnv,c.tenant);
   metrics.push({label:"Existing backup run records",value:await count(c,"SELECT count(*) n FROM erp_backup_runs")},{label:"Recovery agent jobs",value:await count(c,"SELECT count(*) n FROM recovery_agent_jobs WHERE tenant_id=?",c.tenant)});
   links.push({to:"/backup-settings",label:"Open native Backup & Recovery"},{to:"/settings/disaster-recovery",label:"Open native Disaster Recovery"});
   return {section,metrics,links,safetyBackup};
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
  const {canOperateCollector}=await import("./collector-profiles.server");
  if(await canOperateCollector(c.env,c.actor)){
   metrics.push({label:"Enabled enrolled collectors",value:await count(c,"SELECT count(*) n FROM collector_hosts WHERE tenant_id=? AND enabled=1 AND token_hash IS NOT NULL",c.tenant)});
   links.push({to:"/network/collector/ubuntu",label:"Open native Collector & Nodes"});
  }
  const routers=await optionalCount(c,"SELECT count(*) n FROM erp_mikrotik_routers WHERE is_active=1");
  if(routers!==null)metrics.push({label:"Active MikroTik routers",value:routers});
  const snmp=await optionalCount(c,"SELECT count(*) n FROM network_device_snmp_credentials");
  if(snmp!==null)metrics.push({label:"Encrypted SNMP device credentials",value:snmp});
  links.push({to:"/network/collector",label:"Open native Network Collector"},{to:"/network/olt-snmp-monitoring",label:"Open native OLT SNMP Monitoring"},{to:"/settings/network-connectors",label:"Open native Network Connectors"});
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
