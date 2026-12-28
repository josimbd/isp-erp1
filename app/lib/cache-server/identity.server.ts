import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../auth.server";
import {installationTenant} from "../installation-identity.server";
import {centralControls} from "../enterprise-controls.server";
import {moduleAccess} from "../module-access.server";
import {cascade} from "../cascade.server";
import {platformSettingsOwner,tenantSettingsAdmin} from "../master-settings-access.server";

export type CacheEnv=AuthEnv;
export type CacheSettings={enabled:number;emergency_paused:number;revision:number};
const defaults:CacheSettings={enabled:0,emergency_paused:0,revision:1};
export const cacheJson=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"}});
export const cacheFail=(status:number,error:string)=>cacheJson({success:false,error},status);
const tableNames=["cache_module_settings","cache_nodes","cache_licenses","cache_service_rules","cache_daily_metrics","cache_sync_receipts","cache_bypass_clients","cache_system_logs"];
export async function cacheInput(request:Request,staff=true,max=32768){
 if(request.method!=="POST")throw cacheFail(405,"POST required");
 if(staff&&!isSameOrigin(request))throw cacheFail(403,"Same-origin request required");
 if(request.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")throw cacheFail(415,"JSON required");
 const reader=request.body?.getReader();if(!reader)throw cacheFail(400,"JSON object required");
 const chunks:Uint8Array[]=[];let total=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>max){await reader.cancel();throw cacheFail(413,"Request too large");}chunks.push(value);}
 const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
 const v:unknown=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));if(!v||typeof v!=="object"||Array.isArray(v))throw cacheFail(400,"JSON object required");return v as Record<string,unknown>;
 }catch(error){if(error instanceof Response)throw error;throw cacheFail(400,"Invalid JSON");}
}
export async function cacheInstallation(env:CacheEnv){
 const ispId=await installationTenant(env),db=env.DB;
 const [modules,controls]=await Promise.all([moduleAccess(env),centralControls(env)]);
 if(!modules.has("mikrotik")||(env.PAYMENT_POLICY_MODE==="central_managed"&&!["allow","default_on","default_off"].includes(controls["feature.cache_server_module"])))throw cacheFail(403,"Cache server not entitled");
 const available=await db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name IN (${tableNames.map(()=>"?").join(",")})`).bind(...tableNames).all<{name:string}>();
 const installed=tableNames.every(name=>available.results.some(r=>r.name===name));
 const settings=installed?await db.prepare("SELECT enabled,emergency_paused,revision FROM cache_module_settings WHERE isp_id=?").bind(ispId).first<CacheSettings>():null;
 return {env,db,ispId,installed,settings:{...defaults,...settings}};
}
export async function cacheScope(env:CacheEnv,request:Request,mode:"read"|"manage"|"license"){
 const actor=await getStaffSession(env,request);if(!actor)throw cacheFail(401,"Staff login required");
 const installation=await cacheInstallation(env);
 // The module is installation-wide, not yet split by branch/POP. Do not let
 // scoped staff read another branch's network inventory through this route.
 if(mode==="license"){
  if(!await platformSettingsOwner(env,actor)||!hasPermission(actor,"cache.server.license"))throw cacheFail(403,"Platform owner required; cross-tenant license management has no verified binding");
  const limits=await cascade(env,actor);if(limits.pathLevel("/settings/cache-licenses")<2||!limits.permission("cache.server.license"))throw cacheFail(403,"Cache license management permission required");
  return {...installation,actor,canManage:true};
 }
 const [admin,limits]=await Promise.all([tenantSettingsAdmin(env,actor),cascade(env,actor)]);
 const permitted=(key:string)=>hasPermission(actor,key)&&limits.permission(key);
 const view=admin&&limits.pathLevel("/network/cache-server")>=1&&permitted("cache.server.view");
 const canManage=view&&limits.pathLevel("/network/cache-server")>=2&&permitted("cache.server.manage");
 if(!view||(mode==="manage"&&!canManage)|| (mode==="read"&&installation.settings.enabled!==1))throw cacheFail(403,"Cache server permission required");
 return {...installation,actor,canManage};
}
export type CacheScope=Awaited<ReturnType<typeof cacheScope>>;
export type CacheInstallation=Awaited<ReturnType<typeof cacheInstallation>>;
export function requireCacheSchema(scope:CacheInstallation){if(!scope.installed)throw cacheFail(503,"Cache server schema not installed");}
export async function ensureCacheSettings(scope:CacheInstallation){
 requireCacheSchema(scope);await scope.db.prepare("INSERT INTO cache_module_settings(isp_id) VALUES(?) ON CONFLICT(isp_id) DO NOTHING").bind(scope.ispId).run();
}
