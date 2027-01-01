-- Additive: which office each ledger row belongs to. 'head' is Head Office,
-- 'b:<id>' a Branch and 'p:<id>' a POP. Existing rows stay with Head Office.
ALTER TABLE accounting_entries ADD COLUMN unit TEXT NOT NULL DEFAULT 'head' CHECK(unit='head' OR unit GLOB 'b:[0-9]*' OR unit GLOB 'p:[0-9]*');
CREATE INDEX IF NOT EXISTS accounting_entries_by_unit ON accounting_entries(tenant_id,unit,entry_date) WHERE voided_at IS NULL;
CREATE TRIGGER IF NOT EXISTS accounting_entries_unit_guard BEFORE UPDATE OF unit ON accounting_entries
WHEN NEW.unit IS NOT OLD.unit
BEGIN SELECT raise(ABORT,'accounting entry office is immutable'); END;
