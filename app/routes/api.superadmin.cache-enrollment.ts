import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {cacheScope,cacheInput,cacheJson,cacheFail,type CacheEnv} from "../lib/cache-server/identity.server";
import {enrollmentMetadata,manageEnrollment} from "../lib/cache-server/enrollment.server";
export async function loader(args:LoaderFunctionArgs){
 try{const scope=await cacheScope(args.context.cloudflare.env as CacheEnv,args.request,"license");
  return cacheJson({success:true,intents:await enrollmentMetadata(scope),crossTenantSupported:false});
 }catch(error){return error instanceof Response?error:cacheFail(503,"Enrollment management unavailable");}
}
export async function action(args:ActionFunctionArgs){
 try{const scope=await cacheScope(args.context.cloudflare.env as CacheEnv,args.request,"license");
  return cacheJson(await manageEnrollment(scope,await cacheInput(args.request,true,4096)));
 }catch(error){return error instanceof Response?error:cacheFail(503,"Enrollment management unavailable");}
}
