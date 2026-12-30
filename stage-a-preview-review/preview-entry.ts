// External review-only wrapper copied into a disposable exact source checkout's workers/.
import {allowedRequest, verifyOwnerAccess, emptyPreviewCache, denied, sanitizedRequest,isFrozenLicenseRequest,previewSqlAllowed} from "./preview-policy.mjs";
const nativeFetch = globalThis.fetch.bind(globalThis);
// Fail closed for any network fetch except the frozen exact license verifier.
// Access key lookup below uses captured native fetch, only exact configured issuer.
globalThis.fetch = (async (input: RequestInfo | URL, init?:RequestInit) => {
 if(!isFrozenLicenseRequest(input,init))throw Error("Preview outbound access denied");
 return nativeFetch(input,init);
}) as typeof fetch;
type StageEnv={DB:D1Database;PREVIEW_ORIGIN:string;PREVIEW_ACCESS_ISSUER:string;PREVIEW_ACCESS_AUDIENCE:string;PREVIEW_OWNER_EMAIL:string;PREVIEW_SOURCE_COMMIT:string;PREVIEW_SOURCE_TREE:string;ERP_INSTALL_ORIGIN:string;STAFF_WEBAUTHN_ORIGIN:string;STAFF_SESSION_D1_MODE:string;PAYMENT_POLICY_MODE:string;LICENSE_STORAGE_SECRET?:string;[k:string]:unknown};
let keys:JsonWebKey[]=[];let expires=0;let lastIssuer="";
async function lookupKey(issuer:string,kid:string){
 if(lastIssuer!==issuer||Date.now()>=expires||!keys.some((x:any)=>x.kid===kid)){
  const response=await nativeFetch(issuer+"/cdn-cgi/access/certs",{redirect:"manual",credentials:"omit",cache:"no-store"});
  if(response.status!==200||response.redirected||Number(response.headers.get("Content-Length"))>65536)return null;
  const text=await response.text();if(text.length>65536)return null;const data=JSON.parse(text);
  if(!Array.isArray(data.keys)||data.keys.length>32)return null;
  keys=data.keys;expires=Date.now()+300000;lastIssuer=issuer;
 }
 return keys.find((j:any)=>j.kid===kid)||null;
}
const identities={syntheticEmails:["preview-admin@example.invalid","preview-staff@example.invalid","preview-peer@example.invalid"],syntheticStaffIds:[31002,31003],syntheticRoleKey:"preview_reader",permissionKeys:["customers.view","customers.update","dashboard.view"]};
export default {async fetch(request:Request,env:StageEnv,ctx:ExecutionContext){
 const origin=env.PREVIEW_ORIGIN,issuer=env.PREVIEW_ACCESS_ISSUER;
 if(!origin||!/^https:\/\/stage-jupiterbd-pr30-review\.josimbd\.workers\.dev$/.test(origin)||issuer!=="https://jupiterbd.cloudflareaccess.com"||env.ERP_INSTALL_ORIGIN!==origin||env.STAFF_WEBAUTHN_ORIGIN!==origin||env.STAFF_SESSION_D1_MODE!=="authoritative"||env.PAYMENT_POLICY_MODE!=="owner_standalone"||!/^([a-f0-9]{40})$/.test(env.PREVIEW_SOURCE_COMMIT)||!/^([a-f0-9]{40})$/.test(env.PREVIEW_SOURCE_TREE)||env.MASTER_INSTALLATION||env.PAYMENT_POLICY_DB||!env.DB||!env.LICENSE_STORAGE_SECRET)return denied(503);
 // Explicit environment allowlist: never pass extra bindings or production keys.
 const preserveStage = (sql:string)=>{if(!previewSqlAllowed(sql))throw Error("Preview schema and pre-existing fixture objects are protected");return env.DB.prepare(sql);};
 const isolatedDB={prepare:preserveStage,batch:(statements:D1PreparedStatement[])=>env.DB.batch(statements),exec:()=>{throw Error("Preview SQL exec disabled")}};
 const nativeEnv={DB:isolatedDB,CACHE:emptyPreviewCache(),ERP_INSTALL_ORIGIN:origin,STAFF_WEBAUTHN_ORIGIN:origin,STAFF_SESSION_D1_MODE:"authoritative",PAYMENT_POLICY_MODE:"owner_standalone",LICENSE_STORAGE_SECRET:env.LICENSE_STORAGE_SECRET,...(typeof env.LICENSE_VERIFY_PUBLIC_KEY==="string"?{LICENSE_VERIFY_PUBLIC_KEY:env.LICENSE_VERIFY_PUBLIC_KEY}:{})};
 const settings={origin,issuer,audience:env.PREVIEW_ACCESS_AUDIENCE,ownerEmail:env.PREVIEW_OWNER_EMAIL,...identities};
 if(!await verifyOwnerAccess(request,settings,(kid:string)=>lookupKey(issuer,kid)))return denied(401);
 if(!await allowedRequest(request,settings))return denied();
 const nativeWorker=await import("./app");
 const response=await nativeWorker.default.fetch(sanitizedRequest(request),nativeEnv as any,ctx);
 const h=new Headers(response.headers);h.set("Cache-Control","private, no-store");h.set("X-Jupiter-Preview-Scope","synthetic-stage-a");h.set("X-Jupiter-Preview-Source-Commit",env.PREVIEW_SOURCE_COMMIT);h.set("X-Jupiter-Preview-Source-Tree",env.PREVIEW_SOURCE_TREE);
 return new Response(response.body,{status:response.status,statusText:response.statusText,headers:h});
}}; // No scheduled handler, no services, KV or R2 binding.
