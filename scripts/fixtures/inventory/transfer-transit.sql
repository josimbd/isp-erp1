-- Source-only design rehearsal. Requires existing JOS branch/stock and Enterprise 0006.
-- Caller authorizes request, approve, dispatch for source, receive for destination.
-- Request event MUST be appended in one batch with creation of its new transfer/header
-- and exactly one existing line. No unlinked historical transfer may be adopted implicitly.
CREATE TABLE IF NOT EXISTS inv_transfer_transit_events(
 id INTEGER PRIMARY KEY,
 tenant_id TEXT NOT NULL REFERENCES inv_settings(tenant_id),
 transfer_id INTEGER NOT NULL REFERENCES jos_inventory_transfers(id),
 step TEXT NOT NULL CHECK(step IN ('request','approve','dispatch','receive','cancel')),
 actor_id INTEGER NOT NULL REFERENCES staff(id),
 request_ref TEXT NOT NULL CHECK(length(request_ref)=36),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(tenant_id,request_ref),
 UNIQUE(transfer_id,step)
);
CREATE INDEX IF NOT EXISTS inv_transfer_transit_tenant ON inv_transfer_transit_events(tenant_id,transfer_id,id);
CREATE TRIGGER IF NOT EXISTS inv_transfer_transit_guard BEFORE INSERT ON inv_transfer_transit_events
BEGIN
 SELECT CASE WHEN NEW.created_at IS NOT CURRENT_TIMESTAMP OR EXISTS(
  SELECT 1 FROM inv_transfer_transit_events e WHERE e.id=NEW.id OR
   (e.tenant_id=NEW.tenant_id AND e.request_ref=NEW.request_ref) OR
   (e.transfer_id=NEW.transfer_id AND e.step=NEW.step)
 ) THEN RAISE(ABORT,'immutable transit event') END;

 SELECT CASE WHEN NOT EXISTS(
  SELECT 1 FROM jos_inventory_transfers t JOIN jos_inventory_transfer_lines l ON l.transfer_id=t.id
  JOIN inv_products p ON p.legacy_item_id=l.inventory_item_id AND p.tenant_id=NEW.tenant_id
  JOIN jos_inventory_branches s ON s.id=t.from_branch_id
  JOIN jos_inventory_branches d ON d.id=t.to_branch_id
  WHERE t.id=NEW.transfer_id AND l.serial_unit_id IS NULL AND l.quantity>0 AND l.quantity=round(l.quantity,3)
  AND (SELECT count(*) FROM jos_inventory_transfer_lines m WHERE m.transfer_id=t.id)=1
  AND (NEW.step='cancel' OR (d.active=1 AND (NEW.step='receive' OR s.active=1)))
  AND (NEW.step IN ('cancel','receive') OR (NOT EXISTS(SELECT 1 FROM jos_inventory_serial_units u WHERE u.inventory_item_id=l.inventory_item_id)
  AND NOT EXISTS(SELECT 1 FROM inv_categories c WHERE c.tenant_id=NEW.tenant_id AND c.is_serialized=1
    AND lower(trim(c.name))=lower(trim(p.category)))))
  AND (NEW.step='request' OR EXISTS(SELECT 1 FROM inv_transfer_transit_events e
    WHERE e.transfer_id=t.id AND e.tenant_id=NEW.tenant_id AND e.step='request'))
  AND CASE NEW.step
   WHEN 'request' THEN t.status='requested' AND t.requested_by=NEW.actor_id
   WHEN 'approve' THEN t.status='requested'
   WHEN 'dispatch' THEN t.status='approved'
   WHEN 'receive' THEN t.status='dispatched' AND t.requested_by<>NEW.actor_id AND EXISTS(
    SELECT 1 FROM inv_transfer_transit_events e WHERE e.transfer_id=t.id AND e.tenant_id=NEW.tenant_id
     AND e.step='dispatch' AND e.actor_id<>NEW.actor_id)
   WHEN 'cancel' THEN t.status IN ('requested','approved')
   ELSE 0 END
 ) THEN RAISE(ABORT,'invalid transfer scope, state, or recipient') END;
END;

CREATE TRIGGER IF NOT EXISTS inv_transfer_transit_apply AFTER INSERT ON inv_transfer_transit_events
BEGIN
 UPDATE jos_inventory_branch_stock SET
  reserved_quantity=round(reserved_quantity+CASE WHEN NEW.step='request' THEN
    (SELECT quantity FROM jos_inventory_transfer_lines WHERE transfer_id=NEW.transfer_id) ELSE
    -(SELECT quantity FROM jos_inventory_transfer_lines WHERE transfer_id=NEW.transfer_id) END,3),
  quantity=round(quantity-CASE WHEN NEW.step='dispatch' THEN
    (SELECT quantity FROM jos_inventory_transfer_lines WHERE transfer_id=NEW.transfer_id) ELSE 0 END,3),
  updated_at=CURRENT_TIMESTAMP
 WHERE NEW.step IN ('request','dispatch','cancel')
  AND branch_id=(SELECT from_branch_id FROM jos_inventory_transfers WHERE id=NEW.transfer_id)
  AND inventory_item_id=(SELECT inventory_item_id FROM jos_inventory_transfer_lines WHERE transfer_id=NEW.transfer_id)
  AND CASE WHEN NEW.step='request' THEN round(quantity-reserved_quantity,3) ELSE reserved_quantity END
   >=(SELECT quantity FROM jos_inventory_transfer_lines WHERE transfer_id=NEW.transfer_id);
 SELECT CASE WHEN NEW.step IN ('request','dispatch','cancel') AND changes()<>1
  THEN RAISE(ABORT,'insufficient available or reserved transfer stock') END;

 INSERT INTO jos_inventory_branch_stock(branch_id,inventory_item_id,quantity)
 SELECT t.to_branch_id,l.inventory_item_id,l.quantity
 FROM jos_inventory_transfers t JOIN jos_inventory_transfer_lines l ON l.transfer_id=t.id
 WHERE t.id=NEW.transfer_id AND NEW.step='receive'
 ON CONFLICT(branch_id,inventory_item_id) DO UPDATE SET quantity=round(quantity+excluded.quantity,3),updated_at=CURRENT_TIMESTAMP;

 INSERT INTO jos_inventory_stock_ledger(inventory_item_id,movement_type,quantity_delta,branch_id,reference_type,reference_id,idempotency_key,actor_id)
 SELECT l.inventory_item_id,CASE NEW.step WHEN 'dispatch' THEN 'transfer_out' ELSE 'transfer_in' END,
  CASE NEW.step WHEN 'dispatch' THEN -l.quantity ELSE l.quantity END,
  CASE NEW.step WHEN 'dispatch' THEN t.from_branch_id ELSE t.to_branch_id END,
  'inventory_transit',CAST(t.id AS TEXT),'inv:transit:'||t.id||':'||NEW.step,NEW.actor_id
 FROM jos_inventory_transfers t JOIN jos_inventory_transfer_lines l ON l.transfer_id=t.id
 WHERE t.id=NEW.transfer_id AND NEW.step IN ('dispatch','receive');

 UPDATE jos_inventory_transfers SET
  status=CASE NEW.step WHEN 'approve' THEN 'approved' WHEN 'dispatch' THEN 'dispatched'
    WHEN 'receive' THEN 'received' WHEN 'cancel' THEN 'cancelled' ELSE status END,
  approved_by=CASE WHEN NEW.step='approve' THEN NEW.actor_id ELSE approved_by END,
  approved_at=CASE WHEN NEW.step='approve' THEN CURRENT_TIMESTAMP ELSE approved_at END,
  received_by=CASE WHEN NEW.step='receive' THEN NEW.actor_id ELSE received_by END,
  received_at=CASE WHEN NEW.step='receive' THEN CURRENT_TIMESTAMP ELSE received_at END
 WHERE id=NEW.transfer_id;
END;
CREATE TRIGGER IF NOT EXISTS inv_transfer_transit_no_update BEFORE UPDATE ON inv_transfer_transit_events
BEGIN SELECT RAISE(ABORT,'immutable transit event'); END;
CREATE TRIGGER IF NOT EXISTS inv_transfer_transit_no_delete BEFORE DELETE ON inv_transfer_transit_events
BEGIN SELECT RAISE(ABORT,'immutable transit event'); END;

-- Freeze the quantity and endpoints of only those existing records adopted into
-- this transit workflow. Unlinked historical transfer metadata is unchanged.
CREATE TRIGGER IF NOT EXISTS inv_transfer_transit_fixed_header
BEFORE UPDATE OF id,from_branch_id,to_branch_id,requested_by ON jos_inventory_transfers
WHEN EXISTS(SELECT 1 FROM inv_transfer_transit_events e WHERE e.transfer_id=OLD.id)
BEGIN SELECT RAISE(ABORT,'immutable transit transfer identity'); END;
CREATE TRIGGER IF NOT EXISTS inv_transfer_transit_fixed_line
BEFORE UPDATE ON jos_inventory_transfer_lines
WHEN EXISTS(SELECT 1 FROM inv_transfer_transit_events e WHERE e.transfer_id IN (OLD.transfer_id,NEW.transfer_id))
BEGIN SELECT RAISE(ABORT,'immutable transit transfer line'); END;
CREATE TRIGGER IF NOT EXISTS inv_transfer_transit_fixed_line_insert
BEFORE INSERT ON jos_inventory_transfer_lines
WHEN EXISTS(SELECT 1 FROM inv_transfer_transit_events e WHERE e.transfer_id=NEW.transfer_id)
BEGIN SELECT RAISE(ABORT,'immutable transit transfer line'); END;
CREATE TRIGGER IF NOT EXISTS inv_transfer_transit_fixed_line_delete
BEFORE DELETE ON jos_inventory_transfer_lines
WHEN EXISTS(SELECT 1 FROM inv_transfer_transit_events e WHERE e.transfer_id=OLD.transfer_id)
BEGIN SELECT RAISE(ABORT,'immutable transit transfer line'); END;
