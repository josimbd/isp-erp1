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
// Escape literal JSON string-value controls without deleting or changing their
// decoded value. Never repair keys, structure, numbers, or existing escapes.
// In particular, do not turn "Completed\n" into the payment status "Completed".
function escapeRawJsonControls(raw:string):{text:string;repaired:boolean}{
 let out="",inString=false,escaped=false,stringRepaired=false,repaired=false;
 for(let i=0;i<raw.length;i++){
  const ch=raw[i];
  if(!inString){if(ch==='"'){inString=true;stringRepaired=false;}out+=ch;continue;}
  if(escaped){out+=ch;escaped=false;continue;}
  if(ch==="\\"){out+=ch;escaped=true;continue;}
  if(ch==='"'){
   if(stringRepaired&&/^\s*:/.test(raw.slice(i+1)))throw new V2Error("V2_INVALID_GATEWAY_JSON",502);
   out+=ch;inString=false;continue;
  }
  if(ch.charCodeAt(0)<32){out+="\\u"+ch.charCodeAt(0).toString(16).padStart(4,"0");stringRepaired=true;repaired=true;continue;}
  out+=ch;
 }
 return {text:out,repaired};
}
// A malformed body cannot be reliably field-redacted. Preserve only syntax
// and escaped control-code positions from the first 200 characters; mask
// ALL substrings (including names, unknown fields and unquoted literals).
function malformedResponsePreview(raw:string){
 let preview="",quoted=false,escaped=false,masked=false;
 const mask=()=>{if(!masked)preview+="[REDACTED]";masked=true;};
 for(const ch of raw.slice(0,200)){
  if(ch.charCodeAt(0)<32){preview+="\\u"+ch.charCodeAt(0).toString(16).padStart(4,"0");masked=false;escaped=false;continue;}
  if(quoted){
   if(escaped){mask();escaped=false;continue;}
   if(ch==="\\"){mask();escaped=true;continue;}
   if(ch==='"'){preview+=ch;quoted=false;masked=false;continue;}
   mask();continue;
  }
  if(ch==='"'){preview+=ch;quoted=true;masked=false;continue;}
  if("{}[],: ".includes(ch)){preview+=ch;masked=false;continue;}
  mask();
 }
 return {prefix:preview,sourceChars:Math.min(raw.length,200),truncated:raw.length>200};
}
function parseGatewayResponse(raw:string,allowSandboxTokenUnfold:boolean):{data:Record<string,unknown>;normalized:boolean;escapedControls:boolean}{
 let decoded:unknown,normalized=false,escapedControls=false;
 try{decoded=JSON.parse(raw);}catch{
  if(raw.length>65536)throw new V2Error("V2_INVALID_GATEWAY_JSON",502);
  const fixed=escapeRawJsonControls(raw);
  if(!fixed.repaired)throw new V2Error("V2_INVALID_GATEWAY_JSON",502);
  try{decoded=JSON.parse(fixed.text);}catch{throw new V2Error("V2_INVALID_GATEWAY_JSON",502);}
  escapedControls=true;
 }
 if(!decoded||typeof decoded!=="object"||Array.isArray(decoded))throw new V2Error("INVALID_GATEWAY_RESPONSE",502);
 const data=decoded as Record<string,unknown>;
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
export async function postV2(e:V2Env,tenant:string,op:Operation,payload:Record<string,unknown>,headers:Record<string,string>){
 const c=cfg(e),start=clock(),controller=new AbortController(),timer=setTimeout(()=>controller.abort(),30000);
 let status:number|null=null,evidence:Record<string,unknown>={outcome:"NO_VALID_RESPONSE"};
 const path=op==="query"&&c.mode==="sandbox"&&e.BKASH_V2_QUERY_PATH==="payment/status"?"payment/status":paths[op];
 try{
  const r=await fetch(c.base+"/"+path,{method:"POST",headers:{Accept:"application/json","Content-Type":"application/json",...headers},body:JSON.stringify(payload),redirect:"manual",signal:controller.signal});
  status=r.status;if(status>=300&&status<400)throw new V2Error("GATEWAY_REDIRECT_REJECTED",502);
  const raw=await r.text();
  let parsed:ReturnType<typeof parseGatewayResponse>;
  try{parsed=parseGatewayResponse(raw,c.mode==="sandbox"&&(op==="grant"||op==="refresh"));}
  catch(x){if(!(x instanceof V2Error))throw x;const detail={externalCode:x.code,errorMessageEn:"Gateway returned malformed JSON or an invalid token format (HTTP "+status+")."};evidence={...evidence,...detail,...(x.code==="V2_INVALID_GATEWAY_JSON"||x.code==="INVALID_GATEWAY_RESPONSE"?{malformedResponsePreview:malformedResponsePreview(raw)}:{})};throw new V2Error(x.code,502,detail);}
  const d=parsed.data;
  evidence={...sanitized(d),...(parsed.escapedControls?{jsonControlsEscaped:true}:{}),...(parsed.normalized?{responseFormat:"SANDBOX_AUTH_TOKEN_LINEBREAK_NORMALIZED"}:{}),...(!providerOK(d)?providerError(e,d):{})};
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
  }
 }
}
type TokenRow={ciphertext:string|null;iv:string|null;expires_at_ms:number;lease_id:string|null;lease_until_ms:number;call_newer_ms:number};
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
export async function getV2Token(e:V2Env,tenant:string,observe?:(source:"cached"|"provider",expiresAtMs:number)=>void,purpose:"payment"|"connection"="payment"){
 const c=cfg(e),scope=await tokenScope(c),start=clock(),minValidity=purpose==="connection"?0:300000;
 await run(e,"INSERT OR IGNORE INTO bkash_v2_token(scope) VALUES(?)",scope);
 // An inactive profile may be edited before its endpoint is provisioned.
 // Invalidate older tokens on first use without resetting either grant budget timestamp.
 let row=await one<TokenRow>(e,"SELECT * FROM bkash_v2_token WHERE scope=?",scope);
 if(row?.ciphertext&&e.BKASH_V2_CREDENTIAL_UPDATED_AT_MS!==undefined&&row.call_newer_ms<e.BKASH_V2_CREDENTIAL_UPDATED_AT_MS){await run(e,"UPDATE bkash_v2_token SET ciphertext=NULL,iv=NULL,expires_at_ms=0 WHERE scope=? AND call_newer_ms<? AND lease_until_ms<=? AND ciphertext IS NOT NULL",scope,e.BKASH_V2_CREDENTIAL_UPDATED_AT_MS,start);
 row=await one<TokenRow>(e,"SELECT * FROM bkash_v2_token WHERE scope=?",scope);}
 if(!row)throw new V2Error("TOKEN_STORE_UNAVAILABLE",503);
 const cached=await openToken(e,row,scope);
 if(cached&&usableToken(cached.access)&&row.expires_at_ms>clock()+minValidity&&row.call_newer_ms>=(e.BKASH_V2_CREDENTIAL_UPDATED_AT_MS??0)){observe?.("cached",row.expires_at_ms);return cached.access;}
 const lease=crypto.randomUUID(),acquired=await run(e,"UPDATE bkash_v2_token SET lease_id=?,lease_until_ms=?,call_older_ms=call_newer_ms,call_newer_ms=? WHERE scope=? AND lease_until_ms<=? AND call_older_ms<=? AND (expires_at_ms<=? OR ciphertext IS NULL)",lease,start+90000,start,scope,start,start-3600000,clock()+minValidity);
 if(acquired.meta.changes!==1){
  const latest=await one<TokenRow>(e,"SELECT * FROM bkash_v2_token WHERE scope=?",scope);
  if(latest&&latest.expires_at_ms>clock()+(purpose==="connection"?0:35000)&&latest.call_newer_ms>=(e.BKASH_V2_CREDENTIAL_UPDATED_AT_MS??0)){const token=await openToken(e,latest,scope);if(token&&usableToken(token.access)&&latest.expires_at_ms>clock()){observe?.("cached",latest.expires_at_ms);return token.access;}}
  throw new V2Error("TOKEN_BUSY_OR_RATE_LIMIT",503);
 }
 try{
  const op=usableToken(cached?.refresh)&&cached!.refreshUntil>start?"refresh":"grant";
  const b:Record<string,unknown>={app_key:c.appKey,app_secret:c.appSecret};if(op==="refresh")b.refresh_token=cached!.refresh;
  const d=await postV2(e,tenant,op,b,{username:c.username,password:c.password});
  const ttl=Number(d.expires_in);
  if(!providerOK(d)||!usableToken(d.id_token)||!Number.isFinite(ttl)||ttl<=60)throw new V2Error("TOKEN_REJECTED",502,providerError(e,d));
  if(d.refresh_token!==undefined&&d.refresh_token!==null&&d.refresh_token!==""&&!usableToken(d.refresh_token))throw new V2Error("V2_INVALID_TOKEN_FORMAT",502);
  const next={access:d.id_token,refresh:usableToken(d.refresh_token)?d.refresh_token:cached?.refresh??null,refreshUntil:usableToken(d.refresh_token)?start+27*86400000:cached?.refreshUntil??0};
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:encoder.encode(scope)},await tokenKey(e),encoder.encode(JSON.stringify(next)));
  const saved=await run(e,"UPDATE bkash_v2_token SET ciphertext=?,iv=?,expires_at_ms=?,lease_id=NULL,lease_until_ms=0 WHERE scope=? AND lease_id=?",b64(cipher),b64(iv),start+ttl*1000,scope,lease);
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
