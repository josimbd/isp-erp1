import { authority, isLicenseAuthority, normalizeLicenseDomain, readLicenseJSON, type LicenseEnv } from "./commercial-license-config.server";
import { manageLicenses } from "./commercial-license-registry.server";
import { checkProof, denial, issueLicense, keyFormat, limited, reply, vault, type SavedLicense } from "./commercial-license-token.server";
import { lockedPage } from "./commercial-license-screen.server";
import { rememberLicenseScope } from "./commercial-license-scope.server";

// Boot with an empty trust set, even when a database snapshot contains an
// unexpired license. The first request must reach the configured authority.
// Retain only public keys actually confirmed over TLS in this isolate.
const enrolled = new Map<string,string>();
const storageKey = "security.commercial_license.v1";
// A hosted ISP's standing is checked in the central register before its request
// arrives (isp-db/tenant.ts), which is the only place that sets this.
const hosted = (env:LicenseEnv) => !!(env as {JOSLINK_HOSTED_TENANT?:string}).JOSLINK_HOSTED_TENANT;
const offline = () => reply({success:false,error:"License verification unavailable."},503);
const locked = () => {
  const response = denial();
  response.headers.set("X-ERP-License","locked");
  return response;
};
function installation(env:LicenseEnv,request?:Request) {
  const configured=env.ERP_INSTALL_ORIGIN || env.STAFF_WEBAUTHN_ORIGIN;
  if(!configured || configured===authority || env.MASTER_INSTALLATION==="true") return null;
  const url=new URL(configured);
  if (url.origin!==configured || url.protocol!=="https:" || url.port || !normalizeLicenseDomain(url.hostname) ||
      (request && new URL(request.url).origin!==configured)) return null;
  return url;
}

// A single fixed HTTPS destination, no forwarding of cookies, Referer, Host,
// authorization or other browser headers. Each response must bind the nonce.
async function verifyRemote(env:LicenseEnv,url:URL,licenseKey:string,knownPin?:string):Promise<SavedLicense|null> {
  const nonce=crypto.randomUUID();
  const res=await fetch(authority+"/api/license/verify", {
    method:"POST",redirect:"manual",cache:"no-store",credentials:"omit",
    headers:{"Content-Type":"application/json","Accept":"application/json"},
    body:JSON.stringify({domain:url.hostname,licenseKey,nonce}),signal:AbortSignal.timeout(5000)
  });
  if(res.status===403) return null;
  if(res.status!==200 || res.redirected) throw Error("Authority unavailable");
  const data=await readLicenseJSON(res);
  if(data.success!==true || typeof data.token!=="string" || typeof data.publicKey!=="string" ||
     typeof data.signature!=="string") throw Error("Invalid authority response");
  const proof={token:data.token,signature:data.signature,publicKey:data.publicKey};
  // Optionally pre-pin out of band. Otherwise enroll the public key only over
  // the fixed HTTPS connection, and pin it for all subsequent renewals.
  const pin=env.LICENSE_VERIFY_PUBLIC_KEY ?? knownPin ?? proof.publicKey;
  const {scope}=await checkProof(proof,url.origin,licenseKey,pin,nonce);
  // A licence issued for one tenant never unlocks another tenant's data on the same domain.
  if(scope.tenantId && env.PAYMENT_POLICY_TENANT_ID && scope.tenantId!==env.PAYMENT_POLICY_TENANT_ID) return null;
  rememberLicenseScope(url.origin,scope);
  if (enrolled.size>=128) enrolled.delete(enrolled.keys().next().value!);
  enrolled.set(url.origin,pin);
  return {licenseKey,pin,proof,retryAt:0};
}
async function current(env:LicenseEnv) {
  const row=await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(storageKey).first<{value:string}>();
  return row?.value ?? null;
}
async function commit(env:LicenseEnv,before:string|null,after:string) {
  // A stale background reply cannot undo a suspension or replace a newly
  // activated key. No writes are made for invalid activation attempts.
  const result=before===null
    ? await env.DB.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)").bind(storageKey,after).run()
    : await env.DB.prepare("UPDATE settings SET value=?,updated_at=CURRENT_TIMESTAMP WHERE key=? AND value=?")
      .bind(after,storageKey,before).run();
  return result.meta.changes===1;
}
async function activate(env:LicenseEnv,request:Request,url:URL) {
  if(request.method!=="POST" || new URL(request.url).search) return reply({success:false},405);
  if(request.headers.get("Origin")!==url.origin || request.headers.get("Sec-Fetch-Site") && request.headers.get("Sec-Fetch-Site")!=="same-origin") return denial();
  if(limited(request,"activate")) return reply({success:false},429);
  const data=await readLicenseJSON(request,512).catch(()=>null);
  if(!data || typeof data.licenseKey!=="string" || !keyFormat.test(data.licenseKey) || Object.keys(data).length!==1) return denial();
  const box=await vault(env,url.origin);
  const before=await current(env);
  const granted=await verifyRemote(env,url,data.licenseKey);
  if(!granted) return denial();
  if(!await commit(env,before,await box.seal(granted))) return reply({success:false},409);
  return reply({success:true});
}

async function inspect(env:LicenseEnv,url:URL,saved:SavedLicense) {
  if (!saved.proof || enrolled.get(url.origin)!==saved.pin) return null;
  const valid=await checkProof(saved.proof,url.origin,saved.licenseKey,env.LICENSE_VERIFY_PUBLIC_KEY??saved.pin).catch(()=>null);
  if(valid) rememberLicenseScope(url.origin,valid.scope);
  return valid;
}
async function licensed(env:LicenseEnv,url:URL,refresh:boolean,ctx?:ExecutionContext) {
  const before=await current(env);
  if(!before) return false;
  const box=await vault(env,url.origin);
  const saved=await box.open(before);
  const previous=await inspect(env,url,saved);
  const age=previous ? Date.now()-previous.issued : Infinity;
  if(!previous && saved.retryAt>Date.now()) return false;
  if(!refresh && previous && age<30000) return true;
  async function renew() {
    let active:SavedLicense|null;
    try { active=await verifyRemote(env,url,saved.licenseKey,saved.pin); }
    catch {
      // Only a still-signed, unexpired lease may bridge a transient outage.
      // Sensitive writes and scheduled jobs require a live authorization.
      return !refresh && !!previous && Date.now()<previous.expires;
    }
    const next=active ?? {...saved,proof:null,retryAt:Date.now()+30000};
    const written=await commit(env,before,await box.seal(next));
    if(written) return !!active;
    const winner=await current(env);
    if(!winner) return false;
    const other=await box.open(winner);
    if(!active && other.licenseKey===saved.licenseKey) {
      await commit(env,winner,await box.seal(next));
      return false;
    }
    return !!active && other.licenseKey===saved.licenseKey && !!await inspect(env,url,other);
  }
  if (!refresh && previous && age<45000 && ctx?.waitUntil) {
    ctx.waitUntil(renew().catch(()=>false));
    return true;
  }
  return renew();
}

// Independent server-side enforcement at protected transaction entry points.
// A UI change or a fabricated client token cannot authorize a transaction.
export async function requireLicensedAction(env:LicenseEnv,request?:Request):Promise<Response|null> {
  if(isLicenseAuthority(env,request)||hosted(env)) return null;
  try {
    const url=installation(env,request);
    return url && await licensed(env,url,true) ? null : locked();
  } catch { return locked(); }
}

function blocked(request?:Request) {
  if(!request) return locked();
  const path=new URL(request.url).pathname;
  if (path==="/api" || path.startsWith("/api/") || !["GET","HEAD"].includes(request.method)) return locked();
  if(path.endsWith(".data")) return new Response(null,{status:204,headers:{
    "X-ERP-License":"locked","X-Remix-Redirect":"/license/activate","X-Remix-Status":"302",
    "X-Remix-Reload-Document":"true","Cache-Control":"no-store"
  }});
  return lockedPage(request);
}

// Applies to every request, including React Router data, anonymous routes,
// agents, payment callbacks and scheduled jobs, before any business work.
export async function commercialGate(env:LicenseEnv,request?:Request,ctx?:ExecutionContext):Promise<Response|null> {
  const path=request ? new URL(request.url).pathname : "";
  if(hosted(env)) return path==="/api/license/status" ? reply({active:true}) : null;
  if(isLicenseAuthority(env,request)) {
    if(!request) return null;
    try {
      if(path==="/api/license/verify") return await issueLicense(env,request);
      if(path==="/api/license/manage") return await manageLicenses(env,request);
      if(path==="/api/license/status") return reply({active:true});
      if(path==="/api/license/activate") return reply({success:false},404);
      if(path==="/license/activate") return Response.redirect(authority+"/",302);
      return null;
    } catch { return offline(); }
  }
  try {
    const url=installation(env,request);
    if(!url) return blocked(request);
    if(request && path==="/api/license/activate") return await activate(env,request,url);
    if(!await licensed(env,url,!request,ctx)) return blocked(request);
    if(path==="/api/license/status") return reply({active:true});
    if(path.startsWith("/api/license/")) return reply({success:false},404);
    if(path==="/license/activate") return Response.redirect(url.origin+"/",302);
    return null;
  } catch {
    return path==="/api/license/activate" ? offline() : blocked(request);
  }
}
