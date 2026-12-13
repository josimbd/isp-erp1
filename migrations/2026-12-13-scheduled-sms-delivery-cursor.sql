-- Candidate-only independent queued-delivery scan cursor. Existing held-admission
-- state is preserved. No provider call or production migration is authorized.
ALTER TABLE scheduled_custom_sms_admission_cursor ADD COLUMN delivery_state_json TEXT CHECK(length(delivery_state_json)<=256);
