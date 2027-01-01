/** Nagad Online Payment API Integration Guide v3.3 §§5.1, 5.2.8.
 * Provider legacy RSA protocol: use only on these explicit Nagad origins.
 * No customer ledger or credentials are exposed through this transport.
 */
import {createPrivateKey, createPublicKey, randomBytes, publicEncrypt, privateDecrypt, constants, sign, verify, type KeyObject} from "node:crypto";
import {parseProviderObject,malformedResponsePreview} from "./payment-provider-transport.server";
import {NAGAD_BASE,type NagadMode} from "./nagad-checkout.constants";
export {NAGAD_BASE,type NagadMode} from "./nagad-checkout.constants";
export class NagadError extends Error {
 constructor(public readonly code:string,public readonly diagnostic?:string){super(code);}
 get display(){return this.diagnostic?this.code+" · "+this.diagnostic:this.code;}
}
const bytes=(s:string)=>Uint8Array.from(atob(s),x=>x.charCodeAt(0));
const b64=(v:Uint8Array)=>btoa(String.fromCharCode(...v));
const hex=(v:Uint8Array)=>Array.from(v,x=>x.toString(16).padStart(2,"0")).join("");
const fail=(code:string,diagnostic?:string):never=>{throw new NagadError(code,diagnostic);};
function key(value:string,kind:"private"|"public"):KeyObject{
 try{
  const trimmed=value.trim();
  let result:KeyObject;
  if(trimmed.startsWith("-----BEGIN ")) result=kind==="private"?createPrivateKey(trimmed):createPublicKey(trimmed);
  else {
   const base64=trimmed.replace(/\s/g,"");
   if(!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)||base64.length>8192) return fail("NAGAD_INVALID_KEY");
   const der=bytes(base64);
   try{result=kind==="private"?createPrivateKey({key:der,format:"der",type:"pkcs8"}):createPublicKey({key:der,format:"der",type:"spki"});}
   catch{result=kind==="private"?createPrivateKey({key:der,format:"der",type:"pkcs1"}):createPublicKey({key:der,format:"der",type:"pkcs1"});}
  }
  if(result.asymmetricKeyType!=="rsa"||(result.asymmetricKeyDetails?.modulusLength??0)<2048) return fail("NAGAD_INVALID_RSA_KEY");
  return result;
 }catch{return fail("NAGAD_INVALID_RSA_KEY");}
}
export function nagadCredentials(values:Record<string,string>,mode:NagadMode){
 if(mode!=="sandbox"&&mode!=="live")return fail("NAGAD_INVALID_ENVIRONMENT");
 const merchantId=values.merchantId?.trim()??"",merchantNumber=values.merchantNumber?.trim()??"";
 if(!/^\d{15}$/.test(merchantId)||merchantNumber&&!/^01\d{9}$/.test(merchantNumber))return fail("NAGAD_INVALID_MERCHANT");
 const base=values.apiBase?.trim().replace(/\/$/,"")||NAGAD_BASE[mode];
 // Nagad's email also names the sandbox origin alone; canonicalize ONLY that exact origin.
 if(base!==NAGAD_BASE[mode]&&!(mode==="sandbox"&&base==="http://sandbox.mynagad.com:10080"))return fail("NAGAD_UNAPPROVED_ENDPOINT");
 return {merchantId,merchantNumber,mode,base:NAGAD_BASE[mode],privateKey:key(values.merchantPrivateKey??"","private"),publicKey:key(values.gatewayPublicKey??"","public")};
}
// Canonicalize only on explicit Nagad credential save. Existing encrypted rows
// are not rewritten; both historical raw DER and PEM are accepted when read.
export function normalizedNagadKeys(values:Record<string,string>,mode:NagadMode){
 const c=nagadCredentials(values,mode);
 const pem=(k:KeyObject,type:"pkcs8"|"spki",label:string)=>"-----BEGIN "+label+"-----\n"+b64(k.export({format:"der",type})).match(/.{1,64}/g)!.join("\n")+"\n-----END "+label+"-----";
 return {merchantPrivateKey:pem(c.privateKey,"pkcs8","PRIVATE KEY"),gatewayPublicKey:pem(c.publicKey,"spki","PUBLIC KEY")};
}
type Credentials=ReturnType<typeof nagadCredentials>;
type Transport=typeof fetch;
const timestamp=()=>new Date(Date.now()+6*3600*1000).toISOString().slice(0,19).replace(/[-T:]/g,"");
export const nagadOrderId=()=>"NG"+hex(randomBytes(9)).toUpperCase();
const validOrder=(id:string)=>/^[A-Za-z0-9]{5,20}$/.test(id);
function ref(value:unknown):string{
 if(typeof value!=="string"||! /^[A-Za-z0-9_+./=-]{8,256}$/.test(value)||value==="."||value==="..")return fail("NAGAD_INVALID_REFERENCE");
 return value;
}
function encoded(value:unknown):Uint8Array<ArrayBuffer>{
 if(typeof value!=="string"||value.length>1024||! /^[A-Za-z0-9+/]+={0,2}$/.test(value))return fail("NAGAD_INVALID_ENVELOPE");
 return bytes(value);
}
function encrypt(c:Credentials,payload:Record<string,string>){
 const data=new TextEncoder().encode(JSON.stringify(payload));
 try{return {sensitiveData:b64(publicEncrypt({key:c.publicKey,padding:constants.RSA_PKCS1_PADDING},data)),signature:b64(sign("RSA-SHA1",data,c.privateKey))};}
 catch{return fail("NAGAD_CRYPTO_ERROR");}
}
function decrypt(c:Credentials,response:Record<string,unknown>){
 try{
  const plain=privateDecrypt({key:c.privateKey,padding:constants.RSA_PKCS1_PADDING},encoded(response.sensitiveData));
  if(!verify("RSA-SHA1",plain,c.publicKey,encoded(response.signature)))return fail("NAGAD_INVALID_SIGNATURE");
  return parseProviderObject(new TextDecoder("utf-8",{fatal:true}).decode(plain)).data;
 }catch{return fail("NAGAD_INVALID_SIGNED_RESPONSE");}
}
function ipHeader(ip:string){
 if(!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)||ip.split(".").some(x=>Number(x)>255)||ip==="0.0.0.0")return fail("NAGAD_CLIENT_IPV4_REQUIRED");
 return ip;
}
async function call(c:Credentials,ip:string,path:string,body?:Record<string,unknown>,transport:Transport=fetch){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),30000);
 try{
  const result=await transport(c.base+path,{method:body?"POST":"GET",redirect:"manual",signal:controller.signal,headers:{"X-KM-IP-V4":ipHeader(ip),"X-KM-Client-Type":"PC_WEB","X-KM-Api-Version":"v-0.2.0",Accept:"application/json",...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});
  const raw=await result.text();
  // The shared parser escapes raw controls INSIDE string values without
  // changing authenticated payment statuses, amounts, IDs or signatures.
  let parsed:Record<string,unknown>|undefined;
  try{parsed=parseProviderObject(raw).data;}catch{/* diagnostic below */}
  const providerCode=[parsed?.errorCode,parsed?.externalCode,parsed?.statusCode].map(String).find(x=>/^(?:[0-9]{1,8}(?:_[0-9]{1,8}){0,2}|INVALID_REQUEST|BAD_REQUEST|UNAUTHORIZED|FORBIDDEN|NOT_FOUND|INVALID_SIGNATURE|INTERNAL_SERVER_ERROR)$/.test(x));
  const type=raw.trimStart().startsWith("<")?"HTML":parsed?"JSON":"non-JSON";
  const diagnostic="HTTP "+result.status+" · "+type+(providerCode?" · Provider code: "+providerCode:"");
  // Malformed JSON/HTML may contain unknown secrets, so never emit literal
  // text or arbitrary provider messages. Only syntax/control positions in
  // the first 200 source chars are represented in the diagnostic.
  const preview=()=>diagnostic+" · Redacted preview (first "+Math.min(raw.length,200)+" chars): "+malformedResponsePreview(raw).prefix.slice(0,520);
  if(!result.ok){
   if(result.status===502&&transport!==fetch){
    const code=parsed?.error;
    if(typeof code==="string"&&/^NAGAD_PROXY_(DNS|CONNECT|TIMEOUT|TLS|SOURCE_BIND|REDIRECT|RECEIVE|TLS_CERT|RESPONSE_SIZE|TRANSPORT|TRANSPORT_ERROR)$/.test(code))return fail(code,diagnostic);
   }
   return fail("NAGAD_HTTP_"+result.status,parsed?diagnostic:preview());
  }
  if(!parsed)return fail("NAGAD_INVALID_JSON",preview());
  if(body&&providerCode&&(path.startsWith("/check-out/initialize/")&&(!parsed.sensitiveData||!parsed.signature)||path.startsWith("/check-out/complete/")&&!parsed.callBackUrl))return fail("NAGAD_PROVIDER_REJECTED",diagnostic);
  return parsed;
 }catch(error){if(error instanceof NagadError)throw error;return fail(controller.signal.aborted?"NAGAD_TIMEOUT":"NAGAD_TRANSPORT_ERROR");}
 finally{clearTimeout(timer);}
}
export async function nagadInitialize(c:Credentials,ip:string,orderId:string,transport?:Transport){
 if(!validOrder(orderId))return fail("NAGAD_INVALID_ORDER");
 const dateTime=timestamp();
 const payload={merchantId:c.merchantId,dateTime,orderId,challenge:hex(randomBytes(20)).toUpperCase()};
 const answer=await call(c,ip,"/check-out/initialize/"+encodeURIComponent(c.merchantId)+"/"+orderId+"?locale=EN",{...(c.merchantNumber?{accountNumber:c.merchantNumber}:{}),dateTime,...encrypt(c,payload)},transport);
 const plain=decrypt(c,answer),paymentReferenceId=ref(plain.paymentReferenceId);
 if(typeof plain.random!=="string"||! /^[a-f0-9]{40}$/i.test(plain.random)||typeof plain.acceptDateTime!=="string"||! /^\d{14}$/.test(plain.acceptDateTime))return fail("NAGAD_INVALID_INITIALIZE");
 return {paymentReferenceId,random:plain.random,acceptDateTime:plain.acceptDateTime};
}
export function nagadAmountMinor(value:unknown){
 if(typeof value!=="string"||! /^\d{1,12}(?:\.\d{1,2})?$/.test(value))return fail("NAGAD_INVALID_AMOUNT");
 const [whole,fraction=""]=value.split(".");
 const n=Number(whole)*100+Number(fraction.padEnd(2,"0"));
 if(!Number.isSafeInteger(n)||n<=0)return fail("NAGAD_INVALID_AMOUNT");
 return n;
}
export function nagadCheckoutUrl(value:unknown,mode:NagadMode){
 if(typeof value!=="string"||value.length>1024)return fail("NAGAD_INVALID_CHECKOUT_URL");
 let url:URL;try{url=new URL(value);}catch{return fail("NAGAD_INVALID_CHECKOUT_URL");}
 // Exact Nagad domain boundary. Never redirect to a third-party domain, or
 // accept credentials, fragments, non-HTTPS live URLs or arbitrary ports.
 const host=url.hostname.toLowerCase();
 const nagadHost=host==="mynagad.com"||host.endsWith(".mynagad.com");
 if(!nagadHost||url.username||url.password||url.hash||url.protocol!=="https:"||url.port)return fail("NAGAD_INVALID_CHECKOUT_URL");
 if(mode==="sandbox"&&host!=="sandbox.mynagad.com"&&!host.endsWith(".sandbox.mynagad.com"))return fail("NAGAD_ENVIRONMENT_MISMATCH");
 if(mode==="live"&&(/sandbox|staging|test/.test(host)))return fail("NAGAD_ENVIRONMENT_MISMATCH");
 return url.toString();
}
export async function nagadComplete(c:Credentials,ip:string,orderId:string,amountMinor:number,initialized:Awaited<ReturnType<typeof nagadInitialize>>,callback:string,transport?:Transport){
 const cb=new URL(callback);
 if(cb.protocol!=="https:"||cb.username||cb.password||cb.hash||!validOrder(orderId)||!Number.isSafeInteger(amountMinor)||amountMinor<=0)return fail("NAGAD_INVALID_ORDER");
 const payload={merchantId:c.merchantId,orderId,currencyCode:"050",amount:(amountMinor/100).toFixed(2),challenge:initialized.random};
 const answer=await call(c,ip,"/check-out/complete/"+encodeURIComponent(ref(initialized.paymentReferenceId)),{...encrypt(c,payload),merchantCallbackURL:cb.href},transport);
 return nagadCheckoutUrl(answer.callBackUrl,c.mode);
}
export async function nagadVerify(c:Credentials,ip:string,expected:{orderId:string;paymentReferenceId:string;amountMinor:number},transport?:Transport){
 if(!validOrder(expected.orderId))return fail("NAGAD_INVALID_ORDER");
 const answer=await call(c,ip,"/verify/payment/"+encodeURIComponent(ref(expected.paymentReferenceId)),undefined,transport);
 if(answer.merchantId!==c.merchantId||answer.orderId!==expected.orderId||answer.paymentRefId!==expected.paymentReferenceId||nagadAmountMinor(answer.amount)!==expected.amountMinor||(answer.currencyCode!=null&&answer.currencyCode!=="050")||(answer.currency!=null&&answer.currency!=="BDT")||(c.merchantNumber&&answer.merchantMobileNo!==c.merchantNumber))return fail("NAGAD_VERIFICATION_MISMATCH");
 if(answer.status!=="Success"){
  if(["Cancelled","Aborted"].includes(String(answer.status)))return fail("NAGAD_PAYMENT_TERMINAL_"+answer.status);
  return fail("NAGAD_PAYMENT_NOT_SUCCESS");
 }
 // Guide v3.3 shows "00_000_00" (verify) and "00_000_000" (callback); the
 // live API is also seen answering "000". Any all-zero success code is OK;
 // status must still be Success and amount, order and merchant must match.
 if(answer.statusCode!=null&&!/^0{2,3}(?:_0{3}_0{2,3})?$/.test(String(answer.statusCode)))return fail("NAGAD_PAYMENT_NOT_SUCCESS");
 const transactionId=answer.issuerPaymentRefNo;
 if(typeof transactionId!=="string"||! /^[A-Za-z0-9]{8,20}$/.test(transactionId))return fail("NAGAD_INVALID_TRANSACTION");
 return {transactionId,amountMinor:expected.amountMinor,merchantId:c.merchantId,orderId:expected.orderId,paymentReferenceId:expected.paymentReferenceId};
}
