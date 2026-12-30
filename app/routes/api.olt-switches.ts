import {configureInspector,inspectorStatus,routerInspectorInfo,configureRouterInspector} from "../lib/oracle-inspector.server";
import {ownDevice} from "../lib/olt-switch-inventory.server";
import {canManageCollector,canOperateCollector} from "../lib/collector-profiles.server";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {isSameOrigin} from "../lib/auth.server";
import {inspect,inventory,staffScope,type OltEnv} from "../lib/olt-switch-inventory.server";
import {oltTypeTemplates,probeDefaults,validProfile,type Profile} from "../lib/olt-switch";
import type {Scope} from "../lib/olt-switch-inventory.server";
import {mutate} from "../lib/olt-switch-commands.server";
export const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
export function fault(e:unknown){
 if(e instanceof Response)return e;
 if(String(e).includes("UNIQUE constraint failed"))return reply({error:"Device or operation already exists."},409);
 console.error("OLT/switch operation failed",e instanceof Error?e.name:"storage error");return reply({error:"Device management temporarily unavailable."},503);
}
const canUseProfiles=(s:Scope)=>s.grant("olt","view")&&!s.disabled.includes("action.vendor_profiles");
const canCreateProfile=(s:Scope)=>canUseProfiles(s)&&s.access.head&&s.grant("olt","add")&&!s.disabled.includes("action.add");
type StoredProfile={profile_key:string; label:string; template_key:string|null; notes:string; oid_map:string; preset:number};
async function profiles(db:D1Database,tenant:string){
 const list=()=>db.prepare(`SELECT profile_key,label,template_key,notes,oid_map,created_by IS NULL AS preset
   FROM network_olt_vendor_profiles WHERE tenant_id=? ORDER BY preset DESC,label COLLATE NOCASE`).bind(tenant).all<StoredProfile>();
 let {results}=await list();
 if(!results.some(p=>p.preset)){
   await db.prepare(`INSERT OR IGNORE INTO network_olt_vendor_profiles(tenant_id,profile_key,label,template_key,notes,oid_map)
     SELECT ?,profile_key,label,profile_key,notes,oid_map FROM network_olt_mib_templates`).bind(tenant).run();
   results=(await list()).results;
 }
 const saved=results.map(({oid_map,...p})=>({...p,profile:JSON.parse(oid_map) as Profile}));
 const byKey=new Map(saved.map(p=>[p.profile_key,p]));
 const standard=Object.fromEntries(Object.entries(byKey.get("ECOM_GPON")?.profile??probeDefaults).filter(([key,binding])=>(key.startsWith("health.")||key.startsWith("port."))&&binding.oid.startsWith("1.3.6.1.2.1.")));
 return [...saved,...Object.entries(oltTypeTemplates).filter(([key])=>!byKey.has(key)).map(([key,template])=>({
   profile_key:key,label:key,template_key:template,notes:"",preset:0,
   profile:(template&&byKey.get(template)?.profile)||standard,
 }))];
}
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const segments=(req:Request)=>new URL(req.url).pathname.split("/").slice(3).filter(Boolean).map(decodeURIComponent);
export async function loader({request,context}:LoaderFunctionArgs){
 try{const env=context.cloudflare.env as OltEnv,s=await staffScope(env,request),parts=segments(request);
 if(!parts.length)return reply(await inventory(env,s));
 if(parts.length===1&&parts[0]==="vendor-profiles"){
   if(!canUseProfiles(s))return reply({error:"Vendor profiles unavailable."},403);
   return reply({profiles:await profiles(env.DB,s.tenant),canManage:canManageCollector(env,s.actor)&&canCreateProfile(s)});
 }
 if(parts.length===2&&parts[1]==="inspect"){
   const detail=await inspect(env,s,parts[0]);
   if(/^router:[1-9]\d*$/.test(parts[0])&&await canOperateCollector(env,s.actor)){
     try{const router=await routerInspectorInfo(env,s.tenant,s.actor,Number(parts[0].slice(7)));detail.device={...detail.device,...router.device};detail.oracle=router.oracle;}
     catch(e){if(!(e instanceof Response)||e.status!==409)throw e;}
   }
   if(detail.device.canEdit&&!detail.device.readonly&&await canOperateCollector(env,s.actor))
     detail.oracle=await inspectorStatus(env,s.tenant,detail.device);
   if(detail.device.device_category==="OLT"&&detail.device.canEdit&&canUseProfiles(s)){
     const key=await env.DB.prepare("SELECT vendor_profile_key FROM network_olt_switches WHERE tenant_id=? AND id=?").bind(s.tenant,parts[0]).first<string>("vendor_profile_key");
     return reply({...detail,device:{...detail.device,vendor_profile_key:key}});
   }
   return reply(detail);
 }
 return reply({error:"Unknown device operation."},404);
 }catch(e){return fault(e)}
}
export async function action({request,context}:ActionFunctionArgs){
 try{if(!isSameOrigin(request))return reply({error:"Same-origin request required."},403);
 const env=context.cloudflare.env as OltEnv,s=await staffScope(env,request),parts=segments(request);
 let op:string;
 if(request.method==="POST"&&parts.length===2&&parts[1]==="oracle"){
   if(!await canOperateCollector(env,s.actor))return reply({error:"Collector administration permission required."},403);
   const b=await request.json().catch(()=>null);
   if(!object(b))return reply({error:"Invalid Oracle settings."},400);
   if(/^router:[1-9]\d*$/.test(parts[0]))return reply(await configureRouterInspector(env,s.tenant,s.actor,Number(parts[0].slice(7)),b));
   if(b.release_collector===true)return reply(await mutate(env,s,parts[0],"release-collector",b));
   return reply(await configureInspector(env,s.tenant,s.actor.staffId,await ownDevice(env.DB,s,parts[0]),b));
 }
 if(request.method==="POST"&&parts.length===1&&parts[0]==="vendor-profiles"){
   if(!canManageCollector(env,s.actor)||!canCreateProfile(s))return reply({error:"Vendor profile management permission required."},403);
   const b=await request.json().catch(()=>null);
   if(!object(b)||"tenant_id" in b||typeof b.label!=="string"||!b.label.trim()||b.label.trim().length>100||
     !validProfile(b.profile)||!Object.keys(b.profile).length)return reply({error:"Enter a profile name and valid OID mappings."},400);
   const template=b.template_key??null;
   if(template!==null&&(typeof template!=="string"||!await env.DB.prepare("SELECT 1 FROM network_olt_mib_templates WHERE profile_key=?").bind(template).first()))
     return reply({error:"Unknown preset template."},400);
   const key=crypto.randomUUID();
   const row=await env.DB.prepare(`INSERT INTO network_olt_vendor_profiles(tenant_id,profile_key,label,template_key,oid_map,created_by)
     VALUES(?,?,?,?,?,?) ON CONFLICT(tenant_id,label) DO NOTHING`).bind(s.tenant,key,b.label.trim(),template,JSON.stringify(b.profile),s.actor.staffId).run();
   return row.meta.changes?reply({profile_key:key},201):reply({error:"A profile with this name already exists."},409);
 }
 if(request.method==="POST"&&!parts.length||request.method==="PUT"&&parts.length===1)op="save";
 else if(request.method==="DELETE"&&parts.length===1)op="delete";
 else if(request.method==="POST"&&parts.length===2&&["enroll","test-snmp","snmp-write"].includes(parts[1]))op=parts[1];
 else return reply({error:"Unsupported device operation."},405);
 const b=await request.json().catch(()=>null);if(!object(b))return reply({error:"Invalid settings."},400);
 if(op==="save"&&"vendor_profile_key" in b){
   if(!canUseProfiles(s)||b.device_category!=="OLT")return reply({error:"Vendor profiles unavailable."},403);
   if(b.vendor_profile_key!==null){
     if(typeof b.vendor_profile_key!=="string")return reply({error:"Invalid vendor profile."},400);
     const row=(await profiles(env.DB,s.tenant)).find(p=>p.profile_key===b.vendor_profile_key);
     if(!row)return reply({error:"Vendor profile unavailable."},400);
     b.profile=row.profile;
   }
 }
 return reply(await mutate(env,s,parts[0],op,b as Record<string,unknown>,request),op==="snmp-write"||op==="test-snmp"?202:200);
 }catch(e){return fault(e)}
}
