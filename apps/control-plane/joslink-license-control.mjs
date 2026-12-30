// Dedicated online license registry. No ERP DB, merchant callback or provider calls.
const enc=new TextEncoder(),dec=new TextDecoder("utf-8",{fatal:true});
const base64=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replaceAll("+","-").replaceAll("/","_").replaceAll("=","");
const unbase=s=>Uint8Array.from(atob(s.replaceAll("-","+").replaceAll("_","/")+"=".repeat((4-s.length%4)%4)),c=>c.charCodeAt(0));
const secretSyntax=s=>typeof s==="string"&&/^[A-Za-z0-9_-]{43}$/.test(s)&&base64(unbase(s))===s;
const id=s=>typeof s==="string"&&/^[a-z0-9][a-z0-9_-]{0,79}$/.test(s);
const safeText=(s,max)=>typeof s==="string"&&s.length<=max&&!/[\u0000-\u001f\u007f]/.test(s);
const email=s=>safeText(s,120)&&/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(s);
const phone=s=>safeText(s,32)&&/^\+?[0-9][0-9 ()-]{6,30}$/.test(s);
const host=s=>typeof s==="string"&&s.length<=253&&s===s.toLowerCase()&&s.includes(".")&&(
 /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(s)?s.split(".").every(v=>Number(v)<=255):
 /[a-z]/.test(s.split(".").at(-1))&&s.split(".").every(p=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(p)));
const httpsOrigin=s=>{try{const u=new URL(s);return u.protocol==="https:"&&u.origin===s&&host(u.hostname)&&!u.port?s:null}catch{return null}};
const gateway=s=>{if(s==="")return true;try{const u=new URL(s);return safeText(s,500)&&u.protocol==="https:"&&!u.username&&!u.password&&!u.port&&host(u.hostname)&&/[a-z]/.test(u.hostname.split(".").at(-1))&&!u.hostname.endsWith(".local")&&!u.hash}catch{return false}};
const random=()=>base64(crypto.getRandomValues(new Uint8Array(32)));
const digest=async s=>base64(await crypto.subtle.digest("SHA-256",enc.encode(s)));
const verifyKey=async env=>crypto.subtle.importKey("raw",unbase(env.SIGNING_SECRET),{name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);
const mac=async (key,s)=>base64(await crypto.subtle.sign("HMAC",key,enc.encode(s)));
const validMac=async (key,s,sig)=>secretSyntax(sig)&&await crypto.subtle.verify("HMAC",key,unbase(sig),enc.encode(s));
const fields=(x,keys)=>x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const identity=x=>id(x.tenant_id)&&id(x.installation_id)&&host(x.domain_or_ip);
const bind=x=>({domain_or_ip:x.domain_or_ip,installation_id:x.installation_id,tenant_id:x.tenant_id});
const expiry=(now,t)=>Number.isSafeInteger(t)&&t>now&&t<=now+10*365*86400000;
const routes=new Set(["/api/v1/verify","/api/v1/submit-payment"]);
const adminPath="/saas/joslink-license-payment";
const changeCount=r=>Number(r?.meta?.changes||0);
const enabled=env=>env.JOSLINK_LICENSE_MODE==="isolated-license-v1"&&env.CONTROL_DB&&env.CONTROL_DB!==env.DB&&env.DB===undefined&&secretSyntax(env.SIGNING_SECRET)&&httpsOrigin(env.JOSLINK_LICENSE_API_ORIGIN)&&env.JOSLINK_LICENSE_API_ORIGIN!==env.MASTER_ORIGIN&&env.JOSLINK_LICENSE_API_ORIGIN!==env.SAAS_CLIENT_ORIGIN&&env.JOSLINK_LICENSE_API_ORIGIN!==env.SAAS_DEMO_ORIGIN;
const escaped=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const hdr={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","X-Frame-Options":"DENY","Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"};
const reply=(obj,status=200,headers={})=>new Response(JSON.stringify(obj),{status,headers:{...hdr,"Content-Type":"application/json; charset=utf-8",...headers}});
async function bounded(request,kind){
 if((request.headers.get("Content-Type")||"").split(";")[0].trim().toLowerCase()!==kind||!request.body||Number(request.headers.get("Content-Length"))>4096)throw Error("input");
 const reader=request.body.getReader();let size=0,parts=[];
 try{while(true){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>4096){await reader.cancel();throw Error("size")}parts.push(value)}}finally{reader.releaseLock()}
 const bytes=new Uint8Array(size);let offset=0;for(const p of parts){bytes.set(p,offset);offset+=p.length}
 return dec.decode(bytes);
}
const readJSON=async r=>JSON.parse(await bounded(r,"application/json"));
async function readSettings(db){
 const marker=await db.prepare("SELECT value_json FROM joslink_payment_settings WHERE setting_key='identity'").first();
 if(JSON.parse(marker?.value_json||"null")?.schema!=="joslink-license-control-v1")throw Error("schema");
 const row=await db.prepare("SELECT value_json FROM joslink_payment_settings WHERE setting_key='payment'").first();const s=JSON.parse(row?.value_json||"null");
 if(!settingsOK(s))throw Error("settings");return s;
}
function settingsOK(s){return fields(s,["revision","bkash_number","nagad_number","gateway_url","hello_email","support_email","support_phone"])&&Number.isSafeInteger(s.revision)&&s.revision>=1&&["bkash_number","nagad_number"].every(k=>s[k]===""||phone(s[k]))&&gateway(s.gateway_url)&&email(s.hello_email)&&email(s.support_email)&&phone(s.support_phone)}
const publicSettings=({revision,...s})=>s;
const keyProof=(key,x)=>mac(key,JSON.stringify(["joslink-key-v1",...Object.values(bind(x)),x.license_key]));
const signed=async(key,payload)=>{const body=base64(enc.encode(JSON.stringify(payload)));return body+"."+await mac(key,"joslink-proof-v1."+body)};
async function unpack(key,token){
 if(typeof token!=="string"||token.length>2048)return null;
 const parts=token.split(".");if(parts.length!==2||!await validMac(key,"joslink-proof-v1."+parts[0],parts[1]))return null;
 try{return JSON.parse(dec.decode(unbase(parts[0])))}catch{return null}
}
const findLicense=(db,x)=>db.prepare("SELECT * FROM joslink_licenses WHERE installation_id=? AND tenant_id=? AND domain_or_ip=?").bind(x.installation_id,x.tenant_id,x.domain_or_ip).first();
const audit=(db,actor,action,detail)=>db.prepare("INSERT INTO joslink_payment_settings(setting_key,value_json) VALUES(?,?)").bind("audit/"+crypto.randomUUID(),JSON.stringify({actor,action,at:Date.now(),...detail}));
const rate=async(env,key)=>env.JOSLINK_LICENSE_RATE_LIMIT&&typeof env.JOSLINK_LICENSE_RATE_LIMIT.limit==="function"&&(await env.JOSLINK_LICENSE_RATE_LIMIT.limit({key})).success===true;
const match=(a,b)=>a.domain_or_ip===b.domain_or_ip&&a.installation_id===b.installation_id&&a.tenant_id===b.tenant_id;
async function verify(db,key,x,now,payment){
 if(!fields(x,["domain_or_ip","tenant_id","installation_id","license_key","nonce","issued_at"])||!identity(x)||!secretSyntax(x.license_key)||!secretSyntax(x.nonce)||!Number.isSafeInteger(x.issued_at)||Math.abs(x.issued_at-now)>30000)return reply({error:"Invalid request"},400);
 const l=await findLicense(db,x);
 if(!l||!await validMac(key,JSON.stringify(["joslink-key-v1",...Object.values(bind(x)),x.license_key]),l.key_verifier))return reply({error:"Installation not verified"},403);
 const prefix="nonce/"+await digest(x.installation_id)+"/"+await digest(x.nonce),window=Math.floor(now/3600000);
 // NOT NULL guarded INSERT aborts the transaction on stale license/rate/nonce.
 // Expiry is longer than accepted issued_at window. A new proof requires a new fresh challenge.
 try{
  const result=await db.batch([
   db.prepare("DELETE FROM joslink_payment_settings WHERE owner_installation=? AND expires_at<=?").bind(x.installation_id,now),
   db.prepare("UPDATE joslink_licenses SET rate_count=CASE WHEN rate_window=? THEN rate_count+1 ELSE 1 END,rate_window=? WHERE installation_id=? AND revision=? AND key_verifier=? AND (rate_window!=? OR rate_count<120)").bind(window,window,x.installation_id,l.revision,l.key_verifier,window),
   db.prepare("INSERT INTO joslink_payment_settings(setting_key,value_json,expires_at,owner_installation) VALUES((SELECT ? WHERE changes()=1),'{}',?,?)").bind(prefix,now+300000,x.installation_id)
  ]);
  if(changeCount(result[1])!==1||changeCount(result[2])!==1)throw Error("nonce");
 }catch{return reply({error:"Request already used, limited, or changed"},409)}
 const current=await findLicense(db,x);if(!current||current.revision!==l.revision||current.key_verifier!==l.key_verifier)return reply({error:"Installation changed"},409);
 const active=current.state==="active"&&Number.isSafeInteger(current.expires_at)&&current.expires_at>now;
 const echo={...bind(x),nonce:x.nonce,active};
 if(active){const expires_at=Math.min(now+86400000,x.issued_at+86400000,current.expires_at),proof={purpose:"verify",...echo,expires_at,license_expires_at:current.expires_at,revision:current.revision};return reply({...echo,expires_at,license_expires_at:current.expires_at,token:await signed(key,proof)})}
 const expires_at=now+300000;
 return reply({...echo,expires_at,payment:publicSettings(payment),submission_token:await signed(key,{purpose:"payment",...echo,expires_at,revision:current.revision,settings_revision:payment.revision})},402);
}
async function submit(db,key,x,now,payment){
 if(!fields(x,["domain_or_ip","tenant_id","installation_id","submission_token","trx_id","method","contact"])||!identity(x)||typeof x.trx_id!=="string"||!/^[A-Za-z0-9_-]{5,80}$/.test(x.trx_id)||!["bkash","nagad","gateway"].includes(x.method)||!(email(x.contact)||phone(x.contact)))return reply({error:"Invalid request"},400);
 const t=await unpack(key,x.submission_token);if(!t||t.purpose!=="payment"||t.active!==false||!match(t,x)||!Number.isSafeInteger(t.expires_at)||now>=t.expires_at||t.expires_at>now+300000)return reply({error:"Payment token unavailable"},403);
 const trx=x.trx_id.toUpperCase(),sd=await digest(x.submission_token),td=await digest(JSON.stringify([x.method,trx])),input=await digest(JSON.stringify([bind(x),x.method,trx,x.contact]));
 const existing=await db.prepare("SELECT request_id,status,input_digest FROM joslink_payment_requests WHERE submission_digest=? OR trx_digest=? ORDER BY CASE WHEN submission_digest=? THEN 0 ELSE 1 END LIMIT 1").bind(sd,td,sd).first();
 if(existing)return existing.input_digest===input?reply({status:existing.status,request_id:existing.request_id}):reply({error:"Payment already submitted"},409);
 const l=await findLicense(db,x);if(!l||l.revision!==t.revision||payment.revision!==t.settings_revision||(l.state==="active"&&l.expires_at>now)||!payment[x.method==="gateway"?"gateway_url":x.method+"_number"])return reply({error:"Payment option unavailable or changed"},409);
 const request_id=crypto.randomUUID();
 // Global provider transaction dedup and one submission token. Never update a license.
 try{const r=await db.prepare("INSERT INTO joslink_payment_requests(request_id,installation_id,tenant_id,domain_or_ip,method,trx_digest,trx_id,contact,input_digest,submission_digest,license_revision,created_at) SELECT ?,installation_id,tenant_id,domain_or_ip,?,?,?,?,?,?,revision,? FROM joslink_licenses WHERE installation_id=? AND tenant_id=? AND domain_or_ip=? AND revision=? AND (state!='active' OR expires_at<=?) AND NOT EXISTS(SELECT 1 FROM joslink_payment_requests p WHERE p.installation_id=joslink_licenses.installation_id AND p.status='pending') AND (SELECT json_extract(value_json,'$.revision') FROM joslink_payment_settings WHERE setting_key='payment')=?").bind(request_id,x.method,td,trx,x.contact,input,sd,now,x.installation_id,x.tenant_id,x.domain_or_ip,l.revision,now,payment.revision).run();
 if(changeCount(r)!==1)throw Error("changed");return reply({status:"pending",request_id},201)
 }catch{
  const saved=await db.prepare("SELECT request_id,status,input_digest FROM joslink_payment_requests WHERE submission_digest=? OR trx_digest=? ORDER BY CASE WHEN submission_digest=? THEN 0 ELSE 1 END LIMIT 1").bind(sd,td,sd).first();
  return saved?.input_digest===input?reply({status:saved.status,request_id:saved.request_id}):reply({error:"Submission unavailable; review existing request"},409);
 }
}
export async function joslinkLicenseAPI(request,env){
 const u=new URL(request.url);if(!routes.has(u.pathname))return null;
 if(!enabled(env)||u.origin!==env.JOSLINK_LICENSE_API_ORIGIN||u.search)return reply({error:"Unavailable"},404);
 const origin=request.headers.get("Origin"),allow=(env.JOSLINK_LICENSE_CORS_ORIGINS||"").split(",").filter(httpsOrigin);
 if(origin&&!allow.includes(origin))return reply({error:"Forbidden"},403);
 const cors=origin?{"Access-Control-Allow-Origin":origin,"Vary":"Origin","Access-Control-Allow-Methods":"POST, OPTIONS","Access-Control-Allow-Headers":"Content-Type"}:{"Vary":"Origin"};
 if(request.method==="OPTIONS")return origin&&request.headers.get("Access-Control-Request-Method")==="POST"?new Response(null,{status:204,headers:{...hdr,...cors}}):reply({error:"Forbidden"},403);
 if(request.method!=="POST")return reply({error:"Method not allowed"},405);
 const send=r=>{const h=new Headers(r.headers);for(const [k,v] of Object.entries(cors))h.set(k,v);return new Response(r.body,{status:r.status,headers:h})};
 try{
  // The location-local limiter protects anonymous requests before D1. The valid
  // installation has an additional durable atomic hourly quota.
  if(!await rate(env,"joslink-global:"+u.pathname))return send(reply({error:"Rate limited or unavailable"},429));
  let x;try{x=await readJSON(request)}catch{return send(reply({error:"Invalid request"},400))}
  if(!x||!identity(x))return send(reply({error:"Invalid request"},400));
  if(!await rate(env,"joslink-install:"+await digest(x.installation_id)))return send(reply({error:"Rate limited"},429));
  const key=await verifyKey(env),p=await readSettings(env.CONTROL_DB),now=Date.now();
  return send(await (u.pathname.endsWith("/verify")?verify(env.CONTROL_DB,key,x,now,p):submit(env.CONTROL_DB,key,x,now,p)));
 }catch{return send(reply({error:"Unavailable"},503))}
}
const html=(body,status=200)=>new Response('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>JOSLink license &amp; payments</title><style>:root{font:15px system-ui;color-scheme:light dark}main{max-width:1020px;margin:auto;padding:16px}section{border:1px solid gray;border-radius:10px;padding:14px;margin:12px 0}form{display:grid;gap:8px}input,button,select{font:inherit;padding:9px;max-width:100%;box-sizing:border-box}label{display:grid;gap:3px}code{overflow-wrap:anywhere}table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:8px;border-bottom:1px solid gray}button{cursor:pointer}article{display:grid;gap:8px;grid-template-columns:repeat(auto-fit,minmax(235px,1fr))}</style><main>'+body+'</main></html>',{status,headers:{...hdr,"Content-Type":"text/html; charset=utf-8"}});
const input=(name,label,value="",type="text")=>'<label>'+escaped(label)+'<input name="'+name+'" type="'+type+'" value="'+escaped(value)+'" required></label>';
const hidden=(k,v)=>'<input type="hidden" name="'+k+'" value="'+escaped(v)+'">';
const openForm=(op)=>'<form method="post" action="'+adminPath+'">'+hidden("intent",op);
const endForm=label=>'<button type="submit">'+escaped(label)+'</button></form>';
const returnLink='<p><a href="'+adminPath+'">Return to license and payments</a></p>';
const oneTime=(key,title)=>html('<h1>'+escaped(title)+'</h1><p>Copy and deliver this new installation key privately. It will not be displayed again.</p><code>'+escaped(key)+'</code>'+returnLink);
const proofRef=s=>safeText(s,120)&&s.trim().length>=6;
const formObject=f=>{const x=Object.fromEntries(f);if([...f.keys()].length!==Object.keys(x).length)throw Error("duplicate");return x};
const revision=x=>/^[1-9]\d{0,14}$/.test(x)&&Number.isSafeInteger(Number(x));
async function ownerWrite(db,key,actor,x,payment,now){
 const op=x.intent;
 if(op==="settings"){
  if(!fields(x,["intent",...Object.keys(payment)])||!revision(x.revision))return reply({error:"Invalid settings"},400);
  const proposed={...x,revision:Number(x.revision)+1};delete proposed.intent;
  if(!settingsOK(proposed)||Number(x.revision)!==payment.revision)return reply({error:"Settings changed or invalid"},409);
  const next=JSON.stringify(proposed);
  await db.batch([
   db.prepare("UPDATE joslink_payment_settings SET value_json=? WHERE setting_key='payment' AND json_extract(value_json,'$.revision')=?").bind(next,payment.revision),
   db.prepare("INSERT INTO joslink_payment_settings(setting_key,value_json) VALUES((SELECT ? WHERE changes()=1),?)").bind("audit/"+crypto.randomUUID(),JSON.stringify({actor,action:"payment.settings",at:now,revision:proposed.revision}))
  ]);
  return html("<h1>Payment settings saved</h1>"+returnLink);
 }
 if(op==="enroll"){
  if(!fields(x,["intent","domain_or_ip","tenant_id","installation_id","identity_evidence","confirmed"])||!identity(x)||!proofRef(x.identity_evidence)||x.confirmed!=="yes")return reply({error:"Verified installation identity required"},400);
  const license_key=random(),verifier=await keyProof(key,{...x,license_key});
  await db.batch([
   db.prepare("INSERT INTO joslink_licenses(installation_id,tenant_id,domain_or_ip,key_verifier,verified_by,verified_at) VALUES(?,?,?,?,?,?)").bind(x.installation_id,x.tenant_id,x.domain_or_ip,verifier,actor,now),
   audit(db,actor,"license.enroll",{installation_id:x.installation_id,tenant_id:x.tenant_id,identity_evidence:x.identity_evidence})
  ]);
  return oneTime(license_key,"Pending installation enrolled");
 }
 if(op==="approve"||op==="reject"){
  const approving=op==="approve";
  if(!fields(x,["intent","request_id","review_evidence",...(approving?["expires_at","confirmed"]:[])])||!safeText(x.request_id,50)||!proofRef(x.review_evidence)||approving&&x.confirmed!=="yes")return reply({error:"Manual verification required"},400);
  const p=await db.prepare("SELECT * FROM joslink_payment_requests WHERE request_id=? AND status='pending'").bind(x.request_id).first();
  if(!p)return reply({error:"Request not pending"},409);
  if(!approving){
   await db.batch([
    db.prepare("UPDATE joslink_payment_requests SET status='rejected',reviewed_by=?,reviewed_at=?,evidence_ref=? WHERE request_id=? AND status='pending'").bind(actor,now,x.review_evidence,p.request_id),
    db.prepare("INSERT INTO joslink_payment_settings(setting_key,value_json) VALUES((SELECT ? WHERE changes()=1),?)").bind("audit/"+crypto.randomUUID(),JSON.stringify({actor,action:"payment.reject",at:now,request_id:p.request_id,installation_id:p.installation_id}))
   ]);return html("<h1>Request rejected</h1>"+returnLink)
  }
  const end=Date.parse(x.expires_at+"T00:00:00Z");
  if(!/^\d{4}-\d{2}-\d{2}$/.test(x.expires_at)||!expiry(now,end)||new Date(end).toISOString().slice(0,10)!==x.expires_at)return reply({error:"Choose a future UTC expiry date"},400);
  const license_key=random(),verifier=await keyProof(key,{...p,license_key});
  await db.batch([
   db.prepare("UPDATE joslink_licenses SET state='active',expires_at=?,key_verifier=?,revision=revision+1 WHERE installation_id=? AND tenant_id=? AND domain_or_ip=? AND revision=? AND EXISTS(SELECT 1 FROM joslink_payment_requests WHERE request_id=? AND status='pending' AND license_revision=joslink_licenses.revision)").bind(end,verifier,p.installation_id,p.tenant_id,p.domain_or_ip,p.license_revision,p.request_id),
   db.prepare("UPDATE joslink_payment_requests SET status='approved',reviewed_by=?,reviewed_at=?,evidence_ref=? WHERE request_id=? AND status='pending' AND changes()=1").bind(actor,now,x.review_evidence,p.request_id),
   db.prepare("INSERT INTO joslink_payment_settings(setting_key,value_json) VALUES((SELECT ? WHERE changes()=1),?)").bind("audit/"+crypto.randomUUID(),JSON.stringify({actor,action:"payment.approve",at:now,request_id:p.request_id,installation_id:p.installation_id,expires_at:end}))
  ]);
  return oneTime(license_key,"Payment manually approved; replacement key issued");
 }
 if(op==="suspend"||op==="resume"){
  if(!fields(x,["intent","installation_id","revision","reason"])||!id(x.installation_id)||!revision(x.revision)||!proofRef(x.reason))return reply({error:"Review reason required"},400);
  const from=op==="suspend"?"active":"suspended",to=op==="suspend"?"suspended":"active";
  await db.batch([
   db.prepare("UPDATE joslink_licenses SET state=?,revision=revision+1 WHERE installation_id=? AND state=? AND revision=? AND expires_at>? AND NOT EXISTS(SELECT 1 FROM joslink_payment_requests WHERE installation_id=joslink_licenses.installation_id AND status='pending')").bind(to,x.installation_id,from,Number(x.revision),now),
   db.prepare("INSERT INTO joslink_payment_settings(setting_key,value_json) VALUES((SELECT ? WHERE changes()=1),?)").bind("audit/"+crypto.randomUUID(),JSON.stringify({actor,action:"license."+op,at:now,installation_id:x.installation_id,reason:x.reason}))
  ]);
  return html("<h1>License status saved</h1>"+returnLink);
 }
 if(op==="rotate"){
  if(!fields(x,["intent","installation_id","revision","reason"])||!id(x.installation_id)||!revision(x.revision)||!proofRef(x.reason))return reply({error:"Review reason required"},400);
  const l=await db.prepare("SELECT * FROM joslink_licenses WHERE installation_id=?").bind(x.installation_id).first();
  if(!l||l.revision!==Number(x.revision))return reply({error:"Installation changed"},409);
  const license_key=random(),verifier=await keyProof(key,{...l,license_key});
  await db.batch([
   db.prepare("UPDATE joslink_licenses SET key_verifier=?,revision=revision+1 WHERE installation_id=? AND revision=? AND NOT EXISTS(SELECT 1 FROM joslink_payment_requests WHERE installation_id=joslink_licenses.installation_id AND status='pending')").bind(verifier,x.installation_id,l.revision),
   db.prepare("INSERT INTO joslink_payment_settings(setting_key,value_json) VALUES((SELECT ? WHERE changes()=1),?)").bind("audit/"+crypto.randomUUID(),JSON.stringify({actor,action:"license.rotate",at:now,installation_id:x.installation_id,reason:x.reason}))
  ]);
  return oneTime(license_key,"Replacement key issued; old key revoked");
 }
 return reply({error:"Unknown action"},400);
}
function ownerPage(licenses,requests,payment,next){
 const settings=openForm("settings")+hidden("revision",payment.revision)+Object.entries(publicSettings(payment)).map(([k,v])=>'<label>'+escaped(k.replaceAll("_"," "))+'<input name="'+k+'" value="'+escaped(v)+'"></label>').join("")+endForm("Save payment settings");
 const enroll=openForm("enroll")+input("installation_id","Installation ID")+input("tenant_id","Tenant ID")+input("domain_or_ip","Verified domain or IPv4")+input("identity_evidence","Independent ownership verification reference")+'<label><input type="checkbox" name="confirmed" value="yes" required> Identity independently verified. Create pending only.</label>'+endForm("Enroll pending installation");
 const rows=licenses.map(l=>'<section><strong>'+escaped(l.installation_id)+'</strong> · '+escaped(l.tenant_id)+' · '+escaped(l.domain_or_ip)+'<p>'+escaped(l.state)+' · Expiry '+escaped(l.expires_at?new Date(l.expires_at).toISOString().slice(0,10):"—")+'</p>'+ (l.state==="pending"?"":openForm(l.state==="active"?"suspend":"resume")+hidden("installation_id",l.installation_id)+hidden("revision",l.revision)+input("reason","Review reason")+endForm(l.state==="active"?"Suspend":"Resume"))+openForm("rotate")+hidden("installation_id",l.installation_id)+hidden("revision",l.revision)+input("reason","Rotation reason")+endForm("Rotate key")+'</section>').join("");
 const pending=requests.map(p=>'<section><strong>'+escaped(p.installation_id)+'</strong> · '+escaped(p.domain_or_ip)+'<p>'+escaped(p.method)+' · '+escaped(p.trx_id)+' · '+escaped(p.contact)+'</p>'+openForm("approve")+hidden("request_id",p.request_id)+input("review_evidence","Independent verified settlement reference")+input("expires_at","Exclusive expiry date (UTC)","","date")+'<label><input type="checkbox" name="confirmed" value="yes" required> I independently verified actual payment and matched this installation.</label>'+endForm("Approve and issue replacement key")+openForm("reject")+hidden("request_id",p.request_id)+input("review_evidence","Rejection reason")+endForm("Reject request")+'</section>').join("");
 return html('<h1>JOSLink License &amp; Payment</h1><p>Owner only. Manual approval, no automatic activation.</p><section><h2>Payment/contact configuration</h2>'+settings+'</section><section><h2>Enrollment</h2>'+enroll+'</section><h2>Pending reviews (oldest 50)</h2><article>'+ (pending||"<p>No pending requests</p>")+'</article><h2>Installations (50 per page)</h2><article>'+rows+'</article>'+(next?'<p><a href="'+adminPath+'?after='+encodeURIComponent(next)+'">Next page</a></p>':'')+'<p><a href="/">Master registry</a></p>');
}
export async function joslinkLicenseAdmin(request,env,actor,origin){
 if(new URL(request.url).pathname!==adminPath)return null;
 if(!enabled(env)||!actor||new URL(request.url).origin!==origin||origin!==env.MASTER_ORIGIN)return reply({error:"Unavailable"},404);
 try{
  const db=env.CONTROL_DB,key=await verifyKey(env),p=await readSettings(db),now=Date.now();
  if(request.method==="GET"){
   const cursor=new URL(request.url).searchParams.get("after")||"";
   if(cursor&&!id(cursor))return reply({error:"Invalid cursor"},400);
   const [l,r]=await Promise.all([db.prepare("SELECT installation_id,tenant_id,domain_or_ip,state,expires_at,revision FROM joslink_licenses WHERE installation_id>? ORDER BY installation_id LIMIT 51").bind(cursor).all(),db.prepare("SELECT request_id,installation_id,domain_or_ip,method,trx_id,contact FROM joslink_payment_requests WHERE status='pending' ORDER BY created_at,request_id LIMIT 50").all()]);
   return ownerPage(l.results.slice(0,50),r.results,p,l.results.length>50?l.results[49].installation_id:null);
  }
  if(request.method!=="POST")return reply({error:"Method not allowed"},405);
  if(request.headers.get("Origin")!==origin||request.headers.get("Sec-Fetch-Site")==="cross-site")return reply({error:"Forbidden"},403);
  return await ownerWrite(db,key,actor,formObject(new URLSearchParams(await bounded(request,"application/x-www-form-urlencoded"))),p,now);
 }catch{return reply({error:"Action unavailable or record changed; reconcile before retry"},409)}
}
