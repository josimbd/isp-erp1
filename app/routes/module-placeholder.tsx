import {OutageNoticePanel} from "../components/OutageNoticePanel";
import {useStaffListRefresh} from "../components/use-staff-list-refresh";
import {RestoreSectionDefaults} from "../components/RestoreSectionDefaults";
import "../styles/settings-workspace.css";
import {useLocalSettingsControls} from "../components/StudioWorkspace";
import {InventoryDeviceForm} from "../components/DeviceForm";
import {hardwareAccess} from "../lib/hardware-permissions.server";
import {hardwareAllowed,deviceRight} from "../lib/hardware-permissions";
import { isSmsModuleEnabled, SMS_MODULE_SETTING, smsVaultLiveAllowed, smsVaultLiveLocked, renderSmsTemplate, SMS_GATEWAY_PRESETS, SMS_BD_RELAY_LABELS, smsCatalogRelay, type SmsGatewayProvider, SMS_EVENT_TEMPLATES, type SmsEventTemplate, type SmsTemplateSetting, readSmsTemplateLibrary, SMS_VARIABLE_CHIPS, SMS_PROVIDER_HINTS, SMS_PENDING_NATIVE_CONTRACT, SMS_SERVICE_LABELS, type SmsService, type SmsGatewayControls, smsMessagingProvider, previewSmsBody, countSmsMessage, type SmsLibraryTemplate } from "../lib/sms";
import { readSmsGatewayCatalog, type SmsVaultContext } from "../lib/sms-vault.server";
import {CollectionPresetField,RouterCollectionSettings} from "../components/RouterCollectionSettings";
import { NetworkLocationFields, type NetworkLocationOptions } from "../components/NetworkLocationFields";
import {MikrotikWorkspace,WorkspaceDialog,RouterAccountingForm,type RouterFormTarget} from "../components/MikrotikWorkspace";
import {RouterFailoverSettings} from "../components/RouterFailoverSettings";
import { useUiLanguage } from "../lib/use-ui-language";
import MikrotikPppoeAgentSetup from "../components/MikrotikPppoeAgentSetup";
import MikrotikOneLineInstaller from "../components/MikrotikOneLineInstaller";
import type {FrozenV7PreviewData,FrozenV7PreviewEnv} from "../lib/mikrotik-v7-preview.server";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import {tenantSettingsAdmin} from "../lib/master-settings-access.server";
import { useEffect, useRef, useState } from "react";
import { Form, redirect, useLoaderData, useParams, useRevalidator } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";

type RouterRow = { can_edit?:boolean;id: number; name: string; host: string; port: number; username: string; protocol_version: string; timeout_seconds: number; routeros_version: string | null; board_name: string | null; last_test_at: string | null; last_test_status: string; last_test_message: string | null; api_ssl_configured?:number; telemetry_router_id:number|null; telemetry_last_seen_at:string|null; telemetry_online:number; connection_mode?:string; router_agent_last_seen_at?:string|null; router_agent_version?:string|null; router_agent_online?:number; ui_hidden?:number; is_active: number; branch_id:number|null; pop_id:number|null; branch_name?:string|null; pop_name?:string|null };
type DeviceScope=NetworkLocationOptions;
type InventoryDevice={can_edit?:boolean;id:number;device_type:string;name:string;vendor:string|null;model:string|null;management_host:string|null;management_port:number|null;pon_port_count:number;last_seen?:string|null;serial_number:string|null;branch_name:string|null;pop_name:string|null;status:string;branch_id:number|null;pop_id:number|null;notes?:string|null};

function UniversalOltPowerParser({devices,canManage}:{devices:InventoryDevice[];canManage:boolean}){
  const {t}=useUiLanguage();
 const [olt,setOlt]=useState(""),[notice,setNotice]=useState("");
 const [raw,setRaw]=useState(""),[rows,setRows]=useState<Array<{mac_address:string|null;rx_power_dbm:number;status:string;source_line:number;context:string}>>([]),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const parse=async(apply=false)=>{setBusy(true);setError("");setNotice("");try{const r=await fetch("/api/universal-olt?action=parse_olt_power",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify({raw_output:raw,apply,olt_device_id:olt})});const j=await r.json() as {success:boolean;error?:string;readings:typeof rows;updated:number;count:number};if(!r.ok||!j.success)throw new Error(j.error||"Could not parse optical power output");setRows(j.readings||[]);setNotice(apply?"Updated ONU readings · "+j.updated:"Matched readings · "+j.count);}catch(e){setError(e instanceof Error?e.message:"Parse failed");}finally{setBusy(false);}};
 return <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18,display:"grid",gap:10}}><h2 style={{fontSize:17,margin:0,color:"#18364d"}}>{t("Universal OLT Optical Power Parser")}</h2><p style={{fontSize:12,color:"#64748b",margin:0}}>{t("Paste OLT output with a MAC and receive power. Preview the readings, then select their source OLT to save matching ONUs.")}</p><textarea value={raw} onChange={e=>{setRaw(e.target.value);setRows([]);setNotice("");}} rows={5} maxLength={200000} placeholder={t("Paste VSOL / BDCOM / C-Data / Huawei / ZTE / FiberHome / Cisco output")} style={{width:"100%",boxSizing:"border-box",border:"1px solid #cbd5e1",borderRadius:8,padding:10,fontFamily:"monospace",fontSize:12}}/><div style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap"}}><button type="button" disabled={busy||!raw.trim()} onClick={()=>void parse()} style={{padding:"9px 14px",border:0,borderRadius:8,background:"#155e75",color:"white",fontWeight:700}}>{busy?t("Parsing…"):t("Parse optical power")}</button><span style={{fontSize:12,color:"#64748b"}}>{t("Below −27 dBm: High Loss · −30 dBm or lower: Fiber LOS")}</span>{canManage&&rows.length>0&&<><label>{t("Source OLT")} <select value={olt} onChange={e=>setOlt(e.target.value)}><option value="">{t("Select an OLT")}</option>{devices.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label><button type="button" disabled={!olt||busy||rows.length>100} onClick={()=>void parse(true)}>{t("Save matching readings")}</button></>}{notice&&<span role="status">{notice}</span>}{error&&<span role="alert" style={{color:"#b42318",fontSize:12}}>{error}</span>}</div>{rows.length>0&&<div style={{maxHeight:260,overflow:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:12}}><thead><tr><th style={{textAlign:"left",padding:7}}>MAC</th><th style={{textAlign:"left",padding:7}}>RX dBm</th><th style={{textAlign:"left",padding:7}}>{t("State")}</th><th style={{textAlign:"left",padding:7}}>{t("Source")}</th></tr></thead><tbody>{rows.map((row,i)=><tr key={`${row.source_line}-${i}`} style={{background:row.status==="fiber_los"?"#fee2e2":row.status==="high_loss_warning"?"#fef3c7":"#f0fdf4"}}><td style={{padding:7}}>{row.mac_address||"—"}</td><td style={{padding:7}}>{row.rx_power_dbm.toFixed(2)}</td><td style={{padding:7,fontWeight:700}}>{row.status==="fiber_los"?t("Fiber LOS"):row.status==="high_loss_warning"?t("High Loss Warning"):t("Online")}</td><td style={{padding:7}}>{t("Line")} {row.source_line}</td></tr>)}</tbody></table></div>}</section>;
}


type SmsUiEnv=AuthEnv & {SMS_VAULT_ROOT_KEY?:string;SMS_APPROVED_ENDPOINTS_JSON?:string;SMS_VAULT_LIVE_ENABLED?:string};
function smsUiContext(env:SmsUiEnv):SmsVaultContext|null{
 if(env.PAYMENT_POLICY_MODE!=="owner_standalone"||env.PAYMENT_POLICY_TENANT_ID||env.PAYMENT_POLICY_DB||!/^[a-f0-9]{64}$/i.test(env.SMS_VAULT_ROOT_KEY||""))return null;
 try{
  const raw:unknown=JSON.parse(env.SMS_APPROVED_ENDPOINTS_JSON||"{}");
  if(!raw||typeof raw!=="object"||Array.isArray(raw))return null;
  const approvedEndpoints:Partial<Record<SmsGatewayProvider,string>>={};
  for(const key of Object.keys(SMS_GATEWAY_PRESETS) as SmsGatewayProvider[]){
   const v=(raw as Record<string,unknown>)[key];if(typeof v==="string")approvedEndpoints[key]=v;
  }
  return {db:env.DB,tenantId:"owner_standalone",rootSecret:env.SMS_VAULT_ROOT_KEY!,approvedEndpoints};
 }catch{return null;}
}

export async function loader({ context, params, request }: LoaderFunctionArgs) {
 const env=context.cloudflare.env as AuthEnv,db=env.DB;
 const session=await getStaffSession(env,request);
 if(!session)throw new Response("Unauthorized",{status:401});
 const isAdmin=session.role==="admin"||session.role==="super_admin";
 if(params.module==="settings"||params.module==="sms"){
 const enabled=await isSmsModuleEnabled(db),canManageSms=isAdmin&&hasPermission(session,"roles.manage")&&await tenantSettingsAdmin(env,session);
 if(params.module==="sms"&&!canManageSms)throw new Response("Forbidden",{status:403});
 const ctx=params.module==="sms"?smsUiContext(env as SmsUiEnv):null;
 const smsProviders=ctx?await readSmsGatewayCatalog(ctx):[];
 const ownerSms=params.module==="sms"&&(env as SmsUiEnv).PAYMENT_POLICY_MODE==="owner_standalone"&&!(env as SmsUiEnv).PAYMENT_POLICY_TENANT_ID&&!(env as SmsUiEnv).PAYMENT_POLICY_DB;
 const smsTemplates=ownerSms?await readSmsTemplateLibrary(db):[];
 const smsPops=ownerSms&&hasPermission(session,"customers.view")?(await db.prepare("SELECT id,name FROM pops WHERE archived_at IS NULL ORDER BY name").all<{id:number;name:string}>()).results:[];
 const outageNotice=ownerSms&&enabled&&canManageSms?await import("../lib/outage-notice.server").then(m=>m.noticeControl(env,session)):null;
 return {routers:[] as RouterRow[],outageNotice,smsModuleEnabled:enabled,canManageSms,smsProviders,smsTemplates,smsPops,smsVaultAvailable:Boolean(ctx),smsLiveEnabled:Boolean(ctx&&await smsVaultLiveAllowed(db,(env as SmsUiEnv).SMS_VAULT_LIVE_ENABLED)),smsLiveGateLocked:smsVaultLiveLocked((env as SmsUiEnv).SMS_VAULT_LIVE_ENABLED)};
 }
 if(params.module==="mikrotik"||params.module==="olts"||params.module==="switches"){
  const access=await hardwareAccess(db,session);
  const mikrotikTenant=params.module==="mikrotik"?await import("../lib/mikrotik-workspace.server").then(m=>m.tenantForWorkspace(env)):null;
  const isAdmin=access.head,deviceType=params.module==="mikrotik"?"mikrotik":params.module==="olts"?"olt":"switch";
  if(!hardwareAllowed(access,deviceRight(deviceType,"view")!)||(!isAdmin&&!hasPermission(session,"network."+deviceType+".view")))throw new Response("Hardware view permission required",{status:403});
  const canAdd=hardwareAllowed(access,deviceRight(deviceType,"add")!);
  const canEdit=hardwareAllowed(access,deviceRight(deviceType,"edit")!);
  // Scoped data read errors must not masquerade as an empty inventory or
  // grant write access while Branch/POP scope information is unavailable.
  const [branchRead,popRead]=await Promise.allSettled([
   Promise.resolve().then(()=>db.prepare("SELECT id,name,branch_code,?1 AS can_unassign,CASE WHEN ?1=1 OR EXISTS(SELECT 1 FROM enterprise_staff_scopes s WHERE s.staff_id=?2 AND s.branch_id=b.id AND s.pop_id IS NULL) THEN 1 ELSE 0 END AS whole_branch FROM branches b WHERE status='active' AND (?1=1 OR EXISTS(SELECT 1 FROM enterprise_staff_scopes sc WHERE sc.staff_id=?2 AND sc.branch_id=b.id)) ORDER BY name").bind(isAdmin?1:0,session.staffId).all()),
   Promise.resolve().then(()=>db.prepare("SELECT id,name,branch_id FROM pops p WHERE status='active' AND (?=1 OR EXISTS(SELECT 1 FROM enterprise_staff_scopes sc WHERE sc.staff_id=? AND sc.branch_id IS p.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=p.id))) ORDER BY name").bind(isAdmin?1:0,session.staffId).all())
  ]);
  const scopeLoadError=branchRead.status==="rejected"||popRead.status==="rejected";
  if(scopeLoadError)console.error("Scoped network inventory Branch/POP lookup unavailable",{module:params.module,branches:branchRead.status,pops:popRead.status});
  const branches=branchRead.status==="fulfilled"?branchRead.value:{results:[]};
  const pops=popRead.status==="fulfilled"?popRead.value:{results:[]};
  if(params.module==="mikrotik"){
   try{const result=await db.prepare("SELECT COALESCE((SELECT is_hidden FROM erp_mikrotik_router_visibility v WHERE v.router_id=r.id),0) AS ui_hidden,r.id,r.name,r.host,r.port,r.username,r.protocol_version,r.timeout_seconds,r.routeros_version,r.board_name,r.last_test_at,r.last_test_status,r.last_test_message,CASE WHEN r.port BETWEEN 1 AND 65535 AND length(trim(r.host))>0 AND lower(r.host) NOT LIKE '%.invalid' THEN 1 ELSE 0 END AS api_ssl_configured,r.is_active,r.branch_id,r.pop_id,b.name AS branch_name,p.name AS pop_name,r.connection_mode,rt.last_seen_at AS router_agent_last_seen_at,rt.agent_version AS router_agent_version,CASE WHEN rt.is_active=1 AND rt.last_seen_at>=datetime('now','-120 seconds') THEN 1 ELSE 0 END AS router_agent_online,ir.id AS telemetry_router_id,COALESCE(ic.last_seen_at,ir.last_seen_at) AS telemetry_last_seen_at,CASE WHEN COALESCE(ic.last_seen_at,ir.last_seen_at)>=datetime('now','-120 seconds') THEN 1 ELSE 0 END AS telemetry_online FROM erp_mikrotik_routers r LEFT JOIN branches b ON b.id=r.branch_id LEFT JOIN pops p ON p.id=r.pop_id LEFT JOIN mikrotik_router_agent_tokens rt ON rt.router_id=r.id LEFT JOIN network_ingest_routers ir ON ir.id=(SELECT n.id FROM network_ingest_routers n WHERE n.mikrotik_router_id=r.id AND n.is_active=1 ORDER BY n.last_seen_at DESC,n.id LIMIT 1) LEFT JOIN network_ingest_credentials ic ON ic.router_id=ir.id WHERE NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>?) AND (?=1 OR EXISTS(SELECT 1 FROM enterprise_staff_scopes sc WHERE sc.staff_id=? AND sc.branch_id IS r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id))) ORDER BY r.name").bind(mikrotikTenant,isAdmin?1:0,session.staffId).all<RouterRow>();const previewEnv=env as FrozenV7PreviewEnv;const frozenV7=!scopeLoadError&&isAdmin&&hasPermission(session,"network.mikrotik.manage")&&previewEnv.ERP_FROZEN_V7_PREVIEW_MODE==="review-only"?await import("../lib/mikrotik-v7-preview.server").then(m=>m.readFrozenV7Preview(previewEnv,session)).catch(()=>null):null;return {canAdd,routers:result.results.filter(r=>hardwareAllowed(access,"mikrotik.view",r.branch_id,r.pop_id)).map(r=>({...r,can_edit:hardwareAllowed(access,"mikrotik.edit",r.branch_id,r.pop_id)})),frozenV7,canEditTelemetry:isAdmin&&hasPermission(session,"network.mikrotik.manage"),routerLoadError:scopeLoadError,branches:branches.results||[],pops:pops.results||[],canManage:!scopeLoadError&&(canAdd||canEdit)&&(isAdmin||hasPermission(session,"network.mikrotik.manage"))};}
   catch{return {routers:[] as RouterRow[],routerLoadError:true,branches:branches.results||[],pops:pops.results||[],canManage:false};}
  }
  const allowedTypes=["olt","switch"].filter(type=>isAdmin||hasPermission(session,type==="olt"?"network.olt.view":"network.switch.view"));
  let devices:InventoryDevice[]=[];let deviceLoadError=false;
  try{
   const result=await db.prepare("SELECT d.id,d.device_type,d.name,d.vendor,d.model,d.management_host,d.management_port,d.pon_port_count,d.branch_id,d.pop_id,d.serial_number,d.notes,d.last_seen,CASE WHEN lower(d.status) IN ('online','offline') AND (d.last_seen IS NULL OR d.last_seen<datetime('now','-5 minutes')) THEN 'unknown' ELSE d.status END AS status,b.name AS branch_name,p.name AS pop_name FROM network_devices d LEFT JOIN branches b ON b.id=d.branch_id LEFT JOIN pops p ON p.id=d.pop_id WHERE lower(coalesce(d.status,''))!='archived' AND (?=1 OR EXISTS(SELECT 1 FROM enterprise_staff_scopes sc WHERE sc.staff_id=? AND sc.branch_id IS d.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=d.pop_id))) ORDER BY d.device_type,d.name").bind(isAdmin?1:0,session.staffId).all<InventoryDevice>();
   devices=(result.results||[]).filter(d=>hardwareAllowed(access,deviceRight(deviceType,"view")!,d.branch_id,d.pop_id)&&allowedTypes.includes(d.device_type) && (params.module==="switches"?d.device_type==="switch":d.device_type==="olt")).map(d=>({...d,can_edit:hardwareAllowed(access,deviceRight(deviceType,"edit")!,d.branch_id,d.pop_id)}));
  }catch(error){
   deviceLoadError=true;
   console.error("Scoped OLT/Switch inventory unavailable",{module:params.module,error:error instanceof Error?error.message:"Database read failed"});
  }
  const loadError=scopeLoadError||deviceLoadError;
  // Show the problem instead of implying no registered devices. Any failed
  // scoped read disables editing/deleting until a successful fresh page load.
  return {canAdd,canOptical:hardwareAllowed(access,"olt.optical"),devices,branches:branches.results||[],pops:pops.results||[],allowedTypes,loadError,
   manageTypes:loadError?[]:["olt","switch"].filter(type=>(params.module==="switches"?type==="switch":type==="olt")&&(isAdmin||hasPermission(session,type==="olt"?"network.olt.manage":"network.switch.manage")))};
 }
 return {routers:[] as RouterRow[]};
}

export async function action({context,params,request}:ActionFunctionArgs){
 if((params.module!=="sms"&&params.module!=="settings")||request.method!=="POST")return new Response("Method not allowed",{status:405});
 if(!isSameOrigin(request))return new Response("Forbidden",{status:403});
 const env=context.cloudflare.env as AuthEnv;
 const actor=await getStaffSession(env,request);
 if(!actor)return new Response("Unauthorized",{status:401});
 if(!(actor.role==="admin"||actor.role==="super_admin")||!hasPermission(actor,"roles.manage")||!await tenantSettingsAdmin(env,actor))return new Response("Forbidden",{status:403});
 const form=await request.formData();
 if(form.get("intent")==="save_sms_event"){
  if(params.module!=="sms"||(env as SmsUiEnv).PAYMENT_POLICY_MODE!=="owner_standalone"||(env as SmsUiEnv).PAYMENT_POLICY_TENANT_ID||(env as SmsUiEnv).PAYMENT_POLICY_DB)return new Response("Forbidden",{status:403});
  const event=String(form.get("event")||"") as SmsEventTemplate,language=form.get("language"),bn=String(form.get("bn")||""),en=String(form.get("en")||"");
  if(!SMS_EVENT_TEMPLATES.includes(event)||!(language==="bn"||language==="en")||bn.length>640||en.length>640)return new Response("Invalid template",{status:400});
  const enabled=form.get("enabled")==="1";
  if(enabled&&(!bn.trim()||!en.trim()))return new Response("Both templates are required",{status:400});
  const setting:SmsTemplateSetting={enabled,language,bn,en};
  await env.DB.batch([
   env.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind("sms_event_template:"+event,JSON.stringify(setting)),
   env.DB.prepare("INSERT INTO system_logs(level,category,message,staff_id) VALUES('info','sms-settings',?,?)").bind(JSON.stringify({action:"event_template_saved",event,enabled}),actor.staffId)
  ]);
  return redirect("/modules/sms",303);
 }
 if(form.get("intent")==="save_sms_vault")return new Response("Use the authenticated SMS profile-save endpoint.",{status:409});
 const value=form.get("sms_module_enabled");
 if(form.get("intent")!=="update_sms_switch"||(value!=="0"&&value!=="1"))return new Response("Invalid switch",{status:400});
 // The switch and its explicit administrative audit entry commit together.
 await env.DB.batch([
  env.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(SMS_MODULE_SETTING,value),
  env.DB.prepare("INSERT INTO system_logs(level,category,message,staff_id) VALUES('info','sms-settings',?,?)").bind(JSON.stringify({action:"sms_master_switch",status:value==="1"?"enabled":"disabled"}),actor.staffId)
 ]);
 return redirect("/modules/sms",303);
}

const modules:Record<string,{title:string;description:string;status:string}>={
 invoices:{title:"Invoices",description:"Customer invoice listing, generation and due tracking.",status:"Billing module not yet enabled"},
 payments:{title:"Payments",description:"Payment records, gateway verification and reconciliation.",status:"Payment confirmation remains disabled until gateway verification is implemented"},
 packages:{title:"Packages",description:"Internet packages, speed profiles and pricing.",status:"Package management page is planned"},
 mikrotik:{title:"MikroTik Routers",description:"RouterOS API connection, PPPoE clients, and usage accounting.",status:"Configure a public API-SSL endpoint to begin."},
 olts:{title:"OLT Management",description:"ZTE, Huawei, VSOL and other OLT inventory and PON management.",status:"OLT inventory page is planned"},
 onus:{title:"ONU / Splitters",description:"ONU assignment, splitter ports and optical signal information.",status:"Use Network Diagram for existing PON/customer mappings"},
 bandwidth:{title:"Bandwidth",description:"Per-customer usage, sessions and traffic reports.",status:"Live collection is not connected"},
 radius:{title:"RADIUS / PPPoE",description:"RADIUS accounting and session records.",status:"Use MikroTik User Manager on a compatible router; no separate database required"},
 tickets:{title:"Support Tickets",description:"Customer complaints, assignment and resolution.",status:"Support management page is planned"},
 sms:{title:"SMS & Alerts",description:"Bulk SMS, device alerts and payment reminders.",status:"Sending is disabled until provider and spending controls are configured"},
 "ai-kormi":{title:"Jos AI",description:"Super Admin-directed ERP assistant; staff receive permission-scoped usage guidance.",status:"Open Jos AI Assistant from the main menu. Live AI requires the OPENAI_API_KEY Worker Secret."},
 staff:{title:"Staff & HRM",description:"Staff, attendance, leave and payroll.",status:"HRM page is planned"},
 inventory:{title:"Inventory",description:"OLT, ONU, router, cable and stock management.",status:"Inventory page is planned"},
 reports:{title:"Reports",description:"Operational, billing, network and usage reports.",status:"Reports page is planned"},
 settings:{title:"Settings",description:"Company, system and integration settings.",status:"Settings controls are not yet implemented"},
 backup:{title:"Backup & Audit",description:"Backup verification, audit trail and retention controls.",status:"Backup workflow needs configuration"},
 configuration:{title:"Configuration",description:"ISP company, service and operational configuration.",status:"Configuration controls are not yet implemented"},
 vas:{title:"VAS",description:"Value-added services and optional customer services.",status:"VAS module is planned"},
 billing:{title:"Billing",description:"Customer billing cycles, invoices and due tracking.",status:"Billing workflows are not yet enabled"},
 "hr-payroll":{title:"HR & Payroll",description:"Employee records, attendance and payroll.",status:"HR and payroll workflows are planned"},
 leave:{title:"Leave Management",description:"Staff leave requests, approvals and balances.",status:"Leave workflow is planned"},
 pop:{title:"POP",description:"Point of Presence locations and equipment mapping.",status:"POP inventory workflow is planned"},
 events:{title:"Events & Holidays",description:"Company events and holiday calendar.",status:"Calendar workflow is planned"},
 tasks:{title:"Task Management",description:"Assign and track operational tasks.",status:"Task workflow is planned"},
 "bandwidth-buy":{title:"Bandwidth Buy",description:"Upstream bandwidth purchase and provider records.",status:"Upstream purchasing workflow is planned"},
 "bandwidth-sale":{title:"Bandwidth Sale",description:"Bandwidth allocation and sales tracking.",status:"Bandwidth sales workflow is planned"},
 purchase:{title:"Purchase",description:"Purchase orders and supplier records.",status:"Purchase workflow is planned"},
 assets:{title:"Assets",description:"Company assets and assignment tracking.",status:"Asset register is planned"},
 "sales-service":{title:"Sales & Service",description:"Sales pipeline and service orders.",status:"Sales and service workflow is planned"},
 income:{title:"Income",description:"Income entries and collection records.",status:"Income workflow is planned"},
 expense:{title:"Expense",description:"Operating expenses and approvals.",status:"Expense workflow is planned"},
 "daily-account":{title:"Daily Account",description:"Daily account transactions and summaries.",status:"Daily account workflow is planned"},
 accounting:{title:"Accounting",description:"Ledger, chart of accounts and financial reconciliation.",status:"Accounting workflow is planned"},
 affiliation:{title:"Affiliation",description:"Referral and partner affiliation records.",status:"Affiliation workflow is planned"},
 tutorials:{title:"Tutorials",description:"Guides for using JupiterBD ISP ERP.",status:"Tutorial content is planned"},
 release:{title:"Release Notes",description:"Application version and release history.",status:"Release history is planned"},
};

function MikroTikPage({ canAdd,routers, canEditTelemetry, routerLoadError, branches, pops, canManage: serverCanManage, frozenV7 }: { canAdd:boolean;routers: RouterRow[]; canEditTelemetry:boolean; routerLoadError: boolean; branches:any[]; pops:any[]; canManage:boolean; frozenV7?:FrozenV7PreviewData|null }) {
  const { t } = useUiLanguage();
  // Do not render cached routers after the live list API explicitly denies access.
  const [routerAccessDenied,setRouterAccessDenied]=useState(false);
  const canManage=serverCanManage&&!routerAccessDenied;
  const [routerRows,setRouterRows]=useState<{source:RouterRow[];rows:RouterRow[]}>({source:routers,rows:routers});
  const savedRouters=routerAccessDenied?[]:routerRows.source===routers?routerRows.rows:routers;
  const [routerView,setRouterView]=useState<"active"|"archived"|"hidden">("active");
  const [registrationTransport,setRegistrationTransport]=useState<"api-ssl"|"api"|"https-agent">("api-ssl");
  const [sslRoute,setSslRoute]=useState<"direct"|"oracle">("direct");
  const [oracleSelected,setOracleSelected]=useState("");
  const [aux,setAux]=useState<"scripts"|"registration"|"radius"|"record"|null>(null);
  const [recordForm,setRecordForm]=useState<RouterFormTarget>(null);
  // Keep explicit bookmarks to the older registration tools usable.
  useEffect(()=>{
    const sync=()=>setAux(current=>window.location.hash==="#https-router-setup"?"registration":current==="registration"?null:current);
    sync();
    window.addEventListener("hashchange",sync);
    return ()=>window.removeEventListener("hashchange",sync);
  },[]);
  const [scriptRouterId,setScriptRouterId]=useState<number|null>(null);
  const [connectionDialogOpen,setConnectionDialogOpen]=useState(false);
  const [settingsRouterId,setSettingsRouterId]=useState("");
  const [dialogEditId,setDialogEditId]=useState<number|null>(null);
  const [dialogRevision,setDialogRevision]=useState(0);
  const [inlineSettings,setInlineSettings]=useState({failover:false,collection:false});
  const connectionDialog=useRef<HTMLDialogElement>(null);
  const oracleEndpointEdited=useRef(false);
  // Keep the operator-entered custom API port rather than defaulting to 8728/8729 on selection.
  const [oracleHostDraft,setOracleHostDraft]=useState("");
  const [oraclePortDraft,setOraclePortDraft]=useState("");
  const [oracleStatus,setOracleStatus]=useState<{router_id:number;state:string;registered:boolean;host?:string;port?:number;reason?:string;verified_at?:string;transport?:"api"|"api-ssl";serial_verification?:"matched"|"not_checked"|"not_tested"}|null>(null);
  const oracleView=registrationTransport==="api"||(registrationTransport==="api-ssl"&&sslRoute==="oracle");
  useEffect(()=>{
    if(!connectionDialogOpen||!oracleView||!oracleSelected||!canManage||!canEditTelemetry||routerLoadError)return;
    let cancelled=false;const controller=new AbortController();
    async function refresh(){try{
      const response=await fetch("/api/nms",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},signal:controller.signal,body:JSON.stringify({operation:"oracle_router_status",router_id:Number(oracleSelected)})});
      const status=await response.json() as any;
      if(!cancelled){
        const current=response.ok&&status.success===true&&status.router_id===Number(oracleSelected)?status:null;
        setOracleStatus(current);
        // Restore the actual saved Oracle candidate, not an HTTPS-only inventory placeholder.
        // A background status refresh must never overwrite an operator's pending endpoint edits.
        if(!oracleEndpointEdited.current&&current?.transport===registrationTransport&&typeof current.host==="string"&&Number.isSafeInteger(current.port)&&current.port>=1&&current.port<=65535){
          setOracleHostDraft(current.host);setOraclePortDraft(String(current.port));
        }
      }
    }catch{if(!cancelled)setOracleStatus(null)}}
    void refresh();const timer=window.setInterval(()=>void refresh(),10000);
    return()=>{cancelled=true;controller.abort();window.clearInterval(timer)};
  },[connectionDialogOpen,oracleView,oracleSelected,canManage,canEditTelemetry,routerLoadError,registrationTransport]);
  const [editRouterId,setEditRouterId]=useState<number|null>(null);
  const [editName,setEditName]=useState("");
  const [editTimeout,setEditTimeout]=useState("");
  const formatBdTimestamp=(value:string|null)=>{
    if(!value)return "—";
    const raw=String(value).trim();
    const normalized=/Z$|[+-]\d{2}:\d{2}$/.test(raw)?raw:raw.replace(" ","T")+"Z";
    const date=new Date(normalized);
    if(Number.isNaN(date.getTime()))return raw;
    return new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Dhaka",day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false}).format(date);
  };
  const [pending, setPending] = useState(false);
  useEffect(()=>{
    if(connectionDialogOpen&&(!canManage||routerLoadError)){setConnectionDialogOpen(false);return;}
    const dialog=connectionDialog.current;
    if(connectionDialogOpen&&dialog&&!dialog.open){
      dialog.showModal();
      // A reopened native dialog must start at the identity fields, not the
      // previous router's saved scroll position or a focused lower control.
      const body=dialog.querySelector<HTMLElement>(".nm-dialog-body");
      dialog.querySelector<HTMLElement>(".nm-dialog-header h2")?.focus({preventScroll:true});
      if(body)body.scrollTop=0;
    }
    if(!connectionDialogOpen&&dialog?.open){
      // The hidden native dialog retains SSR/form compatibility, but never
      // keep credentials typed during a previous interaction.
      for(const password of dialog.querySelectorAll<HTMLInputElement>('input[type="password"]'))password.value="";
      dialog.close();
    }
  },[connectionDialogOpen,canManage,routerLoadError]);
  const [result, setResult] = useState<{ success?: boolean; message?: string; error?: string }>();
  const [agentTokenResult,setAgentTokenResult]=useState<{routerId:number;routerName:string;token:string;epoch:number}|null>(null);
  const [agentTokenBusy,setAgentTokenBusy]=useState<number|null>(null);
  const [agentTokenError,setAgentTokenError]=useState("");
  const agentTokenScope=JSON.stringify([canManage&&!routerLoadError,aux,scriptRouterId,savedRouters.filter(r=>r.can_edit&&r.is_active===1&&r.telemetry_router_id).map(r=>[r.id,r.telemetry_router_id]).sort((a,b)=>Number(a[0])-Number(b[0]))]);
  const agentTokenAccess=useRef({scope:agentTokenScope,epoch:0,mounted:true,allowed:false,routerId:scriptRouterId,rows:savedRouters});
  if(agentTokenAccess.current.scope!==agentTokenScope){agentTokenAccess.current.scope=agentTokenScope;agentTokenAccess.current.epoch++;}
  Object.assign(agentTokenAccess.current,{allowed:canManage&&!routerLoadError&&aux==="scripts",routerId:scriptRouterId,rows:savedRouters});
  const canStageAgent=(id:number)=>agentTokenAccess.current.mounted&&agentTokenAccess.current.allowed&&agentTokenAccess.current.routerId===id&&agentTokenAccess.current.rows.some(r=>r.id===id&&r.can_edit&&r.is_active===1&&r.telemetry_router_id);
  function clearStagedInstaller(){agentTokenAccess.current.epoch++;setAgentTokenResult(null);setAgentTokenBusy(null);setAgentTokenError("");}
  useEffect(()=>{clearStagedInstaller();},[agentTokenScope]);
  useEffect(()=>{agentTokenAccess.current.mounted=true;return()=>{agentTokenAccess.current.mounted=false;};},[]);
  // A one-time staged key must disappear immediately when the user loses
  // management scope or the server cannot verify the router inventory.
  const stagedAgentToken=canManage&&!routerLoadError&&savedRouters.some(r=>r.id===agentTokenResult?.routerId&&r.can_edit&&r.is_active===1&&r.telemetry_router_id)&&aux==="scripts"&&agentTokenResult?.epoch===agentTokenAccess.current.epoch?agentTokenResult:null;
  const refreshSequence=useRef(0);
  const reloadRouters = async () => {
    const sequence=++refreshSequence.current;
    const response = await fetch("/api/mikrotik/routers", { credentials: "same-origin", cache:"no-store", headers: { Accept: "application/json" } });
    if(response.status===401||response.status===403){
      // A revoked read scope is different from a temporary transport error.
      // Hide previously cached inventory and any staged installer immediately.
      if(sequence!==refreshSequence.current)return;
      setRouterAccessDenied(true);setRouterRows({source:routers,rows:[]});setAgentTokenResult(null);
      throw new Error("Router inventory permission changed. Refresh and sign in again if needed.");
    }
    const payload = await response.json().catch(() => ({})) as { success?: boolean; data?: RouterRow[]; error?: string };
    if (!response.ok || !payload.success) throw new Error(payload.error || "Could not refresh the router list.");
    if(sequence===refreshSequence.current)setRouterRows({source:routers,rows:Array.isArray(payload.data)?payload.data:[]});
  };
  const rotateRouterAgentToken=async(router:RouterRow)=>{
    if(!canStageAgent(router.id)||agentTokenBusy!==null)return;
    if(!Number.isSafeInteger(Number(router.telemetry_router_id))||Number(router.telemetry_router_id)<1){setAgentTokenError(t("First, link this router to its existing HTTPS telemetry registration. No token or script was changed."));return;}
    const epoch=++agentTokenAccess.current.epoch;
    const form=new FormData();form.set("router_id",String(router.id));form.set("action","rotate");
    setAgentTokenBusy(router.id);setAgentTokenResult(null);setAgentTokenError("");
    try{
      const response=await fetch("/api/mikrotik/agent/admin",{method:"POST",body:form,credentials:"same-origin",cache:"no-store",headers:{Accept:"application/json"}});
      const payload=await response.json().catch(()=>({})) as {success?:boolean;router_id?:number;token?:string;message?:string;error?:string};
      if(!response.ok||!payload.success||typeof payload.token!=="string")throw new Error(payload.error||"Router Agent token rotation could not be staged.");
      if(!/^josmt_[0-9a-f]{64}$/.test(payload.token))throw new Error("The server returned an unexpected Router Agent key format.");
      if(epoch!==agentTokenAccess.current.epoch||!canStageAgent(router.id))return;
      setAgentTokenResult({routerId:router.id,routerName:router.name,token:payload.token,epoch});
      await reloadRouters().catch(()=>{});
    }catch(error){if(epoch===agentTokenAccess.current.epoch&&canStageAgent(router.id))setAgentTokenError(error instanceof Error?error.message:"Router Agent token rotation failed.");}
    finally{if(epoch===agentTokenAccess.current.epoch&&agentTokenAccess.current.mounted)setAgentTokenBusy(null);}
  };
  useEffect(()=>{
    void reloadRouters().catch(()=>{});
    const timer=window.setInterval(()=>{void reloadRouters().catch(()=>{});},30000);
    return()=>{window.clearInterval(timer);refreshSequence.current++;};
  },[routers]);
  const saveMetadata=async(event:React.FormEvent<HTMLFormElement>)=>{
    event.preventDefault();if(!canManage||pending)return;
    const form=event.currentTarget;
    setPending(true);setResult(undefined);
    try{
      const response=await fetch("/api/mikrotik/routers",{method:"POST",body:new FormData(form),credentials:"same-origin",headers:{Accept:"application/json"}});
      const payload=await response.json().catch(()=>({})) as {success?:boolean;message?:string;error?:string};
      if(!response.ok||!payload.success)throw new Error(payload.error||"Router edit failed.");
      for(const password of form.querySelectorAll<HTMLInputElement>('input[type="password"]'))password.value="";
      await reloadRouters();setEditRouterId(null);setResult({success:true,message:payload.message||"Router information saved."});
    }catch(error){setResult({error:error instanceof Error?error.message:"Router edit failed."});}
    finally{setPending(false);}
  };
  const saveRouter = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setPending(true);
    setResult(undefined);
    try {
      const response = await fetch("/api/mikrotik/routers", { method: "POST", body: new FormData(form), credentials: "same-origin", headers: { Accept: "application/json" } });
      const payload = await response.json().catch(() => ({})) as { success?: boolean; message?: string; error?: string };
      if (!response.ok || !payload.success) throw new Error(payload.error || "Router API request failed.");
      setResult({ success: true, message: payload.message || "Router connected and saved." });
      form.reset();
      await reloadRouters();
    } catch (error) {
      setResult({ error: error instanceof Error ? error.message : "Router API request failed." });
    } finally {
      setPending(false);
    }
  };
  const changeRouterArchive = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const op=String(new FormData(event.currentTarget).get("op")||"");
    if(op==="deactivate"&&!window.confirm(t("Set this router Inactive? ERP polling, SNMP and auto-sync will stop. Customer service changes through ERP will wait until reactivated. Existing credentials, mappings and history stay saved.")))return;
    setPending(true);
    setResult(undefined);
    try {
      const response = await fetch("/api/mikrotik/routers", { method: "POST", body: new FormData(event.currentTarget), credentials: "same-origin", headers: { Accept: "application/json" } });
      const payload = await response.json().catch(() => ({})) as { success?: boolean; message?: string; error?: string };
      if (!response.ok || !payload.success) throw new Error(payload.error || "Router status change failed.");
      setResult({ success: true, message: payload.message || "Router archive status updated." });
      await reloadRouters();
    } catch (error) {
      setResult({ error: error instanceof Error ? error.message : "Router removal failed." });
    } finally {
      setPending(false);
    }
  };

  const changeRouterVisibility=async(event:React.FormEvent<HTMLFormElement>)=>{
    event.preventDefault();
    if(!canManage||pending)return;
    const data=new FormData(event.currentTarget);
    setPending(true);setResult(undefined);
    try{
      const response=await fetch("/api/mikrotik/routers",{method:"POST",body:data,credentials:"same-origin",headers:{Accept:"application/json"}});
      const payload=await response.json().catch(()=>({})) as {success?:boolean;message?:string;error?:string};
      if(!response.ok||!payload.success)throw new Error(payload.error||"Router visibility update failed.");
      await reloadRouters();setResult({success:true,message:payload.message||"Router visibility updated."});
    }catch(e){setResult({error:e instanceof Error?e.message:"Router visibility update failed."});}
    finally{setPending(false);}
  };
  const inCurrentTab=(r:RouterRow)=>routerView==="archived"?r.is_active!==1:routerView==="hidden"?(r.is_active===1&&r.ui_hidden===1):(r.is_active===1&&r.ui_hidden!==1);
  const visibleInventory=savedRouters.filter(inCurrentTab);
  const savedSettingsRouters=savedRouters.filter(r=>r.is_active===1);
  const settingsRouter=savedSettingsRouters.find(r=>String(r.id)===settingsRouterId);
  const dialogRouter=dialogEditId===null?undefined:savedSettingsRouters.find(r=>r.id===dialogEditId);
  const dialogRouterMissing=dialogEditId!==null&&!dialogRouter;
  const openSavedSettings=(kind:"failover"|"collection")=>{
    if(!settingsRouter||!canManage||routerLoadError||pending)return;
    setInlineSettings(current=>({...current,[kind]:!current[kind]}));
  };
  const oracleTransport=registrationTransport==="api"?"api":"api-ssl";
  const oracleEligible=savedRouters.filter(r=>r.is_active===1&&Number.isSafeInteger(r.telemetry_router_id)&&Number(r.telemetry_router_id)>0);
  const chooseOracleRouter=(id:string)=>{
    const selected=oracleEligible.find(router=>router.id===Number(id));
    oracleEndpointEdited.current=false;
    setOracleSelected(id);
    setOracleHostDraft(selected?.host&&!selected.host.toLowerCase().endsWith(".invalid")?selected.host:"");
    setOraclePortDraft(selected&&selected.port>0?String(selected.port):"");
    setOracleStatus(null);setResult(undefined);
  };
  const openRouterConnection=(router?:RouterRow)=>{
    if(!canManage||routerLoadError||pending)return;
    setDialogEditId(router?.id??null);setDialogRevision(n=>n+1);
    setInlineSettings({failover:false,collection:false});setEditRouterId(null);
    setSettingsRouterId(router?String(router.id):"");
    if(router){
      chooseOracleRouter(String(router.id));
      setRegistrationTransport(router.api_ssl_configured===0||router.port<=0?"api":"api-ssl");
      setSslRoute("oracle");
    }else{
      chooseOracleRouter("");setRegistrationTransport("api-ssl");setSslRoute("direct");
    }
    setConnectionDialogOpen(true);
  };
  const openRouterSettings=(router:RouterRow)=>{
    if(!canManage||routerLoadError||pending||router.is_active!==1)return;
    openRouterConnection(router);
    const hasEndpoint=router.api_ssl_configured!==0&&router.port>0&&!router.host.toLowerCase().endsWith(".invalid");
    setRegistrationTransport(hasEndpoint?"api-ssl":"https-agent");setSslRoute("direct");
    setInlineSettings({failover:true,collection:true});
  };
  const prepareOracleConfig=async(event:React.FormEvent<HTMLFormElement>)=>{
    event.preventDefault();
    if(!canManage||routerLoadError||routerAccessDenied||registrationTransport==="https-agent"||
      (registrationTransport==="api-ssl"&&sslRoute!=="oracle"))return;
    const element=event.currentTarget,form=new FormData(element);
    const action=(event.nativeEvent as SubmitEvent).submitter?.getAttribute("value")||"legacy";
    const selected=oracleEligible.find(r=>r.id===Number(form.get("router_id")));
    if(dialogEditId!==null&&selected?.id!==dialogEditId){setResult({error:"Select the same saved router."});return;}
    if(!selected?.telemetry_router_id){setResult({error:"Select an existing active linked router."});return;}
    const host=String(form.get("host")||"").trim(),port=Number(form.get("port"));
    const serial=String(form.get("serial")||"").trim(),iface=String(form.get("interface")||"").trim();
    if(!canEditTelemetry)return;
    if((action==="enroll"||action==="queue")&&serial&&!/^[A-Za-z0-9-]{3,64}$/.test(serial)){
      setResult({error:"Enter a valid RouterBOARD serial or leave it blank."});return;
    }
    const oracleSerial=serial||null;
    if(action==="enroll"){
      const tls=oracleTransport==="api-ssl",serverName=String(form.get("tls_server_name")||"").trim();
      const config={enabled:false,mode:"read-only",oracle_sync:"test",endpoint:window.location.origin+"/api/nms/agent-config",poll_interval_seconds:60,
        routers:[{enabled:false,erp_inventory_router_id:selected.id,telemetry_router_id:selected.telemetry_router_id,expected_routerboard_serial:oracleSerial,
          allowed_transport:oracleTransport,allow_pppoe_changes:false,
          ...(tls?{ca_certificate_path:"/etc/jupiterbd/certs/router-ca.pem",...(serverName?{tls_server_name:serverName}:{})}:{})}]};
      const href=URL.createObjectURL(new Blob([JSON.stringify(config,null,2)+"\n"],{type:"application/json"}));
      const anchor=document.createElement("a");anchor.href=href;anchor.download="jupiterbd-oracle-router-enrollment-"+selected.id+".json";anchor.click();
      window.setTimeout(()=>URL.revokeObjectURL(href),1000);
      setResult({success:true,message:"Disabled one-time enrollment downloaded. No endpoint, credentials or service activated."});return;
    }
    if(action==="revoke"){
      if(!window.confirm(t("Revoke only this staged Oracle test? Existing router connections remain unchanged.")))return;
      setPending(true);setResult(undefined);
      try{const response=await fetch("/api/nms",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation:"oracle_router_revoke",router_id:selected.id})});
        const payload=await response.json() as any;if(!response.ok||!payload.success)throw Error(payload.error||"Oracle revoke failed.");
        setOracleStatus(null);setResult({success:true,message:payload.message});
      }catch(e){setResult({error:e instanceof Error?e.message:"Oracle revoke failed."})}finally{setPending(false)}
      return;
    }
    if(action==="queue"){
      setPending(true);setResult(undefined);
      try{
        const response=await fetch("/api/nms",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation:"oracle_router_stage",router_id:selected.id,host,port,transport:oracleTransport,
          expected_routerboard_serial:oracleSerial,tls_server_name:oracleTransport==="api-ssl"?(String(form.get("tls_server_name")||"").trim()||null):null,username:String(form.get("username")||""),password:String(form.get("password")||""),
          read_only_confirmed:form.get("read_only_confirmed")==="on"})});
        const payload=await response.json() as any;if(!response.ok||!payload.success)throw Error(payload.error||"Oracle test request failed.");
        setOracleStatus(payload);setResult({success:true,message:payload.message});
        const password=element.querySelector<HTMLInputElement>('input[name="password"]');if(password)password.value="";
      }catch(e){setResult({error:e instanceof Error?e.message:"Oracle test request failed."})}finally{setPending(false)}
      return;
    }
    if(!host||host.length>253||/[\s/@?#]/.test(host)||
       !Number.isInteger(port)||port<1||port>65535||!/^[A-Za-z0-9-]{3,64}$/.test(serial)||!iface||iface.length>128||/[\u0000-\u001f\u007f]/.test(iface)){
      setResult({error:"Enter a router IP/DNS, port, verified RouterBOARD serial and bandwidth interface."});return;
    }
    const tls=oracleTransport==="api-ssl",serverName=String(form.get("tls_server_name")||"").trim();
    const config={enabled:false,mode:"read-only",transport:oracleTransport,tls_verify:tls,default_port:port,poll_interval_seconds:60,
      routers:[{enabled:false,erp_inventory_router_id:selected.id,telemetry_router_id:selected.telemetry_router_id,management_host:host,port,
        access_mode:"configured",alternate_management_hosts:[],
        username_env:"JUPITER_MIKROTIK_API_USER",password_env:"JUPITER_MIKROTIK_API_PASSWORD",
        ...(tls?{ca_certificate_path:"/etc/jupiterbd/certs/router-ca.pem",...(serverName?{tls_server_name:serverName}:{})}:{}),
        allow_pppoe_changes:false,read_router_health:true,read_pppoe_active:true,read_interface_traffic:true,
        expected_routerboard_serial:serial,bandwidth_interface:iface}]};
    const href=URL.createObjectURL(new Blob([JSON.stringify(config,null,2)+"\n"],{type:"application/json"}));
    const anchor=document.createElement("a");anchor.href=href;anchor.download="jupiterbd-oracle-router-"+selected.id+".json";anchor.click();
    window.setTimeout(()=>URL.revokeObjectURL(href),1000);
    setResult({success:true,message:"Disabled local configuration downloaded. No ERP record, connection, token or service was changed."});
  };
  const input: React.CSSProperties = { width:"100%",height:42,border:"1px solid #d8e0e8",borderRadius:8,padding:"0 11px",fontSize:14 };
  const label: React.CSSProperties = { display:"grid",gap:6,fontSize:13,fontWeight:600,color:"#34465a" };
  const button: React.CSSProperties = { border:0,borderRadius:8,padding:"11px 16px",background:"#1e415c",color:"#fff",fontSize:14,fontWeight:700,cursor:"pointer" };
  return <div className="nm-router-setup" style={{width:"100%",minWidth:0,display:"grid",gap:12}}>
    <MikrotikWorkspace branches={branches} pops={pops} routers={visibleInventory} recordForm={recordForm} setRecordForm={setRecordForm} canAdd={canAdd&&canManage&&!routerLoadError} canManage={canManage&&!routerLoadError} canManageSystemApi={canEditTelemetry&&!routerLoadError}
      onAdd={()=>openRouterConnection()} onEdit={id=>{const r=savedRouters.find(row=>row.id===id);if(r?.can_edit&&r.is_active===1)openRouterSettings(r)}}
      onScripts={id=>{clearStagedInstaller();setScriptRouterId(id);setAux("scripts")}}
      onRecord={id=>{setScriptRouterId(id);setAux("record")}} onRadius={id=>{setScriptRouterId(id);setAux("radius")}}
      onRefresh={reloadRouters}
      filter={<label>{t("Inventory view")} <select value={routerView} onChange={e=>setRouterView(e.target.value as typeof routerView)}><option value="active">{t("Active")}</option><option value="hidden">{t("Hidden")}</option><option value="archived">{t("Inactive")}</option></select></label>}/>
    {(routerLoadError||routerAccessDenied)&&<p role="alert">{t("Router inventory unavailable. Refresh before making changes.")}</p>}
    {result&&!connectionDialogOpen&&<p role="status">{result.error||result.message}</p>}
      {canManage&&!routerLoadError&&<dialog className="nm-router-dialog" ref={connectionDialog} aria-labelledby="mikrotik-connection-dialog-title" data-section-key="mikrotik-connection-dialog" onCancel={event=>{event.preventDefault();if(!pending)setConnectionDialogOpen(false);}} onClose={()=>{if(!connectionDialog.current?.open)setConnectionDialogOpen(false);}} >
      <header className="nm-dialog-header">
        <h2 id="mikrotik-connection-dialog-title" tabIndex={-1}>{t(dialogEditId!==null?"Router connection settings":"Add MikroTik Server")}</h2>
        <button className="nm-dialog-x" type="button" aria-label={t("Close")} disabled={pending} onClick={()=>setConnectionDialogOpen(false)}>×</button>
      </header><div className="nm-dialog-body">
      {dialogRouterMissing&&<p role="alert">{t("The selected router is no longer available. Close and refresh the router list.")}</p>}
      {dialogRouter&&<form key={"metadata-"+dialogRouter.id+":"+dialogRevision} onSubmit={saveMetadata} className="nm-router-form">
        <input type="hidden" name="op" value="edit-metadata"/><input type="hidden" name="id" value={dialogRouter.id}/>
        <fieldset className="nm-router-fieldset nm-router-identity"><legend>{t("Server & Location")}</legend>
          <div className="nm-router-fields">
            <label style={label}>{t("Server name")}<input style={input} name="name" defaultValue={dialogRouter.name} maxLength={80} required/></label>
            <label style={label}>{t("Branch / POP")}<input style={input} readOnly value={[dialogRouter.branch_name,dialogRouter.pop_name].filter(Boolean).join(" / ")||t("Main / Unassigned")}/></label>
            <label style={label}>{t("Timeout (seconds)")}<input style={input} name="timeoutSeconds" type="number" defaultValue={dialogRouter.timeout_seconds} min={5} max={30} required/></label>
          </div>
          <button type="submit" className="nm-dialog-close" disabled={pending}>{t("Save router details")}</button>
        </fieldset>
      </form>}
      {!(registrationTransport==="api-ssl"&&sslRoute==="direct")&&<fieldset className="nm-router-fieldset nm-router-protocol" data-section-key="mikrotik-registration-transport"><legend>{t("Connection & Protocol")}</legend><div className="nm-router-fields">
        <label style={label}>{t("Endpoint to configure")}<select style={input} value={registrationTransport} disabled={pending} onChange={e=>{const mode=e.target.value;if(mode==="api"||mode==="api-ssl"||mode==="https-agent"){setRegistrationTransport(mode);setResult(undefined);}}}>
          {([{value:"api",name:"RouterOS API"},{value:"api-ssl",name:"RouterOS API-SSL · TLS"},{value:"https-agent",name:"HTTPS Agent · CGNAT"}] as const).map(mode=><option key={mode.value} value={mode.value}>{t(mode.name)}</option>)}
        </select></label>
        {registrationTransport==="api-ssl"&&<label style={label}>{t("API-SSL connection path")}<select style={input} value={sslRoute} disabled={pending} onChange={e=>{setSslRoute(e.target.value==="oracle"?"oracle":"direct");setResult(undefined);}}><option value="direct">{t("Direct ERP · trusted public endpoint")}</option><option value="oracle">{t("Oracle · public DST-NAT")}</option></select></label>}
        <small className="nm-router-help">{t("Choose a supported registration mode. REST and failover priorities are configured per saved router using its connection settings.")}</small>
      </div></fieldset>}
      {registrationTransport==="api-ssl"&&sslRoute==="direct"&&<>
      {canManage&&!dialogRouterMissing&&<form key={"direct-"+dialogRevision} id="nm-direct-router-form" className="nm-router-form" method="post" action="/api/mikrotik/routers" onSubmit={dialogRouter?saveMetadata:saveRouter} style={{display:"grid",gap:10,alignItems:"end"}}>
        <input type="hidden" name="op" value={dialogRouter?"edit-api-ssl":"save-test"}/>{dialogRouter&&<input type="hidden" name="id" value={dialogRouter.id}/>}
        {!dialogRouter&&<fieldset className="nm-router-fieldset nm-router-identity"><legend>{t("Server & Location")}</legend><div className="nm-router-fields">
        <label style={label}>{t("Server name")}<input style={input} name="name" placeholder={t("e.g. Main POP")} required maxLength={80}/></label>
        <NetworkLocationFields branches={branches} pops={pops} allowUnassigned={branches.length===0||branches.some(b=>b.can_unassign===1)}/>
        </div></fieldset>}<fieldset className="nm-router-fieldset nm-router-protocol" data-section-key="mikrotik-primary-connection"><legend>{t("Primary Connection & Protocol")}</legend><div className="nm-router-fields nm-router-primary-fields">
        <label style={label}>{t("Endpoint to configure")}<select style={input} value={registrationTransport} disabled={pending} onChange={e=>{const mode=e.target.value;if(mode==="api"||mode==="api-ssl"||mode==="https-agent"){setRegistrationTransport(mode);setResult(undefined);}}}>
          {([{value:"api",name:"RouterOS API"},{value:"api-ssl",name:"RouterOS API-SSL · TLS"},{value:"https-agent",name:"HTTPS Agent · CGNAT"}] as const).map(mode=><option key={mode.value} value={mode.value}>{t(mode.name)}</option>)}
        </select></label>
        {registrationTransport==="api-ssl"&&<label style={label}>{t("API-SSL connection path")}<select style={input} value={sslRoute} disabled={pending} onChange={e=>{setSslRoute(e.target.value==="oracle"?"oracle":"direct");setResult(undefined);}}><option value="direct">{t("Direct ERP · trusted public endpoint")}</option><option value="oracle">{t("Oracle · public DST-NAT")}</option></select></label>}
        <label style={label}>{t("Public IP / DNS")}<input style={input} name="host" defaultValue={dialogRouter&&!dialogRouter.host.endsWith(".invalid")?dialogRouter.host:""} placeholder={t("Configured router hostname")} required maxLength={253}/></label>
        <label style={label}>{t("API-SSL port")}<input style={input} name="port" type="number" defaultValue={dialogRouter&&dialogRouter.port>0?dialogRouter.port:""} min={1} max={65535} required/></label>
        </div><h3 className="nm-router-auth-title">{t("Authentication & Timeout")}</h3><div className="nm-router-fields nm-router-auth-fields">
        <label style={label}>{t("API username")}<input style={input} name="username" defaultValue={dialogRouter?.username||""} autoComplete="username" required maxLength={128}/></label>
        <label style={label}>{t("API password")}<input style={input} name="password" type="password" autoComplete="new-password" required={!dialogRouter} placeholder={dialogRouter?t("Leave blank to keep existing password at same endpoint"):undefined} maxLength={256}/></label>
        {!dialogRouter&&<label style={label}>{t("Timeout (seconds)")}<input style={input} name="timeoutSeconds" type="number" defaultValue={10} min={5} max={30} required/></label>}
        </div></fieldset>
        <details className="nm-router-help"><summary>{t("Connection requirements")}</summary><p>{t("Direct ERP → RouterOS API over TLS (API-SSL). Credentials are encrypted before storage. Only a read-only system-resource check runs when you save. If only Oracle has access to the forwarded port, select Oracle instead.")}</p></details>
      </form>}
      </>}
      {registrationTransport==="https-agent"&&<p>{t("Use Router Agent in the router connection modes for HTTPS / CGNAT.")}</p>}
      {(registrationTransport==="api"||(registrationTransport==="api-ssl"&&sslRoute==="oracle"))&&<div style={{display:"grid",gap:10}}>
        <h2 style={{fontSize:17,margin:0}}>{t("Router connection")}</h2>
        <p style={{fontSize:13,margin:0,color:"#475569"}}>{t(oracleTransport==="api"?"API uses the selected port and router credentials. This protocol does not encrypt traffic. IP binding is optional and off by default.":"Use the configured IP/DNS and TCP port. Oracle verifies TLS and checks the RouterBOARD serial when provided. Optional IP binding is managed in router settings.")}</p>
        <p role="status" style={{fontSize:13,margin:0,color:"#9a6700"}}>{t("Save the router connection here. Oracle receives it automatically after the one-time ERP setup; no router-by-router Oracle installation is needed.")}</p>
        {connectionDialogOpen&&canManage&&canEditTelemetry&&!routerLoadError&&!routerAccessDenied&&oracleEligible.length>0&&(!dialogEditId||oracleEligible.some(r=>r.id===dialogEditId))?<form id="nm-oracle-router-form" className="nm-router-oracle-form" key={oracleTransport+":"+oracleSelected} onSubmit={prepareOracleConfig} data-section-key="mikrotik-oracle-probe-draft" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(210px,1fr))",gap:12,alignItems:"end"}}>
          <label style={label}>{t("Existing linked router")}<select name="router_id" style={input} required disabled={pending||dialogEditId!==null} value={oracleSelected} onChange={e=>chooseOracleRouter(e.target.value)}><option value="" disabled>{t("Select router")}</option>{oracleEligible.map(r=><option key={r.id} value={r.id}>{r.name} · #{r.id}</option>)}</select>{dialogEditId!==null&&<input type="hidden" name="router_id" value={dialogEditId}/>}</label>
          <label style={label}>{t("Router IP or DNS name")}<input name="host" style={input} value={oracleHostDraft} onChange={e=>{oracleEndpointEdited.current=true;setOracleHostDraft(e.target.value);}} required maxLength={253} /></label>
          <label style={label}>{t("Custom API port (1–65535)")}<input name="port" style={input} type="number" min={1} max={65535} value={oraclePortDraft} onChange={e=>{oracleEndpointEdited.current=true;setOraclePortDraft(e.target.value);}}  required/></label>

          <label style={label}>{t("Read-only API username")}<input name="username" style={input} autoComplete="off" maxLength={128} required/></label>
          <label style={label}>{t("Read-only API password")}<input name="password" style={input} type="password" autoComplete="new-password" maxLength={256} required/></label>
          <label style={{gridColumn:"1/-1",fontSize:13}}><input type="checkbox" name="read_only_confirmed" required/> {t("Dedicated read-only API credentials independently verified")}</label>

          <button type="submit" value="queue" hidden tabIndex={-1} aria-hidden="true" disabled={pending}>{t("Test & Save via Oracle")}</button>
          <details style={{gridColumn:"1/-1",fontSize:13}}><summary style={{cursor:"pointer"}}>{t("Advanced setup")}</summary><div style={{display:"grid",gap:8,paddingTop:10}}>
            <label style={label}>{t("RouterBOARD serial (optional)")}<input name="serial" style={input} maxLength={64}/></label>
            <label style={label}>{t("Bandwidth interface name")}<input name="interface" style={input} maxLength={128}/></label>
            {oracleTransport==="api-ssl"&&<label style={label}>{t("Certificate DNS name (optional)")}<input name="tls_server_name" style={input} maxLength={253}/></label>}
            <div style={{display:"flex",gap:10,flexWrap:"wrap"}}>
            <button type="submit" value="enroll" formNoValidate disabled={pending}>{t("Download legacy manual enrollment (disabled)")}</button>
            <button type="submit" value="legacy" formNoValidate disabled={pending}>{t("Download disabled Oracle configuration")}</button>
            <button type="submit" value="revoke" formNoValidate disabled={pending}>{t("Revoke Oracle test")}</button>
          </div></div></details>
          {oracleSelected&&<div role="status" style={{gridColumn:"1/-1",fontSize:13,border:"1px solid #d8e0e8",borderRadius:8,padding:10}}>
            {oracleStatus?.router_id===Number(oracleSelected)?<><strong>{t("Oracle test")}: {t(oracleStatus.state)}</strong>{oracleStatus.host?<> · {oracleStatus.host}:{oracleStatus.port}</>:null}{oracleStatus.reason?<> · {t(oracleStatus.reason)}</>:null}{oracleStatus.state==="passed"&&oracleStatus.serial_verification==="not_checked"&&<> · {t("Serial not checked")}</>}{oracleStatus.verified_at?<> · {formatBdTimestamp(oracleStatus.verified_at)}</>:null}<div>{t("No active monitoring or ingestion is enabled by this test.")}</div></>:t("Oracle test status unavailable / loading")}
          </div>}
        </form>:<p style={{fontSize:13}}>{t("No eligible router for Oracle configuration.")}</p>}
      </div>}
      <fieldset className="nm-router-fieldset nm-router-protocol" data-section-key="mikrotik-saved-router-settings">
        <legend>{t("Primary & failover connections")}</legend>
        <div className="nm-router-fields">
          <label style={label}>{t("Existing router for settings")}<select style={input} value={settingsRouterId} onChange={e=>{setSettingsRouterId(e.target.value);setInlineSettings({failover:false,collection:false});}} disabled={pending||dialogEditId!==null||!savedSettingsRouters.length}><option value="">{t("Select router")}</option>{savedSettingsRouters.map(r=><option key={r.id} value={r.id}>{r.name} · #{r.id}</option>)}</select></label>
          <button type="button" className="nm-dialog-close" disabled={pending||!settingsRouter} aria-expanded={inlineSettings.failover} onClick={()=>openSavedSettings("failover")}>{t("HTTPS REST / Tunnel / Agent failover")} {inlineSettings.failover?"▴":"▾"}</button>
          <small className="nm-router-help">{t("Register a new router first, or choose an existing active router. Open its saved connection priorities without changing credentials or collection.")}</small>
        </div>
        {connectionDialogOpen&&settingsRouter&&inlineSettings.failover&&<RouterFailoverSettings key={"modal-mode-"+settingsRouter.id} id={settingsRouter.id} name={settingsRouter.name} canManage={canManage} autoProbe={false} compact endpointsOnly/>}
      </fieldset>
      <fieldset className="nm-router-fieldset nm-router-protocol" data-section-key="mikrotik-discovery-settings">
        <legend>{t("Auto-discovery & connected devices")}</legend>
        {!dialogRouter&&registrationTransport==="api-ssl"&&sslRoute==="direct"&&<div className="nm-new-router-collection"><CollectionPresetField form="nm-direct-router-form"/></div>}
        <div className="nm-router-fields">
          <button type="button" className="nm-dialog-close" disabled={pending||!settingsRouter} aria-expanded={inlineSettings.collection} onClick={()=>openSavedSettings("collection")}>{t("Discovery / monitoring settings")} {inlineSettings.collection?"▴":"▾"}</button>
          <small className="nm-router-help">{t("Enable discovery, ping, traffic and monitoring in the existing collection panel. Live OLT, switch and ONU results require verified reports.")}</small>
        </div>
        {connectionDialogOpen&&settingsRouter&&inlineSettings.collection&&<RouterCollectionSettings key={"modal-collection-"+settingsRouter.id} kind="inventory" id={settingsRouter.id} name={settingsRouter.name} canManage={canManage}/>}
      </fieldset>
      </div>
      <footer className="nm-dialog-footer">
        <span role="status" className="nm-dialog-result" style={{color:result?.error?"#b42318":result?.success?"#087443":"var(--nm-form-muted)"}}>{result?.error||result?.message||(registrationTransport==="api-ssl"&&sslRoute==="direct"?t("Saving runs a read-only /system/resource/print check first."):"")}</span>
        <div className="nm-dialog-footer-actions">
          <button type="button" className="nm-dialog-close" disabled={pending} onClick={()=>setConnectionDialogOpen(false)}>{t("Close")}</button>
          {registrationTransport==="api-ssl"&&sslRoute==="direct"&&<button style={button} className="nm-dialog-save" type="submit" form="nm-direct-router-form" disabled={pending||dialogRouterMissing}>{pending?t("Testing…"):t(dialogRouter?"Test & Save Connection":"Test & Save Server")}</button>}
          {oracleView&&canEditTelemetry&&!routerAccessDenied&&oracleEligible.length>0&&(!dialogEditId||oracleEligible.some(r=>r.id===dialogEditId))&&<button type="submit" className="nm-dialog-save" form="nm-oracle-router-form" value="queue" style={button} disabled={pending}>{pending?t("Testing…"):t("Test & Save via Oracle")}</button>}
          {registrationTransport==="https-agent"&&!dialogRouterMissing&&(dialogRouter?.can_edit||(!dialogEditId&&canAdd))&&<button type="button" className="nm-dialog-save" disabled={pending} onClick={()=>{setConnectionDialogOpen(false);setRecordForm(dialogEditId??"add");}}>{t("Router connection settings")}</button>}
        </div>
      </footer></dialog>}
      {!canManage&&<p style={{fontSize:13,color:"#64748b"}}>{t("You have read-only access to MikroTik routers in your assigned Branch/POP scope.")}</p>}
    {aux==="scripts"&&canManage&&!routerLoadError&&<WorkspaceDialog title={t("1-Line MikroTik Installer")} close={()=>{setAux(null);clearStagedInstaller();}}>
      {!stagedAgentToken&&savedRouters.filter(r=>r.id===scriptRouterId&&r.can_edit&&r.is_active&&r.telemetry_router_id).map(r=><div key={r.id} data-section-key="mikrotik-generate-installer" style={{display:"grid",gap:10}}>
        <strong>{r.name}</strong>
        <p>{t("Generate once, then copy one line into the RouterOS v7 terminal.")}</p>
        <small>{t("Generating stages a new installer key. The current key stays valid until the router checks in.")}</small>
        <button type="button" className="mk-w-primary" data-menu-key="mikrotik-generate-installer" disabled={agentTokenBusy!==null} onClick={()=>void rotateRouterAgentToken(r)}>{t(agentTokenBusy!==null?"Generating…":"Generate 1-Line Installer")}</button>
      </div>)}
      {canManage&&!routerLoadError&&!routerAccessDenied&&frozenV7&&<FrozenV7ReviewPanel data={frozenV7}/>}
      {agentTokenError?<div role="alert" style={{marginTop:12,padding:11,border:"1px solid #fecaca",borderRadius:8,background:"#fff1f2",color:"#991b1b",fontSize:13}}>{agentTokenError}</div>:null}
      {stagedAgentToken?<div role="group" aria-label={t("One-time MikroTik Router Agent installer")} style={{display:"grid",gap:10,marginTop:14,padding:14,border:"1px solid var(--erp-border,#dbe5ef)",background:"var(--erp-surface-alt,#f6fafc)",color:"var(--erp-text,#203348)",borderRadius:10}}>
        <strong style={{color:"var(--erp-text,#203348)"}}>{stagedAgentToken.routerName}</strong>
        <MikrotikOneLineInstaller routerId={stagedAgentToken.routerId} token={stagedAgentToken.token}/>
        <button type="button" data-menu-key="mikrotik-hide-installer" onClick={clearStagedInstaller} style={{...button,padding:"8px 12px",background:"#64748b",justifySelf:"start"}}>{t("Hide installer")}</button>
        <small style={{color:"var(--erp-muted,#526477)"}}>{t("Hiding clears this command. Generate again if you need a new copy.")}</small>
      </div>:null}
    </WorkspaceDialog>}
    {aux==="registration"&&canEditTelemetry&&canManage&&!routerLoadError&&<WorkspaceDialog title={t("HTTPS registration")} close={()=>{setAux(null);window.history.replaceState(window.history.state,"",window.location.pathname+window.location.search);}}>
    <MikrotikPppoeAgentSetup routers={savedRouters} canManage={canManage} branches={branches} pops={pops} onRegistrationChanged={reloadRouters}/>
    </WorkspaceDialog>}
    {aux==="radius"&&canManage&&<WorkspaceDialog title={t("RADIUS Accounting")} close={()=>setAux(null)}>
       {savedRouters.filter(r=>r.id===scriptRouterId&&r.telemetry_router_id).map(r=><RouterAccountingForm key={r.id} id={r.telemetry_router_id!} name={r.name}/>)}
    </WorkspaceDialog>}
    {aux==="record"&&canManage&&<WorkspaceDialog title={t("Router record settings")} close={()=>setAux(null)}>
      {savedRouters.filter(r=>r.id===scriptRouterId&&r.can_edit).map(r=><div key={r.id}><h3>{r.name}</h3>
      <form onSubmit={changeRouterArchive}><input type="hidden" name="id" value={r.id}/><input type="hidden" name="op" value={r.is_active?"deactivate":"activate"}/><button disabled={pending}>{r.is_active?t("Set router Inactive"):t("Activate router")}</button></form>
      {!!r.is_active&&<form onSubmit={changeRouterVisibility}><input type="hidden" name="id" value={r.id}/><input type="hidden" name="op" value={r.ui_hidden?"show-list":"hide-list"}/><button disabled={pending}>{r.ui_hidden?t("Show in inventory"):t("Hide from inventory")}</button></form>}</div>)}
    </WorkspaceDialog>}
  </div>;
}


type AdminRow={id:number;name:string;email:string;phone?:string|null;is_active:number;created_at?:string};
function AdminSecuritySettings(){
  const { t } = useUiLanguage();
  const [admins,setAdmins]=useState<AdminRow[]>([]);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState("");
  const [error,setError]=useState("");
  const [form,setForm]=useState({name:"",email:"",phone:"",password:""});
  async function load(){
    setLoading(true);setError("");
    try{const response=await fetch("/api/admin-users",{credentials:"same-origin",headers:{Accept:"application/json"}});
      const data=await response.json() as {success?:boolean;admins?:AdminRow[];error?:string};
      if(!response.ok||!data.success)throw new Error(data.error||"Could not load administrator accounts.");
      setAdmins(data.admins||[]);
    }catch(e){setError(e instanceof Error?e.message:"Could not load administrator accounts.");}
    finally{setLoading(false);}
  }
  useEffect(()=>{void load();},[]);
  async function create(event:React.FormEvent<HTMLFormElement>){
    event.preventDefault();setBusy(true);setNotice("");setError("");
    try{
      const response=await fetch("/api/admin-users",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json","Accept":"application/json"},body:JSON.stringify(form)});
      const data=await response.json() as {success?:boolean;message?:string;error?:string};
      if(!response.ok||!data.success)throw new Error(data.error||"Could not create administrator.");
      setNotice(data.message||"Administrator account created.");setForm({name:"",email:"",phone:"",password:""});await load();
    }catch(e){setError(e instanceof Error?e.message:"Could not create administrator.");}
    finally{setBusy(false);}
  }
  const input:React.CSSProperties={width:"100%",height:43,boxSizing:"border-box",border:"1px solid #d8e2ea",borderRadius:9,padding:"0 12px",fontSize:14,background:"#fff"};
  const label:React.CSSProperties={display:"grid",gap:6,fontSize:12,fontWeight:700,color:"#405568"};
  return <main style={{maxWidth:1100,display:"grid",gap:16,color:"#18364d"}}>
    <header><div style={{fontSize:12,color:"#718096"}}>{t("JupiterBD ERP / Settings / Security")}</div><h1 style={{fontSize:25,margin:"7px 0"}}>{t("Admin & Security")}</h1><p style={{margin:0,color:"#64748b",fontSize:13}}>{t("Manage administrator accounts and protect privileged access.")}</p></header>
    {notice&&<div role="status" style={{padding:12,borderRadius:9,background:"#ecfdf5",color:"#047857",fontSize:13}}>{notice}</div>}
    {error&&<div role="alert" style={{padding:12,borderRadius:9,background:"#fff1f0",color:"#a33b35",fontSize:13}}>{error}</div>}
    <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:13,padding:20}}>
      <h2 style={{fontSize:18,margin:"0 0 6px"}}>{t("Create administrator account")}</h2>
      <p style={{fontSize:13,color:"#64748b",lineHeight:1.6,margin:"0 0 16px"}}>{t("Only an existing Admin or Super Admin can create another administrator account. Administrator accounts have broad ERP access; create them only for trusted personnel. The new user must sign in with the credentials you provide.")}</p>
      <form onSubmit={create} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(210px,1fr))",gap:12,alignItems:"end"}}>
        <label style={label}>{t("Full name")}<input style={input} value={form.name} onChange={e=>setForm(v=>({...v,name:e.target.value}))} required maxLength={150}/></label>
        <label style={label}>{t("Email address")}<input style={input} type="email" value={form.email} onChange={e=>setForm(v=>({...v,email:e.target.value}))} required maxLength={254}/></label>
        <label style={label}>{t("Phone (optional)")}<input style={input} value={form.phone} onChange={e=>setForm(v=>({...v,phone:e.target.value}))} maxLength={30}/></label>
        <label style={label}>{t("Temporary password")}<input style={input} type="password" autoComplete="new-password" value={form.password} onChange={e=>setForm(v=>({...v,password:e.target.value}))} required minLength={10} maxLength={256}/></label>
        <button type="submit" disabled={busy} style={{height:43,border:0,borderRadius:9,padding:"0 18px",background:"#174b64",color:"#fff",fontWeight:700,cursor:busy?"wait":"pointer"}}>{busy?"Creating…":"Create Admin"}</button>
      </form>
      <p style={{fontSize:11,color:"#8795a3",margin:"12px 0 0"}}>{t("Passwords are stored as salted PBKDF2 hashes. Plain-text passwords are not saved. Duplicate email addresses are rejected.")}</p>
    </section>
    <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:13,padding:20}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap"}}><div><h2 style={{fontSize:18,margin:"0 0 5px"}}>{t("Administrator accounts")}</h2><p style={{fontSize:12,color:"#64748b",margin:0}}>{t("Admin and Super Admin account directory")}</p></div><button onClick={()=>void load()} disabled={loading} style={{border:"1px solid #cbd5e1",background:"#fff",borderRadius:8,padding:"8px 12px",cursor:"pointer"}}>{t("Refresh")}</button></div>
      {loading?<p style={{fontSize:13,color:"#64748b"}}>{t("Loading administrator accounts…")}</p>:admins.length===0?<p style={{fontSize:13,color:"#64748b"}}>{t("No administrator accounts were returned.")}</p>:<div style={{overflowX:"auto",marginTop:14}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:13,minWidth:480}}><thead><tr>{["Administrator","Email","Phone","Status"].map(x=><th key={x} style={{textAlign:"left",padding:10,background:"#f4f7fa",borderBottom:"1px solid #e2e8f0"}}>{t(x)}</th>)}</tr></thead><tbody>{admins.map(a=><tr key={a.id}><td style={{padding:10,borderBottom:"1px solid #edf1f5"}}>{a.name}</td><td style={{padding:10,borderBottom:"1px solid #edf1f5"}}>{a.email}</td><td style={{padding:10,borderBottom:"1px solid #edf1f5"}}>{a.phone||"—"}</td><td style={{padding:10,borderBottom:"1px solid #edf1f5"}}>{a.is_active?"Active":"Inactive"}</td></tr>)}</tbody></table></div>}
    </section>
    <section style={{background:"#f7fafc",border:"1px solid #e2e8f0",borderRadius:12,padding:16,fontSize:12,color:"#526579",lineHeight:1.6}}>
      <strong>{t("Security rules")}</strong><ul style={{margin:"8px 0 0",paddingLeft:18}}><li>{t("Admin creation is enforced on the server and restricted to existing Admin / Super Admin sessions.")}</li><li>{t("Every new administrator account is recorded in the security audit log.")}</li><li>{t("Initial system bootstrap remains token-protected and cannot be repeated after the first account is created.")}</li></ul>
    </section>
  </main>;
}

type HrmDevice={vendor_label?:string|null;firmware_version?:string|null;id:number;device_name:string;vendor:string;model:string|null;serial_number:string|null;device_uid:string;branch_name:string|null;location_name:string|null;connection_mode:string;status:string;last_sync_at:string|null};
function StaffHrmPage(){
 const { t } = useUiLanguage();
 const [devices,setDevices]=useState<HrmDevice[]>([]);const [payroll,setPayroll]=useState<any[]>([]);const [attendance,setAttendance]=useState<any[]>([]);const [month,setMonth]=useState(new Date().toISOString().slice(0,7));const [notice,setNotice]=useState("");const [error,setError]=useState("");const [busy,setBusy]=useState(false);
 const [form,setForm]=useState({device_name:"",vendor:"ZKTeco",model:"",firmware_version:"",adapter_code:"",serial_number:"",device_uid:"",branch_name:"",location_name:""});
 const [selfie,setSelfie]=useState<Blob|null>(null),[selfieAt,setSelfieAt]=useState(0),[preview,setPreview]=useState(""),[cameraOpen,setCameraOpen]=useState(false);
 const videoRef=useRef<HTMLVideoElement|null>(null),streamRef=useRef<MediaStream|null>(null);
 useEffect(()=>{if(cameraOpen&&videoRef.current&&streamRef.current){videoRef.current.srcObject=streamRef.current;void videoRef.current.play().catch(()=>{});}},[cameraOpen]);
 useEffect(()=>()=>{streamRef.current?.getTracks().forEach(track=>track.stop());},[]);
 useEffect(()=>()=>{if(preview)URL.revokeObjectURL(preview);},[preview]);
 async function openSelfieCamera(){
  setError("");setNotice("");setSelfie(null);setSelfieAt(0);setPreview("");
  try{if(!navigator.mediaDevices?.getUserMedia)throw Error("Camera access is not available in this browser.");
   streamRef.current?.getTracks().forEach(track=>track.stop());
   streamRef.current=await navigator.mediaDevices.getUserMedia({video:{facingMode:"user",width:{ideal:720},height:{ideal:720}},audio:false});
   setCameraOpen(true);
  }catch(e){setCameraOpen(false);setError(e instanceof Error?e.message:"Camera permission is required for mobile attendance.");}
 }
 async function captureSelfie(){
  const video=videoRef.current;
  if(!video||!video.videoWidth||!video.videoHeight){setError("Camera is not ready. Please try again.");return;}
  const canvas=document.createElement("canvas"),ratio=Math.min(1,640/video.videoWidth);
  canvas.width=Math.round(video.videoWidth*ratio);canvas.height=Math.round(video.videoHeight*ratio);
  const ctx=canvas.getContext("2d");if(!ctx){setError("Could not capture selfie.");return;}
  ctx.drawImage(video,0,0,canvas.width,canvas.height);
  canvas.toBlob(blob=>{if(!blob||blob.size>650000||blob.size<3000){setError("Could not capture a valid selfie under 650 KB. Please retry.");return;}
    setSelfie(blob);setSelfieAt(Date.now());setPreview(URL.createObjectURL(blob));setCameraOpen(false);
    streamRef.current?.getTracks().forEach(track=>track.stop());streamRef.current=null;setError("");
  },"image/jpeg",0.75);
 }
 function closeCamera(){streamRef.current?.getTracks().forEach(track=>track.stop());streamRef.current=null;setCameraOpen(false);}

 async function load(){setError("");try{const [d,p,ar]=await Promise.all([fetch("/api/hrm/devices",{credentials:"same-origin"}),fetch("/api/hrm/payroll?month="+encodeURIComponent(month),{credentials:"same-origin"}),fetch("/api/hrm/attendance?month="+encodeURIComponent(month),{credentials:"same-origin"})]);const [dj,pj,aj]=await Promise.all([d.json(),p.json(),ar.json()]) as [any,any,any];if(d.ok&&dj.success)setDevices(dj.devices||[]);if(p.ok&&pj.success)setPayroll(pj.payroll||[]);if(ar.ok&&aj.success)setAttendance(aj.attendance||[]);if(!ar.ok&&!d.ok&&!p.ok)throw new Error(aj.error||dj.error||pj.error||"HRM access is not enabled for this account.");}catch(e){setError(e instanceof Error?e.message:"HRM data could not be loaded.");}}
 useEffect(()=>{void load();},[month]);
 async function addDevice(e:React.FormEvent<HTMLFormElement>){e.preventDefault();setBusy(true);setNotice("");setError("");try{const r=await fetch("/api/hrm/devices",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(form)});const j=await r.json() as any;if(!r.ok||!j.success)throw new Error(j.error||"Device registration failed.");setNotice(j.message);setForm({device_name:"",vendor:"ZKTeco",model:"",firmware_version:"",adapter_code:"",serial_number:"",device_uid:"",branch_name:"",location_name:""});await load();}catch(e){setError(e instanceof Error?e.message:"Device registration failed.");}finally{setBusy(false);}}
 async function punch(punch_type:"check_in"|"check_out"|"break_start"|"break_end"){
  if(!selfie||Date.now()-selfieAt>120000){setError(t("Take a new selfie before each Check-in, Lunch Out, Lunch In, and Check-out (within 2 minutes)."));return;}
  setBusy(true);setNotice("");setError("");
  if(!navigator.geolocation){setBusy(false);setError(t("GPS location is unavailable on this device."));return;}
  navigator.geolocation.getCurrentPosition(async pos=>{
   try{
    const form=new FormData();
    form.set("punch_type",punch_type);form.set("latitude",String(pos.coords.latitude));form.set("longitude",String(pos.coords.longitude));
    form.set("accuracy",String(pos.coords.accuracy));form.set("position_timestamp",String(pos.timestamp));form.set("selfie_captured_at",String(selfieAt));
    form.set("selfie",new File([selfie],"live-attendance-selfie.jpg",{type:"image/jpeg"}));
    const r=await fetch("/api/hrm/attendance",{method:"POST",credentials:"same-origin",body:form});
    const j=await r.json() as any;if(!r.ok||!j.success)throw new Error(j.error||"Attendance punch failed.");
    setNotice(j.message);setSelfie(null);setSelfieAt(0);setPreview("");
    await load();
   }catch(e){setError(e instanceof Error?e.message:"Attendance punch failed.");}finally{setBusy(false);}
  },e=>{setBusy(false);setError(e.code===1?t("Location permission must be allowed for attendance."):t("GPS location could not be determined. Turn on device location and try again."));},{enableHighAccuracy:true,maximumAge:0,timeout:15000});
 }
 async function approvePayroll(payroll_id:number){setBusy(true);setNotice("");setError("");try{const r=await fetch("/api/hrm/payroll/approve",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({payroll_id})});const j=await r.json() as any;if(!r.ok||!j.success)throw new Error(j.error||"Approval failed.");setNotice(j.message);await load();}catch(e){setError(e instanceof Error?e.message:"Approval failed.");}finally{setBusy(false);}}
 async function generate(){setBusy(true);setNotice("");setError("");try{const r=await fetch("/api/hrm/payroll",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({month})});const j=await r.json() as any;if(!r.ok||!j.success)throw new Error(j.error||"Payroll generation failed.");setNotice(j.message+" Created: "+j.created+", existing unchanged: "+j.existing);await load();}catch(e){setError(e instanceof Error?e.message:"Payroll generation failed.");}finally{setBusy(false);}}
 const input:React.CSSProperties={width:"100%",boxSizing:"border-box",padding:10,border:"1px solid #d5dee7",borderRadius:8,fontSize:13};const label:React.CSSProperties={display:"grid",gap:5,fontSize:12,fontWeight:700,color:"#405568"};
 return <main style={{maxWidth:1200,display:"grid",gap:16,color:"#18364d"}}><header><div style={{fontSize:12,color:"#718096"}}>{t("JupiterBD ERP / HRM")}</div><h1 style={{fontSize:25,margin:"7px 0"}}>{t("Staff, Attendance & Payroll")}</h1><p style={{fontSize:13,color:"#64748b",margin:0}}>{t("ZKTeco, Hikvision and mobile attendance source registration with controlled payroll draft generation.")}</p></header>
 {notice&&<p role="status" style={{padding:12,background:"#ecfdf5",color:"#047857",borderRadius:8,fontSize:13}}>{notice}</p>}{error&&<p role="alert" style={{padding:12,background:"#fff1f0",color:"#a33b35",borderRadius:8,fontSize:13}}>{error}</p>}
 <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:15,display:"flex",gap:9,alignItems:"center",flexWrap:"wrap"}}><a href="/modules/hrm-staff" style={{padding:"10px 13px",background:"#123b59",color:"#fff",borderRadius:8,fontWeight:700,fontSize:13}}>{t("Staff Directory")}</a><a href="/modules/hrm-attendance-report" style={{padding:"10px 13px",background:"#123b59",color:"#fff",borderRadius:8,fontWeight:700,fontSize:13}}>{t("Attendance Report & Payroll Rules")}</a><a href="/modules/hrm-locations" style={{padding:"10px 13px",background:"#e8f3fc",color:"#123b59",borderRadius:8,fontWeight:700,fontSize:13}}>{t("Approved Mobile Attendance Locations")}</a><a href="/modules/hrm-my-attendance" style={{padding:"10px 13px",background:"#e8f8ff",color:"#1565a3",borderRadius:8,fontWeight:700,fontSize:13}}>{t("My Mobile GPS + Selfie Attendance")}</a><a href="/modules/hrm-attendance-history" style={{padding:"10px 13px",background:"#eafaf3",color:"#116b4b",borderRadius:8,fontWeight:700,fontSize:13}}>{t("Mobile + Device Attendance History")}</a><a href="/modules/hrm-device-enrollment" style={{padding:"10px 13px",background:"#ece8fb",color:"#583080",borderRadius:8,fontWeight:700,fontSize:13}}>{t("Biometric Device Enrollment")}</a><a href="/modules/hrm-my-payslips" style={{padding:"10px 13px",background:"#e8f3fc",color:"#123b59",borderRadius:8,fontWeight:700,fontSize:13}}>{t("My Payslips")}</a><a href="/modules/hrm-payroll-payments" style={{padding:"10px 13px",background:"#f1eefb",color:"#423080",borderRadius:8,fontWeight:700,fontSize:13}}>{t("Salary Payment Ledger")}</a><a href="/modules/hrm-final-settlements" style={{padding:"10px 13px",background:"#f0f4ea",color:"#3f6025",borderRadius:8,fontWeight:700,fontSize:13}}>{t("Final Settlement")}</a></section>
  <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:16,display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap"}}><div><strong style={{fontSize:17}}>{t("Leave Management")}</strong><p style={{fontSize:12,color:"#64748b",margin:"4px 0 0"}}>{t("Apply for leave, check balances, and process HR approvals based on permissions.")}</p></div><a href="/modules/leave" style={{background:"#123b59",padding:"11px 15px",borderRadius:9,color:"#fff",fontSize:13,fontWeight:700}}>{t("Open Leave Management")}</a></section>
  <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}><h2 style={{fontSize:18,margin:"0 0 6px"}}>{t("My GPS + Selfie Attendance")}</h2><p style={{fontSize:12,color:"#64748b"}}>{t("Mobile attendance requires camera and GPS permission. Take a new selfie for each Check-in, Lunch Out, Lunch In, and Check-out; the selfie and location are stored as private HR attendance records. Net work hours and overtime exclude the lunch break. Attendance is accepted only within an HR-approved office/branch location, and duplicate punches are rejected.")}</p><div style={{display:"grid",gap:10,marginTop:12}}>
   {!cameraOpen?<button disabled={busy} onClick={()=>void openSelfieCamera()} style={{padding:"10px 15px",border:0,borderRadius:8,background:"#684397",color:"#fff",fontWeight:700,justifySelf:"start"}}>{selfie?t("Retake Fresh Selfie"):t("Open Front Camera · Take Selfie")}</button>:null}
   {cameraOpen?<div style={{display:"grid",gap:9,justifyItems:"start"}}><video ref={videoRef} playsInline muted autoPlay style={{width:"min(100%,340px)",borderRadius:10,background:"#152c40",maxHeight:340,objectFit:"contain"}}/><div style={{display:"flex",gap:8}}><button onClick={()=>void captureSelfie()} type="button" style={{padding:10,background:"#684397",border:0,borderRadius:8,color:"#fff",fontWeight:700}}>{t("Capture Selfie")}</button><button onClick={closeCamera} type="button" style={{padding:10,background:"#e9edf3",border:0,borderRadius:8,color:"#345",fontWeight:700}}>{t("Cancel Camera")}</button></div></div>:null}
   {preview?<figure style={{margin:0,display:"grid",gap:5,justifyItems:"start"}}><img src={preview} alt="Fresh attendance selfie preview" style={{maxWidth:180,maxHeight:180,objectFit:"cover",borderRadius:9,border:"1px solid #ccd8e4"}}/><figcaption style={{fontSize:12,color:"#087443"}}>{t("Selfie captured · valid for 2 minutes; submitting attendance stores it privately.")}</figcaption></figure>:null}
  </div>
  <div style={{display:"flex",gap:10,flexWrap:"wrap",margin:"12px 0"}}><button disabled={busy||!selfie||cameraOpen} onClick={()=>void punch("check_in")} style={{padding:"11px 18px",border:0,borderRadius:8,background:"#087f83",color:"#fff",fontWeight:700}}>{t("GPS Check-in")}</button><button disabled={busy||!selfie||cameraOpen} onClick={()=>void punch("check_out")} style={{padding:"11px 18px",border:0,borderRadius:8,background:"#1e415c",color:"#fff",fontWeight:700}}>{t("GPS Check-out")}</button><button disabled={busy||!selfie||cameraOpen} onClick={()=>void punch("break_start")} style={{padding:"11px 18px",border:0,borderRadius:8,background:"#ad6e1e",color:"#fff",fontWeight:700}}>{t("GPS + Selfie Lunch Out")}</button><button disabled={busy||!selfie||cameraOpen} onClick={()=>void punch("break_end")} style={{padding:"11px 18px",border:0,borderRadius:8,background:"#236b81",color:"#fff",fontWeight:700}}>{t("GPS + Selfie Lunch In")}</button></div><div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:12,minWidth:540}}><thead><tr style={{background:"#f1f5f9",textAlign:"left"}}>{["Date","Check-in","Check-out","Gross Hours","Lunch Break","Net Hours","Status"].map(x=><th key={x} style={{padding:10}}>{t(x)}</th>)}</tr></thead><tbody>{attendance.map((a:any)=><tr key={a.id} style={{borderTop:"1px solid #edf1f5"}}><td style={{padding:10}}>{a.date}</td><td style={{padding:10}}>{a.check_in||"—"}</td><td style={{padding:10}}>{a.check_out||"—"}</td><td style={{padding:10}}>{Number(a.gross_hours||0).toFixed(2)}</td><td style={{padding:10}}>{Number(a.break_minutes||0).toFixed(0)} min</td><td style={{padding:10}}>{Number(a.work_hours||0).toFixed(2)}</td><td style={{padding:10}}>{a.status}</td></tr>)}{!attendance.length&&<tr><td colSpan={7} style={{padding:16,color:"#718096"}}>{t("No attendance records this month.")}</td></tr>}</tbody></table></div><p style={{fontSize:11,color:"#718096"}}>{t("A GPS punch is not a biometric device attendance record. ZKTeco/Hikvision punches will appear as a separate source when a sync connector is configured.")}</p></section>
 <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}><h2 style={{fontSize:18,margin:"0 0 12px"}}>{t("Attendance Device Registry")}</h2><form onSubmit={addDevice} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:10,alignItems:"end"}}>
 <label style={label}>{t("Device name")}<input style={input} required value={form.device_name} onChange={e=>setForm(v=>({...v,device_name:e.target.value}))}/></label><label style={label}>{t("Vendor / Brand")}<input style={input} required list="hrm-device-vendors" placeholder={t("e.g. ZKTeco, Hikvision, Anviz, Suprema")} value={form.vendor} onChange={e=>setForm(v=>({...v,vendor:e.target.value}))}/><datalist id="hrm-device-vendors"><option value="ZKTeco"/><option value="Hikvision"/><option value="Anviz"/><option value="Suprema"/><option value="Dahua"/><option value="Realtime"/><option value="Nitgen"/><option value="eSSL"/><option value="Mobile GPS"/></datalist></label><label style={label}>{t("Model")}<input style={input} value={form.model} onChange={e=>setForm(v=>({...v,model:e.target.value}))}/></label><label style={label}>{t("Firmware Version")}<input style={input} value={form.firmware_version} onChange={e=>setForm(v=>({...v,firmware_version:e.target.value}))}/></label><label style={label}>{t("Adapter Code (optional)")}<input style={input} placeholder={t("e.g. zkteco-generic")} value={form.adapter_code} onChange={e=>setForm(v=>({...v,adapter_code:e.target.value}))}/></label><label style={label}>{t("Serial")} number<input style={input} value={form.serial_number} onChange={e=>setForm(v=>({...v,serial_number:e.target.value}))}/></label><label style={label}>{t("Unique Device ID")}<input style={input} required value={form.device_uid} onChange={e=>setForm(v=>({...v,device_uid:e.target.value}))}/></label><label style={label}>{t("Branch")}<input style={input} value={form.branch_name} onChange={e=>setForm(v=>({...v,branch_name:e.target.value}))}/></label><label style={label}>{t("Office / Location")}<input style={input} value={form.location_name} onChange={e=>setForm(v=>({...v,location_name:e.target.value}))}/></label><button disabled={busy} style={{padding:11,border:0,borderRadius:8,background:"#1e415c",color:"#fff",fontWeight:700}}>{t("Register Device")}</button></form>
 <div style={{overflowX:"auto",marginTop:16}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:12,minWidth:720}}><thead><tr style={{background:"#f1f5f9",textAlign:"left"}}>{["Device","Vendor / Model","Device ID","Branch / Location","Status","Last Sync"].map(x=><th key={x} style={{padding:10}}>{t(x)}</th>)}</tr></thead><tbody>{devices.map(d=><tr key={d.id} style={{borderTop:"1px solid #edf1f5"}}><td style={{padding:10}}>{d.device_name}</td><td style={{padding:10}}>{d.vendor_label||d.vendor} {d.model||""} {d.firmware_version?(" / FW "+d.firmware_version):""}</td><td style={{padding:10}}>{d.device_uid}</td><td style={{padding:10}}>{d.branch_name||"—"} / {d.location_name||"—"}</td><td style={{padding:10}}>{d.status}</td><td style={{padding:10}}>{d.last_sync_at||t("Not synced")}</td></tr>)}{!devices.length&&<tr><td colSpan={6} style={{padding:16,color:"#718096"}}>{t("No attendance devices registered.")}</td></tr>}</tbody></table></div>
 <p style={{fontSize:11,color:"#718096",lineHeight:1.6}}>{t("Private LAN / CGNAT devices require a secure on-premises connector that sends outbound events. Registering a device does not activate biometric sync; new vendors can be registered now; a matching adapter must be implemented, tested and enabled before live sync. Model, firmware and adapter are stored separately so future models can be added without changing the registry schema.")}</p></section>
 <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}><div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,flexWrap:"wrap"}}><div><h2 style={{fontSize:18,margin:0}}>{t("Payroll Drafts")}</h2><p style={{fontSize:12,color:"#64748b"}}>{t("Generate one pending draft per active staff member; existing rows are never overwritten.")}</p></div><div style={{display:"flex",gap:8}}><input aria-label={t("Payroll month")} type="month" value={month} onChange={e=>setMonth(e.target.value)} style={{...input,width:155}}/><button disabled={busy} onClick={()=>void generate()} style={{padding:"9px 13px",border:0,borderRadius:8,background:"#087f83",color:"#fff",fontWeight:700}}>{t("Generate Drafts")}</button></div></div>
 <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:12,minWidth:700}}><thead><tr style={{background:"#f1f5f9",textAlign:"left"}}>{["Staff","Month","Present Days","Mobile Days","Device Days","Both Sources","Absent","Overtime","Net Salary","Status"].map(x=><th key={x} style={{padding:10}}>{t(x)}</th>)}</tr></thead><tbody>{payroll.map((p:any)=><tr key={p.id} style={{borderTop:"1px solid #edf1f5"}}><td style={{padding:10}}>{p.staff_name}</td><td style={{padding:10}}>{p.month}</td><td style={{padding:10}}><strong>{p.present_days}</strong></td><td style={{padding:10}}>{p.mobile_days??0}</td><td style={{padding:10}}>{p.device_days??0}</td><td style={{padding:10}}>{p.mixed_days??0}</td><td style={{padding:10}}>{p.absent_days}</td><td style={{padding:10}}>{p.overtime_hours}</td><td style={{padding:10}}>৳{Number(p.net_salary||0).toFixed(2)}</td><td style={{padding:10}}>{p.status}{p.status==="pending"&&<button disabled={busy} onClick={()=>void approvePayroll(p.id)} style={{display:"block",marginTop:5,padding:"5px 8px",border:0,borderRadius:6,background:"#087f83",color:"#fff"}}>{t("Approve")}</button>}</td></tr>)}{!payroll.length&&<tr><td colSpan={10} style={{padding:16,color:"#718096"}}>{t("No payroll draft for this month.")}</td></tr>}</tbody></table></div><p style={{fontSize:11,color:"#718096"}}>{t("Payroll counts each employee/date once even when Mobile GPS and ZKTeco/Hikvision punches occur on the same date. Both Sources shows overlapping days; original source evidence is retained. Calculations use configured working days, overtime and explicitly recorded absent days. Payment is separate.")}</p></section></main>;
}


function NetworkDeviceInventory({canAdd,canOptical,devices,branches,pops,allowedTypes,manageTypes,deviceType,loadError}:{canAdd:boolean;canOptical:boolean;devices:InventoryDevice[];branches:any[];pops:any[];allowedTypes:string[];manageTypes:string[];deviceType:"olt"|"switch";loadError:boolean}){
 const { t } = useUiLanguage();
 // Keep optimistic API refreshes only for the same server loader snapshot.
 // A revalidation, permission change or failed read must synchronously show
 // the new loader's rows, not briefly paint stale cached inventory first.
 const [inventoryRows,setInventoryRows]=useState<{source:InventoryDevice[];rows:InventoryDevice[]}>({source:devices,rows:devices});
 const [readAccessDenied,setReadAccessDenied]=useState(false);
 const rows=readAccessDenied?[]:inventoryRows.source===devices?inventoryRows.rows:devices;
 const [pending,setPending]=useState(false),[message,setMessage]=useState("");
 const [editing,setEditing]=useState<InventoryDevice|null>(null),[adding,setAdding]=useState(false);
 const selected=editing?rows.find(d=>d.id===editing.id&&d.can_edit):null;
 const close=()=>{setEditing(null);setAdding(false)};
 const deviceLabel=deviceType==="switch"?t("Switch"):t("OLT");
 const readJson=async(r:Response)=>{
  if(r.status===401||r.status===403){
   setReadAccessDenied(true);setInventoryRows({source:devices,rows:[]});
   throw new Error("Device inventory permission changed. Refresh and sign in again if needed.");
  }
  const contentType=r.headers.get("content-type")||"";
  if(!contentType.includes("application/json"))throw new Error(`Device API returned an unexpected response (HTTP ${r.status}). Check deployment and API routing.`);
  return r.json() as Promise<{success:boolean;error?:string;message:string;data:InventoryDevice[]}>;
 };
 const reload=async()=>{const r=await fetch("/api/network/devices",{credentials:"same-origin"}),j=await readJson(r);if(!r.ok||!j.success)throw new Error(j.error||"Could not reload inventory");setInventoryRows({source:devices,rows:(j.data||[]).filter((d:InventoryDevice)=>d.device_type===deviceType&&d.status!=="archived")});};
 const remove=async(id:number)=>{if(!window.confirm(t("Remove this inventory record?")))return;const f=new FormData();f.set("op","delete");f.set("id",String(id));setPending(true);try{const r=await fetch("/api/network/devices",{method:"POST",body:f,credentials:"same-origin"}),j=await readJson(r);if(!r.ok||!j.success)throw new Error(j.error||"Delete failed");await reload();}catch(x){setMessage(x instanceof Error?x.message:"Delete failed");}finally{setPending(false);}};
 useEffect(()=>{
  if(readAccessDenied||loadError)return;
  const controller=new AbortController();
  let fetching=false;
  const refresh=async()=>{
   if(document.visibilityState!=="visible"||fetching)return;
   fetching=true;
   try{
    const response=await fetch("/api/network/devices",{credentials:"same-origin",cache:"no-store",signal:controller.signal});
    if(controller.signal.aborted)return;
    const result=await readJson(response);
    if(!controller.signal.aborted&&response.ok&&result.success)setInventoryRows({source:devices,rows:result.data.filter((d:InventoryDevice)=>d.device_type===deviceType&&d.status!=="archived")});
   }catch{}finally{fetching=false;}
  };
  const timer=setInterval(refresh,60000);
  return ()=>{controller.abort();clearInterval(timer);};
 },[devices,deviceType,readAccessDenied,loadError]);
 if(readAccessDenied)return <main role="alert" style={{maxWidth:1100,padding:18,border:"1px solid #fed7aa",borderRadius:10,color:"#92400e"}}>{t("Device inventory access changed or expired. Previously loaded devices and edit controls are hidden; refresh and sign in again if needed.")}</main>;
 return <main style={{maxWidth:1100,display:"grid",gap:16}}>
 {loadError&&<div role="alert" style={{padding:13,borderRadius:10,background:"#fff7ed",border:"1px solid #fed7aa",color:"#92400e",fontSize:13}}>{t("Network inventory or Branch/POP data is temporarily unavailable. Changes are disabled for safety; refresh to retry. No saved records were changed.")}</div>}
 <header><div style={{fontSize:12,color:"#718096"}}>{t("JupiterBD ERP / Network")}</div><h1 style={{fontSize:25,color:"#18364d",margin:"6px 0"}}>{deviceType==="switch"?t("Switch Management"):t("OLT Management")}</h1><p style={{color:"#64748b",fontSize:13}}>{t("Register physical devices and assign each device to its Branch and POP.")}</p></header>
 {deviceType==="olt"&&<section style={{background:"#f2f8fc",border:"1px solid #cde5f2",borderRadius:12,padding:14}}>
   <strong style={{display:"block",fontSize:15,color:"#18364d",marginBottom:10}}>{t("OLT Settings & Monitoring")}</strong>
   <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
    <a href="/network/olt-dashboard" style={{padding:"9px 12px",borderRadius:8,background:"#153f5b",color:"#fff",fontSize:13,fontWeight:700}}>{t("OLT Dashboard")}</a>
    <a href="/network/olt-router-discovery" style={{padding:"9px 12px",borderRadius:8,background:"#e6faf3",border:"1px solid #a9e4cc",color:"#0b6552",fontSize:13,fontWeight:700}}>{t("Router-wise Auto Discovery")}</a>
    <a href="/network" style={{padding:"9px 12px",borderRadius:8,background:"#fff",border:"1px solid #cbd5e1",color:"#153f5b",fontSize:13,fontWeight:700}}>{t("PON / ONU Topology")}</a>
    <a href="/network/traffic-graphs" style={{padding:"9px 12px",borderRadius:8,background:"#fff",border:"1px solid #cbd5e1",color:"#153f5b",fontSize:13,fontWeight:700}}>{t("OLT Traffic Graphs")}</a>
   </div>
   <p style={{fontSize:12,color:"#596e81",margin:"11px 0 0"}}>{t("OLT registration, device details and Branch / POP assignment are managed below. Vendor-specific live ONU polling must be verified before enabling it; saving a device does not start polling.")}</p>
  </section>}
 {deviceType==="olt"&&canOptical&&<UniversalOltPowerParser devices={rows} canManage={manageTypes.includes("olt")&&!loadError}/>}
 {manageTypes.includes(deviceType)&&canAdd&&!loadError&&<div>{deviceType==="olt"&&<a href="/network/olt-switch?add=olt">{t("Add SNMP OLT")}</a>} <button type="button" onClick={()=>{setEditing(null);setAdding(true)}}>{deviceType==="olt"?t("Register inventory device"):t("Add")+" "+deviceLabel}</button></div>}
 {message&&<p role="status">{message}</p>}
 {!loadError&&manageTypes.includes(deviceType)&&(selected||adding&&canAdd)&&<WorkspaceDialog title={t(selected?"Edit":"Add")+" "+deviceLabel} close={close}>
   <InventoryDeviceForm key={deviceType+"-"+(selected?.id??"new")} family={deviceType} id={selected?.id??null} details={selected??{}} close={close}
     saved={()=>{close();setMessage(t("Device saved."));void reload().catch(e=>setMessage(e instanceof Error?e.message:t("Could not reload inventory")))}}/>
 </WorkspaceDialog>}
 <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}><h2 style={{fontSize:17,margin:"0 0 12px"}}>{t("Registered Devices")} {loadError?t("(unavailable)"):`(${rows.length})`}</h2><div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}><thead><tr>{["Type","Device","Vendor / Model","Management","Branch / POP","Status","Action"].map(x=><th key={x} style={{textAlign:"left",padding:10,background:"#24465d",color:"#fff"}}>{t(x)}</th>)}</tr></thead><tbody>{rows.map(d=><tr key={d.id}><td style={{padding:10,borderBottom:"1px solid #e9edf1"}}>{d.device_type.toUpperCase()}</td><td style={{padding:10,borderBottom:"1px solid #e9edf1"}}>{deviceType==="switch"?<a href={"/network/switch/"+d.id} style={{color:"#115e89",fontWeight:800}}>{d.name}</a>:<b>{d.name}</b>}<div style={{fontSize:11,color:"#64748b"}}>{d.serial_number||t("No serial")}{deviceType==="olt"?` · ${d.pon_port_count||0} PON` : ""}</div></td><td style={{padding:10,borderBottom:"1px solid #e9edf1"}}>{[d.vendor,d.model].filter(Boolean).join(" / ")||"—"}</td><td style={{padding:10,borderBottom:"1px solid #e9edf1"}}>{d.management_host||"—"}{d.management_port?":"+d.management_port:""}</td><td style={{padding:10,borderBottom:"1px solid #e9edf1"}}>{d.branch_name||t("Main / Unassigned")}{d.pop_name?" · "+d.pop_name:""}</td><td style={{padding:10,borderBottom:"1px solid #e9edf1"}}><strong style={{color:d.status==="online"?"#087443":d.status==="offline"?"#b42318":"#64748b"}}>{d.status||t("unknown")}</strong>{d.last_seen&&<div>{t("Last seen")} · {d.last_seen} UTC</div>}{d.status!=="online"&&d.status!=="offline"?<div style={{fontSize:11,color:"#64748b"}}>{t("No recent live status")}</div>:null}</td><td style={{padding:10,borderBottom:"1px solid #e9edf1"}}>{manageTypes.includes(d.device_type)&&d.can_edit?<>{deviceType==="olt"&&<a href={"/network/olt-switch?edit=snmp&device=inventory%3A"+d.id}>{t("Edit SNMP OLT")}</a>} <button type="button" disabled={pending} onClick={()=>{setAdding(false);setEditing(d);}} style={{border:0,borderRadius:6,padding:"7px 10px",background:"#1e415c",color:"#fff",marginRight:6}}>{t(deviceType==="olt"?"Edit inventory":"Edit")}</button><button disabled={pending} onClick={()=>remove(d.id)} style={{border:0,borderRadius:6,padding:"7px 10px",background:"#b42318",color:"#fff"}}>{t("Delete (Archive)")}</button></>:<span style={{color:"#64748b"}}>{t("View only")}</span>}</td></tr>)}{!rows.length&&!loadError&&<tr><td colSpan={7} style={{padding:16,color:"#64748b"}}>{t("No")} {deviceType==="switch"?t("Switch"):"OLT"} {t("registered yet.")}</td></tr>}</tbody></table></div></section></main>;
}

function SmsServicePreview(){
 const configuring=useLocalSettingsControls();
 const [selection,setTab]=useState("SMS Gateway");
 const tab=configuring||["Individual SMS","Send SMS"].includes(selection)?selection:"Individual SMS";
 const [provider,setProvider]=useState("Khudebarta (v2.0)");
 const [message,setMessage]=useState("");
 const [recipients,setRecipients]=useState("");
 const providers=["Khudebarta (v2.0)","Khudebarta (v1.0)","SYS SMS","Automass SMS","Anbernet SMS","LSMS BD","BlastSMS","Chithi SMS","Bartabohok (v2.0)","MimSMS","DigitalSquare Bulk SMS","SMS Bangladesh","SMSNET 24 SMS","SSL Wireless","BoomCast","Mobi Reach","Smart-Lab Bulk SMS","24BulkSMSBD","SYS Solution Bulk SMS","IComBD"];
 const unicode=/[^\x00-\x7F]/.test(message),single=unicode?70:160,concat=unicode?67:153;
 const units=Array.from(message).length,segments=units===0?0:units<=single?1:Math.ceil(units/concat);
 const numbers=[...new Set(recipients.split(/[\s,;]+/).map(x=>x.trim()).filter(Boolean))];
 const valid=numbers.filter(n=>/^(?:\+?88)?01[3-9]\d{8}$/.test(n));
 const field={width:"100%",boxSizing:"border-box" as const,padding:10,border:"1px solid #cbd5e1",borderRadius:8,marginTop:5};
 return <section style={{maxWidth:1040,background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:20}}>
  <p style={{color:"#64748b",fontSize:12}}>Settings / SMS Service</p><h1>SMS Service</h1>
  <p style={{padding:12,background:"#fffbeb",border:"1px solid #fde68a",borderRadius:8}}>Configuration and sending are not enabled yet. This is a safe preview; no API keys are saved and no messages are sent.</p>
  <nav style={{display:"flex",flexWrap:"wrap",gap:8,marginBottom:18}}>{(configuring?["Individual SMS","SMS Template","SMS Group","Send SMS","SMS Gateway"]:["Individual SMS","Send SMS"]).map(name=><button key={name} type="button" onClick={()=>setTab(name)} style={{padding:"9px 12px",border:"1px solid #cbd5e1",borderRadius:8,cursor:"pointer",background:tab===name?"#dbeafe":"#f8fafc"}}>{name}</button>)}</nav>
  {tab==="SMS Gateway"?<div><h2>Gateway configuration preview</h2><label>SMS Provider<select style={field} value={provider} onChange={e=>setProvider(e.target.value)}>{providers.map(p=><option key={p}>{p}</option>)}</select></label><p>Selected: <strong>{provider}</strong> — adapter not verified. Gateway connection and credential management will be enabled only after secure backend integration.</p><div style={{display:"flex",gap:12,flexWrap:"wrap"}}>{["SMS Balance","Today's Sent","This Month Sent","This Month Failed"].map(x=><div key={x} style={{border:"1px solid #e2e8f0",borderRadius:8,padding:14,minWidth:140}}><small>{x}</small><div style={{fontSize:20}}>Not available</div></div>)}</div></div>:tab==="Individual SMS"||tab==="Send SMS"?<div><h2>{tab} — message preview</h2><label>Mobile numbers (comma or space separated)<textarea style={field} rows={2} value={recipients} onChange={e=>setRecipients(e.target.value)} placeholder="01XXXXXXXXX"/></label><label>SMS message<textarea style={field} rows={5} value={message} onChange={e=>setMessage(e.target.value)}/></label><p>Characters: {units} · SMS segments per recipient: {segments} · Unique valid recipients: {valid.length} · Invalid entries: {numbers.length-valid.length}</p><p>Estimated SMS units: {valid.length*segments}. Actual charges depend on provider tariffs and delivery rules.</p><button type="button" disabled style={{padding:10,borderRadius:8}}>Sending disabled until verified gateway setup</button></div>:<div><h2>{tab}</h2><p>Template and group editing require authenticated server-side storage, branch/POP access checks and audit logging. They are not active yet.</p></div>}
 </section>;
}




const SMS_MAPPED_PUBLIC_FIELDS=["name","requestMethod","parameterMap","headerMap","acceptanceRule","rejectionRule","allowSecretQuery","priority","balanceEndpoint","balanceMethod","balanceParameterMap","balanceHeaderMap","balanceField"];
const isCustomSmsGateway=(value:string)=>/^custom_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
function SmsMappingField({label,value,onChange,fields,t}:{label:string;value:string;onChange:(value:string)=>void;fields:string[];t:(value:string)=>string}){
 const [outgoing,setOutgoing]=useState(""),[semantic,setSemantic]=useState("");
 let entries:Record<string,string>={};let valid=true;
 if(value)try{const parsed:unknown=JSON.parse(value);if(!parsed||typeof parsed!=="object"||Array.isArray(parsed)||Object.values(parsed).some(v=>typeof v!=="string"))throw Error();entries=parsed as Record<string,string>;}catch{valid=false;}
 const add=()=>{const key=outgoing.trim();if(!valid||!/^[A-Za-z0-9_.-]{1,64}$/.test(key)||!semantic||Object.hasOwn(entries,key)||["__proto__","constructor","prototype"].includes(key))return;onChange(JSON.stringify({...entries,[key]:semantic}));setOutgoing("");setSemantic("");};
 return <fieldset className="sms-card"><legend>{t(label)}</legend>
 {Object.entries(entries).map(([key,source])=><div className="sms-title-row" key={key}><code style={{overflowWrap:"anywhere",minWidth:0}}>{key} → {source}</code><button type="button" onClick={()=>{const copy={...entries};delete copy[key];onChange(JSON.stringify(copy));}}>{t("Remove")}</button></div>)}
 <div className="sms-form-grid"><label>{t("Outgoing field name")}<input value={outgoing} onChange={e=>setOutgoing(e.target.value)} maxLength={64} autoComplete="off"/></label><label>{t("Source value")}<select value={semantic} onChange={e=>setSemantic(e.target.value)}><option value="">{t("Select")}</option>{fields.map(field=><option key={field} value={field}>{field}</option>)}</select></label><button type="button" disabled={!valid||!outgoing.trim()||!semantic||Object.hasOwn(entries,outgoing.trim())} onClick={add}>{t("Add mapping")}</button></div>
 <details><summary>{t("Advanced mapping JSON")}</summary><textarea aria-label={t(label)+" JSON"} value={value} onChange={e=>onChange(e.target.value)} maxLength={2048} rows={3} spellCheck={false}/></details>
 {!valid&&<p role="alert">{t("Mapping must be a JSON object of field names and source values.")}</p>}</fieldset>;
}
function SmsMappedProfileEditor({customGateway,configured,profile,setProfile,t}:{customGateway:boolean;configured:boolean;profile:Record<string,string>;setProfile:(update:(previous:Record<string,string>)=>Record<string,string>)=>void;t:(key:string)=>string}){
 const [credentialName,setCredentialName]=useState(""),[credentialKeys,setCredentialKeys]=useState<string[]>([]);
 const update=(key:string,value:string)=>setProfile(prev=>({...prev,[key]:value}));
 const retained=configured?t("Saved value retained"):"";
 const credentials=[...new Set([...credentialKeys,...Object.keys(profile).filter(key=>key.startsWith("credential_"))])];
 const fields=["user","password","apiKey","apiSecret","senderId","to","message","notificationId",...credentials];
 const balanceFields=fields.filter(field=>!["to","message","notificationId"].includes(field));
 return <section className="sms-card" aria-label={t("Request and response mapping")}>
 <h3>{t("Request and response mapping")}</h3><p>{t("Enter the exact provider field names. Login credentials and mapping values stay encrypted; unknown responses never count as acceptance.")}</p>
 <div className="sms-form-grid">
 {customGateway&&<><label>{t("Gateway name")}<input value={profile.name||""} placeholder={retained} onChange={e=>update("name",e.target.value)} maxLength={100}/></label><label>{t("Priority")}<input type="number" min="1" max="9999" step="1" value={profile.priority||""} placeholder={configured?retained:"100"} onChange={e=>update("priority",e.target.value)}/><small>{t("Lower number comes first; do not retry a delivery with an unknown outcome.")}</small></label></>}
 <label>{t("HTTP method")}<select value={profile.requestMethod||""} onChange={e=>update("requestMethod",e.target.value)}><option value="">{configured?retained:t("Select")}</option>{customGateway&&<option value="GET">GET</option>}<option value="POST_FORM">POST · Form</option><option value="POST_JSON">POST · JSON</option></select></label>
 {customGateway&&profile.requestMethod==="GET"&&<label className="sms-inline"><input type="checkbox" checked={profile.allowSecretQuery==="1"} onChange={e=>update("allowSecretQuery",e.target.checked?"1":"0")}/>{t("I understand GET may transmit credentials in the HTTPS query string.")}</label>}
 </div>
 {!customGateway&&<p>{t("For SMSBangladesh, use the provider-confirmed HTTPS POST body. Map user → user and password → password; confirm the other fields in the provider panel. Retained legacy API key and secret can be mapped separately.")}</p>}
 <div className="sms-form-grid"><label>{t("Additional credential name")}<input value={credentialName} maxLength={28} onChange={e=>setCredentialName(e.target.value)} autoComplete="off"/></label><button type="button" disabled={!/^[A-Za-z][A-Za-z0-9_]{0,27}$/.test(credentialName)||credentials.includes("credential_"+credentialName)} onClick={()=>{setCredentialKeys(keys=>[...keys,"credential_"+credentialName]);setCredentialName("");}}>{t("Add credential")}</button>{credentials.map(key=><label key={key}>{key}<input type="password" autoComplete="new-password" value={profile[key]||""} placeholder={retained} onChange={e=>update(key,e.target.value)}/></label>)}</div>
 <SmsMappingField key="parameters" label="Request parameters" value={profile.parameterMap||""} onChange={value=>update("parameterMap",value)} fields={fields} t={t}/>
 <SmsMappingField key="headers" label="Request headers" value={profile.headerMap||""} onChange={value=>update("headerMap",value)} fields={fields} t={t}/>
 <div className="sms-form-grid"><label>{t("Acceptance response fields")}<textarea rows={3} value={profile.acceptanceRule||""} placeholder={retained||'{"success":1}'} maxLength={2048} onChange={e=>update("acceptanceRule",e.target.value)} spellCheck={false}/></label><label>{t("Definite rejection response fields")}<textarea rows={3} value={profile.rejectionRule||""} placeholder={retained||'{"success":0}'} maxLength={2048} onChange={e=>update("rejectionRule",e.target.value)} spellCheck={false}/></label></div>
 <small>{t("Use exact JSON scalar fields only when documented or observed as a definite provider response. Conflicting or missing matches remain unknown.")}</small>
 {customGateway&&<details><summary>{t("Optional live balance API")}</summary><div className="sms-form-grid"><label>{t("Balance endpoint URL")}<input type="url" value={profile.balanceEndpoint||""} placeholder={retained} autoComplete="off" onChange={e=>update("balanceEndpoint",e.target.value)}/></label><label>{t("Balance HTTP method")}<select value={profile.balanceMethod||""} onChange={e=>update("balanceMethod",e.target.value)}><option value="">{retained||t("Select")}</option><option value="GET">GET</option><option value="POST_FORM">POST · Form</option><option value="POST_JSON">POST · JSON</option></select></label><label>{t("Balance response field")}<input value={profile.balanceField||""} placeholder={retained} onChange={e=>update("balanceField",e.target.value)} maxLength={64}/></label></div>
 <SmsMappingField key="balance-params" label="Balance request parameters" value={profile.balanceParameterMap||""} onChange={value=>update("balanceParameterMap",value)} fields={balanceFields} t={t}/><SmsMappingField key="balance-headers" label="Balance request headers" value={profile.balanceHeaderMap||""} onChange={value=>update("balanceHeaderMap",value)} fields={balanceFields} t={t}/></details>}
 {configured&&<p>{t("Blank inputs retain the saved configuration. Reveal Keys uses the existing administrator reauthentication before reading saved values.")}</p>}
 </section>;
}
/** Only sanitized diagnostic values produced by the server can be presented here.
 * Never construct request diagnostics from credential inputs or live recipient data. */
function SmsApiLogDetail({row,t}:{row:{request_preview?:unknown;response_preview?:unknown;failure_reason?:string;response_shape?:string;payment_id?:number};t:(value:string)=>string}){
 const asText=(value:unknown)=>typeof value==="string"?value.slice(0,4096):value&&typeof value==="object"?JSON.stringify(value,null,2).slice(0,4096):"";
 if(!row.request_preview&&!row.response_preview&&!row.failure_reason&&!row.response_shape&&!row.payment_id)return <span>—</span>;
 return <details><summary>{t("API details")}</summary>
 {row.payment_id&&<p>{t("Receipt number")}: {row.payment_id}</p>}
 {row.request_preview!==undefined&&<><strong>{t("Masked request")}</strong><pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",maxWidth:"24rem"}}>{asText(row.request_preview)}</pre></>}
 {row.response_preview!==undefined&&<><strong>{t("Redacted provider response")}</strong><pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",maxWidth:"24rem"}}>{asText(row.response_preview)}</pre></>}
 {row.response_shape&&<p>{t("Response shape")}: {row.response_shape}</p>}{row.failure_reason&&<p>{t("Failure reason")}: {row.failure_reason}</p>}
 </details>;
}
function SmsMessagingPanel({providers:status=[],vaultAvailable=false,liveEnabled=false,liveGateLocked=false,masterEnabled=false,templates=[],pops=[]}:{
 providers?:Array<{provider:SmsGatewayProvider;configured:boolean;approved:boolean;enabled:boolean;endpoint:string;connected:boolean;controls:SmsGatewayControls;name?:string;label?:string;priority?:number|string;balanceConfigured?:boolean}>;
 vaultAvailable?:boolean;liveEnabled?:boolean;liveGateLocked?:boolean;masterEnabled?:boolean;templates?:SmsLibraryTemplate[];pops?:Array<{id:number;name:string}>;
}={}){
 const {t}=useUiLanguage(),revalidator=useRevalidator();
 const tabs=["Gateways & API Setup","Auto-Trigger & Templates","Send Bulk / Single SMS","Live SMS API & Delivery Logs"] as const;
 const [tab,setTab]=useState<typeof tabs[number]>(tabs[0]),[provider,setProvider]=useState<SmsGatewayProvider>("khudebarta_v2");
 const [railOpen,setRailOpen]=useState(false),railToggle=useRef<HTMLButtonElement>(null);
 const [message,setMessage]=useState(""),[query,setQuery]=useState(""),[pop,setPop]=useState(""),[due,setDue]=useState(false),[custom,setCustom]=useState(false),[numbers,setNumbers]=useState(""),[consent,setConsent]=useState(false);
 const [targets,setTargets]=useState<Array<{id:number;name:string;client_code:string}>>([]),[ids,setIds]=useState<number[]>([]);
 const [password,setPassword]=useState(""),[reauth,setReauth]=useState<"reveal"|"profile-delete"|null>(null),[revealed,setRevealed]=useState<Record<string,string>|null>(null),[toggleTarget,setToggleTarget]=useState<SmsGatewayProvider|null>(null);
 const [profile,setProfile]=useState<Record<string,string>>({}),[endpoint,setEndpoint]=useState(""),[portal,setPortal]=useState(""),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false);
 const [logs,setLogs]=useState<Array<{source:string;id:number;status:string;created_at:string;provider?:string;recipient?:string;delivery_status?:string;can_refresh?:number;provider_http_status?:number;response_shape?:string;request_preview?:unknown;response_preview?:unknown;failure_reason?:string;payment_id?:number;can_retry?:boolean|number}>|null>(null),[kpi,setKpi]=useState<{today:number;monthly:number;failed:number}|null>(null);
 const [logCoverage,setLogCoverage]=useState(true);
 const [balances,setBalances]=useState<Record<string,{amount:number;unit:string;updatedAt:string;source:string}>>({}),[balance,setBalance]=useState(""),[unit,setUnit]=useState<"BDT"|"sms">("BDT");
 const [logQuery,setLogQuery]=useState(""),[logStatus,setLogStatus]=useState(""),[logSource,setLogSource]=useState(""),[from,setFrom]=useState(""),[to,setTo]=useState("");
 const [searchTemplate,setSearchTemplate]=useState(""),[draft,setDraft]=useState<SmsLibraryTemplate|null>(null);
 const editor=useRef<HTMLTextAreaElement>(null),dialog=useRef<HTMLDialogElement>(null),testDialog=useRef<HTMLDialogElement>(null);
 const [testOpen,setTestOpen]=useState(false),[testMobile,setTestMobile]=useState(""),[testMessage,setTestMessage]=useState(""),[testConsent,setTestConsent]=useState(false);
 const labels:Record<string,string>={khudebarta_v2:"Khudebarta (v2.0)",ssl_wireless:"SSL Wireless",bulksmsbd:"BulkSMSBD",greenweb:"GreenWeb",elitbuzz:"ElitBuzz",mimsms:"MimSMS",alpha_sms:"Alpha SMS",adn_digital:"ADN Digital",robi_mreach:"Robi / mReach",grameenphone:"Grameenphone",banglalink:"Banglalink",sms_bangladesh:"SMSBangladesh",bulk24_sms_bd:"24BulkSMSBD",...SMS_BD_RELAY_LABELS,custom_bd_http:"Custom BD HTTP",twilio:"Twilio",vonage:"Vonage",infobip:"Infobip",meta_whatsapp_cloud:"Meta WhatsApp Cloud",whatsapp_qr_api:"WhatsApp QR API",telegram_bot:"Telegram Bot",viber:"Viber",android_sim_gateway:"Android SIM Gateway",...Object.fromEntries(status.filter(row=>isCustomSmsGateway(row.provider)).map(row=>[row.provider,row.label||row.name||t("Custom SMS Gateway")]))};
 const customGateway=isCustomSmsGateway(provider),mappedGateway=customGateway||provider==="sms_bangladesh";
 if(customGateway&&!Object.hasOwn(labels,provider))labels[provider]=profile.name||t("New Custom SMS Gateway");
 const selected=status.find(row=>row.provider===provider),active=status.filter(row=>row.configured&&row.approved&&row.enabled&&row.controls.activeService&&row.controls.services[row.controls.activeService].enabled&&!["telegram_bot","viber"].includes(row.provider)).sort((a,b)=>(Number(a.priority)||100)-(Number(b.priority)||100)),sendable=masterEnabled&&liveEnabled?active:[],ready=sendable.some(row=>row.provider===provider);
 const relay=smsCatalogRelay(provider);
 const [formOpen,setFormOpen]=useState(true);
 const [gatewayQuery,setGatewayQuery]=useState("");
 const [recipientReview,setRecipientReview]=useState<{key:string;eligible:number;selected:number;opted_out:number;contact_unavailable:number;estimated_units:number}|null>(null);
 const reviewKey=JSON.stringify([ids,message.trim()]);
 const reviewed=recipientReview?.key===reviewKey?recipientReview:null;
 const gatewayList=useRef<HTMLDivElement>(null),gatewayForm=useRef<HTMLElement>(null);
 const gatewayKeys=Object.keys(labels) as SmsGatewayProvider[];
 const normalizeGateway=(value:string)=>value.toLowerCase().replace(/[\s._()/-]+/g,"");
 const search=normalizeGateway(gatewayQuery);
 const matches=gatewayKeys.filter(key=>[labels[key],key,...(key==="robi_mreach"?["Mobi Reach"]:[])]
   .some(name=>normalizeGateway(name).includes(search)));
 const filterGateways=(query:string)=>{
   setGatewayQuery(query);
   setPassword("");
   setReauth(null);
   setToggleTarget(null);
   setRevealed(null);
   if(gatewayList.current)gatewayList.current.scrollTop=0;
 };
 const openGateway=(key:SmsGatewayProvider,fromPicker=false)=>{
   if(busy)return;
   setProvider(key);
   setFormOpen(true);
   setConsent(false);
   setRevealed(null);
   setPassword("");
   setReauth(null);
   setToggleTarget(null);
   requestAnimationFrame(()=>{
     const list=gatewayList.current;
     const row=list?.querySelector<HTMLElement>('[data-selected="true"]');
     if(fromPicker&&list&&row)list.scrollTop=row.offsetTop;
     if(!fromPicker){
       gatewayForm.current?.focus({preventScroll:true});
       gatewayForm.current?.scrollIntoView({block:"start"});
     }
   });
 };
 const fieldKeys=mappedGateway?["user","password","apiKey","apiSecret","senderId"]:relay?["apiKey","senderId"]:provider==="bulk24_sms_bd"?["accountSid","apiKey"]:["apiKey","apiSecret","senderId",...(provider==="twilio"?["accountSid"]:[]),...(provider==="telegram_bot"?["chatId"]:[]),...(provider==="viber"?["receiverId"]:[]),...(provider==="meta_whatsapp_cloud"?["receiverId","apiVersion"]:[])];
 const names:Record<string,string>={user:"User name",password:"Provider password",apiKey:relay?"Relay API token":mappedGateway||provider==="khudebarta_v2"||provider==="bulk24_sms_bd"?"API Key":"SMS User Name / API Key",apiSecret:mappedGateway||provider==="khudebarta_v2"?"Secret Key":"Password / Secret",senderId:"Sender ID / Masking",accountSid:provider==="bulk24_sms_bd"?"Customer ID":"Account SID",chatId:"Verified Chat ID",receiverId:provider==="meta_whatsapp_cloud"?"Phone Number ID":"Receiver ID",apiVersion:"Graph API version"};
 const addGateway=()=>{if(busy)return;setGatewayQuery("");openGateway(("custom_"+crypto.randomUUID()) as SmsGatewayProvider);};
 const balanceProvider=active.some(row=>row.provider===provider)?provider:active[0]?.provider||(provider==="khudebarta_v2"&&balances[provider]?provider:undefined);
 const currentBalance=balanceProvider?balances[balanceProvider]:undefined;
 const customNumbers=[...new Set(numbers.split(/[\s,;]+/).map(n=>n.trim()).filter(Boolean).map(n=>/^(?:\+?88)?01[3-9]\d{8}$/.test(n)?n.replace(/^\+/,"").replace(/^01/,"8801"):n))];
 const invalidNumbers=customNumbers.filter(n=>!/^8801[3-9]\d{8}$/.test(n)).length;
 const metric=(body:string,templateBody=false)=>{try{return templateBody?previewSmsBody(body):countSmsMessage(body);}catch{return countSmsMessage("");}};
 const liveMetric=metric(message);
 const draftBody=draft?(draft.language==="bn"?draft.bn:draft.en):"";
 const draftMetric=metric(draftBody,true);
 useEffect(()=>{setPortal(selected?.controls.portal||"");},[provider,selected?.controls.portal]);
 useEffect(()=>{setProfile({});setEndpoint(selected?.endpoint||"");setRevealed(null);setPassword("");setReauth(null);setToggleTarget(null);},[provider,selected?.endpoint]);
 useEffect(()=>{setRevealed(null);setPassword("");setProfile({});setReauth(null);setToggleTarget(null);},[tab]);
 useEffect(()=>{if(!revealed)return;const timer=window.setTimeout(()=>setRevealed(null),30000);return()=>window.clearTimeout(timer);},[revealed]);
 useEffect(()=>{setBalance(balances[provider]?.amount.toString()||"");setUnit(balances[provider]?.unit==="sms"?"sms":"BDT");},[provider,balances]);
 useEffect(()=>{if(draft&&dialog.current&&!dialog.current.open)dialog.current.showModal();if(!draft&&dialog.current?.open)dialog.current.close();},[draft]);
 const closeTest=()=>{setTestOpen(false);setTestMobile("");setTestMessage("");setTestConsent(false);};
 useEffect(()=>{if(testOpen&&testDialog.current&&!testDialog.current.open)testDialog.current.showModal();if(!testOpen&&testDialog.current?.open)testDialog.current.close();},[testOpen]);
 const request=async(payload:Record<string,unknown>)=>{
  const response=await fetch("/api/sms-send",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
  const result=await response.json() as {success?:boolean;error?:string;credentials?:Record<string,string>;results?:Array<{success:boolean}>;unattempted?:number;httpStatus?:number;responseShape?:string;simulation?:boolean;selected?:number;eligible?:number;opted_out?:number;contact_unavailable?:number;estimated_units?:number};
  if(!response.ok||!result.success){if(result.results)throw new Error(result.results.filter(r=>r.success).length+" accepted; check logs for remaining recipients. Do not resend uncertain messages.");throw new Error(result.error||"Request not confirmed; check delivery logs.");}
  return result;
 };
 const submitTest=async()=>{const number=testMobile.trim().replace(/^\+/,"").replace(/^01/,"8801");if(busy||!ready||!testConsent||!testMessage.trim()||!/^8801[3-9]\d{8}$/.test(number))return;if(!window.confirm(t("Submit a real test message to this recipient?")))return;setBusy(true);setNotice("");try{await request({action:"custom",provider,request_id:crypto.randomUUID(),mobile_numbers:[number],consent_confirmed:true,message:testMessage});setNotice("Gateway accepted the request; delivery is not confirmed.");closeTest();}catch(error){setNotice(error instanceof Error?error.message:"Test delivery unavailable.");setTestConsent(false);}finally{void loadLogs();setBusy(false);}};
 const pendingLogs=useRef<Promise<void>|null>(null),appliedLogFilters=useRef("");
 const loadLogs=async(filtered=false,quiet=false)=>{
  const selected=filtered?new URLSearchParams({q:logQuery,status:logStatus,source:logSource,from,to}).toString():appliedLogFilters.current;
  if(filtered)appliedLogFilters.current=selected;
  while(pendingLogs.current){if(quiet)return;try{await pendingLogs.current;}catch{}if(selected!==appliedLogFilters.current)return;}
  const task=(async()=>{
   try{
    const response=await fetch("/api/sms-logs?"+selected,{credentials:"same-origin",cache:"no-store"});
    if(response.status===401||response.status===403){setLogs(null);setKpi(null);setBalances({});setLogCoverage(false);}
    if(!response.ok)throw Error("Delivery logs unavailable");
    const result=await response.json() as {data:NonNullable<typeof logs>;kpi:typeof kpi;balances:typeof balances;coverage?:{complete:boolean}};
    if(selected!==appliedLogFilters.current)return;
    setLogs(result.data);setKpi(result.kpi);if(!quiet)setBalances(result.balances);setLogCoverage(result.coverage?.complete===true);
   }catch(error){
    if(quiet)throw error;
    if(selected===appliedLogFilters.current){setNotice("Delivery logs unavailable");setKpi(null);setLogs(null);setBalances({});setLogCoverage(false);}
   }
  })();
  pendingLogs.current=task;
  try{await task;}finally{if(pendingLogs.current===task)pendingLogs.current=null;}
 };
 useEffect(()=>{void loadLogs();},[]);
 useStaffListRefresh({revalidator:{state:"idle",revalidate:()=>loadLogs(false,true)},navigation:{state:"idle"},root:".j-content",revision:logs,defaultInterval:120_000,
  refreshKey:appliedLogFilters.current,active:tab===tabs[3],busy:!!(busy||draft||testOpen||reauth||revealed),guard:()=>!pendingLogs.current});
 const perform=async(action:"reveal"|"profile-save"|"profile-toggle"|"profile-delete"|"live-toggle"|"test"|"individual"|"bulk"|"custom",targetOverride?:typeof provider,forceOff=false)=>{
  if(busy||(["test","individual","bulk","custom"].includes(action)&&!ready))return;setBusy(true);setNotice("");setRevealed(null);
  try{
   const target=targetOverride??(action==="profile-delete"?toggleTarget||provider:provider),targetStatus=status.find(row=>row.provider===target);
   const payload=action==="live-toggle"?{action,enabled:forceOff?false:!liveEnabled}:action==="reveal"||action==="profile-save"||action==="profile-toggle"||action==="profile-delete"?{action,provider:target,...(action==="reveal"||action==="profile-delete"?{password}:{}),credentials:action==="profile-save"?(isCustomSmsGateway(target)?{...profile,endpoint}:profile):undefined,endpoint,enabled:!targetStatus?.enabled}:action==="custom"?{action,provider,request_id:crypto.randomUUID(),mobile_numbers:customNumbers,consent_confirmed:consent,message}:{action,provider,request_id:crypto.randomUUID(),customer_id:ids[0],customer_ids:ids,consent_confirmed:consent,message};
   const result=await request(payload);
   if(action==="reveal"){setRevealed(result.credentials||null);if(mappedGateway&&result.credentials){const c=result.credentials;setProfile(prev=>({...Object.fromEntries(Object.entries(c).filter(([k])=>SMS_MAPPED_PUBLIC_FIELDS.includes(k))),...prev}));}}
   else if(action==="live-toggle"){setNotice("Live SMS setting saved");void revalidator.revalidate();}
   else if(action==="profile-save"||action==="profile-toggle"||action==="profile-delete"){setNotice(action==="profile-delete"?"Gateway deleted":"Saved");setProfile({});if(action==="profile-delete")setProvider("khudebarta_v2");void revalidator.revalidate();}
   else{setConsent(false);setNotice("Gateway accepted the request; delivery is not confirmed.");void loadLogs();}
  }catch(error){setNotice(error instanceof Error?error.message:"Request unavailable.");if(["test","individual","bulk","custom"].includes(action)){setConsent(false);void loadLogs();}}
  finally{setPassword("");setReauth(null);setToggleTarget(null);setBusy(false);}
 };
 const find=async()=>{setBusy(true);setNotice("");try{const p=new URLSearchParams({lookup:"1",q:query,pop,due:due?"1":"0"});const r=await fetch("/api/sms-send?"+p,{cache:"no-store"});if(!r.ok)throw Error("Customer search unavailable");const d=await r.json() as {data:typeof targets};setTargets(d.data);setIds([]);setConsent(false);}catch{setNotice("Customer search unavailable");}finally{setBusy(false);}};
 const saveTemplate=async(row:SmsLibraryTemplate,enabled?:boolean)=>{
  if(busy)return;setBusy(true);setNotice("");
  try{await request(enabled===undefined?{action:"template-save",...row}:{action:"template-toggle",id:row.id,enabled});setNotice("Template saved");setDraft(null);void revalidator.revalidate();}
  catch(error){setNotice(error instanceof Error?error.message:"Template save unavailable.");}
  finally{setBusy(false);}
 };
 const addTemplate=()=>{setTab(tabs[1]);setDraft({id:"custom_"+crypto.randomUUID(),name:"",bn:"",en:"",enabled:false,language:"bn"});};
 const insert=(key:string)=>{
  if(!draft)return;const text="{"+key+"}",start=editor.current?.selectionStart??draftBody.length,end=editor.current?.selectionEnd??start;
  const next=draftBody.slice(0,start)+text+draftBody.slice(end);
  if(next.length>640)return;setDraft({...draft,[draft.language]:next});
  requestAnimationFrame(()=>{editor.current?.focus();editor.current?.setSelectionRange(start+text.length,start+text.length);});
 };
 const saveBalance=async(live=false)=>{
  setBusy(true);setNotice("");try{await request({action:live?"balance-refresh":"balance-save",provider,amount:balance,unit});setNotice(live?"Live balance updated":"Manual balance saved");await loadLogs();}catch(e){setNotice(e instanceof Error?e.message:"Balance unavailable");}finally{setBusy(false);}
 };
 const saveControl=async(target:SmsGatewayProvider,change:{portal:string}|{service:SmsService;enabled:boolean})=>{if(busy)return;setBusy(true);setNotice("");try{await request({action:"gateway-controls",provider:target,...change});setNotice("Gateway settings saved");void revalidator.revalidate();}catch(error){setNotice(error instanceof Error?error.message:"Gateway settings unavailable");}finally{setBusy(false);}};
 const syncProviders=status.filter(row=>row.configured&&row.approved&&row.enabled&&row.controls.services.balance.enabled).map(row=>row.provider).join("|");
 useEffect(()=>{if(!syncProviders)return;let index=0,running=false;const list=syncProviders.split("|");const tick=async()=>{if(running||document.visibilityState!=="visible")return;running=true;try{await request({action:"balance-refresh",provider:list[index++%list.length],automatic:true});await loadLogs();}catch{/* Last known balance stays labelled; no rapid retry. */}finally{running=false;}};const timer=window.setInterval(()=>void tick(),60000);return()=>window.clearInterval(timer);},[syncProviders]);
 const probeGateway=async()=>{if(busy)return;setBusy(true);setNotice("");try{const r=await request({action:"gateway-probe",provider});setNotice("API responded (HTTP "+r.httpStatus+"). Authentication and balance remain unverified.");}catch(error){setNotice(error instanceof Error?error.message:"API response unavailable");}finally{setBusy(false);}};
 const readyForRetry=(key?:string)=>masterEnabled&&liveEnabled&&active.some(row=>row.provider===key);
 const retryRejected=async(row:NonNullable<typeof logs>[number])=>{if(busy||!row.can_retry||row.source!=="manual"||row.status!=="rejected"||!readyForRetry(row.provider))return;if(!window.confirm(t("Confirm recipient consent and retry this definitively rejected message?")))return;setBusy(true);setNotice("");try{await request({action:"retry",source:row.source,id:row.id,request_id:crypto.randomUUID(),consent_confirmed:true});setNotice("Gateway accepted the request; delivery is not confirmed.");}catch(error){setNotice(error instanceof Error?error.message:"Retry unavailable.");}finally{await loadLogs(true);setBusy(false);}};
 const refreshDelivery=async(id:number)=>{if(busy)return;setBusy(true);setNotice("");try{await request({action:"delivery-refresh",id});setNotice("Delivery report updated");await loadLogs(true);}catch(error){setNotice(error instanceof Error?error.message:"Delivery report unavailable");}finally{setBusy(false);}};
 const counter=(v:ReturnType<typeof countSmsMessage>)=><small className="sms-counter">{v.characterCount} {t("chars")} · {v.encodedUnits} / {v.encoding==="GSM-7"?(v.parts>1?153:160):(v.parts>1?67:70)} {t("units")} · {v.parts} SMS ({v.encoding==="UCS-2"?"Bangla Unicode":v.encoding})</small>;
 const mobile=(body:string,v:ReturnType<typeof countSmsMessage>)=><div className="sms-preview"><div className="sms-phone"><div className="sms-phone-notch"/><div className="sms-phone-contact"><div className="sms-phone-avatar">●</div><strong>{t("Sender ID")}</strong></div><div className="sms-phone-message">{body||t("Your SMS preview appears here.")}</div></div>{counter(v)}</div>;
 const recipientPicker=<div className="sms-recipient-picker">
 <label>{t("Recipients")}<select value={custom?"custom":"customers"} onChange={e=>{setCustom(e.target.value==="custom");setConsent(false);}}><option value="customers">{t("Clients / POP / Due list")}</option><option value="custom">{t("Custom mobile numbers")}</option></select></label>
 {custom?<><label>{t("Custom mobile numbers")}<textarea rows={2} value={numbers} onChange={e=>{setNumbers(e.target.value);setConsent(false);}} placeholder="01XXXXXXXXX" maxLength={160}/></label><small>{customNumbers.length-invalidNumbers} {t("valid")} · {invalidNumbers} {t("invalid")} · {t("Maximum 5 per batch")}</small></>:<>
 <div className="sms-form-grid"><label>{t("Search clients")}<input value={query} onChange={e=>setQuery(e.target.value)} placeholder={t("Customer Code")}/></label><label>{t("POP / Reseller")}<select value={pop} onChange={e=>setPop(e.target.value)}><option value="">{t("All")}</option>{pops.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label><label className="sms-inline"><input type="checkbox" checked={due} onChange={e=>setDue(e.target.checked)}/>{t("Due clients")}</label><button type="button" onClick={()=>void find()} disabled={busy}>{t("Search")}</button></div>
 {targets.length>0&&<div className="sms-table-scroll"><table><thead><tr><th>{t("Select")}</th><th>{t("Customer Code")}</th><th>{t("Customer Name")}</th></tr></thead><tbody>{targets.map(row=><tr key={row.id}><td><input type="checkbox" aria-label={row.client_code} disabled={!ids.includes(row.id)&&ids.length>=200} checked={ids.includes(row.id)} onChange={e=>{setIds(old=>e.target.checked?[...old,row.id]:old.filter(id=>id!==row.id));setConsent(false);}}/></td><td>{row.client_code}</td><td>{row.name}</td></tr>)}</tbody></table></div>}
 <small>{t("Selected")}: {ids.length} / 200 · {t("Live send: maximum 5 per batch")}</small></>}
 <label>{t("SMS BODY")}<textarea value={message} onChange={e=>{setMessage(e.target.value);setConsent(false);}} rows={4} maxLength={640}/></label>{counter(liveMetric)}<label className="sms-inline"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>{t("I have recipient consent to send this message.")}</label></div>;
 const reviewRecipients=async()=>{if(busy||custom||!ids.length||ids.length>200||!message.trim())return;setBusy(true);setNotice("");setRecipientReview(null);try{
  const r=await request({action:"review-bulk",customer_ids:ids,message});
  if(!r.simulation||r.selected!==ids.length||typeof r.eligible!=="number"||typeof r.opted_out!=="number"||typeof r.contact_unavailable!=="number"||typeof r.estimated_units!=="number")throw Error("Recipient review unavailable.");
  setRecipientReview({key:reviewKey,selected:r.selected,eligible:r.eligible,opted_out:r.opted_out,contact_unavailable:r.contact_unavailable,estimated_units:r.estimated_units});
 }catch(error){setNotice(error instanceof Error?error.message:"Recipient review unavailable.");}finally{setBusy(false);}};
 const sendAllowed=(single=false)=>ready&&!busy&&consent&&!!message.trim()&&(custom?invalidNumbers===0&&customNumbers.length>0&&customNumbers.length<=(single?1:5):ids.length>0&&ids.length<=(single?1:5)&&(ids.length===1||reviewed?.eligible===ids.length));
 const send=(single=false)=>{if(!sendAllowed(single))return;if(window.confirm(t("Submit real messages to the selected recipients?")))void perform(custom?"custom":single?"test":ids.length===1?"individual":"bulk");};
 const templateRows=templates.filter(row=>!searchTemplate||[row.name,row.bn,row.en].some(v=>v.toLowerCase().includes(searchTemplate.toLowerCase())));
 const reauthCard=reauth&&<div className="sms-card" role="group"><strong>{t(reauth==="profile-delete"?"Delete gateway":"Reveal Keys")} · {labels[toggleTarget||provider]}</strong><label>{t("Current password")}<input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)}/></label><div className="sms-actions"><button className="sms-primary" type="button" disabled={!password||busy} onClick={()=>void perform(reauth)}>{t("Confirm")}</button><button type="button" onClick={()=>{setReauth(null);setPassword("");setToggleTarget(null);}}>{t("Cancel")}</button></div></div>;
 return <section className="sms-workspace sms-upgrade" data-menu-key="sms.workspace">
 <header className="sms-title-row"><div><h1>{t("SMS & Messaging")}</h1><p>{t("Configure gateways, automated message templates and campaigns")}</p></div><button className="sms-primary" type="button" onClick={addTemplate}>+ {t("Add SMS Template")}</button></header>
 <div className="sms-kpis">
 <article className="sms-kpi" data-tone="green"><span>{t("SMS Balance")}</span><strong>{currentBalance?(currentBalance.unit==="BDT"?"৳":"")+currentBalance.amount.toLocaleString(undefined,{maximumFractionDigits:4})+(currentBalance.unit==="sms"?" SMS":""):"—"}</strong><small>{currentBalance?t(currentBalance.source==="live"?"Live balance":"Manual balance")+" · "+labels[balanceProvider!]:t("No tracked balance")}</small></article>
 <article className="sms-kpi" data-tone="blue"><span>{t("Today Send")}</span><strong>{kpi?.today??"—"}</strong><small>{t("Submitted today")}</small></article>
 <article className="sms-kpi" data-tone="purple"><span>{t("Monthly Send")}</span><strong>{kpi?.monthly??"—"}</strong><small>{t("Submitted this month")}</small></article>
 <article className="sms-kpi" data-tone="red"><span>{t("Invalid Number / Failed")}</span><strong>{kpi?.failed??"—"}</strong><small>{t("Tracked failures this month")}</small></article>
 </div>
 {!logCoverage&&<p role="status" className="sms-warning">{t("SMS log coverage incomplete; available records only.")}</p>}
 <button className="settings-rail-toggle" type="button" ref={railToggle} aria-expanded={railOpen} aria-controls="sms-settings-rail" onClick={()=>setRailOpen(open=>!open)}>{t("SMS sections")} <span aria-hidden="true">{railOpen?"▴":"▾"}</span></button>
 <div className="settings-rail-layout" data-mobile-expanded={railOpen?"true":"false"}>
 <nav id="sms-settings-rail" aria-label={t("SMS sections")} className="sms-tabs settings-rail-nav" onKeyDown={event=>{if(event.key==="Escape"&&railOpen){setRailOpen(false);railToggle.current?.focus();}}}>{tabs.map(name=><button key={name} type="button" aria-pressed={tab===name} onClick={()=>{setTab(name);if(name===tabs[3])void loadLogs(true);if(railToggle.current?.offsetWidth){setRailOpen(false);railToggle.current.focus();}}}>{t(name)}{name===tabs[1]?" ("+templates.filter(row=>row.id!=="monthly_bill").length+")":""}</button>)}</nav>
 <div className="settings-rail-panel">
 {notice&&<p role="status" className="sms-notice">{t(notice)}</p>}
 {tab===tabs[0]&&vaultAvailable&&<RestoreSectionDefaults busy={busy} description={["Turn off live SMS delivery. Keep providers, templates and history.","সরাসরি এসএমএস পাঠানো বন্ধ হবে। গেটওয়ে, টেমপ্লেট ও ইতিহাস থাকবে।"]} restore={()=>perform("live-toggle",undefined,true)}/>}
 {tab===tabs[0]&&<div className="sms-card sms-title-row"><div><strong>{t("Live SMS delivery")}</strong><p>{t(liveGateLocked?"Locked OFF by deployment policy":liveEnabled?"Live SMS enabled; recipient consent required.":"OFF · Configuration and previews remain available.")}</p></div><button role="switch" aria-label={t("Live SMS delivery")} aria-checked={liveEnabled} type="button" className="sms-switch" disabled={busy||!vaultAvailable||(liveGateLocked&&!liveEnabled)} onClick={()=>void perform("live-toggle")}><span/></button></div>}
 {(!liveEnabled||!masterEnabled)&&tab!==tabs[0]&&<p className="sms-notice">{t("Live SMS delivery is disabled. Configuration, template editing and previews remain available.")}</p>}
 {tab===tabs[0]?<div className="sms-gateway-grid">
 <article className="sms-card"><div className="sms-title-row"><h2>{t("SMS Gateways & API Configuration")}</h2><button className="sms-primary" type="button" disabled={busy||!vaultAvailable} onClick={addGateway}>+ {t("Add Custom SMS Gateway")}</button></div>
 {!vaultAvailable&&<p role="status">{t("SMS vault unavailable. Configure the existing deployment vault before saving credentials.")}</p>}
 <div className="sms-catalog-tools">
   <label>{t("Search gateways")}
     <input type="search" autoComplete="off" placeholder="SMS Bangladesh, 24BulkSMSBD…" value={gatewayQuery}
       disabled={busy} onChange={e=>filterGateways(e.target.value)}/>
   </label>
   <label><span aria-live="polite">{t("Choose a gateway")} · {matches.length} / {gatewayKeys.length}</span>
     <select disabled={busy||!matches.length} value={formOpen&&matches.includes(provider)?provider:""} onChange={e=>openGateway(e.target.value as SmsGatewayProvider,true)}>
       <option value="" disabled>{t(matches.length?"Choose a gateway":"No gateways found")}</option>
       {matches.map(key=><option value={key} key={key}>{labels[key]}</option>)}
     </select>
   </label>
 </div>
 {!matches.length&&<div className="sms-title-row"><span role="status">{t("No gateways found")}</span><button type="button" disabled={busy} onClick={()=>filterGateways("")}>{t("Clear search")}</button></div>}
 <div className="sms-provider-list" role="region" aria-label={t("SMS gateways")} ref={gatewayList}>{matches.map(key=>{
   const row=status.find(x=>x.provider===key);
   const requiresRelay=smsCatalogRelay(key)&&!row?.approved;
   const mapped=isCustomSmsGateway(key)||key==="sms_bangladesh";
   const badge=requiresRelay&&row?.configured?(row.enabled?"Relay blocked":"Draft (OFF)")
     :!row?.configured?"Not Connected":!row.enabled?"Configured (OFF)":row.connected?"Connected":"Configured (ON)";
   return <div className="sms-provider-row" key={key} data-selected={provider===key}>
     <div className="sms-provider-identity">
       <span className="sms-provider-icon" aria-hidden="true">{labels[key].slice(0,1)}</span>
       <div>
         <button type="button" className="sms-provider-name" disabled={busy} onClick={()=>openGateway(key)}>{labels[key]}</button>
         <small>{row?.endpoint||t(requiresRelay?"Approved HTTPS relay required":"Provider HTTPS configuration required")}</small>
         {((SMS_PENDING_NATIVE_CONTRACT[key]&&!mapped)||requiresRelay)&&<small>{t("Verification required · OFF")}</small>}{isCustomSmsGateway(key)&&row?.priority!==undefined&&<small>{t("Priority")}: {row.priority}</small>}{row?.enabled&&!row.approved&&<small>{t("Configured ON; safe request configuration required before sending")}</small>}
         {row?.controls.portal?<a href={row.controls.portal} target="_blank" rel="noopener noreferrer">{t("Open Portal")} ↗</a>:<button type="button" className="sms-provider-name" disabled={busy} onClick={()=>openGateway(key)}>{t("Set portal URL")}</button>}
         {balances[key]&&<small>{balances[key].unit==="BDT"?"৳":""}{balances[key].amount.toLocaleString(undefined,{maximumFractionDigits:4})}{balances[key].unit==="sms"?" SMS":""} · {t(balances[key].source==="live"?"Live balance":"Manual balance")} · {balances[key].updatedAt}</small>}
         <div className="sms-service-controls">
           {(Object.keys(SMS_SERVICE_LABELS) as SmsService[]).filter(service=>service!=="messaging"||smsMessagingProvider(key)).map(service=>{
             const state=row?.controls.services[service];
             return <label className="sms-service-control" key={service} title={!state?.available?t("Verified ERP adapter unavailable"):undefined}>
               <button role="switch" type="button" className="sms-switch" aria-label={labels[key]+" "+t(SMS_SERVICE_LABELS[service])} aria-checked={!requiresRelay&&!!state?.enabled} disabled={busy||requiresRelay||!state?.available} onClick={()=>void saveControl(key,{service,enabled:!state?.enabled})}><span/></button>
               <small>{t(SMS_SERVICE_LABELS[service])}{!state?.available?" · "+t("Unavailable"):""}</small>
             </label>;
           })}
         </div>
       </div>
     </div>
     <span className="sms-badge" data-state={row?.connected&&row.enabled?"connected":row?.configured?"configured":"off"}>{t(badge)}</span>
     <button type="button" role="switch" aria-label={labels[key]+" "+t("Gateway ON/OFF")} aria-checked={!!row?.enabled} className="sms-switch" disabled={!row?.configured||busy} onClick={()=>void perform("profile-toggle",key)}><span/></button>
     <div className="sms-actions"><button type="button" className="sms-edit-gateway" disabled={busy} onClick={()=>openGateway(key)}>{t("Edit")}</button>{isCustomSmsGateway(key)&&row?.configured&&!row.enabled&&<button type="button" disabled={busy} onClick={()=>{setToggleTarget(key);setPassword("");setReauth("profile-delete");}}>{t("Delete")}</button>}</div>
   </div>;
 })}</div>
 {reauthCard}
 {formOpen&&matches.includes(provider)&&<section ref={gatewayForm} tabIndex={-1} className="sms-gateway-form" aria-label={t("Gateway Information")}><div className="sms-title-row"><h3>{labels[provider]} · {t("Gateway Information")}</h3><button type="button" onClick={()=>setFormOpen(false)}>{t("Close")}</button></div>
 {relay?<p className="sms-relay-status">{t(!selected?.endpoint
  ?"Save an encrypted draft. Sending stays OFF until an HTTPS relay is approved for this gateway."
  :selected.enabled&&!selected.approved?"Relay changed. Switch the gateway OFF and save the profile again."
  :selected.enabled?"Switch the gateway OFF before changing its relay profile."
  :"Use the relay token and sender ID. Saving keeps the gateway OFF.")}</p>:
 <p>{t(mappedGateway?"Configure the method and field mapping from your provider documentation. Connection verification is independent of ON/OFF.":SMS_PENDING_NATIVE_CONTRACT[provider]|| (selected?.approved?"Secure HTTPS destination":provider==="khudebarta_v2"?"Save credentials OFF; a provider-verified HTTPS endpoint is required before enabling.":"Provider-issued HTTPS contract or approved relay required"))}</p>}
 {SMS_PROVIDER_HINTS[provider]&&<small>{SMS_PROVIDER_HINTS[provider]}</small>}{provider==="bulk24_sms_bd"&&<p>{t("The provider has not documented its receipt response. A confirmed manual test can submit SMS, but an unknown response must not be resent until checked in the provider portal.")}</p>}
 <div className="sms-form-grid"><label>{t("Official Portal URL")}<input type="url" value={portal} onChange={e=>setPortal(e.target.value)} maxLength={500} autoComplete="off" placeholder="https://"/></label><button type="button" disabled={!vaultAvailable||busy} onClick={()=>void saveControl(provider,{portal})}>{t("Save portal link")}</button><label>{t(relay?"Approved HTTPS relay":"API Base URL")}<input type="url" value={endpoint} readOnly={!customGateway} onChange={e=>setEndpoint(e.target.value)} autoComplete="off" placeholder={t("Provider-specific endpoint required")}/></label><label>{t("SMS Type")}<select value={profile.smsType||""} onChange={e=>setProfile(prev=>({...prev,smsType:e.target.value}))}><option value="">{selected?.configured?t("Retain saved type"):t("Select type")}</option><option value="masking">{t("Masking")}</option><option value="non_masking">{t("Non-Masking")}</option></select></label>{fieldKeys.map(key=><label key={key}>{t(names[key])}<input type={["apiKey","apiSecret","password"].includes(key)?"password":"text"} value={profile[key]||""} onChange={e=>setProfile(prev=>({...prev,[key]:e.target.value}))} placeholder={selected?.configured?t("Saved value retained"):""} autoComplete={["apiKey","apiSecret","password"].includes(key)?"new-password":"off"}/></label>)}</div>
 {mappedGateway&&<SmsMappedProfileEditor key={provider} customGateway={customGateway} configured={!!selected?.configured} profile={profile} setProfile={setProfile} t={t}/>}
 <div className="sms-actions"><button className="sms-primary" type="button" disabled={!vaultAvailable||(!mappedGateway&&(relay?!!selected?.enabled:!selected?.approved&&provider!=="khudebarta_v2"&&!SMS_PENDING_NATIVE_CONTRACT[provider]))||busy} onClick={()=>void perform("profile-save")}>{t(!mappedGateway&&(SMS_PENDING_NATIVE_CONTRACT[provider]||(relay&&!selected?.endpoint))?"Save encrypted OFF draft":"Save encrypted credentials")}</button>{provider==="bulk24_sms_bd"&&<button type="button" disabled={!selected?.configured||busy} onClick={()=>void probeGateway()}>{t("Test API response · no SMS")}</button>}<button type="button" disabled={!selected?.configured||busy} onClick={()=>{setToggleTarget(null);setReauth("reveal");}}>{t("Reveal Keys")}</button></div>
 {revealed&&<div className="sms-card"><p>{t("Revealed for 30 seconds.")}</p>{Object.entries(revealed).filter(([key])=>key!=="transport").map(([key,value])=><div key={key}><strong>{t(names[key]||key)}: </strong><code>{value}</code></div>)}<button type="button" onClick={()=>setRevealed(null)}>{t("Hide Keys")}</button></div>}
 <details><summary>{t("Track manual SMS balance")}</summary><div className="sms-form-grid"><label>{t("Balance")}<input type="number" min="0" step="0.0001" value={balance} onChange={e=>setBalance(e.target.value)}/></label><label>{t("Unit")}<select value={unit} onChange={e=>setUnit(e.target.value as "BDT"|"sms")}><option value="BDT">BDT</option><option value="sms">SMS</option></select></label><button type="button" disabled={busy||!balance} onClick={()=>void saveBalance()}>{t("Save balance")}</button>{mappedGateway&&!selected?.balanceConfigured&&<small>{t("Live balance unavailable until a balance API is configured.")}</small>}{(provider==="alpha_sms"||provider==="khudebarta_v2"||mappedGateway&&selected?.balanceConfigured)&&<button type="button" disabled={busy||!selected?.configured||!selected.approved||(provider==="alpha_sms"&&!selected.enabled)} onClick={()=>void saveBalance(true)}>{t("Test connection / Refresh balance")}</button>}</div></details>
 </section>}
 </article>
 <aside className="sms-card sms-preview-card"><h2>{t("Live Mobile SMS Preview & Quick Test")}</h2>{mobile(message,liveMetric)}<h3>{t("Send Test SMS")}</h3><label>{t("Gateway")}<select value={ready?provider:""} onChange={e=>setProvider(e.target.value as SmsGatewayProvider)}><option value="">{t("Select enabled gateway")}</option>{sendable.map(row=><option key={row.provider} value={row.provider}>{labels[row.provider]}</option>)}</select></label><button className="sms-primary" type="button" disabled={!ready||busy} onClick={()=>{setTestOpen(true);setNotice("");setTestConsent(false);}}>{t("Verify & Send Test SMS")}</button><small>{t("Only an enabled gateway with live delivery ON can send a test message; consent is required.")}</small></aside>
 </div>:tab===tabs[1]?<article className="sms-card">
 <div className="sms-title-row"><h2>{t("Auto-Trigger & Templates")}</h2><input aria-label={t("Search templates")} placeholder={t("Search templates")} value={searchTemplate} onChange={e=>setSearchTemplate(e.target.value)}/></div>
 <p>{t("Templates start OFF. Saving or enabling a template does not activate new automated event delivery.")}</p>
 <div className="sms-template-list">{templateRows.map(row=><div className="sms-template-row" key={row.id}><div><strong>{row.name}</strong><p>{row.language==="bn"?row.bn:row.en}</p></div><button type="button" role="switch" className="sms-switch" aria-label={row.name+" "+t("ON/OFF")} aria-checked={row.enabled} disabled={busy} onClick={()=>void saveTemplate(row,!row.enabled)}><span/></button><button type="button" onClick={()=>setDraft({...row})}>{t("Edit")}</button></div>)}</div>
 {!templateRows.length&&<p>{t("No records found")}</p>}
 </article>:tab===tabs[2]?<div className="sms-gateway-grid"><article className="sms-card"><h2>{t("Send Bulk / Single SMS")}</h2><label>{t("Gateway")}<select value={ready?provider:""} onChange={e=>setProvider(e.target.value as SmsGatewayProvider)}><option value="">{t("Select enabled gateway")}</option>{sendable.map(row=><option key={row.provider} value={row.provider}>{labels[row.provider]}</option>)}</select></label>{recipientPicker}{!custom&&<><button type="button" disabled={busy||!ids.length||!message.trim()} onClick={()=>void reviewRecipients()}>{t("Review recipients (no send)")}</button>{reviewed&&<div role="status"><strong>{t("Simulation only. No messages sent.")}</strong><p>{t("Eligible")}: {reviewed.eligible} / {reviewed.selected} · {t("Opted out")}: {reviewed.opted_out} · {t("Contact unavailable")}: {reviewed.contact_unavailable} · {t("Estimated SMS units")}: {reviewed.estimated_units}</p></div>}</>}<button className="sms-primary" type="button" disabled={!sendAllowed()} onClick={()=>send()}>{t("Send SMS")}</button></article><aside className="sms-card"><h2>{t("Live Mobile SMS Preview")}</h2>{mobile(message,liveMetric)}</aside></div>:<article className="sms-card"><h2>{t("Live SMS API & Delivery Logs")}</h2><div className="sms-log-filters"><label>{t("Search")}<input value={logQuery} onChange={e=>setLogQuery(e.target.value)} placeholder={t("Gateway / masked recipient / status")}/></label><label>{t("Status")}<select value={logStatus} onChange={e=>setLogStatus(e.target.value)}><option value="">{t("All")}</option>{["accepted","submitted","sent","delivered","failed","invalid","rejected","unknown","queued","sending","not_configured","skipped_off","api_response_unverified","api_unavailable"].map(k=><option key={k}>{k}</option>)}</select></label><label>{t("Source")}<select value={logSource} onChange={e=>setLogSource(e.target.value)}><option value="">{t("All")}</option>{["legacy","manual","invoice","invoice_queue","outbox","connection_check","automatic_api"].map(k=><option key={k}>{k}</option>)}</select></label><label>{t("From")}<input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label><label>{t("To")}<input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label><button type="button" className="sms-primary" onClick={()=>void loadLogs(true)}>{t("Apply filters")}</button></div><p>{t("Dhaka date filters; latest 50 matching audit records. KPI excludes mirrored queue rows and unclassified historical manual records.")}</p>{logs&&<div className="sms-table-scroll"><table><thead><tr>{["Date (UTC)","Source","Gateway","Recipient","Status","Delivery Report","API details","Action"].map(key=><th key={key}>{t(key)}</th>)}</tr></thead><tbody>{logs.map(row=><tr key={row.source+":"+row.id}><td>{row.created_at}</td><td>{t(row.source)}</td><td>{row.provider&&Object.hasOwn(labels,row.provider)?labels[row.provider as SmsGatewayProvider]:"—"}</td><td>{row.recipient||"—"}</td><td>{t(row.status||"unknown")}{typeof row.provider_http_status==="number"&&<small> · HTTP {row.provider_http_status}</small>}</td><td>{row.delivery_status?t(row.delivery_status):"—"}{row.can_refresh===1&&status.find(item=>item.provider===row.provider)?.controls.services.dlr.enabled&&row.delivery_status!=="delivered"&&row.delivery_status!=="failed"&&<button type="button" disabled={busy} onClick={()=>void refreshDelivery(row.id)}>{t("Check delivery")}</button>}</td><td><SmsApiLogDetail row={row} t={t}/></td><td>{row.can_retry&&row.source==="manual"&&row.status==="rejected"&&readyForRetry(row.provider)?<button type="button" disabled={busy} onClick={()=>void retryRejected(row)}>{t("Retry")}</button>:"—"}</td></tr>)}</tbody></table>{!logs.length&&<p>{t("No records found")}</p>}</div>}</article>}
 </div></div>
 <dialog ref={testDialog} className="sms-editor-dialog" onCancel={closeTest} onClose={closeTest} aria-labelledby="sms-test-title">{testOpen&&<div className="sms-editor-content"><div className="sms-title-row"><h2 id="sms-test-title">{t("Verify & Send Test SMS")} · {labels[provider]}</h2><button type="button" onClick={closeTest} aria-label={t("Close")}>×</button></div><label>{t("Mobile number")}<input type="tel" value={testMobile} onChange={e=>{setTestMobile(e.target.value);setTestConsent(false);}} maxLength={16} autoComplete="off" placeholder="01XXXXXXXXX"/></label><label>{t("SMS BODY")}<textarea rows={4} value={testMessage} maxLength={640} onChange={e=>{setTestMessage(e.target.value);setTestConsent(false);}}/></label>{counter(metric(testMessage))}<label className="sms-inline"><input type="checkbox" checked={testConsent} onChange={e=>setTestConsent(e.target.checked)}/>{t("I have recipient consent to send this message.")}</label>{notice&&<p role="status">{t(notice)}</p>}<div className="sms-actions"><button className="sms-primary" type="button" disabled={busy||!ready||!testConsent||!testMessage.trim()||!/^(?:\+?88)?01[3-9]\d{8}$/.test(testMobile.trim())} onClick={()=>void submitTest()}>{t("Send Test SMS")}</button><button type="button" onClick={closeTest}>{t("Cancel")}</button></div></div>}</dialog>
 <dialog ref={dialog} className="sms-editor-dialog" onCancel={()=>setDraft(null)} onClose={()=>setDraft(null)} aria-labelledby="sms-template-title">{draft&&<div className="sms-editor-content"><div className="sms-title-row"><h2 id="sms-template-title">{draft.id.startsWith("custom_")&&!templates.some(row=>row.id===draft.id)?t("Add SMS Template"):t("Edit SMS Template")}</h2><button type="button" onClick={()=>setDraft(null)} aria-label={t("Close")}>×</button></div><div className="sms-editor-grid"><div className="sms-card"><label>{t("Template Name")}<input value={draft.name} maxLength={100} onChange={e=>setDraft({...draft,name:e.target.value})}/></label><label>{t("Language")}<select value={draft.language} onChange={e=>setDraft({...draft,language:e.target.value as "bn"|"en"})}><option value="bn">বাংলা</option><option value="en">English</option></select></label><div className="sms-chips" aria-label={t("Dynamic variables")}>{SMS_VARIABLE_CHIPS.map(key=><button type="button" key={key} onMouseDown={e=>e.preventDefault()} onClick={()=>insert(key)} title={key==="Password"?"Reserved placeholder; never use a real password for SMS":undefined}>{"{"+key+"}"}</button>)}</div><label>{t("SMS BODY")}<textarea ref={editor} value={draftBody} rows={6} maxLength={640} onChange={e=>setDraft({...draft,[draft.language]:e.target.value})}/></label>{counter(draftMetric)}<small>{t("Preview uses placeholder values only. Never include real passwords or verification codes.")}</small></div><aside className="sms-card">{mobile(draftMetric.message,draftMetric)}</aside></div>{notice&&<p role="status">{t(notice)}</p>}<div className="sms-actions"><button type="button" onClick={()=>setDraft({...draft,[draft.language]:""})}>{t("Clear")}</button><button className="sms-primary" type="button" disabled={busy||!draft.name.trim()||!draftBody.trim()} onClick={()=>void saveTemplate(draft)}>{t("Update / Save")}</button><button type="button" onClick={()=>setDraft(null)}>{t("Close")}</button></div></div>}</dialog>
 </section>;
}

export default function ModulePlaceholder() {
  const { t } = useUiLanguage();
  const { module = "" } = useParams();
  const data = useLoaderData<typeof loader>();
  if (module === "sms" || module === "settings") {
    const enabled="smsModuleEnabled" in data && data.smsModuleEnabled===true;
    const manage="canManageSms" in data && data.canManageSms===true;
    return <>{module==="sms"&&manage&&<Form id="master-sms" method="post" style={{display:"flex",gap:12,alignItems:"center",flexWrap:"wrap",marginBottom:16}}>
    <input type="hidden" name="intent" value="update_sms_switch"/>
    <label>{t("Master SMS")} <select key={String(enabled)} name="sms_module_enabled" defaultValue={enabled?"1":"0"}><option value="0">OFF</option><option value="1">ON</option></select></label><button type="submit">{t("Save")}</button>
    </Form>}{module==="sms"&&manage&&enabled&&"outageNotice" in data&&data.outageNotice&&<OutageNoticePanel enabled={data.outageNotice.enabled} providers={"smsProviders" in data?data.smsProviders:[]} live={"smsLiveEnabled" in data&&data.smsLiveEnabled===true}/>} {module==="settings"?<AdminSecuritySettings/>:manage?<SmsMessagingPanel providers={"smsProviders" in data?data.smsProviders:[]} vaultAvailable={"smsVaultAvailable" in data&&data.smsVaultAvailable===true} masterEnabled={enabled} liveEnabled={"smsLiveEnabled" in data&&data.smsLiveEnabled===true} liveGateLocked={"smsLiveGateLocked" in data&&data.smsLiveGateLocked===true} templates={"smsTemplates" in data?data.smsTemplates:[]} pops={"smsPops" in data?data.smsPops:[]}/>:null}</>;
  }
  if (module === "staff" || module === "hr-payroll") return <StaffHrmPage/>;
  if (module === "mikrotik") { const moduleData = data as { canAdd?:boolean;routers: RouterRow[]; canEditTelemetry?:boolean; routerLoadError?: boolean; branches:any[]; pops:any[]; canManage:boolean; frozenV7?:FrozenV7PreviewData|null }; return <MikroTikPage canAdd={Boolean(moduleData.canAdd)} routers={moduleData.routers || []} canEditTelemetry={Boolean(moduleData.canEditTelemetry)} routerLoadError={Boolean(moduleData.routerLoadError)} branches={moduleData.branches||[]} pops={moduleData.pops||[]} canManage={Boolean(moduleData.canManage)} frozenV7={moduleData.frozenV7}/>; }
  if (module === "olts" || module === "switches") { const moduleData=data as {canAdd?:boolean;canOptical?:boolean;devices:InventoryDevice[];branches:any[];pops:any[];allowedTypes:string[];manageTypes:string[];loadError?:boolean}; return <NetworkDeviceInventory key={module} canAdd={Boolean(moduleData.canAdd)} canOptical={Boolean(moduleData.canOptical)} devices={moduleData.devices||[]} branches={moduleData.branches||[]} pops={moduleData.pops||[]} allowedTypes={moduleData.allowedTypes||[]} manageTypes={moduleData.manageTypes||[]} deviceType={module==="switches"?"switch":"olt"} loadError={Boolean(moduleData.loadError)}/>; }
  const item = modules[module] || { title:"Module",description:"ERP module",status:"Not configured" };
  return <div style={{background:"#fff",border:"1px solid #e5eaf2",borderRadius:14,padding:24,maxWidth:760}}><div style={{fontSize:12,color:"#718096"}}>{t("JupiterBD ERP / Module")}</div><h1 style={{fontSize:25,margin:"8px 0"}}>{item.title}</h1><p style={{color:"#64748b"}}>{item.description}</p><div style={{padding:14,background:"#f6f8fc",borderRadius:10,color:"#475569",fontSize:13}}>{item.status}</div><p style={{fontSize:12,color:"#8792a6"}}>{t("This menu remains in navigation. No changes or live actions are available until its page and API are audited and implemented.")}</p></div>;
}


function FrozenV7ReviewPanel({data}:{data:FrozenV7PreviewData}){
 const {t}=useUiLanguage();
 const [mode,setMode]=useState<"agent"|"hybrid">("agent");
 const [interval,setIntervalValue]=useState(15);
 const review=data.reviews.find(r=>r.mode===mode&&r.interval===interval);
 if(!review||review.installAllowed!==false)return null;
 return <details style={{border:"1px solid var(--erp-border,#cbd5e1)",borderRadius:10,padding:14,marginTop:14}}>
  <summary style={{fontWeight:700,cursor:"pointer"}}>{t("RouterOS v7 frozen installer review")}</summary>
  <p role="status">{t("Review only — not installable. Existing routers, scripts, tokens and connection modes are unchanged.")}</p>
  <div style={{display:"flex",gap:12,flexWrap:"wrap"}}>
   <label>{t("Connection mode")} <select value={mode} onChange={e=>setMode(e.currentTarget.value==="hybrid"?"hybrid":"agent")}><option value="agent">RouterOS v7 Agent</option><option value="hybrid">RouterOS v7 Hybrid</option></select></label>
   <label>{t("Sync interval")} <select value={interval} onChange={e=>setIntervalValue(Number(e.currentTarget.value))}>{[10,15,20,30].map(n=><option key={n} value={n}>{n}s</option>)}</select></label>
  </div>
  <p>ISP slug: <code>{review.slug}</code></p>
  {review.templates.map(template=><section key={template.kind} style={{borderTop:"1px solid var(--erp-border,#cbd5e1)",paddingTop:10,marginTop:10}}>
    <strong>{template.name}</strong><p>{t("Matching scheduler")}: {template.schedulerName} · {t("Policy")}: {template.policy}</p>
    <details><summary>{t("Inspect frozen reference (unresolved credentials)")}</summary><pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",fontSize:11}}>{template.source}</pre></details>
  </section>)}
  <p>{t("Serial binding, backup transport, RouterOS syntax and command acknowledgments require verified integration. Do not paste this reference into a router.")}</p>
 </details>;
}
