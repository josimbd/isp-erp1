-- Proposed review-only DDL. Not a production release migration.
-- The planner validates exact predecessors and an empty context before any
-- trigger replacement. Never execute a blind trigger drop on an installed ERP.
CREATE TABLE IF NOT EXISTS daily_collection_review_context (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  reviewer_id INTEGER NOT NULL CHECK(typeof(reviewer_id) = 'integer' AND reviewer_id > 0),
  payment_ids TEXT NOT NULL
);

CREATE TRIGGER IF NOT EXISTS daily_collection_context_admission_v2
BEFORE INSERT ON daily_collection_review_context
WHEN NOT (
  NEW.singleton=1
  AND EXISTS(SELECT 1 FROM staff reviewer WHERE reviewer.id=NEW.reviewer_id
    AND reviewer.is_active=1 AND reviewer.role IN ('admin','super_admin'))
  AND CASE WHEN json_valid(NEW.payment_ids)=1 AND json_type(NEW.payment_ids)='array'
    THEN json_array_length(NEW.payment_ids) BETWEEN 1 AND 100 ELSE 0 END
  AND (SELECT COUNT(DISTINCT value) FROM json_each(CASE WHEN json_valid(NEW.payment_ids)=1 THEN NEW.payment_ids ELSE '[]' END))
      = CASE WHEN json_valid(NEW.payment_ids)=1 THEN json_array_length(NEW.payment_ids) ELSE -1 END
  AND NOT EXISTS(
    SELECT 1 FROM json_each(CASE WHEN json_valid(NEW.payment_ids)=1 THEN NEW.payment_ids ELSE '[]' END) selected
    WHERE selected.type<>'integer' OR selected.value<1
      OR NOT EXISTS(
        SELECT 1 FROM payments p
        WHERE p.id=selected.value AND p.payment_status='pending'
          AND p.approved_by IS NULL AND p.approved_at IS NULL
          AND p.entry_by=NEW.reviewer_id AND p.received_by=NEW.reviewer_id
          AND NOT EXISTS(SELECT 1 FROM payment_settlements ps WHERE ps.payment_id=p.id)
          AND NOT EXISTS(SELECT 1 FROM payment_reference_registry r JOIN unmatched_payments u
            ON lower(trim(u.transaction_reference))=r.normalized_reference
            WHERE r.source_type='payment' AND r.source_id=p.transaction_id AND u.status='assigned_pending'
              AND u.assigned_customer_id=p.customer_id AND u.assigned_invoice_id=p.invoice_id)
      )
  )
)
BEGIN SELECT RAISE(ABORT,'Daily collection review context denied'); END;

CREATE TRIGGER IF NOT EXISTS daily_collection_context_immutable_v2
BEFORE UPDATE ON daily_collection_review_context
BEGIN SELECT RAISE(ABORT,'Daily collection review context cannot be updated'); END;

CREATE TRIGGER IF NOT EXISTS trg_payment_no_self_approval
BEFORE UPDATE OF payment_status, approved_by ON payments
WHEN NEW.payment_status IN ('completed','rejected')
  AND NEW.approved_by IS NOT NULL
  AND (
    NEW.approved_by=NEW.received_by OR NEW.approved_by=OLD.received_by
    OR (OLD.payment_status='pending' AND
        (NEW.approved_by=NEW.entry_by OR NEW.approved_by=OLD.entry_by))
  )
  AND NOT EXISTS(
    SELECT 1 FROM daily_collection_review_context ctx, json_each(ctx.payment_ids) selected
    JOIN staff reviewer ON reviewer.id=ctx.reviewer_id
    WHERE ctx.singleton=1 AND ctx.reviewer_id=NEW.approved_by
      AND reviewer.is_active=1 AND reviewer.role IN ('admin','super_admin')
      AND selected.type='integer' AND selected.value=OLD.id
      AND OLD.payment_status='pending' AND NEW.payment_status='completed'
      AND OLD.approved_by IS NULL AND OLD.approved_at IS NULL AND NEW.approved_at IS NOT NULL
      AND OLD.entry_by=NEW.approved_by AND OLD.received_by=NEW.approved_by
      AND NEW.entry_by IS OLD.entry_by AND NEW.received_by IS OLD.received_by
      AND NEW.id IS OLD.id AND NEW.customer_id IS OLD.customer_id AND NEW.invoice_id IS OLD.invoice_id
      AND NEW.transaction_id IS OLD.transaction_id AND NEW.payment_method IS OLD.payment_method
      AND NEW.amount IS OLD.amount AND NEW.advance_amount IS OLD.advance_amount AND NEW.discount_amount IS OLD.discount_amount
      AND EXISTS(SELECT 1 FROM invoices i JOIN customers c ON c.id=i.customer_id
        WHERE i.id=OLD.invoice_id AND i.customer_id=OLD.customer_id AND i.archived_at IS NULL AND c.archived_at IS NULL
          AND i.status IN ('unpaid','partial','overdue','paid'))
      AND NOT EXISTS(SELECT 1 FROM payment_settlements ps WHERE ps.payment_id=OLD.id)
      AND NOT EXISTS(SELECT 1 FROM payment_reference_registry r JOIN unmatched_payments u
        ON lower(trim(u.transaction_reference))=r.normalized_reference
        WHERE r.source_type='payment' AND r.source_id=OLD.transaction_id AND u.status='assigned_pending'
          AND u.assigned_customer_id=OLD.customer_id AND u.assigned_invoice_id=OLD.invoice_id)
  )
BEGIN SELECT RAISE(ABORT,'Independent payment review required'); END;

CREATE TRIGGER IF NOT EXISTS daily_collection_staff_scope_v2
BEFORE UPDATE OF payment_status,approved_by ON payments
WHEN OLD.payment_status='pending' AND NEW.payment_status IN ('completed','rejected')
  AND NEW.approved_by IS NOT NULL
  AND NOT EXISTS(
    SELECT 1 FROM staff reviewer WHERE reviewer.id=NEW.approved_by AND reviewer.is_active=1
      AND (
        (reviewer.role IN ('admin','super_admin')
          AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=reviewer.id)
          AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes WHERE staff_id=reviewer.id)
          AND NOT EXISTS(SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=reviewer.id))
        OR EXISTS(
          SELECT 1 FROM customers c
          LEFT JOIN packages pkg ON pkg.id=c.package_id
          JOIN erp_mikrotik_routers router ON router.id=COALESCE(
            NULLIF(c.mikrotik_router_id,0),NULLIF(pkg.mikrotik_router_id,0),
            (SELECT d.router_id FROM customer_network_devices d
              WHERE d.customer_id=c.id AND d.router_id IS NOT NULL AND d.status!='retired' LIMIT 1))
            AND router.is_active=1
          JOIN enterprise_staff_scopes sc ON sc.staff_id=reviewer.id AND sc.branch_id IS router.branch_id
            AND (sc.pop_id IS NULL OR sc.pop_id=router.pop_id)
          WHERE c.id=OLD.customer_id AND c.archived_at IS NULL
            AND NOT EXISTS(SELECT 1 FROM customer_network_devices conflicting
              WHERE conflicting.customer_id=c.id AND conflicting.router_id IS NOT NULL
                AND conflicting.status!='retired' AND conflicting.router_id<>router.id)
            AND (OLD.entry_by IS NOT NULL OR NOT EXISTS(
              SELECT 1 FROM staff_role_assignments ra JOIN roles r ON r.id=ra.role_id
              WHERE ra.staff_id=reviewer.id AND r.role_key IN ('branch_admin','pop_admin')))
        )
      )
  )
BEGIN SELECT RAISE(ABORT,'Payment outside assigned Branch / POP or not a staff collection'); END;
