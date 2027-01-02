// Names of the saved payment profiles a System Hub test can pick from.
// Metadata only: no profile is decrypted and no credential is returned.
import {access,jsonHeaders} from "./payments-suite-control.server";
import {permitsGateway} from "./payment-tenant-policy.server";
import {listGlobalProfiles,type GlobalEnv} from "./payment-global-profile.server";
import {bkashV14Contract} from "./bkash-paybill-v14.server";

type PaybillEnv=GlobalEnv&Parameters<typeof bkashV14Contract>[0]&{PAYBILL_QUERY_ORIGIN?:string;PAYBILL_PAYMENT_ORIGIN?:string;PAYBILL_QUERY_ENVIRONMENT?:string;PAYBILL_PAYMENT_ENVIRONMENT?:string};
const httpsOrigin=(v:unknown)=>{try{const u=new URL(String(v??""));return u.protocol==="https:"&&u.origin===v?u.origin:null;}catch{return null;}};
/** PayBill receiver addresses and formats from the installation's own
 * settings, for the owner to copy into a reply to the gateway. */
export function paybillContract(e:PaybillEnv){
 const mode=(v:unknown)=>v==="live"||v==="sandbox"?v:null;
 const query=httpsOrigin(e.PAYBILL_QUERY_ORIGIN),payment=httpsOrigin(e.PAYBILL_PAYMENT_ORIGIN);
 return {v14:bkashV14Contract(e),legacy:{queryEnvironment:mode(e.PAYBILL_QUERY_ENVIRONMENT),paymentEnvironment:mode(e.PAYBILL_PAYMENT_ENVIRONMENT),
  endpoints:[...(query?[["bKash bill query",query+"/api/bkash-billquery"],["Nagad bill query",query+"/api/nagad-billquery"]]:[]),...(payment?[["bKash bill payment",payment+"/api/bkash-billpayment"],["Nagad bill payment",payment+"/api/nagad-billpayment"]]:[])].map(([name,url])=>({name,url}))}};
}
export async function uatProfiles(e:GlobalEnv,r:Request){
 const reply=(v:unknown,status=200)=>Response.json(v,{status,headers:jsonHeaders});
 try{
  if(r.method!=="POST")return reply({error:"POST required"},405);
  const ctx=await access(e,r,true);
  if(!ctx.manage||ctx.assigned!==null)return reply({error:"Global payment administration required"},403);
  const profiles=(await listGlobalProfiles(e,ctx.tenant)).filter(p=>permitsGateway(ctx.policy,p.provider)&&(p.environment==="sandbox"||p.environment==="live"))
   .map(p=>({id:p.id,provider:p.provider,environment:p.environment,name:p.accountName}));
  return reply({ok:true,profiles,paybill:paybillContract(e as PaybillEnv)});
 }catch(error){if(error instanceof Response)return error;return reply({error:"PROFILES_UNAVAILABLE"},400);}
}
