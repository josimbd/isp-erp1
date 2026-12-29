import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {cacheScope,cacheInput,cacheFail,type CacheEnv} from "../lib/cache-server/identity.server";
import {manageEnrollment} from "../lib/cache-server/enrollment.server";
export function loader(_args:LoaderFunctionArgs){
 return cacheFail(405,"Use an authenticated same-origin POST to issue a one-time enrollment descriptor");
}
export async function action(args:ActionFunctionArgs){
 try{
  const os=args.params.os;if(os!=="windows"&&os!=="ubuntu")return cacheFail(404,"Unsupported cache installer OS");
  const scope=await cacheScope(args.context.cloudflare.env as CacheEnv,args.request,"license");
  const input=await cacheInput(args.request,true,4096);
  if(input.operation!=="issue")return cacheFail(400,"Only one-time enrollment issue is supported");
  const url=new URL(args.request.url);
  if(url.protocol!=="https:"||url.username||url.password||args.request.headers.get("Origin")!==url.origin)
   return cacheFail(403,"Verified current HTTPS origin required");
  const result=await manageEnrollment(scope,input);
  if(!("enrollment_grant" in result))return cacheFail(503,"Enrollment descriptor unavailable");
  return new Response(JSON.stringify({
   schema_version:1,os,erp_origin:url.origin,enrollment_endpoint:"/api/cache/enroll",
   enrollment_grant:result.enrollment_grant,intent_id:result.intent_id,node_id:result.node_id,expires_at:result.expires_at,
  }),{headers:{"Content-Type":"application/json; charset=utf-8","Content-Disposition":'attachment; filename="cache-enrollment-'+os+'.json"',
   "Cache-Control":"private, no-store, max-age=0","Pragma":"no-cache","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"}});
 }catch(error){return error instanceof Response?error:cacheFail(503,"Enrollment descriptor unavailable");}
}
