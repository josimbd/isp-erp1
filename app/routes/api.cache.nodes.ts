import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {cacheScope,cacheJson,cacheFail,cacheInput,type CacheEnv} from "../lib/cache-server/identity.server";
import {cacheNodes,mutateCacheNode} from "../lib/cache-server/backend.server";
export async function loader(args:LoaderFunctionArgs){
 try{const env=args.context.cloudflare.env as CacheEnv;
  let scope;try{scope=await cacheScope(env,args.request,"manage");}catch(error){if(!(error instanceof Response)||error.status!==403)throw error;scope=await cacheScope(env,args.request,"read");}
  return cacheJson({success:true,settings:scope.settings,enabled:scope.settings.enabled===1,installed:scope.installed,canManage:scope.canManage,nodes:await cacheNodes(scope)});
 }catch(error){return error instanceof Response?error:cacheFail(503,"Cache nodes unavailable");}
}
export async function action(args:ActionFunctionArgs){
 try{const env=args.context.cloudflare.env as CacheEnv,scope=await cacheScope(env,args.request,"manage"),input=await cacheInput(args.request);
  await mutateCacheNode(scope,input);
  const latest=await cacheScope(env,args.request,"manage");
  return cacheJson({success:true,settings:latest.settings,nodes:await cacheNodes(latest)});
 }catch(error){return error instanceof Response?error:cacheFail(503,"Unable to save cache node");}
}
