import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {authenticate,sendForAccount,accountView,createAccount,setRate,credit,HostError,type HostEnv} from "../lib/joslink-sms-host.server";

/** Machine API for client ISPs of JOSLink SMS. Authenticated per account
 * inside this route (bearer token and, when registered, an Ed25519 body
 * signature). Never returns the host's gateway or any credential. */
const headers={"Content-Type":"application/json","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"};
const reply=(v:unknown,status=200)=>new Response(JSON.stringify(v),{status,headers});
const fail=(e:unknown)=>e instanceof HostError?reply({ok:false,error:e.code},e.status):reply({ok:false,error:"UNAVAILABLE"},503);
const MAX_BODY=8192;
async function readBody(request:Request){
 if(!(request.headers.get("Content-Type")??"").toLowerCase().startsWith("application/json"))throw new HostError("JSON_REQUIRED",415);
 const raw=await request.text();if(raw.length>MAX_BODY)throw new HostError("REQUEST_TOO_LARGE",413);
 let v:unknown;try{v=JSON.parse(raw);}catch{throw new HostError("INVALID_JSON");}
 if(!v||typeof v!=="object"||Array.isArray(v))throw new HostError("INVALID_JSON");
 return {raw,body:v as Record<string,unknown>};
}
export async function loader({request,context,params}:LoaderFunctionArgs){
 try{
  const e=context.cloudflare.env as HostEnv;
  if(params.op!=="account")return reply({ok:false,error:"NOT_FOUND"},404);
  const caller=await authenticate(e,request,"");
  return reply({ok:true,...await accountView(e,caller,new URL(request.url).searchParams.get("account_id")??undefined)});
 }catch(error){return fail(error);}
}
export async function action({request,context,params}:ActionFunctionArgs){
 try{
  const e=context.cloudflare.env as HostEnv;
  if(request.method!=="POST")return reply({ok:false,error:"POST_REQUIRED"},405);
  const {raw,body}=await readBody(request),caller=await authenticate(e,request,raw);
  if(params.op==="send")return reply({ok:true,...await sendForAccount(e,caller,body)});
  if(params.op==="child-create")return reply({ok:true,...await createAccount(e,caller,body,null)});
  if(params.op==="child-rate")return reply({ok:true,...await setRate(e,caller,body,null)});
  if(params.op==="child-credit")return reply({ok:true,...await credit(e,caller,body,null)});
  return reply({ok:false,error:"NOT_FOUND"},404);
 }catch(error){return fail(error);}
}
