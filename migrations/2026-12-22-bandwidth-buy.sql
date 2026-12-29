-- Bandwidth Buy / shared catalog: additive only. Existing unbound legacy
-- providers are deliberately NOT adopted or exposed by this migration.
CREATE TABLE IF NOT EXISTS bw_catalog_categories(
 id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 140),
 parent_id TEXT,description TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive')),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(tenant_id,id),UNIQUE(tenant_id,name),FOREIGN KEY(tenant_id,parent_id) REFERENCES bw_catalog_categories(tenant_id,id),CHECK(id<>parent_id)
);
CREATE TABLE IF NOT EXISTS bw_catalog_items(
 id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,code TEXT NOT NULL CHECK(length(trim(code)) BETWEEN 1 AND 80),name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 140),
 category_id TEXT NOT NULL,unit TEXT NOT NULL CHECK(length(trim(unit)) BETWEEN 1 AND 40),vat_bps INTEGER NOT NULL CHECK(vat_bps BETWEEN 0 AND 10000),
 income_account_id INTEGER,expense_account_id INTEGER,description TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive')),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(tenant_id,id),UNIQUE(tenant_id,code),FOREIGN KEY(tenant_id,category_id) REFERENCES bw_catalog_categories(tenant_id,id)
);
CREATE TRIGGER IF NOT EXISTS bw_catalog_category_cycle BEFORE UPDATE OF parent_id ON bw_catalog_categories WHEN NEW.parent_id IS NOT NULL
BEGIN SELECT CASE WHEN EXISTS(WITH RECURSIVE child(id) AS (SELECT OLD.id UNION SELECT c.id FROM bw_catalog_categories c JOIN child x ON c.parent_id=x.id WHERE c.tenant_id=OLD.tenant_id) SELECT 1 FROM child WHERE id=NEW.parent_id) THEN RAISE(ABORT,'category parent cycle') END; END;
CREATE TABLE IF NOT EXISTS bw_provider_profiles(
 tenant_id TEXT NOT NULL,provider_id INTEGER NOT NULL UNIQUE REFERENCES bw_providers(id) ON DELETE RESTRICT,
 address TEXT NOT NULL DEFAULT '',mobile TEXT NOT NULL DEFAULT '',website TEXT NOT NULL DEFAULT '',social_link TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,provider_id)
);
CREATE TABLE IF NOT EXISTS bw_buy_bills(
 id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,provider_id INTEGER NOT NULL,provider_name TEXT NOT NULL CHECK(length(provider_name) BETWEEN 1 AND 140),
 bill_no TEXT NOT NULL CHECK(length(trim(bill_no)) BETWEEN 1 AND 80),provider_invoice TEXT NOT NULL DEFAULT '',period TEXT NOT NULL CHECK(length(period)=7),
 issued_on TEXT NOT NULL,due_on TEXT NOT NULL,notes TEXT NOT NULL DEFAULT '',return_note TEXT NOT NULL DEFAULT '',daily INTEGER NOT NULL DEFAULT 0 CHECK(daily IN(0,1)),
 net_minor INTEGER NOT NULL CHECK(typeof(net_minor)='integer' AND net_minor>=0),vat_minor INTEGER NOT NULL CHECK(typeof(vat_minor)='integer' AND vat_minor>=0),
 discount_minor INTEGER NOT NULL DEFAULT 0 CHECK(typeof(discount_minor)='integer' AND discount_minor>=0 AND discount_minor<=net_minor),
 status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','posted','void')),revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
 voucher_id INTEGER UNIQUE REFERENCES accounting_vouchers(id),created_by INTEGER NOT NULL REFERENCES staff(id),
 approved_by INTEGER REFERENCES staff(id),created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(tenant_id,id),UNIQUE(tenant_id,bill_no),FOREIGN KEY(tenant_id,provider_id) REFERENCES bw_provider_profiles(tenant_id,provider_id),
 CHECK(date(issued_on,'+0 days')=issued_on AND date(due_on,'+0 days')=due_on AND due_on>=issued_on),
 CHECK(net_minor+vat_minor-discount_minor>0 AND net_minor+vat_minor-discount_minor<=299999999997),
 CHECK(discount_minor=0 OR vat_minor=0),CHECK((status='posted')=(voucher_id IS NOT NULL)),CHECK((status='posted')=(approved_by IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS bw_buy_provider_invoice_unique ON bw_buy_bills(tenant_id,provider_id,provider_invoice) WHERE provider_invoice<>'' AND status<>'void';
CREATE INDEX IF NOT EXISTS bw_buy_period_idx ON bw_buy_bills(tenant_id,period,status,provider_id);
CREATE TABLE IF NOT EXISTS bw_buy_lines(
 tenant_id TEXT NOT NULL,bill_id TEXT NOT NULL,line_no INTEGER NOT NULL CHECK(line_no>0),item_id TEXT NOT NULL,
 item_name TEXT NOT NULL,unit TEXT NOT NULL,quantity_milli INTEGER NOT NULL CHECK(quantity_milli>0),rate_minor INTEGER NOT NULL CHECK(rate_minor>=0),
 vat_bps INTEGER NOT NULL CHECK(vat_bps BETWEEN 0 AND 10000),from_date TEXT,to_date TEXT,
 base_minor INTEGER NOT NULL CHECK(base_minor>=0),vat_minor INTEGER NOT NULL CHECK(vat_minor>=0),
 PRIMARY KEY(tenant_id,bill_id,line_no),FOREIGN KEY(tenant_id,bill_id) REFERENCES bw_buy_bills(tenant_id,id),FOREIGN KEY(tenant_id,item_id) REFERENCES bw_catalog_items(tenant_id,id)
);
-- Receipt keys prove retries refer to the same normalized mutation. A revision
-- guard in the same D1 batch prevents edits/approval racing one another.
CREATE TABLE IF NOT EXISTS bw_buy_mutations(
 tenant_id TEXT NOT NULL,request_id TEXT NOT NULL,action TEXT NOT NULL,target_id TEXT NOT NULL,fingerprint TEXT NOT NULL,
 expected_revision INTEGER,actor_id INTEGER NOT NULL REFERENCES staff(id),created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,request_id)
);
CREATE TRIGGER IF NOT EXISTS bw_buy_mutation_guard BEFORE INSERT ON bw_buy_mutations
WHEN NEW.action IN ('bill.edit','bill.void','bill.post','bill.pay')
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM bw_buy_bills b WHERE b.tenant_id=NEW.tenant_id AND b.id=NEW.target_id AND b.revision=NEW.expected_revision
   AND b.status=CASE WHEN NEW.action='bill.pay' THEN 'posted' ELSE 'draft' END) THEN RAISE(ABORT,'bandwidth bill changed; reload') END;
END;
CREATE TRIGGER IF NOT EXISTS bw_buy_receipt_immutable_update BEFORE UPDATE ON bw_buy_mutations BEGIN SELECT RAISE(ABORT,'immutable mutation evidence'); END;
CREATE TRIGGER IF NOT EXISTS bw_buy_receipt_immutable_delete BEFORE DELETE ON bw_buy_mutations BEGIN SELECT RAISE(ABORT,'immutable mutation evidence'); END;
CREATE TRIGGER IF NOT EXISTS bw_buy_bill_no_delete BEFORE DELETE ON bw_buy_bills BEGIN SELECT RAISE(ABORT,'retain bandwidth bills'); END;
CREATE TRIGGER IF NOT EXISTS bw_buy_bill_no_posted_edit BEFORE UPDATE ON bw_buy_bills WHEN OLD.status<>'draft'
BEGIN SELECT RAISE(ABORT,'posted or void bill is immutable'); END;
CREATE TRIGGER IF NOT EXISTS bw_buy_bill_post_check BEFORE UPDATE OF status ON bw_buy_bills WHEN NEW.status='posted'
BEGIN
 SELECT CASE WHEN OLD.status<>'draft' OR NEW.tenant_id<>OLD.tenant_id OR NEW.id<>OLD.id OR NOT EXISTS(
   SELECT 1 FROM accounting_vouchers a WHERE a.id=NEW.voucher_id AND a.tenant_id=NEW.tenant_id AND a.kind='vendor_invoice'
     AND a.reference='bw-buy:'||OLD.id AND a.counterparty=OLD.provider_name AND a.posted_on>=OLD.issued_on
     AND a.net_minor=OLD.net_minor-OLD.discount_minor AND a.vat_minor=OLD.vat_minor AND a.sd_minor=0 AND a.actor_id=NEW.approved_by
 ) OR (SELECT count(*) FROM bw_buy_lines l WHERE l.tenant_id=OLD.tenant_id AND l.bill_id=OLD.id)=0
 OR OLD.net_minor<>(SELECT sum(base_minor) FROM bw_buy_lines l WHERE l.tenant_id=OLD.tenant_id AND l.bill_id=OLD.id)
 OR OLD.vat_minor<>(SELECT sum(vat_minor) FROM bw_buy_lines l WHERE l.tenant_id=OLD.tenant_id AND l.bill_id=OLD.id)
 THEN RAISE(ABORT,'invalid bandwidth payable linkage') END;
END;
CREATE TRIGGER IF NOT EXISTS bw_buy_line_insert_guard BEFORE INSERT ON bw_buy_lines
WHEN NOT EXISTS(SELECT 1 FROM bw_buy_bills b WHERE b.tenant_id=NEW.tenant_id AND b.id=NEW.bill_id AND b.status='draft')
BEGIN SELECT RAISE(ABORT,'posted bill lines are immutable'); END;
CREATE TRIGGER IF NOT EXISTS bw_buy_line_update_guard BEFORE UPDATE ON bw_buy_lines BEGIN SELECT RAISE(ABORT,'replace draft lines atomically'); END;
CREATE TRIGGER IF NOT EXISTS bw_buy_line_delete_guard BEFORE DELETE ON bw_buy_lines
WHEN NOT EXISTS(SELECT 1 FROM bw_buy_bills b WHERE b.tenant_id=OLD.tenant_id AND b.id=OLD.bill_id AND b.status='draft')
BEGIN SELECT RAISE(ABORT,'posted bill lines are immutable'); END;
CREATE TABLE IF NOT EXISTS bw_buy_payments(
 tenant_id TEXT NOT NULL,bill_id TEXT NOT NULL,request_id TEXT NOT NULL,voucher_id INTEGER NOT NULL UNIQUE REFERENCES accounting_vouchers(id),
 paid_minor INTEGER NOT NULL CHECK(paid_minor>0),discount_minor INTEGER NOT NULL DEFAULT 0 CHECK(discount_minor>=0),method TEXT NOT NULL CHECK(length(method) BETWEEN 1 AND 40),
 paid_by TEXT NOT NULL,received_by TEXT NOT NULL,reference TEXT NOT NULL,notes TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,request_id),FOREIGN KEY(tenant_id,bill_id) REFERENCES bw_buy_bills(tenant_id,id)
);
CREATE TRIGGER IF NOT EXISTS bw_buy_payment_link_check BEFORE INSERT ON bw_buy_payments
BEGIN
 SELECT CASE WHEN NOT EXISTS(WITH RECURSIVE chain(tenant_id,bill_id,id) AS (
   SELECT tenant_id,id,voucher_id FROM bw_buy_bills WHERE status='posted' AND voucher_id IS NOT NULL AND tenant_id=NEW.tenant_id AND id=NEW.bill_id
   UNION SELECT c.tenant_id,c.bill_id,r.replacement_voucher_id FROM chain c JOIN accounting_journal_corrections r ON r.tenant_id=c.tenant_id AND r.original_voucher_id=c.id
 ), active AS (SELECT c.tenant_id,c.bill_id,v.id,v.net_minor,v.vat_minor FROM chain c JOIN accounting_journal_documents v ON v.tenant_id=c.tenant_id AND v.id=c.id
   WHERE v.kind='vendor_invoice' AND v.posting_sign=1 AND v.reversed_by_reference IS NULL)
 SELECT 1 FROM active b JOIN accounting_vouchers a ON a.vendor_invoice=b.id
   WHERE b.bill_id=NEW.bill_id AND b.tenant_id=NEW.tenant_id AND a.id=NEW.voucher_id AND a.tenant_id=b.tenant_id
     AND a.kind='vendor_payment' AND a.reference='bw-pay:'||NEW.request_id AND a.net_minor=NEW.paid_minor
     AND (NEW.discount_minor=0 OR EXISTS(SELECT 1 FROM accounting_journal_corrections c JOIN accounting_vouchers prior ON prior.id=c.original_voucher_id
       WHERE c.tenant_id=b.tenant_id AND c.reference='bw-dis:'||NEW.request_id AND c.replacement_voucher_id=b.id
         AND prior.net_minor=b.net_minor+NEW.discount_minor AND prior.vat_minor=0 AND b.vat_minor=0)))
 THEN RAISE(ABORT,'invalid bandwidth payment linkage') END;
END;
CREATE TRIGGER IF NOT EXISTS bw_buy_payment_immutable_update BEFORE UPDATE ON bw_buy_payments BEGIN SELECT RAISE(ABORT,'immutable bandwidth payment'); END;
CREATE TRIGGER IF NOT EXISTS bw_buy_payment_immutable_delete BEFORE DELETE ON bw_buy_payments BEGIN SELECT RAISE(ABORT,'immutable bandwidth payment'); END;
