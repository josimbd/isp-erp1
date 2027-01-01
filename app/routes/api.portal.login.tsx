import {loginLocationRequired} from "../lib/login-location.server";
import type {ActionFunctionArgs} from "react-router";
import {getStaffSession,expiredSessionCookie,hasPermission,type AuthEnv} from "../lib/auth.server";
import {STAFF_START_PAGES} from "../lib/login-landing";
import {dueForPortal} from "../lib/billing-portal.server";
import {expiredClientSessionCookie,getClientSession} from "../lib/client-auth.server";
import {action as resolveAccount} from "./api.mobile.unified-login";

// Public, account-independent hint only. Both POST handlers check the current
// installation policy again, including when the page was opened before a change.
export async function loader({context}:import("react-router").LoaderFunctionArgs) {
 const locationRequired=await loginLocationRequired(context.cloudflare.env as AuthEnv).catch(()=>true);
 return Response.json({locationRequired},{headers:{"Cache-Control":"private, no-store"}});
}

// First page this role can open. Any lookup problem falls back to the profile.
async function startPage(env:AuthEnv,staff:NonNullable<Awaited<ReturnType<typeof getStaffSession>>>){
 try{
  const {cascade}=await import("../lib/cascade.server"),rights=await cascade(env,staff);
  return STAFF_START_PAGES.find(path=>rights.pathLevel(path)>0)??"/my-profile";
 }catch{return "/my-profile";}
}

export async function action(args:ActionFunctionArgs) {
 const requestHeaders=new Headers(args.request.headers);
 requestHeaders.delete("X-Jupiter-Mobile");
 const response=await resolveAccount({...args,request:new Request(args.request,{headers:requestHeaders})});
 if(!response.ok)return response;
 const {kind}=await response.json() as {kind:"client"|"staff"};
 const headers=new Headers(response.headers);
 let next="/client";
 const env=args.context.cloudflare.env as AuthEnv & {PPPOE_BILL_DUE_NOTICE_ENABLED?:string};
 if(kind==="client"){
   // Use the new session only. A notice lookup failure must not break login.
   try{
     const cookie=headers.get("Set-Cookie")?.split(";")[0];
     const client=cookie?await getClientSession(env,new Request(args.request.url,{headers:{Cookie:cookie}})):null;
     if(client&&await dueForPortal(env,client.customerId))next="/internet-expired";
   }catch{/* Optional notice unavailable; keep authenticated portal accessible. */}
 }
 if(kind==="staff"){
   // Read only the newly authenticated account, even if the browser used another account earlier.
   const cookie=headers.get("Set-Cookie")?.split(";")[0];
   const staff=cookie?await getStaffSession(args.context.cloudflare.env as AuthEnv,new Request(args.request.url,{headers:{Cookie:cookie}}),false,{throwOnError:true}):null;
   if(!staff)return Response.json({success:false,error:"Please try signing in again."},{status:503,headers:{"Cache-Control":"no-store"}});
   const admin=staff.role==="admin"||staff.role==="super_admin"||staff.permissions.includes("*");
   next=(env as {ISP_PRODUCT_MODE?:string}).ISP_PRODUCT_MODE==="monitoring"?"/network/nms":admin?"/":hasPermission(staff,"branches.manage")?"/pop/list":hasPermission(staff,"dashboard.view")?"/":await startPage(env,staff);
 }
 const previousCookie=kind==="client"?"jupiter_session":"jupiter_client_session";
 if((args.request.headers.get("Cookie")||"").split(";").some(value=>value.trim().startsWith(previousCookie+"="))){
   headers.append("Set-Cookie",kind==="client"?expiredSessionCookie():expiredClientSessionCookie());
 }
 return Response.json({success:true,next},{headers});
}
