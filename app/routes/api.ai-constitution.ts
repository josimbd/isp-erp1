import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router";
import {activeRules,privateHeaders,type ConstitutionEnv} from "../lib/ai-constitution.server";
export async function loader({context,request}:LoaderFunctionArgs){
 try{return Response.json(await activeRules(context.cloudflare.env as ConstitutionEnv,request),{headers:privateHeaders});}
 catch(error){return Response.json({error:"Private rules unavailable"},{status:error instanceof Response?error.status:503,headers:privateHeaders});}
}
export function action(_args:ActionFunctionArgs){return Response.json({error:"Read only"},{status:405,headers:{...privateHeaders,Allow:"GET"}});}
