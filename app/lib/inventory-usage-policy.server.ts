import type {AuthEnv} from "./auth.server";
import {installationTenant} from "./installation-identity.server";
import {inventoryProjectionFilter} from "./inventory-workspace-scope.server";
import {readInventoryWorkspaceSettings,type InventoryWorkspaceSettings} from "./inventory-workspace-settings.server";

export async function inventoryPolicy(env:AuthEnv){
 const tenant=await installationTenant(env);
 return {tenant,settings:await readInventoryWorkspaceSettings(env.DB,tenant)};
}
export const inventoryUnavailable=()=>new Response(null,{status:404,headers:{"Cache-Control":"private, no-store"}});
export const blockedByInventoryPolicy=()=>new Response("This selection is no longer available in Inventory Settings.",{status:409,headers:{"Cache-Control":"private, no-store"}});
export const ispPresetCode="ISP"; // canonical key in the existing industry preset catalog
const comparable=(s:string|null|undefined)=>(s??"").trim().toLowerCase();
export function inventoryItemAllowed(policy:InventoryWorkspaceSettings,item:{id?:number;category?:string|null;unit?:string|null;industry_code?:string|null}){
 const category=policy.categories.find(c=>comparable(c.name)===comparable(item.category));
 const unit=policy.units.find(u=>comparable(u.name)===comparable(item.unit));
 return !(item.id&&policy.hiddenItemIds.includes(item.id))&&category?.active!==false&&unit?.active!==false&&
  (!policy.flags.ispOnly||category?.isp===true||item.industry_code===ispPresetCode);
}
export function inventorySerialRequirement(policy:InventoryWorkspaceSettings,category:string|null|undefined){
 return policy.flags.serialTracking&&policy.categories.some(c=>c.active&&c.serialized&&comparable(c.name)===comparable(category));
}
export function inventoryProjectionPolicy(policy:InventoryWorkspaceSettings,tenant:string,managedSchema:boolean){
 const disabled=(rows:readonly {active:boolean;name:string}[])=>JSON.stringify(rows.filter(row=>!row.active).map(row=>comparable(row.name)));
 let sql=" AND i.id NOT IN (SELECT value FROM json_each(?)) AND lower(trim(COALESCE(i.category,''))) NOT IN (SELECT value FROM json_each(?)) AND lower(trim(COALESCE(i.unit,''))) NOT IN (SELECT value FROM json_each(?))";
 const bindings=[JSON.stringify(policy.hiddenItemIds),disabled(policy.categories),disabled(policy.units)];
 if(policy.flags.ispOnly){
   sql+=" AND (lower(trim(COALESCE(i.category,''))) IN (SELECT value FROM json_each(?))";
   bindings.push(JSON.stringify(policy.categories.filter(c=>c.active&&c.isp).map(c=>comparable(c.name))));
   if(managedSchema){
     sql+=" OR EXISTS(SELECT 1 FROM inv_products p WHERE p.tenant_id=? AND p.legacy_item_id=i.id AND p.industry_code=?)";
     bindings.push(tenant,ispPresetCode);
   }
   sql+=")";
 }
 return {sql,bindings};
}
export function inventoryOpeningRequiresStockIn(policy:InventoryWorkspaceSettings,category:string|null|undefined){
 return policy.categories.some(c=>c.active&&c.serialized&&comparable(c.name)===comparable(category));
}
export async function inventoryExclusionOptions(env:AuthEnv){
 const filter=await inventoryProjectionFilter(env,"i");
 const [branches,items]=await Promise.all([
  env.DB.prepare("SELECT id,name FROM jos_inventory_branches ORDER BY name,id LIMIT 501").all<{id:number;name:string}>(),
  env.DB.prepare("SELECT i.id,i.name||CASE WHEN i.sku IS NOT NULL AND i.sku<>'' THEN ' · '||i.sku ELSE '' END AS name FROM inventory_items i WHERE 1=1"+filter.sql+" ORDER BY i.name,i.id LIMIT 501").bind(...filter.bindings).all<{id:number;name:string}>()
 ]);
 if(branches.results.length>500||items.results.length>500)throw new Response("Inventory exclusion list exceeds the safe editing limit.",{status:422});
 return {branches:branches.results,items:items.results};
}
