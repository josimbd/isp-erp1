-- Other Cloudflare accounts that can hold ISP databases, and which ISP is on which.
CREATE TABLE IF NOT EXISTS saas_nodes (
 node_id TEXT PRIMARY KEY NOT NULL CHECK(length(node_id) BETWEEN 1 AND 40),
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
 origin TEXT NOT NULL UNIQUE CHECK(origin LIKE 'https://%' AND length(origin)<=200),
 enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
 -- New ISPs, registrations included, go here. None means the JOSLink account itself.
 is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0,1)),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 updated_by TEXT NOT NULL,
 updated_at_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS saas_tenant_nodes (
 tenant_id TEXT PRIMARY KEY NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 node_id TEXT NOT NULL REFERENCES saas_nodes(node_id) ON DELETE RESTRICT
);
