import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {cacheScope,cacheInput,cacheJson,cacheFail,type CacheEnv} from "../lib/cache-server/identity.server";
import {cacheStorageView,saveCacheStorageSelection} from "../lib/cache-server/storage-selection.server";
export async function loader(args:LoaderFunctionArgs){
 try{const scope=await cacheScope(args.context.cloudflare.env as CacheEnv,args.request,"manage");
  return cacheJson(await cacheStorageView(scope,new URL(args.request.url).searchParams.get("node_id")));
 }catch(error){return error instanceof Response?error:cacheFail(503,"Storage inventory unavailable");}
}
export async function action(args:ActionFunctionArgs){
 try{const scope=await cacheScope(args.context.cloudflare.env as CacheEnv,args.request,"manage");
  return cacheJson(await saveCacheStorageSelection(scope,await cacheInput(args.request,true,8192)));
 }catch(error){return error instanceof Response?error:cacheFail(503,"Storage selection unavailable");}
}
