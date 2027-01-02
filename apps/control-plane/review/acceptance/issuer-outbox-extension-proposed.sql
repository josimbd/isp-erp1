-- REVIEW ONLY. Dedicated issuer ERP DB; not CONTROL_DB.
CREATE TABLE IF NOT EXISTS saas_verified_paybill_quote_evidence(
 receipt_id TEXT PRIMARY KEY REFERENCES saas_verified_paybill_outbox(receipt_id),
 quote_id TEXT NOT NULL UNIQUE,
 quote_sha256 TEXT NOT NULL CHECK(length(quote_sha256)=64 AND quote_sha256 NOT GLOB '*[^a-f0-9]*'),
 verified_at_ms INTEGER NOT NULL CHECK(typeof(verified_at_ms)='integer' AND verified_at_ms>0),
 term_unit TEXT NOT NULL CHECK(term_unit IN('month','year')),
 term_quantity INTEGER NOT NULL CHECK(typeof(term_quantity)='integer' AND term_quantity BETWEEN 1 AND 9007199254740991),
 policy_revision INTEGER NOT NULL CHECK(typeof(policy_revision)='integer' AND policy_revision>0)
);
CREATE TRIGGER IF NOT EXISTS saas_quote_evidence_outbox_guard BEFORE INSERT ON saas_verified_paybill_quote_evidence
WHEN NOT EXISTS(SELECT 1 FROM saas_verified_paybill_outbox o WHERE o.receipt_id=NEW.receipt_id AND o.paid_at_ms=NEW.verified_at_ms)
BEGIN SELECT RAISE(ABORT,'acceptance time differs from committed outbox'); END;
CREATE TRIGGER IF NOT EXISTS saas_quote_evidence_no_update BEFORE UPDATE ON saas_verified_paybill_quote_evidence BEGIN SELECT RAISE(ABORT,'immutable quote evidence'); END;
CREATE TRIGGER IF NOT EXISTS saas_quote_evidence_no_delete BEFORE DELETE ON saas_verified_paybill_quote_evidence BEGIN SELECT RAISE(ABORT,'immutable quote evidence'); END;
