import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {tenantSettingsAdmin} from "../lib/master-settings-access.server";
import {isPortalSection} from "../lib/portal-sections";
import {hiddenPortalSections,PORTAL_SECTIONS_KEY} from "../lib/portal-sections.server";

const reply=(body:Record<string,unknown>,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
async function administrator(env:AuthEnv,request:Request){
 const staff=await getStaffSession(env,request);
 return staff&&await tenantSettingsAdmin(env,staff)?staff:null;
}
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 if(!await administrator(env,request))return reply({success:false,error:"Administrator permission required"},403);
 return reply({success:true,hidden:await hiddenPortalSections(env.DB)});
}
export async function action({context,request}:ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 if(request.method!=="POST"||!isSameOrigin(request))return reply({success:false,error:"Invalid request"},403);
 const staff=await administrator(env,request);
 if(!staff)return reply({success:false,error:"Administrator permission required"},403);
 const body=await request.json().catch(()=>null) as {section?:unknown;visible?:unknown}|null;
 if(!body||!isPortalSection(body.section)||typeof body.visible!=="boolean")return reply({success:false,error:"Choose a portal section and ON or OFF"},400);
 const before=await hiddenPortalSections(env.DB),hidden=body.visible?before.filter(s=>s!==body.section):[...new Set([...before,body.section])];
 await env.DB.batch([
  env.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now')").bind(PORTAL_SECTIONS_KEY,JSON.stringify(hidden)),
  env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'client_portal.section.toggle','settings','client_portal',?,?,?)").bind(staff.staffId,body.section,JSON.stringify({hidden:before}),JSON.stringify({hidden}))
 ]);
 return reply({success:true,hidden});
}
