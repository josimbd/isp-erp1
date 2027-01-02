import {parseProviderObject,ProviderJsonError,malformedResponsePreview} from "./payment-provider-transport.server.ts";
import type {PaymentPolicyEnv} from "./payment-tenant-policy.server";
export type V2Env=PaymentPolicyEnv & {
 BKASH_V2_ENVIRONMENT?:string; BKASH_V2_ENABLED?:string; BKASH_V2_BASE_URL?:string;
 BKASH_V2_APP_KEY?:string; BKASH_V2_APP_SECRET?:string; BKASH_V2_USERNAME?:string; BKASH_V2_PASSWORD?:string;
 BKASH_V2_TOKEN_ENCRYPTION_KEY?:string; BKASH_V2_API_HOST?:string; BKASH_V2_CHECKOUT_HOSTS?:string;
 BKASH_V2_CALLBACK_ORIGIN?:string; BKASH_V2_AUTH_STYLE?:string; BKASH_V2_LIVE_APPROVED?:string;
 BKASH_V2_CREDENTIAL_UPDATED_AT_MS?:number; BKASH_V2_MERCHANT_ACCOUNT_ID?:string; BKASH_V2_EVIDENCE?:string; BKASH_V2_QUERY_PATH?:string;
};
export type Mode="sandbox"|"live";
export const V2_PROVIDER="BKASH_TOKENIZED_CHECKOUT";
export class V2Error extends Error {
 constructor(public readonly code:string, public readonly status=400,public readonly detail?:{externalCode:string;errorMessageEn:string}){super(code);}
}
export const one=<T>(e:V2Env,sql:string,...v:unknown[])=>e.DB.prepare(sql).bind(...v).first<T>();
export const run=(e:V2Env,sql:string,...v:unknown[])=>e.DB.prepare(sql).bind(...v).run();
export const all=async<T>(e:V2Env,sql:string,...v:unknown[])=> (await e.DB.prepare(sql).bind(...v).all<T>()).results;
export const clock=()=>Date.now();
const encoder=new TextEncoder();
const dec=new TextDecoder();
const hex=(bytes:ArrayBuffer)=>Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,"0")).join("");
export const digest=(s:string)=>crypto.subtle.digest("SHA-256",encoder.encode(s)).then(hex);
const b64=(v:ArrayBuffer|Uint8Array)=>btoa(String.fromCharCode(...new Uint8Array(v)));
const bytes=(s:string)=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
function required(v:string|undefined){if(!v?.trim())throw new V2Error("V2_NOT_CONFIGURED",503);return v;}
function url(v:string|undefined){try{const u=new URL(required(v));if(u.protocol!=="https:"||u.username||u.password||u.port||u.hash||u.search)throw Error();return u;}catch{throw new V2Error("INVALID_HTTPS_CONFIG",503);}}
export function cfg(e:V2Env){
 const mode=e.BKASH_V2_ENVIRONMENT;
 if(mode!=="sandbox"&&mode!=="live")throw new V2Error("V2_MODE_NOT_CONFIGURED",503);
 if(e.BKASH_V2_ENABLED!=="true")throw new V2Error("V2_DISABLED",503);
 if(mode==="live"&&e.BKASH_V2_EVIDENCE==="true")throw new V2Error("LIVE_SANDBOX_EVIDENCE_MISMATCH",403);
 const base=url(e.BKASH_V2_BASE_URL);
 if(base.hostname!==required(e.BKASH_V2_API_HOST)||(mode==="sandbox")!==base.hostname.includes("sandbox"))throw new V2Error("V2_API_HOST_MISMATCH",503);
 if(base.pathname.replace(/\/$/,"")==="/v2")base.pathname="/v2/tokenized-checkout";
 if(base.pathname.replace(/\/$/,"")!=="/v2/tokenized-checkout")throw new V2Error("V2_API_PATH_REQUIRED",503);
 const origin=url(e.BKASH_V2_CALLBACK_ORIGIN);if(origin.pathname!=="/")throw new V2Error("CALLBACK_ORIGIN_INVALID",503);
 const appKey=required(e.BKASH_V2_APP_KEY),appSecret=required(e.BKASH_V2_APP_SECRET),username=required(e.BKASH_V2_USERNAME),password=required(e.BKASH_V2_PASSWORD);
 if(!/^[a-f0-9]{64}$/i.test(required(e.BKASH_V2_TOKEN_ENCRYPTION_KEY)))throw new V2Error("TOKEN_KEY_INVALID",503);
 if(!["raw","bearer"].includes(e.BKASH_V2_AUTH_STYLE||""))throw new V2Error("AUTH_STYLE_REQUIRED",503);
 return {mode:mode as Mode,base:base.href.replace(/\/$/,""),origin:origin.origin,appKey,appSecret,username,password,checkoutHosts:required(e.BKASH_V2_CHECKOUT_HOSTS).split(",").map(x=>x.trim())};
}
export function minor(v:unknown):number{
 if(typeof v==="number"&&Number.isFinite(v))v=String(v);
 if(typeof v!=="string"||!/^\d{1,10}(?:\.\d{1,2})?$/.test(v))throw new V2Error("INVALID_AMOUNT");
 const [a,b=""]=v.split("."),n=Number(a)*100+Number(b.padEnd(2,"0"));
 if(!Number.isSafeInteger(n)||n<0||n>10000000000)throw new V2Error("INVALID_AMOUNT");return n;
}
export function money(n:number){if(!Number.isSafeInteger(n)||n<0)throw new V2Error("INVALID_AMOUNT");return (Math.floor(n/100))+"."+String(n%100).padStart(2,"0");}
export function ident(v:unknown){if(typeof v!=="string"||! /^[a-zA-Z0-9_.:/-]{1,128}$/.test(v))throw new V2Error("INVALID_IDENTIFIER");return v;}
export function providerOK(o:Record<string,unknown>){return (!o.statusCode||String(o.statusCode)==="0000")&&(!o.externalCode||String(o.externalCode)==="0000")&&!o.errorCode;}
export function providerError(e:V2Env,o:Record<string,unknown>){
 let message=String(o.errorMessageEn??o.statusMessage??"Gateway result not confirmed").slice(0,240).replace(/[<>\r\n]/g," ").replace(/\b01\d{9}\b/g,"[REDACTED]");
 for(const v of [e.BKASH_V2_APP_KEY,e.BKASH_V2_APP_SECRET,e.BKASH_V2_USERNAME,e.BKASH_V2_PASSWORD,e.BKASH_V2_TOKEN_ENCRYPTION_KEY])if(v)message=message.split(v).join("[REDACTED]");
 const raw=String(o.externalCode??o.statusCode??o.errorCode??"UNKNOWN").slice(0,40);
 return {externalCode:/^[a-zA-Z0-9_-]+$/.test(raw)?raw:"UNKNOWN",errorMessageEn:message};
}
/** bKash's own words on a rejection, safe to keep: one short line, no phone
 * numbers and no long token-like strings. Credentials are already replaced by
 * providerError. */
export function providerNote(message:unknown){
 if(typeof message!=="string")return null;
 const text=message.replace(/[^\x20-\x7e]/g," ").replace(/\b01\d{9}\b/g,"[REDACTED]").replace(/[A-Za-z0-9._~+/=-]{24,}/g,"[REDACTED]").replace(/\s+/g," ").trim().slice(0,160);
 return text&&text!=="Gateway result not confirmed"?text:null;
}
const safeKeys=["mode","paymentId","paymentID","trxId","trxID","originalTrxId","originalTrxAmount","refundTrxId","amount","refundAmount","currency","intent","merchantInvoiceNumber","merchantInvoice","transactionStatus","refundTransactionStatus","maxRefundableAmount","statusCode","externalCode","expires_in","token_type","paymentCreateTime","paymentExecuteTime","completedTime","verificationStatus","creditedAmount","couponAmount"];
export function sanitized(o:Record<string,unknown>,depth=0):Record<string,unknown>{
 const out:Record<string,unknown>={};
 for(const k of safeKeys){const v=o[k];if((typeof v==="string"||typeof v==="number")&&String(v).length<=255)out[k]=v;}
 for(const k of ["app_key","app_secret","id_token","refresh_token","payerReference","payerAccount","organizationAccount","callbackURL","successCallbackURL","failureCallbackURL","cancelledCallbackURL","bKashURL","bkashURL","signature","username","password","reason","sku"])if(k in o)out[k]="[REDACTED]";
 if(depth===0&&Array.isArray(o.refundTransactions))out.refundTransactions=o.refundTransactions.slice(0,10).filter(x=>x&&typeof x==="object").map(x=>sanitized(x,1));
 return out;
}
const paths={grant:"auth/grant-token",refresh:"auth/refresh-token",create:"payment/create",execute:"payment/execute",query:"query/payment",search:"general/search-transaction",refund:"refund/payment/transaction",refundStatus:"refund/payment/status"} as const;
type Operation=keyof typeof paths;
function parseGatewayResponse(raw:string,allowSandboxTokenUnfold:boolean):{data:Record<string,unknown>;normalized:boolean;escapedControls:boolean}{
 let normalized=false;
 let parsed:ReturnType<typeof parseProviderObject>;
 try{parsed=parseProviderObject(raw);}catch(error){throw new V2Error(error instanceof ProviderJsonError&&error.message==="INVALID_GATEWAY_RESPONSE"?"INVALID_GATEWAY_RESPONSE":"V2_INVALID_GATEWAY_JSON",502);}
 const {data,escapedControls}=parsed;
 if(allowSandboxTokenUnfold){
  for(const k of ["id_token","refresh_token"] as const){
   const value=data[k];if(typeof value!=="string"||!/[\r\n\t]/.test(value))continue;
   // Only Sandbox auth bearer tokens may have formatting folds removed;
   // require explicit provider success and a safe, nonempty token grammar.
   const token=value.replace(/[\r\n\t ]/g,"");
   if(!token||!/^[A-Za-z0-9._~+/\-]+=*$/.test(token))throw new V2Error("V2_INVALID_TOKEN_FORMAT",502);
   data[k]=token;normalized=true;
  }
  if(normalized&&(!providerOK(data)||String(data.statusCode??data.externalCode??"")!=="0000"))throw new V2Error("V2_INVALID_GATEWAY_JSON",502);
 }
 return {data,normalized,escapedControls};
}
const usableToken=(value:unknown):value is string=>typeof value==="string"&&/^[\x21-\x7e]+$/.test(value);
export async function postV2(e:V2Env,tenant:string,op:Operation,payload:Record<string,unknown>,headers:Record<string,string>,info?:{status:number|null}){
 const c=cfg(e),start=clock(),controller=new AbortController(),timer=setTimeout(()=>controller.abort(),30000);
 let status:number|null=null,evidence:Record<string,unknown>={outcome:"NO_VALID_RESPONSE"};
 const path=op==="query"&&c.mode==="sandbox"&&e.BKASH_V2_QUERY_PATH==="payment/status"?"payment/status":paths[op];
 try{
  const request:RequestInit={method:"POST",headers:{Accept:"application/json","Content-Type":"application/json",...headers},body:JSON.stringify(payload),redirect:"manual",signal:controller.signal};
  // Preserve the direct transport unless the owner explicitly opts in for
  // this environment. Preview-only tests never consult production relay data.
  const relayRow=tenant==="v2-preview-test001"?null:await one<{value:string}>(e,"SELECT value FROM settings WHERE key=?","payment-relay:profiles:"+tenant).catch(error=>{if(error instanceof Error&&/no such table.*settings/i.test(error.message))return null;throw error;});
  const relayEnabled=relayRow&&JSON.parse(relayRow.value).some((p:{provider:string;environment:string;enabled:boolean})=>p.provider==="bkash"&&p.environment===c.mode&&p.enabled===true);
  // The request-route log is best effort: preview tests never write it, and a
  // missing logger keeps the plain direct connection.
  const direct=tenant==="v2-preview-test001"?fetch:await import("./payment-egress-log.server").then(m=>m.loggedTransport(e,tenant,"bkash",c.mode,{route:"direct"},fetch),()=>fetch);
  const r=relayEnabled?await (await import("./payment-gateway-relay.server")).gatewayRelayFetch(e,tenant,"bkash",c.mode,c.base+"/"+path,request):await direct(c.base+"/"+path,request);
  status=r.status;if(info)info.status=status;if(status>=300&&status<400)throw new V2Error("GATEWAY_REDIRECT_REJECTED",502);
  const raw=await r.text();
  let parsed:ReturnType<typeof parseGatewayResponse>;
  try{parsed=parseGatewayResponse(raw,c.mode==="sandbox"&&(op==="grant"||op==="refresh"));}
  catch(x){if(!(x instanceof V2Error))throw x;const detail={externalCode:x.code,errorMessageEn:"Gateway returned malformed JSON or an invalid token format (HTTP "+status+")."};evidence={...evidence,...detail,...(x.code==="V2_INVALID_GATEWAY_JSON"||x.code==="INVALID_GATEWAY_RESPONSE"?{malformedResponsePreview:malformedResponsePreview(raw)}:{})};throw new V2Error(x.code,502,detail);}
  const d=parsed.data;
  evidence={outcome:r.ok&&providerOK(d)?"PROVIDER_RESPONSE_OK":"PROVIDER_RESPONSE_REJECTED",...sanitized(d),...(parsed.escapedControls?{jsonControlsEscaped:true}:{}),...(parsed.normalized?{responseFormat:"SANDBOX_AUTH_TOKEN_LINEBREAK_NORMALIZED"}:{}),...(!providerOK(d)?providerError(e,d):{})};
  if(!r.ok&&providerOK(d)){const detail={externalCode:"HTTP_"+r.status,errorMessageEn:"Gateway returned HTTP "+r.status};evidence={...evidence,...detail};throw new V2Error("GATEWAY_HTTP_ERROR",502,detail);}
  return d;
 }catch(x){
  if(x instanceof V2Error)throw x;
  const detail=providerError(e,{externalCode:controller.signal.aborted?"V2_TIMEOUT":"V2_TRANSPORT_ERROR",errorMessageEn:x instanceof Error?x.name+": "+x.message:"No valid HTTPS response"});
  evidence={...evidence,...detail};
  throw new V2Error(detail.externalCode,502,detail);
 }finally{
  clearTimeout(timer);
  if(c.mode==="sandbox"&&e.BKASH_V2_EVIDENCE==="true"){
   // Evidence failure must never change the result of a monetary side effect.
   try{await run(e,"INSERT INTO bkash_v2_api_logs(tenant_id,environment,operation,request_json,response_json,http_status,duration_ms,created_at_ms) VALUES(?,'sandbox',?,?,?,?,?,?)",tenant,op,JSON.stringify({...sanitized(payload),endpoint:c.base+"/"+path,headers:{authorization:"[REDACTED]","x-app-key":"[REDACTED]",username:"[REDACTED]",password:"[REDACTED]"} }),JSON.stringify(evidence),status,clock()-start,clock());}catch{/* admin can see missing evidence; no payment retry */}
  }else if(c.mode==="live"){
   // The existing S-3 table expressly permits sandbox only. Keep production
   // evidence compact and separate: never store token strings, payloads,
   // payer details or raw provider text in the general audit trail.
   try{await run(e,"INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(NULL,'payments.bkash_v2.api_call','payments','bkash_v2_profile',?,?)",tenant+":live",JSON.stringify({environment:c.mode,operation:op,httpStatus:status,outcome:evidence.outcome,providerCode:/^\d{1,12}$/.test(String(evidence.externalCode??evidence.statusCode??""))?String(evidence.externalCode??evidence.statusCode):null,durationMs:clock()-start,...(evidence.outcome!=="PROVIDER_RESPONSE_OK"&&providerNote(evidence.errorMessageEn)?{providerMessage:providerNote(evidence.errorMessageEn)}:{})}));}catch{/* no retry of monetary side effects */}
  }
 }
}
type TokenRow={ciphertext:string|null;iv:string|null;expires_at_ms:number;lease_id:string|null;lease_until_ms:number;call_newer_ms:number;call_older_ms:number};
type Tokens={access:string;refresh:string|null;refreshUntil:number};
async function tokenKey(e:V2Env){const v=e.BKASH_V2_TOKEN_ENCRYPTION_KEY!;return crypto.subtle.importKey("raw",Uint8Array.from(v.match(/../g)!,x=>parseInt(x,16)),"AES-GCM",false,["encrypt","decrypt"]);}
async function openToken(e:V2Env,row:TokenRow,scope:string):Promise<Tokens|null>{
 if(!row.ciphertext||!row.iv)return null;
 try{return JSON.parse(dec.decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes(row.iv),additionalData:encoder.encode(scope)},await tokenKey(e),bytes(row.ciphertext))));}
 catch{throw new V2Error("TOKEN_CACHE_DECRYPT_FAILED",503);}
}
// D1 is authoritative: conditional UPDATE reserves BOTH lease and hourly budget
// before any provider call. No KV eventual-consistency lock, no in-memory lock.
function tokenScope(c:ReturnType<typeof cfg>){return digest(JSON.stringify([c.mode,c.base,c.username,c.appKey]));}
export async function validCachedV2TokenInfo(e:V2Env){
 const scope=await tokenScope(cfg(e)),row=await one<TokenRow>(e,"SELECT * FROM bkash_v2_token WHERE scope=?",scope);
 if(!row||row.expires_at_ms<=clock()||row.call_newer_ms<(e.BKASH_V2_CREDENTIAL_UPDATED_AT_MS??0))return null;
 const token=await openToken(e,row,scope);
 return token&&usableToken(token.access)&&row.expires_at_ms>clock()?{expiresAtMs:row.expires_at_ms}:null;
}
// Shared by grant and refresh, including connection tests and all checkout callers.
// A failed or ambiguous provider attempt consumes its reservation too. The
// spacing exceeds the lease lifetime, preventing bursts after a failed leader.
const AUTH_LEASE_MS=90000,AUTH_MIN_SPACING_MS=120000,AUTH_WAIT_MS=35000;
export async function getV2Token(e:V2Env,tenant:string,observe?:(source:"cached"|"provider",expiresAtMs:number)=>void,purpose:"payment"|"connection"="payment"){
 const c=cfg(e),scope=await tokenScope(c),minValidity=purpose==="connection"?0:300000,revision=e.BKASH_V2_CREDENTIAL_UPDATED_AT_MS??0;
 const read=()=>one<TokenRow>(e,"SELECT * FROM bkash_v2_token WHERE scope=?",scope);
 // Say when the shared budget (2 per rolling hour, 2 minutes apart) allows
 // the next token call, so a connection test does not look like an outage.
 const busy=(row?:TokenRow|null)=>{
  const at=row?Math.max(row.call_older_ms+3600000,row.call_newer_ms+AUTH_MIN_SPACING_MS,row.lease_until_ms):0;
  const wait=Math.ceil((at-clock())/60000);
  return new V2Error("TOKEN_BUSY_OR_RATE_LIMIT",503,wait>0?{externalCode:"TOKEN_BUDGET_WAIT",errorMessageEn:"bKash allows two token requests per hour. Try again in about "+wait+" minute"+(wait===1?"":"s")+"."}:undefined);
 };
 const reuse=async(row:TokenRow|null,min:number)=>{
  if(!row||row.call_newer_ms<revision||row.expires_at_ms<=clock()+min)return null;
  const token=await openToken(e,row,scope);
  if(!token||!usableToken(token.access)||row.expires_at_ms<=clock()+min)return null;
  observe?.("cached",row.expires_at_ms);return token.access;
 };
 // Followers never acquire or retry an auth reservation in this request. A
 // leader may succeed, fail, or crash; only later requests can acquire again.
 const follow=async(row:TokenRow|null)=>{
  const deadline=clock()+AUTH_WAIT_MS;
  let delay=250;
  while(row&&row.lease_id&&row.lease_until_ms>clock()){
   if(clock()>=deadline)throw busy(row);
   await new Promise<void>(resolve=>setTimeout(resolve,Math.min(deadline-clock(),delay+Math.floor(Math.random()*100))));
   row=await read();
   delay=Math.min(1000,delay*2);
  }
  const token=await reuse(row,purpose==="connection"?0:35000);
  if(token!==null)return token;
  throw busy(row);
 };
 await run(e,"INSERT OR IGNORE INTO bkash_v2_token(scope) VALUES(?)",scope);
 // Invalidate older tokens without resetting either grant budget timestamp.
 let row=await read();
 if(row?.ciphertext&&row.call_newer_ms<revision){
  await run(e,"UPDATE bkash_v2_token SET ciphertext=NULL,iv=NULL,expires_at_ms=0 WHERE scope=? AND call_newer_ms<? AND lease_until_ms<=? AND ciphertext IS NOT NULL",scope,revision,clock());
  row=await read();
 }
 if(!row)throw new V2Error("TOKEN_STORE_UNAVAILABLE",503);
 const valid=await reuse(row,minValidity);
 if(valid!==null)return valid;
 if(row.lease_id&&row.lease_until_ms>clock())return follow(row);
 const cached=row.call_newer_ms>=revision?await openToken(e,row,scope):null;
 const start=clock(),lease=crypto.randomUUID();
 // Compare the observed generation, reserve the shared rolling-hour budget
 // and minimum spacing atomically on the authoritative D1 row.
 const acquired=await run(e,"UPDATE bkash_v2_token SET lease_id=?,lease_until_ms=?,call_older_ms=call_newer_ms,call_newer_ms=? WHERE scope=? AND lease_until_ms<=? AND call_newer_ms=? AND call_newer_ms<=? AND call_older_ms<=? AND (expires_at_ms<=? OR ciphertext IS NULL)",lease,start+AUTH_LEASE_MS,start,scope,start,row.call_newer_ms,start-AUTH_MIN_SPACING_MS,start-3600000,start+minValidity);
 if(acquired.meta.changes!==1)return follow(await read());
 try{
  // A stalled former leader must not dispatch after its lease expires or
  // without enough time remaining for the 30-second transport timeout.
  const owner=await read();
  if(owner?.lease_id!==lease||owner.lease_until_ms<=clock()+35000)throw new V2Error("TOKEN_LEASE_LOST",503);
  let op:"refresh"|"grant"=usableToken(cached?.refresh)&&cached!.refreshUntil>start?"refresh":"grant";
  const b:Record<string,unknown>={app_key:c.appKey,app_secret:c.appSecret};if(op==="refresh")b.refresh_token=cached!.refresh;
  const answer={status:null as number|null};
  let d=await postV2(e,tenant,op,b,{username:c.username,password:c.password},answer);
  if(op==="refresh"&&answer.status===200&&!providerOK(d)){
   // bKash answered the refresh with a definite rejection (e.g. 9999 after
   // the refresh token was revoked). Forget that refresh token so no later
   // request repeats it, then use this same reservation for one Grant Token.
   // A reservation still allows one Grant at most: two per rolling hour.
   const keep={access:cached!.access,refresh:null,refreshUntil:0},kiv=crypto.getRandomValues(new Uint8Array(12));
   const kept=await crypto.subtle.encrypt({name:"AES-GCM",iv:kiv,additionalData:encoder.encode(scope)},await tokenKey(e),encoder.encode(JSON.stringify(keep)));
   await run(e,"UPDATE bkash_v2_token SET ciphertext=?,iv=? WHERE scope=? AND lease_id=?",b64(kept),b64(kiv),scope,lease);
   const still=await read();
   if(still?.lease_id!==lease||still.lease_until_ms<=clock()+35000)throw new V2Error("TOKEN_REJECTED",502,providerError(e,d));
   op="grant";delete b.refresh_token;
   d=await postV2(e,tenant,op,b,{username:c.username,password:c.password});
  }
  const ttl=Number(d.expires_in);
  if(!providerOK(d)||!usableToken(d.id_token)||!Number.isFinite(ttl)||ttl<=60)throw new V2Error("TOKEN_REJECTED",502,providerError(e,d));
  if(d.refresh_token!==undefined&&d.refresh_token!==null&&d.refresh_token!==""&&!usableToken(d.refresh_token))throw new V2Error("V2_INVALID_TOKEN_FORMAT",502);
  const carried=op==="refresh"?cached:null;
  const next={access:d.id_token,refresh:usableToken(d.refresh_token)?d.refresh_token:carried?.refresh??null,refreshUntil:usableToken(d.refresh_token)?start+27*86400000:carried?.refreshUntil??0};
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:encoder.encode(scope)},await tokenKey(e),encoder.encode(JSON.stringify(next)));
  const saved=await run(e,"UPDATE bkash_v2_token SET ciphertext=?,iv=?,expires_at_ms=?,lease_id=NULL,lease_until_ms=0 WHERE scope=? AND lease_id=? AND lease_until_ms>?",b64(cipher),b64(iv),start+ttl*1000,scope,lease,clock());
  if(saved.meta.changes!==1)throw new V2Error("TOKEN_LEASE_LOST",503);observe?.("provider",start+ttl*1000);return next.access;
 }catch(x){await run(e,"UPDATE bkash_v2_token SET lease_id=NULL,lease_until_ms=0 WHERE scope=? AND lease_id=?",scope,lease).catch(()=>{});throw x;}
}
export async function gateway(e:V2Env,tenant:string,op:Exclude<Operation,"grant"|"refresh">,payload:Record<string,unknown>){
 const c=cfg(e),t=await getV2Token(e,tenant);return postV2(e,tenant,op,payload,{"X-App-Key":c.appKey,Authorization:(e.BKASH_V2_AUTH_STYLE==="bearer"?"Bearer ":"")+t});
}
export function checkoutUrl(e:V2Env,value:unknown){
 if(typeof value!=="string")throw new V2Error("MISSING_CHECKOUT_URL",502);
 const u=new URL(value),c=cfg(e);
 if(u.protocol!=="https:"||u.username||u.password||u.port||!c.checkoutHosts.some(h=>h===u.hostname||(c.mode==="live"&&(h==="*.bka.sh"||h==="*.bkash.com")&&u.hostname.endsWith(h.slice(1))&&u.hostname!==h.slice(2)))||(c.mode==="sandbox")!==u.hostname.includes("sandbox"))throw new V2Error("UNTRUSTED_CHECKOUT_URL",502);
 return u.href;
}
/** Token state for the admin panel. Never returns token values: only whether
 * an access or refresh token is saved, expiry, and the shared hourly budget. */
export async function v2TokenState(e:V2Env){
 const c=cfg(e),scope=await tokenScope(c),now=clock(),row=await one<TokenRow>(e,"SELECT * FROM bkash_v2_token WHERE scope=?",scope);
 const revision=e.BKASH_V2_CREDENTIAL_UPDATED_AT_MS??0;
 let refreshSaved=false,accessSaved=false;
 if(row?.ciphertext&&row.call_newer_ms>=revision){try{const t=await openToken(e,row,scope);accessSaved=!!t&&usableToken(t.access);refreshSaved=!!t&&usableToken(t.refresh)&&t.refreshUntil>now;}catch{/* shown as not saved */}}
 const calls=[row?.call_newer_ms??0,row?.call_older_ms??0].filter(x=>x>now-3600000).length;
 const nextAt=row?Math.max(row.call_older_ms+3600000,row.call_newer_ms+AUTH_MIN_SPACING_MS,row.lease_until_ms):0;
 return {environment:c.mode,accessTokenSaved:accessSaved,accessTokenValid:accessSaved&&!!row&&row.expires_at_ms>now,expiresAtMs:row?.expires_at_ms||null,refreshTokenSaved:refreshSaved,
  lastTokenCallAtMs:row?.call_newer_ms||null,tokenCallsThisHour:calls,tokenCallsPerHour:2,nextTokenCallAtMs:nextAt>now?nextAt:null,busy:!!row?.lease_id&&row.lease_until_ms>now};
}
/** Forget the saved tokens without any provider call. The hourly budget is
 * kept, so the next Test Connection takes one Grant Token when allowed. */
export async function resetV2Token(e:V2Env){
 const c=cfg(e),scope=await tokenScope(c),now=clock();
 const r=await run(e,"UPDATE bkash_v2_token SET ciphertext=NULL,iv=NULL,expires_at_ms=0 WHERE scope=? AND lease_until_ms<=?",scope,now);
 if(r.meta.changes!==1&&await one(e,"SELECT 1 FROM bkash_v2_token WHERE scope=? AND lease_until_ms>?",scope,now))throw new V2Error("TOKEN_BUSY_OR_RATE_LIMIT",409);
 return v2TokenState(e);
}
