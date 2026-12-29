-- Review only: requires both approved activation and permanent-discount schemas.
-- Existing activation trigger does not supply the recurring snapshot marker.
-- Snapshot only new activation invoices; never update existing invoice rows.
-- Use the same integer-paisa discount and VAT policy as monthly generation.
CREATE TRIGGER IF NOT EXISTS permanent_activation_invoice_snapshot
AFTER INSERT ON invoices
WHEN NEW.permanent_discount_pending=0 AND NEW.billing_period IS NOT NULL AND NEW.base_amount IS NULL
  AND substr(NEW.billing_run_id,1,11)='activation-'
BEGIN
  UPDATE invoices SET base_amount=round(NEW.amount,2),
    discount_amount=coalesce((SELECT min(round(NEW.amount*100),case e.discount_type when 'percent' then round(round(NEW.amount*100)*e.discount_value/100) else round(e.discount_value*100) end)/100.0
      FROM customers c JOIN customer_release_fields e ON e.customer_id=c.id AND e.tenant_id=(SELECT tenant_id FROM reseller_wallet_installation WHERE singleton=1) WHERE c.id=NEW.customer_id),0),
    net_tariff_verified=CASE WHEN EXISTS(SELECT 1 FROM customers c JOIN customer_release_fields e ON e.customer_id=c.id AND e.tenant_id=(SELECT tenant_id FROM reseller_wallet_installation WHERE singleton=1) WHERE c.id=NEW.customer_id AND e.vat_enabled=1) OR EXISTS(SELECT 1 FROM reseller_wallet_installation a JOIN settings s ON s.key='btrc.verified-net-tariff.v1.'||a.tenant_id AND s.value='1' WHERE a.singleton=1) THEN 1 ELSE 0 END,
    vat_rate=coalesce((SELECT CASE WHEN e.vat_enabled=1 THEN p.vat_percent ELSE 0 END
      FROM customers c JOIN customer_release_fields e ON e.customer_id=c.id AND e.tenant_id=(SELECT tenant_id FROM reseller_wallet_installation WHERE singleton=1) LEFT JOIN package_configuration_details p ON p.package_id=coalesce(NEW.package_id,c.package_id)
      WHERE c.id=NEW.customer_id),0)
    WHERE id=NEW.id;
  UPDATE invoices SET net_amount=round(max(0,base_amount-discount_amount),2) WHERE id=NEW.id;
  UPDATE invoices SET vat_amount=round(round(net_amount*100)*vat_rate/100)/100.0 WHERE id=NEW.id;
  UPDATE invoices SET amount=round(net_amount+vat_amount,2),
    permanent_discount_pending=0,
    status=CASE WHEN net_amount+vat_amount=0 THEN 'paid' ELSE NEW.status END
    WHERE id=NEW.id;
END;
