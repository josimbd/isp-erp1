-- Additive Accounting, Income, Expense and Daily Account ledger.
-- Nothing existing is dropped or altered. Amounts are stored in paisa
-- (1 BDT = 100) as integers so daily balances never drift from rounding.
CREATE TABLE IF NOT EXISTS accounting_entries(
 id INTEGER PRIMARY KEY,
 tenant_id TEXT NOT NULL,
 entry_type TEXT NOT NULL CHECK(entry_type IN ('INCOME','EXPENSE')),
 category TEXT NOT NULL CHECK(length(trim(category)) BETWEEN 1 AND 80),
 account_head TEXT NOT NULL CHECK(account_head IN ('Cash','bKash','Nagad','Bank','Other')),
 amount INTEGER NOT NULL CHECK(amount>0 AND amount<=100000000000),
 reference_type TEXT NOT NULL CHECK(reference_type IN ('manual','opening','isp_payment','pos_receipt')),
 reference_id TEXT NOT NULL CHECK(length(reference_id) BETWEEN 1 AND 80),
 note TEXT CHECK(note IS NULL OR length(note)<=500),
 entry_date TEXT NOT NULL CHECK(entry_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
 created_by INTEGER REFERENCES staff(id) ON DELETE SET NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 voided_at TEXT,
 voided_by INTEGER REFERENCES staff(id) ON DELETE SET NULL,
 -- One ledger row per source record: replaying a sync or a double-submitted
 -- form can never create a second entry for the same payment or receipt.
 UNIQUE(tenant_id,reference_type,reference_id),
 CHECK(reference_type<>'opening' OR entry_type='INCOME')
);
CREATE INDEX IF NOT EXISTS accounting_entries_by_day ON accounting_entries(tenant_id,entry_date,account_head) WHERE voided_at IS NULL;
CREATE INDEX IF NOT EXISTS accounting_entries_by_type ON accounting_entries(tenant_id,entry_type,entry_date,category) WHERE voided_at IS NULL;

-- Mirrored ledger rows are owned by their source. Only manual and opening
-- rows may be edited by staff, and every row keeps its original amount.
CREATE TRIGGER IF NOT EXISTS accounting_entries_guard BEFORE UPDATE ON accounting_entries
WHEN NEW.tenant_id IS NOT OLD.tenant_id OR NEW.reference_type IS NOT OLD.reference_type OR NEW.reference_id IS NOT OLD.reference_id
 OR NEW.entry_type IS NOT OLD.entry_type
 OR (OLD.reference_type IN ('manual','opening') AND (NEW.amount IS NOT OLD.amount OR NEW.account_head IS NOT OLD.account_head
   OR NEW.entry_date IS NOT OLD.entry_date OR NEW.category IS NOT OLD.category OR (OLD.voided_at IS NOT NULL AND NEW.voided_at IS NULL)))
BEGIN SELECT raise(ABORT,'accounting entry is immutable'); END;
CREATE TRIGGER IF NOT EXISTS accounting_entries_no_delete BEFORE DELETE ON accounting_entries
BEGIN SELECT raise(ABORT,'void accounting entries instead of deleting'); END;

-- Ledger start date and sync throttle, one row per installation tenant.
CREATE TABLE IF NOT EXISTS accounting_sync_state(
 tenant_id TEXT PRIMARY KEY,
 start_date TEXT NOT NULL CHECK(start_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
 synced_at_ms INTEGER NOT NULL DEFAULT 0,
 updated_by INTEGER REFERENCES staff(id) ON DELETE SET NULL,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
