// System Hub view of every payment gateway's outbound proxy and relay route.
// Read-only apart from the relay operations it is called from; it never returns
// a proxy secret, enrollment token, provider credential or payment payload.
import {approvedOrigin,proxyOptions,type SuiteEnv} from "./payments-suite-policy.server";
import {statusOf} from "./payments-suite-control.server";
import {NAGAD_BASE} from "./nagad-checkout.constants";
import {sslOrigins} from "./sslcommerz-sandbox.server";
import type {RelayProfile} from "./payment-gateway-relay.server";
import {egressLog} from "./payment-egress-log.server";

type Environment=RelayProfile["environment"];
/** relay: the adapter sends through an enabled relay profile.
 * dedicated: the adapter keeps its own fixed transport.
 * inbound: the provider calls this ERP, so no outbound relay is used.
 * route-only: the route and health check can be saved; no adapter sends through it yet. */
export type RelaySupport="relay"|"dedicated"|"inbound"|"route-only";
export type RelayAdapter={provider:string;label:string;environment:Environment;support:RelaySupport;expectedOrigin:string|null};
export type RelayProxy={node_id:string;name:string;origin:string;enabled:boolean;online:boolean;reason:string;lastSeen:string|null;exitIp:string|null;latencyMs:number|null;approval:"deployment"|"dns"|"none";role:"primary"|"backup"|null};
export type RelayAudit={at:string|null;actor:string|null;target:string;change:string};
type Approval={origin:string;challenge:string;verified:boolean};
type ProxyRow={node_id:string;name:string;origin:string;enabled:number;heartbeat_ms:number|null;exit_ip:string|null;latency_ms:number|null;last_error:string|null};

const originOf=(v:unknown)=>{try{return typeof v==="string"&&v?new URL(v).origin:null;}catch{return null;}};
const list=(v:string|undefined)=>[...new Set((v??"").split(",").map(x=>approvedOrigin(x.trim())).filter((x):x is string=>!!x))];

export function relayAdapters(e:SuiteEnv&{BKASH_V2_ENVIRONMENT?:string;BKASH_V2_BASE_URL?:string}):RelayAdapter[]{
 // bKash Checkout reads one server address for the mode the installation runs in.
 const bkash=(environment:Environment)=>e.BKASH_V2_ENVIRONMENT===environment?originOf(e.BKASH_V2_BASE_URL):null;
 const rows:RelayAdapter[]=[];
 for(const environment of ["sandbox","live"] as const){
  rows.push({provider:"bkash",label:"bKash Tokenized Checkout",environment,support:"relay",expectedOrigin:bkash(environment)},
   {provider:"nagad",label:"Nagad Checkout",environment,support:environment==="live"?"relay":"dedicated",expectedOrigin:originOf(NAGAD_BASE[environment])},
   {provider:"sslcommerz",label:"SSLCOMMERZ",environment,support:"relay",expectedOrigin:sslOrigins[environment]},
   {provider:"upay",label:"UPay",environment,support:environment==="sandbox"?"relay":"route-only",expectedOrigin:null},
   {provider:"bkash_paybill",label:"bKash PayBill",environment,support:"inbound",expectedOrigin:null},
   {provider:"nagad_paybill",label:"Nagad PayBill",environment,support:"inbound",expectedOrigin:null},
   {provider:"rocket",label:"Rocket",environment,support:"route-only",expectedOrigin:null},
   {provider:"merchant_webhook",label:"Merchant webhook",environment,support:"inbound",expectedOrigin:null});
 }
 return rows;
}

function auditChange(raw:unknown){
 let v:Record<string,unknown>={};
 try{const x=typeof raw==="string"?JSON.parse(raw):null;if(x&&typeof x==="object"&&!Array.isArray(x))v=x;}catch{/* unreadable detail */}
 const parts:string[]=[];
 if(typeof v.was==="boolean"&&typeof v.enabled==="boolean")parts.push(v.was===v.enabled?(v.enabled?"Kept ON":"Kept OFF"):v.enabled?"Switched ON":"Switched OFF");
 else if(typeof v.enabled==="boolean")parts.push(v.enabled?"Saved · ON":"Saved · OFF");
 if(v.verified===true)parts.push("Proxy hostname verified");
 const origin=approvedOrigin(typeof v.origin==="string"?v.origin:null);if(origin)parts.push(origin);
 if(Array.isArray(v.ips))parts.push(v.ips.length+" IPv4");
 return parts.join(" · ")||"Updated";
}

export async function relayOverview(e:SuiteEnv&Record<string,unknown>,t:string,approvals:Approval[]){
 const proxies=(await e.DB.prepare("SELECT node_id,name,origin,enabled,heartbeat_ms,exit_ip,latency_ms,last_error FROM payment_suite_proxies WHERE tenant_id=? ORDER BY name,node_id").bind(t).all<ProxyRow>().catch(()=>({results:[] as ProxyRow[]}))).results??[];
 const settings=await e.DB.prepare("SELECT primary_proxy,secondary_proxy FROM payment_suite_settings WHERE tenant_id=?").bind(t).first<{primary_proxy:string|null;secondary_proxy:string|null}>().catch(()=>null);
 const deployed=proxyOptions(e),verified=new Set(approvals.filter(a=>a.verified).map(a=>a.origin));
 const nodes:RelayProxy[]=proxies.map(p=>{
  const s=statusOf(p as Parameters<typeof statusOf>[0]);
  return {node_id:p.node_id,name:p.name,origin:p.origin,enabled:p.enabled===1,online:s.online,
   // Agent errors are short codes; anything longer is not shown.
   reason:/^[A-Za-z0-9 _.:>-]{1,80}$/.test(s.reason)?s.reason:"Agent error",
   lastSeen:p.heartbeat_ms?new Date(p.heartbeat_ms).toISOString():null,exitIp:p.exit_ip&&/^(?:\d{1,3}\.){3}\d{1,3}$/.test(p.exit_ip)?p.exit_ip:null,
   latencyMs:Number.isSafeInteger(p.latency_ms)?p.latency_ms:null,
   approval:deployed.includes(p.origin)?"deployment":verified.has(p.origin)?"dns":"none",
   role:settings?.primary_proxy===p.node_id?"primary":settings?.secondary_proxy===p.node_id?"backup":null};
 });
 const {nagadPool}=await import("./nagad-proxy.server");
 const nagadEgress=await nagadPool(e,t).catch(()=>[] as string[]);
 const log=(await e.DB.prepare("SELECT l.created_at,l.entity_id,l.after_json,s.name FROM erp_audit_logs l LEFT JOIN staff s ON s.id=l.actor_staff_id WHERE l.module='payments' AND l.entity_type='payment_relay' ORDER BY l.id DESC LIMIT 30").all<{created_at:string;entity_id:string;after_json:string|null;name:string|null}>().catch(()=>({results:[]}))).results??[];
 const audit:RelayAudit[]=log.map(r=>({at:typeof r.created_at==="string"?r.created_at:null,actor:typeof r.name==="string"?r.name.slice(0,80):null,
  target:typeof r.entity_id==="string"&&/^[a-z0-9_:-]{1,60}$/.test(r.entity_id)?r.entity_id:"proxy-origin",change:auditChange(r.after_json)}));
 return {adapters:relayAdapters(e),proxies:nodes,deployment:{proxyOrigins:deployed,tunnelOrigins:list(e.PAYMENT_SUITE_TUNNEL_PROXY_ORIGINS)},nagadEgress,audit,egress:await egressLog(e,t)};
}
