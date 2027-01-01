-- Restores the Branch and POP archive columns for new installations.
-- Live isp-erp-db already applied a migration of this exact name on
-- 2026-11-14, so D1 skips this file there. A fresh database built from
-- migrations gets the same columns and indexes that live has, which the
-- wallet service view (pops.archived_at) and the branch suite need.
ALTER TABLE branches ADD COLUMN archived_at TEXT;
ALTER TABLE pops ADD COLUMN archived_at TEXT;
CREATE INDEX IF NOT EXISTS idx_branches_archive_status
  ON branches(archived_at,status,name);
CREATE INDEX IF NOT EXISTS idx_pops_archive_branch_status
  ON pops(archived_at,branch_id,status,name);
