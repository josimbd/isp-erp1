-- Additive private evidence for resolutions of assigned support tickets.
CREATE TABLE IF NOT EXISTS field_ticket_resolutions (
  id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id),
  staff_id INTEGER NOT NULL REFERENCES staff(id),
  note TEXT NOT NULL CHECK(length(note)<=2000),
  photo_key TEXT,
  photo_type TEXT CHECK(photo_type IN ('image/jpeg','image/png','image/webp')),
  photo_sha256 TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK(length(trim(note))>0 OR photo_key IS NOT NULL),
  CHECK((photo_key IS NULL AND photo_type IS NULL AND photo_sha256 IS NULL) OR
    (photo_key IS NOT NULL AND photo_type IS NOT NULL AND photo_sha256 IS NOT NULL AND length(photo_sha256)=64))
);
CREATE INDEX IF NOT EXISTS field_ticket_resolutions_history ON field_ticket_resolutions(tenant_id,ticket_id,created_at DESC);
CREATE INDEX IF NOT EXISTS field_ticket_assigned_active ON tickets(assigned_to,status,id);
