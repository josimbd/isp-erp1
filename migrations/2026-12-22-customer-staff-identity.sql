-- D1 permits 100 columns per table. Keep installation-local customer fields in an extension.
-- Existing names and all existing customer records remain unchanged.
CREATE TABLE IF NOT EXISTS customer_release_fields (
  customer_id INTEGER PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL CHECK(length(tenant_id)>0),
  connected_by_staff_ids TEXT CHECK(connected_by_staff_ids IS NULL OR (json_valid(connected_by_staff_ids) AND json_type(connected_by_staff_ids)='array')),
  assigned_to_staff_ids TEXT CHECK(assigned_to_staff_ids IS NULL OR (json_valid(assigned_to_staff_ids) AND json_type(assigned_to_staff_ids)='array')),
  discount_type TEXT NOT NULL DEFAULT 'fixed' CHECK(discount_type IN ('fixed','percent')),
  discount_value REAL NOT NULL DEFAULT 0 CHECK(discount_value>=0 AND (discount_type!='percent' OR discount_value<=100)),
  discount_note TEXT NOT NULL DEFAULT '' CHECK(length(discount_note)<=250),
  vat_enabled INTEGER NOT NULL DEFAULT 0 CHECK(vat_enabled IN (0,1)),
  UNIQUE(tenant_id,customer_id)
);
CREATE TRIGGER IF NOT EXISTS customer_release_fields_tenant_insert
BEFORE INSERT ON customer_release_fields
WHEN NOT EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=NEW.tenant_id)
BEGIN SELECT RAISE(ABORT,'Customer extension tenant mismatch'); END;
CREATE TRIGGER IF NOT EXISTS customer_release_fields_tenant_update
BEFORE UPDATE ON customer_release_fields
WHEN OLD.tenant_id<>NEW.tenant_id OR OLD.customer_id<>NEW.customer_id OR NOT EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=NEW.tenant_id)
BEGIN SELECT RAISE(ABORT,'Customer extension tenant mismatch'); END;
