import type {AuthEnv,StaffSession} from "./auth.server";
import {getStaffSession,hasPermission} from "./auth.server";
import {installationTenant} from "./installation-identity.server";
import {tenantSettingsAdmin} from "./master-settings-access.server";
import {cascade} from "./cascade.server";
import {VERIFIED_CUSTOMER_ONU_SQL} from "./verified-customer-onu.server";
import {isSmsModuleEnabled,isSmsGatewayProvider,smsMessagingProvider,renderSmsTemplate,type SmsGatewayProvider} from "./sms";

type NoticeEnv=AuthEnv & {SMS_VAULT_ROOT_KEY?:string};
type Scope={db:D1Database;tenant:string;actor:StaffSession;key:string;network:boolean};
export type NoticeSpec={kind:"olt"|"pon"|"zone"|"sub-zone";id:number;pon:string;incident:string;phase:"outage"|"restored";provider:SmsGatewayProvider;template:string;channel:"sms"|"whatsapp"};
export type NoticeGuard={sql:string;args:(string|number)[];incident:string;phase:NoticeSpec["phase"];tenant:string;channel:NoticeSpec["channel"]};
const response=(status:number,message:string):never=>{throw Response.json({success:false,error:message},{status,headers:{"Cache-Control":"private, no-store"}})};
const positiveId=(raw:unknown)=>typeof raw==="number"&&Number.isSafeInteger(raw)&&raw>0?raw:response(400,"Invalid target.");
const active="c.archived_at IS NULL AND lower(trim(c.status))='active' AND lower(trim(c.billing_status)) IN ('active','free')";
const validOlt="lower(coalesce(d.device_type,d.type,''))='olt' AND lower(coalesce(d.status,'')) NOT IN ('archived','inactive','disabled','retired')";
const noForeign="NOT EXISTS(SELECT 1 FROM network_workspace_devices foreign_workspace WHERE foreign_workspace.device_id=d.id AND foreign_workspace.tenant_id<>?)";
const adminScope="NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM staff_branch_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=?)";
export async function noticeScope(env:NoticeEnv,actor:StaffSession,requireEnabled=true):Promise<Scope>{
  // The existing encrypted dispatch transport is currently installation-only.
  if(env.PAYMENT_POLICY_MODE!=="owner_standalone"||env.PAYMENT_POLICY_TENANT_ID||env.PAYMENT_POLICY_DB)response(404,"Outage notices unavailable.");
  const tenant=await installationTenant(env),key="outage.notice.enabled:"+tenant;
  if(!["admin","super_admin"].includes(actor.role)||!hasPermission(actor,"roles.manage")||!hasPermission(actor,"customers.view")||!hasPermission(actor,"billing.create_invoice")||!await tenantSettingsAdmin(env,actor))response(403,"Outage notice permission required.");
  const rights=await cascade(env,actor);
  if(rights.pathLevel("/modules/sms")<3||!rights.pathLevel("/customers")||!rights.permission("customers.view")||!rights.permission("billing.create_invoice")||!await isSmsModuleEnabled(env.DB))response(404,"Outage notices unavailable.");
  const scope={db:env.DB,tenant,actor,key,network:hasPermission(actor,"network.nms.view")&&rights.permission("network.nms.view")&&rights.pathLevel("/network/ftth-gis")>0};
  if(requireEnabled&&!await noticeEnabled(scope))response(404,"Outage notices unavailable.");
  return scope;
}
export async function noticeEnabled(s:Scope){
 return (await s.db.prepare("SELECT value FROM settings WHERE key=?").bind(s.key).first<{value:string}>())?.value==="1";
}
export async function noticeControl(env:NoticeEnv,actor:StaffSession){
 try{const scope=await noticeScope(env,actor,false);return {enabled:await noticeEnabled(scope)};}catch{return null;}
}
export async function toggleNotice(s:Scope,enabled:unknown){
 if(typeof enabled!=="boolean")response(400,"Invalid notice setting.");
 await s.db.batch([
  s.db.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(s.key,enabled?"1":"0"),
  s.db.prepare("INSERT INTO system_logs(level,category,message,staff_id) VALUES('info','outage-notice-settings',?,?)").bind(JSON.stringify({tenant:s.tenant,enabled}),s.actor.staffId)
 ]);
 return {success:true,enabled};
}
export function noticeSpec(body:Record<string,unknown>):NoticeSpec{
 const kind=body.kind,phase=body.phase,provider=body.provider;
 if(!(kind==="olt"||kind==="pon"||kind==="zone"||kind==="sub-zone")||!(phase==="outage"||phase==="restored")||!isSmsGatewayProvider(provider)||provider==="telegram_bot"||provider==="viber")return response(400,"Invalid notice target, phase or gateway.");
 const incident=typeof body.incident==="string"?body.incident.trim().toUpperCase():"";
 const pon=kind==="pon"&&typeof body.pon==="string"?body.pon.trim():"";
 const template=typeof body.template==="string"?body.template.trim():"";
 if(!/^[A-Z0-9._-]{6,64}$/.test(incident)||kind==="pon"&&(!pon||pon.length>120||/[\p{Cc}\p{Cf}]/u.test(pon))||!template||template.length>640)return response(400,"Enter a valid incident reference and template.");
 return {kind,id:positiveId(body.id),pon,incident,phase,provider,template,channel:smsMessagingProvider(provider)?"whatsapp":"sms"};
}
const targetSql=(s:Scope,n:NoticeSpec):{sql:string;args:(string|number)[]}=>{
 if(n.kind==="olt"||n.kind==="pon"){
  if(!s.network)response(403,"Network permission required.");
  return {sql:`EXISTS(SELECT 1 FROM nms_olt_onus o JOIN nms_onu_pppoe_mappings m ON m.onu_id=o.id
   JOIN network_devices d ON d.id=o.olt_device_id
   LEFT JOIN packages p ON p.id=c.package_id JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)
   JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=?
   WHERE d.id=? AND ${validOlt} AND ${noForeign}
    AND (?='' OR o.pon_port_key=?) AND ${VERIFIED_CUSTOMER_ONU_SQL})`,
   args:[s.tenant,n.id,s.tenant,n.pon,n.pon,1,s.actor.staffId]};
 }
 const target=n.kind==="zone"?"z.id":"sz.id";
 // A customer with a box uses only the current box hierarchy. Without a box,
 // consult only the latest authoritative location snapshot (no label matching).
 const snapshot=`(SELECT CASE WHEN json_valid(a.changes_json) THEN a.changes_json ELSE '{}' END FROM customer_audit_logs a WHERE a.customer_id=c.id AND a.action IN ('customer_created','location_updated') ORDER BY a.id DESC LIMIT 1)`;
 return {sql:`EXISTS(SELECT 1 FROM config_options z JOIN config_options sz ON sz.parent_id=z.id AND sz.category='sub-zone' AND sz.status='active'
 WHERE z.category='zone' AND z.status='active' AND ${target}=?
 AND ((c.box_id IS NOT NULL AND EXISTS(SELECT 1 FROM config_options b WHERE b.id=c.box_id AND b.category='box' AND b.status='active' AND b.parent_id=sz.id))
 OR (c.box_id IS NULL AND json_extract(${snapshot},'$.zone_id')=z.id AND json_extract(${snapshot},'$.sub_zone_id')=sz.id)))
 ${n.kind==="zone"?`OR (c.box_id IS NULL AND EXISTS(SELECT 1 FROM config_options z WHERE z.id=? AND z.category='zone' AND z.status='active' AND json_extract(${snapshot},'$.zone_id')=z.id AND json_extract(${snapshot},'$.sub_zone_id') IS NULL))`:""}`,args:n.kind==="zone"?[n.id,n.id]:[n.id]};
};
const compact=(column:string)=>["' '","'+'","'-'","'.'","'('","')'","char(9)","char(10)","char(13)"].reduce((sql,ch)=>`replace(${sql},${ch},'')`,`coalesce(${column},'')`);
const consentSql=(channel:NoticeSpec["channel"])=>`EXISTS(SELECT 1 FROM customer_notification_consent nc WHERE nc.customer_id=c.id AND nc.${channel==="sms"?"sms_opt_in":"whatsapp_opt_in"}=1 AND nc.opted_out_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM customer_notification_consent blocked JOIN customers other ON other.id=blocked.customer_id
 WHERE (blocked.${channel==="sms"?"sms_opt_in":"whatsapp_opt_in"}=0 OR blocked.opted_out_at IS NOT NULL)
 AND length(${compact("coalesce(nullif(c.phone,''),c.mobile_number)")})>=11
 AND (substr(${compact("other.phone")},-11)=substr(${compact("coalesce(nullif(c.phone,''),c.mobile_number)")},-11)
 OR substr(${compact("other.mobile_number")},-11)=substr(${compact("coalesce(nullif(c.phone,''),c.mobile_number)")},-11)))`;
const restoredSql=`EXISTS(SELECT 1 FROM system_logs l WHERE l.category='sms' AND l.entity_id=c.id AND json_extract(CASE WHEN json_valid(l.message) THEN l.message ELSE '{}' END,'$.outage_incident')=? AND json_extract(CASE WHEN json_valid(l.message) THEN l.message ELSE '{}' END,'$.outage_phase')='outage' AND json_extract(CASE WHEN json_valid(l.message) THEN l.message ELSE '{}' END,'$.outage_tenant')=? AND json_extract(CASE WHEN json_valid(l.message) THEN l.message ELSE '{}' END,'$.status')='accepted')`;
export function noticeGuard(s:Scope,n:NoticeSpec):NoticeGuard{
 const target=targetSql(s,n);
 return {sql:`AND ${active} AND (${target.sql}) AND ${consentSql(n.channel)} AND ${adminScope} AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value='1') ${n.phase==="restored"?"AND "+restoredSql:""}`,args:[...target.args,s.actor.staffId,s.actor.staffId,s.actor.staffId,s.key,...(n.phase==="restored"?[n.incident,s.tenant]:[])],incident:n.incident,phase:n.phase,tenant:s.tenant,channel:n.channel};
}
export async function noticeOptions(s:Scope){
 const zones=(await s.db.prepare("SELECT id,name,category AS kind FROM config_options WHERE status='active' AND category IN ('zone','sub-zone') ORDER BY name,id LIMIT 501").all<{id:number;name:string;kind:string}>()).results;
 let devices:{id:number;name:string;kind:"olt"|"pon";pon:string}[]=[];
 if(s.network){
  const result=await s.db.prepare(`SELECT d.id,d.name,'olt' kind,'' pon FROM network_devices d JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=? WHERE ${validOlt} AND ${noForeign}
 UNION SELECT DISTINCT d.id,d.name,'pon' kind,o.pon_port_key pon FROM network_devices d JOIN nms_olt_onus o ON o.olt_device_id=d.id JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=? WHERE ${validOlt} AND ${noForeign} ORDER BY name,pon LIMIT 501`).bind(s.tenant,s.tenant,s.tenant,s.tenant).all<typeof devices[number]>();
  devices=result.results;
 }
 if(devices.length>500||zones.length>500)response(413,"Too many notice targets; narrow the installation configuration.");
 return [...zones.map(row=>({...row,pon:""})),...devices];
}
type Recipient={id:number;name:string;client_code:string|null;phone:string|null;mobile_number:string|null;consent:number};
const number=(value:unknown)=>{let phone=String(value??"").trim();if(!/^[+\d\s().-]+$/.test(phone))return null;phone=phone.replace(/\D/g,"");if(/^01[3-9]\d{8}$/.test(phone))phone="88"+phone;return /^8801[3-9]\d{8}$/.test(phone)?phone:null;};
async function signed(env:NoticeEnv,value:unknown){
 if(!/^[a-f0-9]{64}$/i.test(env.SMS_VAULT_ROOT_KEY||""))return null;
 const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(env.SMS_VAULT_ROOT_KEY!),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(JSON.stringify(value)))),v=>v.toString(16).padStart(2,"0")).join("");
}
export async function noticeReview(env:NoticeEnv,s:Scope,n:NoticeSpec){
 const options=await noticeOptions(s),option=options.find(row=>row.kind===n.kind&&row.id===n.id&&row.pon===n.pon);
 if(!option)return response(404,"Notice target unavailable.");
 const target=targetSql(s,n);
 const rows=(await s.db.prepare(`SELECT c.id,c.name,c.client_code,c.phone,c.mobile_number,(${consentSql(n.channel)}) AS consent FROM customers c
 WHERE ${active} AND (${target.sql}) ${n.phase==="restored"?"AND "+restoredSql:""} ORDER BY c.id LIMIT 201`).bind(...target.args,...(n.phase==="restored"?[n.incident,s.tenant]:[])).all<Recipient>()).results;
 if(rows.length>200)return response(413,"More than 200 active clients; select a smaller PON or sub-zone.");
 const seen=new Set<string>();
 let optedOut=0,unavailable=0,duplicate=0,units=0;
 const delivery:{id:number;message:string;phone:string}[]=[];
 for(const row of rows){
  const phone=number(row.phone||row.mobile_number);
  if(!row.consent){optedOut++;continue;}
  if(!phone){unavailable++;continue;}
  if(seen.has(phone)){duplicate++;continue;}
  seen.add(phone);
  let rendered;try{rendered=renderSmsTemplate(n.template,{customer_name:row.name,customer_code:row.client_code??"",area:option.name+(option.pon?" / "+option.pon:""),incident:n.incident});}catch{return response(400,"Invalid template variable or message.");}
  if(!rendered.message.trim()||rendered.message.length>640)return response(400,"Rendered message is too long.");
  units+=rendered.parts;delivery.push({id:row.id,message:rendered.message,phone});
 }
 const token=await signed(env,[s.tenant,s.actor.staffId,n,delivery]);
 let example:string;try{example=renderSmsTemplate(n.template,{customer_name:"Client",customer_code:"CODE",area:option.name+(option.pon?" / "+option.pon:""),incident:n.incident}).message;}catch{return response(400,"Invalid template variable or message.");}
 return {success:true,simulation:true,example,selected:rows.length,eligible:delivery.length,opted_out:optedOut,contact_unavailable:unavailable,duplicate,estimated_units:units,token,delivery};
}
export async function freshNoticeScope(env:NoticeEnv,request:Request,expectedStaffId:number){
 const actor=await getStaffSession(env,request);
 if(!actor||actor.staffId!==expectedStaffId)return response(403,"Notice access changed.");
 return noticeScope(env,actor);
}

export async function noticeHistory(s:Scope,value:unknown){
 const incident=typeof value==="string"?value.trim().toUpperCase():"";
 if(!/^[A-Z0-9._-]{6,64}$/.test(incident))return response(400,"Invalid incident reference.");
 const parsed="CASE WHEN json_valid(message) THEN message ELSE '{}' END";
 const rows=(await s.db.prepare(`SELECT id,entity_id AS customer_id,created_at,json_extract(${parsed},'$.outage_phase') phase,
 json_extract(${parsed},'$.outage_channel') channel,json_extract(${parsed},'$.status') status
 FROM system_logs WHERE category='sms' AND json_extract(${parsed},'$.outage_incident')=? AND json_extract(${parsed},'$.outage_tenant')=?
 ORDER BY id DESC LIMIT 401`).bind(incident,s.tenant).all<{id:number;customer_id:number;created_at:string;phase:string;channel:string;status:string}>()).results;
 return {success:true,rows:rows.slice(0,400),truncated:rows.length>400};
}
