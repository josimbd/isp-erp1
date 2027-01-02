-- Wording of the billing portal that System Hub may change, in Bangla and English.
CREATE TABLE IF NOT EXISTS saas_portal_texts (
 text_key TEXT PRIMARY KEY NOT NULL CHECK(text_key IN ('login','expired','pay')),
 text_bn TEXT NOT NULL DEFAULT '' CHECK(length(text_bn)<=400),
 text_en TEXT NOT NULL DEFAULT '' CHECK(length(text_en)<=400),
 updated_at_ms INTEGER NOT NULL DEFAULT 0
);
