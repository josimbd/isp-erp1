/** One-way signed link: the Master System Hub signs, JOSLink only verifies. */
const bytes=(value:string)=>new TextEncoder().encode(value);
const context="JOS-HUB-CONTROL/v1";
export const controlPath="/api/joslink-control";
export const signatureHeader="X-JOS-Signature";
export const encodeKey=(value:ArrayBuffer)=>btoa(String.fromCharCode(...new Uint8Array(value))).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
function decodeKey(value:string,length:number){
 if(!/^[\w-]+$/.test(value)||value.length>128)return null;
 const data=Uint8Array.from(atob(value.replaceAll("-","+").replaceAll("_","/")),c=>c.charCodeAt(0));
 return data.length===length?data:null;
}
/** Derived from the authority's existing licence secret for this purpose alone. */
export async function controlKey(secret:string){
 const root=await crypto.subtle.importKey("raw",bytes(secret),"HKDF",false,["deriveBits"]);
 const seed=await crypto.subtle.deriveBits({name:"HKDF",hash:"SHA-256",salt:bytes(context),info:bytes("control/Ed25519")},root,256);
 const pkcs8=new Uint8Array(48);
 pkcs8.set([48,46,2,1,0,48,5,6,3,43,101,112,4,34,4,32]);
 pkcs8.set(new Uint8Array(seed),16);
 const key=await crypto.subtle.importKey("pkcs8",pkcs8,"Ed25519",true,["sign"]);
 const publicKey=(await crypto.subtle.exportKey("jwk",key)).x!;
 return {key,publicKey};
}
export async function signControl(secret:string,body:string){
 const {key}=await controlKey(secret);
 return encodeKey(await crypto.subtle.sign("Ed25519",key,bytes(context+"\n"+body)));
}
export async function verifyControl(publicKey:string,signature:string,body:string){
 try{
  const raw=decodeKey(publicKey,32),proof=decodeKey(signature,64);
  if(!raw||!proof)return false;
  const key=await crypto.subtle.importKey("raw",raw,{name:"Ed25519"},false,["verify"]);
  return await crypto.subtle.verify("Ed25519",key,proof,bytes(context+"\n"+body));
 }catch{return false;}
}
