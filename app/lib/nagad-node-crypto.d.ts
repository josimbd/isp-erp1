// Narrow Workers nodejs_compat crypto declarations for the Nagad Sandbox
// adapter. No Node global types are added to the rest of the ERP.
declare module "node:crypto" {
 interface NagadRsaKey {
  readonly asymmetricKeyType?: string;
  readonly asymmetricKeyDetails?: {readonly modulusLength?: number};
  export(options:{format:"pem";type:"pkcs8"|"spki"}):string;
 }
 export function createPrivateKey(options:{key:Uint8Array;format:"der";type:"pkcs8"}):NagadRsaKey;
 export function createPublicKey(options:{key:Uint8Array;format:"der";type:"spki"}):NagadRsaKey;
 export const constants:{readonly RSA_PKCS1_PADDING:number};
 export function publicEncrypt(options:{key:string;padding:number},data:Uint8Array):Uint8Array;
 export function privateDecrypt(options:{key:string;padding:number},data:Uint8Array):Uint8Array;
 export function sign(algorithm:string,data:Uint8Array,key:string):Uint8Array;
 export function verify(algorithm:string,data:Uint8Array,key:string,signature:Uint8Array):boolean;
 export function randomBytes(size:number):Uint8Array;
}
