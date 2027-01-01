import type {ActionFunctionArgs} from "react-router";
import {isSameOrigin} from "../lib/auth.server";
import {completeRecovery,type RecoveryEnv} from "../lib/account-recovery.server";

const reply=(body:Record<string,unknown>,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST")return reply({success:false,error:"Method not allowed"},405);
 if(!isSameOrigin(request))return reply({success:false,error:"Invalid request origin"},403);
 let body:{request_id?:unknown;code?:unknown;password?:unknown}|null;try{body=await request.json() as typeof body;}catch{return reply({success:false,error:"Invalid request"},400);}
 const password=typeof body?.password==="string"?body.password:"",code=typeof body?.code==="string"?body.code.trim():"",requestId=typeof body?.request_id==="string"?body.request_id:"";
 if(password.length<12||password.length>256)return reply({success:false,error:"Use a password of at least 12 characters."},400);
 if(!/^\d{6}$/.test(code)||!/^[0-9a-f-]{36}$/.test(requestId)||
  !await completeRecovery(context.cloudflare.env as RecoveryEnv,requestId,code,password,{ip:request.headers.get("CF-Connecting-IP")||"unknown",ua:(request.headers.get("User-Agent")||"").slice(0,512)}))
  return reply({success:false,error:"This code is wrong or has expired. Check it, or request a new one."},400);
 return reply({success:true,message:"Password updated. Please sign in again."});
}
