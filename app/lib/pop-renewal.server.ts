import {addUtcCalendarDays,dhakaCalendarDate} from "./daily-billing-preflight";
import {customerFrom,customerScope,inScope,optional,PAGE_SIZE,reference,wholeNumber,type SuiteActor} from "./branch-suite.server";
import {buyRateSql} from "./price-lock.server";
import {retailPriceJoins} from "./customer-package-price.server";
import {popWallet} from "./pop-wallet.server";
import {installationTenant} from "./installation-identity.server";
import type {AuthEnv} from "./auth.server";

export const maxRenewDays=365;
const buyRate=`SELECT ${buyRateSql} AS buy,p.duration_days FROM packages p LEFT JOIN erp_mikrotik_routers r ON r.id=? ${retailPriceJoins} WHERE p.id=?`;
const share=(minor:number,days:number,period:number)=>Math.round(minor*days/period);
/** Resolve the client under current staff and POP scope, including on replay. */
async function findRenewalClient(s:SuiteActor,find:string){
 const rows=(await s.db.prepare(`SELECT c.id,c.name,c.client_code,c.package_id,c.expire_date,p.name AS package_name,directory_router.id AS router_id,directory_router.pop_id,pop.name AS pop_name,pop.status AS pop_status
  FROM ${customerFrom} WHERE c.archived_at IS NULL AND directory_router.pop_id IS NOT NULL AND ${customerScope} AND lower(trim(COALESCE(c.status,'')))<>'left' AND lower(trim(COALESCE(c.billing_status,'')))<>'left'
  AND lower(?) IN (lower(trim(COALESCE(c.client_code,''))),lower(trim(COALESCE(c.username,''))),trim(COALESCE(c.phone,''))) LIMIT 2`).bind(...s.binds,find)
  .all<{id:number;name:string|null;client_code:string|null;package_id:number|null;expire_date:string|null;package_name:string|null;router_id:number;pop_id:number;pop_name:string;pop_status:string}>()).results;
 if(!find||!rows.length)throw new Response("Client not found.",{status:404});
 if(rows.length>1)throw new Response("More than one client matches. Use the client code.",{status:409});
 const client=rows[0];
 if(client.pop_status!=="active")throw new Response("This POP is suspended.",{status:409});
 return client;
}
/** What one renewal will cost. The same function runs again when it is saved. */
export async function renewalQuote(env:AuthEnv,s:SuiteActor,find:string,days:number,now=new Date()){
 return quoteRenewalClient(env,s,await findRenewalClient(s,find),days,now);
}
async function quoteRenewalClient(env:AuthEnv,s:SuiteActor,client:Awaited<ReturnType<typeof findRenewalClient>>,days:number,now=new Date()){
 const rate=await s.db.prepare(buyRate).bind(client.router_id,client.package_id).first<{buy:number|null;duration_days:number|null}>();
 const period=Number(rate?.duration_days)||30;
 if(!rate?.buy)throw new Response("Set the buy rate of this package in Commission & Tariff Plans first.",{status:409});
 const charge=share(rate.buy,days,period),wallet=await popWallet(env,client.pop_id);
 // The parent POP earns the difference between the Sub-POP rate and its own rate.
 const parent=await s.db.prepare(`SELECT w.id,parent.name,(SELECT CASE WHEN COALESCE(own.use_global,b.use_global,0)=1 THEN g.buy_minor ELSE COALESCE(own.buy_minor,b.buy_minor,g.buy_minor) END
   FROM packages p LEFT JOIN package_tariff_rates own ON own.package_id=p.id AND own.scope='pop:'||parent.id LEFT JOIN package_tariff_rates b ON b.package_id=p.id AND b.scope='branch:'||parent.branch_id
   LEFT JOIN package_tariff_rates g ON g.package_id=p.id AND g.scope='global' WHERE p.id=?) AS buy
  FROM pop_parents link JOIN pops parent ON parent.id=link.parent_pop_id AND parent.status='active' JOIN reseller_wallets w ON w.scope='pop:'||parent.id AND w.enabled=1 AND w.tenant_id=? WHERE link.pop_id=?`)
  .bind(client.package_id,await installationTenant(env),client.pop_id).first<{id:number;name:string;buy:number|null}>();
 const commission=parent?.buy!=null?Math.max(0,Math.min(charge,share(rate.buy-parent.buy,days,period))):0;
 const today=dhakaCalendarDate(now),old=String(client.expire_date||"").slice(0,10),base=/^\d{4}-\d{2}-\d{2}$/.test(old)&&old>today?old:today;
 return {client,days,charge,commission,parentWallet:commission?parent!.id:null,parentName:commission?parent!.name:null,wallet:wallet?.enabled?wallet.id:null,after:addUtcCalendarDays(base,days)};
}
export async function renewClient(env:AuthEnv,s:SuiteActor,f:FormData){
 const ref=reference(f.get("reference")),days=wholeNumber(f.get("days"),maxRenewDays),find=String(f.get("client")||"").trim().slice(0,120);
 const client=await findRenewalClient(s,find),charge=Number(f.get("charge")),tenant=await installationTenant(env);
 // A receipt is immutable. A retry must match its original target, operator and amount,
 // and the caller must still have current access to that client. No current price is used for a replay.
 const readReceipt=()=>s.db.prepare(`SELECT h.customer_id,h.pop_id,h.actor_id,h.days,h.charge_minor FROM pop_day_renewals h
  JOIN reseller_wallets w ON w.id=h.wallet_id AND w.tenant_id=? WHERE h.reference=?`).bind(tenant,ref)
  .first<{customer_id:number;pop_id:number;actor_id:number;days:number;charge_minor:number}>();
 const matchesReceipt=(receipt:NonNullable<Awaited<ReturnType<typeof readReceipt>>>)=>{
  if(receipt.customer_id!==client.id||receipt.pop_id!==client.pop_id||receipt.actor_id!==s.actor.staffId||receipt.days!==days||receipt.charge_minor!==charge)
   throw new Response("This renewal reference is already used.",{status:409});
  return "Client renewed.";
 };
 const prior=await readReceipt();
 if(prior)return matchesReceipt(prior);
 const quote=await quoteRenewalClient(env,s,client,days);
 if(quote.charge!==charge)throw new Response("The rate changed. Check the cost again.",{status:409});
 if(!quote.wallet)throw new Response("This POP wallet is off.",{status:409});
 try{await s.db.batch([
  s.db.prepare(`INSERT INTO pop_day_renewals(reference,customer_id,pop_id,wallet_id,days,charge_minor,parent_wallet_id,commission_minor,expiry_before,expiry_after,actor_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
   .bind(ref,quote.client.id,quote.client.pop_id,quote.wallet,days,quote.charge,quote.parentWallet,quote.commission,quote.client.expire_date,quote.after,s.actor.staffId),
  s.db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'customer.day.renew','branches','customer',?,?)")
   .bind(s.actor.staffId,String(quote.client.id),JSON.stringify({reference:ref,days,charge_minor:quote.charge,commission_minor:quote.commission,expiry_after:quote.after}))
 ]);}catch(error){
  // A simultaneous identical request may already have committed. Verify the exact immutable receipt.
  const saved=await readReceipt();
  if(saved)return matchesReceipt(saved);
  throw error;
 }
 return "Client renewed.";
}
export type Renewal={id:number;reference:string;name:string|null;client_code:string|null;pop_name:string;days:number;charge_minor:number;commission_minor:number;expiry_after:string;created_at:string;actor_name:string|null};
export type Commission={id:number;pop_name:string;ref:string;delta_minor:number;gross_minor:number;rate_bps:number|null;noted_at:string};
export async function renewalHistory(s:SuiteActor,page:number,pop:number){
 return optional(s.db.prepare(`SELECT h.id,h.reference,c.name,c.client_code,p.name AS pop_name,h.days,h.charge_minor,h.commission_minor,h.expiry_after,h.created_at,staff.name AS actor_name
  FROM pop_day_renewals h JOIN customers c ON c.id=h.customer_id JOIN pops p ON p.id=h.pop_id LEFT JOIN staff ON staff.id=h.actor_id
  WHERE ${inScope("p.branch_id","p.id")} AND (?=0 OR p.id=?) ORDER BY h.id DESC LIMIT ? OFFSET ?`).bind(...s.binds,pop,pop,PAGE_SIZE+1,(page-1)*PAGE_SIZE).all<Renewal>()).then(r=>r?.results??null);
}
export async function commissionHistory(env:AuthEnv,s:SuiteActor,page:number,pop:number){
 return (await optional(s.db.prepare(`SELECT e.id,p.name AS pop_name,e.ref,e.delta_minor,e.gross_minor,e.rate_bps,e.noted_at FROM reseller_wallet_entries e JOIN reseller_wallets w ON w.id=e.wallet_id JOIN pops p ON w.scope='pop:'||p.id
  WHERE w.tenant_id=? AND e.kind='commission' AND e.delta_minor<>0 AND ${inScope("p.branch_id","p.id")} AND (?=0 OR p.id=?) ORDER BY e.id DESC LIMIT ? OFFSET ?`)
  .bind(await installationTenant(env),...s.binds,pop,pop,PAGE_SIZE+1,(page-1)*PAGE_SIZE).all<Commission>()))?.results??[];
}
