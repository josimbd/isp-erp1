/** Accepts requests passed on by apps/joslink-edge. With no secret set, which is
 * every other installation, a request is used exactly as it arrived. */
import {safeSecretEqual} from "./auth.server";
import {normalizeLicenseDomain} from "./commercial-license-config.server";

export type EdgeEnv={JOSLINK_EDGE_SECRET?:string;JOSLINK_BASE_DOMAIN?:string};
const refused=()=>new Response("Not found",{status:404,headers:{"Cache-Control":"no-store"}});

/** The request as the visitor made it, or the refusal to send instead. */
export function fromEdge(env:EdgeEnv,request:Request):Request|Response{
 const secret=env.JOSLINK_EDGE_SECRET;
 if(!secret)return request;
 const given=request.headers.get("x-joslink-edge")??"",base=normalizeLicenseDomain(env.JOSLINK_BASE_DOMAIN);
 const host=normalizeLicenseDomain(request.headers.get("x-joslink-host")??undefined);
 // The Worker's own address is closed to anyone who does not hold the secret.
 if(secret.length<32||!safeSecretEqual(given,secret)||!base||!host||host!==base&&!host.endsWith("."+base))return refused();
 const url=new URL(request.url);
 url.protocol="https:";url.hostname=host;url.port="";
 const headers=new Headers(request.headers);
 const address=headers.get("x-joslink-ip");
 for(const name of ["x-joslink-edge","x-joslink-host","x-joslink-ip","host"])headers.delete(name);
 // Rate limits and sign-in records need the visitor's address, not the forwarder's.
 if(address)headers.set("CF-Connecting-IP",address);else headers.delete("CF-Connecting-IP");
 return new Request(url,new Request(request,{headers}));
}
