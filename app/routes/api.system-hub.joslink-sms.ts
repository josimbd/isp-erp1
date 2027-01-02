import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {hubContext,hubUnlocked,verifyHubActionPin,hubHeaders,type HubEnv} from "../lib/system-hub-access.server";
import {ownerOverview,ownerChange,setHostProvider,HostError,type HostEnv} from "../lib/joslink-sms-host.server";

/** Owner management of JOSLink SMS resale. Reads need an unlocked System Hub;
 * every change also needs the Hub PIN and is written to the audit log. */
const reply=(v:unknown,status=200)=>Response.json(v,{status,headers:hubHeaders});
const fail=(e:unknown)=>e instanceof Response?e:e instanceof HostError?reply({ok:false,error:e.code},e.status):reply({ok:false,error:"UNAVAILABLE"},503);
export async function loader({request,context}:LoaderFunctionArgs){
 try{
  const env=context.cloudflare.env as HubEnv&HostEnv,c=await hubContext(env,request);
  if(!await hubUnlocked(c,request))return reply({ok:false,error:"LOCKED"},403);
  return reply({ok:true,...await ownerOverview(env)});
 }catch(error){return fail(error);}
}
export async function action({request,context}:ActionFunctionArgs){
 try{
  const env=context.cloudflare.env as HubEnv&HostEnv,c=await hubContext(env,request);
  if((request.headers.get("Content-Type")??"").split(";")[0]!=="application/json")return reply({ok:false,error:"JSON_REQUIRED"},415);
  const raw=await request.text();if(raw.length>8192)return reply({ok:false,error:"REQUEST_TOO_LARGE"},413);
  let body:Record<string,unknown>;try{body=JSON.parse(raw);}catch{return reply({ok:false,error:"INVALID_JSON"},400);}
  if(!body||typeof body!=="object"||Array.isArray(body))return reply({ok:false,error:"INVALID_JSON"},400);
  await verifyHubActionPin(c,request,body.pin);
  const {pin:_pin,...change}=body;
  const result=change.op==="host-provider"?await setHostProvider(env,change.provider):await ownerChange(env,change,c.actor.staffId);
  // Audit the change without any token, key or message text.
  const safe=Object.fromEntries(Object.entries(change).filter(([k])=>["op","account_id","parent_account_id","sms_type","rate_paisa","amount_paisa","kind","reference","enabled","provider","low_balance_paisa"].includes(k)));
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'sms','joslink_sms_account',?,?)").bind(c.actor.staffId,"joslink_sms."+String(change.op),String(change.account_id??"host"),JSON.stringify(safe)).run();
  return reply({ok:true,...result});
 }catch(error){return fail(error);}
}
