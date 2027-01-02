import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {hubContext,hubUnlocked,verifyHubActionPin,hubHeaders,type HubEnv} from "../lib/system-hub-access.server";
import {HostError} from "../lib/joslink-sms-host.server";
import {sharedOverview,sharedChange} from "../lib/joslink-shared-channels.server";
import {relayOverview,relayChange,type RelayEnv} from "../lib/joslink-message-relay.server";
import {paybillOverview,paybillChange,type PaybillHostEnv} from "../lib/joslink-paybill-host.server";

/** Owner management of JOSLink shared channels. Reads need an unlocked System
 * Hub; every change also needs the Hub PIN and is written to the audit log. */
const reply=(v:unknown,status=200)=>Response.json(v,{status,headers:hubHeaders});
const fail=(e:unknown)=>e instanceof Response?e:e instanceof HostError?reply({ok:false,error:e.code},e.status):reply({ok:false,error:"UNAVAILABLE"},503);
const AUDITED=["op","account_id","channel","option","mode","enabled","percent_bp","fixed_paisa","fee_bearer","frequency","weekday","method","batch_id","paid_reference","collection_key","rate_paisa","daily_cap","provider","biller_id","origin"];
export async function loader({request,context}:LoaderFunctionArgs){
 try{
  const env=context.cloudflare.env as HubEnv&RelayEnv&PaybillHostEnv,c=await hubContext(env,request);
  if(!await hubUnlocked(c,request))return reply({ok:false,error:"LOCKED"},403);
  const [shared,messaging,paybill]=await Promise.all([sharedOverview(env),relayOverview(env),paybillOverview(env)]);
  return reply({ok:true,...shared,messaging,...paybill});
 }catch(error){return fail(error);}
}
export async function action({request,context}:ActionFunctionArgs){
 try{
  const env=context.cloudflare.env as HubEnv&RelayEnv&PaybillHostEnv,c=await hubContext(env,request);
  if((request.headers.get("Content-Type")??"").split(";")[0]!=="application/json")return reply({ok:false,error:"JSON_REQUIRED"},415);
  const raw=await request.text();if(raw.length>8192)return reply({ok:false,error:"REQUEST_TOO_LARGE"},413);
  let body:Record<string,unknown>;try{body=JSON.parse(raw);}catch{return reply({ok:false,error:"INVALID_JSON"},400);}
  if(!body||typeof body!=="object"||Array.isArray(body))return reply({ok:false,error:"INVALID_JSON"},400);
  await verifyHubActionPin(c,request,body.pin);
  const {pin:_pin,...change}=body;
  const op=typeof change.op==="string"?change.op:"";
  const result=op.startsWith("message-")?await relayChange(env,change,c.actor.staffId):op.startsWith("paybill-")?await paybillChange(env,change,c.actor.staffId,new URL(request.url).origin):await sharedChange(env,change,c.actor.staffId);
  const safe=Object.fromEntries(Object.entries(change).filter(([k])=>AUDITED.includes(k)));
  await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'payments','joslink_shared_channel',?,?)").bind(c.actor.staffId,"joslink_shared."+String(change.op),String(change.account_id??change.biller_id??change.batch_id??change.channel??"host"),JSON.stringify(safe)).run();
  return reply({ok:true,...result});
 }catch(error){return fail(error);}
}
