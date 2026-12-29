import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router";
import {securityAuditView,securityAuditAction} from "../lib/security-audit-monitor.server";
import type {SecurityAuditEnv} from "../lib/security-audit-vault.server";
const fail=(e:unknown)=>e instanceof Response?e:Response.json({ok:false},{status:503,headers:{"Cache-Control":"private, no-store"}});
export async function loader({context,request}:LoaderFunctionArgs){
 try{return Response.json(await securityAuditView(context.cloudflare.env as SecurityAuditEnv,request),{headers:{"Cache-Control":"private, no-store","Vary":"Cookie"}});}catch(e){return fail(e);}
}
export async function action({context,request}:ActionFunctionArgs){
 try{return await securityAuditAction(context.cloudflare.env as SecurityAuditEnv,request);}catch(e){return fail(e);}
}
