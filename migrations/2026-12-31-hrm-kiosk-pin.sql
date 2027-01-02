-- Additive kiosk PIN sign-in for the existing shared attendance kiosk.
-- Employees, device mappings, attendance events and payroll are not modified.
CREATE TABLE IF NOT EXISTS hrm_kiosk_pin_policies (
 tenant_id TEXT PRIMARY KEY CHECK(length(tenant_id) BETWEEN 1 AND 64),
 pin_salt TEXT NOT NULL CHECK(length(pin_salt)=32 AND pin_salt NOT GLOB '*[^0-9a-f]*'),
 pin_required INTEGER NOT NULL DEFAULT 0 CHECK(pin_required IN (0,1)),
 updated_by INTEGER NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
 updated_at_ms INTEGER NOT NULL CHECK(typeof(updated_at_ms)='integer' AND updated_at_ms>0)
);
CREATE TABLE IF NOT EXISTS hrm_kiosk_pins (
 tenant_id TEXT NOT NULL REFERENCES hrm_kiosk_pin_policies(tenant_id),
 staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
 pin_digest TEXT NOT NULL CHECK(length(pin_digest)=64 AND pin_digest NOT GLOB '*[^0-9a-f]*'),
 updated_by INTEGER NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
 updated_at_ms INTEGER NOT NULL CHECK(typeof(updated_at_ms)='integer' AND updated_at_ms>0),
 PRIMARY KEY(tenant_id,staff_id),
 UNIQUE(tenant_id,pin_digest)
);
CREATE TABLE IF NOT EXISTS hrm_kiosk_pin_attempts (
 tenant_id TEXT NOT NULL,
 device_id INTEGER NOT NULL REFERENCES hrm_attendance_devices(id) ON DELETE RESTRICT,
 failed INTEGER NOT NULL DEFAULT 0 CHECK(failed>=0),
 window_ends_ms INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(tenant_id,device_id)
);
