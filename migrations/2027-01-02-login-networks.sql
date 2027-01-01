-- Additive: internet provider seen for a login address, for the login history.
CREATE TABLE IF NOT EXISTS login_networks(
 ip_address TEXT PRIMARY KEY CHECK(length(ip_address) BETWEEN 2 AND 64),
 provider TEXT NOT NULL CHECK(length(provider) BETWEEN 1 AND 120),
 asn INTEGER,
 seen_at TEXT NOT NULL DEFAULT (datetime('now'))
);
