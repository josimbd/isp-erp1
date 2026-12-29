const code=/^[A-Z0-9]{1,12}$/;
const identity=/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
type SkuInput={categoryId:string;branchId:number;categoryCode:string;brandCode:string;popCode:string};

/**
 * Exact prefix must be pre-approved, even if the user supplied all three codes.
 * Tenant and authorized branch IDs come from authenticated server context, not form data.
 * Allocation is atomic; it intentionally allows gaps and never changes existing products.
 * This does not replace product save collision handling or claim product creation.
 */
export async function allocateInventorySku(db:D1Database,tenant:string,authorizedBranches:readonly number[],input:SkuInput){
 if(typeof tenant!=="string"||!identity.test(tenant)||typeof input.categoryId!=="string"||!identity.test(input.categoryId)||!Number.isSafeInteger(input.branchId)||
    input.branchId<1||!authorizedBranches.includes(input.branchId)||
    ![input.categoryCode,input.brandCode,input.popCode].every(value=>typeof value==="string"&&code.test(value)))
   throw new Response("Invalid or unauthorized SKU allocation",{status:400});
 const prefix=[input.categoryCode,input.brandCode,input.popCode].join("-");
 const row=await db.prepare(`WITH approved AS (
  SELECT 1 FROM inv_sku_approved_prefixes p
  JOIN inv_categories c ON c.id=p.category_id AND c.tenant_id=p.tenant_id AND c.status=1
  JOIN jos_inventory_branches b ON b.id=p.branch_id AND b.active=1
  WHERE p.tenant_id=? AND p.category_id=? AND p.branch_id=?
  AND p.category_code=? AND p.brand_code=? AND p.pop_code=?
 ), existing AS (
  SELECT coalesce(max(CAST(substr(sku,-4) AS INTEGER)),0) AS high
    FROM inv_products WHERE tenant_id=? AND sku GLOB (? || '-[0-9][0-9][0-9][0-9]')
 )
 INSERT INTO inv_sku_counters(tenant_id,prefix,last_sequence)
 SELECT ?,?,existing.high+1 FROM approved, existing WHERE existing.high<9999
 ON CONFLICT(tenant_id,prefix) DO UPDATE SET
   last_sequence=max(inv_sku_counters.last_sequence+1,excluded.last_sequence)
 WHERE inv_sku_counters.last_sequence<9999
 RETURNING last_sequence`).bind(tenant,input.categoryId,input.branchId,input.categoryCode,input.brandCode,input.popCode,
    tenant,prefix,tenant,prefix).first<number>("last_sequence");
 if(typeof row!=="number"||!Number.isSafeInteger(row)||row<1||row>9999)
   throw new Response("SKU prefix unavailable or sequence exhausted",{status:409});
 return prefix+"-"+String(row).padStart(4,"0");
}
