import {redirect,type LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";
import {tenantSettingsAdmin} from "../lib/master-settings-access.server";
import {isSmsModuleEnabled} from "../lib/sms";

const headers={"Cache-Control":"private, no-store"};
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,actor=await getStaffSession(env,request);
 if(!actor)throw new Response("Unauthorized",{status:401,headers});
 const allowed=hasPermission(actor,"roles.manage")&&await tenantSettingsAdmin(env,actor);
 return redirect(allowed&&await isSmsModuleEnabled(env.DB)?"/modules/sms":"/modules/settings",{headers});
}
export default function SmsManagementPage(){return null;}
