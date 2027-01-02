// Names of the saved payment profiles a System Hub test can pick from.
// Metadata only: no profile is decrypted and no credential is returned.
import {access,jsonHeaders} from "./payments-suite-control.server";
import {permitsGateway} from "./payment-tenant-policy.server";
import {listGlobalProfiles,type GlobalEnv} from "./payment-global-profile.server";

export async function uatProfiles(e:GlobalEnv,r:Request){
 const reply=(v:unknown,status=200)=>Response.json(v,{status,headers:jsonHeaders});
 try{
  if(r.method!=="POST")return reply({error:"POST required"},405);
  const ctx=await access(e,r,true);
  if(!ctx.manage||ctx.assigned!==null)return reply({error:"Global payment administration required"},403);
  const profiles=(await listGlobalProfiles(e,ctx.tenant)).filter(p=>permitsGateway(ctx.policy,p.provider)&&(p.environment==="sandbox"||p.environment==="live"))
   .map(p=>({id:p.id,provider:p.provider,environment:p.environment,name:p.accountName}));
  return reply({ok:true,profiles});
 }catch(error){if(error instanceof Response)return error;return reply({error:"PROFILES_UNAVAILABLE"},400);}
}
