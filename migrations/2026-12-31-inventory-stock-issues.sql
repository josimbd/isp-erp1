-- Additive: internal stock issue to a client, branch/POP or staff member, and
-- returns of issued stock. Triggers keep stock, serials and the ledger atomic.
CREATE TABLE IF NOT EXISTS inventory_stock_issues(
 id INTEGER PRIMARY KEY,tenant_id TEXT NOT NULL,ref TEXT NOT NULL,
 branch_id INTEGER NOT NULL REFERENCES jos_inventory_branches(id),
 target_kind TEXT NOT NULL CHECK(target_kind IN('client','location','staff')),
 target_id INTEGER NOT NULL,target_name TEXT NOT NULL,note TEXT NOT NULL DEFAULT '',
 digest TEXT NOT NULL,actor_id INTEGER NOT NULL REFERENCES staff(id),
 issued_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE(tenant_id,ref),
 CHECK(target_kind<>'location' OR target_id<>branch_id)
);
CREATE INDEX IF NOT EXISTS inventory_stock_issue_target ON inventory_stock_issues(tenant_id,target_kind,target_id,id);
CREATE TABLE IF NOT EXISTS inventory_stock_issue_lines(
 issue_id INTEGER NOT NULL REFERENCES inventory_stock_issues(id),line_no INTEGER NOT NULL,
 item_id INTEGER NOT NULL REFERENCES inventory_items(id),
 serial_unit_id INTEGER REFERENCES jos_inventory_serial_units(id),
 quantity_milli INTEGER NOT NULL CHECK(quantity_milli BETWEEN 1 AND 1000000000),
 PRIMARY KEY(issue_id,line_no),CHECK(serial_unit_id IS NULL OR quantity_milli=1000)
);
CREATE TABLE IF NOT EXISTS inventory_stock_returns(
 id INTEGER PRIMARY KEY,tenant_id TEXT NOT NULL,ref TEXT NOT NULL,
 issue_id INTEGER NOT NULL,line_no INTEGER NOT NULL,
 quantity_milli INTEGER NOT NULL CHECK(quantity_milli BETWEEN 1 AND 1000000000),
 actor_id INTEGER NOT NULL REFERENCES staff(id),returned_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(tenant_id,ref),FOREIGN KEY(issue_id,line_no) REFERENCES inventory_stock_issue_lines(issue_id,line_no)
);
CREATE INDEX IF NOT EXISTS inventory_stock_return_line ON inventory_stock_returns(issue_id,line_no);
-- Walk-in contact for a sale. Existing receipts stay unchanged.
CREATE TABLE IF NOT EXISTS inventory_pos_contacts(
 document_id INTEGER PRIMARY KEY REFERENCES inventory_pos_documents(id),mobile TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS inventory_stock_issue_post AFTER INSERT ON inventory_stock_issue_lines
BEGIN
 SELECT CASE WHEN NEW.serial_unit_id IS NULL AND EXISTS(SELECT 1 FROM jos_inventory_serial_units WHERE inventory_item_id=NEW.item_id) THEN RAISE(ABORT,'serialized item requires serial') END;
 UPDATE jos_inventory_serial_units SET
  status=(SELECT CASE target_kind WHEN 'client' THEN 'assigned' WHEN 'staff' THEN 'reserved' ELSE 'in_stock' END FROM inventory_stock_issues WHERE id=NEW.issue_id),
  client_id=(SELECT CASE target_kind WHEN 'client' THEN target_id END FROM inventory_stock_issues WHERE id=NEW.issue_id),
  branch_id=(SELECT CASE target_kind WHEN 'location' THEN target_id ELSE branch_id END FROM inventory_stock_issues WHERE id=NEW.issue_id),
  updated_at=CURRENT_TIMESTAMP
  WHERE id=NEW.serial_unit_id AND inventory_item_id=NEW.item_id AND status='in_stock' AND client_id IS NULL
   AND branch_id=(SELECT branch_id FROM inventory_stock_issues WHERE id=NEW.issue_id);
 SELECT CASE WHEN NEW.serial_unit_id IS NOT NULL AND changes()<>1 THEN RAISE(ABORT,'serial unavailable') END;
 UPDATE jos_inventory_branch_stock SET quantity=round(quantity-NEW.quantity_milli/1000.0,3),updated_at=CURRENT_TIMESTAMP
  WHERE inventory_item_id=NEW.item_id AND branch_id=(SELECT branch_id FROM inventory_stock_issues WHERE id=NEW.issue_id)
   AND round(quantity-reserved_quantity,3)>=NEW.quantity_milli/1000.0;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'insufficient available stock') END;
 INSERT INTO jos_inventory_stock_ledger(inventory_item_id,serial_unit_id,movement_type,quantity_delta,branch_id,reference_type,reference_id,idempotency_key,actor_id)
  SELECT NEW.item_id,NEW.serial_unit_id,CASE target_kind WHEN 'location' THEN 'transfer_out' ELSE 'assignment' END,-NEW.quantity_milli/1000.0,
   branch_id,'stock_issue',id,'issue:'||id||':'||NEW.line_no,actor_id FROM inventory_stock_issues WHERE id=NEW.issue_id;
 INSERT INTO jos_inventory_branch_stock(branch_id,inventory_item_id,quantity)
  SELECT target_id,NEW.item_id,NEW.quantity_milli/1000.0 FROM inventory_stock_issues WHERE id=NEW.issue_id AND target_kind='location'
  ON CONFLICT(branch_id,inventory_item_id) DO UPDATE SET quantity=round(quantity+excluded.quantity,3),updated_at=CURRENT_TIMESTAMP;
 INSERT INTO jos_inventory_stock_ledger(inventory_item_id,serial_unit_id,movement_type,quantity_delta,branch_id,reference_type,reference_id,idempotency_key,actor_id)
  SELECT NEW.item_id,NEW.serial_unit_id,'transfer_in',NEW.quantity_milli/1000.0,target_id,'stock_issue',id,'issue:'||id||':'||NEW.line_no||':in',actor_id
  FROM inventory_stock_issues WHERE id=NEW.issue_id AND target_kind='location';
END;
CREATE TRIGGER IF NOT EXISTS inventory_stock_return_post AFTER INSERT ON inventory_stock_returns
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM inventory_stock_issues i JOIN inventory_stock_issue_lines l ON l.issue_id=i.id
   WHERE i.id=NEW.issue_id AND l.line_no=NEW.line_no AND i.tenant_id=NEW.tenant_id AND i.target_kind<>'location'
    AND (SELECT sum(quantity_milli) FROM inventory_stock_returns WHERE issue_id=NEW.issue_id AND line_no=NEW.line_no)<=l.quantity_milli)
  THEN RAISE(ABORT,'return exceeds issued stock') END;
 UPDATE jos_inventory_serial_units SET status='in_stock',client_id=NULL,updated_at=CURRENT_TIMESTAMP
  WHERE id=(SELECT serial_unit_id FROM inventory_stock_issue_lines WHERE issue_id=NEW.issue_id AND line_no=NEW.line_no)
   AND EXISTS(SELECT 1 FROM inventory_stock_issues i WHERE i.id=NEW.issue_id AND i.branch_id=jos_inventory_serial_units.branch_id
    AND (i.target_kind='client' AND jos_inventory_serial_units.status='assigned' AND jos_inventory_serial_units.client_id=i.target_id
     OR i.target_kind='staff' AND jos_inventory_serial_units.status='reserved'));
 SELECT CASE WHEN changes()<>1 AND EXISTS(SELECT 1 FROM inventory_stock_issue_lines WHERE issue_id=NEW.issue_id AND line_no=NEW.line_no AND serial_unit_id IS NOT NULL)
  THEN RAISE(ABORT,'serial unavailable') END;
 INSERT INTO jos_inventory_branch_stock(branch_id,inventory_item_id,quantity)
  SELECT i.branch_id,l.item_id,NEW.quantity_milli/1000.0 FROM inventory_stock_issues i JOIN inventory_stock_issue_lines l ON l.issue_id=i.id
  WHERE i.id=NEW.issue_id AND l.line_no=NEW.line_no
  ON CONFLICT(branch_id,inventory_item_id) DO UPDATE SET quantity=round(quantity+excluded.quantity,3),updated_at=CURRENT_TIMESTAMP;
 INSERT INTO jos_inventory_stock_ledger(inventory_item_id,serial_unit_id,movement_type,quantity_delta,branch_id,reference_type,reference_id,idempotency_key,actor_id)
  SELECT l.item_id,l.serial_unit_id,'return',NEW.quantity_milli/1000.0,i.branch_id,'stock_issue',i.id,'issue-return:'||NEW.id,NEW.actor_id
  FROM inventory_stock_issues i JOIN inventory_stock_issue_lines l ON l.issue_id=i.id WHERE i.id=NEW.issue_id AND l.line_no=NEW.line_no;
END;
