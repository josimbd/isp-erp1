import {joslinkLicenseAPI,joslinkLicenseAdmin} from "./joslink-license-control.mjs";
import {enterpriseMatrix} from "./enterprise-matrix.mjs";
import {ispLicensing} from "./isp-licenses.mjs";
import {cacheLicensing} from "./cache-licenses.mjs";
import {cacheTrialClaims} from "./cache-trial-claims.mjs";
import {grantSubscriptionAccess} from "./subscription-access.mjs";
import {publicDemo,manageDemoLinks} from "./demo-links.mjs";
import {publicSignups,signupsReady} from "./public-signups.mjs";
// Standalone control-plane Worker. Never bind the ERP DB/CACHE or deploy via the ERP workflow.
const SLUG=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const EMAIL=/^[^\s@]+@[^\s@]+$/;
const HEADERS={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","X-Frame-Options":"DENY","Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"};
const reply=(body,status=200,headers={})=>new Response(body,{status,headers:{...HEADERS,"Content-Type":"text/plain; charset=utf-8",...headers}});
const json=(body,status=200)=>reply(JSON.stringify(body),status,{"Content-Type":"application/json; charset=utf-8"});
function hostname(value){
 if(typeof value!=="string"||value.length>253||!value.includes(".")||!/[a-z]/.test(value.split(".").at(-1))||!value.split(".").every(s=>SLUG.test(s)))return false;
 try{return new URL("https://"+value).hostname===value}catch{return false}
}
function controlOrigin(value){
 try{const url=new URL(value);return url.protocol==="https:"&&url.origin===value&&!url.port&&hostname(url.hostname)?url.origin:null}catch{return null}
}
async function masterIdentity(env,ctx){
 // Trust the platform-injected Access context only, never HTTP identity headers
 // or tenant staff/session cookies. Require the exact dedicated Access audience.
 const aud=env.MASTER_ACCESS_AUD;
 const access=ctx?.access;
 if(typeof aud!=="string"||!aud||!access||!(access.aud===aud||(Array.isArray(access.aud)&&access.aud.includes(aud))))return null;
 const allowed=typeof env.MASTER_EMAIL_ALLOWLIST==="string"?env.MASTER_EMAIL_ALLOWLIST.split(",").map(s=>s.trim().toLowerCase()).filter(s=>EMAIL.test(s)&&s.length<=200):[];
 if(!allowed.length||typeof access.getIdentity!=="function")return null;
 try{
  const identity=await access.getIdentity(),email=typeof identity?.email==="string"?identity.email.trim().toLowerCase():"";
  return allowed.includes(email)?email:null;
 }catch{return null}
}
const esc=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
async function listTenants(db,after){
 const data=await db.prepare("SELECT t.tenant_id,t.display_name,t.state,t.created_at,l.term,l.starts_at_ms,l.expires_at_ms,(SELECT count(*) FROM saas_domains d WHERE d.tenant_id=t.tenant_id AND d.verified_at_ms IS NOT NULL) verified_domains,(SELECT count(*) FROM saas_domains d WHERE d.tenant_id=t.tenant_id) domains,(SELECT count(*) FROM saas_module_grants g WHERE g.tenant_id=t.tenant_id AND g.enabled=1) enabled_modules FROM saas_tenants t LEFT JOIN saas_licenses l ON l.tenant_id=t.tenant_id WHERE t.tenant_id>? ORDER BY t.tenant_id LIMIT 101").bind(after).all();
 if(!Array.isArray(data?.results))throw Error("Registry query failed");
 return {tenants:data.results.slice(0,100),next:data.results.length>100?data.results[99].tenant_id:null};
}
function page(result,licenseReady,cacheLicenseReady){
 const rows=result.tenants.map(t=>"<tr><td>"+esc(t.tenant_id)+"</td><td>"+esc(t.display_name)+"</td><td>"+esc(t.state)+"</td><td>"+esc(t.term||"Not assigned")+"</td><td>"+esc(t.expires_at_ms===null&&t.term==="lifetime"?"Lifetime":Number.isSafeInteger(t.expires_at_ms)&&t.expires_at_ms<=8640000000000000?new Date(t.expires_at_ms).toISOString().slice(0,10):"—")+"</td><td>"+esc(t.verified_domains)+" / "+esc(t.domains)+"</td><td>"+esc(t.enabled_modules)+"</td><td>"+(t.state==="pending"?'<a href="/tenants/configure?tenant_id='+encodeURIComponent(t.tenant_id)+'">Configure</a>':"—")+(licenseReady?' <a href="/saas/license-terms?tenant_id='+encodeURIComponent(t.tenant_id)+'">License package</a>':'')+' <a href="/tenants/payment-permissions?tenant_id='+encodeURIComponent(t.tenant_id)+'">Payments</a> <a href="/tenants/feature-matrix?tenant_id='+encodeURIComponent(t.tenant_id)+'">Feature matrix</a> <a href="/tenants/demo-links?tenant_id='+encodeURIComponent(t.tenant_id)+'">Demo links</a>'+(cacheLicenseReady?' <a href="/tenants/cache-licenses?tenant_id='+encodeURIComponent(t.tenant_id)+'">Cache licenses</a>':'')+'</td></tr>').join("");
 const next=result.next?'<a href="/?after='+encodeURIComponent(result.next)+'">Next page</a>':"";
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ISP Platform · Master Admin</title><style>:root{color-scheme:light dark;font:15px system-ui,sans-serif}body{margin:0}header{background:#153660;color:white;padding:20px}main{max-width:1100px;margin:auto;padding:20px}section{border:1px solid #8791a2;border-radius:12px;padding:16px;margin-bottom:20px}form{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;align-items:end}label{display:grid;gap:6px}input,button{font:inherit;padding:10px;border:1px solid #8791a2;border-radius:6px;background:Canvas;color:CanvasText}button{background:#2357a1;color:white}table{border-collapse:collapse;width:100%;text-align:left}th,td{padding:9px;border-bottom:1px solid #8791a2;white-space:nowrap}.table{overflow:auto}small{display:block;margin-top:8px}a{display:inline-block;padding:8px}h1,h2{margin:0 0 10px}</style></head><body><header><h1>ISP Platform · Master Admin</h1>Isolated tenant registry · <a href="/saas">Platform branding &amp; service catalog</a></header><main><section><h2>New ISP — pending setup</h2><form method="post" action="/tenants"><label>ISP ID<input name="tenant_id" required maxlength="63" pattern="[a-z0-9]+(?:-[a-z0-9]+)*"></label><label>Company name<input name="display_name" required maxlength="120"></label><label>ERP domain (unverified)<input name="hostname" required maxlength="253" placeholder="erp.example.com"></label><button type="submit">Create pending ISP</button></form><small>Does not allocate resources, enable modules or activate service. Domain and storage ownership require independent verification.</small></section><section><h2>ISP registry</h2><div class="table"><table><thead><tr><th>ISP ID</th><th>Company</th><th>State</th><th>License</th><th>Expiry (UTC)</th><th>Verified domains</th><th>Enabled modules</th><th>Setup</th></tr></thead><tbody>'+ (rows||'<tr><td colspan="8">No registered ISPs.</td></tr>')+'</tbody></table></div>'+next+'</section></main></body></html>';
}
async function readBoundedForm(request,maxBytes=4096){
 const contentType=(request.headers.get("Content-Type")||"").split(";")[0].trim().toLowerCase();
 if(contentType!=="application/x-www-form-urlencoded"||!request.body)throw Error("Form required");
 const reader=request.body.getReader();let total=0;const chunks=[];
 try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>maxBytes){await reader.cancel();throw Error("Form too large")}chunks.push(value)}}finally{reader.releaseLock()}
 const data=new Uint8Array(total);let offset=0;for(const c of chunks){data.set(c,offset);offset+=c.byteLength}
 return new URLSearchParams(new TextDecoder("utf-8",{fatal:true}).decode(data));
}
async function readSmallForm(request){
 const form=await readBoundedForm(request);
 const fields=["tenant_id","display_name","hostname"];
 if([...form.keys()].length!==fields.length||fields.some(k=>form.getAll(k).length!==1))throw Error("Invalid fields");
 const tenantId=form.get("tenant_id"),name=form.get("display_name")?.trim(),host=form.get("hostname");
 if(!SLUG.test(tenantId)||!name||name.length>120||/[\u0000-\u001f\u007f]/.test(name)||!hostname(host))throw Error("Invalid values");
 return {tenantId,name,host};
}

const TERMS=["trial","monthly","yearly","lifetime","custom"];
const LIMIT_KEYS=["clients","staff","routers","olts","switches"];
const dateMs=value=>{
 if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value))return null;
 const ms=Date.parse(value+"T00:00:00.000Z");
 return Number.isSafeInteger(ms)&&ms>=0&&new Date(ms).toISOString().slice(0,10)===value?ms:null;
};
const isoDate=ms=>Number.isSafeInteger(ms)&&ms>=0&&ms<=253402214400000?new Date(ms).toISOString().slice(0,10):"";
async function pendingConfig(db,id){
 const tenant=await db.prepare("SELECT tenant_id,display_name,state FROM saas_tenants WHERE tenant_id=?").bind(id).first();
 if(!tenant||tenant.state!=="pending")return null;
 const [catalog,grants,limits,license,revision]=await Promise.all([
  db.prepare("SELECT module_key FROM saas_module_catalog ORDER BY module_key LIMIT 101").all(),
  db.prepare("SELECT module_key,enabled FROM saas_module_grants WHERE tenant_id=?").bind(id).all(),
  db.prepare("SELECT resource_key,max_count FROM saas_limits WHERE tenant_id=?").bind(id).all(),
  db.prepare("SELECT term,starts_at_ms,expires_at_ms FROM saas_licenses WHERE tenant_id=?").bind(id).first(),
  db.prepare("SELECT COALESCE(MAX(revision),0) AS revision FROM saas_pending_config_revisions WHERE tenant_id=?").bind(id).first()
 ]);
 const keys=catalog.results.map(r=>r.module_key);
 if(!keys.length||keys.length>100||keys.some(k=>typeof k!=="string"||!/^[a-z][a-z0-9_]{0,63}$/.test(k)))throw Error("Invalid catalog");
 return {tenant,keys,grants:Object.fromEntries(grants.results.map(r=>[r.module_key,r.enabled])),limits:Object.fromEntries(limits.results.map(r=>[r.resource_key,r.max_count])),license,revision:revision.revision};
}
function configPage(c){
 const license=c.license, options=TERMS.map(t=>'<option value="'+t+'"'+((license?.term||"trial")===t?" selected":"")+'>'+t+'</option>').join("");
 const modules=c.keys.map(k=>'<label>'+esc(k.replaceAll("_"," "))+'<select name="module.'+esc(k)+'"><option value="0"'+(c.grants[k]===1?"":" selected")+'>OFF</option><option value="1"'+(c.grants[k]===1?" selected":"")+'>ON</option></select></label>').join("");
 const limits=LIMIT_KEYS.map(k=>'<label>'+esc(k)+' limit<input name="limit.'+k+'" maxlength="16" required value="'+esc(c.limits[k]===null?"unlimited":c.limits[k]??0)+'"></label>').join("");
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pending ISP settings</title><style>:root{color-scheme:light dark;font:15px system-ui,sans-serif}body{margin:0}main{max-width:1100px;margin:auto;padding:20px}h1{font-size:24px}section{border:1px solid #8791a2;border-radius:12px;padding:16px;margin:14px 0}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px}label{display:grid;gap:6px}input,select,button{font:inherit;padding:10px;border:1px solid #8791a2;border-radius:6px;background:Canvas;color:CanvasText}button{background:#2357a1;color:white}a{display:inline-block;padding:8px}</style></head><body><main><a href="/">Back to ISP registry</a><h1>Pending settings · '+esc(c.tenant.display_name)+'</h1><p>ISP ID: '+esc(c.tenant.tenant_id)+' · Revision '+esc(c.revision)+'</p><p>Draft configuration only. Saving does not activate service, assign resources, change customer data, or initiate payments.</p><form method="post" action="/tenants/configure"><input type="hidden" name="tenant_id" value="'+esc(c.tenant.tenant_id)+'"><input type="hidden" name="revision" value="'+esc(c.revision)+'"><section><h2>License</h2><div class="grid"><label>Term<select name="term">'+options+'</select></label><label>Starts (UTC)<input type="date" name="starts" required value="'+isoDate(license?.starts_at_ms??Date.now())+'"></label><label>Expiry (exclusive UTC)<input type="date" name="expires" value="'+isoDate(license?.expires_at_ms)+'"></label></div><p>Lifetime requires a blank expiry. Other terms require an expiry after the start date. Dates are explicit; no automatic renewal.</p></section><section><h2>Module access</h2><div class="grid">'+modules+'</div></section><section><h2>Usage limits</h2><p>Enter a whole number (0 disables new usage) or unlimited.</p><div class="grid">'+limits+'</div></section><button type="submit">Save pending configuration</button></form></main></body></html>';
}
function validatePendingForm(form,c){
 const fields=["tenant_id","revision","term","starts","expires",...c.keys.map(k=>"module."+k),...LIMIT_KEYS.map(k=>"limit."+k)];
 if([...form.keys()].length!==fields.length||fields.some(k=>form.getAll(k).length!==1))return null;
 const rawRevision=form.get("revision"),revision=Number(rawRevision),term=form.get("term"),starts=dateMs(form.get("starts")),rawExpiry=form.get("expires"),expires=rawExpiry===""?null:dateMs(rawExpiry);
 if(!/^(0|[1-9]\d{0,15})$/.test(rawRevision)||!Number.isSafeInteger(revision)||revision>=Number.MAX_SAFE_INTEGER||
  !TERMS.includes(term)||starts===null||(term==="lifetime"?rawExpiry!=="":expires===null||expires<=starts))return null;
 const grants={},limits={};
 for(const k of c.keys){const v=form.get("module."+k);if(v!=="0"&&v!=="1")return null;grants[k]=Number(v)}
 for(const k of LIMIT_KEYS){const v=form.get("limit."+k);if(v==="unlimited"){limits[k]=null;continue}if(!/^(0|[1-9]\d{0,15})$/.test(v)||!Number.isSafeInteger(Number(v)))return null;limits[k]=Number(v)}
 return {revision,term,starts,expires,grants,limits};
}
async function savePendingConfig(db,id,actor,c){
 // The first statement deliberately violates NOT NULL if pending state/revision
 // has changed, aborting the entire transactional D1 batch before any writes.
 const statements=[
  db.prepare("INSERT INTO saas_pending_config_revisions(tenant_id,revision,actor_subject,snapshot_json) VALUES((SELECT tenant_id FROM saas_tenants WHERE tenant_id=? AND state='pending' AND (SELECT COALESCE(MAX(revision),0) FROM saas_pending_config_revisions WHERE tenant_id=?)=?),?,?,?)").bind(id,id,c.revision,c.revision+1,"access-email:"+actor,JSON.stringify(c)),
  db.prepare("INSERT INTO saas_licenses(tenant_id,term,starts_at_ms,expires_at_ms) VALUES(?,?,?,?) ON CONFLICT(tenant_id) DO UPDATE SET term=excluded.term,starts_at_ms=excluded.starts_at_ms,expires_at_ms=excluded.expires_at_ms").bind(id,c.term,c.starts,c.expires),
  ...Object.entries(c.grants).map(([k,v])=>db.prepare("INSERT INTO saas_module_grants(tenant_id,module_key,enabled) VALUES(?,?,?) ON CONFLICT(tenant_id,module_key) DO UPDATE SET enabled=excluded.enabled").bind(id,k,v)),
  ...Object.entries(c.limits).map(([k,v])=>db.prepare("INSERT INTO saas_limits(tenant_id,resource_key,max_count) VALUES(?,?,?) ON CONFLICT(tenant_id,resource_key) DO UPDATE SET max_count=excluded.max_count").bind(id,k,v)),
  db.prepare("INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id) VALUES(?,?,'tenant.configure_pending',?)").bind("access-email:"+actor,id,crypto.randomUUID())
 ];
 await db.batch(statements);
}

// Payment entitlements share the existing tenant registry and immutable audit log.
const PAYMENT_GATEWAY_KEYS=["bkash","bkash_paybill","nagad","nagad_paybill","upay","sslcommerz","rocket","merchant_webhook"];
const PAYMENT_FEATURE_KEYS=["configure_credentials","live_mode","auto_settlement_renewal","paybill_webhook","manual_approval"];
const paymentGrantKeys=[...PAYMENT_GATEWAY_KEYS.map(k=>"gateway."+k),...PAYMENT_FEATURE_KEYS.map(k=>"feature."+k)];
async function paymentConfig(db,id){
 const tenant=await db.prepare("SELECT tenant_id,display_name,state FROM saas_tenants WHERE tenant_id=?").bind(id).first();
 if(!tenant)return null;
 const rows=await db.prepare("SELECT grant_key,enabled FROM saas_payment_grants WHERE tenant_id=?").bind(id).all();
 return {tenant,grants:Object.fromEntries(rows.results.map(r=>[r.grant_key,r.enabled]))};
}
function paymentPage(c){
 const controls=paymentGrantKeys.map(k=>'<label style="display:block;padding:8px"><input type="checkbox" name="'+esc(k)+'" value="1"'+(c.grants[k]===1?' checked':'')+'> '+esc(k.replaceAll("_"," "))+'</label>').join("");
 return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ISP payment permissions</title><main style="max-width:800px;margin:auto;padding:20px;font:16px system-ui"><a href="/">ISP registry</a><h1>Payment permissions · '+esc(c.tenant.display_name)+'</h1><p>Central policy only; does not activate merchant accounts or send payments.</p><form method="post" action="/tenants/payment-permissions"><input type="hidden" name="tenant_id" value="'+esc(c.tenant.tenant_id)+'">'+controls+'<button>Save permissions</button></form></main></html>';
}

 // The catalog issuer is configured independently of the caller and must
 // already exist in the canonical registry. Never infer it from Host or input.
async function catalogTenant(db,env){
 const id=env.PLATFORM_CATALOG_TENANT_ID;
 if(typeof id!=="string"||!SLUG.test(id))return null;
 return (await db.prepare("SELECT tenant_id FROM saas_tenants WHERE tenant_id=?").bind(id).first())?.tenant_id||null;
}
const boundedText=(form,key,max,required=false)=>{
 if(form.getAll(key).length!==1)throw Error("Invalid field");
 const value=form.get(key).trim();
 if(value.length>max||(required&&!value)||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))throw Error("Invalid text");
 return value;
};
function integerField(form,key,max=Number.MAX_SAFE_INTEGER){
 const value=boundedText(form,key,16,true);
 if(!/^\d+$/.test(value)||!Number.isSafeInteger(Number(value))||Number(value)>max)throw Error("Invalid number");
 return Number(value);
}
function catalogId(form,key){const value=boundedText(form,key,63,true);if(!SLUG.test(value))throw Error("Invalid ID");return value;}
function flag(form,key){const values=form.getAll(key);if(values.length>1||(values.length===1&&values[0]!=="1"))throw Error("Invalid flag");return values.length===1?1:0;}
function draftAsset(form,key,origin){
 const value=boundedText(form,key,2048);
 if(!value)return "";
 if(/[\\\s\u0000-\u001f]/.test(value))throw Error("Invalid asset");
 const u=new URL(value,origin);
 if(u.protocol!=="https:"||u.username||u.password||u.hash||!hostname(u.hostname))throw Error("Invalid asset");
 if(value.startsWith("/")&&!value.startsWith("//")&&u.origin===origin)return value;
 if(!value.startsWith("https://")||u.port)throw Error("Invalid asset");
 return u.href; // Stored as draft only: never fetched or rendered here.
}
async function currentBrand(db,tenant){
 return await db.prepare("SELECT revision,platform_name,light_logo,dark_logo,favicon,primary_color,secondary_color,primary_domain,wildcard_suffix FROM platform_branding_settings WHERE tenant_id=? ORDER BY revision DESC LIMIT 1").bind(tenant).first();
}
async function catalogView(db,tenant,url){
 const after=url.searchParams.get("after")||"";
 const selected=url.searchParams.get("service")||"";
 const planAfter=url.searchParams.get("plan_after")||"";
 if(url.searchParams.getAll("after").length>1||url.searchParams.getAll("service").length>1||url.searchParams.getAll("plan_after").length>1||[after,selected,planAfter].some(x=>x&&!SLUG.test(x)))throw Error("Invalid cursor");
 const [brand,services,modules]=await Promise.all([
  currentBrand(db,tenant),
  db.prepare("SELECT * FROM saas_services WHERE tenant_id=? AND service_id>? ORDER BY service_id LIMIT 51").bind(tenant,after).all(),
  db.prepare("SELECT module_key FROM saas_module_catalog ORDER BY module_key").all()
 ]);
 const service=selected?await db.prepare("SELECT * FROM saas_services WHERE tenant_id=? AND service_id=?").bind(tenant,selected).first():null;
 const plans=service?await db.prepare("SELECT * FROM saas_service_plans WHERE tenant_id=? AND service_id=? AND plan_id>? ORDER BY plan_id LIMIT 51").bind(tenant,selected,planAfter).all():{results:[]};
 return {brand,services:services.results.slice(0,50),next:services.results.length>50?services.results[49].service_id:null,modules:modules.results,service,plans:plans.results.slice(0,50),planNext:plans.results.length>50?plans.results[49].plan_id:null};
}
function saasAdminPage(data){
 const {brand,services,service,plans,modules}=data;
 const field=(label,key,value="",type="text",extra="")=>'<label>'+esc(label)+'<input type="'+type+'" name="'+key+'" value="'+esc(value??"")+'" '+extra+'></label>';
 const hidden=(key,value)=>'<input type="hidden" name="'+key+'" value="'+esc(value)+'">';
 const check=(label,key,checked,value="1")=>'<label class="check"><input type="checkbox" name="'+key+'" value="'+esc(value)+'" '+(checked?"checked":"")+'>'+esc(label)+'</label>';
 const revision=v=>hidden("revision",v?.revision||0);
 const features=v=>{let selected=[];try{selected=JSON.parse(v?.feature_keys_json||"[]")}catch{}return '<fieldset><legend>Canonical module feature flags</legend>'+modules.map(m=>check(m.module_key,"feature",selected.includes(m.module_key),m.module_key)).join("")+'</fieldset>'};
 const serviceForm=v=>'<form method="post" action="/saas">'+hidden("intent","service")+revision(v)+(v?hidden("service_id",v.service_id):field("Service ID","service_id","","text","required maxlength=63"))+field("English name","name_en",v?.name_en,"text","required maxlength=120")+field("বাংলা নাম","name_bn",v?.name_bn,"text","required maxlength=120")+field("Icon key","icon",v?.icon,"text","maxlength=80")+field("English description","description_en",v?.description_en,"text","maxlength=2000")+field("বাংলা বিবরণ","description_bn",v?.description_bn,"text","maxlength=2000")+features(v)+check("Published in catalog","enabled",v?.enabled===1)+'<button>Save service</button></form>';
 const planForm=v=>'<form method="post" action="/saas">'+hidden("intent","plan")+revision(v)+hidden("service_id",service.service_id)+(v?hidden("plan_id",v.plan_id):field("Plan ID","plan_id","","text","required maxlength=63"))+field("English name","name_en",v?.name_en,"text","required maxlength=120")+field("বাংলা নাম","name_bn",v?.name_bn,"text","required maxlength=120")+'<label>Billing cycle<select name="billing_cycle"><option value="monthly">Monthly</option><option value="yearly" '+(v?.billing_cycle==="yearly"?"selected":"")+'>Yearly</option></select></label>'+field("Currency code","currency",v?.currency,"text","required maxlength=3")+field("Price in minor units","price_minor",v?.price_minor,"number","required min=0 step=1")+field("Client limit (blank = unlimited)","client_limit",v?.client_limit,"number","min=0 step=1")+field("Trial days","trial_days",v?.trial_days??0,"number","required min=0 max=366 step=1")+check("Published plan","enabled",v?.enabled===1)+'<button>Save plan</button></form>';
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Platform administration</title><style>:root{color-scheme:light dark;font:15px system-ui,sans-serif}*{box-sizing:border-box}body{margin:0;background:Canvas;color:CanvasText}header,main{max-width:1160px;margin:auto;padding:16px}header{display:flex;gap:12px;align-items:center;flex-wrap:wrap}h1,h2,h3{margin:0 0 12px}section,details{border:1px solid GrayText;border-radius:12px;padding:16px;margin-bottom:16px}form{display:grid;grid-template-columns:repeat(auto-fit,minmax(215px,1fr));gap:12px;align-items:end}label{display:grid;gap:5px;font-weight:600}input,select,button{font:inherit;color:CanvasText;background:Canvas;border:1px solid GrayText;padding:10px;border-radius:6px;min-width:0;width:100%}button{font-weight:700;cursor:pointer;background:Highlight;color:HighlightText}.check{display:flex;align-items:center;gap:8px}.check input{width:auto}fieldset{border:1px solid GrayText;border-radius:6px;grid-column:1/-1;display:flex;flex-wrap:wrap;gap:12px}nav{display:flex;flex-wrap:wrap;gap:12px}a{color:LinkText}small{display:block;margin:8px 0}summary{cursor:pointer;font-weight:700}</style></head><body><header><a href="/">Registry</a><h1>Platform Branding &amp; Service Catalog</h1><a href="/saas/members">Client access &amp; support</a></header><main><section><h2>Platform branding &amp; domain control</h2><p>Draft revision only. DNS, TLS, Access audience and merchant callbacks are not changed.</p><form method="post" action="/saas">'+hidden("intent","branding")+revision(brand)+field("Platform name","platform_name",brand?.platform_name,"text","required maxlength=120")+field("Light logo URL or asset path","light_logo",brand?.light_logo)+field("Dark logo URL or asset path","dark_logo",brand?.dark_logo)+field("Favicon URL or asset path","favicon",brand?.favicon)+field("Primary color (#RRGGBB)","primary_color",brand?.primary_color,"text","required maxlength=7")+field("Secondary color (#RRGGBB)","secondary_color",brand?.secondary_color,"text","required maxlength=7")+field("Primary domain","primary_domain",brand?.primary_domain,"text","required maxlength=253")+field("Wildcard client suffix","wildcard_suffix",brand?"*."+brand.wildcard_suffix:"","text","required maxlength=253")+'<button>Save branding draft</button></form><small>Revision '+esc(brand?.revision||0)+' · Unverified hostnames cannot receive sessions or payment callbacks.</small></section><section><h2>Service catalog</h2><details><summary>Add service</summary>'+serviceForm(null)+'</details><nav>'+services.map(v=>'<a href="/saas?service='+encodeURIComponent(v.service_id)+'">'+esc(v.name_en)+' · '+(v.enabled?"Published":"Disabled")+'</a>').join("")+(data.next?'<a href="/saas?after='+encodeURIComponent(data.next)+'">Next services</a>':"")+'</nav></section>'+(service?'<section><h2>'+esc(service.name_en)+'</h2>'+serviceForm(service)+'</section><section><h2>Plan &amp; pricing manager</h2><details><summary>Add plan</summary>'+planForm(null)+'</details>'+plans.map(v=>'<details><summary>'+esc(v.name_en)+' · '+esc(v.billing_cycle)+' · '+esc(v.price_minor)+' '+esc(v.currency)+' (minor units)</summary>'+planForm(v)+'</details>').join("")+(data.planNext?'<a href="/saas?service='+encodeURIComponent(service.service_id)+'&amp;plan_after='+encodeURIComponent(data.planNext)+'">Next plans</a>':"")+'</section>':"")+'<p>Commercial catalog records do not activate tenant licenses or payment settlement. Disable entries instead of deleting subscribed history.</p></main></body></html>';
}
async function saveSaasAdmin(db,tenant,actor,form,origin){
 const intent=boundedText(form,"intent",20,true);
 const revision=integerField(form,"revision");
 const audit=action=>db.prepare("INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id) VALUES(?,?,?,?)").bind("access-email:"+actor,tenant,action,crypto.randomUUID());
 let statement,location="/saas";
 if(intent==="branding"){
  const current=await currentBrand(db,tenant);
  if(revision!==(current?.revision||0))return reply("Branding changed; reload.",409);
  const name=boundedText(form,"platform_name",120,true);
  const primary=boundedText(form,"primary_domain",253,true).toLowerCase();
  const suffix=boundedText(form,"wildcard_suffix",253,true).toLowerCase().replace(/^\*\./,"");
  const colors=[boundedText(form,"primary_color",7,true),boundedText(form,"secondary_color",7,true)];
  if(!hostname(primary)||!hostname(suffix)||suffix.length>251||colors.some(c=>!/^#[0-9a-f]{6}$/i.test(c)))throw Error("Invalid branding");
  statement=db.prepare("INSERT INTO platform_branding_settings(tenant_id,revision,platform_name,light_logo,dark_logo,favicon,primary_color,secondary_color,primary_domain,wildcard_suffix,actor_subject) VALUES(?,?,?,?,?,?,?,?,?,?,?)").bind(tenant,revision+1,name,draftAsset(form,"light_logo",origin),draftAsset(form,"dark_logo",origin),draftAsset(form,"favicon",origin),...colors,primary,suffix,"access-email:"+actor);
 }else if(intent==="service"){
  const id=catalogId(form,"service_id");
  location+="?service="+encodeURIComponent(id);
  const features=form.getAll("feature");
  if(features.length>100||new Set(features).size!==features.length||features.some(k=>typeof k!=="string"||k.length>100))throw Error("Invalid features");
  const modules=await db.prepare("SELECT module_key FROM saas_module_catalog").all();
  if(features.some(k=>!modules.results.some(m=>m.module_key===k)))throw Error("Unknown feature");
  const values=[boundedText(form,"name_en",120,true),boundedText(form,"name_bn",120,true),boundedText(form,"icon",80),boundedText(form,"description_en",2000),boundedText(form,"description_bn",2000),JSON.stringify(features),flag(form,"enabled")];
  statement=revision===0?db.prepare("INSERT INTO saas_services(tenant_id,service_id,name_en,name_bn,icon,description_en,description_bn,feature_keys_json,enabled) VALUES(?,?,?,?,?,?,?,?,?)").bind(tenant,id,...values):db.prepare("UPDATE saas_services SET name_en=?,name_bn=?,icon=?,description_en=?,description_bn=?,feature_keys_json=?,enabled=?,revision=revision+1 WHERE tenant_id=? AND service_id=? AND revision=?").bind(...values,tenant,id,revision);
 }else if(intent==="plan"){
  const service=catalogId(form,"service_id"),id=catalogId(form,"plan_id");
  location+="?service="+encodeURIComponent(service);
  const cycle=boundedText(form,"billing_cycle",10,true),currency=boundedText(form,"currency",3,true).toUpperCase();
  if(!["monthly","yearly"].includes(cycle)||!/^[A-Z]{3}$/.test(currency))throw Error("Invalid plan");
  const limit=boundedText(form,"client_limit",16);
  const values=[boundedText(form,"name_en",120,true),boundedText(form,"name_bn",120,true),cycle,currency,integerField(form,"price_minor"),limit===""?null:integerField(form,"client_limit"),integerField(form,"trial_days",366),flag(form,"enabled")];
  statement=revision===0?db.prepare("INSERT INTO saas_service_plans(tenant_id,service_id,plan_id,name_en,name_bn,billing_cycle,currency,price_minor,client_limit,trial_days,enabled) VALUES(?,?,?,?,?,?,?,?,?,?,?)").bind(tenant,service,id,...values):db.prepare("UPDATE saas_service_plans SET name_en=?,name_bn=?,billing_cycle=?,currency=?,price_minor=?,client_limit=?,trial_days=?,enabled=?,revision=revision+1 WHERE tenant_id=? AND service_id=? AND plan_id=? AND revision=?").bind(...values,tenant,service,id,revision);
 }else throw Error("Unknown action");
 // Audit the attempt in the same atomic D1 batch. A stale update changes no
 // catalog row; the audit event deliberately does not claim it succeeded.
 try{
  const results=await db.batch([statement,audit("saas."+intent+".save_attempt")]);
  if(Number(results[0]?.meta?.changes)!==1)return reply("Record changed; reload.",409);
  return reply("Saved",303,{Location:location});
 }catch{return reply("Record conflict or storage unavailable; no activation performed.",409)}
}


// Client authentication uses a separate, explicitly configured Access audience
// and HTTPS origin. The trusted Access email is mapped to one registry account;
// no caller-provided tenant ID can select a commercial account.
async function clientPrincipal(db,env,ctx){
 const aud=env.SAAS_CLIENT_ACCESS_AUD,access=ctx?.access;
 if(typeof aud!=="string"||!aud||aud===env.MASTER_ACCESS_AUD||!access||!(access.aud===aud||(Array.isArray(access.aud)&&access.aud.includes(aud)))||typeof access.getIdentity!=="function")return null;
 if(Array.isArray(access.aud)&&access.aud.includes(env.MASTER_ACCESS_AUD))return null;
 let email;try{const i=await access.getIdentity();email=typeof i?.email==="string"?i.email.trim().toLowerCase():""}catch{return null}
 if(!EMAIL.test(email)||email.length>200)return null;
 return await db.prepare("SELECT m.tenant_id,m.email,t.display_name FROM saas_client_memberships m JOIN saas_tenants t ON t.tenant_id=m.tenant_id WHERE m.email=? AND m.enabled=1").bind(email).first();
}
const memberGuard="EXISTS(SELECT 1 FROM saas_client_memberships m WHERE m.tenant_id=? AND m.email=? AND m.enabled=1)";
const portalId=(form,key)=>{const v=boundedText(form,key,128,true);if(!/^[a-zA-Z0-9_-]+$/.test(v))throw Error("Invalid ID");return v;};
const portalAudit=(db,tenant,actor,action)=>db.prepare("INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id) VALUES(?,?,?,?)").bind("access-email:"+actor,tenant,action,crypto.randomUUID());
const portalHtml=body=>reply(body,200,{"Content-Type":"text/html; charset=utf-8"});
const portalRedirect=path=>reply("Saved",303,{Location:path});
const portalDate=value=>Number.isSafeInteger(value)&&value>0&&value<=8640000000000000?new Date(value).toISOString().slice(0,10):"—";
function portalMoney(value,currency){
 if(!Number.isSafeInteger(value)||value<0||!/^[A-Z]{3}$/.test(currency))return "Unavailable";
 try{const fmt=new Intl.NumberFormat("en",{style:"currency",currency});return fmt.format(value/10**fmt.resolvedOptions().maximumFractionDigits)}catch{return String(value)+" "+currency+" (minor units)"}
}
function cycleEnd(start,cycle){
 const d=new Date(start),day=d.getUTCDate();
 if(!Number.isFinite(d.getTime())||!["monthly","yearly"].includes(cycle))throw Error("Invalid period");
 d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()+(cycle==="yearly"?12:1));
 const last=new Date(d.getTime());last.setUTCMonth(last.getUTCMonth()+1,0);
 d.setUTCDate(Math.min(day,last.getUTCDate()));
 if(!Number.isSafeInteger(d.getTime())||d.getTime()<=start)throw Error("Invalid period");
 return d.getTime();
}
const supportCategories=env=>typeof env.SAAS_SUPPORT_CATEGORIES==="string"?Array.from(new Set(env.SAAS_SUPPORT_CATEGORIES.split(",").map(x=>x.trim()).filter(x=>x&&x.length<=120&&!/[\u0000-\u001f\u007f]/.test(x)))).slice(0,30):[];
// Portal never receives merchant credentials. The issuer must explicitly admit
// a dedicated live PayBill account after provider contract verification.
// The ERP query/callback independently rechecks merchant status and scopes.
async function commercialGateways(db,env,issuer){
 if(env.SAAS_PAYBILL_MODE!=="explicit-merchant-v1")return [];
 return (await db.prepare("SELECT g.provider,g.merchant_account_id,g.biller_label FROM saas_paybill_gateways g JOIN saas_tenants t ON t.tenant_id=g.issuer_tenant_id WHERE g.issuer_tenant_id=? AND g.enabled=1 AND t.state='active' ORDER BY g.provider").bind(issuer).all()).results;
}
async function createCommercialOrder(db,env,principal,issuer,form){
 const gateways=await commercialGateways(db,env,issuer);
 if(!gateways.length)return reply("Verified SaaS payment adapter unavailable; no transaction started.",503);
 const invoice=portalId(form,"invoice_id"),provider=boundedText(form,"provider",16,true),gateway=gateways.find(g=>g.provider===provider);
 if(!gateway)return reply("Payment provider unavailable",403);
 const tenant=principal.tenant_id,now=Date.now();
 const code="SAAS-"+Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,"0")).join("").toUpperCase();
 const result=await db.batch([
  db.prepare("INSERT INTO saas_paybill_orders(order_code,tenant_id,invoice_id,issuer_tenant_id,provider,merchant_account_id,biller_label,amount_minor,currency,created_at_ms) SELECT ?,i.tenant_id,i.invoice_id,s.catalog_tenant_id,g.provider,g.merchant_account_id,g.biller_label,i.amount_minor,i.currency,? FROM saas_invoices i JOIN saas_subscriptions s ON s.tenant_id=i.tenant_id AND s.subscription_id=i.subscription_id JOIN saas_paybill_gateways g ON g.issuer_tenant_id=s.catalog_tenant_id JOIN saas_tenants t ON t.tenant_id=g.issuer_tenant_id WHERE i.tenant_id=? AND i.invoice_id=? AND s.catalog_tenant_id=? AND i.status='unpaid' AND s.status<>'cancelled' AND i.currency='BDT' AND i.amount_minor BETWEEN 1 AND 10000000000 AND g.provider=? AND g.merchant_account_id=? AND g.enabled=1 AND t.state='active' AND "+memberGuard+" AND NOT EXISTS(SELECT 1 FROM saas_paybill_orders old WHERE old.tenant_id=i.tenant_id AND old.invoice_id=i.invoice_id)").bind(code,now,tenant,invoice,issuer,provider,gateway.merchant_account_id,tenant,principal.email),
  db.prepare("INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id) SELECT ?,?,'saas.paybill.order_created',? WHERE EXISTS(SELECT 1 FROM saas_paybill_orders WHERE order_code=? AND tenant_id=? AND invoice_id=?)").bind("access-email:"+principal.email,tenant,crypto.randomUUID(),code,tenant,invoice)
 ]);
 if(Number(result[0]?.meta?.changes)!==1){
  const prior=await db.prepare("SELECT o.order_code FROM saas_paybill_orders o JOIN saas_invoices i ON i.tenant_id=o.tenant_id AND i.invoice_id=o.invoice_id WHERE o.tenant_id=? AND o.invoice_id=? AND o.issuer_tenant_id=? AND o.provider=? AND o.merchant_account_id=? AND i.status='unpaid' AND "+memberGuard).bind(tenant,invoice,issuer,provider,gateway.merchant_account_id,tenant,principal.email).first();
  if(!prior)return reply("Invoice unavailable or already has a different payment order",409);
 }
 return portalRedirect("/client#invoices");
}
function commercialReceiptPage(row,brand){
 const entries=[["Receipt ID",row.receipt_id],["Invoice",row.invoice_id],["Business",row.business_label],["Service",row.service_label],["Provider",row.provider==="bkash"?"bKash":"Nagad"],["Transaction ID",row.transaction_id],["Payment received",new Date(row.paid_at_ms).toISOString()],["Subscription valid until (UTC)",new Date(row.valid_until_ms).toISOString()]];
 return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payment receipt</title><style>:root{color-scheme:light;font:15px system-ui,sans-serif;color:#182535;background:#f4f7fa}body{margin:0;padding:20px}main{max-width:700px;margin:auto;background:#fff;border:1px solid #c5ced8;padding:24px;border-radius:12px}h1{margin:8px 0}dl{display:grid;grid-template-columns:minmax(100px,1fr) 2fr;gap:10px}dt,dd{margin:0;padding:9px 0;border-bottom:1px solid #d9e1ea;overflow-wrap:anywhere}dt{font-weight:600}.amount{font-size:28px;font-weight:700;color:#12633c}small{display:block}a{color:#0066a0}@media print{body{padding:0;background:white}main{max-width:none;border:0;padding:12mm}.no-print{display:none}dd,dt{break-inside:avoid}}</style><main><p>'+esc(brand?.platform_name||"Subscription portal")+'</p><h1>Payment receipt · Paid</h1><p class="amount">'+esc(portalMoney(row.amount_minor,row.currency))+'</p><dl>'+entries.map(([k,v])=>'<dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd>').join("")+'</dl><small>Confirmed commercial payment. Receipt identity and paid validity are retained in the settlement ledger.</small><p class="no-print">Use your browser Print / Save as PDF. <a href="/client#receipts">Back to receipts</a></p></main></html>';
}
async function portalView(db,principal,issuer,url,env){
 const tenant=principal.tenant_id,now=Date.now(),after=url.searchParams.get("after_service")||"",ticket=url.searchParams.get("ticket")||"";
 if(after&&!SLUG.test(after)||ticket&&!/^[a-zA-Z0-9_-]{1,128}$/.test(ticket))throw Error("Invalid cursor");
 const [brand,businesses,stats,dues,invoices,catalog,tickets]=await Promise.all([
  currentBrand(db,issuer),
  db.prepare("SELECT b.business_id,b.display_name,b.slug,(SELECT MAX(s.valid_until_ms) FROM saas_subscriptions s WHERE s.tenant_id=b.tenant_id AND s.business_id=b.business_id AND s.status='active') valid_until_ms FROM saas_client_businesses b WHERE b.tenant_id=? ORDER BY b.created_at,b.business_id LIMIT 100").bind(tenant).all(),
  db.prepare("SELECT (SELECT COUNT(DISTINCT business_id) FROM saas_subscriptions WHERE tenant_id=? AND status='active' AND valid_until_ms>?) active_businesses,(SELECT COUNT(*) FROM saas_subscriptions WHERE tenant_id=? AND status='active' AND valid_until_ms>?) subscribed_services,(SELECT COUNT(*) FROM saas_invoices WHERE tenant_id=? AND status='unpaid') payable_invoices").bind(tenant,now,tenant,now,tenant).first(),
  db.prepare("SELECT currency,SUM(amount_minor) AS total FROM saas_invoices WHERE tenant_id=? AND status='unpaid' GROUP BY currency ORDER BY currency").bind(tenant).all(),
  db.prepare("SELECT i.invoice_id,i.amount_minor,i.currency,i.due_at_ms,i.status,b.display_name,sv.name_en FROM saas_invoices i JOIN saas_subscriptions s ON s.tenant_id=i.tenant_id AND s.subscription_id=i.subscription_id JOIN saas_client_businesses b ON b.tenant_id=s.tenant_id AND b.business_id=s.business_id JOIN saas_services sv ON sv.tenant_id=s.catalog_tenant_id AND sv.service_id=s.service_id WHERE i.tenant_id=? AND i.status='unpaid' ORDER BY i.due_at_ms,i.invoice_id LIMIT 25").bind(tenant).all(),
  db.prepare("SELECT s.service_id,s.name_en,s.name_bn,s.icon,s.description_en,s.description_bn FROM saas_services s WHERE s.tenant_id=? AND s.enabled=1 AND s.service_id>? ORDER BY s.service_id LIMIT 21").bind(issuer,after).all(),
  db.prepare("SELECT ticket_id,subject,category,status,created_at FROM saas_support_tickets WHERE tenant_id=? ORDER BY created_at DESC,ticket_id LIMIT 50").bind(tenant).all()
 ]);
 const services=catalog.results.slice(0,20),next=catalog.results.length>20?services.at(-1).service_id:null;
 const plans=services.length?(await db.prepare("SELECT service_id,plan_id,name_en,name_bn,billing_cycle,currency,price_minor,client_limit,trial_days,revision FROM saas_service_plans WHERE tenant_id=? AND enabled=1 AND service_id IN (SELECT value FROM json_each(?)) ORDER BY service_id,price_minor,plan_id LIMIT 201").bind(issuer,JSON.stringify(services.map(s=>s.service_id))).all()).results:[];
 const selected=ticket?await db.prepare("SELECT ticket_id,subject,category,status FROM saas_support_tickets WHERE tenant_id=? AND ticket_id=?").bind(tenant,ticket).first():null;
 const replies=selected?(await db.prepare("SELECT reply_id,actor_subject,body,attachment_key,created_at FROM saas_ticket_replies WHERE tenant_id=? AND ticket_id=? ORDER BY created_at,reply_id LIMIT 201").bind(tenant,ticket).all()).results:[];
 const [gateways,orders,receipts]=await Promise.all([
  commercialGateways(db,env,issuer),
  db.prepare("SELECT o.order_code,o.invoice_id,o.provider,o.merchant_account_id,o.biller_label,o.amount_minor,o.currency FROM saas_paybill_orders o JOIN saas_invoices i ON i.tenant_id=o.tenant_id AND i.invoice_id=o.invoice_id WHERE o.tenant_id=? AND o.issuer_tenant_id=? AND i.status='unpaid' ORDER BY o.created_at_ms DESC LIMIT 25").bind(tenant,issuer).all(),
  db.prepare("SELECT receipt_id,invoice_id,provider,amount_minor,currency,paid_at_ms,valid_until_ms FROM saas_payment_receipts WHERE tenant_id=? AND issuer_tenant_id=? ORDER BY paid_at_ms DESC LIMIT 50").bind(tenant,issuer).all()
 ]);
 return {principal,brand,businesses:businesses.results,stats,dues:dues.results,invoices:invoices.results,gateways,orders:orders.results,receipts:receipts.results,services,next,plans:plans.slice(0,200),plansTruncated:plans.length>200,tickets:tickets.results,selected,replies:replies.slice(0,200),repliesTruncated:replies.length>200,categories:supportCategories(env),attachments:Boolean(env.SAAS_ATTACHMENTS)};
}
function clientPage(d){
 const input=(key,label,value="",type="text",extra="")=>'<label>'+esc(label)+'<input type="'+type+'" name="'+key+'" value="'+esc(value)+'" '+extra+'></label>';
 const hidden=(key,value)=>'<input type="hidden" name="'+key+'" value="'+esc(value)+'">';
 const money=d.dues.map(x=>esc(portalMoney(x.total,x.currency))).join(" · ")||"0";
 const businessOptions=d.businesses.map(b=>'<option value="'+esc(b.business_id)+'">'+esc(b.display_name)+'</option>').join("");
 const businessSelect='<label>Business<select name="business_id" required>'+businessOptions+'</select></label>';
 const brand=d.brand?.platform_name||"Subscription portal";
 const colors=[d.brand?.primary_color,d.brand?.secondary_color].map(v=>/^#[0-9a-f]{6}$/i.test(v||"")?v:"");
 const vars=(colors[0]?"--primary:"+colors[0]+";":"")+(colors[1]?"--secondary:"+colors[1]+";":"");
 const attachment=d.attachments?'<label>Attachment (PDF, PNG, JPEG or text; max 512 KiB)<input type="file" name="attachment" accept="application/pdf,image/png,image/jpeg,text/plain"></label>':'<small>Private attachment storage is not configured.</small>';
 const postForm=(intent,body,label,multipart=false)=>'<form method="post" action="/client" '+(multipart?'enctype="multipart/form-data"':'')+'>'+hidden("intent",intent)+body+'<button>'+esc(label)+'</button></form>';
 const invoices=d.invoices.map(i=>{
  const order=d.orders.find(o=>o.invoice_id===i.invoice_id);
  const active=order&&d.gateways.some(g=>g.provider===order.provider&&g.merchant_account_id===order.merchant_account_id);
  const pay=order?(active?'<strong>PayBill code</strong> <code>'+esc(order.order_code)+'</code><p>Open the official '+esc(order.provider==="bkash"?"bKash":"Nagad")+' app, select the admitted biller '+esc(order.biller_label)+' and verify '+esc(portalMoney(order.amount_minor,order.currency))+' before payment. Await confirmation.</p>':"<small>Payment order temporarily unavailable; contact support.</small>"):
   (i.currency==="BDT"&&i.amount_minor>0&&i.amount_minor<=10000000000&&d.gateways.length?postForm("pay",hidden("invoice_id",i.invoice_id)+'<label>Gateway<select name="provider">'+d.gateways.map(g=>'<option value="'+esc(g.provider)+'">'+esc(g.provider==="bkash"?"bKash":"Nagad")+'</option>').join("")+'</select></label>',"Pay now (PayBill)"):'<button disabled title="Verified SaaS payment settlement is not available">Pay now</button>');
  return '<tr><td>'+esc(i.display_name)+'</td><td>'+esc(i.name_en)+'</td><td>'+esc(portalDate(i.due_at_ms))+'</td><td>'+esc(portalMoney(i.amount_minor,i.currency))+'</td><td>'+pay+'</td></tr>';
 }).join("");
 const receipts=d.receipts.map(r=>'<tr><td>'+esc(r.invoice_id)+'</td><td>'+esc(portalDate(r.paid_at_ms))+'</td><td>'+esc(portalMoney(r.amount_minor,r.currency))+'</td><td>'+esc(portalDate(r.valid_until_ms))+'</td><td><a href="/client/receipt?id='+encodeURIComponent(r.receipt_id)+'">Print / PDF</a></td></tr>').join("");
 const receiptSection='<section id="receipts"><h2>Paid receipts</h2>'+(receipts?'<div class="table"><table><thead><tr><th>Invoice</th><th>Paid</th><th>Amount</th><th>Valid till</th><th>Receipt</th></tr></thead><tbody>'+receipts+'</tbody></table></div>':"<p>No confirmed payments yet.</p>")+'</section>';
 const services=d.services.map(s=>'<article><h3>'+esc(s.name_en)+' · '+esc(s.name_bn)+'</h3><p>'+esc(s.description_en)+'</p><p>'+esc(s.description_bn)+'</p><div class="plans">'+d.plans.filter(p=>p.service_id===s.service_id).map(p=>'<div class="plan"><strong>'+esc(p.name_en)+' / '+esc(p.name_bn)+'</strong><p class="amount">'+esc(portalMoney(p.price_minor,p.currency))+' <small>/ '+esc(p.billing_cycle)+'</small></p><p>Client limit: '+esc(p.client_limit===null?"Unlimited":p.client_limit)+' · Trial: '+esc(p.trial_days)+' days</p>'+(d.businesses.length?postForm("subscribe",businessSelect+hidden("service_id",s.service_id)+hidden("plan_id",p.plan_id)+hidden("revision",p.revision),(p.price_minor===0?"Activate free period":"Create subscription invoice"))+(p.trial_days>0?postForm("trial",businessSelect+hidden("service_id",s.service_id)+hidden("plan_id",p.plan_id)+hidden("revision",p.revision),"Start trial · no automatic charge"):""):"<small>Add a business first.</small>")+'</div>').join("")+'</div></article>').join("");
 const replies=d.selected?'<section id="thread"><h2>'+esc(d.selected.subject)+'</h2><p>'+esc(d.selected.category)+' · '+esc(d.selected.status)+'</p>'+d.replies.map(x=>'<article><strong>'+esc(x.actor_subject===("access-email:"+d.principal.email)?"You":"Support")+'</strong> <small>'+esc(x.created_at)+'</small><p class="message">'+esc(x.body)+'</p>'+(x.attachment_key?'<a href="/client/attachment?ticket='+encodeURIComponent(d.selected.ticket_id)+'&amp;reply='+encodeURIComponent(x.reply_id)+'">Download attachment</a>':"")+'</article>').join("")+(d.repliesTruncated?"<p>Only the first 200 replies are displayed.</p>":"")+(d.selected.status!=="closed"?postForm("reply",hidden("ticket_id",d.selected.ticket_id)+'<label>Reply<textarea name="body" required maxlength="8000"></textarea></label>'+attachment,"Send reply",true):"")+'</section>':"";
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+esc(brand)+'</title><style>:root{color-scheme:light dark;font:15px system-ui,sans-serif;--primary:Highlight;--secondary:LinkText;'+vars+'}*{box-sizing:border-box}body{margin:0;background:Canvas;color:CanvasText}header,main{max-width:1180px;margin:auto;padding:16px}header{border-bottom:2px solid var(--primary)}nav{display:flex;flex-wrap:wrap;gap:16px}a{color:LinkText}h1,h2,h3{margin:0 0 12px}section,article,.plan,.metric{border:1px solid GrayText;border-radius:12px;padding:14px;margin-bottom:12px;min-width:0}section{border-top:3px solid var(--primary)}.metrics,.plans{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px}.metric strong,.amount{font-size:1.4rem;overflow-wrap:anywhere}.due{border-left:5px solid var(--secondary)}form{display:grid;gap:8px;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));align-items:end}label{display:grid;gap:4px;font-weight:600}input,select,textarea,button{font:inherit;padding:10px;background:Canvas;color:CanvasText;border:1px solid GrayText;border-radius:7px;width:100%;min-width:0}button:not(:disabled){background:Highlight;color:HighlightText;font-weight:700;cursor:pointer}button:disabled{opacity:.65}small{display:block}.table{overflow:auto}table{width:100%;border-collapse:collapse;text-align:left}td,th{padding:9px;border-bottom:1px solid GrayText}.message{white-space:pre-wrap;overflow-wrap:anywhere}.plan small{display:inline}summary{cursor:pointer} @media(max-width:540px){header,main{padding:10px}.metrics{grid-template-columns:repeat(2,minmax(0,1fr))}section{padding:10px}}</style></head><body><header><h1>'+esc(brand)+'</h1><p>'+esc(d.principal.display_name)+'</p><nav><a href="#dashboard">Dashboard</a><a href="#businesses">Businesses</a><a href="#marketplace">Marketplace</a><a href="#support">Support</a></nav></header><main><section id="dashboard">'+(d.stats.payable_invoices?'<article class="due"><h2>Payment due</h2><p>'+money+' · '+esc(d.stats.payable_invoices)+' unpaid invoices</p><a href="#invoices">View payable invoices</a>'+(d.gateways.length?'<small>Use an admitted PayBill provider for an exact invoice.</small>':'<small>Online payment is not activated.</small>')+'</article>':"")+'<div class="metrics">'+[["Total due",money],["Active businesses",esc(d.stats.active_businesses)],["Subscribed services",esc(d.stats.subscribed_services)],["Payable invoices",esc(d.stats.payable_invoices)]].map(x=>'<div class="metric"><small>'+x[0]+'</small><strong>'+x[1]+'</strong></div>').join("")+'</div><h2 id="invoices">Recent unpaid invoices</h2><div class="table"><table><thead><tr><th>Business</th><th>Service</th><th>Due date</th><th>Amount</th><th>Payment</th></tr></thead><tbody>'+invoices+'</tbody></table></div>'+(!invoices?"<p>No unpaid invoices.</p>":"")+ '</section>'+receiptSection+'<section id="businesses"><h2>Business profiles</h2>'+d.businesses.map(b=>'<article><h3>'+esc(b.display_name)+'</h3><p>Proposed subdomain: '+esc(d.brand?.wildcard_suffix?b.slug+"."+d.brand.wildcard_suffix:"Domain not configured")+' (not activated)</p><p>Valid till: '+esc(portalDate(b.valid_until_ms))+'</p>'+postForm("business_edit",hidden("business_id",b.business_id)+input("display_name","Business name",b.display_name,"text","required maxlength=120"),"Save profile")+'</article>').join("")+postForm("business_create",input("display_name","Business name","","text","required maxlength=120")+input("slug","Subdomain label","","text","required maxlength=63"),"Add business")+'</section><section id="marketplace"><h2>Services &amp; solutions</h2>'+services+(!services?"<p>No published services.</p>":"")+(d.next?'<a href="/client?after_service='+encodeURIComponent(d.next)+'#marketplace">Next services</a>':"")+(d.plansTruncated?"<p>Showing up to 200 plans for this page.</p>":"")+'<p>Subscription invoices are pending until independently verified settlement. Free periods and one trial per tenant/service activate only after an explicit request. Trials expire without charging; paid renewal requires a separate invoice and verified settlement. Platform license limits still apply.</p></section><section id="support"><h2>Support tickets</h2>'+d.tickets.map(t=>'<p><a href="/client?ticket='+encodeURIComponent(t.ticket_id)+'#thread">'+esc(t.subject)+'</a> · '+esc(t.category)+' · '+esc(t.status)+'</p>').join("")+(d.businesses.length&&d.categories.length?postForm("ticket",businessSelect+'<label>Category<select name="category">'+d.categories.map(c=>'<option>'+esc(c)+'</option>').join("")+'</select></label>'+input("subject","Subject","","text","required maxlength=200")+'<label>Message<textarea name="body" required maxlength="8000"></textarea></label>'+attachment,"Create ticket",true):"<p>Add a business and ask the administrator to configure support categories.</p>")+'</section>'+replies+'</main></body></html>';
}
async function readPortalForm(request){
 const type=request.headers.get("Content-Type")||"";
 if(!type.toLowerCase().startsWith("multipart/form-data;"))return readBoundedForm(request,32768);
 const max=600*1024;
 if(!request.body||Number(request.headers.get("Content-Length")||0)>max)throw Error("Form too large");
 const reader=request.body.getReader(),chunks=[];let size=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max){await reader.cancel();throw Error("Form too large")}chunks.push(value)}}finally{reader.releaseLock()}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength}
 return new Response(bytes,{headers:{"Content-Type":type}}).formData();
}
async function storePortalAttachment(env,tenant,ticket,id,form){
 const values=form.getAll("attachment");
 if(!values.length)return "";
 if(values.length!==1||typeof values[0]==="string")throw Error("Invalid attachment");
 const file=values[0];if(!file.size&&!file.name)return "";
 if(!env.SAAS_ATTACHMENTS||file.size<1||file.size>512*1024||!["application/pdf","image/png","image/jpeg","text/plain"].includes(file.type))throw Error("Unsupported attachment");
 const key=["saas-support",tenant,ticket,id].join("/");
 await env.SAAS_ATTACHMENTS.put(key,await file.arrayBuffer(),{httpMetadata:{contentType:"application/octet-stream"}});
 return key;
}
async function saveClientPortal(db,env,principal,issuer,form){
 const tenant=principal.tenant_id,email=principal.email,intent=boundedText(form,"intent",25,true),audit=()=>portalAudit(db,tenant,email,"saas.client."+intent+".attempt");
 const guard=[tenant,email],now=Date.now();let statements=[],location="/client",expect=0;
 if(intent==="business_create"){
  const name=boundedText(form,"display_name",120,true),slug=catalogId(form,"slug");
  statements=[db.prepare("INSERT INTO saas_client_businesses(tenant_id,business_id,display_name,slug) SELECT ?,?,?,? WHERE "+memberGuard+" AND (SELECT count(*) FROM saas_client_businesses WHERE tenant_id=?)<100").bind(tenant,crypto.randomUUID(),name,slug,...guard,tenant)];
  location+="#businesses";
 }else if(intent==="business_edit"){
  const name=boundedText(form,"display_name",120,true),business=portalId(form,"business_id");
  statements=[db.prepare("UPDATE saas_client_businesses SET display_name=? WHERE tenant_id=? AND business_id=? AND "+memberGuard).bind(name,tenant,business,...guard)];
  location+="#businesses";
  }else if(intent==="subscribe"||intent==="trial"){
  const business=portalId(form,"business_id"),service=catalogId(form,"service_id"),plan=catalogId(form,"plan_id"),revision=integerField(form,"revision");
   const p=await db.prepare("SELECT p.price_minor,p.currency,p.billing_cycle,p.revision,p.trial_days FROM saas_service_plans p JOIN saas_services s ON s.tenant_id=p.tenant_id AND s.service_id=p.service_id WHERE p.tenant_id=? AND p.service_id=? AND p.plan_id=? AND p.revision=? AND p.enabled=1 AND s.enabled=1").bind(issuer,service,plan,revision).first();
  if(!p)return reply("Plan changed; reload the catalog.",409);
   if(intent==="trial"||p.price_minor===0){
    await grantSubscriptionAccess(db,{tenant,email,business,issuer,service,plan,revision,kind:intent==="trial"?"trial":"free",now});
    return portalRedirect("/client#businesses");
   }
  const old=await db.prepare("SELECT subscription_id,plan_id,status,valid_until_ms FROM saas_subscriptions WHERE tenant_id=? AND business_id=? AND catalog_tenant_id=? AND service_id=?").bind(tenant,business,issuer,service).first();
  if(old&&(old.plan_id!==plan||old.status==="cancelled"))return reply("Plan changes require verified subscription review.",409);
  const start=Math.max(now,old?.valid_until_ms||0),end=cycleEnd(start,p.billing_cycle),id=old?.subscription_id||crypto.randomUUID();
  const validPlan="EXISTS(SELECT 1 FROM saas_service_plans p JOIN saas_services s ON s.tenant_id=p.tenant_id AND s.service_id=p.service_id WHERE p.tenant_id=? AND p.service_id=? AND p.plan_id=? AND p.revision=? AND p.enabled=1 AND s.enabled=1)";
  if(!old)statements.push(db.prepare("INSERT INTO saas_subscriptions(tenant_id,subscription_id,business_id,catalog_tenant_id,service_id,plan_id) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM saas_client_businesses WHERE tenant_id=? AND business_id=?) AND "+memberGuard+" AND "+validPlan).bind(tenant,id,business,issuer,service,plan,tenant,business,...guard,issuer,service,plan,revision));
  expect=statements.length;
  statements.push(db.prepare("INSERT INTO saas_invoices(tenant_id,invoice_id,subscription_id,amount_minor,currency,billing_cycle,period_start_ms,period_end_ms,due_at_ms) SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM saas_subscriptions WHERE tenant_id=? AND subscription_id=? AND business_id=? AND catalog_tenant_id=? AND service_id=? AND plan_id=? AND status<>'cancelled' AND valid_until_ms IS ?) AND "+memberGuard+" AND "+validPlan+" AND NOT EXISTS(SELECT 1 FROM saas_invoices WHERE tenant_id=? AND subscription_id=? AND status='unpaid')").bind(tenant,crypto.randomUUID(),id,p.price_minor,p.currency,p.billing_cycle,start,end,now,tenant,id,business,issuer,service,plan,old?.valid_until_ms??null,...guard,issuer,service,plan,revision,tenant,id));
  location+="#invoices";
 }else if(intent==="ticket"||intent==="reply"){
  const message=boundedText(form,"body",8000,true),ticket=intent==="ticket"?crypto.randomUUID():portalId(form,"ticket_id"),id=crypto.randomUUID();
  if(intent==="ticket"){
   const category=boundedText(form,"category",120,true),subject=boundedText(form,"subject",200,true),business=portalId(form,"business_id");
   if(!supportCategories(env).includes(category)||!await db.prepare("SELECT 1 FROM saas_client_businesses WHERE tenant_id=? AND business_id=?").bind(tenant,business).first())return reply("Invalid business or category",400);
   statements.push(db.prepare("INSERT INTO saas_support_tickets(tenant_id,ticket_id,business_id,category,subject) SELECT ?,?,?,?,? WHERE "+memberGuard).bind(tenant,ticket,business,category,subject,...guard));
  }else if(!await db.prepare("SELECT 1 FROM saas_support_tickets WHERE tenant_id=? AND ticket_id=? AND status<>'closed'").bind(tenant,ticket).first())return reply("Ticket unavailable",404);
  const attachment=await storePortalAttachment(env,tenant,ticket,id,form);
  expect=statements.length;
  statements.push(db.prepare("INSERT INTO saas_ticket_replies(tenant_id,ticket_id,reply_id,actor_subject,body,attachment_key) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM saas_support_tickets WHERE tenant_id=? AND ticket_id=? AND status<>'closed') AND "+memberGuard).bind(tenant,ticket,id,"access-email:"+email,message,attachment,tenant,ticket,...guard));
  location+="?ticket="+encodeURIComponent(ticket)+"#thread";
 }else if(intent==="pay")return createCommercialOrder(db,env,principal,issuer,form);
 else throw Error("Unknown action");
 const results=await db.batch([...statements,audit()]);
 if(Number(results[expect]?.meta?.changes)!==1)return reply("Record changed, is unavailable, or already has an unpaid invoice.",409);
 return portalRedirect(location);
}
async function handleClientPortal(request,env,ctx,origin){
 const db=env.CONTROL_DB,url=new URL(request.url);
 if(!db)return reply("Portal unavailable",503);
 if(!["/client","/client/attachment","/client/receipt","/client/cache-trial"].includes(url.pathname))return reply("Not found",404);
 if(request.method==="POST"&&request.headers.get("Origin")!==origin)return reply("Forbidden",403);
 if(!["GET","POST"].includes(request.method))return reply("Method not allowed",405);
 let principal,issuer;
 try{principal=await clientPrincipal(db,env,ctx);if(!principal)return reply("Forbidden",403);if(url.pathname==="/client/cache-trial")return await cacheTrialClaims(request,env,origin,reply,readBoundedForm,{principal});issuer=await catalogTenant(db,env);if(!issuer)return reply("Portal unavailable",503)}catch{return reply("Portal unavailable",503)}
 if(url.pathname==="/client/receipt"){
  if(request.method!=="GET")return reply("Method not allowed",405);
  const id=url.searchParams.get("id")||"";
  if(!/^[0-9a-f-]{36}$/.test(id))return reply("Not found",404);
  try{
   const row=await db.prepare("SELECT r.* FROM saas_payment_receipts r JOIN saas_invoices i ON i.tenant_id=r.tenant_id AND i.invoice_id=r.invoice_id WHERE r.tenant_id=? AND r.issuer_tenant_id=? AND r.receipt_id=? AND i.status='paid'").bind(principal.tenant_id,issuer,id).first();
   if(!row)return reply("Not found",404);
   return portalHtml(commercialReceiptPage(row,await currentBrand(db,issuer)));
  }catch{return reply("Receipt unavailable",503);}
 }
 if(url.pathname==="/client/attachment"){
  if(request.method!=="GET")return reply("Method not allowed",405);
  const ticket=url.searchParams.get("ticket")||"",id=url.searchParams.get("reply")||"";
  if(!env.SAAS_ATTACHMENTS||!(/^[a-zA-Z0-9_-]{1,128}$/.test(ticket)&&/^[a-zA-Z0-9_-]{1,128}$/.test(id)))return reply("Not found",404);
  try{const row=await db.prepare("SELECT attachment_key FROM saas_ticket_replies WHERE tenant_id=? AND ticket_id=? AND reply_id=?").bind(principal.tenant_id,ticket,id).first();
   const key=["saas-support",principal.tenant_id,ticket,id].join("/");
   if(row?.attachment_key!==key)return reply("Not found",404);
   const object=await env.SAAS_ATTACHMENTS.get(key);if(!object||object.size>512*1024)return reply("Not found",404);
   return new Response(object.body,{headers:{...HEADERS,"Content-Type":"application/octet-stream","Content-Disposition":'attachment; filename="support-attachment"'}});
  }catch{return reply("Attachment unavailable",503)}
 }
 if(request.method==="GET"){try{return portalHtml(clientPage(await portalView(db,principal,issuer,url,env)))}catch{return reply("Portal unavailable",503)}}
 try{return await saveClientPortal(db,env,principal,issuer,await readPortalForm(request))}catch{return reply("Invalid request or record conflict. No payment initiated.",409)}
}
async function masterClientMembership(request,db,actor,origin){
 const url=new URL(request.url);
 if(request.method==="GET"){
  const tenant=url.searchParams.get("tenant_id")||"";
  if(tenant&&!SLUG.test(tenant))return reply("Invalid tenant",400);
  const rows=tenant?(await db.prepare("SELECT email,enabled,revision FROM saas_client_memberships WHERE tenant_id=? ORDER BY email LIMIT 100").bind(tenant).all()).results:[];
  const tickets=tenant?(await db.prepare("SELECT ticket_id,subject,category,status FROM saas_support_tickets WHERE tenant_id=? ORDER BY created_at DESC LIMIT 50").bind(tenant).all()).results:[];
  const form=(email,revision,enabled)=>'<form method="post" action="/saas/members"><input type="hidden" name="intent" value="membership"><input type="hidden" name="tenant_id" value="'+esc(tenant)+'"><input type="hidden" name="revision" value="'+esc(revision)+'"><label>Email <input type="email" name="email" required maxlength="200" value="'+esc(email)+'" '+(revision?"readonly":"")+'></label><label><input type="checkbox" name="enabled" value="1" '+(enabled?"checked":"")+'>Enabled</label><button>Save</button></form>';
  const ticket=url.searchParams.get("ticket")||"";
  const selected=tenant&&/^[a-zA-Z0-9_-]{1,128}$/.test(ticket)?await db.prepare("SELECT ticket_id,subject,status FROM saas_support_tickets WHERE tenant_id=? AND ticket_id=?").bind(tenant,ticket).first():null;
  const replies=selected?(await db.prepare("SELECT body,created_at,actor_subject FROM saas_ticket_replies WHERE tenant_id=? AND ticket_id=? ORDER BY created_at,reply_id LIMIT 200").bind(tenant,ticket).all()).results:[];
  return portalHtml('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Client access and support</title><style>:root{color-scheme:light dark;font:16px system-ui}body{max-width:960px;margin:24px auto;padding:16px}form,article{border:1px solid GrayText;padding:12px;border-radius:8px;margin:12px 0}input,textarea,button{font:inherit;padding:8px;max-width:100%}textarea{display:block;width:100%}p{white-space:pre-wrap;overflow-wrap:anywhere}</style><a href="/saas">Catalog</a><h1>Client access and support</h1><form method="get"><label>Existing tenant ID <input name="tenant_id" value="'+esc(tenant)+'" required></label><button>Open account</button></form>'+(tenant?form("",0,false)+rows.map(x=>form(x.email,x.revision,x.enabled===1)).join("")+'<h2>Support tickets</h2>'+tickets.map(t=>'<p><a href="/saas/members?tenant_id='+encodeURIComponent(tenant)+'&amp;ticket='+encodeURIComponent(t.ticket_id)+'">'+esc(t.subject)+'</a> · '+esc(t.status)+'</p>').join(""):"")+(selected?'<h2>'+esc(selected.subject)+'</h2>'+replies.map(x=>'<article><small>'+esc(x.actor_subject)+' · '+esc(x.created_at)+'</small><p>'+esc(x.body)+'</p></article>').join("")+(selected.status!=="closed"?'<form method="post" action="/saas/members"><input type="hidden" name="intent" value="support_reply"><input type="hidden" name="tenant_id" value="'+esc(tenant)+'"><input type="hidden" name="ticket_id" value="'+esc(ticket)+'"><label>Support reply<textarea name="body" required maxlength="8000"></textarea></label><button>Send reply</button></form>':""):""));
 }
 if(request.method!=="POST")return reply("Method not allowed",405);
 if(request.headers.get("Origin")!==origin)return reply("Forbidden",403);
 const form=await readBoundedForm(request,32768),tenant=catalogId(form,"tenant_id"),intent=boundedText(form,"intent",20,true);
 if(!await db.prepare("SELECT tenant_id FROM saas_tenants WHERE tenant_id=?").bind(tenant).first())return reply("Tenant not found",404);
 let sql,location="/saas/members?tenant_id="+encodeURIComponent(tenant);
 if(intent==="membership"){
  const email=boundedText(form,"email",200,true).toLowerCase(),revision=integerField(form,"revision"),enabled=flag(form,"enabled");
  if(!EMAIL.test(email))throw Error("Invalid email");
  sql=revision===0?db.prepare("INSERT INTO saas_client_memberships(tenant_id,email,enabled) VALUES(?,?,?)").bind(tenant,email,enabled):db.prepare("UPDATE saas_client_memberships SET enabled=?,revision=revision+1 WHERE tenant_id=? AND email=? AND revision=?").bind(enabled,tenant,email,revision);
 }else if(intent==="support_reply"){
  const ticket=portalId(form,"ticket_id"),body=boundedText(form,"body",8000,true);
  sql=db.prepare("INSERT INTO saas_ticket_replies(tenant_id,ticket_id,reply_id,actor_subject,body) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM saas_support_tickets WHERE tenant_id=? AND ticket_id=? AND status<>'closed')").bind(tenant,ticket,crypto.randomUUID(),"access-email:"+actor,body,tenant,ticket);
  location+="&ticket="+encodeURIComponent(ticket);
 }else throw Error("Invalid action");
 const results=await db.batch([sql,portalAudit(db,tenant,actor,"saas.master."+intent+".attempt")]);
 return Number(results[0]?.meta?.changes)===1?portalRedirect(location):reply("Record changed or unavailable",409);
}

import {industryPresets} from './industry-presets.mjs';

export default {
 async fetch(request,env,ctx){
  const licenseAPI=await joslinkLicenseAPI(request,env);if(licenseAPI)return licenseAPI;
   const origin=controlOrigin(env.MASTER_ORIGIN),clientOrigin=controlOrigin(env.SAAS_CLIENT_ORIGIN),configuredDemo=controlOrigin(env.SAAS_DEMO_ORIGIN);
   const demoOrigin=configuredDemo&&configuredDemo!==origin&&configuredDemo!==clientOrigin?configuredDemo:null;
   if(demoOrigin&&new URL(request.url).origin===demoOrigin)return publicDemo(request,env,reply);
  if(clientOrigin&&clientOrigin!==origin&&new URL(request.url).origin===clientOrigin)return handleClientPortal(request,env,ctx,clientOrigin);
  if(!origin||new URL(request.url).origin!==origin)return reply("Forbidden",403);
  if(new URL(request.url).pathname==="/saas/license-sync"){try{return await ispLicensing(request,env,null,origin,reply)}catch{return reply("License sync unavailable",409)}}
  const actor=await masterIdentity(env,ctx);
  if(!actor)return reply("Forbidden",403);
  const db=env.CONTROL_DB;
  if(!db||typeof db.prepare!=="function")return reply("Registry unavailable",503);
  const url=new URL(request.url);
  const licenseAdmin=await joslinkLicenseAdmin(request,env,actor,origin);if(licenseAdmin)return licenseAdmin;
   if(url.pathname==="/tenants/demo-links"){
    try{return await manageDemoLinks(request,env,actor,origin,demoOrigin,reply,readBoundedForm)}catch{return reply("Demo settings unavailable or changed",409)}
   }
  if(url.pathname==="/tenants/signups"){try{return await publicSignups(request,env,actor,origin,{reply,readBoundedForm,esc,hostname,slug:SLUG})}catch{return reply("Website sign-ups unavailable or invalid",409)}}
  if(url.pathname==="/tenants/feature-matrix"){try{return await enterpriseMatrix(request,db,actor,origin,reply,readBoundedForm,esc)}catch{return reply("Feature matrix unavailable",503)}}
  if(url.pathname==="/tenants/industry-presets"){try{return await industryPresets(request,db,actor,origin,reply,readBoundedForm,esc)}catch{return reply("Industry settings unavailable or invalid",409)}}
  if(url.pathname==="/saas/license-terms"){try{return await ispLicensing(request,env,actor,origin,reply)}catch{return reply("License terms unavailable",409)}}
  if(url.pathname==="/tenants/cache-trials"){return cacheTrialClaims(request,env,origin,reply,readBoundedForm,{actor})}
  if(url.pathname==="/tenants/cache-licenses"){try{return await cacheLicensing(request,db,actor,origin,reply,readBoundedForm,esc)}catch{return reply("Cache license registry unavailable",503)}}
  if(url.pathname==="/saas/members"){try{return await masterClientMembership(request,db,actor,origin)}catch{return reply("Client account unavailable or record conflict",409)}}
  if(url.pathname==="/saas"){
   if(!["GET","POST"].includes(request.method))return reply("Method not allowed",405);
   if(request.method==="POST"&&request.headers.get("Origin")!==origin)return reply("Forbidden",403);
   let tenant;try{tenant=await catalogTenant(db,env)}catch{return reply("Catalog unavailable",503)}
   if(!tenant)return reply("Catalog unavailable: configure the verified platform issuer first",503);
   if(request.method==="GET"){
    try{return reply(saasAdminPage(await catalogView(db,tenant,url)),200,{"Content-Type":"text/html; charset=utf-8"})}catch{return reply("Catalog unavailable or invalid cursor",503)}
   }
   try{return await saveSaasAdmin(db,tenant,actor,await readBoundedForm(request,32768),origin)}catch{return reply("Invalid or unavailable catalog settings",400)}
  }
  if(request.method==="GET"&&(url.pathname==="/"||url.pathname==="/api/tenants")){
   const after=url.searchParams.get("after")||"";
   if(url.searchParams.getAll("after").length>1||(after&&!SLUG.test(after)))return reply("Invalid page cursor",400);
   try{const result=await listTenants(db,after);if(url.pathname==="/api/tenants")return json(result);let cacheLicenseReady=false;try{cacheLicenseReady=!!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='saas_cache_licenses'").first()}catch{}const signupLink=await signupsReady(db)?' · <a href="/tenants/signups">Website sign-ups</a>':"";return reply(page(result,!!env.SAAS_LICENSE_ED25519_PKCS8,cacheLicenseReady).replace("</header>",(env.JOSLINK_LICENSE_MODE==="isolated-license-v1"?' · <a href="/saas/joslink-license-payment">JOSLink license &amp; payments</a>':"")+signupLink+"</header>"),200,{"Content-Type":"text/html; charset=utf-8"})}catch{return reply("Registry unavailable",503)}
  }
  if(url.pathname==="/tenants"&&request.method==="POST"){
   if(request.headers.get("Origin")!==origin)return reply("Forbidden",403);
   let fields;try{fields=await readSmallForm(request)}catch{return reply("Invalid tenant setup form",400)}
   const {tenantId,name,host}=fields;
   if(host===new URL(origin).hostname)return reply("Control-plane hostname reserved",409);
   // Registry only: no provider credentials, resource allocation, active license,
   // entitlements, customer data or application routing are affected.
   try{
    await db.batch([
     db.prepare("INSERT INTO saas_tenants(tenant_id,display_name,state) VALUES(?,?,'pending')").bind(tenantId,name),
     db.prepare("INSERT INTO saas_domains(hostname,tenant_id,verified_at_ms) VALUES(?,?,NULL)").bind(host,tenantId),
     db.prepare("INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id) VALUES(?,?,'tenant.create_pending',?)").bind("access-email:"+actor,tenantId,crypto.randomUUID())
    ]);
    return reply("Pending ISP created",303,{Location:"/"});
   }catch{
    try{const collision=await db.prepare("SELECT 1 AS conflict FROM saas_tenants WHERE tenant_id=? UNION ALL SELECT 1 FROM saas_domains WHERE hostname=? LIMIT 1").bind(tenantId,host).first();if(collision)return reply("ISP ID or hostname already registered",409)}catch{}
    return reply("Registry write unavailable; no activation performed",503);
   }
  }
  if(url.pathname==="/tenants/payment-permissions"&&request.method==="GET"){
   const id=url.searchParams.get("tenant_id");
   if(!id||!SLUG.test(id)||url.searchParams.getAll("tenant_id").length!==1)return reply("Invalid ISP ID",400);
   try{const c=await paymentConfig(db,id);return c?reply(paymentPage(c),200,{"Content-Type":"text/html; charset=utf-8"}):reply("ISP not found",404)}catch{return reply("Payment policy unavailable",503)}
  }
  if(url.pathname==="/tenants/payment-permissions"&&request.method==="POST"){
   if(request.headers.get("Origin")!==origin)return reply("Forbidden",403);
   let form;try{form=await readBoundedForm(request,16384)}catch{return reply("Invalid payment permissions",400)}
   const id=form.get("tenant_id");
   if(typeof id!=="string"||!SLUG.test(id)||form.getAll("tenant_id").length!==1||[...form.keys()].some(k=>k!=="tenant_id"&&(!paymentGrantKeys.includes(k)||form.getAll(k).length!==1||form.get(k)!=="1")))return reply("Invalid payment permissions",400);
   try{
    if(!await paymentConfig(db,id))return reply("ISP not found",404);
    await db.batch([...paymentGrantKeys.map(k=>db.prepare("INSERT INTO saas_payment_grants(tenant_id,grant_key,enabled) VALUES(?,?,?) ON CONFLICT(tenant_id,grant_key) DO UPDATE SET enabled=excluded.enabled").bind(id,k,form.get(k)==="1"?1:0)),db.prepare("INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id) VALUES(?,?,'tenant.payment_permissions',?)").bind("access-email:"+actor,id,crypto.randomUUID())]);
    return reply("Payment policy saved",303,{Location:"/tenants/payment-permissions?tenant_id="+encodeURIComponent(id)});
   }catch{return reply("Payment policy unavailable",503)}
  }
  if(url.pathname==="/tenants/configure"&&request.method==="GET"){
   const id=url.searchParams.get("tenant_id");
   if(!id||!SLUG.test(id)||url.searchParams.getAll("tenant_id").length!==1)return reply("Invalid ISP ID",400);
   try{const c=await pendingConfig(db,id);return c?reply(configPage(c),200,{"Content-Type":"text/html; charset=utf-8"}):reply("Pending ISP not found",404)}catch{return reply("Configuration unavailable",503)}
  }
  if(url.pathname==="/tenants/configure"&&request.method==="POST"){
   if(request.headers.get("Origin")!==origin)return reply("Forbidden",403);
   let form;try{form=await readBoundedForm(request,16384)}catch{return reply("Invalid configuration form",400)}
   const id=form.get("tenant_id");
   if(!id||!SLUG.test(id))return reply("Invalid ISP ID",400);
   let current;try{current=await pendingConfig(db,id)}catch{return reply("Configuration unavailable",503)}
   if(!current)return reply("Only pending ISP settings can be changed",409);
   const c=validatePendingForm(form,current);
   if(!c)return reply("Invalid license, module or limit values",400);
   if(c.revision!==current.revision)return reply("Configuration changed. Reload before editing.",409);
   try{await savePendingConfig(db,id,actor,c);return reply("Pending configuration saved",303,{Location:"/tenants/configure?tenant_id="+encodeURIComponent(id)})}
   catch{try{const latest=await pendingConfig(db,id);if(!latest||latest.revision!==c.revision)return reply("Configuration changed. Reload before editing.",409)}catch{}return reply("Configuration unavailable; no settings saved",503)}
  }
  if(["/","/api/tenants","/tenants","/tenants/configure"].includes(url.pathname))return reply("Method not allowed",405);
  return reply("Not found",404);
 }
};
