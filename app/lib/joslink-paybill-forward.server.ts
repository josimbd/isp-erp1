/** A PayBill request that the JOSLink owner received from bKash, checked, and
 * passed on to one client ISP. The owner signs it with an Ed25519 key; the ISP
 * checks the signature with the owner's public key and its own JOSLink account
 * ID, both set on its installation. Nothing here is a default: with either
 * setting missing, no forward is ever trusted. */
export type ForwardSignEnv={JOSLINK_PAYBILL_FORWARD_KEY?:string};
export type ForwardVerifyEnv={JOSLINK_OWNER_FORWARD_PUBLIC_KEY?:string;JOSLINK_ACCOUNT_ID?:string};

const WINDOW_MS=300000;
const ACCOUNT_ID=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const b64url=(bytes:Uint8Array)=>btoa(String.fromCharCode(...bytes)).replaceAll("+","-").replaceAll("/","_").replaceAll("=","");
const fromB64url=(v:string)=>Uint8Array.from(atob(v.replaceAll("-","+").replaceAll("_","/")),c=>c.charCodeAt(0));
async function sha256Hex(text:string){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text))),b=>b.toString(16).padStart(2,"0")).join("");}
const message=async(account:string,at:string,path:string,body:string)=>new TextEncoder().encode(["JOSLINK-PAYBILL-FWD-V1",account,at,path,await sha256Hex(body)].join("\n"));

/** Headers for one forward. The private key is a base64url PKCS#8 Ed25519 key. */
export async function signForward(e:ForwardSignEnv,account:string,path:string,body:string,now=Date.now()){
 const raw=e.JOSLINK_PAYBILL_FORWARD_KEY?.trim()??"";
 if(!/^[A-Za-z0-9_-]{40,200}$/.test(raw)||!ACCOUNT_ID.test(account))throw Error("FORWARD_KEY_UNAVAILABLE");
 const key=await crypto.subtle.importKey("pkcs8",fromB64url(raw),"Ed25519",false,["sign"]);
 const at=String(now);
 const sig=new Uint8Array(await crypto.subtle.sign("Ed25519",key,await message(account,at,path,body)));
 return {"X-JOSLink-Forward-Account":account,"X-JOSLink-Forward-At":at,"X-JOSLink-Forward-Signature":b64url(sig)};
}

/** True only for a fresh forward, signed by the owner, for this ISP's account,
 * this exact path and this exact body. */
export async function verifiedForward(e:ForwardVerifyEnv,headers:Headers,path:string,body:string,now=Date.now()){
 const pub=e.JOSLINK_OWNER_FORWARD_PUBLIC_KEY?.trim()??"",own=e.JOSLINK_ACCOUNT_ID?.trim()??"";
 const account=headers.get("X-JOSLink-Forward-Account")??"",at=headers.get("X-JOSLink-Forward-At")??"",sig=headers.get("X-JOSLink-Forward-Signature")??"";
 if(!/^[A-Za-z0-9_-]{43}$/.test(pub)||!ACCOUNT_ID.test(own)||account!==own)return false;
 if(!/^\d{13}$/.test(at)||Math.abs(now-Number(at))>WINDOW_MS||!/^[A-Za-z0-9_-]{86}$/.test(sig))return false;
 try{
  const key=await crypto.subtle.importKey("raw",fromB64url(pub),"Ed25519",false,["verify"]);
  return await crypto.subtle.verify("Ed25519",key,fromB64url(sig),await message(account,at,path,body));
 }catch{return false;}
}
