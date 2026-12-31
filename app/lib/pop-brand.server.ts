import {CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL} from "./db";
import {optional} from "./branch-suite.server";
import type {PrintedBrand} from "./invoice-presentation";

/** White-label heading for clients of a POP that has its own logo. Other clients keep the company heading. */
export async function popBrands(db:D1Database,brand:PrintedBrand,by:"invoice"|"customer",ids:number[]):Promise<Record<string,PrintedBrand>>{
 const rows=(await optional(db.prepare(`SELECT ${by==="invoice"?"i.id":"c.id"} AS id,pop.name,pop.address,pop.phone,f.logo_asset AS logo
  FROM json_each(?) wanted ${by==="invoice"?"JOIN invoices i ON i.id=wanted.value JOIN customers c ON c.id=i.customer_id":"JOIN customers c ON c.id=wanted.value"}
  LEFT JOIN packages p ON p.id=c.package_id JOIN erp_mikrotik_routers directory_router ON ${CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL}
  JOIN pops pop ON pop.id=directory_router.pop_id JOIN pop_profiles f ON f.pop_id=pop.id WHERE f.logo_asset IS NOT NULL`)
  .bind(JSON.stringify(ids)).all<{id:number;name:string;address:string|null;phone:string|null;logo:string}>()))?.results??[];
 return Object.fromEntries(rows.map(row=>[row.id,{...brand,showLogo:true,logo:"/ui-assets/"+row.logo,companyName:row.name,address:[row.address,row.phone].filter(Boolean).join("\n"),document:null}]));
}
export const isPopLogo=async(db:D1Database,asset:string)=>!!await optional(db.prepare("SELECT 1 FROM pop_profiles WHERE logo_asset=?").bind(asset).first());
