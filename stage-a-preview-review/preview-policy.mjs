// Review-only Stage A boundary. Never publish on primary ERP Worker.
const removedReads = new Set(["/api/change-package", "/api/olt-pons", "/api/olt-port-db", "/api/orders-history", "/api/orders", "/api/package-history", "/api/profile", "/api/zones"]);
const pages = new Set(["/", "/login", "/license/activate", "/staff-permissions", "/my-profile", "/customers", "/billing/list"]);
const reads = new Set(["/_root.data", "/__manifest", "/api/license/status", "/api/portal/login", "/api/mobile/session", "/api/hrm/staff-account", "/api/hrm/staff-permissions", "/api/hrm/staff-activity", "/api/hrm/staff-lifecycle", "/api/roles/permissions", "/api/staff/roles", "/api/ui-settings/roles", ...removedReads]);
const loginPaths = new Set(["/api/login", "/api/portal/login", "/api/mobile/unified-login"]);
const normalKey = k => typeof k === "string" && /^[a-z][a-z0-9_.-]{0,100}$/.test(k);
const isObject = x => !!x && typeof x === "object" && !Array.isArray(x);
const only = (obj, fields) => Object.keys(obj).every(k => fields.includes(k));
const equalHost = (request, settings) => new URL(request.url).origin === settings.origin;
const denied = (status=403) => new Response("Stage A synthetic preview — operation unavailable",{status,headers:{"Cache-Control":"private, no-store"}});
const hexAuth = k => /^(?:auth:|staff[-_:]?login|login:|session:)/i.test(String(k));
export function emptyPreviewCache(){const noStorage = async()=>{throw Error("Preview external storage disabled")};return Object.freeze({get:async k=>{if(hexAuth(k))throw Error("Preview requires D1 authority; auth KV forbidden");return null},getWithMetadata:async k=>{if(hexAuth(k))throw Error("Preview auth KV forbidden");return {value:null,metadata:null}},put:noStorage,delete:noStorage,list:noStorage});}
async function jsonBody(request){
 if(request.headers.get("Content-Type")?.split(";")[0].toLowerCase()!=="application/json")return null;
 const declared=request.headers.get("content-length");if(declared&&Number(declared)>8192)return null;
 const reader=request.clone().body?.getReader();if(!reader)return null;let n=0,s="";const decoder=new TextDecoder("utf-8",{fatal:true});
 try{for(;;){const r=await reader.read();if(r.done)break;n+=r.value.length;if(n>8192)return null;s+=decoder.decode(r.value,{stream:true});}const o=JSON.parse(s+decoder.decode());return isObject(o)?o:null;}catch{return null;}finally{void reader.cancel().catch(()=>{});reader.releaseLock();}
}
export async function allowedRequest(request, settings){
 if(!equalHost(request,settings))return false;
 const u=new URL(request.url),path=u.pathname,m=request.method;
 if(path.includes("%")||path.includes("\\")||path.includes("//"))return false;
 if(m==="GET"||m==="HEAD"){
  const page=path.endsWith(".data")?(path==="/_root.data"?"/":path.slice(0,-5)):path;
  if(pages.has(page)||reads.has(path))return true;
  return false; // Static assets served only by Access-protected Worker asset routing.
 }
 if(m!=="POST"||u.search||request.headers.get("Origin")!==settings.origin)return false;
 if(request.headers.get("Sec-Fetch-Site")&&!['same-origin','none'].includes(request.headers.get("Sec-Fetch-Site")))return false;
 if(path==="/api/logout"||path==="/api/session-heartbeat")return true;
 if(path==="/api/change-password"){const d=await jsonBody(request);return !!d&&Object.keys(d).length===0;}
 const d=await jsonBody(request);if(!d)return false;
 if(path==="/api/license/activate")return only(d,["licenseKey"])&&typeof d.licenseKey==="string"&&/^JOS-[A-Za-z0-9_-]{43}$/.test(d.licenseKey);
 if(loginPaths.has(path))return only(d,["identifier","email","password","rememberMe"])&&settings.syntheticEmails.includes(String(d.identifier??d.email??"").toLowerCase())&&typeof d.password==="string"&&d.password.length<=256;
 const target=settings.syntheticStaffIds.includes(Number(d.staff_id));
 if(path==="/api/hrm/staff-account")return target&&only(d,["staff_id","operation","enabled"])&&d.operation==="set_login_enabled"&&typeof d.enabled==="boolean";
 if(path==="/api/hrm/staff-permissions"){
  if(!target)return false;
  if(d.operation==="clear_roles")return only(d,["staff_id","operation"]);
  if(d.operation==="set_module_level")return only(d,["staff_id","operation","module","level"])&&d.module==="customers"&&["inherit","none","read","write","full"].includes(d.level);
  return only(d,["staff_id","permission_key","mode"])&&settings.permissionKeys.includes(d.permission_key)&&["inherit","allow","deny"].includes(d.mode);
 }
 if(path==="/api/roles/permissions"){
  if(d.role_key!==settings.syntheticRoleKey||!only(d,["role_key","permission_key","allowed","changes"]))return false;
  const a=Array.isArray(d.changes)?d.changes:[d];return a.length>0&&a.length<=settings.permissionKeys.length&&a.every(x=>isObject(x)&&normalKey(x.permission_key)&&settings.permissionKeys.includes(x.permission_key)&&typeof x.allowed==="boolean"&&(x===d||only(x,["permission_key","allowed"])));
 }
 return false;
}
function decode(token){if(!/^[A-Za-z0-9_-]+$/.test(token))throw Error("Invalid Access encoding");const raw=atob(token.replaceAll("-","+").replaceAll("_","/")+"=".repeat((4-token.length%4)%4));return Uint8Array.from(raw,c=>c.charCodeAt(0));}
export async function verifyOwnerAccess(request, settings, lookupJwk, now=Date.now()){
 try{
  if(!settings.audience||!settings.ownerEmail||!equalHost(request,settings))return false;
  const jwt=request.headers.get("Cf-Access-Jwt-Assertion")||"";if(jwt.length>10000)return false;
  const [a,b,c,...rest]=jwt.split(".");if(!a||!b||!c||rest.length)return false;
  const dec=new TextDecoder("utf-8",{fatal:true}),h=JSON.parse(dec.decode(decode(a))),v=JSON.parse(dec.decode(decode(b)));
  if(h.alg!=="RS256"||typeof h.kid!=="string"||!h.kid||h.kid.length>200)return false;
  if(v.iss!==settings.issuer||!Array.isArray(v.aud)||!v.aud.includes(settings.audience)||typeof v.email!=="string"||v.email.toLowerCase()!==settings.ownerEmail.toLowerCase()||!Number.isSafeInteger(v.exp)||v.exp*1000<=now||!Number.isSafeInteger(v.iat)||v.iat*1000>now+60000||v.exp-v.iat>3600+120||(v.nbf!==undefined&&(!Number.isSafeInteger(v.nbf)||v.nbf*1000>now+60000)))return false;
  const jwk=await lookupJwk(h.kid);if(!jwk||jwk.kty!=="RSA"||jwk.kid!==h.kid||jwk.alg&&jwk.alg!=="RS256")return false;
  const key=await crypto.subtle.importKey("jwk",jwk,{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["verify"]);
  return crypto.subtle.verify("RSASSA-PKCS1-v1_5",key,decode(c),new TextEncoder().encode(`${a}.${b}`));
 }catch{return false;}
}
export function sanitizedRequest(request){const headers=new Headers(request.headers);for(const k of ["Cf-Access-Jwt-Assertion","Cf-Access-Authenticated-User-Email","CF-Connecting-IP","CF-Connecting-IPv6","X-Forwarded-For","X-Real-IP","CF-IPCountry","User-Agent"])headers.delete(k);const cookie=(headers.get("Cookie")||"").split(";").map(x=>x.trim()).filter(x=>x&&!x.startsWith("CF_Authorization="));if(cookie.length)headers.set("Cookie",cookie.join("; "));else headers.delete("Cookie");return new Request(request,{headers});}
export {denied};

export function isFrozenLicenseRequest(input,init){try{const url=new URL(input instanceof Request?input.url:String(input));const method=String(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();return url.href==="https://erp.jupiterbd.net/api/license/verify"&&method==="POST"&&init?.redirect==="manual"&&init?.credentials==="omit";}catch{return false;}}
export function previewSqlAllowed(sql){return typeof sql==="string"&&!/\b(?:saas_stage_identity|saas_provisioning_fixture_v1|ATTACH|DETACH|DROP|ALTER|VACUUM|CREATE|REINDEX)\b/i.test(sql);}
