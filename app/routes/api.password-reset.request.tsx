import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {isSameOrigin} from "../lib/auth.server";
import {allowAttempt,deliverRecovery,recoveryChannels,type RecoveryEnv} from "../lib/account-recovery.server";

const reply=(body:Record<string,unknown>,status=200,headers:Record<string,string>={})=>Response.json(body,{status,headers:{"Cache-Control":"no-store",...headers}});

/** Which methods this ISP has switched on. Says nothing about any account. */
export async function loader({context}:LoaderFunctionArgs){
 return reply(await recoveryChannels(context.cloudflare.env as RecoveryEnv));
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST")return reply({success:false,error:"Method not allowed"},405);
 if(!isSameOrigin(request))return reply({success:false,error:"Invalid request origin"},403);
 const env=context.cloudflare.env as RecoveryEnv;
 let body:{purpose?:unknown;identity?:unknown}|null;try{body=await request.json() as typeof body;}catch{return reply({success:false,error:"Invalid request"},400);}
 const purpose=body?.purpose==="login_id"?"login_id":"password",identity=typeof body?.identity==="string"?body.identity.trim():"";
 if(!identity||identity.length>254)return reply({success:false,error:"Enter your user ID, mobile number or email."},400);
 const channels=await recoveryChannels(env);
 if(!channels.sms&&!channels.email&&!channels.telegram)return reply({success:false,error:"Self-service recovery is not switched on yet. Please contact your ISP office."},503);
 if(!await allowAttempt(env.DB,identity,request.headers.get("CF-Connecting-IP")||"unknown"))
  return reply({success:false,error:"Too many requests. Try again after 15 minutes."},429,{"Retry-After":"900"});
 const requestId=crypto.randomUUID();
 const work=deliverRecovery(env,purpose,identity,requestId).catch(()=>console.error("Account recovery delivery unavailable"));
 if(context.cloudflare.ctx)context.cloudflare.ctx.waitUntil(work);else await work;
 // The same answer for known and unknown accounts.
 return reply({success:true,...(purpose==="password"?{request_id:requestId}:{}),
  message:purpose==="password"?"If the details match an account, a 6-digit code is on its way to its registered email, mobile or Telegram.":"If the details match an account, its login ID is on its way to you."});
}
