import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {aiCommandScope,aiCommandJson,aiCommandFail,aiCommandInput,type AiCommandEnv} from "../lib/ai-command/identity.server";
import {aiStorageForAuthorizedRequest} from "../lib/ai-storage-module.server";
export async function loader(args:LoaderFunctionArgs){try{
 const scope=await aiCommandScope(args.context.cloudflare.env as AiCommandEnv,args.request,"configure");
 const {aiStorageState}=await aiStorageForAuthorizedRequest(scope);
 return aiCommandJson(await aiStorageState(scope));
}catch(error){return error instanceof Response?error:aiCommandFail(503,"AI storage unavailable");}}
export async function action(args:ActionFunctionArgs){try{
 const input=await aiCommandInput(args.request,32768),scope=await aiCommandScope(args.context.cloudflare.env as AiCommandEnv,args.request,"configure");
 const {aiStorageState,aiStorageWrite}=await aiStorageForAuthorizedRequest(scope);
 await aiStorageWrite(scope,input);return aiCommandJson(await aiStorageState(scope));
}catch(error){return error instanceof Response?error:aiCommandFail(503,"Unable to save AI storage");}}
