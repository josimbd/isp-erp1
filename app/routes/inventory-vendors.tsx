import {redirect,type LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";
import {inventoryGlobalAccess} from "../lib/inventory-workspace-scope.server";

export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 const actor=await getStaffSession(env,request,false,{throwOnError:true});
 if(!actor||!hasPermission(actor,"inventory.manage")||!await inventoryGlobalAccess(env,actor))
   throw new Response("Inventory vendor permission required",{status:actor?403:401,headers:{"Cache-Control":"private, no-store"}});
 return redirect("/modules/inventory?tab=vendors",{headers:{"Cache-Control":"private, no-store"}});
}
