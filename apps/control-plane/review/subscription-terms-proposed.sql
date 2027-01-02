-- REVIEW ONLY. Separate isolated CONTROL_DB; not in migration manifest.
-- No existing record is changed. No active policy or grants are seeded.
CREATE TABLE IF NOT EXISTS saas_subscription_terms_versions(
 issuer_tenant_id TEXT NOT NULL, service_id TEXT NOT NULL, plan_id TEXT NOT NULL,
 subject_tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id),
 revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991),
 plan_revision INTEGER NOT NULL CHECK(typeof(plan_revision)='integer' AND plan_revision>0),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 currency TEXT NOT NULL CHECK(length(currency)=3 AND currency NOT GLOB '*[^A-Z]*'),
 monthly_price_minor INTEGER NOT NULL CHECK(typeof(monthly_price_minor)='integer' AND monthly_price_minor BETWEEN 0 AND 9007199254740991),
 free_enabled INTEGER NOT NULL DEFAULT 0 CHECK(free_enabled IN(0,1)),
 free_unit TEXT NOT NULL CHECK(free_unit IN('day','week','month','year')),
 free_quantity INTEGER NOT NULL CHECK(typeof(free_quantity)='integer' AND free_quantity BETWEEN 1 AND 9007199254740991),
 discount_rules_json TEXT NOT NULL CHECK(json_valid(discount_rules_json) AND json_type(discount_rules_json)='array' AND json_array_length(discount_rules_json)<=100 AND length(discount_rules_json)<=24000),
 actor_subject TEXT NOT NULL CHECK(length(actor_subject) BETWEEN 1 AND 256),
 created_at_ms INTEGER NOT NULL CHECK(typeof(created_at_ms)='integer' AND created_at_ms>0),
 PRIMARY KEY(issuer_tenant_id,service_id,plan_id,subject_tenant_id,revision),
 FOREIGN KEY(issuer_tenant_id,service_id,plan_id) REFERENCES saas_service_plans(tenant_id,service_id,plan_id)
);
CREATE TRIGGER IF NOT EXISTS saas_terms_version_guard BEFORE INSERT ON saas_subscription_terms_versions
WHEN NOT EXISTS(SELECT 1 FROM saas_service_plans p WHERE p.tenant_id=NEW.issuer_tenant_id AND p.service_id=NEW.service_id AND p.plan_id=NEW.plan_id AND p.revision=NEW.plan_revision)
OR NEW.revision<>COALESCE((SELECT MAX(revision)+1 FROM saas_subscription_terms_versions p WHERE p.issuer_tenant_id=NEW.issuer_tenant_id AND p.service_id=NEW.service_id AND p.plan_id=NEW.plan_id AND p.subject_tenant_id=NEW.subject_tenant_id),1)
BEGIN SELECT RAISE(ABORT,'stale terms revision'); END;
CREATE TRIGGER IF NOT EXISTS saas_terms_version_no_update BEFORE UPDATE ON saas_subscription_terms_versions BEGIN SELECT RAISE(ABORT,'terms revision immutable'); END;
CREATE TRIGGER IF NOT EXISTS saas_terms_version_no_delete BEFORE DELETE ON saas_subscription_terms_versions BEGIN SELECT RAISE(ABORT,'terms revision immutable'); END;

-- Append-only policy revisions are heads by MAX(revision), including OFF.
-- An explicit tenant OFF overrides an enabled issuer default; no fallback.
CREATE TABLE IF NOT EXISTS saas_subscription_renewal_quotes(
 tenant_id TEXT NOT NULL, invoice_id TEXT NOT NULL, quote_id TEXT NOT NULL UNIQUE,
 issuer_tenant_id TEXT NOT NULL, service_id TEXT NOT NULL, plan_id TEXT NOT NULL, subject_tenant_id TEXT NOT NULL,
 policy_revision INTEGER NOT NULL,
 quoted_at_ms INTEGER NOT NULL CHECK(typeof(quoted_at_ms)='integer' AND quoted_at_ms>0),
 expires_at_ms INTEGER NOT NULL CHECK(typeof(expires_at_ms)='integer' AND expires_at_ms>quoted_at_ms),
 amount_minor INTEGER NOT NULL CHECK(typeof(amount_minor)='integer' AND amount_minor BETWEEN 1 AND 10000000000),
 currency TEXT NOT NULL CHECK(currency='BDT'),
 snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json) AND json_type(snapshot_json)='object' AND length(snapshot_json)<=24000),
 snapshot_sha256 TEXT NOT NULL CHECK(length(snapshot_sha256)=64 AND snapshot_sha256 NOT GLOB '*[^a-f0-9]*'),
 PRIMARY KEY(tenant_id,invoice_id),
 FOREIGN KEY(tenant_id,invoice_id) REFERENCES saas_invoices(tenant_id,invoice_id),
 FOREIGN KEY(issuer_tenant_id,service_id,plan_id,subject_tenant_id,policy_revision) REFERENCES saas_subscription_terms_versions(issuer_tenant_id,service_id,plan_id,subject_tenant_id,revision)
);
CREATE TRIGGER IF NOT EXISTS saas_renewal_quote_guard BEFORE INSERT ON saas_subscription_renewal_quotes WHEN NOT EXISTS(
 SELECT 1 FROM saas_invoices i JOIN saas_subscriptions s ON s.tenant_id=i.tenant_id AND s.subscription_id=i.subscription_id
 JOIN saas_subscription_terms_versions p ON p.issuer_tenant_id=s.catalog_tenant_id AND p.service_id=s.service_id AND p.plan_id=s.plan_id AND p.subject_tenant_id=NEW.subject_tenant_id AND p.revision=NEW.policy_revision
 JOIN saas_service_plans sp ON sp.tenant_id=p.issuer_tenant_id AND sp.service_id=p.service_id AND sp.plan_id=p.plan_id
 WHERE i.tenant_id=NEW.tenant_id AND i.invoice_id=NEW.invoice_id AND i.status='unpaid'
 AND s.catalog_tenant_id=NEW.issuer_tenant_id AND s.service_id=NEW.service_id AND s.plan_id=NEW.plan_id AND s.status<>'cancelled'
 AND p.enabled=1 AND sp.enabled=1 AND sp.revision=p.plan_revision AND p.currency=NEW.currency AND i.amount_minor=NEW.amount_minor AND i.currency=NEW.currency
 AND (p.subject_tenant_id=NEW.tenant_id OR (p.subject_tenant_id=p.issuer_tenant_id AND NOT EXISTS(SELECT 1 FROM saas_subscription_terms_versions z WHERE z.issuer_tenant_id=p.issuer_tenant_id AND z.service_id=p.service_id AND z.plan_id=p.plan_id AND z.subject_tenant_id=NEW.tenant_id)))
 AND p.revision=(SELECT max(z.revision) FROM saas_subscription_terms_versions z WHERE z.issuer_tenant_id=p.issuer_tenant_id AND z.service_id=p.service_id AND z.plan_id=p.plan_id AND z.subject_tenant_id=p.subject_tenant_id)
 AND json_extract(NEW.snapshot_json,'$.tenant_id')=NEW.tenant_id AND json_extract(NEW.snapshot_json,'$.issuer_tenant_id')=NEW.issuer_tenant_id
 AND json_extract(NEW.snapshot_json,'$.service_id')=NEW.service_id AND json_extract(NEW.snapshot_json,'$.plan_id')=NEW.plan_id
 AND json_extract(NEW.snapshot_json,'$.plan_revision')=p.plan_revision AND json_extract(NEW.snapshot_json,'$.policy_revision')=p.revision
 AND json_extract(NEW.snapshot_json,'$.amount_minor')=NEW.amount_minor AND json_extract(NEW.snapshot_json,'$.currency')=NEW.currency
 AND json_extract(NEW.snapshot_json,'$.quoted_at_ms')=NEW.quoted_at_ms AND json_extract(NEW.snapshot_json,'$.quote_expires_at_ms')=NEW.expires_at_ms
 AND NOT EXISTS(SELECT 1 FROM saas_paybill_orders o WHERE o.tenant_id=i.tenant_id AND o.invoice_id=i.invoice_id)
) BEGIN SELECT RAISE(ABORT,'quote scope or policy mismatch'); END;
CREATE TRIGGER IF NOT EXISTS saas_renewal_quote_no_update BEFORE UPDATE ON saas_subscription_renewal_quotes BEGIN SELECT RAISE(ABORT,'quote immutable'); END;
CREATE TRIGGER IF NOT EXISTS saas_renewal_quote_no_delete BEFORE DELETE ON saas_subscription_renewal_quotes BEGIN SELECT RAISE(ABORT,'quote immutable'); END;

-- Fail closed: old provider flow does not understand dynamic quote terms.
-- New review quotes cannot create a live order until separate, qualified
-- receipt integration is reviewed. Legacy invoices without quotes unaffected.
CREATE TRIGGER IF NOT EXISTS saas_review_quote_order_hold BEFORE INSERT ON saas_paybill_orders
WHEN EXISTS(SELECT 1 FROM saas_subscription_renewal_quotes q WHERE q.tenant_id=NEW.tenant_id AND q.invoice_id=NEW.invoice_id)
BEGIN SELECT RAISE(ABORT,'dynamic quote provider flow not qualified'); END;

-- Registration grant record is a non-activating, one-use ledger. Currently
-- no trusted OTP/provision receipt authority exists. No insert is authorized
-- by any route; the HOLD is independent of the prospective record contents.
CREATE TABLE IF NOT EXISTS saas_registration_grants(
 tenant_id TEXT NOT NULL, subscription_id TEXT NOT NULL, issuer_tenant_id TEXT NOT NULL, service_id TEXT NOT NULL, plan_id TEXT NOT NULL, subject_tenant_id TEXT NOT NULL, policy_revision INTEGER NOT NULL,
 registration_id TEXT NOT NULL UNIQUE, grant_id TEXT NOT NULL UNIQUE,
 proof_sha256 TEXT NOT NULL CHECK(length(proof_sha256)=64 AND proof_sha256 NOT GLOB '*[^a-f0-9]*'),
 issued_at_ms INTEGER NOT NULL CHECK(typeof(issued_at_ms)='integer' AND issued_at_ms>0),
 valid_until_ms INTEGER NOT NULL CHECK(typeof(valid_until_ms)='integer' AND valid_until_ms>issued_at_ms AND valid_until_ms<=8640000000000000),
 PRIMARY KEY(tenant_id,issuer_tenant_id,service_id),
 FOREIGN KEY(tenant_id,subscription_id) REFERENCES saas_subscriptions(tenant_id,subscription_id),
 FOREIGN KEY(issuer_tenant_id,service_id,plan_id,subject_tenant_id,policy_revision) REFERENCES saas_subscription_terms_versions(issuer_tenant_id,service_id,plan_id,subject_tenant_id,revision)
);
CREATE TRIGGER IF NOT EXISTS saas_registration_grant_hold BEFORE INSERT ON saas_registration_grants BEGIN SELECT RAISE(ABORT,'verified registration authority not qualified'); END;
CREATE TRIGGER IF NOT EXISTS saas_registration_grant_no_update BEFORE UPDATE ON saas_registration_grants BEGIN SELECT RAISE(ABORT,'registration grant immutable'); END;
CREATE TRIGGER IF NOT EXISTS saas_registration_grant_no_delete BEFORE DELETE ON saas_registration_grants BEGIN SELECT RAISE(ABORT,'registration grant immutable'); END;
