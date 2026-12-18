CREATE TABLE IF NOT EXISTS inv_public_tokens (
  tenant_id TEXT NOT NULL REFERENCES inv_settings(tenant_id),
  document_id INTEGER NOT NULL REFERENCES inventory_pos_documents(id),
  token_hash TEXT NOT NULL UNIQUE CHECK(length(token_hash)=64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
  public_ref TEXT NOT NULL UNIQUE CHECK(length(public_ref)=32 AND public_ref NOT GLOB '*[^0-9a-f]*'),
  issued_by INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at TEXT,
  PRIMARY KEY(tenant_id,document_id)
);