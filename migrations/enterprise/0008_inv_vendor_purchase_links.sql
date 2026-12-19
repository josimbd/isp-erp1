-- Draft; requires reviewed POS, Enterprise 0001, and immutable accounting schema.
-- No legacy free-text counterparty data is matched, changed, or backfilled.
CREATE TABLE IF NOT EXISTS inv_vendor_purchase_links (
  tenant_id TEXT NOT NULL REFERENCES inv_settings(tenant_id),
  vendor_id TEXT NOT NULL REFERENCES inv_vendors(id),
  purchase_id INTEGER NOT NULL REFERENCES inventory_pos_documents(id),
  payable_id INTEGER UNIQUE REFERENCES accounting_vouchers(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(tenant_id,purchase_id)
);
CREATE INDEX IF NOT EXISTS inv_vendor_purchase_by_vendor
  ON inv_vendor_purchase_links(tenant_id,vendor_id,purchase_id DESC);
CREATE TRIGGER IF NOT EXISTS inv_vendor_purchase_link_scope
BEFORE INSERT ON inv_vendor_purchase_links
BEGIN
  SELECT CASE WHEN NEW.payable_id IS NOT NULL OR NOT EXISTS(
    SELECT 1 FROM inv_vendors v JOIN inventory_pos_documents p
      ON p.tenant_id=v.tenant_id AND p.id=NEW.purchase_id AND p.kind='purchase'
      WHERE v.tenant_id=NEW.tenant_id AND v.id=NEW.vendor_id AND v.status=1
  ) THEN RAISE(ABORT,'invalid vendor purchase link') END;
END;
CREATE TRIGGER IF NOT EXISTS inv_vendor_purchase_link_immutable
BEFORE UPDATE ON inv_vendor_purchase_links
BEGIN
  SELECT CASE WHEN OLD.payable_id IS NOT NULL OR NEW.payable_id IS NULL OR
    OLD.tenant_id IS NOT NEW.tenant_id OR OLD.vendor_id IS NOT NEW.vendor_id OR
    OLD.purchase_id IS NOT NEW.purchase_id OR OLD.created_at IS NOT NEW.created_at OR NOT EXISTS(
       SELECT 1 FROM accounting_vouchers a
       JOIN inventory_pos_documents p ON p.id=OLD.purchase_id AND p.tenant_id=OLD.tenant_id
       WHERE a.id=NEW.payable_id AND a.tenant_id=OLD.tenant_id AND a.kind='vendor_invoice'
         AND a.reference='inv-purchase:'||p.id AND a.counterparty=p.counterparty
         AND a.vat_minor=0 AND a.sd_minor=0 AND a.net_minor=(
           SELECT sum(l.line_minor) FROM inventory_pos_lines l WHERE l.document_id=p.id)
    ) THEN RAISE(ABORT,'immutable vendor purchase link') END;
END;
CREATE TRIGGER IF NOT EXISTS inv_vendor_purchase_link_no_delete
BEFORE DELETE ON inv_vendor_purchase_links
BEGIN SELECT RAISE(ABORT,'immutable vendor purchase link'); END;
CREATE TRIGGER IF NOT EXISTS inv_vendor_purchase_link_no_replace
BEFORE INSERT ON inv_vendor_purchase_links
WHEN EXISTS(SELECT 1 FROM inv_vendor_purchase_links old
  WHERE old.tenant_id=NEW.tenant_id AND old.purchase_id=NEW.purchase_id)
BEGIN SELECT RAISE(ABORT,'immutable vendor purchase link'); END;
