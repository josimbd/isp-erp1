import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import type {AuthEnv} from "../lib/auth.server";
import {aiCommandScope} from "../lib/ai-command/identity.server";
import {approveLocalMemory,draftLocalMemory,localFailure,localJson,readLocalMemory,readLocalJson,localError,toggleLocalMemory} from "../lib/ai-command/local-brain.server";
export async function loader({request,context}:LoaderFunctionArgs) { try {
 const scope=await aiCommandScope(context.cloudflare.env as AuthEnv,request,"read");
 return localJson({success:true,solutions:await readLocalMemory(scope)});
} catch(error) {return localFailure(error);} }
export async function action({request,context}:ActionFunctionArgs) { try {
 const body=await readLocalJson(request);
 if(body.operation!=="draft"&&body.operation!=="approve"&&body.operation!=="toggle")localError(400,"Unknown operation.");
 const scope=await aiCommandScope(context.cloudflare.env as AuthEnv,request,body.operation==="draft"?"operate":"approve");
 if(body.operation==="toggle")return localJson({success:true,knowledge:await toggleLocalMemory(scope,body)});
 const solution=body.operation==="approve"?await approveLocalMemory(scope,body):await draftLocalMemory(scope,body);
 return localJson({success:true,solution});
} catch(error) {return localFailure(error);} }
