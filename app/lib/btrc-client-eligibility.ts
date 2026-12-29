import {releaseFieldSql} from "./customer-release-fields";
// Shared current subscriber eligibility. Customers have installation-local IDs;
// the exclusion key is derived from the existing installation authority rather
// than assuming a customers.tenant_id column. Existing snapshots never use a
// mutable setting during reads.
export const confirmedSyntheticKeyPrefix="btrc.confirmed-synthetic.v1.";
export const confirmedSyntheticExclusionSql=`NOT EXISTS(
 SELECT 1 FROM json_each(COALESCE((
  SELECT s.value FROM reseller_wallet_installation authority
  JOIN settings s ON s.key='${confirmedSyntheticKeyPrefix}'||authority.tenant_id
  WHERE authority.singleton=1
 ),'[]')) verified
 WHERE json_extract(verified.value,'$.customer_id')=c.id
 AND json_extract(verified.value,'$.client_code')=c.client_code COLLATE BINARY
)`;
export const validActivationSql="length(c.connection_date)=10 AND date(c.connection_date,'+0 days')=c.connection_date";

// Legacy tariffs have no persisted VAT breakdown. Only an explicit verified
// installation-level tax-exclusive tariff designation allows them to populate
// the regulator's net-price field. Never guess a VAT rate or coerce unknown to zero.
export const netTariffKeyPrefix="btrc.verified-net-tariff.v1.";
export const verifiedNetTariffSql=`CASE WHEN EXISTS(
 SELECT 1 FROM reseller_wallet_installation authority
 JOIN settings s ON s.key='${netTariffKeyPrefix}'||authority.tenant_id AND s.value='1'
 WHERE authority.singleton=1
) THEN c.monthly_bill ELSE NULL END`;

/** For a new snapshot, preserve the issued month's certified tariff even after client settings change. */
export async function btrcMonthlyNetSql(db:{prepare(sql:string):{all<T>():Promise<{results?:T[]}>}}){
 const cols=await db.prepare("SELECT count(*) AS n FROM pragma_table_info('invoices') WHERE name IN ('net_amount','net_tariff_verified')").all<{n:number}>();
 if(cols.results?.[0]?.n!==2)return null;
 return `CASE WHEN EXISTS(SELECT 1 FROM invoices i WHERE i.customer_id=c.id AND i.billing_period=? AND i.archived_at IS NULL AND lower(i.status) NOT IN ('cancelled','canceled') AND i.net_amount IS NOT NULL) THEN (SELECT CASE WHEN i.net_tariff_verified=1 THEN i.net_amount ELSE NULL END FROM invoices i WHERE i.customer_id=c.id AND i.billing_period=? AND i.archived_at IS NULL AND lower(i.status) NOT IN ('cancelled','canceled') AND i.net_amount IS NOT NULL ORDER BY i.id DESC LIMIT 1) ELSE CASE WHEN ${releaseFieldSql("discount_value")}>0 OR ${releaseFieldSql("vat_enabled")}=1 THEN NULL ELSE ${verifiedNetTariffSql} END END`;
}

/** An optional gross price is evidence only for one certified issued invoice. */
export async function btrcMonthlyGrossSql(db:{prepare(sql:string):{all<T>():Promise<{results?:T[]}>}}){
 const cols=await db.prepare("SELECT count(*) AS n FROM pragma_table_info('invoices') WHERE name IN ('billing_period','amount','net_amount','vat_amount','vat_rate','net_tariff_verified','archived_at','status')").all<{n:number}>();
 if(cols.results?.[0]?.n!==8)return null;
 const criteria="i.customer_id=c.id AND i.billing_period=? AND i.archived_at IS NULL AND lower(i.status) NOT IN ('cancelled','canceled')";
 const mode=await db.prepare("SELECT count(*) AS n FROM pragma_table_info('invoices') WHERE name='vat_mode'").all<{n:number}>();
 const vatEquation=mode.results?.[0]?.n===1?"CASE WHEN i.vat_mode='included' THEN i.net_amount=round(round(i.amount*100)*100/(100+i.vat_rate))/100.0 ELSE i.vat_amount=round(round(i.net_amount*100)*i.vat_rate/100)/100.0 END":"i.vat_amount=round(round(i.net_amount*100)*i.vat_rate/100)/100.0";
 return `CASE WHEN (SELECT COUNT(*) FROM invoices i WHERE ${criteria})=1 THEN (
  SELECT i.amount FROM invoices i WHERE ${criteria} AND i.net_tariff_verified=1
  AND typeof(i.net_amount) IN ('real','integer') AND typeof(i.vat_amount) IN ('real','integer')
  AND typeof(i.vat_rate) IN ('real','integer') AND typeof(i.amount) IN ('real','integer')
  AND i.net_amount BETWEEN 0 AND 1000000000 AND i.vat_amount BETWEEN 0 AND 1000000000
  AND i.vat_rate BETWEEN 0 AND 100 AND i.amount=round(i.amount,2) AND i.net_amount=round(i.net_amount,2)
  AND ${vatEquation}
  AND i.amount=round(i.net_amount+i.vat_amount,2)
 ) ELSE NULL END`;
}
