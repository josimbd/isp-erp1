import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {cacheInstallation,cacheJson,cacheFail,cacheInput,type CacheEnv} from "../lib/cache-server/identity.server";
import {cacheSyncLicense,cacheSync} from "../lib/cache-server/backend.server";
export function loader(_args:LoaderFunctionArgs){return cacheFail(405,"POST required");}
export async function action(args:ActionFunctionArgs){
 try{const scope=await cacheInstallation(args.context.cloudflare.env as CacheEnv),license=await cacheSyncLicense(scope,args.request);
  return cacheJson(await cacheSync(scope,license,await cacheInput(args.request,false)));
 }catch(error){
  if(error instanceof Response){if(error.status===401||error.status===403)return cacheJson({success:false,license_valid:false,error:"Cache license unavailable"},401);return error;}
  return cacheJson({success:false,error:"Cache telemetry unavailable"},503);
 }
}
