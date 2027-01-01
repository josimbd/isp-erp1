/** The billing portal at crm.<base domain>. An ISP signs in with the same user and
 * password as in its own ERP, through the ERP's own login, so its password rules,
 * second factor and attempt limits all apply. It works while the ISP is switched
 * off, and shows only that ISP's bill. */
import type {ActionFunctionArgs} from "react-router";
import {destroyAdminSession,getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../auth.server";
import {normalizeLicenseDomain} from "../commercial-license-config.server";
import {tenantEnv,type HostingEnv} from "../isp-db/tenant";
import {requestLanguage} from "../language-preference";
import {handleStaffLogin} from "../staff-login.server";
import {gateways as listed} from "./gateways/index.server";
import {portalOn,softwareAccount,type PayEnv} from "./pay.server";
import type {Call} from "./registry.server";
import type {SoftwareAccount} from "./account";

type PortalEnv=PayEnv&HostingEnv;
const cookieName="__Host-joslink_crm";
const cookie=(value:string,age:number)=>cookieName+"="+value+"; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age="+age;
const escape=(text:string)=>text.replace(/[&<>"']/g,c=>`&#${c.charCodeAt(0)};`);
function respond(body:string,status=200,extra:Record<string,string>={},nonce=""){
 return new Response(body,{status,headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"same-origin","X-Frame-Options":"DENY",
  "Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; "+(nonce?"script-src 'nonce-"+nonce+"'; ":"")+"form-action 'self' https://*.bka.sh https://*.bkash.com; base-uri 'none'; frame-ancestors 'none'",...extra}});
}
const move=(to:string,setCookie?:string)=>new Response(null,{status:303,headers:{Location:to,"Cache-Control":"no-store",...(setCookie?{"Set-Cookie":setCookie}:{})}});
function page(bn:boolean,title:string,content:string){
 return `<!doctype html><html lang="${bn?"bn":"en"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${escape(title)} · JOSLink</title><style>
body{margin:0;min-height:100svh;background:#f4f7fb;color:#16263d;font:16px/1.55 system-ui,"Noto Sans Bengali",sans-serif}
header{padding:14px 20px;background:linear-gradient(115deg,#5b1b6b,#0088cc);color:#fff;font-weight:700;display:flex;justify-content:space-between;align-items:center;gap:12px}
main{width:min(100% - 28px,920px);margin:18px auto;display:grid;gap:14px}main.narrow{width:min(100% - 28px,420px);margin-top:9vh}
.card{background:#fff;border:1px solid #d3dfeb;border-radius:16px;padding:18px;display:grid;gap:11px;box-shadow:0 14px 34px -26px #5b1b6b}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px}.stats strong{font-size:25px}
h1,h2,p{margin:0}h1{font-size:23px}h2{font-size:18px}small{color:#4b5f78}.alert{padding:10px 13px;border-radius:10px;background:#fdecef;color:#ac203a;font-weight:650}
form{display:grid;gap:10px;margin:0}label{display:grid;gap:4px;font-weight:650}input,select,button{min-height:46px;border-radius:11px;font:inherit;padding:8px 12px}input,select{border:1px solid #9fb6ca}
button{border:0;background:linear-gradient(115deg,#5b1b6b,#0088cc);color:#fff;font-weight:700;cursor:pointer;box-shadow:0 4px 0 #3c1148}button:active{transform:translateY(3px);box-shadow:none}
header button{min-height:38px;background:#fff;color:#5b1b6b;box-shadow:none}table{width:100%;border-collapse:collapse}th,td{padding:7px 9px;border-bottom:1px solid #d3dfeb;text-align:left;white-space:nowrap}.scroll{overflow-x:auto}
</style></head><body>${content}</body></html>`;
}
type Words=(en:string,bn:string)=>string;
type Texts=Record<string,{bn:string;en:string}>;
/** The Hub's wording for this key, else the built-in one. */
const wording=(texts:Texts,key:string,bn:boolean,en:string,bangla:string)=>{const v=texts[key]?.[bn?"bn":"en"];return v?escape(v):(bn?bangla:en);};
function signIn(bn:boolean,t:Words,isp:string,notice:string|null,locate:string,texts:Texts={}){

 return page(bn,t("Billing portal","বিল পোর্টাল"),`<main class="narrow"><section class="card"><h1>${t("Billing portal","বিল পোর্টাল")}</h1>
<small>${wording(texts,"login",bn,"Use the same user and password as your ISP software.","আপনার ISP সফটওয়্যারের user ও password দিন।")}</small>
${notice?`<p class="alert" role="alert">${escape(notice)}</p>`:""}
<form method="post" action="/login">
<label>${t("ISP name (first part of your address)","ISP নাম (আপনার ঠিকানার প্রথম অংশ)")}<input name="isp" value="${escape(isp)}" required maxlength="63" autocomplete="organization"></label>
<label>${t("Login ID or email","Login ID বা ইমেইল")}<input name="login" required maxlength="254" autocomplete="username"></label>
<label>${t("Password","পাসওয়ার্ড")}<input name="password" type="password" required maxlength="256" autocomplete="current-password"></label>
<label>${t("Security code, if you use one","Security code (চালু থাকলে)")}<input name="code" maxlength="64" autocomplete="one-time-code"></label>
<input type="hidden" name="latitude"><input type="hidden" name="longitude"><input type="hidden" name="accuracy">
<button type="submit">${t("Sign in","লগইন")}</button></form></section></main>
${locate?`<script nonce="${locate}">navigator.geolocation&&navigator.geolocation.getCurrentPosition(function(p){for(var k of ["latitude","longitude","accuracy"])document.querySelector("[name="+k+"]").value=p.coords[k];},function(){},{enableHighAccuracy:true,timeout:15000})</script>`:""}`);
}
export function dashboard(bn:boolean,t:Words,account:SoftwareAccount,erp:string,notice:string|null,texts:Texts={}){
 const taka=(amount:number)=>"৳"+(amount/100).toFixed(2),date=(ms:number)=>new Intl.DateTimeFormat(bn?"bn-BD":"en-GB",{dateStyle:"medium",timeZone:"Asia/Dhaka"}).format(ms);
 const pay=!account.terms.length?"":account.gateways.length?`<section class="card"><h2>${t("Pay","বিল পরিশোধ")}</h2><p>${wording(texts,"pay",bn,"Pay below. The software switches on by itself as soon as the payment is confirmed.","নিচে পরিশোধ করুন। পেমেন্ট নিশ্চিত হলেই সফটওয়্যার নিজে চালু হবে।")}</p><form method="post" action="/pay">
<label>${t("Pay for","কত মাসের")}<select name="months">${account.terms.map(x=>`<option value="${x.months}">${x.months} ${t("month(s)","মাস")} — ${taka(x.amount)}</option>`).join("")}</select></label>
${account.gateways.map(g=>`<button type="submit" name="gateway" value="${g.key}">${escape(t("Pay with "+g.name,g.name+" দিয়ে পরিশোধ করুন"))}</button>`).join("")}</form></section>`
  :`<section class="card"><p>${t("Online payment is not available just now.","এখন অনলাইনে পরিশোধ করা যাচ্ছে না।")}</p></section>`;
 const card=(label:string,value:string)=>`<div class="card"><small>${label}</small><strong>${value}</strong></div>`;
 return page(bn,account.name,`<header><span>${escape(account.name)}</span><form method="post" action="/logout"><button type="submit">${t("Log out","লগআউট")}</button></form></header><main>
${account.due>0?`<p class="alert" role="alert">${wording(texts,"expired",bn,"The software is switched off. Pay below and it switches on by itself.","সফটওয়্যার বন্ধ আছে। নিচে পরিশোধ করলে নিজে চালু হবে।")}</p>`:""}
${notice?`<p class="alert" role="alert">${escape(notice)}</p>`:""}
<div class="stats">${card(t("Total due","মোট বকেয়া"),taka(account.due))}${card(t("Monthly charge","মাসিক চার্জ"),account.monthly===null?"—":taka(account.monthly))}${card(t("Valid until","মেয়াদ"),account.term==="lifetime"?t("Lifetime","আজীবন"):account.expiresAt?date(account.expiresAt):"—")}${card(t("Package","প্যাকেজ"),escape(account.packageName??"—"))}</div>
${pay}
<section class="card"><h2>${t("Paid invoices","পরিশোধিত ইনভয়েস")}</h2>${account.invoices.length?`<div class="scroll"><table><tr><th>${t("Invoice","ইনভয়েস")}</th><th>${t("Date","তারিখ")}</th><th>${t("Months","মাস")}</th><th>${t("Amount","টাকা")}</th><th>${t("Paid by","মাধ্যম")}</th><th>TrxID</th></tr>
${account.invoices.map(x=>`<tr><td>${x.number}</td><td>${date(x.paidAt)}</td><td>${x.months}</td><td>${taka(x.amountMinor)}</td><td>${escape(x.gateway)}</td><td>${escape(x.trxId??"—")}</td></tr>`).join("")}</table></div>`:`<p>${t("No invoice has been paid here yet.","এখানে এখনো কোনো ইনভয়েস পরিশোধ হয়নি।")}</p>`}</section>
<p><a href="${escape(erp)}">${t("Open my ISP software","আমার ISP সফটওয়্যার খুলুন")}</a></p></main>`);
}

/** The Hub's wording, read on each page so a change shows at once. */
const textsOf=async(register:Call):Promise<Texts>=>Object.fromEntries((await register.db.prepare("SELECT text_key,text_bn,text_en FROM saas_portal_texts").all<{text_key:string;text_bn:string;text_en:string}>()).results.map(x=>[x.text_key,{bn:x.text_bn,en:x.text_en}]));
export async function billingPortal(env:PortalEnv,request:Request,now=Date.now(),gateways=listed,login=handleStaffLogin):Promise<Response|null>{
 const base=normalizeLicenseDomain(env.JOSLINK_BASE_DOMAIN),url=new URL(request.url);
 if(env.ISP_HOSTING_MODE!=="shared-v1"||!base||url.hostname!=="crm."+base)return null;
 const db=env.SAAS_COMMERCE_DB,spaces=env.ISP_DATABASE,issuer=env.SAAS_CATALOG_TENANT_ID;
 if(!db||!spaces||!issuer||db===env.DB)return new Response("Not available",{status:503});
 const register={db,issuer,actor:"portal",now},texts=await textsOf(register),bn=(requestLanguage(request.headers.get("Cookie"))??"bn")==="bn",t:Words=(en,value)=>bn?value:en;
 /** One ISP by its name: its ERP env and address, or null when there is no portal for it. */
 const find=async(name:string)=>{
  if(!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name))return null;
  const row=await db.prepare("SELECT t.tenant_id,d.hostname,n.node_id FROM saas_tenants t JOIN saas_licenses l ON l.tenant_id=t.tenant_id JOIN saas_domains d ON d.tenant_id=t.tenant_id LEFT JOIN saas_tenant_nodes n ON n.tenant_id=t.tenant_id WHERE t.tenant_id<>? AND (t.tenant_id=? OR d.hostname=?) ORDER BY t.tenant_id=? DESC LIMIT 1")
   .bind(issuer,name,name+"."+base,name).first<{tenant_id:string;hostname:string;node_id:string|null}>();
  // An ISP whose database is in another account has no portal yet.
  if(!row||row.node_id||!await portalOn(register,row.tenant_id))return null;
  const origin="https://"+row.hostname;
  return {tenant:row.tenant_id,origin,env:tenantEnv(env,row.tenant_id,origin,spaces.get(spaces.idFromName(row.tenant_id))) as unknown as AuthEnv};
 };
 const wrong=t("The ISP name, user or password is not correct.","ISP নাম, user বা password সঠিক নয়।");
 const asked=(name:string,notice:string|null,status=200,locate=false)=>{const nonce=locate?crypto.randomUUID():"";return respond(signIn(bn,t,name,notice,nonce,texts),status,{},nonce);};
 /** The ERP session behind the portal cookie, checked again on every request. */
 const held=(request.headers.get("Cookie")??"").split(";").map(x=>x.trim()).find(x=>x.startsWith(cookieName+"="))?.slice(cookieName.length+1)??"";
 const [heldName,token]=held.split(".");
 const inside=(isp:{origin:string},session:string)=>new Request(isp.origin+"/",{headers:{Cookie:"jupiter_session="+session}});
 if(request.method==="POST"&&!isSameOrigin(request))return new Response("Invalid request",{status:403});
 if(request.method==="POST"&&url.pathname==="/login"){
  const form=await request.formData().catch(()=>null),field=(name:string)=>String(form?.get(name)??"");
  const name=field("isp").trim().toLowerCase(),isp=await find(name);
  if(!isp)return asked(name,wrong,401);
  const code=field("code").trim(),headers=new Headers({Origin:isp.origin,"Content-Type":"application/json"});
  for(const kept of ["CF-Connecting-IP","User-Agent"]){const value=request.headers.get(kept);if(value)headers.set(kept,value);}
  const attempt=new Request(isp.origin+"/api/login",{method:"POST",headers,body:JSON.stringify({email:field("login"),password:field("password"),
   latitude:field("latitude"),longitude:field("longitude"),accuracy:field("accuracy"),...(code?{mfa:{method:"recovery",code}}:{})})});
  const answer=await login({request:attempt,context:{cloudflare:{env:isp.env}},params:{}} as unknown as ActionFunctionArgs);
  const session=/jupiter_session=([0-9a-f]{64})/.exec(answer.headers.get("Set-Cookie")??"")?.[1];
  if(!answer.ok||!session){
   const said=await answer.json().catch(()=>({})) as {locationRequired?:boolean;mfaRequired?:boolean;code?:string};
   if(said.locationRequired)return asked(name,t("Allow location access, then sign in again.","Location অনুমতি দিয়ে আবার লগইন করুন।"),400,true);
   if(said.mfaRequired)return asked(name,t("Enter your authenticator code or a backup code too.","Authenticator code বা backup code-ও দিন।"),401);
   if(answer.status===429)return asked(name,t("Too many attempts. Try again in 15 minutes.","অনেকবার চেষ্টা হয়েছে। ১৫ মিনিট পরে আবার দেখুন।"),429);
   return asked(name,said.code==="MFA_VERIFICATION_FAILED"?t("That security code is not correct.","Security code সঠিক নয়।"):wrong,401);
  }
  const actor=await getStaffSession(isp.env,inside(isp,session));
  if(!actor||!hasPermission(actor,"settings.subscription.manage")){
   await destroyAdminSession(isp.env,inside(isp,session));
   return asked(name,t("This user may not see the software bill. Sign in as Super Admin.","এই user সফটওয়্যার বিল দেখতে পারবেন না। Super Admin দিয়ে লগইন করুন।"),403);
  }
  return move("/",cookie(isp.tenant+"."+session,12*3600));
 }
 const isp=token&&/^[0-9a-f]{64}$/.test(token)?await find(heldName):null;
 if(request.method==="POST"&&url.pathname==="/logout"){
  if(isp)await destroyAdminSession(isp.env,inside(isp,token));
  return move("/",cookie("",0));
 }
 const actor=isp?await getStaffSession(isp.env,inside(isp,token)):null;
 if(!isp||!actor||!hasPermission(actor,"settings.subscription.manage")){
  if(request.method!=="GET"&&request.method!=="HEAD")return move("/");
  return url.pathname==="/"?asked(url.searchParams.get("isp")??"",null):move("/");
 }
 const bill=softwareAccount(env,isp.tenant,gateways,"portal");
 let notice=url.searchParams.get("pay")==="failed"?t("The payment did not finish. If money left your account do not pay again; check again in a few minutes.","পেমেন্ট সম্পন্ন হয়নি। টাকা কেটে থাকলে আবার দেবেন না, কয়েক মিনিট পরে দেখুন।"):null;
 if(request.method==="POST"&&url.pathname==="/pay"){
  const form=await request.formData().catch(()=>null),to=await bill.pay(String(form?.get("gateway")),Number(form?.get("months")),now);
  if(to)return move(to);
  notice=t("The payment could not start. Please try again shortly.","পেমেন্ট শুরু করা যায়নি। একটু পরে আবার চেষ্টা করুন।");
 }else if(url.pathname!=="/"||!["GET","HEAD"].includes(request.method))return move("/");
 const account=await bill.summary(now);
 return account?respond(dashboard(bn,t,account,isp.origin,notice,texts)):move("/",cookie("",0));
}
