# Backup and restore verification boundary

The local candidate adds server-only, bounded replication of already-created
tenant-scoped encrypted archives to independent R2 mirrors and a **read-only**
restore preview. It does not enable any route, scheduler, provider, binding,
migration or production restore. Existing R2 archives and settings are unchanged.

## Backup

- A trusted producer must create the existing encrypted chunks and manifest with
  `deriveBackupArchiveKey(root, {tenantId, installationId, runId})`. The
  authenticated run receipt and canonical scope must come from tenant-scoped
  server state. The existing global-key archive is not a valid scoped input.
- Registrations must establish verified resource identity and failure domain
  server-side. Do not trust an administrator-entered label, URL, or multiple
  paths on the same physical disk as independent recovery destinations.
- `mirrorVerifiedBackup` does not write the source. It checks the source
  manifest, authenticates each chunk, conditionally creates on the configured
  R2 target, and reads back to verify SHA-256 and exact byte length. The manifest
  is written last. A matching existing ciphertext is safe to reuse after a
  prior partial run; a different existing object is never overwritten.
- An independent failure does not stop another mirror. Return states are
  `verified` (all selected targets), `degraded` (at least one selected target),
  and `unverified` (none). Provider exceptions are not exposed. Chunk objects
  from interrupted attempts are left intact; no deletion is attempted.
- The bounded helper rejects manifests with more than six chunks and allows at
  most three mirrors per invocation. A durable checkpointed queue and a
  consistent source snapshot are required before full ERP archives can be
  admitted. No quota/retention or canonical D1 400 MB/FIFO policies are changed.

## Restore

- `previewScopedBackupRestore` only reads the selected mirror and verifies
  scoped authentication, ciphertext digests, D1 page continuity, table count,
  typed row fields, and listed document chunks. It returns counts only. It does
  not accept a destination, execute received SQL or store plaintext.
- This is a preview, not a completed isolated restore. Actual D1/R2 drill
  orchestration must verify a separately provisioned destination, source
  snapshot completeness, schema compatibility, record counts/content,
  foreign keys, and object inventory. An authenticated manifest alone is not
  proof of database snapshot consistency or disaster-recovery readiness.
- Selective/full restore, live rollback, downloadable JSON/SQL, complete
  document manifests, provider connection verification, schedule/retention,
  and operator approval/receipt flows remain outside this candidate.

## Tests

Run from the repository root:

```sh
node scripts/test-backup-mirror-restore.mjs backup
node scripts/test-backup-mirror-restore.mjs restore
node scripts/test-backup-isolated.mjs
node scripts/test-backup-d1-export.mjs
node scripts/test-backup-d1-verify.mjs
```

### Bounded, isolated document drill

The isolated document helper consumes trusted source and destination binding
identities, an installation-scoped archive key and a document's verified chunk
receipt. It rejects the same binding, wrong tenant, reordered chunks, or an
unsafe destination key before attempting writes. The destination is restricted
to an approved, separate recovery prefix and a bounded (8 MiB) single-object
drill. Conditional create enforces no overwrite; the helper checks SHA-256
against returned bytes. A failed or ambiguous verification never deletes or
overwrites a potentially pre-existing recovery object. It doesn’t authorize a
production restore; only the trusted caller may supply identities and the
authenticated receipt. Larger restores still need an independently reviewed
durable coordinator.

Separate local workerd R2 fixture tests (no Cloudflare account credentials or
remote resources):

- `node scripts/test-backup-isolated-r2-drill.mjs backup`: source range read,
  AES-GCM archive publication, ciphertext SHA-256 and no restore.
- `node scripts/test-backup-isolated-r2-drill.mjs restore`: actual object
  written to a distinct local repository, SHA-256 read-back, empty document,
  no overwrite, no cross-tenant read and no mutation of source. It does not
  qualify remote access, external provider behavior, or production recovery.
