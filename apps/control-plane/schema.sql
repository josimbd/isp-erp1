-- Apply ONLY to a newly provisioned, isolated platform control-plane database.
-- This is intentionally outside the ERP migrations directory.
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS saas_tenants (
  tenant_id TEXT PRIMARY KEY NOT NULL CHECK(length(tenant_id) BETWEEN 1 AND 63 AND tenant_id NOT GLOB '*[^a-z0-9-]*' AND substr(tenant_id,1,1) <> '-' AND substr(tenant_id,-1,1) <> '-'),
  display_name TEXT NOT NULL CHECK(length(trim(display_name)) BETWEEN 1 AND 120),
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','active','suspended')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS saas_domains (
  hostname TEXT PRIMARY KEY NOT NULL CHECK(length(hostname) BETWEEN 3 AND 253 AND hostname=lower(hostname) AND hostname NOT GLOB '*[^a-z0-9.-]*' AND instr(hostname,'.')>0 AND substr(hostname,-1,1)<>'.'),
  tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
  verified_at_ms INTEGER CHECK(verified_at_ms IS NULL OR (typeof(verified_at_ms)='integer' AND verified_at_ms>0))
);
-- No secrets or customer data in this registry. References are not credentials.
CREATE TABLE IF NOT EXISTS saas_resource_assignments (
  kind TEXT NOT NULL CHECK(kind IN ('worker','d1','kv','r2','credential_scope','android_app')),
  resource_id TEXT NOT NULL CHECK(length(resource_id) BETWEEN 1 AND 200 AND resource_id=trim(resource_id) AND resource_id=lower(resource_id) AND resource_id NOT GLOB '*[^a-z0-9._-]*'),
  tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
  PRIMARY KEY(kind,resource_id)
);
CREATE TABLE IF NOT EXISTS saas_licenses (
  tenant_id TEXT PRIMARY KEY NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
  term TEXT NOT NULL CHECK(term IN ('trial','monthly','yearly','lifetime','custom')),
  starts_at_ms INTEGER NOT NULL CHECK(typeof(starts_at_ms)='integer' AND starts_at_ms>=0 AND starts_at_ms<=9007199254740991),
  expires_at_ms INTEGER CHECK(expires_at_ms IS NULL OR (typeof(expires_at_ms)='integer' AND expires_at_ms>starts_at_ms AND expires_at_ms<=9007199254740991)),
  CHECK((term='lifetime' AND expires_at_ms IS NULL) OR (term<>'lifetime' AND expires_at_ms IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS saas_module_catalog (
  module_key TEXT PRIMARY KEY NOT NULL
);
INSERT OR IGNORE INTO saas_module_catalog(module_key) VALUES
 ('dashboard'),('clients'),('billing'),('payments'),('mikrotik'),('pppoe_monitoring'),
 ('olt_onu'),('switch_monitoring'),('btrc_logs'),('collector'),('hrm'),('accounting'),
 ('branches'),('customer_portal'),('mobile'),('notifications'),('ai_support'),
 ('backup_restore'),('branding'),('white_label_app'),('inventory'),('support'),('reseller'),('fiber'),('vas');
CREATE TABLE IF NOT EXISTS saas_module_grants (
  tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
  module_key TEXT NOT NULL REFERENCES saas_module_catalog(module_key) ON DELETE RESTRICT,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(typeof(enabled)='integer' AND enabled IN (0,1)),
  PRIMARY KEY(tenant_id,module_key)
);
CREATE TABLE IF NOT EXISTS saas_limits (
  tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
  resource_key TEXT NOT NULL CHECK(resource_key IN ('clients','staff','routers','olts','switches')),
  max_count INTEGER CHECK(max_count IS NULL OR (typeof(max_count)='integer' AND max_count>=0 AND max_count<=9007199254740991)),
  PRIMARY KEY(tenant_id,resource_key)
);
CREATE TABLE IF NOT EXISTS saas_control_audit (
  audit_id INTEGER PRIMARY KEY,
  actor_subject TEXT NOT NULL CHECK(length(trim(actor_subject)) BETWEEN 1 AND 256),
  tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
  action TEXT NOT NULL CHECK(length(trim(action)) BETWEEN 1 AND 100),
  request_id TEXT NOT NULL UNIQUE CHECK(length(trim(request_id)) BETWEEN 1 AND 128),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER IF NOT EXISTS saas_audit_no_update BEFORE UPDATE ON saas_control_audit BEGIN
 SELECT RAISE(ABORT,'audit records are immutable');
END;
CREATE TRIGGER IF NOT EXISTS saas_audit_no_delete BEFORE DELETE ON saas_control_audit BEGIN
 SELECT RAISE(ABORT,'audit records are immutable');
END;
CREATE INDEX IF NOT EXISTS saas_domain_tenant_idx ON saas_domains(tenant_id);
CREATE INDEX IF NOT EXISTS saas_resource_tenant_idx ON saas_resource_assignments(tenant_id);
CREATE INDEX IF NOT EXISTS saas_audit_tenant_idx ON saas_control_audit(tenant_id,audit_id);

-- Versioned, append-only snapshots of draft settings. Never activates a tenant.
CREATE TABLE IF NOT EXISTS saas_pending_config_revisions (
  tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991),
  actor_subject TEXT NOT NULL CHECK(length(trim(actor_subject)) BETWEEN 1 AND 256),
  snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json) AND length(snapshot_json)<=16384),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(tenant_id,revision)
);
CREATE TRIGGER IF NOT EXISTS saas_pending_config_no_update BEFORE UPDATE ON saas_pending_config_revisions BEGIN
 SELECT RAISE(ABORT,'configuration revisions are immutable');
END;
CREATE TRIGGER IF NOT EXISTS saas_pending_config_no_delete BEFORE DELETE ON saas_pending_config_revisions BEGIN
 SELECT RAISE(ABORT,'configuration revisions are immutable');
END;

-- Central payment entitlement policy. Missing grants deny access. No secrets here.
CREATE TABLE IF NOT EXISTS saas_payment_grants (
 tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 grant_key TEXT NOT NULL CHECK(grant_key IN ('gateway.bkash','gateway.bkash_paybill','gateway.nagad','gateway.nagad_paybill','gateway.upay','gateway.sslcommerz','gateway.rocket','gateway.merchant_webhook','feature.configure_credentials','feature.live_mode','feature.auto_settlement_renewal','feature.paybill_webhook','feature.manual_approval')),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(typeof(enabled)='integer' AND enabled IN (0,1)),
 PRIMARY KEY(tenant_id,grant_key)
);


-- SaaS commercial CRM foundation. Apply only in the isolated control-plane DB.
-- The configured catalog owner is an existing registry tenant, not a magic tenant ID.
-- Branding revisions are DRAFTS; only a separately verified DNS/TLS activation may
-- make a host routable. No payment credential or provider callback is stored here.
CREATE TABLE IF NOT EXISTS platform_branding_settings (
 tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision>0),
 platform_name TEXT NOT NULL CHECK(length(trim(platform_name)) BETWEEN 1 AND 120),
 light_logo TEXT NOT NULL DEFAULT '' CHECK(length(light_logo)<=2048),
 dark_logo TEXT NOT NULL DEFAULT '' CHECK(length(dark_logo)<=2048),
 favicon TEXT NOT NULL DEFAULT '' CHECK(length(favicon)<=2048),
 primary_color TEXT NOT NULL CHECK(length(primary_color)=7 AND substr(primary_color,1,1)='#' AND substr(primary_color,2) NOT GLOB '*[^0-9a-fA-F]*'),
 secondary_color TEXT NOT NULL CHECK(length(secondary_color)=7 AND substr(secondary_color,1,1)='#' AND substr(secondary_color,2) NOT GLOB '*[^0-9a-fA-F]*'),
 primary_domain TEXT NOT NULL CHECK(length(primary_domain) BETWEEN 3 AND 253 AND primary_domain=lower(primary_domain) AND primary_domain NOT GLOB '*[^a-z0-9.-]*' AND instr(primary_domain,'.')>0),
 wildcard_suffix TEXT NOT NULL CHECK(length(wildcard_suffix) BETWEEN 3 AND 251 AND wildcard_suffix=lower(wildcard_suffix) AND wildcard_suffix NOT GLOB '*[^a-z0-9.-]*' AND instr(wildcard_suffix,'.')>0),
 actor_subject TEXT NOT NULL CHECK(length(trim(actor_subject)) BETWEEN 1 AND 256),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,revision)
);
CREATE TRIGGER IF NOT EXISTS platform_branding_no_update BEFORE UPDATE ON platform_branding_settings BEGIN SELECT RAISE(ABORT,'branding revisions are immutable'); END;
CREATE TRIGGER IF NOT EXISTS platform_branding_no_delete BEFORE DELETE ON platform_branding_settings BEGIN SELECT RAISE(ABORT,'branding revisions are immutable'); END;

-- Catalog entries belong to the configured platform issuer. Tenant-facing reads
-- must select only that issuer's published entries, never a client-provided issuer.
CREATE TABLE IF NOT EXISTS saas_services (
 tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 service_id TEXT NOT NULL CHECK(length(service_id) BETWEEN 1 AND 63 AND service_id NOT GLOB '*[^a-z0-9-]*'),
 name_en TEXT NOT NULL CHECK(length(trim(name_en)) BETWEEN 1 AND 120),
 name_bn TEXT NOT NULL CHECK(length(trim(name_bn)) BETWEEN 1 AND 120),
 icon TEXT NOT NULL DEFAULT '' CHECK(length(icon)<=80),
 description_en TEXT NOT NULL DEFAULT '' CHECK(length(description_en)<=2000),
 description_bn TEXT NOT NULL DEFAULT '' CHECK(length(description_bn)<=2000),
 feature_keys_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(feature_keys_json) AND json_type(feature_keys_json)='array' AND length(feature_keys_json)<=4096),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(typeof(enabled)='integer' AND enabled IN (0,1)),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(typeof(revision)='integer' AND revision>0),
 PRIMARY KEY(tenant_id,service_id)
);
CREATE TABLE IF NOT EXISTS saas_service_plans (
 tenant_id TEXT NOT NULL,
 service_id TEXT NOT NULL,
 plan_id TEXT NOT NULL CHECK(length(plan_id) BETWEEN 1 AND 63 AND plan_id NOT GLOB '*[^a-z0-9-]*'),
 name_en TEXT NOT NULL CHECK(length(trim(name_en)) BETWEEN 1 AND 120),
 name_bn TEXT NOT NULL CHECK(length(trim(name_bn)) BETWEEN 1 AND 120),
 billing_cycle TEXT NOT NULL CHECK(billing_cycle IN ('monthly','yearly')),
 currency TEXT NOT NULL CHECK(length(currency)=3 AND currency NOT GLOB '*[^A-Z]*'),
 price_minor INTEGER NOT NULL CHECK(typeof(price_minor)='integer' AND price_minor BETWEEN 0 AND 9007199254740991),
 client_limit INTEGER CHECK(client_limit IS NULL OR (typeof(client_limit)='integer' AND client_limit BETWEEN 0 AND 9007199254740991)),
 trial_days INTEGER NOT NULL DEFAULT 0 CHECK(typeof(trial_days)='integer' AND trial_days BETWEEN 0 AND 366),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(typeof(enabled)='integer' AND enabled IN (0,1)),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(typeof(revision)='integer' AND revision>0),
 PRIMARY KEY(tenant_id,service_id,plan_id),
 FOREIGN KEY(tenant_id,service_id) REFERENCES saas_services(tenant_id,service_id) ON DELETE RESTRICT
);

-- Business profiles are owned by an existing tenant; they are not a second tenant
-- registry and do not provision resources, activate modules or verify a domain.
CREATE TABLE IF NOT EXISTS saas_client_businesses (
 tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 business_id TEXT NOT NULL CHECK(length(business_id) BETWEEN 1 AND 128),
 display_name TEXT NOT NULL CHECK(length(trim(display_name)) BETWEEN 1 AND 120),
 slug TEXT NOT NULL UNIQUE CHECK(length(slug) BETWEEN 1 AND 63 AND slug NOT GLOB '*[^a-z0-9-]*' AND substr(slug,1,1)<>'-' AND substr(slug,-1,1)<>'-'),
 logo_asset_key TEXT NOT NULL DEFAULT '' CHECK(length(logo_asset_key)<=256),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,business_id)
);
CREATE TABLE IF NOT EXISTS saas_subscriptions (
 tenant_id TEXT NOT NULL,
 subscription_id TEXT NOT NULL CHECK(length(subscription_id) BETWEEN 1 AND 128),
 business_id TEXT NOT NULL,
 catalog_tenant_id TEXT NOT NULL,
 service_id TEXT NOT NULL,
 plan_id TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','active','expired','cancelled')),
 valid_until_ms INTEGER CHECK(valid_until_ms IS NULL OR (typeof(valid_until_ms)='integer' AND valid_until_ms BETWEEN 1 AND 8640000000000000)),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK(status<>'active' OR valid_until_ms IS NOT NULL),
 PRIMARY KEY(tenant_id,subscription_id),
 UNIQUE(tenant_id,business_id,catalog_tenant_id,service_id),
 FOREIGN KEY(tenant_id,business_id) REFERENCES saas_client_businesses(tenant_id,business_id) ON DELETE RESTRICT,
 FOREIGN KEY(catalog_tenant_id,service_id,plan_id) REFERENCES saas_service_plans(tenant_id,service_id,plan_id) ON DELETE RESTRICT
);
-- Commercial invoices are distinct from ISP customer invoices. No shared customer
-- invoice ID, provider transaction or settlement mapping is implied by this table.
CREATE TABLE IF NOT EXISTS saas_invoices (
 tenant_id TEXT NOT NULL,
 invoice_id TEXT NOT NULL CHECK(length(invoice_id) BETWEEN 1 AND 128),
 subscription_id TEXT NOT NULL,
 amount_minor INTEGER NOT NULL CHECK(typeof(amount_minor)='integer' AND amount_minor BETWEEN 0 AND 9007199254740991),
 currency TEXT NOT NULL CHECK(length(currency)=3 AND currency NOT GLOB '*[^A-Z]*'),
 billing_cycle TEXT NOT NULL CHECK(billing_cycle IN ('monthly','yearly')),
 period_start_ms INTEGER NOT NULL CHECK(typeof(period_start_ms)='integer' AND period_start_ms>=0),
 period_end_ms INTEGER NOT NULL CHECK(typeof(period_end_ms)='integer' AND period_end_ms>period_start_ms AND period_end_ms<=8640000000000000),
 due_at_ms INTEGER NOT NULL CHECK(typeof(due_at_ms)='integer' AND due_at_ms BETWEEN 1 AND 8640000000000000),
 status TEXT NOT NULL DEFAULT 'unpaid' CHECK(status IN ('unpaid','paid','void')),
 paid_at_ms INTEGER CHECK(paid_at_ms IS NULL OR (typeof(paid_at_ms)='integer' AND paid_at_ms BETWEEN 1 AND 8640000000000000)),
 CHECK((status='paid' AND paid_at_ms IS NOT NULL) OR (status<>'paid' AND paid_at_ms IS NULL)),
 PRIMARY KEY(tenant_id,invoice_id),
 UNIQUE(tenant_id,subscription_id,period_start_ms,period_end_ms),
 FOREIGN KEY(tenant_id,subscription_id) REFERENCES saas_subscriptions(tenant_id,subscription_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS saas_invoice_due_idx ON saas_invoices(tenant_id,status,due_at_ms);

CREATE TABLE IF NOT EXISTS saas_support_tickets (
 tenant_id TEXT NOT NULL,
 ticket_id TEXT NOT NULL CHECK(length(ticket_id) BETWEEN 1 AND 128),
 business_id TEXT NOT NULL,
 category TEXT NOT NULL CHECK(length(trim(category)) BETWEEN 1 AND 120),
 subject TEXT NOT NULL CHECK(length(trim(subject)) BETWEEN 1 AND 200),
 status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','waiting','closed')),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,ticket_id),
 FOREIGN KEY(tenant_id,business_id) REFERENCES saas_client_businesses(tenant_id,business_id) ON DELETE RESTRICT
);
CREATE TABLE IF NOT EXISTS saas_ticket_replies (
 tenant_id TEXT NOT NULL,
 ticket_id TEXT NOT NULL,
 reply_id TEXT NOT NULL CHECK(length(reply_id) BETWEEN 1 AND 128),
 actor_subject TEXT NOT NULL CHECK(length(trim(actor_subject)) BETWEEN 1 AND 256),
 body TEXT NOT NULL CHECK(length(trim(body)) BETWEEN 1 AND 8000),
 attachment_key TEXT NOT NULL DEFAULT '' CHECK(length(attachment_key)<=256),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,ticket_id,reply_id),
 FOREIGN KEY(tenant_id,ticket_id) REFERENCES saas_support_tickets(tenant_id,ticket_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS saas_reply_thread_idx ON saas_ticket_replies(tenant_id,ticket_id,created_at);


-- Client portal Access membership is separate from Master Admin and ISP staff.
-- An authenticated principal belongs to exactly one commercial account; that
-- account can own multiple businesses. No self-enrollment or email transfer.
CREATE TABLE IF NOT EXISTS saas_client_memberships (
 tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 email TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK(length(email) BETWEEN 3 AND 200 AND email=lower(trim(email)) AND instr(email,'@')>1),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(typeof(enabled)='integer' AND enabled IN (0,1)),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(typeof(revision)='integer' AND revision>0),
 PRIMARY KEY(tenant_id,email)
);
-- One outstanding invoice per subscription. The staged portal creates pending
-- invoices only and never alters the existing ERP financial ledger.
CREATE UNIQUE INDEX IF NOT EXISTS saas_one_open_invoice ON saas_invoices(tenant_id,subscription_id) WHERE status='unpaid';


-- Commercial PayBill orders reference an explicitly admitted, dedicated issuer
-- merchant account. No merchant secrets or customer-ERP invoice IDs live here.
CREATE TABLE IF NOT EXISTS saas_paybill_gateways (
 issuer_tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 provider TEXT NOT NULL CHECK(provider IN ('bkash','nagad')),
 merchant_account_id INTEGER NOT NULL CHECK(typeof(merchant_account_id)='integer' AND merchant_account_id>0),
 biller_label TEXT NOT NULL CHECK(length(trim(biller_label)) BETWEEN 1 AND 120),
 verification_contract TEXT NOT NULL CHECK(verification_contract IN ('inquiry','approved_authenticated_callback')),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 PRIMARY KEY(issuer_tenant_id,provider),
 UNIQUE(issuer_tenant_id,merchant_account_id)
);
CREATE TABLE IF NOT EXISTS saas_paybill_orders (
 order_code TEXT PRIMARY KEY NOT NULL CHECK(length(order_code)=37 AND substr(order_code,1,5)='SAAS-' AND substr(order_code,6) NOT GLOB '*[^0-9A-F]*'),
 tenant_id TEXT NOT NULL,
 invoice_id TEXT NOT NULL,
 issuer_tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 provider TEXT NOT NULL CHECK(provider IN ('bkash','nagad')),
 merchant_account_id INTEGER NOT NULL CHECK(typeof(merchant_account_id)='integer' AND merchant_account_id>0),
 biller_label TEXT NOT NULL CHECK(length(trim(biller_label)) BETWEEN 1 AND 120),
 amount_minor INTEGER NOT NULL CHECK(typeof(amount_minor)='integer' AND amount_minor BETWEEN 1 AND 10000000000),
 currency TEXT NOT NULL CHECK(currency='BDT'),
 created_at_ms INTEGER NOT NULL CHECK(typeof(created_at_ms)='integer' AND created_at_ms>0),
 UNIQUE(tenant_id,invoice_id),
 FOREIGN KEY(tenant_id,invoice_id) REFERENCES saas_invoices(tenant_id,invoice_id) ON DELETE RESTRICT
);
CREATE TRIGGER IF NOT EXISTS saas_paybill_order_immutable_update BEFORE UPDATE ON saas_paybill_orders BEGIN SELECT RAISE(ABORT,'commercial order immutable'); END;
CREATE TRIGGER IF NOT EXISTS saas_paybill_order_immutable_delete BEFORE DELETE ON saas_paybill_orders BEGIN SELECT RAISE(ABORT,'commercial order immutable'); END;
-- Receipts are immutable confirmation evidence. Renewal and invoice status
-- change in the same SQLite transaction; retries never extend twice.
CREATE TABLE IF NOT EXISTS saas_payment_receipts (
 receipt_id TEXT PRIMARY KEY NOT NULL CHECK(length(receipt_id)=36),
 tenant_id TEXT NOT NULL,
 invoice_id TEXT NOT NULL,
 order_code TEXT NOT NULL UNIQUE REFERENCES saas_paybill_orders(order_code) ON DELETE RESTRICT,
 issuer_tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 provider TEXT NOT NULL CHECK(provider IN ('bkash','nagad')),
 merchant_account_id INTEGER NOT NULL CHECK(typeof(merchant_account_id)='integer' AND merchant_account_id>0),
 transaction_id TEXT NOT NULL CHECK(length(transaction_id) BETWEEN 4 AND 100),
 normalized_reference TEXT NOT NULL CHECK(normalized_reference=lower(trim(transaction_id))),
 amount_minor INTEGER NOT NULL CHECK(typeof(amount_minor)='integer' AND amount_minor>0),
 currency TEXT NOT NULL CHECK(currency='BDT'),
 evidence_kind TEXT NOT NULL CHECK(evidence_kind IN ('live_verified','callback_authenticated')),
 paid_at_ms INTEGER NOT NULL CHECK(typeof(paid_at_ms)='integer' AND paid_at_ms>0),
 previous_valid_until_ms INTEGER,
 valid_until_ms INTEGER NOT NULL CHECK(typeof(valid_until_ms)='integer' AND valid_until_ms>paid_at_ms AND valid_until_ms<=8640000000000000 AND (previous_valid_until_ms IS NULL OR valid_until_ms>previous_valid_until_ms)),
 business_label TEXT NOT NULL CHECK(length(trim(business_label)) BETWEEN 1 AND 120),
 service_label TEXT NOT NULL CHECK(length(trim(service_label)) BETWEEN 1 AND 120),
 UNIQUE(issuer_tenant_id,normalized_reference),
 UNIQUE(tenant_id,invoice_id),
 FOREIGN KEY(tenant_id,invoice_id) REFERENCES saas_invoices(tenant_id,invoice_id) ON DELETE RESTRICT
);
CREATE TRIGGER IF NOT EXISTS saas_payment_receipt_guard BEFORE INSERT ON saas_payment_receipts
WHEN NOT EXISTS(
 SELECT 1 FROM saas_paybill_orders o JOIN saas_invoices i ON i.tenant_id=o.tenant_id AND i.invoice_id=o.invoice_id
 JOIN saas_subscriptions s ON s.tenant_id=i.tenant_id AND s.subscription_id=i.subscription_id
 WHERE o.order_code=NEW.order_code AND o.tenant_id=NEW.tenant_id AND o.invoice_id=NEW.invoice_id
 AND o.issuer_tenant_id=NEW.issuer_tenant_id AND s.catalog_tenant_id=o.issuer_tenant_id
 AND o.provider=NEW.provider AND o.merchant_account_id=NEW.merchant_account_id
 AND o.amount_minor=NEW.amount_minor AND i.amount_minor=NEW.amount_minor AND o.currency=NEW.currency AND i.currency=NEW.currency
 AND i.status='unpaid' AND s.status<>'cancelled' AND s.valid_until_ms IS NEW.previous_valid_until_ms
 AND NEW.paid_at_ms>=o.created_at_ms
)
BEGIN SELECT RAISE(ABORT,'commercial receipt order or renewal mismatch'); END;
CREATE TRIGGER IF NOT EXISTS saas_payment_receipt_apply AFTER INSERT ON saas_payment_receipts BEGIN
 UPDATE saas_invoices SET status='paid',paid_at_ms=NEW.paid_at_ms WHERE tenant_id=NEW.tenant_id AND invoice_id=NEW.invoice_id AND status='unpaid';
 UPDATE saas_subscriptions SET status='active',valid_until_ms=NEW.valid_until_ms WHERE tenant_id=NEW.tenant_id AND subscription_id=(SELECT subscription_id FROM saas_invoices WHERE tenant_id=NEW.tenant_id AND invoice_id=NEW.invoice_id);
 INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id) VALUES('verified-paybill:'+NEW.provider,NEW.tenant_id,'saas.invoice.settled',NEW.receipt_id);
END;
CREATE TRIGGER IF NOT EXISTS saas_payment_receipt_no_update BEFORE UPDATE ON saas_payment_receipts BEGIN SELECT RAISE(ABORT,'commercial receipt immutable'); END;
CREATE TRIGGER IF NOT EXISTS saas_payment_receipt_no_delete BEFORE DELETE ON saas_payment_receipts BEGIN SELECT RAISE(ABORT,'commercial receipt immutable'); END;

-- Supplemental terms avoid rebuilding the existing resource limit table.
CREATE TABLE IF NOT EXISTS saas_isp_license_terms (
 tenant_id TEXT PRIMARY KEY REFERENCES saas_tenants(tenant_id),pop_limit INTEGER NOT NULL CHECK(pop_limit>=0),
 auto_renew INTEGER NOT NULL DEFAULT 0 CHECK(auto_renew IN(0,1)),subscription_id TEXT,issuer_tenant_id TEXT,
 sync_token_digest TEXT,change_id TEXT,revision INTEGER NOT NULL DEFAULT 1,updated_by TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS saas_enterprise_controls (
 tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id),
 control_key TEXT NOT NULL, policy TEXT NOT NULL CHECK(policy IN('allow','default_on','default_off','locked')),
 revision INTEGER NOT NULL DEFAULT 1, updated_by TEXT NOT NULL, PRIMARY KEY(tenant_id,control_key)
);
CREATE TABLE IF NOT EXISTS saas_installation_guard (
 tenant_id TEXT PRIMARY KEY REFERENCES saas_tenants(tenant_id),
 public_key TEXT CHECK(public_key IS NULL OR length(public_key)=43),
 blocked INTEGER NOT NULL DEFAULT 0 CHECK(blocked IN(0,1)),
 last_signed_ms INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1
);

-- Apply only to the isolated CONTROL_DB. Does not provision ERP resources or alter paid receipts.
CREATE TABLE IF NOT EXISTS saas_subscription_access(
 grant_id TEXT PRIMARY KEY NOT NULL,
 tenant_id TEXT NOT NULL,subscription_id TEXT NOT NULL,catalog_tenant_id TEXT NOT NULL,service_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN('free','trial')),
 plan_revision INTEGER NOT NULL CHECK(typeof(plan_revision)='integer' AND plan_revision>0),
 client_limit INTEGER CHECK(client_limit IS NULL OR (typeof(client_limit)='integer' AND client_limit>=0)),
 issued_at_ms INTEGER NOT NULL CHECK(typeof(issued_at_ms)='integer' AND issued_at_ms>0),
 previous_valid_until_ms INTEGER,
 valid_until_ms INTEGER NOT NULL CHECK(typeof(valid_until_ms)='integer' AND valid_until_ms>issued_at_ms AND valid_until_ms<=issued_at_ms+366*86400000),
 actor_email TEXT NOT NULL,
 FOREIGN KEY(tenant_id,subscription_id) REFERENCES saas_subscriptions(tenant_id,subscription_id) ON DELETE RESTRICT,
 UNIQUE(tenant_id,subscription_id,issued_at_ms)
);
CREATE UNIQUE INDEX IF NOT EXISTS saas_trial_once_per_service ON saas_subscription_access(tenant_id,catalog_tenant_id,service_id) WHERE kind='trial';
CREATE TRIGGER IF NOT EXISTS saas_subscription_access_guard BEFORE INSERT ON saas_subscription_access BEGIN
 SELECT CASE WHEN NOT EXISTS(
  SELECT 1 FROM saas_subscriptions sub JOIN saas_service_plans p ON p.tenant_id=sub.catalog_tenant_id AND p.service_id=sub.service_id AND p.plan_id=sub.plan_id
  JOIN saas_services service ON service.tenant_id=p.tenant_id AND service.service_id=p.service_id
  JOIN saas_tenants owner ON owner.tenant_id=sub.tenant_id JOIN saas_tenants catalog ON catalog.tenant_id=p.tenant_id
  LEFT JOIN saas_limits limits ON limits.tenant_id=owner.tenant_id AND limits.resource_key='clients'
  WHERE sub.tenant_id=NEW.tenant_id AND sub.subscription_id=NEW.subscription_id
  AND sub.catalog_tenant_id=NEW.catalog_tenant_id AND sub.service_id=NEW.service_id
  AND sub.status<>'cancelled' AND sub.valid_until_ms IS NEW.previous_valid_until_ms
  AND (sub.valid_until_ms IS NULL OR sub.valid_until_ms<=NEW.issued_at_ms)
  AND owner.state='active' AND catalog.state='active' AND p.enabled=1 AND service.enabled=1 AND p.revision=NEW.plan_revision
  AND EXISTS(SELECT 1 FROM saas_client_memberships m WHERE m.tenant_id=sub.tenant_id AND m.email=NEW.actor_email AND m.enabled=1)
  AND NOT EXISTS(SELECT 1 FROM saas_invoices i WHERE i.tenant_id=sub.tenant_id AND i.subscription_id=sub.subscription_id AND i.status='unpaid')
  AND NEW.client_limit IS (CASE WHEN p.client_limit IS NULL THEN limits.max_count WHEN limits.max_count IS NULL THEN p.client_limit ELSE min(p.client_limit,limits.max_count) END)
  AND ((NEW.kind='free' AND p.price_minor=0 AND NEW.valid_until_ms<=NEW.issued_at_ms+(CASE p.billing_cycle WHEN 'monthly' THEN 31 WHEN 'yearly' THEN 366 ELSE 0 END)*86400000)
   OR (NEW.kind='trial' AND p.trial_days>0 AND sub.valid_until_ms IS NULL AND NEW.valid_until_ms=NEW.issued_at_ms+p.trial_days*86400000))
 ) THEN RAISE(ABORT,'no-charge access unavailable or changed') END;
END;
CREATE TRIGGER IF NOT EXISTS saas_subscription_access_apply AFTER INSERT ON saas_subscription_access BEGIN
 UPDATE saas_subscriptions SET status='active',valid_until_ms=NEW.valid_until_ms WHERE tenant_id=NEW.tenant_id AND subscription_id=NEW.subscription_id;
 INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id) VALUES('access-email:'||NEW.actor_email,NEW.tenant_id,'saas.access.'||NEW.kind,NEW.grant_id);
END;
CREATE TRIGGER IF NOT EXISTS saas_subscription_access_no_update BEFORE UPDATE ON saas_subscription_access BEGIN SELECT RAISE(ABORT,'immutable access grant'); END;
CREATE TRIGGER IF NOT EXISTS saas_subscription_access_no_delete BEFORE DELETE ON saas_subscription_access BEGIN SELECT RAISE(ABORT,'immutable access grant'); END;

-- Synthetic demo metadata only. Apply to CONTROL_DB, never the customer ERP database.
CREATE TABLE IF NOT EXISTS saas_demo_settings(
 tenant_id TEXT PRIMARY KEY REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 120),
 views_json TEXT NOT NULL CHECK(json_valid(views_json) AND json_type(views_json)='array' AND length(views_json)<=150),
 max_hours INTEGER NOT NULL DEFAULT 24 CHECK(max_hours BETWEEN 1 AND 168),revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0)
);
CREATE TABLE IF NOT EXISTS saas_demo_links(
 link_id TEXT PRIMARY KEY NOT NULL,tenant_id TEXT NOT NULL REFERENCES saas_demo_settings(tenant_id) ON DELETE RESTRICT,
 token_hash TEXT NOT NULL UNIQUE CHECK(length(token_hash)=64 AND token_hash NOT GLOB '*[^a-f0-9]*'),
 label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 100),created_by TEXT NOT NULL,
 created_at_ms INTEGER NOT NULL CHECK(typeof(created_at_ms)='integer' AND created_at_ms>0),
 expires_at_ms INTEGER NOT NULL CHECK(typeof(expires_at_ms)='integer' AND expires_at_ms>created_at_ms AND expires_at_ms<=created_at_ms+168*3600000),
 revoked_at_ms INTEGER CHECK(revoked_at_ms IS NULL OR revoked_at_ms>=created_at_ms)
);
CREATE INDEX IF NOT EXISTS saas_demo_links_tenant ON saas_demo_links(tenant_id,created_at_ms DESC);
CREATE TRIGGER IF NOT EXISTS saas_demo_links_immutable BEFORE UPDATE ON saas_demo_links
WHEN NEW.link_id IS NOT OLD.link_id OR NEW.tenant_id IS NOT OLD.tenant_id OR NEW.token_hash IS NOT OLD.token_hash OR NEW.label IS NOT OLD.label OR NEW.created_by IS NOT OLD.created_by OR NEW.created_at_ms IS NOT OLD.created_at_ms OR NEW.expires_at_ms IS NOT OLD.expires_at_ms OR OLD.revoked_at_ms IS NOT NULL OR NEW.revoked_at_ms IS NULL
BEGIN SELECT RAISE(ABORT,'demo links may only be revoked once'); END;
CREATE TRIGGER IF NOT EXISTS saas_demo_links_no_delete BEFORE DELETE ON saas_demo_links BEGIN SELECT RAISE(ABORT,'demo link audit retained'); END;

-- JOSLink packages, prices and per-ISP plans. Central control database only.
-- Packages reuse saas_services; client slabs reuse saas_service_plans.
CREATE TABLE IF NOT EXISTS saas_package_terms (
 tenant_id TEXT NOT NULL,
 service_id TEXT NOT NULL,
 branch_limit INTEGER CHECK(branch_limit IS NULL OR (typeof(branch_limit)='integer' AND branch_limit BETWEEN 1 AND 10000)),
 sort_order INTEGER NOT NULL DEFAULT 0 CHECK(typeof(sort_order)='integer'),
 PRIMARY KEY(tenant_id,service_id),
 FOREIGN KEY(tenant_id,service_id) REFERENCES saas_services(tenant_id,service_id) ON DELETE RESTRICT
);
CREATE TABLE IF NOT EXISTS saas_catalog_settings (
 tenant_id TEXT PRIMARY KEY NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 free_count INTEGER NOT NULL CHECK(typeof(free_count)='integer' AND free_count BETWEEN 0 AND 3650),
 free_unit TEXT NOT NULL CHECK(free_unit IN ('day','week','month','year')),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(typeof(revision)='integer' AND revision>0),
 updated_by TEXT NOT NULL,
 updated_at_ms INTEGER NOT NULL CHECK(typeof(updated_at_ms)='integer')
);
CREATE TABLE IF NOT EXISTS saas_term_discounts (
 tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 months INTEGER NOT NULL CHECK(typeof(months)='integer' AND months BETWEEN 1 AND 120),
 discount_bp INTEGER NOT NULL DEFAULT 0 CHECK(typeof(discount_bp)='integer' AND discount_bp BETWEEN 0 AND 10000),
 enabled INTEGER NOT NULL DEFAULT 1 CHECK(typeof(enabled)='integer' AND enabled IN (0,1)),
 PRIMARY KEY(tenant_id,months)
);
CREATE TABLE IF NOT EXISTS saas_isp_plans (
 tenant_id TEXT PRIMARY KEY NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 catalog_tenant_id TEXT NOT NULL,
 service_id TEXT NOT NULL,
 custom_price_minor INTEGER CHECK(custom_price_minor IS NULL OR (typeof(custom_price_minor)='integer' AND custom_price_minor BETWEEN 0 AND 100000000000)),
 active_clients INTEGER CHECK(active_clients IS NULL OR (typeof(active_clients)='integer' AND active_clients BETWEEN 0 AND 10000000)),
 clients_at_ms INTEGER,
 modules_json TEXT CHECK(modules_json IS NULL OR (json_valid(modules_json) AND json_type(modules_json)='array' AND length(modules_json)<=4096)),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(typeof(revision)='integer' AND revision>0),
 updated_by TEXT NOT NULL,
 updated_at_ms INTEGER NOT NULL CHECK(typeof(updated_at_ms)='integer'),
 FOREIGN KEY(catalog_tenant_id,service_id) REFERENCES saas_services(tenant_id,service_id) ON DELETE RESTRICT
);
CREATE TABLE IF NOT EXISTS saas_control_audit_details (
 request_id TEXT PRIMARY KEY NOT NULL REFERENCES saas_control_audit(request_id) ON DELETE RESTRICT,
 before_json TEXT CHECK(before_json IS NULL OR (json_valid(before_json) AND length(before_json)<=8192)),
 after_json TEXT CHECK(after_json IS NULL OR (json_valid(after_json) AND length(after_json)<=8192))
);
CREATE TRIGGER IF NOT EXISTS saas_audit_details_no_update BEFORE UPDATE ON saas_control_audit_details BEGIN
 SELECT RAISE(ABORT,'audit records are immutable');
END;
CREATE TRIGGER IF NOT EXISTS saas_audit_details_no_delete BEFORE DELETE ON saas_control_audit_details BEGIN
 SELECT RAISE(ABORT,'audit records are immutable');
END;
-- Single-use request numbers from the Master System Hub. Rows expire in minutes.
CREATE TABLE IF NOT EXISTS saas_control_requests (
 nonce TEXT PRIMARY KEY NOT NULL CHECK(length(nonce) BETWEEN 22 AND 64),
 expires_at_ms INTEGER NOT NULL CHECK(typeof(expires_at_ms)='integer')
);

-- Contact details an ISP gives when it registers. Central database only.
CREATE TABLE IF NOT EXISTS saas_isp_contacts (
 tenant_id TEXT PRIMARY KEY NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 owner_name TEXT NOT NULL CHECK(length(trim(owner_name)) BETWEEN 1 AND 120),
 mobile TEXT NOT NULL UNIQUE CHECK(length(mobile)=11 AND mobile NOT GLOB '*[^0-9]*'),
 email TEXT NOT NULL UNIQUE CHECK(length(email) BETWEEN 6 AND 254 AND email=lower(email)),
 created_at_ms INTEGER NOT NULL CHECK(typeof(created_at_ms)='integer')
);
CREATE TABLE IF NOT EXISTS saas_signup_attempts (
 bucket TEXT PRIMARY KEY NOT NULL CHECK(length(bucket)=64),
 attempts INTEGER NOT NULL CHECK(typeof(attempts)='integer' AND attempts>0),
 expires_at_ms INTEGER NOT NULL CHECK(typeof(expires_at_ms)='integer')
);
CREATE TABLE IF NOT EXISTS saas_signup_codes (
 signup_id TEXT PRIMARY KEY NOT NULL CHECK(length(signup_id)=36),
 code_hash TEXT NOT NULL CHECK(length(code_hash)=64),
 details_json TEXT NOT NULL CHECK(json_valid(details_json)),
 next_channel INTEGER NOT NULL CHECK(typeof(next_channel)='integer' AND next_channel>=0),
 sends INTEGER NOT NULL CHECK(typeof(sends)='integer' AND sends>0),
 tries INTEGER NOT NULL DEFAULT 0 CHECK(typeof(tries)='integer' AND tries>=0),
 expires_at_ms INTEGER NOT NULL CHECK(typeof(expires_at_ms)='integer')
);
