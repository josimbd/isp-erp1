-- Isolated JOSLink central D1 only, after apps/control-plane/schema.sql. Never
-- apply to an ERP installation database. Additive; nothing here runs by itself.
-- JOSLink packages, prices and per-ISP plans. Central control database only.
-- Packages reuse saas_services; client slabs reuse saas_service_plans.
CREATE TABLE IF NOT EXISTS saas_package_terms (
 tenant_id TEXT NOT NULL,
 service_id TEXT NOT NULL,
 branch_limit INTEGER CHECK(branch_limit IS NULL OR (typeof(branch_limit)='integer' AND branch_limit BETWEEN 1 AND 10000)),
 sort_order INTEGER NOT NULL DEFAULT 0 CHECK(typeof(sort_order)='integer'),
 PRIMARY KEY(tenant_id,service_id),
 FOREIGN KEY(tenant_id,service_id) REFERENCES saas_services(tenant_id,service_id) ON DELETE RESTRICT
);
CREATE TABLE IF NOT EXISTS saas_catalog_settings (
 tenant_id TEXT PRIMARY KEY NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 free_count INTEGER NOT NULL CHECK(typeof(free_count)='integer' AND free_count BETWEEN 0 AND 3650),
 free_unit TEXT NOT NULL CHECK(free_unit IN ('day','week','month','year')),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(typeof(revision)='integer' AND revision>0),
 updated_by TEXT NOT NULL,
 updated_at_ms INTEGER NOT NULL CHECK(typeof(updated_at_ms)='integer')
);
CREATE TABLE IF NOT EXISTS saas_term_discounts (
 tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 months INTEGER NOT NULL CHECK(typeof(months)='integer' AND months BETWEEN 1 AND 120),
 discount_bp INTEGER NOT NULL DEFAULT 0 CHECK(typeof(discount_bp)='integer' AND discount_bp BETWEEN 0 AND 10000),
 enabled INTEGER NOT NULL DEFAULT 1 CHECK(typeof(enabled)='integer' AND enabled IN (0,1)),
 PRIMARY KEY(tenant_id,months)
);
CREATE TABLE IF NOT EXISTS saas_isp_plans (
 tenant_id TEXT PRIMARY KEY NOT NULL REFERENCES saas_tenants(tenant_id) ON DELETE RESTRICT,
 catalog_tenant_id TEXT NOT NULL,
 service_id TEXT NOT NULL,
 custom_price_minor INTEGER CHECK(custom_price_minor IS NULL OR (typeof(custom_price_minor)='integer' AND custom_price_minor BETWEEN 0 AND 100000000000)),
 active_clients INTEGER CHECK(active_clients IS NULL OR (typeof(active_clients)='integer' AND active_clients BETWEEN 0 AND 10000000)),
 clients_at_ms INTEGER,
 modules_json TEXT CHECK(modules_json IS NULL OR (json_valid(modules_json) AND json_type(modules_json)='array' AND length(modules_json)<=4096)),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(typeof(revision)='integer' AND revision>0),
 updated_by TEXT NOT NULL,
 updated_at_ms INTEGER NOT NULL CHECK(typeof(updated_at_ms)='integer'),
 FOREIGN KEY(catalog_tenant_id,service_id) REFERENCES saas_services(tenant_id,service_id) ON DELETE RESTRICT
);
CREATE TABLE IF NOT EXISTS saas_control_audit_details (
 request_id TEXT PRIMARY KEY NOT NULL REFERENCES saas_control_audit(request_id) ON DELETE RESTRICT,
 before_json TEXT CHECK(before_json IS NULL OR (json_valid(before_json) AND length(before_json)<=8192)),
 after_json TEXT CHECK(after_json IS NULL OR (json_valid(after_json) AND length(after_json)<=8192))
);
CREATE TRIGGER IF NOT EXISTS saas_audit_details_no_update BEFORE UPDATE ON saas_control_audit_details BEGIN
 SELECT RAISE(ABORT,'audit records are immutable');
END;
CREATE TRIGGER IF NOT EXISTS saas_audit_details_no_delete BEFORE DELETE ON saas_control_audit_details BEGIN
 SELECT RAISE(ABORT,'audit records are immutable');
END;
-- Single-use request numbers from the Master System Hub. Rows expire in minutes.
CREATE TABLE IF NOT EXISTS saas_control_requests (
 nonce TEXT PRIMARY KEY NOT NULL CHECK(length(nonce) BETWEEN 22 AND 64),
 expires_at_ms INTEGER NOT NULL CHECK(typeof(expires_at_ms)='integer')
);

-- Starting values. INSERT OR IGNORE keeps every later edit made in the Hub.
INSERT OR IGNORE INTO saas_module_catalog(module_key) VALUES ('fiber'),('vas');
-- An existing grant keeps what it could already open: fiber follows OLT/ONU, and
-- OTT & VAS had no switch before.
INSERT OR IGNORE INTO saas_module_grants(tenant_id,module_key,enabled) SELECT tenant_id,'fiber',enabled FROM saas_module_grants WHERE module_key='olt_onu';
INSERT OR IGNORE INTO saas_module_grants(tenant_id,module_key,enabled) SELECT DISTINCT tenant_id,'vas',1 FROM saas_module_grants;
INSERT OR IGNORE INTO saas_tenants(tenant_id,display_name,state) VALUES('joslink','JOSLink','active');
INSERT OR IGNORE INTO saas_services(tenant_id,service_id,name_en,name_bn,feature_keys_json,enabled) VALUES('joslink','basic','Basic','বেসিক','["dashboard","clients","billing","payments","mikrotik","pppoe_monitoring","accounting","branches","customer_portal","notifications","branding"]',1);
INSERT OR IGNORE INTO saas_package_terms(tenant_id,service_id,branch_limit,sort_order) VALUES('joslink','basic',1,1);
INSERT OR IGNORE INTO saas_service_plans(tenant_id,service_id,plan_id,name_en,name_bn,billing_cycle,currency,price_minor,client_limit,enabled) VALUES
 ('joslink','basic','slab-1','Up to 300 clients','300 গ্রাহক পর্যন্ত','monthly','BDT',50000,300,1),
 ('joslink','basic','slab-2','Up to 600 clients','600 গ্রাহক পর্যন্ত','monthly','BDT',75000,600,1),
 ('joslink','basic','slab-3','Up to 1200 clients','1200 গ্রাহক পর্যন্ত','monthly','BDT',110000,1200,1),
 ('joslink','basic','slab-4','Up to 2000 clients','2000 গ্রাহক পর্যন্ত','monthly','BDT',160000,2000,1),
 ('joslink','basic','slab-5','Up to 3500 clients','3500 গ্রাহক পর্যন্ত','monthly','BDT',230000,3500,1),
 ('joslink','basic','slab-6','Up to 5000 clients','5000 গ্রাহক পর্যন্ত','monthly','BDT',300000,5000,1),
 ('joslink','basic','slab-7','Up to 8000 clients','8000 গ্রাহক পর্যন্ত','monthly','BDT',390000,8000,1),
 ('joslink','basic','slab-8','Up to 12000 clients','12000 গ্রাহক পর্যন্ত','monthly','BDT',500000,12000,1);
INSERT OR IGNORE INTO saas_services(tenant_id,service_id,name_en,name_bn,feature_keys_json,enabled) VALUES('joslink','standard','Standard','স্ট্যান্ডার্ড','["dashboard","clients","billing","payments","mikrotik","pppoe_monitoring","accounting","branches","customer_portal","notifications","branding","olt_onu","fiber","switch_monitoring","collector","btrc_logs","reseller","mobile","support","inventory"]',1);
INSERT OR IGNORE INTO saas_package_terms(tenant_id,service_id,branch_limit,sort_order) VALUES('joslink','standard',3,2);
INSERT OR IGNORE INTO saas_service_plans(tenant_id,service_id,plan_id,name_en,name_bn,billing_cycle,currency,price_minor,client_limit,enabled) VALUES
 ('joslink','standard','slab-1','Up to 300 clients','300 গ্রাহক পর্যন্ত','monthly','BDT',75000,300,1),
 ('joslink','standard','slab-2','Up to 600 clients','600 গ্রাহক পর্যন্ত','monthly','BDT',110000,600,1),
 ('joslink','standard','slab-3','Up to 1200 clients','1200 গ্রাহক পর্যন্ত','monthly','BDT',165000,1200,1),
 ('joslink','standard','slab-4','Up to 2000 clients','2000 গ্রাহক পর্যন্ত','monthly','BDT',240000,2000,1),
 ('joslink','standard','slab-5','Up to 3500 clients','3500 গ্রাহক পর্যন্ত','monthly','BDT',345000,3500,1),
 ('joslink','standard','slab-6','Up to 5000 clients','5000 গ্রাহক পর্যন্ত','monthly','BDT',450000,5000,1),
 ('joslink','standard','slab-7','Up to 8000 clients','8000 গ্রাহক পর্যন্ত','monthly','BDT',600000,8000,1),
 ('joslink','standard','slab-8','Up to 12000 clients','12000 গ্রাহক পর্যন্ত','monthly','BDT',825000,12000,1);
INSERT OR IGNORE INTO saas_services(tenant_id,service_id,name_en,name_bn,feature_keys_json,enabled) VALUES('joslink','premium','Premium','প্রিমিয়াম','["dashboard","clients","billing","payments","mikrotik","pppoe_monitoring","accounting","branches","customer_portal","notifications","branding","olt_onu","fiber","switch_monitoring","collector","btrc_logs","reseller","mobile","support","inventory","hrm","vas"]',1);
INSERT OR IGNORE INTO saas_package_terms(tenant_id,service_id,branch_limit,sort_order) VALUES('joslink','premium',NULL,3);
INSERT OR IGNORE INTO saas_service_plans(tenant_id,service_id,plan_id,name_en,name_bn,billing_cycle,currency,price_minor,client_limit,enabled) VALUES
 ('joslink','premium','slab-1','Up to 300 clients','300 গ্রাহক পর্যন্ত','monthly','BDT',125000,300,1),
 ('joslink','premium','slab-2','Up to 600 clients','600 গ্রাহক পর্যন্ত','monthly','BDT',185000,600,1),
 ('joslink','premium','slab-3','Up to 1200 clients','1200 গ্রাহক পর্যন্ত','monthly','BDT',275000,1200,1),
 ('joslink','premium','slab-4','Up to 2000 clients','2000 গ্রাহক পর্যন্ত','monthly','BDT',400000,2000,1),
 ('joslink','premium','slab-5','Up to 3500 clients','3500 গ্রাহক পর্যন্ত','monthly','BDT',575000,3500,1),
 ('joslink','premium','slab-6','Up to 5000 clients','5000 গ্রাহক পর্যন্ত','monthly','BDT',750000,5000,1),
 ('joslink','premium','slab-7','Up to 8000 clients','8000 গ্রাহক পর্যন্ত','monthly','BDT',875000,8000,1),
 ('joslink','premium','slab-8','Up to 12000 clients','12000 গ্রাহক পর্যন্ত','monthly','BDT',1000000,12000,1);
INSERT OR IGNORE INTO saas_term_discounts(tenant_id,months,discount_bp,enabled) VALUES ('joslink',1,0,1),('joslink',3,0,1),('joslink',6,0,1),('joslink',12,0,1),('joslink',24,0,1),('joslink',36,0,1);
INSERT OR IGNORE INTO saas_catalog_settings(tenant_id,free_count,free_unit,updated_by,updated_at_ms) VALUES('joslink',30,'day','migration',0);
