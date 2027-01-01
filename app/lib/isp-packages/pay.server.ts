/** An ISP whose licence has run out, or was switched off, meets a payment notice
 * at its own address. A payment that the gateway itself confirms switches it on
 * again. Nothing a browser sends is ever taken as proof of payment. */
import {isSameOrigin} from "../auth.server";
import {requestLanguage} from "../language-preference";
import {gateways as listed} from "./gateways/index.server";
import type {Gateway,Order} from "./gateways/types";
import {catalog,payLicense,type Call} from "./registry.server";
import {slabFor,termTotal} from "./price";
import {normalizeLicenseDomain} from "../commercial-license-config.server";
import type {SoftwareAccount} from "./account";

export type PayEnv={DB:D1Database;SAAS_COMMERCE_DB?:D1Database;SAAS_CATALOG_TENANT_ID?:string;ERP_INSTALL_ORIGIN?:string;JOSLINK_BASE_DOMAIN?:string};
export const payPath="/license-pay";
export const callbackPath="/api/joslink-pay/callback/";
const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","X-Frame-Options":"DENY",
 "Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://*.bka.sh https://*.bkash.com; base-uri 'none'; frame-ancestors 'none'"};

type Ready={gateway:Gateway;client:unknown};
async function ready(env:PayEnv,gateways:Gateway[]){
 const out:Ready[]=[];
 for(const gateway of gateways){const client=await gateway.client(env);if(client)out.push({gateway,client});}
 return out;
}
const call=(env:PayEnv,now:number):Call|null=>env.SAAS_COMMERCE_DB&&env.SAAS_CATALOG_TENANT_ID&&env.SAAS_COMMERCE_DB!==env.DB
 ?{db:env.SAAS_COMMERCE_DB,issuer:env.SAAS_CATALOG_TENANT_ID,actor:"bkash",now}:null;

type Bill={tenant:string;name:string;monthly:number|null;terms:{months:number;amount:number}[]};
/** What this ISP owes, or null when paying cannot switch it on (never switched on, or lifetime). */
async function bill(register:Call,tenant:string):Promise<Bill|null>{
 const row=await register.db.prepare("SELECT t.display_name,l.term,p.service_id,p.custom_price_minor,p.active_clients FROM saas_tenants t JOIN saas_licenses l ON l.tenant_id=t.tenant_id JOIN saas_isp_plans p ON p.tenant_id=t.tenant_id WHERE t.tenant_id=?")
  .bind(tenant).first<{display_name:string;term:string;service_id:string;custom_price_minor:number|null;active_clients:number|null}>();
 if(!row||row.term==="lifetime")return null;
 const current=await catalog(register),slabs=current.packages.find(p=>p.serviceId===row.service_id)?.slabs??[];
 const monthly=row.custom_price_minor??slabFor(slabs,row.active_clients??0)?.priceMinor??null;
 const discounts=current.discounts.filter(d=>d.enabled);
 const terms=(discounts.length?discounts:[{months:1,discountBp:0}]).map(d=>({months:d.months,amount:monthly===null?0:termTotal(monthly,d.months,d.discountBp)})).filter(t=>t.amount>0);
 return {tenant,name:row.display_name,monthly,terms};
}
const escape=(text:string)=>text.replace(/[&<>"']/g,c=>`&#${c.charCodeAt(0)};`);
function page(language:string,owed:Bill,offered:Ready[],notice:string|null){
 const bn=language==="bn",t=(en:string,value:string)=>bn?value:en,taka=(amount:number)=>"৳"+(amount/100).toFixed(2);
 const form=offered.length&&owed.terms.length?`<form method="post" action="${payPath}"><label for="months">${t("Pay for","কত মাসের")}</label>
<select id="months" name="months">${owed.terms.map(x=>`<option value="${x.months}">${x.months} ${t("month(s)","মাস")} — ${taka(x.amount)}</option>`).join("")}</select>
${offered.map(({gateway})=>`<button type="submit" name="gateway" value="${gateway.key}">${t("Pay with "+gateway.name,gateway.name+" দিয়ে পরিশোধ করুন")}</button>`).join("")}</form>
<p>${t("Your software switches on by itself as soon as the payment is confirmed.","পেমেন্ট নিশ্চিত হলেই সফটওয়্যার নিজে চালু হবে।")}</p>`
  :`<p>${t("Online payment is not available just now. Please contact Jupiter Online Services.","এখন অনলাইনে পরিশোধ করা যাচ্ছে না। Jupiter Online Services-এর সাথে যোগাযোগ করুন।")}</p>`;
 return `<!doctype html><html lang="${bn?"bn":"en"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${t("Payment due","বিল পরিশোধ করুন")} · ${escape(owed.name)}</title><style>
body{margin:0;min-height:100svh;display:grid;place-items:center;padding:16px;background:#f4f7fb;color:#16263d;font:16px/1.55 system-ui,"Noto Sans Bengali",sans-serif}
main{width:min(100%,440px);background:#fff;border:1px solid #d3dfeb;border-radius:18px;overflow:hidden;box-shadow:0 18px 44px -26px #5b1b6b}
header{padding:14px 22px;background:linear-gradient(115deg,#5b1b6b,#0088cc);color:#fff;font-weight:700}section{display:grid;gap:12px;padding:22px}
h1{margin:0;font-size:24px}p{margin:0;color:#4b5f78}.alert{padding:10px 13px;border-radius:10px;background:#fdecef;color:#ac203a;font-weight:650}
form{display:grid;gap:10px}select,button{min-height:48px;border-radius:11px;font:inherit;padding:8px 12px}select{border:1px solid #9fb6ca}
button{border:0;background:linear-gradient(115deg,#5b1b6b,#0088cc);color:#fff;font-weight:700;cursor:pointer;box-shadow:0 4px 0 #3c1148}button:active{transform:translateY(3px);box-shadow:none}
</style></head><body><main><header>${escape(owed.name)}</header><section>
<h1>${t("Payment due","বিল পরিশোধ করুন")}</h1>
<p class="alert" role="alert">${t("The software is switched off. Your data is safe and nothing is deleted.","সফটওয়্যার বন্ধ আছে। আপনার ডাটা নিরাপদ, কিছুই মোছা হয়নি।")}</p>
${notice?`<p class="alert">${escape(notice)}</p>`:""}
${owed.monthly!==null?`<p>${t("Monthly charge","মাসিক চার্জ")}: <strong>${taka(owed.monthly)}</strong></p>`:""}
${form}</section></main></body></html>`;
}
const html=(body:string,status:number)=>new Response(body,{status,headers:{...headers,"Content-Type":"text/html; charset=utf-8"}});
const move=(to:string)=>new Response(null,{status:303,headers:{...headers,Location:to}});

const hex=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,"0")).join("");
const mark=(db:D1Database,order:string,status:string,from:string,now:number)=>db.prepare("UPDATE saas_software_payments SET status=?,updated_at_ms=? WHERE order_id=? AND status=?").bind(status,now,order,from).run();

async function checkout(env:PayEnv,{gateway,client}:Ready,register:Call,owed:Bill,months:number,from:"erp"|"portal"="erp"){
 const term=owed.terms.find(x=>x.months===months);
 if(!term)return null;
 // A second press within a few minutes goes back to the same payment page.
 const open=await register.db.prepare("SELECT checkout_url FROM saas_software_payments WHERE tenant_id=? AND gateway=? AND months=? AND amount_minor=? AND return_to=? AND status='initiated' AND created_at_ms>? ORDER BY created_at_ms DESC LIMIT 1")
  .bind(owed.tenant,gateway.key,months,term.amount,from,register.now-600_000).first<{checkout_url:string}>();
 if(open)return open.checkout_url;
 const recent=await register.db.prepare("SELECT count(*) n FROM saas_software_payments WHERE tenant_id=? AND created_at_ms>?").bind(owed.tenant,register.now-3_600_000).first<{n:number}>();
 if(recent!.n>=8)return null;
 const id="JS"+crypto.randomUUID().replace(/-/g,""),key=hex(),callbackURL=env.ERP_INSTALL_ORIGIN+callbackPath+key;
 await register.db.prepare("INSERT INTO saas_software_payments(order_id,tenant_id,gateway,months,amount_minor,return_to,callback_key,status,created_at_ms,updated_at_ms) VALUES(?,?,?,?,?,?,?,'creating',?,?)").bind(id,owed.tenant,gateway.key,months,term.amount,from,key,register.now,register.now).run();
 try{
  const opened=await gateway.start(client,{id,amountMinor:term.amount},callbackURL);
  await register.db.prepare("UPDATE saas_software_payments SET payment_id=?,signature_hash=?,checkout_url=?,status='initiated',updated_at_ms=? WHERE order_id=? AND status='creating'").bind(opened.paymentId,opened.signatureHash,opened.checkoutUrl,register.now,id).run();
  return opened.checkoutUrl;
 }catch{await mark(register.db,id,"failed","creating",register.now);console.warn("Software payment could not start",{tenant:owed.tenant,gateway:gateway.key});return null;}
}
/** System Hub may close the billing portal for everyone or for one ISP. */
export const portalOn=async(register:Call,tenant:string)=>!await register.db.prepare("SELECT 1 FROM saas_portal_access WHERE tenant_id IN (?,?) AND enabled=0").bind(register.issuer,tenant).first();
/** What a running ISP sees of its own software account, and how it pays early.
 * The ERP route decides who may see it; this only ever reads this one ISP. */
export function softwareAccount(env:PayEnv,tenant:string,gateways=listed,from:"erp"|"portal"="erp"){
 return {
  async summary(now=Date.now()):Promise<SoftwareAccount|null>{
   const register=call(env,now);
   if(!register)return null;
   const row=await register.db.prepare("SELECT t.display_name,l.term,l.expires_at_ms,s.name_bn package FROM saas_tenants t LEFT JOIN saas_licenses l ON l.tenant_id=t.tenant_id LEFT JOIN saas_isp_plans p ON p.tenant_id=t.tenant_id LEFT JOIN saas_services s ON s.tenant_id=p.catalog_tenant_id AND s.service_id=p.service_id WHERE t.tenant_id=?")
    .bind(tenant).first<{display_name:string;term:string|null;expires_at_ms:number|null;package:string|null}>();
   if(!row)return null;
   const owed=await bill(register,tenant),offered=await ready(env,gateways);
   const {results}=await register.db.prepare("SELECT order_id,months,amount_minor,gateway,trx_id,status,updated_at_ms FROM saas_software_payments WHERE tenant_id=? AND status IN ('paid','settled') ORDER BY updated_at_ms DESC LIMIT 60")
    .bind(tenant).all<{order_id:string;months:number;amount_minor:number;gateway:string;trx_id:string|null;status:string;updated_at_ms:number}>();
   const expired=row.expires_at_ms!==null&&row.expires_at_ms<=now;
   const portal=env.JOSLINK_BASE_DOMAIN&&await portalOn(register,tenant)?"https://crm."+env.JOSLINK_BASE_DOMAIN+"/?isp="+tenant:null;
   return {portal,name:row.display_name,packageName:row.package,term:row.term,expiresAt:row.expires_at_ms,monthly:owed?.monthly??null,due:expired?owed?.monthly??0:0,
    terms:owed?.terms??[],gateways:offered.map(({gateway})=>({key:gateway.key,name:gateway.name})),
    invoices:results.map(x=>({number:x.order_id.slice(0,12),months:x.months,amountMinor:x.amount_minor,gateway:gateways.find(g=>g.key===x.gateway)?.name??x.gateway,trxId:x.trx_id,paidAt:x.updated_at_ms}))};
  },
  /** The gateway page to send the browser to, or null. */
  async pay(key:string,months:number,now=Date.now()):Promise<string|null>{
   const register=call(env,now);
   if(!register)return null;
   const owed=await bill(register,tenant),chosen=(await ready(env,gateways)).find(x=>x.gateway.key===key);
   return owed&&chosen?checkout(env,chosen,register,owed,months,from):null;
  }
 };
}
/** The answer for an ISP that is switched off. */
export async function lockedIsp(env:PayEnv,request:Request,tenant:string,now=Date.now(),gateways=listed):Promise<Response|null>{
 const register=call(env,now);
 if(!register)return null;
 const owed=await bill(register,tenant);
 if(!owed)return null;
 const url=new URL(request.url),language=requestLanguage(request.headers.get("Cookie"))??"bn",offered=await ready(env,gateways);
 if(url.pathname===payPath&&request.method==="POST"){
  if(!isSameOrigin(request)||!offered.length)return html(page(language,owed,offered,null),403);
  const form=await request.formData().catch(()=>null),chosen=offered.find(x=>x.gateway.key===form?.get("gateway"));
  const to=chosen?await checkout(env,chosen,register,owed,Number(form?.get("months"))):null;
  return to?move(to):html(page(language,owed,offered,language==="bn"?"পেমেন্ট শুরু করা যায়নি। একটু পরে আবার চেষ্টা করুন।":"The payment could not start. Please try again shortly."),502);
 }
 if(url.pathname.startsWith("/api/")||!["GET","HEAD"].includes(request.method))return Response.json({ok:false,error:"payment_due"},{status:402,headers});
  // The ISP's own address sends its staff to the billing portal, where they sign in and pay.
 const base=normalizeLicenseDomain(env.JOSLINK_BASE_DOMAIN);
 if(base&&await portalOn(register,tenant))return move("https://crm."+base+"/?isp="+encodeURIComponent(tenant));
 const failed=url.searchParams.get("pay")==="failed";
 return html(page(language,owed,offered,failed?(language==="bn"?"পেমেন্ট সম্পন্ন হয়নি। টাকা কেটে থাকলে আবার দেবেন না, কয়েক মিনিট পরে পেজটি খুলুন।":"The payment did not finish. If money left your account do not pay again; reload in a few minutes."):null),402);
}
/** Asks the gateway what became of an order and applies it. Safe to repeat. */
async function confirm({gateway,client}:Ready,register:Call,order:Order,first:boolean){
 if(order.status==="initiated"){
  const trx=await gateway.paid(client,order,first);
  if(!trx)return false;
  await register.db.prepare("UPDATE saas_software_payments SET status='paid',trx_id=?,updated_at_ms=? WHERE order_id=? AND status='initiated'").bind(trx,register.now,order.order_id).run();
 }
 await payLicense(register,order.tenant_id,order.order_id,order.months);
 return true;
}
export async function paymentCallback(env:PayEnv,request:Request,now=Date.now(),gateways=listed):Promise<Response|null>{
 const url=new URL(request.url);
 if(!url.pathname.startsWith(callbackPath))return null;
 const register=call(env,now),notFound=new Response("Not found",{status:404,headers});
 if(!register||request.method!=="GET")return notFound;
 const order=await register.db.prepare("SELECT * FROM saas_software_payments WHERE callback_key=?").bind(url.pathname.slice(callbackPath.length)).first<Order>();
 const using=order&&(await ready(env,gateways)).find(x=>x.gateway.key===order.gateway);
 if(!order||!using||!order.payment_id)return notFound;
 const claim=await using.gateway.returned(url,order);
 if(!claim)return notFound;
 let done=order.status==="settled";
 if(!done){
  try{done=await confirm(using,register,order,claim==="claimed");}
  // An unclear first answer is never repeated; asking again is what settles it.
  catch{try{done=await confirm(using,register,order,false);}catch{console.warn("Software payment left for the scheduled check",{tenant:order.tenant_id});}}
 }
 const home=await register.db.prepare("SELECT hostname FROM saas_domains WHERE tenant_id=? ORDER BY hostname LIMIT 1").bind(order.tenant_id).first<{hostname:string}>();
 const back=order.return_to==="portal"&&env.JOSLINK_BASE_DOMAIN?"https://crm."+env.JOSLINK_BASE_DOMAIN+"/":home&&"https://"+home.hostname+"/settings/software-subscription";
 return back?move(back+(done?"":"?pay=failed")):notFound;
}
/** Payments a gateway took that the browser never brought back. */
export async function recoverPayments(env:PayEnv,now=Date.now(),gateways=listed){
 const register=call(env,now),offered=await ready(env,gateways);
 if(!register||!offered.length)return;
 const {results}=await register.db.prepare("SELECT * FROM saas_software_payments WHERE status IN ('initiated','paid') AND updated_at_ms<? AND created_at_ms>? ORDER BY updated_at_ms LIMIT 5")
  .bind(now-120_000,now-86_400_000).all<Order>();
 for(const order of results){
  const using=offered.find(x=>x.gateway.key===order.gateway);
  try{
   if(using&&await confirm(using,register,order,false))continue;
  }catch{console.warn("Software payment check failed",{tenant:order.tenant_id,gateway:order.gateway});}
  await register.db.prepare("UPDATE saas_software_payments SET updated_at_ms=? WHERE order_id=? AND status<>'settled'").bind(now,order.order_id).run();
 }
}
