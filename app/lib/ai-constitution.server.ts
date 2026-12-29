import {getStaffSession,isSameOrigin,verifyPassword,type AuthEnv,type StaffSession} from "./auth.server";
import {platformSettingsOwner} from "./master-settings-access.server";
import {paymentPortalTenant} from "./payment-tenant-policy.server";

// The original document is never bundled or seeded into the private manager.
// Its normalized digest identifies the exact approved import. The separate
// frozen reference verification continues to pin the runtime template bytes.
export const sourceDigest="45ffec2329941614ac024a2461ee22612617b5ce303c8e764581993371adb6dc";
export type ConstitutionEnv=AuthEnv & {AI_CONSTITUTION_ENCRYPTION_KEY?:string;MASTER_RULES_TOKEN_SHA256?:string;MASTER_RULES_TOKEN_EXPIRES_AT?:string};
export type Rule={id:string;title:string;body:string;enabled:boolean;required:boolean};
type Revision={tenant_id:string;revision:number;actor_staff_id:number;operation:string;source_digest:string;ciphertext:string;iv:string;created_at:string};
type Snapshot={revision:number;sourceDigest:string;rules:Rule[]};
type History=Pick<Revision,"revision"|"operation"|"actor_staff_id"|"created_at">;
const encode=new TextEncoder();
const maxBytes=192*1024;
const hex=(b:Uint8Array)=>Array.from(b,x=>x.toString(16).padStart(2,"0")).join("");
const bytes=(s:string,n:number)=>{if(s.length!==n*2||!/^[a-f0-9]+$/i.test(s))throw failure(503);return Uint8Array.from(s.match(/../g)!,x=>parseInt(x,16));};
const digest=async(s:string)=>hex(new Uint8Array(await crypto.subtle.digest("SHA-256",encode.encode(s))));
export const privateHeaders={"Cache-Control":"private, no-store, max-age=0","Pragma":"no-cache","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","X-Robots-Tag":"noindex, nofollow"};
export function failure(status:number){return new Response("Private constitution request denied",{status,headers:privateHeaders});}
function tenant(env:ConstitutionEnv){const t=paymentPortalTenant(env);if(t!=="owner_standalone")throw failure(403);return t;}
async function key(env:ConstitutionEnv){return crypto.subtle.importKey("raw",bytes(env.AI_CONSTITUTION_ENCRYPTION_KEY||"",32),"AES-GCM",false,["encrypt","decrypt"]);}
function aad(t:string,r:number,h:string){return encode.encode(JSON.stringify(["ai-constitution:1",t,r,h]));}
function validRules(value:unknown):value is Rule[]{
 if(!Array.isArray(value)||value.length<1||value.length>101)return false;
 if(new Set(value.map(v=>v?.id)).size!==value.length)return false;
 return value.every((v,i)=>v&&typeof v.id==="string"&&/^[a-z0-9-]{1,64}$/.test(v.id)&&typeof v.title==="string"&&v.title.length>0&&v.title.length<=140&&typeof v.body==="string"&&v.body.trim().length>0&&typeof v.enabled==="boolean"&&typeof v.required==="boolean"&&
  (i===0?v.id==="approved-baseline"&&v.enabled&&v.required:!v.required&&v.id!=="approved-baseline"&&encode.encode(v.body).length<=16*1024));
}
async function seal(env:ConstitutionEnv,t:string,r:number,h:string,rules:Rule[]){
 if(!validRules(rules))throw failure(400);
 const plain=encode.encode(JSON.stringify(rules));
 if(plain.length>maxBytes)throw failure(413);
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const data=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:aad(t,r,h)},await key(env),plain));
 // Chunking the encoding avoids a spread call on a sizeable private document.
 let s="";for(const b of data)s+=String.fromCharCode(b);
 return {ciphertext:btoa(s),iv:hex(iv)};
}
async function open(env:ConstitutionEnv,r:Revision):Promise<Snapshot>{
 const t=tenant(env);
 if(r.tenant_id!==t||r.source_digest!==sourceDigest||!Number.isSafeInteger(r.revision)||r.revision<1||r.ciphertext.length>4*Math.ceil((maxBytes+16)/3))throw failure(503);
 try{
  const data=Uint8Array.from(atob(r.ciphertext),c=>c.charCodeAt(0));
  const raw=await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes(r.iv,12),additionalData:aad(t,r.revision,r.source_digest)},await key(env),data);
  const v:unknown=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw));
  if(!validRules(v)||await digest(v[0].body)!==r.source_digest)throw failure(503);
  return {revision:r.revision,sourceDigest:r.source_digest,rules:v};
 }catch{throw failure(503);}
}
async function row(env:ConstitutionEnv,revision?:number){
 const t=tenant(env);
 return revision===undefined?env.DB.prepare("SELECT * FROM ai_constitution_revisions WHERE tenant_id=? ORDER BY revision DESC LIMIT 1").bind(t).first<Revision>():
 env.DB.prepare("SELECT * FROM ai_constitution_revisions WHERE tenant_id=? AND revision=?").bind(t,revision).first<Revision>();
}
async function snapshot(env:ConstitutionEnv,revision?:number){const r=await row(env,revision);return r?open(env,r):null;}
function integer(s:string|null){const n=Number(s);if(!s||!Number.isSafeInteger(n)||n<0||String(n)!==s)throw failure(400);return n;}
export async function owner(env:ConstitutionEnv,request:Request){
 tenant(env);
 const actor=await getStaffSession(env,request,false,{throwOnError:true});
 if(!actor||!await platformSettingsOwner(env,actor))throw failure(403);
 return actor;
}
async function reauthenticate(env:ConstitutionEnv,actor:StaffSession,password:string){
 if(!password||password.length>256)throw failure(403);
 const claim=await env.DB.prepare("INSERT INTO system_logs(level,category,message,staff_id) SELECT 'info','constitution-reauth','constitution administration attempt',? WHERE (SELECT count(*) FROM system_logs WHERE category='constitution-reauth' AND staff_id=? AND created_at>=datetime('now','-10 minutes'))<12").bind(actor.staffId,actor.staffId).run();
 if(claim.meta.changes!==1)throw failure(429);
 const auth=await env.DB.prepare("SELECT a.password_hash,a.password_salt,a.iterations FROM staff_auth a JOIN staff s ON s.id=a.staff_id WHERE s.id=? AND s.is_active=1").bind(actor.staffId).first<{password_hash:string;password_salt:string;iterations:number}>();
 if(!auth||!await verifyPassword(password,auth.password_hash,auth.password_salt,auth.iterations))throw failure(403);
 return auth.password_hash;
}
// Bound both compressed/streamed form data and decoded snapshot size.
async function formData(request:Request){
 if(!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/x-www-form-urlencoded"))throw failure(415);
 const limit=768*1024;
 if(Number(request.headers.get("Content-Length")||0)>limit)throw failure(413);
 const reader=request.body?.getReader();if(!reader)throw failure(400);
 const decoder=new TextDecoder("utf-8",{fatal:true});let raw="",total=0;
 try{for(;;){const v=await reader.read();if(v.done)break;total+=v.value.length;if(total>limit){await reader.cancel();throw failure(413);}raw+=decoder.decode(v.value,{stream:true});}raw+=decoder.decode();}
 finally{reader.releaseLock();}
 const form=new URLSearchParams(raw);
 for(const name of form.keys())if(form.getAll(name).length!==1)throw failure(400);
 return form;
}
export async function viewConstitution(env:ConstitutionEnv,request:Request){
 await owner(env,request);
 const current=await snapshot(env),p=new URL(request.url).searchParams.get("revision");
 const history=(await env.DB.prepare("SELECT revision,operation,actor_staff_id,created_at FROM ai_constitution_revisions WHERE tenant_id=? ORDER BY revision DESC LIMIT 50").bind(tenant(env)).all<History>()).results;
 const selected=p===null?null:await snapshot(env,integer(p));
 if(p!==null&&!selected)throw failure(404);
 return {current,history,selected,apiConfigured:/^[a-f0-9]{64}$/i.test(env.MASTER_RULES_TOKEN_SHA256||"")&&Date.parse(env.MASTER_RULES_TOKEN_EXPIRES_AT||"")>Date.now()};
}
export async function modifyConstitution(env:ConstitutionEnv,request:Request){
 if(request.method!=="POST")throw failure(405);
 if(!isSameOrigin(request))throw failure(403);
 const actor=await owner(env,request),form=await formData(request),pw=await reauthenticate(env,actor,form.get("password")||"");
 const expected=integer(form.get("expected")),current=await snapshot(env),operation=form.get("intent");
 if((current?.revision||0)!==expected)throw failure(409);
 let rules:Rule[];
 if(operation==="import"){
  if(current||expected!==0)throw failure(409);
  const body=(form.get("source")||"").replaceAll("\r\n","\n");
  if(!body||encode.encode(body).length>maxBytes||await digest(body)!==sourceDigest)throw failure(400);
  rules=[{id:"approved-baseline",title:"Original approved constitution",body,required:true,enabled:true}];
 }else{
  if(!current)throw failure(409);
  rules=current.rules.map(r=>({...r}));
  if(operation==="restore"){
   if(form.get("confirm")!=="yes")throw failure(400);
   const baseline=await snapshot(env,1);if(!baseline)throw failure(503);
   rules=baseline.rules;
  }else if(operation==="add"||operation==="edit"){
   const title=(form.get("title")||"").trim(),body=(form.get("body")||"").trim();
   if(!title||title.length>140||!body||encode.encode(body).length>16*1024)throw failure(400);
   if(operation==="add")rules.push({id:crypto.randomUUID(),title,body,required:false,enabled:true});
   else{const found=rules.find(r=>r.id===form.get("id"));if(!found||found.required)throw failure(403);Object.assign(found,{title,body});}
  }else if(operation==="toggle"){
   const found=rules.find(r=>r.id===form.get("id")),enabled=form.get("enabled");
   if(!found||found.required||!["on","off"].includes(enabled||""))throw failure(403);
   found.enabled=enabled==="on";
  }else throw failure(400);
 }
 const t=tenant(env),revision=expected+1,box=await seal(env,t,revision,sourceDigest,rules);
 // One conditional INSERT is the CAS, history append and immutable audit.
 // Revalidate owner state and password credential version at write time.
 const saved=await env.DB.prepare(`INSERT INTO ai_constitution_revisions(tenant_id,revision,actor_staff_id,operation,source_digest,ciphertext,iv)
 SELECT ?,?,?,?,?,?,? WHERE COALESCE((SELECT MAX(revision) FROM ai_constitution_revisions WHERE tenant_id=?),0)=?
 AND EXISTS(SELECT 1 FROM staff s JOIN staff_auth a ON a.staff_id=s.id LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id
 WHERE s.id=? AND s.role='super_admin' AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1 AND a.password_hash=?
 AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes e WHERE e.staff_id=s.id)
 AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes b WHERE b.staff_id=s.id)
 AND NOT EXISTS(SELECT 1 FROM staff_direct_pop_scopes p WHERE p.staff_id=s.id))`).bind(t,revision,actor.staffId,operation,sourceDigest,box.ciphertext,box.iv,t,expected,actor.staffId,pw).run();
 if(saved.meta.changes!==1)throw failure(409);
 const verified=await snapshot(env,revision);
 if(!verified||JSON.stringify(verified.rules)!==JSON.stringify(rules))throw failure(503);
 return {success:true as const,revision,sourceDigest,importVerified:operation==="import"};
}
function equal(a:string,b:string){let diff=a.length^b.length;for(let i=0;i<64;i++)diff|=(a.charCodeAt(i)||0)^(b.charCodeAt(i)||0);return diff===0;}
export async function activeRules(env:ConstitutionEnv,request:Request){
 if(request.method!=="GET")throw failure(405);
 tenant(env);
 const hash=env.MASTER_RULES_TOKEN_SHA256||"",expiry=Date.parse(env.MASTER_RULES_TOKEN_EXPIRES_AT||"");
 if(!/^[a-f0-9]{64}$/i.test(hash)||!Number.isFinite(expiry)||expiry<=Date.now())throw failure(503);
 const raw=request.headers.get("Authorization")?.match(/^Bearer ([A-Za-z0-9_-]{43,128})$/)?.[1];
 if(!raw||!equal(await digest(raw),hash.toLowerCase()))throw failure(401);
 const current=await snapshot(env);if(!current)throw failure(503);
 return {revision:current.revision,sourceDigest:current.sourceDigest,rules:current.rules.filter(r=>r.enabled).map(({id,title,body,required})=>({id,title,body,required}))};
}
