export const releaseTenantSql="(SELECT tenant_id FROM reseller_wallet_installation WHERE singleton=1)";
export const releaseFields=["connected_by_staff_ids","assigned_to_staff_ids","discount_type","discount_value","discount_note","vat_enabled"] as const;
export const releaseFieldDefaults={connected_by_staff_ids:null,assigned_to_staff_ids:null,discount_type:"fixed",discount_value:0,discount_note:"",vat_enabled:0} as const;
export function releaseFieldSql(field:typeof releaseFields[number]){
  const fallback=releaseFieldDefaults[field];
  return `coalesce((SELECT e.${field} FROM customer_release_fields e WHERE e.customer_id=c.id AND e.tenant_id=${releaseTenantSql}),${fallback===null?"NULL":JSON.stringify(fallback).replace(/^"|"$/g,"'")})`;
}
