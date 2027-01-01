import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {authenticate,HostError} from "../lib/joslink-sms-host.server";
import {ispStatement,type SharedEnv} from "../lib/joslink-shared-channels.server";
import {sendMessage,whatsappGatewaySend,type RelayEnv} from "../lib/joslink-message-relay.server";

/** Machine API for a client ISP, with the same account token as JOSLink SMS.
 * GET statement: its own setup per channel, charges, amount owed and recent
 * entries. POST send: one WhatsApp or Email message through the owner's
 * setup, when that channel is set to it. POST whatsapp-relay: the same send in
 * the request format of the ERP's WhatsApp relay gateway, so an ISP switches
 * by pointing that gateway here (sender = its JOSLink account, API key = its
 * token). Branch and POP accounts are refused. */
const headers={"Content-Type":"application/json","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"};
const reply=(v:unknown,status=200)=>new Response(JSON.stringify(v),{status,headers});
const fail=(error:unknown)=>error instanceof HostError?reply({ok:false,error:error.code},error.status):reply({ok:false,error:"UNAVAILABLE"},503);
const MAX_BODY=16384;
export async function loader({request,context,params}:LoaderFunctionArgs){
 try{
  const e=context.cloudflare.env as SharedEnv;
  if(params.op!=="statement")return reply({ok:false,error:"NOT_FOUND"},404);
  const caller=await authenticate(e,request,"");
  if(caller.parent_account_id)return reply({ok:false,error:"ISP_ACCOUNT_REQUIRED"},403);
  return reply({ok:true,...await ispStatement(e,caller.account_id)});
 }catch(error){return fail(error);}
}
export async function action({request,context,params}:ActionFunctionArgs){
 try{
  const e=context.cloudflare.env as RelayEnv;
  if(request.method!=="POST")return reply({ok:false,error:"POST_REQUIRED"},405);
  if(params.op!=="send"&&params.op!=="whatsapp-relay")return reply({ok:false,error:"NOT_FOUND"},404);
  if(!(request.headers.get("Content-Type")??"").toLowerCase().startsWith("application/json"))return reply({ok:false,error:"JSON_REQUIRED"},415);
  const raw=await request.text();if(raw.length>MAX_BODY)return reply({ok:false,error:"REQUEST_TOO_LARGE"},413);
  let body:unknown;try{body=JSON.parse(raw);}catch{return reply({ok:false,error:"INVALID_JSON"},400);}
  if(!body||typeof body!=="object"||Array.isArray(body))return reply({ok:false,error:"INVALID_JSON"},400);
  if(params.op==="whatsapp-relay"){
   const b=body as Record<string,unknown>,headers=new Headers(request.headers);
   headers.set("X-JOSLink-Account",typeof b.sender==="string"?b.sender:"");
   const caller=await authenticate(e,new Request(request.url,{method:"POST",headers}),raw);
   return reply(await whatsappGatewaySend(e,caller,b,request.headers.get("Idempotency-Key")));
  }
  const caller=await authenticate(e,request,raw);
  return reply({ok:true,...await sendMessage(e,caller,body as Record<string,unknown>)});
 }catch(error){return fail(error);}
}
