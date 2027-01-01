-- Additive only. Bilingual Q&A and ISP policy text stays in ai_learned_solutions (one source of truth,
-- with its draft -> approve -> retire history). This table adds the owner's ON/OFF switch and entry kind
-- for the zero-cost built-in AI. An entry without a row is ON and treated as Q&A.
CREATE TABLE IF NOT EXISTS ai_training_knowledge (
 tenant_id TEXT NOT NULL REFERENCES ai_command_settings(tenant_id),
 solution_id TEXT NOT NULL CHECK(length(solution_id) BETWEEN 1 AND 128),
 kind TEXT NOT NULL DEFAULT 'QA' CHECK(kind IN('QA','POLICY')),
 enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN(0,1)),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 updated_by TEXT NOT NULL CHECK(length(trim(updated_by))>0),
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,solution_id)
);
CREATE INDEX IF NOT EXISTS ai_training_knowledge_switch ON ai_training_knowledge(tenant_id,enabled);
CREATE TRIGGER IF NOT EXISTS ai_training_knowledge_identity BEFORE UPDATE ON ai_training_knowledge
WHEN NEW.tenant_id<>OLD.tenant_id OR NEW.solution_id<>OLD.solution_id OR NEW.revision<=OLD.revision
BEGIN SELECT RAISE(ABORT,'Knowledge switch identity and revision are append-only'); END;
CREATE TRIGGER IF NOT EXISTS ai_training_knowledge_retain BEFORE DELETE ON ai_training_knowledge
BEGIN SELECT RAISE(ABORT,'Switch the knowledge entry OFF instead of deleting it'); END;
