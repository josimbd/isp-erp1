import {encryptMerchant,decryptMerchantScoped} from "./payment-merchant-vault.server";
import type {AuthEnv} from "./auth.server";
export type SecurityAuditEnv=AuthEnv & {SECURITY_AUDIT_ROOT_KEY?:string};
export type Provider="github"|"cloudflare";
export type Envelope={encrypted_credentials:string;encryption_iv:string};
function root(env:SecurityAuditEnv){
 const key=env.SECURITY_AUDIT_ROOT_KEY;
 if(!key||!/^[a-f0-9]{64}$/i.test(key))throw new Error("Vault unavailable");
 return key;
}
const scope=(tenant:string,provider:Provider,kind:string)=>["platform-security-audit-v1",tenant,provider,kind];
export function seal(env:SecurityAuditEnv,tenant:string,provider:Provider,kind:string,value:Record<string,string>){
 return encryptMerchant(value,root(env),scope(tenant,provider,kind));
}
export function open(env:SecurityAuditEnv,tenant:string,provider:Provider,kind:string,value:Envelope){
 return decryptMerchantScoped(value,root(env),scope(tenant,provider,kind));
}
export async function fingerprint(env:SecurityAuditEnv,tenant:string,provider:Provider,kind:string,id:string){
 const key=await crypto.subtle.importKey("raw",Uint8Array.from(root(env).match(/../g)!,x=>parseInt(x,16)),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(JSON.stringify([...scope(tenant,provider,kind),id])))),x=>x.toString(16).padStart(2,"0")).join("");
}
