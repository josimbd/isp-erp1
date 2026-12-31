-- Additive billing engine options. No table is dropped or rewritten and issued invoices stay unchanged.
-- Package VAT "No VAT": an exempt package keeps vat_percent=0, so the existing invoice VAT triggers issue 0 VAT.
ALTER TABLE package_configuration_details ADD COLUMN vat_exempt INTEGER NOT NULL DEFAULT 0 CHECK(vat_exempt IN (0,1));
-- Free-service ৳0 monthly records stay off until an administrator turns them on.
INSERT OR IGNORE INTO settings(key,value) VALUES('billing.free_zero_invoice','0');
