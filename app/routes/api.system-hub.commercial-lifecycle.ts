import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {lifecycleContext,lifecycleProjection,lifecycleAction,lifecycleReply,lifecycleFail} from "../lib/commercial-lifecycle/review.server";
import type {HubEnv} from "../lib/system-hub-access.server";
export async function loader(args:LoaderFunctionArgs){
 try{const c=await lifecycleContext(args.context.cloudflare.env as HubEnv,args.request);
  return lifecycleReply(await lifecycleProjection(c,new URL(args.request.url)));
 }catch(error){return error instanceof Response?error:lifecycleFail(503,"Commercial lifecycle review unavailable");}
}
export async function action(args:ActionFunctionArgs){
 try{return await lifecycleAction(args.context.cloudflare.env as HubEnv,args.request);}
 catch(error){return error instanceof Response?error:lifecycleFail(503,"Commercial lifecycle review unavailable");}
}
