// upay Merchant PGW v1.1.1. Only the documented UAT origin is approved.
// A Production endpoint must be confirmed separately; never infer it from UAT.
import {parseProviderObject,malformedResponsePreview,safeProviderMessage} from "./payment-provider-transport.server";
export const UPAY_PROVIDER="UPAY_CHECKOUT";
export const UPAY_SANDBOX_BASE="https://uat-pg.upay.systems";
export type UpayMode="sandbox"|"live";
export class UpayError extends Error {constructor(public readonly code:string){super(code);}}
const reject=(code:string):never=>{throw new UpayError(code);};
export const UPAY_CREDENTIAL_FIELDS=["merchantId","apiKey","merchantCode","merchantName","merchantMobile","merchantCity","merchantCategory"] as const;
export type UpayCredentials={apiBaseUrl:string;merchantId:string;apiKey:string;merchantCode:string;merchantName:string;merchantMobile:string;merchantCity:string;merchantCategory:string};
export type UpayEvidence={at:string;step:string;method:"GET"|"POST";request:Record<string,unknown>;httpStatus:number|null;response:Record<string,unknown>;outcome:string};
const text=(v:unknown,max:number)=>typeof v==="string"&&v.trim()===v&&v.length>0&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v);
const id=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,100}$/.test(v);
// The provider guide names an HTTPS origin, not a path. Normalize before storage
// and again immediately before sending secrets. UAT calls may only reach that
// exact approved host. A typed Production URL is configuration, not approval.
export function upayBaseUrl(value:unknown,mode:UpayMode):string{
 if(value!==undefined&&typeof value!=="string")return reject("UPAY_INVALID_BASE_URL");
 const raw=(typeof value==="string"?value:"").trim().replace(/\/+$/,"");
 if(!raw)return mode==="sandbox"?UPAY_SANDBOX_BASE:"";
 if(raw.length>500||/[\x00-\x20\x7f\\]/.test(raw)||!/^https:\/\/[A-Za-z0-9.-]+$/i.test(raw))return reject("UPAY_INVALID_BASE_URL");
 let u:URL;try{u=new URL(raw);}catch{return reject("UPAY_INVALID_BASE_URL");}
 if(u.protocol!=="https:"||u.username||u.password||u.port||u.pathname!=="/"||u.search||u.hash)return reject("UPAY_INVALID_BASE_URL");
 if(mode==="sandbox"&&u.origin!==UPAY_SANDBOX_BASE)return reject("UPAY_UNAPPROVED_SANDBOX_URL");
 return u.origin;
}
export function upayProfileCredentials(values:Record<string,string>,mode:UpayMode):UpayCredentials{
 const field=(k:typeof UPAY_CREDENTIAL_FIELDS[number])=>(values[k]??"").trim();
 const c={apiBaseUrl:upayBaseUrl(values.apiBaseUrl,mode),merchantId:field("merchantId"),apiKey:field("apiKey"),merchantCode:field("merchantCode"),merchantName:field("merchantName"),merchantMobile:field("merchantMobile"),merchantCity:field("merchantCity"),merchantCategory:field("merchantCategory")};
 if(!id(c.merchantId)||!text(c.apiKey,4096))return reject("UPAY_CREDENTIALS_REQUIRED");
 if(c.merchantCode&&!text(c.merchantCode,100)||c.merchantName&&!text(c.merchantName,150)||c.merchantMobile&&!/^01\d{9}$/.test(c.merchantMobile)||c.merchantCity&&!text(c.merchantCity,100)||c.merchantCategory&&!text(c.merchantCategory,100))return reject("UPAY_INVALID_MERCHANT_METADATA");
 return c;
}
export function upayAuthCredentials(values:Record<string,string>,mode:UpayMode):UpayCredentials{
 if(mode!=="sandbox")return reject("UPAY_PRODUCTION_ENDPOINT_NOT_CONFIRMED");
 return upayProfileCredentials(values,mode);
}
export function upayCredentials(values:Record<string,string>,mode:UpayMode):UpayCredentials{
 const c=upayAuthCredentials(values,mode);
 if(!c.merchantCode||!c.merchantName||!c.merchantMobile||!c.merchantCity||!c.merchantCategory)return reject("UPAY_CHECKOUT_MERCHANT_DETAILS_REQUIRED");
 return c;
}
export function upayCheckoutUrl(value:unknown){
 if(typeof value!=="string"||value.length>2048)return reject("UPAY_UNTRUSTED_CHECKOUT_URL");
 let u:URL;try{u=new URL(value);}catch{return reject("UPAY_UNTRUSTED_CHECKOUT_URL");}
 if(u.protocol!=="https:"||u.port||u.username||u.password||u.hash||!(u.hostname==="uat-pg.upay.systems"||u.hostname.endsWith(".upay.systems")))return reject("UPAY_UNTRUSTED_CHECKOUT_URL");
 return u.href;
}
export function upayMinor(value:unknown){
 if((typeof value!=="number"&&typeof value!=="string")||!/^\d{1,8}(?:\.\d{1,2})?$/.test(String(value)))return reject("UPAY_INVALID_AMOUNT");
 const [whole,fraction=""]=String(value).split(".");return Number(whole)*100+Number(fraction.padEnd(2,"0"));
}
export function upayMoney(n:number){if(!Number.isSafeInteger(n)||n<100||n>10000000000)return reject("UPAY_INVALID_AMOUNT");return (Math.floor(n/100))+"."+String(n%100).padStart(2,"0");}
const obj=(x:unknown):Record<string,unknown>=>x&&typeof x==="object"&&!Array.isArray(x)?x as Record<string,unknown>:reject("UPAY_INVALID_RESPONSE");
const safeCode=(x:unknown)=>typeof x==="string"&&/^[A-Z]{2,5}\d{4}$/.test(x)?x:"UNKNOWN";
export const upayError=(e:unknown)=>e instanceof UpayError?e.code:"UPAY_UNAVAILABLE";
type Transport=(url:string,init:RequestInit)=>Promise<Response>;
type Expected={txnId:string;invoiceId:string;amountMinor:number;sessionId?:string};
const safeStatus=new Set(["success","pending","expired","failed","cancelled","initiated","processing"]);
function responseEvidence(o:Record<string,unknown>,c:UpayCredentials,expected?:Expected,token?:string|null){
 const data=o.data&&typeof o.data==="object"?o.data as Record<string,unknown>:{};
 const message=safeProviderMessage(o.message,[...Object.values(c),token,...Object.values(data).filter(x=>typeof x==="string")]);
 const result:Record<string,unknown>={code:safeCode(o.code),...(message?{message}:{})};
 if(o.data&&typeof o.data==="object"&&!Array.isArray(o.data)){
  const d=o.data as Record<string,unknown>,v:Record<string,unknown>={};
  if("merchant_id" in d)v.merchant_id=d.merchant_id===c.merchantId?"[MATCHED MERCHANT]":"[REDACTED]";
  if("token" in d)v.token="[REDACTED]";
  if("gateway_url" in d)v.gateway_url="[REDACTED]";
  if("merchant_name" in d)v.merchant_name=d.merchant_name===c.merchantName?"[MATCHED MERCHANT]":"[REDACTED]";
  if(expected){
   if("txn_id" in d)v.txn_id=d.txn_id===expected.txnId?expected.txnId:"[MISMATCH]";
   if("invoice_id" in d)v.invoice_id=d.invoice_id===expected.invoiceId?expected.invoiceId:"[MISMATCH]";
   if("session_id" in d)v.session_id=expected.sessionId?d.session_id===expected.sessionId?expected.sessionId:"[MISMATCH]":id(d.session_id)?d.session_id:"[REDACTED]";
   if("amount" in d)try{v.amount=upayMoney(upayMinor(d.amount));}catch{v.amount="[INVALID]";}
   if(typeof d.status==="string")v.status=safeStatus.has(d.status)?d.status:"[UNRECOGNIZED]";
   if(typeof d.date==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(d.date))v.date=d.date;
   if("transaction_currency_code" in d)v.transaction_currency_code=d.transaction_currency_code==="BDT"?"BDT":"[MISMATCH]";
  }
  result.data=v;
 }
 return result;
}
async function call(transport:Transport,c:UpayCredentials,step:string,path:string,body:Record<string,unknown>|null,requestEvidence:Record<string,unknown>,token:string|null,code:string,logs:UpayEvidence[],expected?:Expected){
 const endpoint=upayBaseUrl(c.apiBaseUrl,"sandbox")+path;
 const method=body?"POST":"GET",entry:UpayEvidence={at:new Date().toISOString(),step,method,request:{endpoint,...requestEvidence,...(token?{authorization:"UPAY [REDACTED]"}:{})},httpStatus:null,response:{},outcome:"failed"};
 logs.push(entry);
 try{
  if(token&&!/^[\x21-\x7e]{1,8192}$/.test(token))return reject("UPAY_INVALID_TOKEN");
  const res=await transport(endpoint,{method,headers:{Accept:"application/json",...(body?{"Content-Type":"application/json"}:{}),...(token?{Authorization:"UPAY "+token}:{})},...(body?{body:JSON.stringify(body)}:{}),redirect:"manual",signal:AbortSignal.timeout(30000)});
  entry.httpStatus=res.status;
  if(res.status>=300&&res.status<400)return reject("UPAY_REDIRECT_REJECTED");
  const raw=await res.text();
  let parsed:ReturnType<typeof parseProviderObject>;
  try{parsed=parseProviderObject(raw);}catch{entry.response={diagnostic:malformedResponsePreview(raw)};return reject("UPAY_INVALID_JSON");}
  const o=parsed.data;entry.response={...responseEvidence(o,c,expected,token),...(parsed.escapedControls?{jsonControlsEscaped:true}:{})};
  if(!res.ok||o.code!==code)return reject("UPAY_"+(safeCode(o.code)==="UNKNOWN"?"HTTP_"+res.status:safeCode(o.code)));
  entry.outcome="provider_response_ok";return obj(o.data);
 }catch(error){entry.outcome="failed";entry.response={...entry.response,error:upayError(error)};throw error instanceof UpayError?error:new UpayError("UPAY_TRANSPORT_ERROR");}
}
export async function upayAuth(c:UpayCredentials,transport:Transport,logs:UpayEvidence[]){
 const d=await call(transport,c,"Merchant Authorization","/payment/merchant-auth/",{merchant_id:c.merchantId,merchant_key:c.apiKey},{merchant_id:"[REDACTED]",merchant_key:"[REDACTED]"},null,"MAS2001",logs);
 if(d.merchant_id!==c.merchantId||typeof d.token!=="string"||!/^[\x21-\x7e]{1,8192}$/.test(d.token))return reject("UPAY_AUTH_MERCHANT_OR_TOKEN_MISMATCH");
 return d.token;
}
export async function upayInit(c:UpayCredentials,token:string,order:Expected,callback:string,transport:Transport,logs:UpayEvidence[]){
 if(!id(order.txnId)||!id(order.invoiceId))return reject("UPAY_INVALID_ORDER_ID");
 const date=new Date(Date.now()+6*3600000).toISOString().slice(0,10);
 const body={date,txn_id:order.txnId,invoice_id:order.invoiceId,amount:Number(upayMoney(order.amountMinor)),merchant_id:c.merchantId,merchant_name:c.merchantName,merchant_code:c.merchantCode,merchant_country_code:"BD",merchant_city:c.merchantCity,merchant_category_code:c.merchantCategory,merchant_mobile:c.merchantMobile,transaction_currency_code:"BDT",redirect_url:callback};
 const d=await call(transport,c,"Merchant Payment Init","/payment/merchant-payment-init/",body,{...body,merchant_id:"[REDACTED]",merchant_name:"[REDACTED]",merchant_code:"[REDACTED]",merchant_mobile:"[REDACTED]",redirect_url:"[REDACTED]"},token,"MPIS2002",logs,order);
 if(d.merchant_id!==c.merchantId||d.txn_id!==order.txnId||d.invoice_id!==order.invoiceId||!id(d.session_id))return reject("UPAY_INIT_ORDER_MISMATCH");
 return {sessionId:d.session_id,checkoutUrl:upayCheckoutUrl(d.gateway_url)};
}
export async function upayStatus(c:UpayCredentials,token:string,order:Expected,transport:Transport,logs:UpayEvidence[]){
 if(!id(order.txnId)||!id(order.invoiceId)||!id(order.sessionId))return reject("UPAY_INVALID_ORDER_ID");
 const d=await call(transport,c,"Single Payment Status","/payment/single-payment-status/"+encodeURIComponent(order.txnId)+"/",null,{txn_id:order.txnId},token,"PS2005",logs,order);
 if(d.txn_id!==order.txnId||d.invoice_id!==order.invoiceId||d.session_id!==order.sessionId||d.merchant_name!==c.merchantName||upayMinor(d.amount)!==order.amountMinor||("merchant_id" in d&&d.merchant_id!==c.merchantId)||("transaction_currency_code" in d&&d.transaction_currency_code!=="BDT"))return reject("UPAY_STATUS_ORDER_MISMATCH");
 // v1.1.1 status omits currency/merchant ID. Bind to the authenticated
 // merchant and previously matched init session/currency; reject contradictions.
 if(d.status!=="success")return reject("UPAY_PAYMENT_NOT_VERIFIED");
 return {sessionId:order.sessionId,status:"verified" as const};
}
