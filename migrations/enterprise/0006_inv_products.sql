CREATE TABLE IF NOT EXISTS inv_products (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES inv_settings(tenant_id),
  industry_code TEXT NOT NULL,
  source_key TEXT NOT NULL,
  sku TEXT,
  legacy_item_id INTEGER UNIQUE REFERENCES inventory_items(id),
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  unit TEXT NOT NULL,
  purchase_minor INTEGER NOT NULL CHECK(purchase_minor BETWEEN 0 AND 1000000000),
  selling_minor INTEGER NOT NULL CHECK(selling_minor BETWEEN 0 AND 1000000000),
  opening_milli INTEGER NOT NULL CHECK(opening_milli BETWEEN 0 AND 1000000000),
  branch_id INTEGER NOT NULL REFERENCES jos_inventory_branches(id),
  image_path TEXT,
  image_url TEXT,
  actor_id INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  UNIQUE(tenant_id,industry_code,source_key)
);

-- Keep the existing POS item, purchase receipt and branch ledger authoritative.
-- The added row is a tenant-scoped mapping plus editable display metadata.
CREATE TRIGGER IF NOT EXISTS inv_product_opening_receipt AFTER INSERT ON inv_products
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM jos_inventory_branches WHERE id=NEW.branch_id AND active=1)
    THEN RAISE(ABORT,'active branch required') END;
  INSERT INTO inventory_items(name,category,unit,unit_price)
    VALUES(NEW.name,NEW.category,NEW.unit,NEW.selling_minor/100.0);
  UPDATE inv_products SET legacy_item_id=last_insert_rowid() WHERE id=NEW.id AND tenant_id=NEW.tenant_id;
  INSERT INTO inventory_pos_documents(tenant_id,branch_id,ref,kind,counterparty,actor_id,digest)
    SELECT NEW.tenant_id,NEW.branch_id,NEW.id,'purchase',s.business_name,NEW.actor_id,'inv-product-opening:'||NEW.id
    FROM inv_settings s WHERE s.tenant_id=NEW.tenant_id AND NEW.opening_milli>0;
  INSERT INTO inventory_pos_lines(document_id,line_no,item_id,item_name,quantity_milli,unit_price_minor,line_minor)
    SELECT d.id,1,p.legacy_item_id,p.name,NEW.opening_milli,NEW.purchase_minor,(NEW.opening_milli*NEW.purchase_minor+500)/1000
    FROM inv_products p JOIN inventory_pos_documents d ON d.tenant_id=p.tenant_id AND d.ref=p.id
    WHERE p.id=NEW.id AND p.tenant_id=NEW.tenant_id AND NEW.opening_milli>0;
END;

CREATE TRIGGER IF NOT EXISTS inv_product_project_edit AFTER UPDATE OF name,category,unit,selling_minor ON inv_products
BEGIN
  UPDATE inventory_items SET name=NEW.name,category=NEW.category,unit=NEW.unit,unit_price=NEW.selling_minor/100.0
  WHERE id=NEW.legacy_item_id;
END;