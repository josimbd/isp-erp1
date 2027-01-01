import { authority, normalizeLicenseDomain, readLicenseJSON, signingReady, type LicenseEnv } from "./commercial-license-config.server";
import { hashLicenseKey, readLicense } from "./commercial-license-registry.server";
import { licenseClaim, readLicenseClaim } from "./commercial-license-scope.server";
import { safeSecretEqual } from "./auth.server";

const encoder = new TextEncoder();
const bytes = (s:string) => encoder.encode(s);
function encode(input:ArrayBuffer | Uint8Array) {
  return btoa(String.fromCharCode(...new Uint8Array(input))).replaceAll("+","-").replaceAll("/","_").replace(/=+$/, "");
}
function decode(value:string) {
  if (!/^[\w-]+$/.test(value) || value.length > 6000) throw Error("Invalid encoding");
  const data = Uint8Array.from(atob(value.replaceAll("-","+").replaceAll("_","/")), c => c.charCodeAt(0));
  if (encode(data) !== value) throw Error("Noncanonical encoding");
  return data;
}
export const keyFormat = /^JOS-[a-zA-Z0-9_-]{43}$/;
export const stringJSON = (data:unknown) => encode(bytes(JSON.stringify(data)));
const header = stringJSON({alg:"HS256",typ:"JWT"});
const ttl = 90;
export type Proof = { token:string; publicKey:string; signature:string };
export const reply = (body:object,status=200) => Response.json(body, { status, headers:{
  "Cache-Control":"private, no-store", "X-Content-Type-Options":"nosniff", "Referrer-Policy":"no-referrer"
}});
export const denial = () => reply({success:false,error:"License not active."},403);

async function derive(secret:string, purpose:string) {
  const key = await crypto.subtle.importKey("raw",bytes(secret),"HKDF",false,["deriveBits"]);
  return crypto.subtle.deriveBits({name:"HKDF",hash:"SHA-256",salt:bytes("JOS-ERP-LICENSE/v1"),info:bytes(purpose)},key,256);
}

// Customers never receive a symmetric signing key. An Ed25519 signature of
// the exact HS256 JWT allows offline validation between HTTPS checks.
async function countersign(secret:string, token:string) {
  const seed = await derive(secret, "issuer/Ed25519");
  const pkcs8 = new Uint8Array(48);
  pkcs8.set([48,46,2,1,0,48,5,6,3,43,101,112,4,34,4,32]);
  pkcs8.set(new Uint8Array(seed),16);
  const key = await crypto.subtle.importKey("pkcs8",pkcs8,"Ed25519",true,["sign"]);
  const publicKey = (await crypto.subtle.exportKey("jwk",key)).x;
  if (!publicKey) throw Error("Missing verification key");
  const signature = encode(await crypto.subtle.sign("Ed25519",key,bytes("JOS-ERP/v1\n"+token)));
  return {token, publicKey, signature};
}

// Bound isolate memory, with no D1 writes for unauthenticated failures.
// Do not accept a forwarded address as a caller-selected quota namespace.
const attempts = new Map<string,{used:number;reset:number}>();
export function limited(request:Request,kind:"verify"|"activate") {
  const now=Date.now(), id=kind+":"+(request.headers.get("CF-Connecting-IP")||"unknown");
  let entry=attempts.get(id);
  if(!entry||now>=entry.reset) {
    if(attempts.size>=2048) attempts.delete(attempts.keys().next().value!);
    entry={used:0,reset:now+60000};attempts.set(id,entry);
  }
  return ++entry.used > (kind==="verify"?240:12);
}

// Invoked exclusively on the exact authority after its Worker origin check.
export async function issueLicense(env:LicenseEnv,request:Request) {
  if(request.method!=="POST" || new URL(request.url).search) return reply({success:false},405);
  if(!signingReady(env)) return reply({success:false},503);
  if(limited(request,"verify")) return reply({success:false},429);
  const input=await readLicenseJSON(request,1024).catch(()=>null);
  const domain=normalizeLicenseDomain(input?.domain), licenseKey=input?.licenseKey;
  const nonce=input?.nonce ?? crypto.randomUUID();
  if (!domain||typeof licenseKey!=="string"||!keyFormat.test(licenseKey)||
      typeof nonce!=="string"||!/^[a-zA-Z0-9_-]{16,64}$/.test(nonce)) return denial();
  const [record,digest]=await Promise.all([readLicense(env,domain),hashLicenseKey(licenseKey)]);
  const iat=Math.floor(Date.now()/1000);
  if(!safeSecretEqual(record?.keyHash||"0".repeat(64),digest) || !record ||
     record.status!=="active" || !(record.expiresAt > iat*1000)) return denial();

  const exp = Math.min(iat + ttl, Math.floor(record.expiresAt/1000));
  const claims = stringJSON({version:1,iss:authority,aud:"https://"+domain,sub:digest,iat,exp,nonce,license:licenseClaim(record.scope)});
  const message = header+"."+claims;
  const key = await crypto.subtle.importKey("raw",bytes(env.LICENSE_SIGNING_SECRET!),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const mac = encode(await crypto.subtle.sign("HMAC",key,bytes(message)));
  const proof = await countersign(env.LICENSE_SIGNING_SECRET!,message+"."+mac);
  return reply({success:true,...proof,expiresAt:exp*1000});
}

export async function checkProof(proof:Proof,origin:string,licenseKey:string,pin:string,nonce?:string) {
  if(!pin || proof.publicKey!==pin || pin.length!==43 || typeof proof.signature!=="string" ||
     typeof proof.token!=="string" || proof.token.length>2048) throw Error("Invalid proof");
  const [h,p,s,...rest]=proof.token.split(".");
  if(h!==header || rest.length || !p || !s || decode(s).length!==32) throw Error("Invalid token");
  const key=await crypto.subtle.importKey("raw",decode(pin),"Ed25519",false,["verify"]);
  if(!await crypto.subtle.verify("Ed25519",key,decode(proof.signature),bytes("JOS-ERP/v1\n"+proof.token))) throw Error("Invalid signature");
  const c=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(decode(p)));
  const now=Math.floor(Date.now()/1000);
  if (c.version!==1 || c.iss!==authority || c.aud!==origin || c.sub!==await hashLicenseKey(licenseKey) ||
      !Number.isSafeInteger(c.iat) || !Number.isSafeInteger(c.exp) || c.exp<=c.iat || c.exp-c.iat>ttl ||
      c.iat>now+5 || now>=c.exp || (nonce!==undefined && c.nonce!==nonce)) throw Error("Unusable license");
  return {issued:c.iat*1000 as number, expires:c.exp*1000 as number, scope:readLicenseClaim(c.license)};
}

// The D1 customer installation stores an authenticated envelope, never a
// plaintext key. Derivation separates license storage from existing NID data.
export type SavedLicense = { licenseKey:string; pin:string; proof:Proof|null; retryAt:number };
export async function vault(env:LicenseEnv,origin:string) {
  const secret=env.LICENSE_STORAGE_SECRET ?? env.NID_ENCRYPTION_KEY;
  if(typeof secret!=="string"||secret.length<32) throw Error("Missing storage key");
  const key=await crypto.subtle.importKey("raw",await derive(secret,"installation/AES-GCM/"+origin),"AES-GCM",false,["encrypt","decrypt"]);
  const additionalData=bytes(JSON.stringify([authority,origin,env.PAYMENT_POLICY_TENANT_ID||""]));
  return {
    async seal(value:SavedLicense) {
      const iv=crypto.getRandomValues(new Uint8Array(12));
      return encode(iv)+"."+encode(await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData},key,bytes(JSON.stringify(value))));
    },
    async open(value:string):Promise<SavedLicense> {
      const [iv,box,...tail]=value.split(".");
      if (tail.length || !box || iv.length!==16) throw Error("Invalid envelope");
      const opened=await crypto.subtle.decrypt({name:"AES-GCM",iv:decode(iv),additionalData},key,decode(box));
      const record=JSON.parse(new TextDecoder().decode(opened));
      if (typeof record.licenseKey!=="string" || !keyFormat.test(record.licenseKey) ||
          typeof record.pin!=="string" || record.pin.length!==43 || !Number.isSafeInteger(record.retryAt)) throw Error("Invalid cache");
      return record;
    }
  };
}
