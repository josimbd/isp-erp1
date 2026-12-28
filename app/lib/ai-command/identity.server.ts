import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../auth.server";
import {installationTenant} from "../installation-identity.server";
import {centralControls} from "../enterprise-controls.server";
import {moduleAccess} from "../module-access.server";
import {cascade} from "../cascade.server";
import {tenantSettingsAdmin} from "../master-settings-access.server";

export type AiCommandEnv=AuthEnv & {AI_VAULT_ROOT_KEY?:string};
export type AiCommandSettings={
 enabled:number;control_level:number;provider_dispatch_enabled:number;allow_paid:number;
 accept_global_solutions:number;smart_noc_sync_enabled:number;field_guide_enabled:number;
 quota_warn_percent:number;revision:number;
};
export const aiCommandDefaults:AiCommandSettings={
 enabled:0,control_level:1,provider_dispatch_enabled:0,allow_paid:0,
 accept_global_solutions:0,smart_noc_sync_enabled:0,field_guide_enabled:0,quota_warn_percent:80,revision:1,
};
const path="/settings/ai-command-center";
const grants=new Set(["allow","default_off","default_on"]);
export const aiCommandJson=(body:unknown,status=200)=>Response.json(body,{status,headers:{
 "Cache-Control":"private, no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff",
}});
export const aiCommandFail=(status:number,error:string)=>aiCommandJson({success:false,error},status);
export async function aiCommandInput(request:Request,maxBytes=16384):Promise<Record<string,unknown>>{
 if(request.method!=="POST")throw aiCommandFail(405,"POST required");
 if(!isSameOrigin(request))throw aiCommandFail(403,"Same-origin request required");
 if(request.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")throw aiCommandFail(415,"JSON required");
 const reader=request.body?.getReader();
 if(!reader)throw aiCommandFail(400,"JSON object required");
 const chunks:Uint8Array[]=[];let total=0;
 try{
  while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>maxBytes){await reader.cancel();throw aiCommandFail(413,"Request too large");}chunks.push(value);}
  const combined=new Uint8Array(total);let offset=0;for(const chunk of chunks){combined.set(chunk,offset);offset+=chunk.byteLength;}
  const data:unknown=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(combined));
  if(!data||typeof data!=="object"||Array.isArray(data))throw aiCommandFail(400,"JSON object required");
  return data as Record<string,unknown>;
 }catch(error){if(error instanceof Response)throw error;throw aiCommandFail(400,"Invalid JSON");}
}
const schemaTables=["ai_command_settings","ai_provider_configs","ai_provider_credentials","ai_provider_quota_windows","ai_execution_requests","ai_execution_attempts","ai_approval_requests","ai_learned_solutions","ai_execution_logs","ai_config_events","ai_release_connections","ai_release_credentials","ai_release_drafts","ai_release_config_events","ai_quota_reservations","ai_safe_action_receipts","ai_alert_settings","ai_alert_outbox","ai_field_guide_profiles"];
export async function aiCommandScope(env:AiCommandEnv,request:Request,mode:"read"|"configure"|"operate"|"approve"){
 const actor=await getStaffSession(env,request);
 if(!actor)throw aiCommandFail(401,"Staff login required");
 const tenant=await installationTenant(env),db=env.DB;
 const [entitlements,policy,limits,isOwner]=await Promise.all([
  moduleAccess(env),centralControls(env),cascade(env,actor),tenantSettingsAdmin(env,actor),
 ]);
 if(!entitlements.has("ai_support")||(env.PAYMENT_POLICY_MODE==="central_managed"&&!grants.has(policy["feature.ai_command_center"])))
  throw aiCommandFail(403,"AI Command Center not entitled");
 const permitted=(permission:string)=>hasPermission(actor,permission)&&limits.permission(permission);
 const canView=limits.pathLevel(path)>=1&&permitted("ai.command.view");
 const canConfigure=canView&&isOwner&&limits.pathLevel(path)>=2&&permitted("ai.command.configure");
 if(!canView||(mode==="configure"&&!canConfigure)||(mode==="operate"&&(limits.pathLevel(path)<2||!permitted("ai.command.operate")))||
  (mode==="approve"&&(!isOwner||limits.pathLevel(path)<2||!permitted("ai.command.approve"))))
  throw aiCommandFail(403,"AI Command Center permission required");
 const tables=await db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name IN (${schemaTables.map(()=>"?").join(",")})`).bind(...schemaTables).all<{name:string}>();
 const installed=schemaTables.every(name=>tables.results.some(t=>t.name===name));
 const row=installed?await db.prepare("SELECT enabled,control_level,provider_dispatch_enabled,allow_paid,accept_global_solutions,smart_noc_sync_enabled,field_guide_enabled,quota_warn_percent,revision FROM ai_command_settings WHERE tenant_id=?").bind(tenant).first<AiCommandSettings>():null;
 const settings:AiCommandSettings={...aiCommandDefaults,...row};
 const globalSolutionsGranted=env.PAYMENT_POLICY_MODE!=="central_managed"||grants.has(policy["feature.ai_global_noc"]);
 if(!globalSolutionsGranted)settings.accept_global_solutions=0;
 if(mode!=="configure"){
  if(!installed)throw aiCommandFail(503,"AI Command Center schema not installed");
  if(settings.enabled!==1)throw aiCommandFail(403,"AI Command Center is disabled");
 }
 return {env,db,tenant,actor,installed,settings,canConfigure,globalSolutionsGranted};
}
export type AiCommandScope=Awaited<ReturnType<typeof aiCommandScope>>;
export function requireAiSchema(scope:AiCommandScope){
 if(!scope.installed)throw aiCommandFail(503,"AI Command Center schema not installed");
}
export async function ensureAiSettings(scope:AiCommandScope){
 requireAiSchema(scope);
 await scope.db.prepare("INSERT INTO ai_command_settings(tenant_id) VALUES(?) ON CONFLICT(tenant_id) DO NOTHING").bind(scope.tenant).run();
}
