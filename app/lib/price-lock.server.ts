import {headquarters} from "./package-network.server";
import type {StaffSession} from "./auth.server";
import {retailPriceJoins} from "./customer-package-price.server";
import {permanentDiscountPreview,type PermanentDiscount} from "./billing-discount";

/** Buy rate a POP pays the main ISP. NULL means no buy rate applies. */
export const buyRateSql=`CASE WHEN COALESCE(pop_rate.use_global,branch_rate.use_global,0)=1 THEN global_rate.buy_minor
 ELSE COALESCE(pop_rate.buy_minor,branch_rate.buy_minor,global_rate.buy_minor) END`;
/** An own POP buys nothing unless it has its own rate. */
const lockedRateSql=`CASE WHEN owner_pop.pop_mode IN ('mac_reseller','bw_reseller','sub_isp') THEN ${buyRateSql}
 WHEN pop_rate.use_global=0 THEN pop_rate.buy_minor END`;
type Price={packageId:number|null;routerId?:number|null;amount:number};
/** Returns the buy rate in BDT when the price is below it. */
export async function belowBuyRate(db:D1Database,{packageId,routerId,amount}:Price):Promise<number|null>{
 if(!packageId)return null;
 try{
  const row=await db.prepare(`SELECT ${lockedRateSql} AS floor FROM packages p
   LEFT JOIN erp_mikrotik_routers r ON r.id=COALESCE(NULLIF(?,0),p.mikrotik_router_id) ${retailPriceJoins} WHERE p.id=?`)
   .bind(routerId??null,packageId).first<{floor:number|null}>();
  return row?.floor!=null&&Math.round(amount*100)<row.floor?row.floor/100:null;
 }catch(error){if(/no such (table|column)/i.test(String(error)))return null;throw error;}
}
/** Clients whose own POP would sell this package below its buy rate. */
export async function clientsBelowBuyRate(db:D1Database,ids:number[],packageId:number,amount:number){
 try{
  const row=await db.prepare(`SELECT COUNT(*) AS n FROM customers c JOIN packages p ON p.id=?
   LEFT JOIN erp_mikrotik_routers r ON r.id=COALESCE(NULLIF(c.mikrotik_router_id,0),p.mikrotik_router_id) ${retailPriceJoins}
   WHERE c.id IN (SELECT value FROM json_each(?)) AND ${lockedRateSql}>?`)
   .bind(packageId,JSON.stringify(ids),Math.round(amount*100)).first<{n:number}>();
  return Number(row?.n||0);
 }catch(error){if(/no such (table|column)/i.test(String(error)))return 0;throw error;}
}
export async function mayOverridePrice(db:D1Database,actor:StaffSession){
 return actor.role==="super_admin"&&headquarters(db,actor);
}
export const priceLockMessage=(floor:number,superAdmin:boolean)=>`Sell price cannot be below the POP buy rate (৳${floor.toFixed(2)}). `+
 (superAdmin?"Tick the price lock override to continue.":"Only the ISP Super Admin can override this.");
/** Error text when the price is locked, or null when it may be saved. */
export async function priceLockError(db:D1Database,actor:StaffSession,price:Price,override:boolean){
 const floor=await belowBuyRate(db,price);
 if(floor===null)return null;
 const allowed=await mayOverridePrice(db,actor);
 return allowed&&override?null:priceLockMessage(floor,allowed);
}
/** Checks the same reviewed rows that the import is about to write. */
export async function importBelowBuyRate(db:D1Database,plan:{sql:string;args:(string|number|null)[]},routerId:number|null){
 try{
  const row=await db.prepare(`SELECT COUNT(*) AS n FROM (${plan.sql}) x JOIN packages p ON p.id=x.package_id
   LEFT JOIN erp_mikrotik_routers r ON r.id=COALESCE(?,p.mikrotik_router_id) ${retailPriceJoins}
   WHERE (x.decision='create' OR (x.decision='update' AND json_extract(x.payload,'$.monthly_bill') IS NOT NULL))
   AND ${lockedRateSql}>ROUND(COALESCE(json_extract(x.payload,'$.monthly_bill'),p.price)*100)`).bind(...plan.args,routerId).first<{n:number}>();
  return Number(row?.n||0)>0;
 }catch(error){if(/no such (table|column)/i.test(String(error)))return false;throw error;}
}
/** A permanent discount counts against the price lock. */
export function netMonthlyBill(amount:number,rule?:PermanentDiscount|null){
 if(!rule?.discount_value)return amount;
 const {base,discount}=permanentDiscountPreview(amount,rule);
 return base-discount;
}
