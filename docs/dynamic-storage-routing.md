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

## Offline review of archive-only provisioning

The guarded SQL lives in `scripts/storage-outbox/2026-12-22-dynamic-storage-mirror-targets.sql`.
Keep it outside the ERP migration set. Raw execution has no bound installation or
schema snapshot and must fail. Never copy it to the generic release planner.
The base queue, its tenant marker and prior receipts must already exist on
the dedicated database. An empty queue is allowed. No installation is created.

`scripts/storage-outbox/provision.mjs` exports an internal maintenance function
`provisionArchive(env, {inventory, approvedId, recovery, baseSQL, mirrorSQL})`.
Bundle it with the existing local TypeScript resolver. Supply both reviewed files as
UTF-8 text. The base file is used only for schema comparison. The authorized caller
must pause routing and writers, resolve the full D1 inventory from the trusted
deployment configuration (binding, database_id, handle), pin the independently
approved archive UUID, and authenticate the fresh encrypted recovery receipt.
The evidence must cover the same binding, databaseId and tenant with encrypted
set to true, integrity equal to ok, and equal sourceDigest and restoredDigest.
Never use HTTP request data or synthetic receipts as authorization. D1 handle
identity alone cannot prove distinct physical IDs. Release policy, authorization,
backup provenance, locking and evidence retention remain with the publisher.

The helper accepts only exact base objects and compatible additive objects,
excluding SQLite internals and the D1 _cf_KV table. A different definition or
unexpected application object stops the operation. The prepared D1 batch checks
the catalog and tenant before and after the three additive statements. On failure
keep routing paused, reconcile the actual schema against the trusted backup, and
preserve all rows and receipts. Roll back application use by leaving the feature
off. Never remove tables or restore over ERP. No publisher, binding, credential,
deployment or provider is installed by this patch.

Run `node scripts/test-storage-outbox.mjs --strict-off` from the project root for
the synthetic checks, including all-destinations-disabled enqueue behavior.
A local SQLite result cannot certify D1, a live provider or a production restore.
This Main revision lacks the PR mirror runtime. The optional enqueue
guard rejects an empty active route for both record and binary producers.
It rechecks configuration before persistence. The provisioning helper never
enables routing. In-flight network operations are outside this enqueue guard.
