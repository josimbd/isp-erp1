import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,isSameOrigin} from "../lib/auth.server";
import {
 acceptingPaybill,paybillSwitchKey,paybillSourceKey,paybillSourceEntry,paybillSources,generatePaybillCredential,paybillEndpoints,bkashV14SettingsStatus,bkashV14VaultReady,boundedPaybillBody,credentialInput,saveBkashV14Profile,type V14Env,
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
  const enabled=await acceptingPaybill(g.env,g.tenant);
  const status=bkashV14VaultReady(g.env)?await bkashV14SettingsStatus(g.env,g.tenant):{configured:false,ready:false};
  return reply({success:true,...status,enabled,ingress:g.env.BKASH_V14_INGRESS==="explicit-v1",sources:await paybillSources(g.env,g.tenant),verifier:!!g.env.BKASH_V14_VERIFIER,endpoints:paybillEndpoints(g.env,new URL(args.request.url).origin)});
 }catch{return fail("bKash PayBill settings unavailable",503);}
}
export async function action(args:ActionFunctionArgs){
 const request=args.request;
 if(request.method!=="POST")return fail("POST required",405);
 if(!isSameOrigin(request))return fail("Same-origin request required",403);
 if(request.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return fail("JSON required",415);
 try{
  const g=await guard(args);if(g instanceof Response)return g;
  let input:unknown;
  try{input=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await boundedPaybillBody(request,4096)));}catch{return fail("Invalid settings",400);}
  if(input&&typeof input==="object"&&"enabled" in input&&typeof input.enabled==="boolean"&&Object.keys(input).length===1){
   if(input.enabled&&(!bkashV14VaultReady(g.env)||g.env.BKASH_V14_INGRESS!=="explicit-v1"||!(await bkashV14SettingsStatus(g.env,g.tenant)).configured))
    return fail("Configure the PayBill vault and ingress first",409);
   await g.env.DB.batch([
    g.env.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now')").bind(paybillSwitchKey(g.tenant),input.enabled?"1":"0"),
    g.env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.paybill_v14.switch','payments','gateway',?,?)").bind(g.staff.staffId,g.tenant,JSON.stringify({enabled:input.enabled}))
   ]);
   return reply({success:true});
  }
  if(input&&typeof input==="object"&&"sources" in input&&Object.keys(input).length===1){
   // bKash's PayBill source addresses, from bKash. Only the listed addresses may call.
   const raw=(input as {sources:unknown}).sources;
   if(!Array.isArray(raw)||raw.length>32)return fail("Enter up to 32 addresses",400);
   const list=raw.map(paybillSourceEntry);
   if(list.some(x=>!x))return fail("Each entry must be an IPv4 address, IPv4/CIDR (8 to 32) or an IPv6 address",400);
   const unique=[...new Set(list as string[])];
   await g.env.DB.batch([
    g.env.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now')").bind(paybillSourceKey(g.tenant),JSON.stringify(unique)),
    g.env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.paybill_v14.sources','payments','gateway',?,?)").bind(g.staff.staffId,g.tenant,JSON.stringify({count:unique.length}))
   ]);
   return reply({success:true,sources:unique});
  }
  if(input&&typeof input==="object"&&"generate" in input&&(input as {generate:unknown}).generate===true){
   // ERP makes the login that we give to bKash. Shown once; replacing one
   // stops bKash's calls until bKash updates it, so that needs REPLACE.
   if(!bkashV14VaultReady(g.env))return fail("Dedicated bKash PayBill vault unavailable",503);
   const keys=Object.keys(input).sort().join(",");
   if(keys!=="generate"&&keys!=="confirmation,generate")return fail("Invalid settings",400);
   if((await bkashV14SettingsStatus(g.env,g.tenant)).configured&&(input as {confirmation?:unknown}).confirmation!=="REPLACE")return fail("A PayBill login already exists. Type REPLACE to make a new one; bKash must then be given the new login.",409);
   const made=generatePaybillCredential();
   await saveBkashV14Profile(g.env,g.tenant,g.staff.staffId,made);
   await g.env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.paybill_v14.login_generated','payments','gateway',?,?)").bind(g.staff.staffId,g.tenant,JSON.stringify({replaced:(input as {confirmation?:unknown}).confirmation==="REPLACE"})).run();
   return reply({success:true,credential:made,endpoints:paybillEndpoints(g.env,new URL(request.url).origin)});
  }
  if(!bkashV14VaultReady(g.env))return fail("Dedicated bKash PayBill vault unavailable",503);
  const credentials=credentialInput(input);
  if(!credentials)return fail("Enter a valid username, password and keyValue.",400);
  await saveBkashV14Profile(g.env,g.tenant,g.staff.staffId,credentials);
  return reply({success:true}); // Never return credentials or acknowledge live activation.
 }catch{return fail("Unable to save bKash PayBill settings",503);}
}
