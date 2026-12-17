import {settingsAreaAccess} from "../lib/master-settings-access.server";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {sidebarTenant} from "../lib/sidebar-store.server";
import {configuration,persist,requireUi,type UiEnv} from "../lib/ui-settings.server";
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as UiEnv;
 const actor=await requireUi(env,request,"ui.settings.export");
 if(!await settingsAreaAccess(env,actor,"ui_studio"))throw new Response("Platform settings access required",{status:403});
 const state=await configuration(env.DB,await sidebarTenant(env));
 return Response.json(state.config,{headers:{"Cache-Control":"private,no-store","Content-Disposition":"attachment; filename=jupiter-settings.json"}});
}
export async function action({context,request}:ActionFunctionArgs){
 try{const env=context.cloudflare.env as UiEnv,actor=await requireUi(env,request,"ui.customize");
 if(!await settingsAreaAccess(env,actor,"ui_studio"))throw new Response("Platform settings access required",{status:403});
 return Response.json(await persist(env,request),{headers:{"Cache-Control":"no-store"}});}
 catch(error){if(error instanceof Response)return error;
 const message=String(error instanceof Error?error.message:error).replace(/^D1_ERROR: /,"");
 const conflict=/stale|retain populated|field contains data|hide linked|UNIQUE constraint|FOREIGN KEY/i.test(message);
 return Response.json({error:conflict?"Layout changed or a referenced record is in use. Reload, or hide the item.":message.slice(0,220)},{status:conflict?409:400});}
}
