import {cleanField} from "./enterprise-inventory.server";
import {fixedProductField} from "./inventory-products.server";

// This namespace is intentionally rejected by validIndustryCode; it is not an entitlement.
export const manualInventoryIndustryCode = "__JOS_MANUAL__";
type Scope = {tenant:string; actor:number; branch:number};
type Product = {
 id:string; legacy_item_id:number|null; name:string; category:string; unit:string; sku:string|null;
 purchase_minor:number; selling_minor:number; actor_id:number; branch_id:number;
};

/** The caller must establish actor RBAC and authorized branch membership before calling. */
export async function createManualInventoryProduct(db:D1Database,{tenant,actor,branch}:Scope,form:FormData){
 if(!tenant||!Number.isSafeInteger(actor)||actor<1||!Number.isSafeInteger(branch)||branch<1)
  throw new Response("Inventory scope unavailable",{status:403});
 const ref=cleanField(form,"ref",36).toLowerCase();
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(ref))
  throw new Response("Invalid product reference",{status:400});
 const name=cleanField(form,"name",140),category=cleanField(form,"category",140),unit=cleanField(form,"unit",80);
 const sku=cleanField(form,"sku",80,false)||null;
 const purchase=fixedProductField(form.get("purchase"),2),selling=fixedProductField(form.get("selling"),2);
 const [inserted,,readback]=await db.batch<Product>([
  db.prepare(`INSERT INTO inv_products(id,tenant_id,industry_code,source_key,sku,name,category,unit,
    purchase_minor,selling_minor,opening_milli,branch_id,actor_id)
   SELECT ?,?,?,?,?,?,?,?,?,?,0,?,? WHERE EXISTS(SELECT 1 FROM jos_inventory_branches WHERE id=? AND active=1)
   ON CONFLICT(tenant_id,industry_code,source_key) DO NOTHING`)
   .bind(crypto.randomUUID(),tenant,manualInventoryIndustryCode,ref,sku,name,category,unit,purchase,selling,branch,actor,branch),
  db.prepare(`INSERT INTO inv_audit_logs(id,tenant_id,user_id,action,entity_type,entity_id)
   SELECT ?,?,?,'create','inventory_manual_product',id FROM inv_products
   WHERE tenant_id=? AND industry_code=? AND source_key=? AND changes()=1`)
   .bind(crypto.randomUUID(),tenant,actor,tenant,manualInventoryIndustryCode,ref),
  db.prepare(`SELECT p.id,p.legacy_item_id,p.name,p.category,p.unit,p.sku,p.purchase_minor,p.selling_minor,p.actor_id,p.branch_id
   FROM inv_products p WHERE p.tenant_id=? AND p.industry_code=? AND p.source_key=?
   AND EXISTS(SELECT 1 FROM jos_inventory_branches WHERE id=? AND active=1)`)
   .bind(tenant,manualInventoryIndustryCode,ref,branch),
 ]);
 if(!inserted.success||!readback.success)throw new Response("Inventory write unavailable",{status:503});
 const item=readback.results[0];
 if(!item)throw new Response("Inventory branch unavailable",{status:404});
 if(item.actor_id!==actor||item.branch_id!==branch||item.name!==name||item.category!==category||
    item.unit!==unit||item.sku!==sku||item.purchase_minor!==purchase||item.selling_minor!==selling)
  throw new Response("Product reference already used",{status:409});
 if(item.legacy_item_id===null)throw new Response("Inventory projection unavailable",{status:503});
 return {created:inserted.meta.changes===1,productId:item.id,legacyItemId:item.legacy_item_id};
}
