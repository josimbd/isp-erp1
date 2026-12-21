// Narrow Workers nodejs_compat typing for the Nagad provider. Avoid injecting
// Node's global timer and process types into the browser UI's TS project.
declare module "node:crypto" {
 type Bytes=Uint8Array<ArrayBuffer>;
 export interface KeyObject {
  asymmetricKeyType?:string;
  asymmetricKeyDetails?:{modulusLength?:number};
  export(options:{format:"der";type:"pkcs8"|"spki"}):Bytes;
 }
 export function createPrivateKey(key:string|{key:Bytes;format:"der";type:"pkcs8"|"pkcs1"}):KeyObject;
 export function createPublicKey(key:string|{key:Bytes;format:"der";type:"spki"|"pkcs1"}):KeyObject;
 export const constants:{RSA_PKCS1_PADDING:number};
 export function randomBytes(size:number):Bytes;
 export function publicEncrypt(options:{key:KeyObject;padding:number},data:Bytes):Bytes;
 export function privateDecrypt(options:{key:KeyObject;padding:number},data:Bytes):Bytes;
 export function sign(algorithm:string,data:Bytes,key:KeyObject):Bytes;
 export function verify(algorithm:string,data:Bytes,key:KeyObject,signature:Bytes):boolean;
}
