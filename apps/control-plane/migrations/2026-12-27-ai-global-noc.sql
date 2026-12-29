-- REVIEW ONLY. ISOLATED PLATFORM CONTROL-PLANE DB, NOT tenant ERP D1.
-- Existing saas_tenants / saas_licenses / saas_enterprise_controls stay authoritative.
-- tenant_id identifies the authenticated publisher (owner platform scope);
-- target_tenant_id is the recipient tenant. No wildcard/global private rows.
CREATE TABLE IF NOT EXISTS saas_ai_global_solutions (
 tenant_id TEXT NOT NULL CHECK(length(trim(tenant_id))>0),
 publication_id TEXT NOT NULL,
 version INTEGER NOT NULL CHECK(version>0),
 category TEXT NOT NULL,
 hardware_profile_ref TEXT,
 title_bn TEXT NOT NULL,title_en TEXT NOT NULL,
 guidance_bn TEXT NOT NULL,guidance_en TEXT NOT NULL,
 content_digest TEXT NOT NULL CHECK(length(content_digest)=64 AND content_digest NOT GLOB '*[^0-9a-f]*'),
 status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(status IN('DRAFT','PUBLISHED','REVOKED')),
 reviewed_by TEXT,
 reviewed_at TEXT,
 signature_ref TEXT,
 scope_policy TEXT NOT NULL DEFAULT 'EXPLICIT_TENANTS' CHECK(scope_policy IN('EXPLICIT_TENANTS','ALL_ELIGIBLE_TENANTS')),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,publication_id,version),
 CHECK(status<>'PUBLISHED' OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND signature_ref IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS saas_ai_global_solution_grants (
 tenant_id TEXT NOT NULL REFERENCES saas_tenants(tenant_id),
 publisher_tenant_id TEXT NOT NULL,
 publication_id TEXT NOT NULL,
 version INTEGER NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 granted_by TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,publisher_tenant_id,publication_id,version),
 FOREIGN KEY(publisher_tenant_id,publication_id,version) REFERENCES saas_ai_global_solutions(tenant_id,publication_id,version)
);
CREATE TRIGGER IF NOT EXISTS saas_ai_global_immutable BEFORE UPDATE ON saas_ai_global_solutions
WHEN NEW.tenant_id<>OLD.tenant_id OR NEW.publication_id<>OLD.publication_id OR NEW.version<>OLD.version
 OR (OLD.status IN('PUBLISHED','REVOKED') AND (NEW.category<>OLD.category OR NEW.hardware_profile_ref IS NOT OLD.hardware_profile_ref OR NEW.title_bn<>OLD.title_bn OR NEW.title_en<>OLD.title_en OR NEW.guidance_bn<>OLD.guidance_bn OR NEW.guidance_en<>OLD.guidance_en OR NEW.content_digest<>OLD.content_digest OR NEW.scope_policy<>OLD.scope_policy OR NEW.signature_ref IS NOT OLD.signature_ref OR NEW.reviewed_by IS NOT OLD.reviewed_by OR NEW.reviewed_at IS NOT OLD.reviewed_at))
 OR (OLD.status='PUBLISHED' AND NEW.status NOT IN('PUBLISHED','REVOKED')) OR (OLD.status='REVOKED' AND NEW.status<>'REVOKED')
BEGIN SELECT RAISE(ABORT,'Published solutions are immutable versions'); END;
-- Existing central plan matrix feature keys proposed: feature.ai_command_center,
-- feature.optical_distribution, feature.ai_global_noc. In managed installs
-- absence of explicit central allowance denies access; local default remains OFF.
