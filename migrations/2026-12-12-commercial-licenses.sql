-- Dedicated master registry. Store only SHA-256 digests of 256-bit random keys.
CREATE TABLE IF NOT EXISTS commercial_licenses (
  domain TEXT PRIMARY KEY NOT NULL CHECK(length(domain) BETWEEN 3 AND 253 AND domain=lower(domain) AND domain NOT GLOB '*[^a-z0-9.-]*'),
  id TEXT NOT NULL UNIQUE CHECK(length(id)=36),
  customer_name TEXT NOT NULL CHECK(length(trim(customer_name)) BETWEEN 1 AND 160),
  key_hash TEXT NOT NULL UNIQUE CHECK(length(key_hash)=64 AND key_hash NOT GLOB '*[^a-f0-9]*'),
  expiry_date TEXT NOT NULL CHECK(length(expiry_date)=10 AND date(expiry_date,'+0 days') IS expiry_date),
  status TEXT NOT NULL CHECK(status IN ('active','suspended')),
  revision TEXT NOT NULL CHECK(length(revision)=36),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
