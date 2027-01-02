/** Master System Hub side. Owner, unlocked Hub and licence authority only; every
 * change also needs the Hub PIN. Nothing is stored here: JOSLink holds the data. */
import {isLicenseAuthority,readLicenseJSON,signingReady,type LicenseEnv} from "../commercial-license-config.server";
import {hubStatus,hubHeaders,verifyHubActionPin,type HubEnv} from "../system-hub-access.server";
import {isSameOrigin} from "../auth.server";
import {controlKey,controlPath,signatureHeader,signControl} from "./link.server";
import {writeOps,readOps} from "./registry.server";
import {isCatalog} from "./state-shape";

export type IspHubEnv=HubEnv&LicenseEnv&{JOSLINK_CONTROL_ORIGIN?:string};
const headers={...hubHeaders,"Referrer-Policy":"no-referrer","Cross-Origin-Resource-Policy":"same-origin"};
const reply=(body:unknown,status=200)=>Response.json(body,{status,headers});
function target(env:IspHubEnv){
 try{
  const url=new URL(env.JOSLINK_CONTROL_ORIGIN??"");
  return url.protocol==="https:"&&url.origin===env.JOSLINK_CONTROL_ORIGIN?url.origin:null;
 }catch{return null;}
}
async function guard(env:IspHubEnv,request:Request){
 const {c,status}=await hubStatus(env,request);
 if(!status.unlocked||!isLicenseAuthority(env,request))throw reply({ok:false,error:"locked"},403);
 return c;
}
// Only the authorised state read can expose the locally derived public pairing key.
async function stateUnavailable(env:IspHubEnv,error="unreachable",status=502){
 if(status===403)return reply({ok:false,connected:false,error},status);
 let publicKey:string|null=null;
 try{publicKey=(await controlKey(env.LICENSE_SIGNING_SECRET!)).publicKey;}catch{}
 return reply({ok:false,connected:false,error,publicKey},status);
}
async function send(env:IspHubEnv,origin:string,actor:number,op:string,data:unknown,transport:typeof fetch){
 const nonce=crypto.randomUUID();
 const body=JSON.stringify({v:1,aud:origin,at:Date.now(),nonce,actor:"staff:"+actor,op,data});
 if(body.length>16_384)return reply({ok:false,error:"too_large"},413);
 try{
  const response=await transport(origin+controlPath,{method:"POST",redirect:"manual",signal:AbortSignal.timeout(8_000),
   headers:{"Content-Type":"application/json",[signatureHeader]:await signControl(env.LICENSE_SIGNING_SECRET!,body)},body});
  // JOSLink answers 404 until it holds this Hub's public key, so the key stays on screen until then.
  if(response.status===404&&op==="state")return reply({ok:true,connected:false,publicKey:(await controlKey(env.LICENSE_SIGNING_SECRET!)).publicKey});
  const answer=await readLicenseJSON(response,512_000);
  if(answer.nonce!==nonce)throw Error("Unrelated answer");
  if(op==="state"){
   if(answer.ok!==true)return stateUnavailable(env,"unavailable",response.status>=400?response.status:502);
   if(!response.ok||!isCatalog(answer.data))return stateUnavailable(env);
  }
  return reply({ok:answer.ok===true,connected:true,error:answer.error,data:answer.data},answer.ok===true?200:response.status>=400?response.status:502);
 }catch{return op==="state"?stateUnavailable(env):reply({ok:false,error:"unreachable"},502);}
}
export async function ispPackagesRead(env:IspHubEnv,request:Request,transport:typeof fetch=fetch){
 const c=await guard(env,request),url=new URL(request.url),op=url.searchParams.get("view")??"state";
 if(!readOps.includes(op))return reply({ok:false,error:"unknown_operation"},400);
 const origin=target(env);
 if(!origin||!signingReady(env))return reply({ok:true,connected:false,publicKey:signingReady(env)?(await controlKey(env.LICENSE_SIGNING_SECRET!)).publicKey:null});
 const data:Record<string,unknown>={};
 for(const key of ["after","status","serviceId","search"]){const value=url.searchParams.get(key);if(value)data[key]=value;}
 const before=Number(url.searchParams.get("before"));if(before)data.before=before;
 return send(env,origin,c.actor.staffId,op,data,transport);
}
export async function ispPackagesWrite(env:IspHubEnv,request:Request,transport:typeof fetch=fetch){
 if(request.method!=="POST")return reply({ok:false},405);
 if(!isSameOrigin(request))return reply({ok:false},403);
 const c=await guard(env,request);
 let body:Record<string,unknown>;
 try{body=await readLicenseJSON(request,16_384);}catch{return reply({ok:false,error:"invalid_request"},400);}
 const op=String(body.op);
 if(!writeOps.includes(op))return reply({ok:false,error:"unknown_operation"},400);
 await verifyHubActionPin(c,request,body.pin);
 const origin=target(env);
 if(!origin||!signingReady(env))return reply({ok:false,error:"not_connected"},409);
 // Written before the call, so a change is never made without a local record.
 await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) VALUES(?,?,'system_hub','configuration',?)").bind(c.actor.staffId,"system_hub.isp_packages."+op,op).run();
 return send(env,origin,c.actor.staffId,op,body.data,transport);
}
