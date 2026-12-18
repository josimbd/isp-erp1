-- Owner-approved behavior: ordinary Daily Bill Collection self-approval for
-- Admin/Super Admin only. Review this narrowly scoped trigger replacement
-- before any live migration. No business table or payment row is dropped,
-- reset, updated or reclassified. Reconcile the existing production context
-- schema rather than creating a second mechanism.
CREATE TABLE IF NOT EXISTS daily_collection_review_context (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  reviewer_id INTEGER NOT NULL CHECK(typeof(reviewer_id) = 'integer' AND reviewer_id > 0),
  payment_ids TEXT NOT NULL
);

DROP TRIGGER IF EXISTS trg_payment_no_self_approval;
CREATE TRIGGER IF NOT EXISTS trg_payment_no_self_approval
BEFORE UPDATE OF payment_status, approved_by ON payments
WHEN NEW.payment_status IN ('completed','rejected')
 AND NEW.approved_by IS NOT NULL
 AND (
   NEW.approved_by = NEW.received_by OR NEW.approved_by = OLD.received_by
   OR (OLD.payment_status='pending' AND
       (NEW.approved_by = NEW.entry_by OR NEW.approved_by = OLD.entry_by))
 )
 AND NOT EXISTS (
   SELECT 1 FROM daily_collection_review_context ctx, json_each(ctx.payment_ids) selected
   JOIN staff reviewer ON reviewer.id=ctx.reviewer_id
   WHERE ctx.singleton=1 AND ctx.reviewer_id=NEW.approved_by
     AND reviewer.is_active=1 AND reviewer.role IN ('admin','super_admin')
     AND selected.type='integer' AND selected.value=OLD.id
     AND OLD.payment_status='pending' AND NEW.payment_status='completed'
     AND OLD.approved_by IS NULL AND OLD.approved_at IS NULL
     AND (OLD.entry_by=NEW.approved_by OR OLD.received_by=NEW.approved_by)
     AND NEW.entry_by IS OLD.entry_by AND NEW.received_by IS OLD.received_by
     AND NEW.id=OLD.id AND NEW.customer_id IS OLD.customer_id
     AND NEW.invoice_id IS OLD.invoice_id
     AND NOT EXISTS (
       SELECT 1 FROM payment_reference_registry r JOIN unmatched_payments u
         ON lower(trim(u.transaction_reference))=r.normalized_reference
       WHERE r.source_type='payment' AND r.source_id=OLD.transaction_id
         AND u.status='assigned_pending'
         AND u.assigned_customer_id=OLD.customer_id
         AND u.assigned_invoice_id=OLD.invoice_id
     )
 )
BEGIN
  SELECT RAISE(ABORT, 'Independent payment review required');
END;
