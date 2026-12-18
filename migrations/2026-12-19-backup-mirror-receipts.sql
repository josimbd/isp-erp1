-- Additive, for the assigned isolated archive outbox only. Metadata, no raw archive data.
CREATE TABLE IF NOT EXISTS storage_mirror_plan_v1 (
 tenant_id TEXT NOT NULL,
 record_id TEXT NOT NULL,
 plan_digest TEXT NOT NULL CHECK(length(plan_digest)=64),
 PRIMARY KEY(tenant_id,record_id)
);
CREATE TABLE IF NOT EXISTS storage_mirror_target_v1 (
 tenant_id TEXT NOT NULL,
 record_id TEXT NOT NULL,
 plan_digest TEXT NOT NULL CHECK(length(plan_digest)=64),
 resource TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('held','verified')),
 PRIMARY KEY(tenant_id,record_id,resource)
);
