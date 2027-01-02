import {hubStatus} from "../lib/system-hub-access.server";
import {isLicenseAuthority,type LicenseEnv} from "../lib/commercial-license-config.server";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {canKeepChannels,channelStatus,saveChannel,type OtpEnv} from "../lib/otp-settings.server";

const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"};
const reply=(body:object,status=200)=>Response.json(body,{status,headers});
async function owner(request:Request,env:AuthEnv){
 const actor=await getStaffSession(env,request);
 return actor&&hasPermission(actor,"roles.manage")?actor:null;
}
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv&OtpEnv;
 if(!await owner(request,env))return reply({error:"Not allowed."},403);
 return reply({ready:canKeepChannels(env),saved:await channelStatus(env)});
}
export async function action({request,context}:ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv&OtpEnv;
 if(request.method!=="POST"||!isSameOrigin(request))return reply({error:"Not allowed."},403);
 const actor=await owner(request,env);
 if(!actor)return reply({error:"Not allowed."},403);
 const text=await request.text();
 if(text.length>4000)return reply({error:"Too long."},413);
 let body:{kind?:unknown;values?:unknown};
 try{body=JSON.parse(text);}catch{return reply({error:"Invalid request."},400);}
 if(body.kind==="email"&&isLicenseAuthority(env as LicenseEnv,request)){
  const hub=await hubStatus(env,request).catch(()=>null);
  if(!hub?.status.unlocked)return reply({error:"Unlock System Hub first."},403);
 }
 const status=await saveChannel(env,actor.staffId,body.kind,body.values);
 return status===200?reply({saved:await channelStatus(env)}):reply({error:status===503?"Secure storage is not set up.":"Check the values."},status);
}
