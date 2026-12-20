import {createPrivateKey,createPublicKey,publicEncrypt,privateDecrypt,constants,sign,verify,randomBytes} from "node:crypto";

const fromBase64=(value:string)=>Uint8Array.from(atob(value),c=>c.charCodeAt(0));
const toBase64=(value:Uint8Array)=>btoa(String.fromCharCode(...value));
export function normalizeNagadKey(input:string,kind:"PRIVATE"|"PUBLIC"){
 const label=kind+" KEY", clean=input.trim().replace("-----BEGIN "+label+"-----","").replace("-----END "+label+"-----","").replace(/\s/g,"");
 if(!/^[A-Za-z0-9+/]+={0,2}$/.test(clean)||clean.length>8192)throw Error("Invalid RSA key encoding");
 const raw=fromBase64(clean);
 const key=kind==="PRIVATE"?createPrivateKey({key:raw,format:"der",type:"pkcs8"}):createPublicKey({key:raw,format:"der",type:"spki"});
 if(key.asymmetricKeyType!=="rsa"||(key.asymmetricKeyDetails?.modulusLength??0)<2048)throw Error("RSA 2048 minimum required");
 return key.export({format:"pem",type:kind==="PRIVATE"?"pkcs8":"spki"}).toString();
}
export const nagadChallenge=()=>Array.from(randomBytes(20),byte=>byte.toString(16).padStart(2,"0")).join("").toUpperCase();
export function sealNagad(data:Record<string,string>,merchantPrivate:string,gatewayPublic:string){
 const plain=new TextEncoder().encode(JSON.stringify(data));
 return {sensitiveData:toBase64(publicEncrypt({key:gatewayPublic,padding:constants.RSA_PKCS1_PADDING},plain)),
  signature:toBase64(sign("RSA-SHA1",plain,merchantPrivate))};
}
export function openNagad(response:Record<string,unknown>,merchantPrivate:string,gatewayPublic:string){
 try{
  if(typeof response.sensitiveData!=="string"||typeof response.signature!=="string"||response.sensitiveData.length>4096||response.signature.length>4096)throw Error();
  const plain=privateDecrypt({key:merchantPrivate,padding:constants.RSA_PKCS1_PADDING},fromBase64(response.sensitiveData));
  if(!verify("RSA-SHA1",plain,gatewayPublic,fromBase64(response.signature)))throw Error();
  const value=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(plain));if(!value||typeof value!=="object"||Array.isArray(value))throw Error();
  return value as Record<string,unknown>;
 }catch{throw Error("Nagad initialize response authentication failed");}
}
