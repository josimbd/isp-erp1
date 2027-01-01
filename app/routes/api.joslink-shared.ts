import type {LoaderFunctionArgs} from "react-router";
import {authenticate,HostError} from "../lib/joslink-sms-host.server";
import {ispStatement,type SharedEnv} from "../lib/joslink-shared-channels.server";

/** Machine API for a client ISP: its own setup per channel, charges, amount
 * owed and recent entries. Same account token as JOSLink SMS; branch and POP
 * accounts are refused. Read only. */
const headers={"Content-Type":"application/json","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"};
const reply=(v:unknown,status=200)=>new Response(JSON.stringify(v),{status,headers});
export async function loader({request,context,params}:LoaderFunctionArgs){
 try{
  const e=context.cloudflare.env as SharedEnv;
  if(params.op!=="statement")return reply({ok:false,error:"NOT_FOUND"},404);
  const caller=await authenticate(e,request,"");
  if(caller.parent_account_id)return reply({ok:false,error:"ISP_ACCOUNT_REQUIRED"},403);
  return reply({ok:true,...await ispStatement(e,caller.account_id)});
 }catch(error){return error instanceof HostError?reply({ok:false,error:error.code},error.status):reply({ok:false,error:"UNAVAILABLE"},503);}
}
