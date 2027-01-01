-- Additive: where a public new-connection request came from and whether the
-- ISP already has service there. Existing requests are untouched.
CREATE TABLE IF NOT EXISTS customer_request_coverage(
 request_id INTEGER PRIMARY KEY REFERENCES customer_requests(id),
 coverage TEXT NOT NULL CHECK(coverage IN ('covered','nearby','outside','unknown')),
 area_name TEXT,
 distance_m INTEGER CHECK(distance_m IS NULL OR distance_m>=0),
 latitude REAL CHECK(latitude IS NULL OR latitude BETWEEN -90 AND 90),
 longitude REAL CHECK(longitude IS NULL OR longitude BETWEEN -180 AND 180),
 accuracy_m REAL,
 ip_hash TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS customer_request_coverage_by_ip ON customer_request_coverage(ip_hash,created_at);
