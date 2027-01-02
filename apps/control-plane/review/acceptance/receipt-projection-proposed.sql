-- REVIEW ONLY. Isolated CONTROL_DB alongside existing receipt.
CREATE TABLE IF NOT EXISTS saas_payment_receipt_quote_evidence(
 receipt_id TEXT PRIMARY KEY REFERENCES saas_payment_receipts(receipt_id),
 quote_id TEXT NOT NULL UNIQUE REFERENCES saas_subscription_renewal_quotes(quote_id),
 quote_sha256 TEXT NOT NULL CHECK(length(quote_sha256)=64 AND quote_sha256 NOT GLOB '*[^a-f0-9]*'),
 verified_at_ms INTEGER NOT NULL CHECK(typeof(verified_at_ms)='integer' AND verified_at_ms>0),
 term_unit TEXT NOT NULL CHECK(term_unit IN('month','year')),
 term_quantity INTEGER NOT NULL CHECK(typeof(term_quantity)='integer' AND term_quantity BETWEEN 1 AND 9007199254740991),
 policy_revision INTEGER NOT NULL CHECK(typeof(policy_revision)='integer' AND policy_revision>0)
);
CREATE TRIGGER IF NOT EXISTS saas_receipt_quote_evidence_guard BEFORE INSERT ON saas_payment_receipt_quote_evidence WHEN NOT EXISTS(
 SELECT 1 FROM saas_payment_receipts r JOIN saas_subscription_renewal_quotes q ON q.tenant_id=r.tenant_id AND q.invoice_id=r.invoice_id
 WHERE r.receipt_id=NEW.receipt_id AND r.issuer_tenant_id=q.issuer_tenant_id AND r.amount_minor=q.amount_minor AND r.currency=q.currency
 AND q.quote_id=NEW.quote_id AND q.snapshot_sha256=NEW.quote_sha256 AND q.policy_revision=NEW.policy_revision
 AND json_extract(q.snapshot_json,'$.term_unit')=NEW.term_unit AND json_extract(q.snapshot_json,'$.term_quantity')=NEW.term_quantity
 AND r.paid_at_ms=NEW.verified_at_ms AND NEW.verified_at_ms BETWEEN q.quoted_at_ms AND q.expires_at_ms
) BEGIN SELECT RAISE(ABORT,'receipt quote identity mismatch'); END;
CREATE TRIGGER IF NOT EXISTS saas_receipt_quote_evidence_no_update BEFORE UPDATE ON saas_payment_receipt_quote_evidence BEGIN SELECT RAISE(ABORT,'immutable quote evidence'); END;
CREATE TRIGGER IF NOT EXISTS saas_receipt_quote_evidence_no_delete BEFORE DELETE ON saas_payment_receipt_quote_evidence BEGIN SELECT RAISE(ABORT,'immutable quote evidence'); END;
