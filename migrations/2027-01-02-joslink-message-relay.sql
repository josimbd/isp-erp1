-- JOSLink message relay, host side (the owner installation only). Additive
-- only. Lets a client ISP on the owner's WhatsApp or Email setup send through
-- the owner's gateway, paid from the same JOSLink wallet as SMS. The ISP never
-- receives the owner's gateway credentials.
CREATE TABLE IF NOT EXISTS joslink_message_rates (
 account_id TEXT NOT NULL REFERENCES joslink_sms_accounts(account_id),
 channel TEXT NOT NULL CHECK(channel IN('whatsapp','telegram','email')),
 rate_paisa INTEGER NOT NULL CHECK(rate_paisa BETWEEN 1 AND 100000),
 daily_cap INTEGER NOT NULL DEFAULT 500 CHECK(daily_cap BETWEEN 1 AND 100000),
 updated_at_ms INTEGER NOT NULL, updated_by INTEGER,
 PRIMARY KEY(account_id,channel)
);
-- Delivery state per request; the only mutable record, never money. Money
-- stays in joslink_sms_ledger under the key account_id:request_id.
CREATE TABLE IF NOT EXISTS joslink_message_dispatch (
 account_id TEXT NOT NULL REFERENCES joslink_sms_accounts(account_id),
 request_id TEXT NOT NULL CHECK(length(request_id) BETWEEN 8 AND 80 AND request_id NOT GLOB '*[^A-Za-z0-9:._-]*'),
 channel TEXT NOT NULL CHECK(channel IN('whatsapp','telegram','email')),
 status TEXT NOT NULL CHECK(status IN('sending','accepted','rejected','unknown')),
 provider_http_status INTEGER CHECK(provider_http_status IS NULL OR provider_http_status BETWEEN 100 AND 599),
 created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL,
 PRIMARY KEY(account_id,request_id)
);
CREATE INDEX IF NOT EXISTS joslink_message_dispatch_day ON joslink_message_dispatch(account_id,channel,created_at_ms);
