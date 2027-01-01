/** JOSLink side of a node. The installation decides which ISP runs where; a node
 * is told only about the ISPs placed on it. */
import {safeSecretEqual} from "../auth.server";
import {registeredContact} from "../isp-db/prepare";
import {platformCodes} from "../isp-db/tenant";
import {snapshot,stampOf} from "../isp-db/provision";
import {savedChannels,type OtpEnv} from "../otp-settings.server";
import {forwardRequest,nodeKey,nodeTenantPath} from "./link.server";

export type MainEnv={DB:D1Database;SAAS_COMMERCE_DB?:D1Database;SMS_VAULT_ROOT_KEY?:string;ISP_HOSTING_MODE?:string};
const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"};
const reply=(body:unknown,status=200)=>Response.json(body,{status,headers});
let stamp:{value:string;at:number;of:D1Database}|undefined;
async function currentStamp(template:D1Database){
 if(!stamp||stamp.of!==template||Date.now()-stamp.at>60_000)stamp={value:await stampOf(template),at:Date.now(),of:template};
 return stamp.value;
}
export async function sendToNode(env:MainEnv,node:{id:string;origin:string},tenant:string,request:Request,cron?:string,transport:typeof fetch=fetch){
 const key=await nodeKey(env.SMS_VAULT_ROOT_KEY,node.id);
 if(!key)return new Response("This ISP software is not switched on.",{status:503,headers});
 try{return await transport(forwardRequest(request,{key,origin:node.origin,tenant,stamp:await currentStamp(env.DB),cron}));}
 catch{return new Response("This ISP software is not reachable just now.",{status:502,headers});}
}
/** A node asking about one of its ISPs. Anything else is answered as not found. */
export async function nodeTenant(env:MainEnv,request:Request):Promise<Response|null>{
 if(new URL(request.url).pathname!==nodeTenantPath)return null;
 const db=env.SAAS_COMMERCE_DB;
 if(env.ISP_HOSTING_MODE!=="shared-v1"||!db||db===env.DB||request.method!=="POST"||request.headers.has("Origin"))return reply({ok:false},404);
 const body=await request.json<{node?:unknown;tenant?:unknown;schema?:unknown}>().catch(()=>null);
 const node=body?.node,tenant=body?.tenant;
 if(typeof node!=="string"||typeof tenant!=="string"||node.length>64||tenant.length>64)return reply({ok:false},404);
 const key=await nodeKey(env.SMS_VAULT_ROOT_KEY,node);
 if(!key||!safeSecretEqual(request.headers.get("x-joslink-node")??"",key))return reply({ok:false},404);
 if(!await db.prepare("SELECT 1 FROM saas_tenant_nodes n JOIN saas_nodes x ON x.node_id=n.node_id WHERE n.tenant_id=? AND n.node_id=? AND x.enabled=1").bind(tenant,node).first())return reply({ok:false},404);
 // The platform's accounts and saved channels are this ISP's default for codes only.
 const codes={...platformCodes(env),...await savedChannels(env as unknown as OtpEnv)};
 return reply({ok:true,contact:await registeredContact(db,tenant),codes,snapshot:body!.schema===true?await snapshot(env.DB):null});
}
