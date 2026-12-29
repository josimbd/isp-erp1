import {customerDiscountBreakdown} from "./permanent-discount.server";
import {approvedPayBills,maskedPhone,portalPppoeName,type BillingPortalEnv} from "./billing-portal.server";
import {billingAudience,resolvedTemplate,type Audience} from "./expired-portal-scope.server";
import {fieldLabels,type Kind,type Identity,type Block,defaultTemplate} from "./expired-portal";
import {readPaymentPolicy,permitsFeature,permitsGateway} from "./payment-tenant-policy.server";

export type PublicBlock={id:string;kind:Kind;en:string;bn:string;style:Block["style"];items?:{label:string;value:string}[];links?:{label:string;url:string}[];text?:string;hours?:number};
export type PortalView={identity:Identity;blocks:PublicBlock[]};
export const safeLanding=():PortalView=>({identity:defaultTemplate().identity,blocks:[{id:"heading",kind:"heading",en:"Bill Due",bn:"বিল বকেয়া",style:"info"}]});
import {remainingBalance} from "./daily-billing-preflight";
export {remainingBalance};
export async function manualAllowed(env:BillingPortalEnv,a:Audience) {
  if(!a.branch||a.scope==="unresolved"||a.scope==="public")return false;
  const policy=await readPaymentPolicy(env);
  if(!permitsFeature(policy,"manual_approval")||!permitsGateway(policy,"manual_send_money"))return false;
  const row=await env.DB.prepare("SELECT enabled FROM payment_gateway_scopes WHERE lower(provider)='manual_send_money' AND branch_id=? AND pop_id IS ? AND portal=?").bind(a.branch,a.reseller?null:a.pop,a.reseller?"reseller":"customer").first<{enabled:number}>();
  return row?.enabled===1;
}
export async function portalContext(env:BillingPortalEnv,customer:number|null){
  const audience=await billingAudience(env,customer),config=await resolvedTemplate(env,audience);
  return {audience,config,own:config.scope===audience.scope};
}
export async function projectPortal(env:BillingPortalEnv,customer:number|null,signedIn:boolean):Promise<PortalView>{
  const {config,audience,own}=await portalContext(env,customer);
  const {template}=config,identity={...template.identity};
  if(!own)identity.helplines="";
  // A domain is an operator routing setting, never a customer redirect target.
  identity.domain="";
  const row=customer&&await env.DB.prepare("SELECT c.client_code AS client,c.mobile_number,c.phone,"+await portalPppoeName(env.DB)+" AS username,p.name AS package,substr(c.expire_date,1,10) AS expiry, (SELECT round(coalesce(sum("+remainingBalance+"),0),2) FROM invoices i WHERE i.customer_id=c.id AND i.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue')) AS due FROM customers c LEFT JOIN packages p ON p.id=c.package_id WHERE c.id=? AND c.archived_at IS NULL").bind(customer).first<Record<string,string|number|null>>();
  const visible=template.blocks.filter(b=>b.enabled);
  const merchants=customer&&visible.some(b=>b.kind==="gateway")?await approvedPayBills(env,customer,audience):[];
  const manual=customer&&own&&visible.some(b=>b.kind==="manual"||b.kind==="trx")&&await manualAllowed(env,audience);
  const blocks:PublicBlock[]=[];
  for(const b of visible){
    const out:PublicBlock={id:b.id,kind:b.kind,en:b.en,bn:b.bn,style:b.style};
    if(b.kind==="heading"&&!out.en&&!out.bn){out.en="Bill Due";out.bn="বিল বকেয়া"}
    if(b.kind==="notice"&&!own&&!b.shared)continue;
    if(b.kind==="info"){
      if(!row)continue;
      out.items=b.fields.flatMap(k=>{
        const v=k==="mobile"?maskedPhone(String(row.mobile_number||row.phone||"")):row[k];
        return v==null?[]:[{label:fieldLabels[k],value:String(v)}];
      });
      if(!out.items.length)continue;
    }
    if(b.kind==="gateway"){
      out.links=merchants.flatMap(m=>(!b.provider||m.provider===b.provider)&&(m.url||["BKASH_PAYBILL","NAGAD_PAYBILL"].includes(m.provider))?[{label:m.provider.replaceAll("_"," "),url:m.url||"/client?view=billing#billing-payment"}]:[]);
      if(!out.links.length)continue;
    }
    if(b.kind==="manual"){if(!manual)continue;out.text=b.value}
    if(b.kind==="trx"&&(!manual||!signedIn))continue;
    if(["grace","package","voucher"].includes(b.kind)&&(!signedIn||!customer||audience.scope==="unresolved"))continue;
    if(b.kind==="grace")out.hours=b.hours;
    if(b.kind==="links"){
      out.links=template.links.filter(l=>l.enabled&&(own||l.shared)).map(({label,url})=>({label,url}));
      if(!out.links.length)continue;
    }
    blocks.push(out);
  }
  if(signedIn&&customer&&audience.scope!=="unresolved"&&audience.scope!=="public"&&visible.some(b=>b.kind==="info"&&b.fields.includes("due"))){
    const invoices=await customerDiscountBreakdown(env.DB,customer);
    for(const invoice of invoices)blocks.push({id:"monthly-discount-"+invoice.billing_period+"-"+blocks.length,kind:"info",en:"Monthly bill breakdown · "+invoice.billing_period,bn:"মাসিক বিলের হিসাব",style:"info",items:[{label:"Package Price · প্যাকেজ মূল্য",value:String(invoice.base_amount)},{label:"Permanent Discount · স্থায়ী ছাড়",value:String(invoice.discount_amount)},{label:"Net Monthly Bill · মাসিক নিট বিল",value:String(invoice.net_amount)},{label:"VAT · ভ্যাট",value:String(invoice.vat_amount)},{label:"Invoice Total · মোট বিল",value:String(invoice.amount)}]});
  }
  return {identity,blocks};
}
