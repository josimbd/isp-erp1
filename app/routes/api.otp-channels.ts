import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,readSessionToken,digestHex,type AuthEnv} from "../lib/auth.server";
import {canKeepChannels,channelStatus,saveChannel,type OtpEnv} from "../lib/otp-settings.server";

import {managedOtpEmail,managedOtpEmailStatus,saveManagedOtpEmail,type CodeEnv} from "../lib/send-code.server";

type Env=AuthEnv&OtpEnv&CodeEnv;
const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"};
const reply=(body:object,status=200)=>Response.json(body,{status,headers});
async function owner(request:Request,env:AuthEnv){
 const actor=await getStaffSession(env,request);
 return actor&&hasPermission(actor,"roles.manage")?actor:null;
}
async function state(env:Env,actor:{role:string}){
 const managed=managedOtpEmail(env);
 const managedEmail=managed&&actor.role==="super_admin"&&env.STAFF_SESSION_D1_MODE==="authoritative"?await managedOtpEmailStatus(env):undefined;
 return {ready:canKeepChannels(env),saved:await channelStatus(env),legacyEmailAllowed:!managed,...(managedEmail?{managedEmail}: {})};
}
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as Env;
 const actor=await owner(request,env);
 if(!actor)return reply({error:"Not allowed."},403);
 return reply(await state(env,actor));
}
export async function action({request,context}:ActionFunctionArgs){
 const env=context.cloudflare.env as Env;
 if(request.method!=="POST"||!isSameOrigin(request))return reply({error:"Not allowed."},403);
 const actor=await owner(request,env);
 if(!actor)return reply({error:"Not allowed."},403);
 const text=await request.text();
 if(text.length>4000)return reply({error:"Too long."},413);
 let body:{kind?:unknown;values?:unknown};
 try{body=JSON.parse(text);if(!body||typeof body!=="object"||Array.isArray(body))throw Error("Invalid request");}catch{return reply({error:"Invalid request."},400);}
 if(body.kind==="managed_email"){
  const token=readSessionToken(request);
  if(actor.role!=="super_admin"||!token||!managedOtpEmail(env)||env.STAFF_SESSION_D1_MODE!=="authoritative")return reply({error:"Not allowed."},403);
  const status=await saveManagedOtpEmail(env,actor.staffId,await digestHex(token),body.values);
  return status===200?reply(await state(env,actor)):reply({error:status===409?"Settings changed. Please reload.":status===503?"Email settings are unavailable.":"Check the provider and limit."},status);
 }
 if(body.kind==="email"&&managedOtpEmail(env))return reply({error:"Use the managed Email settings."},403);
 const status=await saveChannel(env,actor.staffId,body.kind,body.values);
 return status===200?reply(await state(env,actor)):reply({error:status===503?"Secure storage is not set up.":"Check the values."},status);
}
