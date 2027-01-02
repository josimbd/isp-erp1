/** Node side: answers only requests passed on by the JOSLink installation, and
 * keeps each ISP's database in this Cloudflare account. It has no central data
 * and no database of its own beyond the ISPs'. */
import {normalizeLicenseDomain} from "../commercial-license-config.server";
import {fromEdge} from "../edge-forward.server";
import {ispDatabase,type IspDatabaseStub} from "../isp-db/client";
import {seedAdmin,type Contact} from "../isp-db/prepare";
import {apply,outdated,type Snapshot} from "../isp-db/provision";
import {tenantEnv} from "../isp-db/tenant";
import {nodeCronPath,nodeTenantPath} from "./link.server";

export type NodeEnv={JOSLINK_NODE_ID?:string;JOSLINK_NODE_SECRET?:string;JOSLINK_MAIN_ORIGIN?:string;JOSLINK_BASE_DOMAIN?:string;
 ISP_DATABASE?:{idFromName(name:string):unknown;get(id:unknown):IspDatabaseStub}};
type Answer={ok?:boolean;contact:Contact|null;codes:Record<string,string>;snapshot:Snapshot|null};
const refused=(status:number)=>new Response(status===404?"Not found":"This ISP software is not reachable just now.",{status,headers:{"Cache-Control":"private, no-store"}});
/** What this Worker already knows about an ISP, for a few minutes. */
const known=new Map<string,{stamp:string;at:number;codes:Record<string,string>}>();

async function ask(env:NodeEnv,tenant:string,schema:boolean,transport:typeof fetch){
 const response=await transport(env.JOSLINK_MAIN_ORIGIN+nodeTenantPath,{method:"POST",redirect:"manual",
  headers:{"Content-Type":"application/json","x-joslink-node":env.JOSLINK_NODE_SECRET!},
  body:JSON.stringify({node:env.JOSLINK_NODE_ID,tenant,schema})});
 if(!response.ok)throw Error("The installation refused this node");
 const answer=await response.json() as Answer;
 if(answer.ok!==true||schema&&!answer.snapshot)throw Error("Incomplete answer");
 return answer;
}
export type NodeRequest={env:object;request:Request;cron:{cron:string;scheduledTime:number}|null};
/** The env to serve a forwarded request with, or the refusal to send instead. */
export async function nodeRequest<E extends NodeEnv>(env:E,inbound:Request,transport:typeof fetch=fetch):Promise<NodeRequest|Response>{
 const spaces=env.ISP_DATABASE,base=normalizeLicenseDomain(env.JOSLINK_BASE_DOMAIN);
 if(!env.JOSLINK_NODE_SECRET||!env.JOSLINK_NODE_ID||!env.JOSLINK_MAIN_ORIGIN?.startsWith("https://")||!spaces||!base)return refused(404);
 const tenant=inbound.headers.get("x-joslink-tenant")??"",stamp=inbound.headers.get("x-joslink-schema")??"",job=inbound.headers.get("x-joslink-cron");
 // The same check as for the edge forwarder: the key, and a host under the base domain.
 const request=fromEdge({JOSLINK_EDGE_SECRET:env.JOSLINK_NODE_SECRET,JOSLINK_BASE_DOMAIN:base},inbound);
 if(request instanceof Response)return request;
 if(!/^[a-z0-9][a-z0-9-]{0,62}$/.test(tenant)||!/^\d+:\d+$/.test(stamp))return refused(404);
 for(const name of ["x-joslink-tenant","x-joslink-schema","x-joslink-cron"])request.headers.delete(name);
 const database=spaces.get(spaces.idFromName(tenant));
 const scoped=tenantEnv(env,tenant,"https://"+new URL(request.url).hostname,database);
 let state=known.get(tenant);
 if(!state||state.stamp!==stamp||Date.now()-state.at>300_000){
  try{
   const own=ispDatabase(database),stale=await outdated(own,stamp);
   const answer=await ask(env,tenant,stale,transport);
   if(answer.snapshot)await apply(answer.snapshot,own);
   await seedAdmin(own,answer.contact);
   state={stamp,at:Date.now(),codes:answer.codes};known.set(tenant,state);
  }catch{console.warn("Node could not prepare an ISP",{tenant});return refused(502);}
 }
 Object.assign(scoped,{OTP_DEFAULT:state.codes});
 let cron:NodeRequest["cron"]=null;
 if(new URL(request.url).pathname===nodeCronPath){
  const found=/^(\d+)\|(.+)$/.exec(job??"");
  if(!found)return refused(404);
  cron={scheduledTime:Number(found[1]),cron:found[2]};
 }
 return {env:scoped,request,cron};
}
