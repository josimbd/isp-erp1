/** Public ISP registration on the JOSLink installation. A code sent to the ISP
 * confirms it, then the ISP is switched on for its free period; with no free
 * period it waits for the Master Admin. No password, payment or ERP is created
 * here. A missing setting turns the whole page into a 404. */
import {digestHex,isSameOrigin} from "../auth.server";
import {normalizeLicenseDomain} from "../commercial-license-config.server";
import {catalog,createIsp,Refused,setLicense,type Call} from "./registry.server";
import {channels,sendCode,type Channel,type CodeEnv} from "../send-code.server";
const purpose="JOSLink: your registration code (10 minutes) is";

export type SignupEnv=CodeEnv&{DB?:unknown;SAAS_COMMERCE_DB?:D1Database;SAAS_CATALOG_TENANT_ID?:string;JOSLINK_SIGNUP_MODE?:string;
 JOSLINK_TURNSTILE_SITE_KEY?:string;JOSLINK_TURNSTILE_SECRET?:string;JOSLINK_BASE_DOMAIN?:string};
export const signupHeaders={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const reserved=new Set(["www","erp","admin","api","app","mail","smtp","ftp","ns1","ns2","vpn","portal","pay","billing","crm","support","status","demo","test","joslink"]);
const perHour=5,hour=3_600_000,maxPending=500;

export function signupSettings(env:SignupEnv){
 const db=env.SAAS_COMMERCE_DB,issuer=env.SAAS_CATALOG_TENANT_ID,siteKey=env.JOSLINK_TURNSTILE_SITE_KEY,secret=env.JOSLINK_TURNSTILE_SECRET;
 const base=normalizeLicenseDomain(env.JOSLINK_BASE_DOMAIN);
 if(env.JOSLINK_SIGNUP_MODE!=="open"||!db||db===env.DB||!issuer||!siteKey||!secret||!base||!channels(env).length)throw new Response(null,{status:404,headers:signupHeaders});
 return {db,issuer,siteKey,secret,base};
}
export async function signupPage(env:SignupEnv){
 const {db,issuer,siteKey,base}=signupSettings(env);
 const current=await catalog({db,issuer,actor:"signup",now:Date.now()});
 return {siteKey,base,free:{count:current.free.count,unit:current.free.unit},
  packages:current.packages.filter(p=>p.enabled).map(p=>({serviceId:p.serviceId,nameEn:p.nameEn,nameBn:p.nameBn,branchLimit:p.branchLimit,modules:p.modules,fromMinor:p.slabs[0]?.priceMinor??null}))};
}
export type SignupPage=Awaited<ReturnType<typeof signupPage>>;
export type SignupResult={ok:true;stage:"code";id:string;channel:Channel}|{ok:true;stage:"done";domain:string;active:boolean}|{ok:false;error:string};
type Details={company:string;owner:string;mobile:string;email:string;subdomain:string;serviceId:string};
const life=600_000,maxSends=3,maxTries=5;
const codeHash=(id:string,code:string)=>digestHex("joslink-signup-code:"+id+":"+code);
const newCode=()=>String(crypto.getRandomValues(new Uint32Array(1))[0]%1_000_000).padStart(6,"0");
const digits=(value:string)=>value.replace(/[০-৯]/g,digit=>String(digit.charCodeAt(0)-0x9e6));
const no=(status:number,error:string)=>({status,body:{ok:false as const,error}});
const yes=(body:SignupResult)=>({status:200,body});

export async function signupSubmit(env:SignupEnv,request:Request,transport:typeof fetch=fetch):Promise<{status:number;body:SignupResult}>{
 const settings=signupSettings(env),{db}=settings;
 if(request.method!=="POST"||!isSameOrigin(request))return no(403,"refused");
 if(Number(request.headers.get("Content-Length")??0)>16_384)return no(413,"invalid");
 const form=await request.formData(),field=(name:string)=>String(form.get(name)??"").trim(),now=Date.now();
 await db.prepare("DELETE FROM saas_signup_codes WHERE signup_id IN (SELECT signup_id FROM saas_signup_codes WHERE expires_at_ms<? LIMIT 64)").bind(now).run();
 if(field("step")==="code")return confirm(env,field("id"),digits(field("code")),now);
 if(field("step")==="again")return again(env,field("id"),now,transport);
 return start(env,request,field,now,transport);
}

async function start(env:SignupEnv,request:Request,field:(name:string)=>string,now:number,transport:typeof fetch){
 const {db,issuer,secret,base}=signupSettings(env);
 const company=field("company"),owner=field("owner"),subdomain=field("subdomain").toLowerCase(),serviceId=field("serviceId");
 const mobile=digits(field("mobile")).replace(/[\s-]/g,"").replace(/^\+?88(?=01)/,""),email=field("email").toLowerCase();
 if(!company||company.length>120||!owner||owner.length>120)return no(400,"name");
 if(!/^01[3-9]\d{8}$/.test(mobile))return no(400,"mobile");
 if(email.length>254||!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(email))return no(400,"email");
 if(!/^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/.test(subdomain)||reserved.has(subdomain))return no(400,"subdomain");
 const token=field("cf-turnstile-response"),ip=request.headers.get("CF-Connecting-IP")??"";
 if(!token||token.length>2048)return no(400,"robot");
 const bucket=await digestHex("joslink-signup:"+ip+":"+Math.floor(now/hour));
 await db.prepare("DELETE FROM saas_signup_attempts WHERE bucket IN (SELECT bucket FROM saas_signup_attempts WHERE expires_at_ms<? LIMIT 64)").bind(now).run();
 const used=await db.prepare("INSERT INTO saas_signup_attempts(bucket,attempts,expires_at_ms) VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1 RETURNING attempts").bind(bucket,now+hour).first<{attempts:number}>();
 if(!used||used.attempts>perHour)return no(429,"too_many");
 let human=false;
 try{
  const check=await transport("https://challenges.cloudflare.com/turnstile/v0/siteverify",{method:"POST",body:new URLSearchParams({secret,response:token,remoteip:ip}),signal:AbortSignal.timeout(8_000)});
  const answer=await check.json() as {success?:boolean;hostname?:string};
  human=answer.success===true&&answer.hostname===new URL(request.url).hostname;
 }catch{return no(503,"unavailable");}
 if(!human)return no(400,"robot");
 const pending=await db.prepare("SELECT count(*) n FROM saas_tenants WHERE state='pending'").first<{n:number}>();
 if((pending?.n??0)>=maxPending)return no(503,"unavailable");
 if(await db.prepare("SELECT 1 FROM saas_isp_contacts WHERE mobile=? OR email=?").bind(mobile,email).first())return no(409,"registered");
 if(await db.prepare("SELECT 1 FROM saas_tenants t LEFT JOIN saas_domains d ON d.tenant_id=t.tenant_id WHERE t.tenant_id=? OR d.hostname=?").bind(subdomain,subdomain+"."+base).first())return no(409,"taken");
 const current=await catalog({db,issuer,actor:"signup",now});
 if(!current.packages.some(p=>p.enabled&&p.serviceId===serviceId))return no(400,"package");
 const id=crypto.randomUUID(),code=newCode(),details:Details={company,owner,mobile,email,subdomain,serviceId};
 const sent=await sendCode(env,0,details,code,transport,purpose);
 if(!sent)return no(503,"send_failed");
 await db.prepare("INSERT INTO saas_signup_codes(signup_id,code_hash,details_json,next_channel,sends,expires_at_ms) VALUES(?,?,?,?,1,?)")
  .bind(id,await codeHash(id,code),JSON.stringify(details),sent.next,now+life).run();
 return yes({ok:true,stage:"code",id,channel:sent.channel});
}

/** A new code, by the next channel. */
async function again(env:SignupEnv,id:string,now:number,transport:typeof fetch){
 const {db}=signupSettings(env);
 // Counting the send first stops parallel requests from sending more messages.
 const row=await db.prepare("UPDATE saas_signup_codes SET sends=sends+1 WHERE signup_id=? AND expires_at_ms>=? AND sends<? RETURNING details_json,next_channel")
  .bind(id,now,maxSends).first<{details_json:string;next_channel:number}>();
 if(!row)return no(429,"no_more_codes");
 const code=newCode(),sent=await sendCode(env,row.next_channel,JSON.parse(row.details_json) as Details,code,transport,purpose);
 if(!sent)return no(503,"send_failed");
 await db.prepare("UPDATE saas_signup_codes SET code_hash=?,next_channel=?,tries=0,expires_at_ms=? WHERE signup_id=?").bind(await codeHash(id,code),sent.next,now+life,id).run();
 return yes({ok:true,stage:"code",id,channel:sent.channel});
}

async function confirm(env:SignupEnv,id:string,code:string,now:number){
 const {db,issuer,base}=signupSettings(env);
 const row=await db.prepare("UPDATE saas_signup_codes SET tries=tries+1 WHERE signup_id=? AND expires_at_ms>=? AND tries<? RETURNING code_hash,details_json")
  .bind(id,now,maxTries).first<{code_hash:string;details_json:string}>();
 if(!row)return no(410,"code_expired");
 if(!/^\d{6}$/.test(code)||row.code_hash!==await codeHash(id,code))return no(400,"wrong_code");
 // Only the request that removes the row may create the ISP.
 const claimed=await db.prepare("DELETE FROM saas_signup_codes WHERE signup_id=?").bind(id).run();
 if(claimed.meta.changes!==1)return no(410,"code_expired");
 const {company,owner,mobile,email,subdomain,serviceId}=JSON.parse(row.details_json) as Details;
 const call:Call={db,issuer,actor:"signup",now},domain=subdomain+"."+base;
 try{
  await createIsp(call,{tenantId:subdomain,name:company,domain,serviceId},(done,rid)=>[
   db.prepare("INSERT INTO saas_isp_contacts(tenant_id,owner_name,mobile,email,created_at_ms) SELECT ?,?,?,?,? WHERE "+done).bind(subdomain,owner,mobile,email,now,rid)
  ]);
 }catch(error){
  if(error instanceof Refused)return no(error.status,error.message==="id_taken"||error.message==="domain_taken"?"taken":"invalid");
  // A second request can win the unique mobile or email; the batch rolled back.
  return no(409,"registered");
 }
 const free=(await catalog(call)).free;
 if(!free.count)return yes({ok:true,stage:"done",domain,active:false});
 try{await setLicense(call,{tenantId:subdomain,on:true,revision:1});}
 catch{return yes({ok:true,stage:"done",domain,active:false});}
 return yes({ok:true,stage:"done",domain,active:true});
}
