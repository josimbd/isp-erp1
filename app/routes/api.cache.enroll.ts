import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {cacheInstallation,cacheInput,cacheJson,cacheFail,type CacheEnv} from "../lib/cache-server/identity.server";
import {enrollAgent} from "../lib/cache-server/enrollment.server";
export function loader(_args:LoaderFunctionArgs){return cacheFail(405,"POST required");}
export async function action(args:ActionFunctionArgs){
 try{
  // Reject malformed grant headers before parsing or looking up tenant data.
  if(!/^Bearer enroll_[a-f0-9]{64}$/.test(args.request.headers.get("Authorization")??""))return cacheFail(401,"Enrollment grant unavailable");
  const scope=await cacheInstallation(args.context.cloudflare.env as CacheEnv);
  return cacheJson(await enrollAgent(scope,args.request,await cacheInput(args.request,false,2048)));
 }catch(error){return error instanceof Response?error:cacheFail(503,"Enrollment unavailable");}
}
