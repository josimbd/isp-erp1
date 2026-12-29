import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {aiCommandScope,aiCommandJson,aiCommandFail,aiCommandInput,type AiCommandEnv} from "../lib/ai-command/identity.server";
import {aiProviderPresets} from "../lib/ai-command/compatible-connector-policy";
import {aiCommandProviders,applyAiProviderOperation} from "../lib/ai-command/providers.server";
export async function loader(args:LoaderFunctionArgs){
 try{
  const scope=await aiCommandScope(args.context.cloudflare.env as AiCommandEnv,args.request,"configure");
  return aiCommandJson({success:true,presets:aiProviderPresets,providers:await aiCommandProviders(scope)});
 }catch(error){return error instanceof Response?error:aiCommandFail(503,"AI provider metadata unavailable");}
}
export async function action(args:ActionFunctionArgs){
 try{
  const input=await aiCommandInput(args.request,40000);
  const scope=await aiCommandScope(args.context.cloudflare.env as AiCommandEnv,args.request,"configure");
  await applyAiProviderOperation(scope,input);
  return aiCommandJson({success:true,presets:aiProviderPresets,providers:await aiCommandProviders(scope)});
 }catch(error){return error instanceof Response?error:aiCommandFail(503,"Unable to save AI provider");}
}
