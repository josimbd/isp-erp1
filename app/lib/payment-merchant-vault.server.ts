/** Server-only merchant envelope codec. Each installation must have its own
 * root secret and isolated DB binding. Scope is taken from the stored row,
 * never an HTTP request. Plaintext is never returned by a route. */
function hexBytes(hex:string,length:number):Uint8Array<ArrayBuffer>{
 if(hex.length!==length*2||!/^[a-f0-9]+$/i.test(hex))throw new Error("Invalid merchant envelope");
 return Uint8Array.from(hex.match(/../g)!,x=>parseInt(x,16));
}
function toHex(bytes:Uint8Array){return Array.from(bytes,x=>x.toString(16).padStart(2,"0")).join("");}
function toBase64(bytes:Uint8Array){let s="";for(const b of bytes)s+=String.fromCharCode(b);return btoa(s);}
function fromBase64(value:string):Uint8Array<ArrayBuffer>{
 if(value.length>131072||! /^[A-Za-z0-9+/]+={0,2}$/.test(value))throw new Error("Invalid merchant envelope");
 return Uint8Array.from(atob(value),c=>c.charCodeAt(0));
}
const encoder=new TextEncoder();
const associatedData=(scope:readonly unknown[])=>encoder.encode(JSON.stringify(["payment-merchant-v1",...scope]));
async function derive(hex:string,salt:Uint8Array<ArrayBuffer>,aad:Uint8Array<ArrayBuffer>,usage:KeyUsage){
 const root=await crypto.subtle.importKey("raw",hexBytes(hex,32),"HKDF",false,["deriveKey"]);
 return crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt,info:aad},root,{name:"AES-GCM",length:256},false,[usage]);
}
export async function encryptMerchant(data:unknown,hex:string,scope:readonly unknown[]){
 const aad=associatedData(scope),salt=crypto.getRandomValues(new Uint8Array(32)),iv=crypto.getRandomValues(new Uint8Array(12));
 const encrypted=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:aad},await derive(hex,salt,aad,"encrypt"),encoder.encode(JSON.stringify(data)));
 return {encrypted_credentials:"hkdf-v1:"+toHex(salt)+":"+toBase64(new Uint8Array(encrypted)),encryption_iv:toHex(iv)};
}
export type MerchantEnvelope={provider:string;branch_id:number;pop_id:number|null;environment:string;account_name:string;encrypted_credentials:string;encryption_iv:string};
export async function decryptMerchant(row:MerchantEnvelope,hex:string):Promise<Record<string,string>>{
 return decryptMerchantScoped(row,hex,[row.provider,row.branch_id,row.pop_id,row.environment,row.account_name]);
}
/** Existing global draft envelope, bound to tenant, ID, provider and mode. */
export async function decryptMerchantScoped(row:Pick<MerchantEnvelope,"encrypted_credentials"|"encryption_iv">,hex:string,scope:readonly unknown[]):Promise<Record<string,string>>{
 // Legacy unbound envelopes must be re-entered by an authorized admin, not
 // silently accepted as verified merchant credentials.
 const parts=row.encrypted_credentials.split(":");
 if(parts.length!==3||parts[0]!=="hkdf-v1")throw new Error("Merchant credentials require secure re-entry");
 const aad=associatedData(scope);
 const iv=hexBytes(row.encryption_iv,12),salt=hexBytes(parts[1],32);
 const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv,additionalData:aad},await derive(hex,salt,aad,"decrypt"),fromBase64(parts[2]));
 const value:unknown=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(plain));
 if(!value||typeof value!=="object"||Array.isArray(value)||Object.values(value).some(v=>typeof v!=="string"))throw new Error("Invalid merchant credentials");
 return value as Record<string,string>;
}
