import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {cacheScope,cacheJson,cacheFail,cacheInput,type CacheEnv} from "../lib/cache-server/identity.server";
import {cacheRules,mutateCacheRule} from "../lib/cache-server/backend.server";
export async function loader(args:LoaderFunctionArgs){
 try{const env=args.context.cloudflare.env as CacheEnv;
  let scope;try{scope=await cacheScope(env,args.request,"manage");}catch(error){if(!(error instanceof Response)||error.status!==403)throw error;scope=await cacheScope(env,args.request,"read");}
  return cacheJson({success:true,rules:await cacheRules(scope)});
 }catch(error){return error instanceof Response?error:cacheFail(503,"Cache rules unavailable");}
}
export async function action(args:ActionFunctionArgs){
 try{const scope=await cacheScope(args.context.cloudflare.env as CacheEnv,args.request,"manage"),input=await cacheInput(args.request);
  await mutateCacheRule(scope,input);return cacheJson({success:true,rules:await cacheRules(scope)});
 }catch(error){return error instanceof Response?error:cacheFail(503,"Unable to save cache rule");}
}
