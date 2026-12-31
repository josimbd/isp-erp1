import {retryOnce} from "../../src/core/retryQueue";
import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router";
import {isSameOrigin,hasPermission} from "../lib/auth.server";
import {readLicenseJSON} from "../lib/commercial-license-config.server";
import {hubStatus,hubHeaders,verifyHubActionPin,type HubEnv} from "../lib/system-hub-access.server";
import {moduleHealthAllowed,moduleHealthReview} from "../lib/module-health-review.server";

const reply=(status:number,body:object={success:false})=>Response.json(body,{status,headers:hubHeaders});
const unavailable=(e:unknown)=>reply(e instanceof Response?e.status:503);
export async function loader({context,request}:LoaderFunctionArgs){
 if(request.method!=="GET")return reply(405);
 try{
  const {c,status}=await hubStatus(context.cloudflare.env as HubEnv,request);
  if(!status.unlocked||!moduleHealthAllowed(c))return reply(403);
  const data=await moduleHealthReview(c);
  const fresh=await hubStatus(context.cloudflare.env as HubEnv,new Request(request.url,{method:"GET",headers:request.headers}));
  if(!fresh.status.unlocked||!moduleHealthAllowed(fresh.c)||fresh.c.actor.staffId!==c.actor.staffId||fresh.c.tenant!==c.tenant)return reply(403);
  return reply(200,data);
 }catch(e){return unavailable(e);}
}

// Preserve the native single-job CAS retry contract behind a fresh owner PIN.
// The monitor never publishes job identities/tickets or initiates this action.
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return reply(405);
 if(!isSameOrigin(request))return reply(403);
 if(request.headers.get("Content-Type")?.split(";")[0]!=="application/json")return reply(415);
 try{
  const env=context.cloudflare.env as HubEnv,{c,status}=await hubStatus(env,request);
  if(!status.unlocked||!moduleHealthAllowed(c))return reply(403);
  const body=await readLicenseJSON(request,2048).catch(()=>null);
  if(body&&(body.op==="overview-feature"||body.op==="overview-config-rollback")){
   const {applyOverviewControl}=await import("../lib/module-health-control.server");
   return reply(200,await applyOverviewControl(c,request,body));
  }
  if(!body||Object.keys(body).sort().join(",")!=="id,pin,ticket"||typeof body.id!=="string"||!/^(receipt_sms|invoice_sms|renewal):[1-9]\d{0,15}$/.test(body.id)||typeof body.ticket!=="string"||!/^[a-f0-9-]{32,36}$/.test(body.ticket))return reply(400);
  if(!hasPermission(c.actor,"customers.view")||!hasPermission(c.actor,body.id.startsWith("renewal:")?"network.mikrotik.manage":"billing.create_invoice"))return reply(403);
  const {requireLicensedAction}=await import("../lib/commercial-license.server");
  const blocked=await requireLicensedAction(context.cloudflare.env,request);
  if(blocked)return blocked;
  await verifyHubActionPin(c,request,body.pin);
  const queued=await retryOnce(env.DB,c.tenant,c.actor.staffId,body.id,body.ticket);
  return reply(queued?202:409,{success:queued});
 }catch(e){return unavailable(e);}
}
