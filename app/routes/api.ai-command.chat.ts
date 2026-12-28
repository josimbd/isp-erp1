import type {ActionFunctionArgs} from "react-router";
import type {AuthEnv} from "../lib/auth.server";
import {aiCommandScope} from "../lib/ai-command/identity.server";
import {localFailure,localJson,readLocalJson,runLocalChat} from "../lib/ai-command/local-brain.server";
export async function action({request,context}:ActionFunctionArgs) { try {
 const body=await readLocalJson(request);
 const scope=await aiCommandScope(context.cloudflare.env as AuthEnv,request,"operate");
 return localJson(await runLocalChat(scope,body));
} catch(error) { return localFailure(error); } }
