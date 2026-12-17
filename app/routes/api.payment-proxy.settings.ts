import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, isSameOrigin, type StaffSession } from "../lib/auth.server";
import { installationTenant } from "../lib/installation-identity.server";
import { canManageMfs, canViewPaymentSettings, paymentBranchScope } from "../lib/payment-settings-access.server";
import { paymentPortalTenant, readPaymentPolicy } from "../lib/payment-tenant-policy.server";
import {
  approvedProxyOrigin, paymentProxyProvisioned, proxyTimeout, readProxyRows, sealProxySecret, testPaymentProxy,
  type ProxyEnv, type ProxyRow, type Slot,
} from "../lib/payment-proxy.server";

const reply=(value:unknown,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
const fail=(error:string,status=400)=>reply({success:false,error},status);
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type Grant={env:ProxyEnv;tenant:string;staff:StaffSession};
type HealthRow={kind:string;occurred_ms:number;latency_ms:number;outbound_ip:string|null};
const testFreshMs=15*60*1000;
async function grant(args:LoaderFunctionArgs|ActionFunctionArgs):Promise<Grant|Response>{
  const env=args.context.cloudflare.env as ProxyEnv;
  const staff=await getStaffSession(env,args.request);
  if(!staff)return fail("Staff sign-in required",401);
  const tenant=paymentPortalTenant(env);
  if(!tenant||!canViewPaymentSettings(staff))return fail("Payment settings permission required",403);
  if(await installationTenant(env)!==tenant)return fail("Installation identity mismatch",403);
  const [scope,policy]=await Promise.all([paymentBranchScope(env,staff),readPaymentPolicy(env)]);
  if(!canManageMfs(staff,tenant,scope===null,policy))return fail("Tenant-wide payment configuration permission required",403);
  if(!paymentProxyProvisioned(env))return fail("Payment proxy is not provisioned for this installation",503);
  return {tenant,env,staff};
}
async function collectors(g:Grant){
  const {results}=await g.env.DB.prepare(`SELECT id,name,capabilities,last_seen_at>=datetime('now','-3 minutes') AS fresh
   FROM collector_hosts WHERE tenant_id=? AND enabled=1 AND token_hash IS NOT NULL ORDER BY name,id LIMIT 100`)
    .bind(g.tenant).all<{id:string;name:string;capabilities:string;fresh:number}>();
  return results.map(x=>{
    let capable=false;
    try{const capabilities:unknown=JSON.parse(x.capabilities);capable=Array.isArray(capabilities)&&capabilities.includes("payment-proxy-install");}catch{/* not enrolled */}
    return {id:x.id,label:x.name,paymentProxyDeploy:g.staff.role==="super_admin"&&x.fresh===1&&capable};
  });
}
async function latestHealth(g:Grant,row:ProxyRow){
  const health=await g.env.DB.prepare(`SELECT kind,occurred_ms,latency_ms,outbound_ip FROM payment_proxy_events
   WHERE tenant_id=? AND slot=? AND revision=? AND kind IN('health_online','health_offline') AND occurred_ms>=? ORDER BY occurred_ms DESC,kind ASC LIMIT 1`)
    .bind(g.tenant,row.slot,row.revision,Date.now()-90*86400000).first<HealthRow>();
  return health?{state:health.kind==="health_online"?"online":"offline",outboundIp:health.outbound_ip,latencyMs:health.latency_ms,checkedAt:health.occurred_ms}:null;
}
async function publicRow(g:Grant,row:ProxyRow|undefined){
  return row?{label:row.label,endpoint:row.endpoint,port:row.port,collectorId:row.collector_id,enabled:row.enabled===1,hasSecret:!!row.encrypted_credentials,health:await latestHealth(g,row)}:null;
}
export async function loader(args:LoaderFunctionArgs){
 try{
  const g=await grant(args);if(g instanceof Response)return g;
  const [rows,timeoutMs,nodes]=await Promise.all([readProxyRows(g.env,g.tenant),proxyTimeout(g.env,g.tenant),collectors(g)]);
  const [primary,backup]=await Promise.all([publicRow(g,rows.find(r=>r.slot==="primary")),publicRow(g,rows.find(r=>r.slot==="backup"))]);
  return reply({success:true,timeoutMs,slots:{primary,backup},collectors:nodes,deploymentAvailable:nodes.some(x=>x.paymentProxyDeploy)});
 }catch{return fail("Payment proxy settings unavailable",503);}
}
async function input(request:Request):Promise<Record<string,unknown>|null>{
  if(!/^application\/json(?:;|$)/i.test(request.headers.get("content-type")||""))return null;
  const reader=request.body?.getReader();
  if(!reader)return null;
  let bytes=0,text="";
  const decoder=new TextDecoder();
  for(;;){const next=await reader.read();if(next.done)break;bytes+=next.value.byteLength;if(bytes>4096){await reader.cancel();return null;}text+=decoder.decode(next.value,{stream:true});}
  try{const value:unknown=JSON.parse(text+decoder.decode());return value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:null;}catch{return null;}
}
async function writableCollector(g:Grant,id:string){
  return !!await g.env.DB.prepare("SELECT 1 AS ok FROM collector_hosts WHERE tenant_id=? AND id=? AND enabled=1 AND token_hash IS NOT NULL").bind(g.tenant,id).first();
}
async function claimHealthProbe(g:Grant,row:ProxyRow){
  const now=Date.now();
  const op=await g.env.DB.prepare(`INSERT INTO payment_proxy_events(tenant_id,slot,revision,kind,bucket,occurred_ms)
    SELECT tenant_id,slot,revision,'health_probe',?,? FROM payment_proxy_configs
    WHERE tenant_id=? AND slot=? AND revision=? AND NOT EXISTS(
     SELECT 1 FROM payment_proxy_events WHERE tenant_id=? AND slot=? AND revision=? AND kind='health_probe' AND occurred_ms>?
    ) ON CONFLICT DO NOTHING`).bind(Math.floor(now/15000),now,g.tenant,row.slot,row.revision,g.tenant,row.slot,row.revision,now-15000).run();
  return op.meta.changes===1;
}
export async function action(args:ActionFunctionArgs){
 if(args.request.method!=="POST")return fail("Method not allowed",405);
 if(!isSameOrigin(args.request))return fail("Invalid origin",403);
 try{
  const g=await grant(args);if(g instanceof Response)return g;
  const b=await input(args.request);
  if(!b||(b.slot!=="primary"&&b.slot!=="backup"))return fail("Invalid proxy request");
  const slot:Slot=b.slot,old=(await readProxyRows(g.env,g.tenant)).find(x=>x.slot===slot);
  if(b.intent==="test"){
    if(!old?.endpoint||!approvedProxyOrigin(g.env,old.endpoint,old.port))return fail("Save an approved HTTPS proxy endpoint first.",409);
    if(!await claimHealthProbe(g,old))return fail("Wait 15 seconds between tests.",429);
    const health=await testPaymentProxy(g.env,old,await proxyTimeout(g.env,g.tenant));
    return reply({success:true,health});
  }
  const now=Date.now(),revision=crypto.randomUUID();
  if(b.intent==="rotate"){
    if(!old||old.enabled)return fail("Save and disable this proxy before rotating its token.",409);
    const next=await sealProxySecret(g.env,g.tenant,slot);
    const update=await g.env.DB.prepare("UPDATE payment_proxy_configs SET revision=?,encrypted_credentials=?,encryption_iv=?,updated_ms=?,updated_by=? WHERE tenant_id=? AND slot=? AND revision=? AND enabled=0")
      .bind(revision,next.encrypted_credentials,next.encryption_iv,now,g.staff.staffId,g.tenant,slot,old.revision).run();
    return update.meta.changes===1?reply({success:true,secret:next.secret}):fail("Settings changed; refresh and try again.",409);
  }
  if(b.intent!=="save")return fail("Unsupported proxy operation");
  const label=typeof b.label==="string"?b.label.trim():"";
  const endpoint=typeof b.endpoint==="string"?b.endpoint.trim():"";
  const port=b.port===null||b.port===undefined||b.port===""?null:Number(b.port);
  const timeout=Number(b.timeoutMs);
  const collector=b.collectorId===null||b.collectorId===undefined||b.collectorId===""?null:b.collectorId;
  if(!label||label.length>80||/[\u0000-\u001f\u007f]/.test(label)||endpoint.length>256||port!==null&&(!Number.isInteger(port)||port<1||port>65535)||typeof b.enabled!=="boolean"||!Number.isInteger(timeout)||timeout<500||timeout>12000)return fail("Invalid label, port, or timeout.");
  const origin=endpoint?approvedProxyOrigin(g.env,endpoint,port):"";
  if(origin===null)return fail("The HTTPS endpoint is not on the installation’s approved proxy list.");
  if(collector!==null&&(slot!=="backup"||typeof collector!=="string"||!uuid.test(collector)||!await writableCollector(g,collector)))return fail("Collector is not enrolled for this tenant.",403);
  const changed=!old||old.endpoint!==origin||old.port!==port||old.collector_id!==collector;
  if(b.enabled){
    if(changed||!old||!origin||slot==="backup"&&!collector)return fail("Save disabled, install if needed, then test the endpoint before enabling.",409);
    const health=await latestHealth(g,old);
    if(!old.enabled&&(!health||health.state!=="online"||health.checkedAt<now-testFreshMs))return fail("Run a successful connection test before enabling.",409);
  }
  const next=!old?await sealProxySecret(g.env,g.tenant,slot):null;
  const write=old?g.env.DB.prepare("UPDATE payment_proxy_configs SET label=?,endpoint=?,port=?,collector_id=?,enabled=?,revision=?,updated_ms=?,updated_by=? WHERE tenant_id=? AND slot=? AND revision=? AND updated_ms=?")
    .bind(label,origin,port,collector,Number(b.enabled),changed?revision:old.revision,now,g.staff.staffId,g.tenant,slot,old.revision,old.updated_ms)
    :g.env.DB.prepare("INSERT INTO payment_proxy_configs(tenant_id,slot,label,endpoint,port,collector_id,enabled,revision,encrypted_credentials,encryption_iv,updated_ms,updated_by) VALUES(?,?,?,?,?,?,0,?,?,?,?,?) ON CONFLICT DO NOTHING")
    .bind(g.tenant,slot,label,origin,port,collector,revision,next!.encrypted_credentials,next!.encryption_iv,now,g.staff.staffId);
  const [saved]=await g.env.DB.batch([
    write,
    g.env.DB.prepare("INSERT INTO payment_proxy_preferences(tenant_id,timeout_ms) SELECT ?,? WHERE changes()=1 ON CONFLICT(tenant_id) DO UPDATE SET timeout_ms=excluded.timeout_ms").bind(g.tenant,timeout),
  ]);
  if(saved.meta.changes!==1)return fail("Settings changed; refresh and try again.",409);
  return reply({success:true,...(next?{secret:next.secret}:{})});
 }catch{return fail("Unable to update payment proxy safely",503);}
}
