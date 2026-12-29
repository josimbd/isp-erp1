CREATE TABLE IF NOT EXISTS isp_demo_policy (
 id INTEGER PRIMARY KEY CHECK(id=1), signup INTEGER NOT NULL CHECK(signup IN (0,1)),
 days INTEGER NOT NULL CHECK(days>0), session_minutes INTEGER NOT NULL CHECK(session_minutes>0),
 attempts INTEGER NOT NULL CHECK(attempts>0), window_seconds INTEGER NOT NULL CHECK(window_seconds>0),
 client_limit INTEGER NOT NULL CHECK(client_limit>0)
);
CREATE TABLE IF NOT EXISTS isp_demo_accounts (
 id TEXT PRIMARY KEY, company TEXT NOT NULL, email TEXT UNIQUE NOT NULL,
 digest TEXT NOT NULL, salt TEXT NOT NULL, iterations INTEGER NOT NULL,
 expires INTEGER NOT NULL, session_hash TEXT UNIQUE, session_end INTEGER
);
CREATE TABLE IF NOT EXISTS isp_demo_limits (bucket TEXT PRIMARY KEY, until_ms INTEGER NOT NULL, hits INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS isp_demo_limit_end ON isp_demo_limits(until_ms);
CREATE TABLE IF NOT EXISTS isp_demo_bills (
 tenant TEXT NOT NULL REFERENCES isp_demo_accounts(id), id TEXT NOT NULL,
 client TEXT NOT NULL, taka INTEGER NOT NULL CHECK(taka>0), paid INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(tenant,id)
);
CREATE TABLE IF NOT EXISTS isp_demo_upgrades (
 account TEXT PRIMARY KEY REFERENCES isp_demo_accounts(id),
 requested INTEGER NOT NULL, live_origin TEXT UNIQUE, activated INTEGER, approved_by INTEGER,
 CHECK ((live_origin IS NULL AND activated IS NULL AND approved_by IS NULL) OR
 (live_origin IS NOT NULL AND activated IS NOT NULL AND approved_by IS NOT NULL))
);