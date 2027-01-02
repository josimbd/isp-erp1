-- Public product website sign-up requests (isolated control-plane DB only).
-- A request is a lead: it never creates a tenant, license, module grant,
-- resource assignment, credential, payment or ERP row by itself. Master Admin
-- converts it through the existing pending-ISP registry path.
CREATE TABLE IF NOT EXISTS site_signup_requests (
 request_id TEXT PRIMARY KEY NOT NULL CHECK(length(request_id)=36),
 reference TEXT NOT NULL UNIQUE CHECK(length(reference)=11 AND substr(reference,1,3)='JL-' AND substr(reference,4) NOT GLOB '*[^A-Z0-9]*'),
 kind TEXT NOT NULL CHECK(kind IN ('trial','demo','purchase')),
 business_name TEXT NOT NULL CHECK(length(trim(business_name)) BETWEEN 2 AND 120),
 contact_name TEXT NOT NULL CHECK(length(trim(contact_name)) BETWEEN 2 AND 80),
 phone TEXT NOT NULL CHECK(length(phone)=11 AND substr(phone,1,2)='01' AND phone NOT GLOB '*[^0-9]*'),
 email TEXT NOT NULL CHECK(length(email) BETWEEN 5 AND 200 AND instr(email,'@')>1 AND email=lower(email)),
 area TEXT NOT NULL DEFAULT '' CHECK(length(area)<=120),
 client_count INTEGER CHECK(client_count IS NULL OR (typeof(client_count)='integer' AND client_count BETWEEN 0 AND 1000000)),
 service_id TEXT NOT NULL CHECK(length(service_id) BETWEEN 1 AND 63 AND service_id NOT GLOB '*[^a-z0-9-]*'),
 plan_id TEXT CHECK(plan_id IS NULL OR (length(plan_id) BETWEEN 1 AND 63 AND plan_id NOT GLOB '*[^a-z0-9-]*')),
 plan_revision INTEGER CHECK(plan_revision IS NULL OR (typeof(plan_revision)='integer' AND plan_revision>0)),
 requested_slug TEXT CHECK(requested_slug IS NULL OR (length(requested_slug) BETWEEN 3 AND 40 AND requested_slug NOT GLOB '*[^a-z0-9-]*' AND substr(requested_slug,1,1)<>'-' AND substr(requested_slug,-1,1)<>'-')),
 note TEXT NOT NULL DEFAULT '' CHECK(length(note)<=1000),
 language TEXT NOT NULL CHECK(language IN ('bn','en')),
 state TEXT NOT NULL DEFAULT 'new' CHECK(state IN ('new','contacted','converted','rejected')),
 tenant_id TEXT REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 revision INTEGER NOT NULL DEFAULT 1 CHECK(typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991),
 created_at_ms INTEGER NOT NULL CHECK(typeof(created_at_ms)='integer' AND created_at_ms>0),
 updated_at_ms INTEGER NOT NULL CHECK(typeof(updated_at_ms)='integer' AND updated_at_ms>=created_at_ms),
 updated_by TEXT CHECK(updated_by IS NULL OR length(trim(updated_by)) BETWEEN 1 AND 256),
 CHECK((state='converted' AND tenant_id IS NOT NULL) OR (state<>'converted' AND tenant_id IS NULL))
);
-- One open request per phone and product keeps retries idempotent.
CREATE UNIQUE INDEX IF NOT EXISTS site_signup_open_phone
 ON site_signup_requests(phone,service_id) WHERE state IN ('new','contacted');
CREATE INDEX IF NOT EXISTS site_signup_state_idx ON site_signup_requests(state,created_at_ms);
CREATE TRIGGER IF NOT EXISTS site_signup_insert_guard BEFORE INSERT ON site_signup_requests
WHEN NEW.state<>'new' OR NEW.revision<>1 OR NEW.tenant_id IS NOT NULL OR NEW.updated_by IS NOT NULL OR NEW.updated_at_ms<>NEW.created_at_ms BEGIN
 SELECT RAISE(ABORT,'new sign-up requests start pending');
END;
-- Staff changes are revision-fenced; a converted or rejected request is final.
CREATE TRIGGER IF NOT EXISTS site_signup_update_guard BEFORE UPDATE ON site_signup_requests
WHEN NEW.revision<>OLD.revision+1 OR OLD.state IN ('converted','rejected') OR NEW.updated_by IS NULL
 OR NEW.request_id<>OLD.request_id OR NEW.reference<>OLD.reference OR NEW.phone<>OLD.phone OR NEW.email<>OLD.email
 OR NEW.service_id<>OLD.service_id OR NEW.created_at_ms<>OLD.created_at_ms BEGIN
 SELECT RAISE(ABORT,'sign-up request changed or final');
END;
-- Keyed daily counters for abuse control. Buckets are secret-keyed hashes, never raw IPs or phones.
CREATE TABLE IF NOT EXISTS site_signup_throttle (
 bucket TEXT PRIMARY KEY NOT NULL CHECK(length(bucket)=64 AND bucket NOT GLOB '*[^a-f0-9]*'),
 window_start_ms INTEGER NOT NULL CHECK(typeof(window_start_ms)='integer' AND window_start_ms>0),
 hits INTEGER NOT NULL CHECK(typeof(hits)='integer' AND hits BETWEEN 1 AND 1000000)
);
CREATE INDEX IF NOT EXISTS site_signup_throttle_window_idx ON site_signup_throttle(window_start_ms);
