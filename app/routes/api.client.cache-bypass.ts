import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router";
import type {AuthEnv} from "../lib/auth.server";
import {cacheInput,cacheJson,cacheFail} from "../lib/cache-server/identity.server";
import {clientBypassAccess,readBypass,requestBypass,parseBypassRequest} from "../lib/cache-server/client-bypass.server";
export async function loader({request,context}:LoaderFunctionArgs){
 try{return cacheJson({success:true,bypass:await readBypass(await clientBypassAccess(context.cloudflare.env as AuthEnv,request,false))});}
 catch(error){return error instanceof Response?error:cacheFail(503,"Cache bypass unavailable");}
}
export async function action({request,context}:ActionFunctionArgs){
 // Customer session cookies also require same-origin CSRF protection.
 try{const input=parseBypassRequest(await cacheInput(request));const scope=await clientBypassAccess(context.cloudflare.env as AuthEnv,request,true);return cacheJson({success:true,bypass:await requestBypass(scope,input)});}
 catch(error){return error instanceof Response?error:cacheFail(503,"Cache bypass unavailable");}
}
