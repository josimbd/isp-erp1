# Collector structured activity ledger (offline candidate)

The Oracle/Ubuntu Collector adapter can use the local SQLite receipt module
once a separately approved service integration is implemented. This candidate
does not start services, change host config, emit events to ERP, or use D1.
The existing Oracle QA and production release event logs remain unchanged.

* Pass a pinned file descriptor for an approved non-D1 directory owned by the
  dedicated service UID, mode 0700, and an open file descriptor for a unique
  provisioned 32-byte random key. The key must be single-link, mode 0600,
  owned by the service UID. Provision it under protected installation
  permissions, never in source, chat, archived receipt data or the same
  untrusted restore bundle. The caller must open both descriptors without
  following symlinks. The module creates its DB only in explicit initialization
  and validates the DB and sidecars without following symlinks.
* `initialize_ledger` creates the initial checkpoint exactly once. Use
  `append_receipt` only for already-authorized executions or their observed
  outcomes. Fields are fixed: UUIDv4 event and task IDs, typed action and
  outcome. Do not supply customer IDs, notes, request bodies, shell commands,
  tokens or hardware identifiers. Retries with the same event ID and identical
  fields are idempotent; conflicting reuse fails. An accepted receipt does not
  prove completion, and the ledger is not an authorization or execution API.
* The database, including an authenticated head and indexed immutable receipt
  rows, uses serialized SQLite transactions. The 64 MiB database limit stops
  new appends on storage exhaustion rather than dropping history. The volume
  must have space for the SQLite journal too. Handle failures explicitly
  before enabling a live producer; retries must be bounded, never wipe or
  recreate missing evidence, and never silently evict a receipt.
* `verify_receipts` performs a full read-only chain scan. Preserve a trusted
  checkpoint in separately controlled storage to detect complete replay,
  truncation or replacement with an earlier valid copy. The local HMAC checks
  detect unauthorized changes without the key; they do not prove event truth
  against a compromised key holder, service account or host administrator.
  Append checks the sealed head and tail, not every older receipt. Schedule a
  full authenticated review before relying on history or reporting integrity.
* Tested with Python and real private temporary SQLite files on Linux. Oracle
  service integration, permissions on its actual mount, key escrow, external
  checkpoint custody and crash/recovery acceptance remain unverified.
