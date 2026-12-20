import {suiteChannelAllowed} from "./payments-suite-policy.server";
import {digestHex,isSameOrigin,type AuthEnv} from "./auth.server";
import {readPaymentPolicy,permitsFeature,permitsGateway,merchantPortalScopeSql,merchantPortalScopeBindings} from "./payment-tenant-policy.server";
import type {Audience} from "./expired-portal-scope.server";
import {installationTenant} from "./installation-identity.server";
import {readPppoeBillDueNotice} from "./daily-billing-preflight";

type Connector={billingLanding(input:{tenant:string;router:number;profile:string;pool:string;path:"/internet-expired"}):Promise<{ready:boolean}>};
export type BillingPortalEnv=AuthEnv&{PAYBILL_LINK_ORIGINS?:string;EXPIRED_RADIUS?:Connector;EXPIRED_HOTSPOT?:Connector;PPPOE_BILL_DUE_NOTICE_ENABLED?:string};
export const billingHeaders={"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"};
export async function portalPppoeName(db:D1Database){
  const {results}=await db.prepare("PRAGMA table_info(customers)").all<{name:string}>();
  const names=new Set(results.map(c=>c.name));
  if(names.has("pppoe_username")&&names.has("username"))return "coalesce(nullif(c.pppoe_username,''),c.username)";
  return names.has("pppoe_username")?"c.pppoe_username":names.has("username")?"c.username":"NULL";
}
export async function billPreferences(env:BillingPortalEnv){
  const tenant=await installationTenant(env);
  const row=await env.DB.prepare("SELECT redirect_enabled,lookup_enabled FROM billing_portal_preferences WHERE tenant_id=?").bind(tenant).first<{redirect_enabled:number;lookup_enabled:number}>();
  return {tenant,redirect:row?row.redirect_enabled===1:env.PPPOE_BILL_DUE_NOTICE_ENABLED!=="false",lookup:row?.lookup_enabled===1};
}
export function safePayLink(env:BillingPortalEnv,provider:string,raw:unknown,approvedOrigin?:string){
  if(!/^[a-z0-9_-]+$/i.test(provider)||typeof raw!=="string"||raw.length>1600||/[\s\\]/.test(raw))return null;
  try{const origins=JSON.parse(env.PAYBILL_LINK_ORIGINS??"{}")[provider]??(approvedOrigin?[approvedOrigin]:[]),url=new URL(raw);
    return url.protocol==="https:"&&!url.username&&!url.password&&!url.hash&&Array.isArray(origins)&&origins.includes(url.origin)?url.href:null;
  }catch{return null}
}
export async function approvedPayBills(env:BillingPortalEnv,customer:number,audience?:Audience){
  const a=audience??await (await import("./expired-portal-scope.server")).billingAudience(env,customer),policy=await readPaymentPolicy(env);
  const portal=a.reseller?"bw_reseller_portal":a.pop?"pop_client_portal":"customer_portal";
  const gatewayPortal=a.reseller?"reseller":"customer";
  if(a.scope==="unresolved"||!a.branch||!permitsFeature(policy,"live_mode")||!permitsFeature(policy,"auto_settlement_renewal"))return [];
  const now=Date.now(),tenant=await installationTenant(env);
  const rows=await env.DB.prepare(`SELECT m.id,m.provider FROM payment_merchant_accounts m
    WHERE m.branch_id=? AND (m.pop_id IS NULL OR m.pop_id=?) AND m.environment='live' AND m.status='verified' AND m.activation_at_ms<=?
    AND (m.expiry_at_ms IS NULL OR m.expiry_at_ms>?) AND (SELECT enabled FROM payment_gateway_scopes s WHERE s.provider=m.provider AND s.branch_id=m.branch_id AND s.portal=?
    AND (s.pop_id IS NULL OR s.pop_id=?) ORDER BY CASE WHEN s.pop_id IS NULL THEN 1 ELSE 0 END LIMIT 1)=1 AND ${merchantPortalScopeSql}
    ORDER BY (m.pop_id IS NOT NULL) DESC,m.id`).bind(a.branch,a.reseller?null:a.pop,now,now,gatewayPortal,a.reseller?null:a.pop,...merchantPortalScopeBindings(env,portal,a.reseller?null:a.pop,a.reseller)).all<{id:number;provider:string}>();
  const [paybill,checkout]=await Promise.all([suiteChannelAllowed(env,customer,"paybill"),suiteChannelAllowed(env,customer,"checkout")]);
  const approved=rows.results.filter(r=>permitsGateway(policy,r.provider)&&(r.provider.toUpperCase().includes("PAYBILL")?paybill:checkout));if(!approved.length)return [];
  const links=await env.DB.prepare("SELECT merchant_id,hosted_url,approved_origin FROM billing_hosted_links WHERE tenant_id=?").bind(tenant).all<{merchant_id:number;hosted_url:string;approved_origin:string}>().catch(()=>({results:[]}));
  const urls=new Map(links.results.map(r=>[r.merchant_id,r]));
  return approved.map(r=>({provider:r.provider,url:safePayLink(env,r.provider,urls.get(r.id)?.hosted_url,urls.get(r.id)?.approved_origin)}));
}
export async function dueForPortal(env:BillingPortalEnv,customer:number){
  const prefs=await billPreferences(env);
  if(!prefs.redirect||!await readPppoeBillDueNotice(env.DB,customer,new Date(),true))return false;
  const active=await env.DB.prepare("SELECT 1 FROM expired_portal_requests r JOIN customer_connection_control c ON c.customer_id=r.customer_id AND c.version=r.connection_version AND c.desired_state='on' WHERE r.tenant_id=? AND r.customer_id=? AND r.kind='grace' AND r.state='active' AND r.expires_at>?").bind(prefs.tenant,customer,Date.now()).first();
  return !active;
}
function phoneDigits(raw:string){
  const value=raw.trim();
  const digits=/^\+?[\d\s().-]{7,25}$/.test(value)&&raw.length<=25?value.replace(/\D/g,""):"";
  return /^(?:00)?8801\d{9}$/.test(digits)?"0"+digits.slice(-10):digits;
}
export function maskedPhone(raw:string){
  const digits=phoneDigits(raw);
  return digits.length>=8?digits.slice(0,3)+"*".repeat(Math.max(1,digits.length-7))+digits.slice(-4):"****";
}
export async function publicBillLookup(env:BillingPortalEnv,request:Request){
  const reply=(body:unknown,status:number)=>Response.json(body,{status,headers:billingHeaders});
  if(request.method!=="POST"||!isSameOrigin(request))return reply({error:"Invalid request"},403);
  const {tenant,lookup}=await billPreferences(env);if(!lookup)return reply({error:"Unavailable"},404);
  const type=request.headers.get("Content-Type")??"";if(!type.startsWith("application/x-www-form-urlencoded"))return reply({error:"Invalid form"},415);
  const ip=request.headers.get("CF-Connecting-IP")??"shared",windowId=Math.floor(Date.now()/900000);
  const digest=await digestHex(tenant+"|"+windowId+"|"+ip);
  const [,limit]=await env.DB.batch([env.DB.prepare("DELETE FROM billing_lookup_limits WHERE tenant_id=? AND window_id<?").bind(tenant,windowId-1),
    env.DB.prepare("INSERT INTO billing_lookup_limits(tenant_id,window_id,digest,hits) VALUES(?,?,?,1) ON CONFLICT(tenant_id,window_id,digest) DO UPDATE SET hits=hits+1 WHERE hits<10").bind(tenant,windowId,digest)]);
  if(!limit.meta.changes)return reply({error:"Try again later"},429);
  const form=await request.formData(),code=String(form.get("code")??"").trim(),phone=phoneDigits(String(form.get("mobile")??""));
  if(!code||code.length>80||phone.length<8)return reply({error:"Enter your client code and registered mobile"},400);
  const matches=await env.DB.prepare("SELECT id,phone,mobile_number,expire_date FROM customers WHERE upper(client_code)=upper(?) AND archived_at IS NULL LIMIT 2").bind(code).all<{id:number;phone:string|null;mobile_number:string|null;expire_date:string|null}>();
  const row=matches.results.length===1?matches.results[0]:null;
  if(!row||![row.mobile_number,row.phone].some(v=>v&&phoneDigits(v)===phone))return reply({error:"No matching account"},404);
  const {projectPortal}=await import("./expired-portal-view.server");
  return reply({portal:await projectPortal(env,row.id,false)},200);
}
