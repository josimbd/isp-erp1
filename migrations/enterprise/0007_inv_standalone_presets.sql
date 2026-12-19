-- ERP DB only. This is not a tenant or license registry.
CREATE TABLE IF NOT EXISTS inv_standalone_industry_presets (
  code TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 120),
  specification TEXT NOT NULL CHECK(json_valid(specification)),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision >= 1)
);