import {LANGS,t,moduleLabels} from "./content.mjs";
import {css} from "./style.mjs";

// Public product website Worker. It binds only the isolated control-plane DB:
// it reads the published catalog and writes sign-up leads, never an ERP DB,
// tenant, license, payment or credential.
const ID=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const SLUG=/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const PHONE=/^01[3-9][0-9]{8}$/;
const EMAIL=/^[a-z0-9._%+-]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})+$/;
const HEX=/^#[0-9a-fA-F]{6}$/;
const REF=/^JL-[A-Z0-9]{8}$/;
const KINDS=["trial","demo","purchase"];
const RESERVED=new Set(["www","app","api","admin","mail","master","portal","login","demo","support","help","billing","status","static","cdn","erp"]);
const REF_ALPHABET="ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const DAY=86400000;
const MAX_BODY=16384;
const TURNSTILE="https://challenges.cloudflare.com";

const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const hostname=v=>typeof v==="string"&&v.length<=253&&v.includes(".")&&v.split(".").every(s=>ID.test(s));
function httpsOrigin(v){try{const u=new URL(v);return u.protocol==="https:"&&u.origin===v&&!u.port&&hostname(u.hostname)?u.origin:null}catch{return null}}
function httpsUrl(v){try{const u=new URL(v);return u.protocol==="https:"&&!u.username&&!u.password&&hostname(u.hostname)?u.href:null}catch{return null}}
const bounded=(v,max)=>typeof v==="string"&&v.trim()&&v.trim().length<=max&&!/[\u0000-\u001f\u007f]/.test(v)?v.trim():"";
const intVar=(v,fallback,min,max)=>{const n=Number(v);return Number.isSafeInteger(n)&&n>=min&&n<=max?n:fallback};

export function siteConfig(env){
 const origin=httpsOrigin(env.SITE_ORIGIN);
 const aliases=String(env.SITE_ALIAS_HOSTS||"").split(",").map(s=>s.trim().toLowerCase()).filter(hostname);
 const issuer=ID.test(env.PLATFORM_CATALOG_TENANT_ID||"")?env.PLATFORM_CATALOG_TENANT_ID:null;
 const suffix=String(env.SITE_WORKSPACE_SUFFIX||"").trim().toLowerCase();
 const whatsapp=String(env.SITE_WHATSAPP||"").replace(/[^0-9]/g,"");
 const cfg={
  origin,aliases,issuer,db:env.CONTROL_DB&&typeof env.CONTROL_DB.prepare==="function"?env.CONTROL_DB:null,
  brand:bounded(env.SITE_BRAND_NAME,80)||(origin?new URL(origin).hostname:""),
  logo:httpsUrl(env.SITE_LOGO_URL),
  colors:{plum:HEX.test(env.SITE_PRIMARY_COLOR||"")?env.SITE_PRIMARY_COLOR:null,cyan:HEX.test(env.SITE_SECONDARY_COLOR||"")?env.SITE_SECONDARY_COLOR:null},
  hero:{bn:bounded(env.SITE_HERO_TEXT_BN,400),en:bounded(env.SITE_HERO_TEXT_EN,400)},
  loginUrl:httpsUrl(env.SITE_LOGIN_URL),
  suffix:hostname(suffix)?suffix:null,
  contact:{phone:bounded(env.SITE_SUPPORT_PHONE,40),email:EMAIL.test(String(env.SITE_SUPPORT_EMAIL||"").toLowerCase())?String(env.SITE_SUPPORT_EMAIL).toLowerCase():"",whatsapp:whatsapp.length>=10&&whatsapp.length<=15?whatsapp:"",address:bounded(env.SITE_ADDRESS,300)},
  turnstileKey:bounded(env.TURNSTILE_SITE_KEY,200),turnstileSecret:typeof env.TURNSTILE_SECRET==="string"?env.TURNSTILE_SECRET:"",
  hashSecret:typeof env.SITE_HASH_SECRET==="string"&&env.SITE_HASH_SECRET.length>=32?env.SITE_HASH_SECRET:"",
  limits:{ip:intVar(env.SITE_IP_DAILY_LIMIT,5,1,100),phone:intVar(env.SITE_PHONE_DAILY_LIMIT,3,1,20)}
 };
 // Registration fails closed: every abuse control and the catalog issuer must be configured.
 cfg.registrationOpen=env.SITE_REGISTRATION==="on"&&!!(cfg.db&&cfg.issuer&&cfg.turnstileKey&&cfg.turnstileSecret&&cfg.hashSecret);
 return cfg;
}

async function readCatalog(cfg){
 const empty={services:[],plans:[],ok:false};
 if(!cfg.db||!cfg.issuer)return empty;
 try{
  const [services,plans]=await cfg.db.batch([
   cfg.db.prepare("SELECT s.service_id,s.name_en,s.name_bn,s.description_en,s.description_bn,s.feature_keys_json FROM saas_services s JOIN saas_tenants t ON t.tenant_id=s.tenant_id WHERE s.tenant_id=? AND s.enabled=1 ORDER BY s.name_en,s.service_id LIMIT 50").bind(cfg.issuer),
   cfg.db.prepare("SELECT p.service_id,p.plan_id,p.name_en,p.name_bn,p.billing_cycle,p.currency,p.price_minor,p.client_limit,p.trial_days,p.revision FROM saas_service_plans p JOIN saas_services s ON s.tenant_id=p.tenant_id AND s.service_id=p.service_id WHERE p.tenant_id=? AND p.enabled=1 AND s.enabled=1 ORDER BY p.service_id,p.price_minor,p.plan_id LIMIT 300").bind(cfg.issuer)
  ]);
  return {services:(services.results||[]).map(s=>({...s,features:features(s.feature_keys_json)})),plans:plans.results||[],ok:true};
 }catch{return empty}
}
function features(json){try{const v=JSON.parse(json||"[]");return Array.isArray(v)?v.filter(k=>Object.hasOwn(moduleLabels,k)):[]}catch{return []}}

function pickLang(request,url){
 const q=url.searchParams.get("lang");
 if(LANGS.includes(q))return {lang:q,set:true};
 const cookie=/(?:^|;\s*)site_lang=(bn|en)(?:;|$)/.exec(request.headers.get("Cookie")||"");
 if(cookie)return {lang:cookie[1],set:false};
 return {lang:/^en\b/i.test(request.headers.get("Accept-Language")||"")?"en":"bn",set:false};
}
const name=(row,lang)=>lang==="bn"?row.name_bn:row.name_en;
function price(plan,lang){
 if(plan.price_minor===0)return t(lang,"free");
 try{return new Intl.NumberFormat(lang==="bn"?"bn-BD":"en-BD",{style:"currency",currency:plan.currency,maximumFractionDigits:plan.price_minor%100?2:0}).format(plan.price_minor/100)}
 catch{return (plan.price_minor/100).toFixed(2)+" "+plan.currency}
}
const number=(n,lang)=>new Intl.NumberFormat(lang==="bn"?"bn-BD":"en-US").format(n);

function securityHeaders(turnstile){
 const csp=["default-src 'none'","style-src 'self'","img-src 'self' https: data:","form-action 'self'","base-uri 'none'","frame-ancestors 'none'"];
 if(turnstile)csp.push("script-src "+TURNSTILE,"frame-src "+TURNSTILE,"connect-src "+TURNSTILE);
 return {"Content-Security-Policy":csp.join("; "),"X-Content-Type-Options":"nosniff","X-Frame-Options":"DENY","Referrer-Policy":"strict-origin-when-cross-origin",
  "Permissions-Policy":"camera=(), microphone=(), geolocation=()","Strict-Transport-Security":"max-age=31536000"};
}
function respond(body,{status=200,type="text/html; charset=utf-8",cache="public, max-age=300",turnstile=false,lang,headers={}}={}){
 const h=new Headers({...securityHeaders(turnstile),"Content-Type":type,"Cache-Control":cache,...headers});
 if(lang?.set)h.append("Set-Cookie","site_lang="+lang.lang+"; Path=/; Max-Age=31536000; Secure; SameSite=Lax");
 if(lang)h.set("Vary","Accept-Language, Cookie");
 return new Response(body,{status,headers:h});
}

function layout(cfg,lang,{title,active,body,turnstile=false,path="/"}){
 const L=k=>t(lang,k);
 const nav=[["/",L("nav_home"),"home"],["/#products",L("nav_products"),"products"],["/pricing",L("nav_pricing"),"pricing"],["/contact",L("nav_contact"),"contact"]]
  .map(([href,label,key])=>'<a href="'+href+'"'+(active===key?' aria-current="page"':"")+">"+esc(label)+"</a>").join("");
 const other=lang==="bn"?"en":"bn";
 const login=cfg.loginUrl?'<a class="btn ghost" href="'+esc(cfg.loginUrl)+'">'+esc(L("nav_login"))+"</a>":"";
 const brand=cfg.logo?'<img src="'+esc(cfg.logo)+'" alt="'+esc(cfg.brand)+'">':esc(cfg.brand);
 const c=cfg.contact,contact=[c.phone&&esc(c.phone),c.email&&'<a href="mailto:'+esc(c.email)+'">'+esc(c.email)+"</a>"].filter(Boolean).join(" · ");
 return '<!doctype html><html lang="'+lang+'"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
  "<title>"+esc(title?title+" · "+cfg.brand:cfg.brand)+'</title><meta name="description" content="'+esc(cfg.hero[lang]||L("hero_text"))+'">'+
  '<link rel="stylesheet" href="/site.css">'+(cfg.origin?'<link rel="canonical" href="'+esc(cfg.origin+path)+'">':"")+
  (turnstile?'<script src="'+TURNSTILE+'/turnstile/v0/api.js" async defer></script>':"")+"</head><body>"+
  '<a class="skip" href="#main">'+esc(L("nav_home"))+'</a><header class="site"><div class="wrap"><a class="brand" href="/">'+brand+'</a><nav class="main" aria-label="'+esc(cfg.brand)+'">'+nav+
  '<a href="'+esc(path.split("#")[0]+(path.includes("?")?"&":"?")+"lang="+other)+'" lang="'+other+'">'+esc(L("lang_switch"))+"</a>"+login+
  (cfg.registrationOpen?'<a class="btn" href="/register?kind=trial">'+esc(L("nav_trial"))+"</a>":"")+"</nav></div></header>"+
  '<main id="main">'+body+'</main><footer class="site"><div class="wrap"><div>© '+new Date().getUTCFullYear()+" "+esc(cfg.brand)+". "+esc(L("rights"))+"</div>"+(contact?"<div>"+contact+"</div>":"")+"</div></footer></body></html>";
}

function homePage(cfg,lang,catalog){
 const L=k=>t(lang,k);
 const products=catalog.services.length?'<div class="grid">'+catalog.services.map(s=>'<article class="card"><h3>'+esc(name(s,lang))+"</h3><p>"+esc(lang==="bn"?s.description_bn:s.description_en)+'</p><div class="links"><a href="/pricing#'+esc(s.service_id)+'">'+esc(L("product_plans"))+"</a>"+
  (cfg.registrationOpen?'<a href="/register?service='+encodeURIComponent(s.service_id)+'">'+esc(L("product_signup"))+"</a>":"")+"</div></article>").join("")+"</div>":"<p>"+esc(L("products_empty"))+"</p>";
 const keys=[...new Set(catalog.services.flatMap(s=>s.features))];
 const featureBlock=keys.length?'<section class="block"><div class="wrap"><h2>'+esc(L("features_title"))+'</h2><div class="grid">'+keys.map(k=>'<div class="card feature">'+esc(moduleLabels[k][lang==="bn"?0:1])+"</div>").join("")+"</div></div></section>":"";
 const steps=[1,2,3].map(n=>'<article class="card"><h3>'+esc(L("step"+n+"_title"))+"</h3><p>"+esc(L("step"+n+"_text"))+"</p></article>").join("");
 const buttons=cfg.registrationOpen?'<a class="btn" href="/register?kind=trial">'+esc(L("hero_trial"))+'</a><a class="btn ghost" href="/register?kind=demo">'+esc(L("hero_demo"))+"</a>":'<a class="btn" href="/contact">'+esc(L("nav_contact"))+"</a>";
 const cta='<div class="actions">'+buttons+"</div>";
 return layout(cfg,lang,{active:"home",path:"/",body:
  '<section class="hero"><div class="wrap"><h1>'+esc(L("hero_title"))+"</h1><p>"+esc(cfg.hero[lang]||L("hero_text"))+"</p>"+cta+"</div></section>"+
  '<section class="block" id="products"><div class="wrap"><h2>'+esc(L("products_title"))+"</h2>"+products+"</div></section>"+featureBlock+
  '<section class="block"><div class="wrap"><h2>'+esc(L("steps_title"))+'</h2><div class="grid steps">'+steps+"</div></div></section>"+
  '<section class="block cta"><div class="wrap"><h2>'+esc(L("cta_title"))+"</h2><p>"+esc(L("cta_text"))+'</p><div class="actions center">'+buttons+"</div></div></section>"});
}

function planCard(cfg,lang,plan){
 const L=k=>t(lang,k),facts=[plan.client_limit==null?L("unlimited_clients"):t(lang,"limit_clients",{n:number(plan.client_limit,lang)})];
 if(plan.trial_days>0)facts.push(t(lang,"trial_days",{n:number(plan.trial_days,lang)}));
 const link="/register?service="+encodeURIComponent(plan.service_id)+"&plan="+encodeURIComponent(plan.plan_id)+"&kind="+(plan.trial_days>0?"trial":"purchase");
 return '<article class="card plan"><h3>'+esc(name(plan,lang))+'</h3><div class="price">'+esc(price(plan,lang))+(plan.price_minor>0?" <small>"+esc(L(plan.billing_cycle))+"</small>":"")+"</div><ul>"+facts.map(f=>"<li>"+esc(f)+"</li>").join("")+"</ul>"+
  (cfg.registrationOpen?'<a class="btn" href="'+esc(link)+'">'+esc(L("choose_plan"))+"</a>":"")+"</article>";
}
function pricingPage(cfg,lang,catalog){
 const L=k=>t(lang,k);
 const blocks=catalog.services.map(s=>{const plans=catalog.plans.filter(p=>p.service_id===s.service_id);
  return '<section class="block" id="'+esc(s.service_id)+'"><div class="wrap"><h2>'+esc(name(s,lang))+"</h2>"+(plans.length?'<div class="grid">'+plans.map(p=>planCard(cfg,lang,p)).join("")+"</div>":"<p>"+esc(L("pricing_empty"))+' <a href="/contact">'+esc(L("nav_contact"))+"</a></p>")+"</div></section>"}).join("");
 return layout(cfg,lang,{title:L("pricing_title"),active:"pricing",path:"/pricing",body:'<section class="hero"><div class="wrap"><h1>'+esc(L("pricing_title"))+"</h1></div></section>"+(blocks||'<section class="block"><div class="wrap"><p>'+esc(L("products_empty"))+"</p></div></section>")});
}

function contactBlock(cfg,lang){
 const L=k=>t(lang,k),c=cfg.contact,items=[];
 if(c.phone)items.push([L("contact_phone"),'<a href="tel:'+esc(c.phone.replace(/[^0-9+]/g,""))+'">'+esc(c.phone)+"</a>"]);
 if(c.email)items.push([L("contact_email"),'<a href="mailto:'+esc(c.email)+'">'+esc(c.email)+"</a>"]);
 if(c.whatsapp)items.push([L("contact_whatsapp"),'<a href="https://wa.me/'+esc(c.whatsapp)+'">+'+esc(c.whatsapp)+"</a>"]);
 if(c.address)items.push([L("contact_address"),esc(c.address)]);
 return items.length?'<div class="grid">'+items.map(([k,v])=>'<div class="card"><h3>'+esc(k)+"</h3><p>"+v+"</p></div>").join("")+"</div>":"<p>"+esc(L("contact_none"))+"</p>";
}
const contactPage=(cfg,lang)=>layout(cfg,lang,{title:t(lang,"contact_title"),active:"contact",path:"/contact",body:'<section class="hero"><div class="wrap"><h1>'+esc(t(lang,"contact_title"))+"</h1><p>"+esc(t(lang,"contact_intro"))+'</p></div></section><section class="block"><div class="wrap">'+contactBlock(cfg,lang)+"</div></section>"});

function registerPage(cfg,lang,catalog,values={},errors=[]){
 const L=k=>t(lang,k);
 if(!cfg.registrationOpen||!catalog.services.length)return layout(cfg,lang,{title:L("register_title"),path:"/register",body:'<section class="hero"><div class="wrap"><h1>'+esc(L("register_title"))+"</h1><p>"+esc(L("register_closed"))+'</p></div></section><section class="block"><div class="wrap">'+contactBlock(cfg,lang)+"</div></section>"});
 const v=k=>esc(values[k]??"");
 const field=(key,label,input,cls="")=>'<label class="'+cls+'">'+esc(label)+input+"</label>";
 const opt=(value,label,selected)=>'<option value="'+esc(value)+'"'+(selected?" selected":"")+">"+esc(label)+"</option>";
 const service=values.service||catalog.services[0].service_id;
 const plans=catalog.plans.filter(p=>p.service_id===service);
 const planValue=values.plan&&plans.some(p=>p.plan_id===values.plan)?values.plan:"";
 const alert=errors.length?'<div class="alert" role="alert"><strong>'+esc(L("err_title"))+"</strong><ul>"+[...new Set(errors)].map(e=>"<li>"+esc(L(e))+"</li>").join("")+"</ul></div>":"";
 const form='<form class="reg card" method="post" action="/register">'+
  field("kind",L("f_kind"),'<select name="kind">'+KINDS.map(k=>opt(k,L("k_"+k),(values.kind||"trial")===k)).join("")+"</select>")+
  field("service",L("f_service"),'<select name="service" required>'+catalog.services.map(s=>opt(s.service_id,name(s,lang),s.service_id===service)).join("")+"</select>")+
  field("plan",L("f_plan")+" <small>("+L("optional")+")</small>",'<select name="plan">'+opt("",L("f_plan_none"),!planValue)+catalog.plans.map(p=>opt(p.plan_id,name(catalog.services.find(s=>s.service_id===p.service_id),lang)+" · "+name(p,lang)+" · "+price(p,lang),p.plan_id===planValue&&p.service_id===service)).join("")+"</select>")+
  field("business",L("f_business"),'<input name="business" required maxlength="120" autocomplete="organization" value="'+v("business")+'">')+
  field("contact",L("f_contact"),'<input name="contact" required maxlength="80" autocomplete="name" value="'+v("contact")+'">')+
  field("phone",L("f_phone")+" <small>"+esc(L("f_phone_hint"))+"</small>",'<input name="phone" required inputmode="numeric" pattern="01[3-9][0-9]{8}" maxlength="14" autocomplete="tel" value="'+v("phone")+'">')+
  field("email",L("f_email"),'<input name="email" type="email" required maxlength="200" autocomplete="email" value="'+v("email")+'">')+
  field("area",L("f_area")+" <small>("+L("optional")+")</small>",'<input name="area" maxlength="120" value="'+v("area")+'">')+
  field("clients",L("f_clients")+" <small>("+L("optional")+")</small>",'<input name="clients" inputmode="numeric" maxlength="7" value="'+v("clients")+'">')+
  (cfg.suffix?field("slug",L("f_slug")+" <small>"+esc(L("f_slug_hint"))+" · ."+esc(cfg.suffix)+"</small>",'<input name="slug" maxlength="40" pattern="[a-z0-9][a-z0-9-]{1,38}[a-z0-9]" value="'+v("slug")+'">'):"")+
  field("note",L("f_note")+" <small>("+L("optional")+")</small>",'<textarea name="note" maxlength="1000">'+v("note")+"</textarea>","full")+
  '<div class="hp" aria-hidden="true"><label>Website<input name="website" tabindex="-1" autocomplete="off"></label></div>'+
  '<label class="check full"><input type="checkbox" name="consent" value="yes" required'+(values.consent==="yes"?" checked":"")+">"+esc(L("f_consent"))+"</label>"+
  '<div class="cf-turnstile full" data-sitekey="'+esc(cfg.turnstileKey)+'" data-language="'+lang+'"></div>'+
  '<div class="full"><button class="btn" type="submit">'+esc(L("submit"))+"</button></div></form>";
 return layout(cfg,lang,{title:L("register_title"),path:"/register",turnstile:true,body:'<section class="hero"><div class="wrap"><h1>'+esc(L("register_title"))+"</h1><p>"+esc(L("register_intro"))+'</p></div></section><section class="block"><div class="wrap">'+alert+form+"</div></section>"});
}
const donePage=(cfg,lang,ref)=>layout(cfg,lang,{title:t(lang,"done_title"),path:"/register/done",body:'<section class="block"><div class="wrap"><div class="card"><h1>'+esc(t(lang,"done_title"))+"</h1><p>"+esc(t(lang,"done_text"))+"</p><p>"+esc(t(lang,"done_ref"))+':</p><p class="ref">'+esc(ref)+'</p><a class="btn ghost" href="/">'+esc(t(lang,"back_home"))+"</a></div></div></section>"});
const notFound=(cfg,lang)=>layout(cfg,lang,{title:t(lang,"not_found"),path:"/",body:'<section class="block"><div class="wrap"><h1>'+esc(t(lang,"not_found"))+'</h1><a class="btn" href="/">'+esc(t(lang,"back_home"))+"</a></div></section>"});

function themeCss(cfg){
 let out=css;
 if(cfg.colors.plum||cfg.colors.cyan)out+=":root{"+(cfg.colors.plum?"--jos-logo-plum:"+cfg.colors.plum+";":"")+(cfg.colors.cyan?"--jos-logo-cyan:"+cfg.colors.cyan+";":"")+"}";
 return out;
}

async function hmac(secret,value){
 const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 return [...new Uint8Array(await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(value)))].map(b=>b.toString(16).padStart(2,"0")).join("");
}
function reference(){const bytes=crypto.getRandomValues(new Uint8Array(8));return "JL-"+[...bytes].map(b=>REF_ALPHABET[b%REF_ALPHABET.length]).join("")}

async function readForm(request){
 const type=(request.headers.get("Content-Type")||"").split(";")[0].trim().toLowerCase();
 if(type!=="application/x-www-form-urlencoded")return null;
 const declared=Number(request.headers.get("Content-Length")||0);
 if(declared>MAX_BODY)return null;
 const body=await request.text();
 if(body.length>MAX_BODY)return null;
 return new URLSearchParams(body);
}
function one(form,key){const all=form.getAll(key);return all.length===1?all[0]:all.length?null:""}

export function validateSignup(form,catalog,cfg){
 const errors=[],values={};
 for(const key of ["kind","service","plan","business","contact","phone","email","area","clients","slug","note","consent","website"]){
  const v=one(form,key);if(v===null)return {errors:["err_required"],values:{}};values[key]=v.trim();
 }
 values.phone=values.phone.replace(/[\s-]/g,"").replace(/^\+?880/,"0");
 values.email=values.email.toLowerCase();
 if(!KINDS.includes(values.kind))values.kind="trial";
 const text=(key,min,max)=>values[key].length>=min&&values[key].length<=max&&!/[\u0000-\u001f\u007f]/.test(values[key]);
 if(!text("business",2,120)||!text("contact",2,80))errors.push("err_required");
 if(!text("area",0,120)||!/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]{0,1000}$/.test(values.note))errors.push("err_required");
 if(!PHONE.test(values.phone))errors.push("err_phone");
 if(!EMAIL.test(values.email)||values.email.length>200)errors.push("err_email");
 const service=catalog.services.find(s=>s.service_id===values.service);
 if(!service)errors.push("err_service");
 let plan=null;
 if(values.plan){plan=catalog.plans.find(p=>p.service_id===values.service&&p.plan_id===values.plan);if(!plan)errors.push("err_plan")}
 if(values.clients&&!/^[0-9]{1,7}$/.test(values.clients))errors.push("err_required");
 if(values.slug&&(!cfg.suffix||!SLUG.test(values.slug)||RESERVED.has(values.slug)))errors.push("err_slug");
 if(values.consent!=="yes")errors.push("err_consent");
 if(values.website)errors.push("err_check");
 return {errors,values,plan};
}

async function verifyTurnstile(cfg,token,ip){
 if(typeof token!=="string"||!token||token.length>2048)return false;
 const body=new URLSearchParams({secret:cfg.turnstileSecret,response:token});if(ip)body.set("remoteip",ip);
 try{
  const r=await fetch(TURNSTILE+"/turnstile/v0/siteverify",{method:"POST",body,redirect:"error"});
  if(!r.ok)return false;const result=await r.json();
  return result?.success===true&&result.hostname===new URL(cfg.origin).hostname;
 }catch{return false}
}

async function throttled(cfg,ip,phone,now){
 const day=Math.floor(now/DAY),db=cfg.db,start=day*DAY;
 const [ipKey,phoneKey]=await Promise.all([hmac(cfg.hashSecret,"ip|"+ip+"|"+day),hmac(cfg.hashSecret,"phone|"+phone+"|"+day)]);
 const bump=key=>db.prepare("INSERT INTO site_signup_throttle(bucket,window_start_ms,hits) VALUES(?,?,1) ON CONFLICT(bucket) DO UPDATE SET hits=hits+1 WHERE hits<1000000").bind(key,start);
 const results=await db.batch([db.prepare("DELETE FROM site_signup_throttle WHERE window_start_ms<?").bind(start-DAY),bump(ipKey),bump(phoneKey),
  db.prepare("SELECT bucket,hits FROM site_signup_throttle WHERE bucket IN (?,?)").bind(ipKey,phoneKey)]);
 const hits=new Map((results[3].results||[]).map(r=>[r.bucket,r.hits]));
 return (hits.get(ipKey)||0)>cfg.limits.ip||(hits.get(phoneKey)||0)>cfg.limits.phone;
}

async function slugTaken(cfg,slug){
 const host=slug+"."+cfg.suffix;
 return !!await cfg.db.prepare("SELECT 1 FROM saas_tenants WHERE tenant_id=? UNION ALL SELECT 1 FROM saas_domains WHERE hostname=? LIMIT 1").bind(slug,host).first();
}

async function submitSignup(request,cfg,lang,catalog){
 const fail=(values,errors,status)=>respond(registerPage(cfg,lang,catalog,values,errors),{status,cache:"no-store",turnstile:cfg.registrationOpen,lang});
 if(!cfg.registrationOpen||!catalog.ok||!catalog.services.length)return respond(registerPage(cfg,lang,catalog),{status:503,cache:"no-store",lang});
 if(request.headers.get("Origin")!==cfg.origin)return respond("Forbidden",{status:403,type:"text/plain; charset=utf-8",cache:"no-store"});
 const form=await readForm(request);
 if(!form)return fail({},["err_required"],400);
 const {errors,values,plan}=validateSignup(form,catalog,cfg);
 if(errors.length)return fail(values,errors,422);
 const ip=request.headers.get("CF-Connecting-IP")||"";
 if(!await verifyTurnstile(cfg,one(form,"cf-turnstile-response"),ip))return fail(values,["err_check"],400);
 const now=Date.now();
 try{
  if(await throttled(cfg,ip,values.phone,now))return fail(values,["err_limit"],429);
  if(values.slug&&await slugTaken(cfg,values.slug))return fail(values,["err_slug"],409);
  const insert=()=>cfg.db.prepare("INSERT INTO site_signup_requests(request_id,reference,kind,business_name,contact_name,phone,email,area,client_count,service_id,plan_id,plan_revision,requested_slug,note,language,created_at_ms,updated_at_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING")
   .bind(crypto.randomUUID(),reference(),values.kind,values.business,values.contact,values.phone,values.email,values.area,values.clients?Number(values.clients):null,values.service,plan?.plan_id??null,plan?.revision??null,values.slug||null,values.note,lang,now,now).run();
  const open=()=>cfg.db.prepare("SELECT reference FROM site_signup_requests WHERE phone=? AND service_id=? AND state IN ('new','contacted')").bind(values.phone,values.service).first();
  // An open request for the same phone and product is returned as-is, so retries never duplicate leads.
  let row=null;for(let i=0;i<2&&!row;i++){await insert();row=await open()}
  if(!row)return fail(values,["err_busy"],503);
  return new Response(null,{status:303,headers:{...securityHeaders(false),"Cache-Control":"no-store",Location:"/register/done?ref="+encodeURIComponent(row.reference)}});
 }catch{return fail(values,["err_busy"],503)}
}

export default {
 async fetch(request,env){
  const cfg=siteConfig(env),url=new URL(request.url);
  if(!cfg.origin)return respond("Site not configured",{status:503,type:"text/plain; charset=utf-8",cache:"no-store"});
  if(cfg.aliases.includes(url.hostname)&&url.hostname!==new URL(cfg.origin).hostname)
   return new Response(null,{status:301,headers:{Location:cfg.origin+url.pathname+url.search,"Cache-Control":"public, max-age=3600"}});
  if(url.origin!==cfg.origin)return respond("Not found",{status:404,type:"text/plain; charset=utf-8",cache:"no-store"});
  const method=request.method==="HEAD"?"GET":request.method,path=url.pathname.replace(/\/+$/,"")||"/";
  if(path==="/site.css"&&method==="GET")return respond(themeCss(cfg),{type:"text/css; charset=utf-8"});
  if(path==="/robots.txt"&&method==="GET")return respond("User-agent: *\nDisallow: /register/done\nSitemap: "+cfg.origin+"/sitemap.xml\n",{type:"text/plain; charset=utf-8"});
  if(path==="/sitemap.xml"&&method==="GET")return respond('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+["/","/pricing","/register","/contact"].map(p=>"<url><loc>"+esc(cfg.origin+p)+"</loc></url>").join("")+"</urlset>",{type:"application/xml; charset=utf-8"});
  const lang=pickLang(request,url);
  if(path==="/register"&&method==="POST")return submitSignup(request,cfg,lang.lang,await readCatalog(cfg));
  if(method!=="GET")return respond("Method not allowed",{status:405,type:"text/plain; charset=utf-8",cache:"no-store",headers:{Allow:"GET, HEAD"+(path==="/register"?", POST":"")}});
  if(path==="/")return respond(homePage(cfg,lang.lang,await readCatalog(cfg)),{lang});
  if(path==="/pricing")return respond(pricingPage(cfg,lang.lang,await readCatalog(cfg)),{lang});
  if(path==="/contact")return respond(contactPage(cfg,lang.lang),{lang});
  if(path==="/register"){
   const catalog=await readCatalog(cfg),q=k=>url.searchParams.get(k)||"";
   const values={kind:KINDS.includes(q("kind"))?q("kind"):"trial",service:catalog.services.some(s=>s.service_id===q("service"))?q("service"):"",plan:ID.test(q("plan"))?q("plan"):""};
   return respond(registerPage(cfg,lang.lang,catalog,values),{cache:"no-store",turnstile:cfg.registrationOpen,lang});
  }
  if(path==="/register/done"){
   const ref=url.searchParams.get("ref")||"";
   if(!REF.test(ref))return new Response(null,{status:303,headers:{Location:"/register","Cache-Control":"no-store"}});
   return respond(donePage(cfg,lang.lang,ref),{cache:"no-store",lang,headers:{"X-Robots-Tag":"noindex"}});
  }
  return respond(notFound(cfg,lang.lang),{status:404,cache:"no-store",lang});
 }
};
