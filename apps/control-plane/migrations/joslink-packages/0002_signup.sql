-- Isolated JOSLink central D1 only, after 0001_packages.sql.
-- Contact details an ISP gives when it registers. Central database only.
CREATE TABLE IF NOT EXISTS saas_isp_contacts (
 tenant_id TEXT PRIMARY KEY NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 owner_name TEXT NOT NULL CHECK(length(trim(owner_name)) BETWEEN 1 AND 120),
 mobile TEXT NOT NULL UNIQUE CHECK(length(mobile)=11 AND mobile NOT GLOB '*[^0-9]*'),
 email TEXT NOT NULL UNIQUE CHECK(length(email) BETWEEN 6 AND 254 AND email=lower(email)),
 created_at_ms INTEGER NOT NULL CHECK(typeof(created_at_ms)='integer')
);
CREATE TABLE IF NOT EXISTS saas_signup_attempts (
 bucket TEXT PRIMARY KEY NOT NULL CHECK(length(bucket)=64),
 attempts INTEGER NOT NULL CHECK(typeof(attempts)='integer' AND attempts>0),
 expires_at_ms INTEGER NOT NULL CHECK(typeof(expires_at_ms)='integer')
);
CREATE TABLE IF NOT EXISTS saas_signup_codes (
 signup_id TEXT PRIMARY KEY NOT NULL CHECK(length(signup_id)=36),
 code_hash TEXT NOT NULL CHECK(length(code_hash)=64),
 details_json TEXT NOT NULL CHECK(json_valid(details_json)),
 next_channel INTEGER NOT NULL CHECK(typeof(next_channel)='integer' AND next_channel>=0),
 sends INTEGER NOT NULL CHECK(typeof(sends)='integer' AND sends>0),
 tries INTEGER NOT NULL DEFAULT 0 CHECK(typeof(tries)='integer' AND tries>=0),
 expires_at_ms INTEGER NOT NULL CHECK(typeof(expires_at_ms)='integer')
);
