import type { ActionFunctionArgs } from "react-router";
import { getStaffSession,SessionReadUnavailable,isSameOrigin,readSessionToken,expiredSessionCookie,sessionCookie,type AuthEnv } from "../lib/auth.server";
import {clientSessionCookie,getClientSession,readClientSessionToken} from "../lib/client-auth.server";

import {issueContinuity,hasContinuity,clearContinuity} from "../lib/session-continuity.server";
export async function action({request,context}:ActionFunctionArgs){
 const headers=new Headers({"Cache-Control":"no-store"});
 if(request.method!=="POST")return Response.json({success:false},{status:405,headers});
 if(!isSameOrigin(request))return Response.json({success:false},{status:403,headers});
 const env=context.cloudflare.env as AuthEnv;
 const isClient=new URL(request.url).pathname.startsWith("/api/client/");
 const kind=isClient?"client":"staff",token=isClient?readClientSessionToken(request):readSessionToken(request);
 try {
   const session=isClient?await getClientSession(env,request,{touch:true,throwOnError:true}):await getStaffSession(env,request,true,{throwOnError:true});
   if(!session){
    if(!isClient&&!request.headers.has("Authorization"))headers.append("Set-Cookie",expiredSessionCookie());
    headers.append("Set-Cookie",clearContinuity(kind));return Response.json({success:false,should_logout:true},{status:401,headers})}
   if(token&&!request.headers.has("Authorization"))headers.set("Set-Cookie",isClient?clientSessionCookie(token):sessionCookie(token));
   await issueContinuity(env,request,kind,token,headers);
   return Response.json({success:true},{headers});
 } catch(error) {
   if(error instanceof SessionReadUnavailable&&await hasContinuity(env,request,kind,token))return Response.json({success:true,session_state:"grace"},{headers});
   return Response.json({success:false,retryable:true},{status:503,headers});
 }
}
