import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {hubAction,hubStatus,hubHeaders,type HubEnv} from "../lib/system-hub-access.server";
import {canManageLicenses} from "../lib/commercial-license-registry.server";
import {hasPermission} from "../lib/auth.server";
import {hubProjection,hubSection,hubAuditReview,releaseTrackerUrl} from "../lib/system-hub-projections.server";
const unavailable=(e:unknown)=>e instanceof Response?e:Response.json({ok:false},{status:503,headers:hubHeaders});
export async function loader({context,request}:LoaderFunctionArgs){
 try{
  const {c,status}=await hubStatus(context.cloudflare.env as HubEnv,request);
  if(!status.unlocked)return Response.json({ok:false,status},{status:403,headers:hubHeaders});
  const section=hubSection(new URL(request.url).searchParams.get("section"));
  if(section==="release-tracker"&&!releaseTrackerUrl(c.env.SYSTEM_HUB_RELEASE_TRACKER_URL)||section==="licenses"&&!await canManageLicenses(c.env,request,c.actor)||section==="module-health"&&!hasPermission(c.actor,"roles.manage"))return Response.json({ok:false},{status:403,headers:hubHeaders});
  return Response.json({ok:true,projection:await hubProjection(c,section)},{headers:hubHeaders});
 }catch(e){return unavailable(e);}
}
export async function action({context,request}:ActionFunctionArgs){
 try{return await hubAction(context.cloudflare.env as HubEnv,request,hubAuditReview);}catch(e){return unavailable(e);}
}
