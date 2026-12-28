-- Additive extension to the existing POS document. Only inventory_pos_lines
-- moves stock. Service lines never create a dummy SKU or a stock ledger entry.
CREATE TABLE IF NOT EXISTS pos_service_lines(
 document_id INTEGER NOT NULL REFERENCES inventory_pos_documents(id),
 line_no INTEGER NOT NULL, item_name TEXT NOT NULL CHECK(length(trim(item_name)) BETWEEN 1 AND 140),
 quantity_milli INTEGER NOT NULL CHECK(quantity_milli BETWEEN 1 AND 1000000000),
 unit_price_minor INTEGER NOT NULL CHECK(unit_price_minor BETWEEN 0 AND 1000000000),
 line_minor INTEGER NOT NULL CHECK(line_minor=(quantity_milli*unit_price_minor+500)/1000),
 PRIMARY KEY(document_id,line_no)
);
CREATE TABLE IF NOT EXISTS pos_client_sales(
 document_id INTEGER PRIMARY KEY REFERENCES inventory_pos_documents(id),
 tenant_id TEXT NOT NULL,customer_id INTEGER REFERENCES customers(id),total_minor INTEGER NOT NULL CHECK(total_minor>=0)
);
CREATE INDEX IF NOT EXISTS pos_client_history ON pos_client_sales(tenant_id,customer_id,document_id);
CREATE TABLE IF NOT EXISTS pos_cash_receipts(
 voucher_id INTEGER PRIMARY KEY REFERENCES accounting_vouchers(id),
 document_id INTEGER NOT NULL REFERENCES pos_client_sales(document_id)
);
CREATE INDEX IF NOT EXISTS pos_cash_by_sale ON pos_cash_receipts(document_id);
CREATE VIEW IF NOT EXISTS pos_recorded_cash AS
 WITH RECURSIVE chain(document_id,voucher_id) AS (
   SELECT document_id,voucher_id FROM pos_cash_receipts
   UNION ALL
   SELECT x.document_id,c.replacement_voucher_id FROM chain x
   JOIN accounting_journal_corrections c ON c.original_voucher_id=x.voucher_id
 )
 SELECT x.document_id,v.tenant_id,v.id,v.posted_on,v.reference,v.actor_id,v.net_minor+v.vat_minor+v.sd_minor AS amount
 FROM chain x JOIN accounting_journal_documents v ON v.id=x.voucher_id
 WHERE v.posting_sign=1 AND v.reversed_by_reference IS NULL AND v.kind='income';
CREATE TRIGGER IF NOT EXISTS pos_validate_client_sale BEFORE INSERT ON pos_client_sales
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM inventory_pos_documents d
    WHERE d.id=NEW.document_id AND d.tenant_id=NEW.tenant_id AND d.kind='sale')
   OR (NEW.customer_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM customers c WHERE c.id=NEW.customer_id AND c.archived_at IS NULL))
   OR NEW.total_minor IS NOT (SELECT sum(line_minor) FROM (
     SELECT line_minor FROM inventory_pos_lines WHERE document_id=NEW.document_id UNION ALL
     SELECT line_minor FROM pos_service_lines WHERE document_id=NEW.document_id))
   THEN raise(ABORT,'Invalid sales total or scope') END;
END;
CREATE TRIGGER IF NOT EXISTS pos_validate_receipt BEFORE INSERT ON pos_cash_receipts
BEGIN
 SELECT CASE WHEN NOT EXISTS(
   SELECT 1 FROM pos_client_sales s JOIN accounting_journal_documents v ON v.tenant_id=s.tenant_id
   WHERE s.document_id=NEW.document_id AND v.id=NEW.voucher_id AND v.kind='income'
     AND v.posting_sign=1 AND v.reversed_by_reference IS NULL
     AND v.net_minor+v.vat_minor+v.sd_minor+coalesce((SELECT sum(r.amount) FROM pos_recorded_cash r
       WHERE r.document_id=s.document_id AND r.tenant_id=s.tenant_id),0)<=s.total_minor)
   THEN raise(ABORT,'Sale payment exceeds amount due') END;
END;
CREATE TRIGGER IF NOT EXISTS pos_check_corrected_receipt AFTER INSERT ON accounting_journal_corrections
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM pos_recorded_cash r JOIN pos_client_sales s ON s.document_id=r.document_id
   WHERE r.id=NEW.replacement_voucher_id AND (SELECT sum(amount) FROM pos_recorded_cash WHERE document_id=s.document_id)>s.total_minor)
   THEN raise(ABORT,'Sale payment exceeds amount due') END;
END;
