import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession} from "../lib/auth.server";
import {joslinkLicenseAction,type JoslinkEnv} from "../lib/joslink-commercial-provisioning.server";
async function run({context,request}:LoaderFunctionArgs|ActionFunctionArgs){
 const env=context.cloudflare.env as JoslinkEnv;
 try{
  const actor=await getStaffSession(env,request,false,{throwOnError:true});
  if(!actor)return Response.json({ok:false},{status:401,headers:{"Cache-Control":"private,no-store"}});
  return await joslinkLicenseAction(env,request,actor);
 }catch{return Response.json({ok:false},{status:503,headers:{"Cache-Control":"private,no-store"}});}
}
export const loader=run;
export const action=run;
