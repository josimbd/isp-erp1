import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {hubAction,hubStatus,hubHeaders,type HubEnv} from "../lib/system-hub-access.server";
import {hubProjection,hubSection,hubAuditReview} from "../lib/system-hub-projections.server";
const unavailable=(e:unknown)=>e instanceof Response?e:Response.json({ok:false},{status:503,headers:hubHeaders});
export async function loader({context,request}:LoaderFunctionArgs){
 try{
  const {c,status}=await hubStatus(context.cloudflare.env as HubEnv,request);
  if(!status.unlocked)return Response.json({ok:false,status},{status:403,headers:hubHeaders});
  if(new URL(request.url).searchParams.get("open")==="release-tracker"){
   const {readReleaseTracker}=await import("../lib/system-hub-tracker.server");
   const tracker=await readReleaseTracker(c);
   if(!tracker?.enabled)return new Response(null,{status:404,headers:hubHeaders});
   return new Response(null,{status:302,headers:{...hubHeaders,Location:tracker.url,"Referrer-Policy":"no-referrer"}});
  }
  return Response.json({ok:true,projection:await hubProjection(c,hubSection(new URL(request.url).searchParams.get("section")))},{headers:hubHeaders});
 }catch(e){return unavailable(e);}
}
export async function action({context,request}:ActionFunctionArgs){
 try{return await hubAction(context.cloudflare.env as HubEnv,request,hubAuditReview);}catch(e){return unavailable(e);}
}
