import type {AuthEnv,StaffSession} from "./auth.server";
import {saveBrandImage} from "./brand-image.server";
import {encryptNid} from "./nid-encryption.server";
import type {UiEnv} from "./ui-settings.server";

export type IdentityEnv=AuthEnv&{CUSTOMER_DOCUMENTS?:R2Bucket;NID_ENCRYPTION_KEY?:string};
export type PopFiles={logo:string|null;nidNumber:string|null;front:string|null;back:string|null};
const refuse=(message:string,status=400)=>new Response(message,{status});
const picked=(f:FormData,key:string)=>{const file=f.get(key);return file instanceof File&&file.size>0?file:null;};
function imageType(bytes:Uint8Array){
 const text=(from:number,to:number)=>String.fromCharCode(...bytes.slice(from,to));
 if(bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff)return "image/jpeg";
 if(text(1,4)==="PNG"&&bytes[0]===0x89)return "image/png";
 return text(0,4)==="RIFF"&&text(8,12)==="WEBP"?"image/webp":null;
}
/** Saves the logo and the owner's National ID. Call discard() when the POP itself is not saved. */
export async function savePopFiles(env:IdentityEnv,actor:StaffSession,f:FormData,headOffice:boolean){
 const number=String(f.get("nid_number")??"").replace(/[\s-]/g,""),logo=picked(f,"logo"),front=picked(f,"nid_front"),back=picked(f,"nid_back");
 const saved:PopFiles={logo:null,nidNumber:null,front:null,back:null},keys:string[]=[];
 const discard=async()=>{await Promise.all(keys.map(key=>env.CUSTOMER_DOCUMENTS!.delete(key))).catch(()=>{});};
 if(!number&&!logo&&!front&&!back)return {saved,discard};
 if(!headOffice)throw refuse("Only Head Office can save a POP logo or National ID.",403);
 if(number&&!/^(\d{10}|\d{13}|\d{17})$/.test(number))throw refuse("The National ID number must have 10, 13 or 17 digits.");
 if((front||back)&&!env.CUSTOMER_DOCUMENTS)throw refuse("Document storage is not configured.",503);
 if(number&&!env.NID_ENCRYPTION_KEY)throw refuse("National ID encryption is not configured.",503);
 try{
  if(number)saved.nidNumber=await encryptNid(number,env.NID_ENCRYPTION_KEY);
  for(const [side,file] of [["front",front],["back",back]] as const)if(file){
   if(file.size>5*1024*1024)throw refuse("Choose a National ID photo under 5 MB.");
   const bytes=new Uint8Array(await file.arrayBuffer()),contentType=imageType(bytes);
   if(!contentType)throw refuse("The National ID photo must be a JPG, PNG or WebP image.",415);
   const key="pop-private/nid/"+crypto.randomUUID();
   await env.CUSTOMER_DOCUMENTS!.put(key,bytes,{httpMetadata:{contentType,cacheControl:"private, no-store"}});
   keys.push(key);saved[side]=key;
  }
  if(logo)saved.logo=await saveBrandImage(env as unknown as UiEnv,logo,"logo",actor.staffId);
 }catch(error){await discard();throw error;}
 return {saved,discard};
}
