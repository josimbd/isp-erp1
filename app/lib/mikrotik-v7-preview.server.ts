import policyText from "./mikrotik-v7-frozen-reference.txt?raw";
import {hasPermission,type StaffSession} from "./auth.server";
import {paymentPortalTenant,type PaymentPolicyEnv} from "./payment-tenant-policy.server";
import {published} from "./ui-settings.server";
import {validateUi} from "./ui-contract";
import {frozenV7Review,frozenV7SyncIntervals,type FrozenV7Review} from "./mikrotik-router-agent-installer";
export type FrozenV7PreviewEnv=PaymentPolicyEnv & {ERP_FROZEN_V7_PREVIEW_MODE?:string};
export type FrozenV7PreviewData={reviews:FrozenV7Review[];brandRevision:number;installAllowed:false};
export async function readFrozenV7Preview(env:FrozenV7PreviewEnv,actor:StaffSession):Promise<FrozenV7PreviewData|null>{
 if(env.ERP_FROZEN_V7_PREVIEW_MODE!=="review-only"||
    !["admin","super_admin"].includes(actor.role)||!hasPermission(actor,"network.mikrotik.manage")||!paymentPortalTenant(env))return null;
 try{
  // Existing authoritative branding/settings only. Never use a browser-supplied
  // ISP name, identity, token or URL. Unpublished legacy default branding is
  // deliberately not interpreted as another tenant's name.
  const snapshot=await published(env.DB,env.CACHE);
  if(snapshot.revision)validateUi(snapshot.config);
  const {results}=await env.DB.prepare("SELECT key,value FROM settings WHERE key IN ('brand_short_name','router_script_prefix','organization_name')").all<{key:string;value:string|null}>();
  const values=new Map(results.map(row=>[row.key,row.value]));
  const brand={customPrefix:values.get("router_script_prefix"),brandShortName:values.get("brand_short_name"),
   organizationName:values.get("organization_name")||(snapshot.revision?snapshot.config.branding.companyName:null)};
  const reviews=frozenV7SyncIntervals.flatMap(interval=>[frozenV7Review(policyText,brand,"agent",interval),frozenV7Review(policyText,brand,"hybrid",interval)]);
  return {reviews,brandRevision:snapshot.revision,installAllowed:false};
 }catch{return null;}
}
