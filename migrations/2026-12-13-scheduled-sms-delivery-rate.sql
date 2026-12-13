-- Candidate-only rolling delivery-pass admission timestamp, separate from both cursors.
-- No production migration, cron wiring or provider delivery is authorized.
ALTER TABLE scheduled_custom_sms_admission_cursor ADD COLUMN delivery_last_pass_at_ms INTEGER CHECK(typeof(delivery_last_pass_at_ms)='integer' AND delivery_last_pass_at_ms>0 OR delivery_last_pass_at_ms IS NULL);
