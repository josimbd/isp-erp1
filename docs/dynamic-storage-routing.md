# Dynamic storage (local feature branch)

Storage Governance retains the existing D1/R2 configuration. The new panel
stores tenant-scoped, opt-in external archive policies. No credential, account,
quota or provider is preconfigured. Up to 24 profiles and eight priorities per
family are supported. Disabled profiles are visible only in the explicitly
opened admin management disclosure.

## Opt-in and operational boundaries

- Canonical data stays where it is. New external encrypted archival copies
  cover committed router ping/traffic, scheduled security archive slices,
  verified OLT/router configuration captures and non-identity staff documents.
  No download path, existing data, invoice generation or billing behavior is
  replaced. This is not historical backfill, full ERP restore or invoice-PDF
  mirroring. Raw credentials, NID documents and staff photos are not mirrored.
- Native providers are eligible by family. Cloudflare D1 is an encrypted
  archive destination, not a database clone. Custom REST uses the admitted
  storage-archive v1 health, record GET and idempotent PUT contract, not
  arbitrary webhook delivery.
- Platform supplies an installation-unique 32-byte hex STORAGE_VAULT_ROOT_KEY,
  an isolated STORAGE_DYNAMIC_OUTBOX binding, and an approved
  STORAGE_PROVIDER_EGRESS service binding. Provision just one matching row
  in storage_dynamic_installation_v1. Apply the additive outbox schema only
  to that separate binding, not to the operational ERP DB. No such prod
  binding, migration or service was installed by this branch.
- Platform admission in STORAGE_DYNAMIC_ADMISSIONS_JSON matches tenant, kind,
  accountRef, resourceRef, usageEndpoint, and origin for dynamic S3/custom
  egress. The reviewed egress service must allow only approved public HTTPS
  destinations, verify and pin public DNS at connection time, never follow
  redirects, and not log authentication data. UI entry alone grants no
  outbound access.
- Provider quota comes from an admitted read-only meter. Its bounded JSON
  response supplies tenant, profileId, checkedAtMs, zeroOverage, usedBytes,
  limitBytes, and metrics (used and limit per metered dimension). An operator
  must certify real provider-side no-overage bounds and tenant allocation.
  Meter observations expire after two minutes. Capacity stays unknown if
  the meter is absent, unauthenticated, invalid or stale. A Firebase Storage
  adapter does not imply a no-billing plan; Wasabi trials are not presumed
  production-free. No paid APIs or plans are required for tests.
- A provider is evaluated in priority order. At 80% projected usage, or a
  verified pre-write connection failure, the next eligible provider is tried.
  If a PUT may already have succeeded, hold it for reconciliation instead of
  writing a duplicate elsewhere. Successful destinations are read back and
  verified before their receipt is recorded.
- Delivery remains off without explicit STORAGE_DYNAMIC_ROUTING_ENABLED=1
  and an enabled rule/provider. The outbox processes one record per five-minute
  wake, and at most one write per newer quota observation for each provider.
  Peak telemetry and multipart throughput must be separately load tested.
  Verify all fragment receipts before any future retirement. Pending or
  ambiguous jobs retain encrypted payloads; there is no automatic deletion.

## Local validation

Node 22: run typecheck, Vite build, test-storage-dynamic.mjs and the existing
native adapter, draft, storage guard, and frozen RouterOS regressions. Tests use
synthetic accounts/storage only. No provider traffic, deployment or paid
subscription was used.

## Strict OFF and optional selective multi-save

- Disabled providers are excluded from all automatic archive delivery, active
  routing, health probes and active alert results. Explicit password-verified
  enable is a one-time admission test; a failed admission leaves it OFF. An
  in-flight request dispatched before disable cannot be recalled; configuration
  is rechecked immediately before every subsequent outbound operation and
  before a receipt can trigger another action. An ambiguous write is held for
  review, not replayed. Manual latency is elapsed authenticated read/quota
  verification, not ICMP; Workers cannot attest the connected IP. Saved
  endpoints remain protected and are not returned as links.
- The legacy priority route defaults are unchanged. Backup and admitted
  document media may opt into selective multi-save only after provisioning the
  additive `2026-12-22-dynamic-storage-mirror-targets.sql` schema on the
  existing dedicated archive outbox; never apply it to the ERP D1 database.
  Each encrypted record or fragment is independently pinned to a selected
  provider and tracked by its own queue state/receipt. Disabling/removing a
  target or switching mode pauses its uncommitted copies; no substitute
  destination or duplicate failover is attempted. A group is idempotent across
  retries and mode changes. Original records and unresolved copies remain
  intact; no automatic copy/backup removal is introduced. The latest bounded
  provider observations contain status and timestamp only; OFF providers are
  excluded from alerts. Existing unresolved receipts are not cleared by a
  single successful health probe.
- Cloudinary uses the existing authenticated encrypted RAW adapter for admitted
  media; it is not a public CDN endpoint for identity documents. GitHub uses
  the existing private-repository encrypted chunk readback adapter for backups.
  Both still require confirmed no-overage admission and fresh provider meter
  evidence; they are not unlimited free storage. Telegram remains a distinct
  receipt-based draft, not an active dynamic key-addressed destination. Storj
  or MinIO may use an admitted S3-compatible endpoint only if a real zero-
  overage plan and approved egress configuration are verified. ImageKit, MEGA,
  pCloud, direct WebDAV/SFTP and private NAS access are not qualified dynamic
  adapters; reuse an approved registered relay/agent where supported rather
  than accepting arbitrary outbound IPs.
- Full D1 backup scheduling and retention certification remain separate from
  this bounded archive queue. The existing backup restore-certification gate
  is retained: no full D1 export, recovery validation, live provider proof,
  automatic purge, NID/photo mirroring or paid activation occurred.
