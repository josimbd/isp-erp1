import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,isSameOrigin} from "../lib/auth.server";
import {
 bkashV14SettingsStatus,bkashV14VaultReady,boundedPaybillBody,credentialInput,saveBkashV14Profile,type V14Env,
} from "../lib/bkash-paybill-v14.server";
import {installationTenant} from "../lib/installation-identity.server";
import {settingsTabAccess} from "../lib/payment-settings-access.server";

const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"}});
const fail=(error:string,status:number)=>reply({success:false,error},status);
async function guard(args:LoaderFunctionArgs|ActionFunctionArgs){
 const env=args.context.cloudflare.env as V14Env;
 const staff=await getStaffSession(env,args.request);
 if(!staff)return fail("Staff login required",401);
 if(!(await settingsTabAccess(env,staff)).mfs)return fail("Tenant-wide payment configuration permission required",403);
 return {env,staff,tenant:await installationTenant(env)};
}
export async function loader(args:LoaderFunctionArgs){
 try{
  const g=await guard(args);if(g instanceof Response)return g;
  if(!bkashV14VaultReady(g.env))return reply({success:true,configured:false,ready:false});
  return reply({success:true,...await bkashV14SettingsStatus(g.env,g.tenant)});
 }catch{return fail("bKash PayBill settings unavailable",503);}
}
export async function action(args:ActionFunctionArgs){
 const request=args.request;
 if(request.method!=="POST")return fail("POST required",405);
 if(!isSameOrigin(request))return fail("Same-origin request required",403);
 if(request.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return fail("JSON required",415);
 try{
  const g=await guard(args);if(g instanceof Response)return g;
  if(!bkashV14VaultReady(g.env))return fail("Dedicated bKash PayBill vault unavailable",503);
  let input:unknown;
  try{input=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await boundedPaybillBody(request,4096)));}catch{return fail("Invalid settings",400);}
  const credentials=credentialInput(input);
  if(!credentials)return fail("Enter a valid username, password and keyValue.",400);
  await saveBkashV14Profile(g.env,g.tenant,g.staff.staffId,credentials);
  return reply({success:true}); // Never return credentials or acknowledge live activation.
 }catch{return fail("Unable to save bKash PayBill settings",503);}
}
