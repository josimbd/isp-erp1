import type {ActionFunctionArgs} from "react-router";
import {digestHex,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {findCoverage,readLocation} from "../lib/service-coverage.server";

/** Public: coarse status and area names only. Never distances, clients or equipment. */
export async function action({request,context}:ActionFunctionArgs){
 const reply=(body:Record<string,unknown>,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
 if(request.method!=="POST"||!isSameOrigin(request))return reply({error:"Invalid request"},403);
 const env=context.cloudflare.env as AuthEnv,key="coverage-check:"+await digestHex(request.headers.get("CF-Connecting-IP")||"local");
 const used=Number(await env.CACHE.get(key)||0);if(used>=20)return reply({error:"Too many checks"},429);
 await env.CACHE.put(key,String(used+1),{expirationTtl:900});
 let body:Record<string,unknown>;try{const v=await request.json();if(!v||typeof v!=="object")throw Error();body=v as Record<string,unknown>;}catch{return reply({error:"Invalid request"},400);}
 const at=readLocation(body);if(at.latitude===null)return reply({error:"Location required"},400);
 const r=await findCoverage(env.DB,at.latitude,at.longitude,at.accuracy);
 return reply({coverage:r.coverage,area:r.area,zone_id:r.zoneId,district:r.district,upazila:r.upazila});
}
