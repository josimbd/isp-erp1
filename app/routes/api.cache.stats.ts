import type {LoaderFunctionArgs} from "react-router";
import {cacheScope,cacheJson,cacheFail,type CacheEnv} from "../lib/cache-server/identity.server";
import {cacheStats} from "../lib/cache-server/backend.server";
export async function loader(args:LoaderFunctionArgs){
 try{const env=args.context.cloudflare.env as CacheEnv;
  let scope;try{scope=await cacheScope(env,args.request,"manage");}catch(error){if(!(error instanceof Response)||error.status!==403)throw error;scope=await cacheScope(env,args.request,"read");}
  return cacheJson({success:true,...await cacheStats(scope,new URL(args.request.url))});
 }catch(error){return error instanceof Response?error:cacheFail(503,"Cache statistics unavailable");}
}
