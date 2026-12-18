CREATE TABLE IF NOT EXISTS inv_customers (
  id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES inv_settings(tenant_id),
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 140),
  phone TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  customer_type TEXT NOT NULL,
  total_purchased INTEGER NOT NULL DEFAULT 0 CHECK(total_purchased>=0),
  total_paid INTEGER CHECK(total_paid>=0),
  total_due INTEGER CHECK(total_due>=0),
  sms_consent INTEGER NOT NULL DEFAULT 0 CHECK(sms_consent IN (0,1)),
  whatsapp_consent INTEGER NOT NULL DEFAULT 0 CHECK(whatsapp_consent IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(tenant_id,id),
  UNIQUE(tenant_id,phone)
);

CREATE TABLE IF NOT EXISTS inv_customer_sales (
  tenant_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  document_id INTEGER NOT NULL REFERENCES inventory_pos_documents(id),
  amount_minor INTEGER NOT NULL CHECK(amount_minor>=0),
  paid_minor INTEGER CHECK(paid_minor BETWEEN 0 AND amount_minor),
  PRIMARY KEY(tenant_id,document_id),
  FOREIGN KEY(tenant_id,customer_id) REFERENCES inv_customers(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS inv_customer_sales_lookup ON inv_customer_sales(tenant_id,customer_id,document_id);

CREATE TRIGGER IF NOT EXISTS inv_customer_sale_scope BEFORE INSERT ON inv_customer_sales
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM inventory_pos_documents d WHERE d.id=NEW.document_id AND d.tenant_id=NEW.tenant_id AND d.kind='sale')
    THEN RAISE(ABORT,'invalid CRM sale') END;
END;

CREATE TRIGGER IF NOT EXISTS inv_customer_sale_total AFTER INSERT ON inv_customer_sales
BEGIN
  UPDATE inv_customers SET total_purchased=total_purchased+NEW.amount_minor,
    total_paid=CASE WHEN NEW.paid_minor IS NULL OR (total_paid IS NULL AND EXISTS(SELECT 1 FROM inv_customer_sales x WHERE x.tenant_id=NEW.tenant_id AND x.customer_id=NEW.customer_id AND x.paid_minor IS NULL)) THEN NULL ELSE COALESCE(total_paid,0)+NEW.paid_minor END,
    total_due=CASE WHEN NEW.paid_minor IS NULL OR (total_due IS NULL AND EXISTS(SELECT 1 FROM inv_customer_sales x WHERE x.tenant_id=NEW.tenant_id AND x.customer_id=NEW.customer_id AND x.paid_minor IS NULL)) THEN NULL ELSE COALESCE(total_due,0)+NEW.amount_minor-NEW.paid_minor END
    WHERE tenant_id=NEW.tenant_id AND id=NEW.customer_id;
END;

CREATE TABLE IF NOT EXISTS inv_customer_sale_line_details (
  tenant_id TEXT NOT NULL,
  document_id INTEGER NOT NULL,
  line_no INTEGER NOT NULL,
  is_gift INTEGER NOT NULL CHECK(is_gift IN (0,1)),
  warranty_name TEXT,
  warranty_expires_on TEXT,
  PRIMARY KEY(tenant_id,document_id,line_no),
  FOREIGN KEY(tenant_id,document_id) REFERENCES inv_customer_sales(tenant_id,document_id),
  FOREIGN KEY(document_id,line_no) REFERENCES inventory_pos_lines(document_id,line_no)
);

CREATE TABLE IF NOT EXISTS inv_receipt_branding (
  tenant_id TEXT PRIMARY KEY NOT NULL REFERENCES inv_settings(tenant_id),
  primary_color TEXT NOT NULL,
  header_text TEXT NOT NULL,
  footer_text TEXT NOT NULL,
  logo_asset TEXT NOT NULL,
  revision TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS inv_campaign_deliveries (
  tenant_id TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  actor_id INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('claimed','accepted','unknown','skipped')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(tenant_id,campaign_id,customer_id),
  FOREIGN KEY(tenant_id,customer_id) REFERENCES inv_customers(tenant_id,id)
);