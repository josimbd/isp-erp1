-- Additive VAT policy fields in extension tables, never customers.
ALTER TABLE customer_release_fields ADD COLUMN vat_rate_override REAL CHECK(vat_rate_override BETWEEN 0 AND 100);
ALTER TABLE customer_release_fields ADD COLUMN vat_mode_override TEXT CHECK(vat_mode_override IN ('included','excluded'));
ALTER TABLE package_configuration_details ADD COLUMN vat_mode TEXT CHECK(vat_mode IN ('included','excluded'));
ALTER TABLE invoices ADD COLUMN vat_mode TEXT CHECK(vat_mode IN ('included','excluded'));

-- The existing insert-only monthly/activation snapshots proceed through
-- base -> discount -> net -> VAT -> final amount. Refine the new VAT
-- snapshot while it is being issued, retaining both original trigger pins.
CREATE TRIGGER IF NOT EXISTS invoice_vat_policy_snapshot
AFTER UPDATE OF vat_amount ON invoices
WHEN OLD.vat_amount IS NULL AND NEW.vat_amount IS NOT NULL
 AND NEW.base_amount IS NOT NULL AND NEW.vat_mode IS NULL AND NEW.billing_period IS NOT NULL
 AND (NEW.permanent_discount_pending=1 OR substr(NEW.billing_run_id,1,11)='activation-')
 AND EXISTS(SELECT 1 FROM customer_release_fields e JOIN reseller_wallet_installation a
   ON a.singleton=1 AND a.tenant_id=e.tenant_id WHERE e.customer_id=NEW.customer_id AND e.vat_enabled=1)
BEGIN
 UPDATE invoices SET
  vat_rate=coalesce((SELECT e.vat_rate_override FROM customer_release_fields e JOIN reseller_wallet_installation a ON a.singleton=1 AND a.tenant_id=e.tenant_id WHERE e.customer_id=NEW.customer_id),NEW.vat_rate),
  vat_mode=coalesce((SELECT e.vat_mode_override FROM customer_release_fields e JOIN reseller_wallet_installation a ON a.singleton=1 AND a.tenant_id=e.tenant_id WHERE e.customer_id=NEW.customer_id),
   (SELECT p.vat_mode FROM customers c JOIN package_configuration_details p ON p.package_id=coalesce(NEW.package_id,c.package_id) WHERE c.id=NEW.customer_id),'excluded')
 WHERE id=NEW.id;
 UPDATE invoices SET net_amount=CASE WHEN vat_mode='included' THEN round(round(NEW.net_amount*100)*100/(100+vat_rate))/100.0 ELSE NEW.net_amount END WHERE id=NEW.id;
 UPDATE invoices SET vat_amount=CASE WHEN vat_mode='included' THEN round(NEW.net_amount-net_amount,2) ELSE round(round(net_amount*100)*vat_rate/100)/100.0 END WHERE id=NEW.id;
END;
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES('billing.vat.manage','billing','manage','Manage VAT presets, VAT mode and overrides');
