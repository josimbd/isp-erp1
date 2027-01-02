// Which route and public IPv4 each outbound payment-gateway request used.
// Records only the gateway, mode, API path (no query), route, proxy node,
// IPv4, HTTP status and timing: never headers, bodies, tokens or amounts.
// A logging failure never changes the payment request or its result.
import type {SuiteEnv} from "./payments-suite-policy.server";
type LogEnv=Pick<SuiteEnv,"DB">;

export type EgressRoute="direct"|"relay"|"proxy";
export type EgressInfo={route:EgressRoute;node?:string|null;ip?:string|null};
export type EgressRow={at:string;provider:string;environment:string;path:string;route:EgressRoute;node:string|null;ip:string|null;http:number|null;outcome:string;ms:number|null};

const ipv4=(v:unknown)=>typeof v==="string"&&/^(?:\d{1,3}\.){3}\d{1,3}$/.test(v)?v:null;
const node=(v:unknown)=>typeof v==="string"&&/^[0-9a-f-]{36}$/.test(v)?v:null;
function apiPath(input:RequestInfo|URL){
 try{
  const u=new URL(typeof input==="string"?input:input instanceof URL?input.href:input.url);
  // Path segments that look like order or payment references are masked.
  return (u.pathname.split("/").map(s=>s===""||/^[A-Za-z0-9_.-]{1,40}$/.test(s)&&!/\d{6,}/.test(s)?s:"*").join("/")||"/").slice(0,160);
 }catch{return "/";}
}

async function record(e:LogEnv,t:string,provider:string,environment:string,path:string,info:EgressInfo,http:number|null,outcome:string,ms:number){
 try{
  await e.DB.prepare("INSERT INTO payment_egress_log(tenant_id,provider,environment,path,route,node_id,egress_ip,http_status,outcome,duration_ms,created_at_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
   .bind(t,provider,environment,path,info.route,node(info.node),ipv4(info.ip),http,outcome,ms,Date.now()).run();
 }catch{/* installations without the log table keep working */}
}

export function loggedTransport(e:LogEnv,t:string,provider:string,environment:string,info:EgressInfo,inner:typeof fetch):typeof fetch{
 return async(input,init)=>{
  const start=Date.now(),path=apiPath(input);
  try{
   const r=await inner(input,init);
   await record(e,t,provider,environment,path,info,r.status,r.ok?"ok":"http_error",Date.now()-start);
   return r;
  }catch(error){
   const code=error instanceof Error&&/^[A-Z][A-Z0-9_]{2,63}$/.test(error.message)?error.message:error instanceof Error&&error.name==="TimeoutError"?"TIMEOUT":"TRANSPORT_ERROR";
   await record(e,t,provider,environment,path,info,null,code,Date.now()-start);
   throw error;
  }
 };
}

export async function egressLog(e:LogEnv,t:string,limit=100):Promise<EgressRow[]>{
 const rows=await e.DB.prepare("SELECT provider,environment,path,route,node_id,egress_ip,http_status,outcome,duration_ms,created_at_ms FROM payment_egress_log WHERE tenant_id=? ORDER BY id DESC LIMIT ?").bind(t,limit)
  .all<{provider:string;environment:string;path:string;route:EgressRoute;node_id:string|null;egress_ip:string|null;http_status:number|null;outcome:string;duration_ms:number|null;created_at_ms:number}>().catch(()=>({results:[]}));
 return (rows.results??[]).map(r=>({at:new Date(r.created_at_ms).toISOString(),provider:r.provider,environment:r.environment,path:r.path,route:r.route,node:node(r.node_id),ip:ipv4(r.egress_ip),http:Number.isSafeInteger(r.http_status)?r.http_status:null,outcome:r.outcome,ms:Number.isSafeInteger(r.duration_ms)?r.duration_ms:null}));
}
