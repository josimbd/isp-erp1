-- Preserve display-name columns; only explicit scoped assignment changes write identity arrays.
-- Historical name-only values are not automatically resolved to a staff identity.
ALTER TABLE customers ADD COLUMN connected_by_staff_ids TEXT;
ALTER TABLE customers ADD COLUMN assigned_to_staff_ids TEXT;
