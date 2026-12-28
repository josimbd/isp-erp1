-- Empty additive schema. Rule text, keys and token verifiers are provisioned
-- privately after a verified owner-authorized import, never by a Git seed.
CREATE TABLE IF NOT EXISTS ai_constitution_revisions (
 tenant_id TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision>0),
 actor_staff_id INTEGER NOT NULL,
 operation TEXT NOT NULL CHECK(operation IN ('import','add','edit','toggle','restore')),
 source_digest TEXT NOT NULL CHECK(length(source_digest)=64),
 ciphertext TEXT NOT NULL,
 iv TEXT NOT NULL CHECK(length(iv)=24),
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 PRIMARY KEY(tenant_id, revision),
 CHECK((revision=1 AND operation='import') OR (revision>1 AND operation<>'import'))
);
CREATE TRIGGER IF NOT EXISTS ai_constitution_revisions_no_update
 BEFORE UPDATE ON ai_constitution_revisions
 BEGIN SELECT RAISE(ABORT,'constitution history is append-only'); END;
CREATE TRIGGER IF NOT EXISTS ai_constitution_revisions_no_delete
 BEFORE DELETE ON ai_constitution_revisions
 BEGIN SELECT RAISE(ABORT,'constitution history is append-only'); END;
