/** The link between the JOSLink installation and one of its nodes: the same ERP
 * in another Cloudflare account, holding the databases of the ISPs placed there. */
const bytes=(value:string)=>new TextEncoder().encode(value);
export const nodeTenantPath="/__joslink/node/tenant";
export const nodeCronPath="/__joslink/node/cron";
/** Each node's own key, derived so that nothing new has to be stored. */
export async function nodeKey(root:string|undefined,node:string){
 if(!root||root.length<32)return null;
 const key=await crypto.subtle.importKey("raw",bytes(root),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const proof=await crypto.subtle.sign("HMAC",key,bytes("joslink-node/v1\n"+node));
 return Array.from(new Uint8Array(proof),b=>b.toString(16).padStart(2,"0")).join("");
}
export type Forward={key:string;origin:string;tenant:string;stamp:string;cron?:string};
/** The visitor's request, sent on unchanged except for who it is from and for. */
export function forwardRequest(request:Request,to:Forward){
 const url=new URL(request.url),headers=new Headers(request.headers);
 for(const name of [...headers.keys()])if(name.startsWith("x-joslink-"))headers.delete(name);
 headers.set("x-joslink-edge",to.key);headers.set("x-joslink-host",url.hostname);
 headers.set("x-joslink-tenant",to.tenant);headers.set("x-joslink-schema",to.stamp);
 const address=request.headers.get("CF-Connecting-IP");
 if(address)headers.set("x-joslink-ip",address);
 if(to.cron)headers.set("x-joslink-cron",to.cron);
 return new Request(to.origin+url.pathname+url.search,new Request(request,{headers,redirect:"manual"}));
}
