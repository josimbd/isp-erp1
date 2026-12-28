import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {cacheScope,cacheJson,cacheFail,cacheInput,type CacheEnv} from "../lib/cache-server/identity.server";
import {cacheLicenses,mutateCacheLicense,cacheNodes} from "../lib/cache-server/backend.server";
export async function loader(args:LoaderFunctionArgs){
 try{const scope=await cacheScope(args.context.cloudflare.env as CacheEnv,args.request,"license");
  return cacheJson({success:true,tenant_id:scope.ispId,installed:scope.installed,crossTenantSupported:false,licenses:await cacheLicenses(scope),nodes:await cacheNodes(scope)});
 }catch(error){return error instanceof Response?error:cacheFail(503,"Cache license management unavailable");}
}
export async function action(args:ActionFunctionArgs){
 try{const scope=await cacheScope(args.context.cloudflare.env as CacheEnv,args.request,"license"),input=await cacheInput(args.request);
  const once=await mutateCacheLicense(scope,input);
  return cacheJson({success:true,...once,tenant_id:scope.ispId,crossTenantSupported:false,licenses:await cacheLicenses(scope)});
 }catch(error){return error instanceof Response?error:cacheFail(503,"Unable to update cache license");}
}
