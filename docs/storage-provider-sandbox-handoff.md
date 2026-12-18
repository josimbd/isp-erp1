# Approved storage sandbox handoff

This is archival transport and readback, not production routing, provider
qualification, an archive job, or an isolated restore.

Use operator metadata from an independently approved sandbox: installation and
tenant, provider kind, resource identity, failure domain, plan status, current
quota and billing dimensions, and approval time. Report readiness booleans and
redacted receipt IDs only. Never emit vault values, authorization headers,
endpoint query strings or raw provider exception bodies. A profile label is not
evidence of an independent failure domain.

Tracked release configuration does not provision the separate dynamic outbox,
admission list, or provider egress service. Do not click Test Connection on
production: the dynamic probe appends a local rate-limit/audit record, and the
legacy credential test/save may update the credential vault. A successful read
probe does not prove no overage or write eligibility.

| Provider | Approved isolation requirements and blocker |
|---|---|
| R2 | Existing private Standard bucket; account and scoped token or S3 keys. REST adapter has no documented/sent atomic creation condition. Use an R2 binding or documented conditional S3 PUT for immutable qualification. Attest storage and Class A/B caps; a free allowance is not a billing ceiling. |
| D1 archive | Separate DB ID, scoped account token, purpose- and tenant-matched archive schema, and verified account limits. Not the ERP DB or a database clone. |
| KV | Separate namespace and scoped token, but mutable/eventually consistent and unsuitable as strict recovery mirror. |
| Firebase RTDB | Spark or capped approved project and isolated URL, scoped service account/client email and private key; ping/graph only. |
| Firestore | Separate project/database, service-account client email/private key, independently verified free database and usage. Conditional create-by-ID capability. |
| Firebase Storage | Private bucket and scoped service account, but Firebase requires pay-as-you-go Blaze. Keep out of strict free-only qualification. |
| Supabase Storage | Approved existing Free project, private bucket and narrow token for metadata plus tenant-prefix read/insert. No-upsert and authenticated download must be verified on the actual token type. |
| Backblaze B2 | Private bucket, region, scoped key ID/application key and independently verified no-overage caps. Existing PUT does not guarantee no overwrite; same-key uploads can add versions. Strict recovery mirror not yet qualified. |
| S3-compatible | Independent provider or host, approved endpoint, region, private bucket, scoped key and secret. Signed conditional PUT must be verified on the exact implementation. Do not infer free status from trials. |
| Custom REST | Admitted canonical HTTPS origin, archive identity, different read/write tokens, archive v1 protocol and tested immutable behavior. A generic webhook is not supported. |
| Oracle/external/Prometheus | Legacy authenticated archive bridge with independent identity and disk. Prometheus is telemetry-only; external archive is monitoring/BTRC only. Paths on the same disk are not independent. |
| Upstash Redis | Approved existing Free REST resource and scoped token; ping/graph cache only. |
| Cloudinary | Authenticated private media account with API key/secret; media only, not complete backup. |
| GitHub private vault | Approved private disposable repository and archive branch plus scoped token; its PUT is a repository write and must not be invoked without explicit applicable authority. |
| Telegram | Approved bot token and private chat; encrypted sendDocument is still a real message. File-ID receipt required; not conventional storage. FCM validate-only is not storage or delivered push. |

Sources: [R2 REST](https://developers.cloudflare.com/api/r2/objects/methods/put/),
[R2 S3 conditions](https://developers.cloudflare.com/r2/api/s3/conditional-operations/),
[R2 pricing](https://developers.cloudflare.com/r2/pricing/),
[D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/),
[Firebase Storage billing](https://firebase.google.com/docs/storage/faqs-storage-changes-announced-sept-2024),
[RTDB billing](https://firebase.google.com/docs/database/usage/billing),
[Firestore billing](https://firebase.google.com/docs/firestore/pricing),
[Supabase costs](https://supabase.com/docs/guides/platform/cost-control),
[Upstash billing](https://upstash.com/docs/redis/overall/billing),
[B2 caps](https://www.backblaze.com/docs/cloud-storage-create-and-manage-caps-and-alerts),
[B2 versioning](https://www.backblaze.com/docs/cloud-storage-use-cli-to-create-an-application).

1. Stage authenticated tenant/installation/run backup ciphertext at most 90,000
   bytes. Persist the sealed native envelope before dispatch; staging uses fresh
   encryption and must not be repeated as a retry.
2. In an already-approved sandbox, run read-only connection verification,
   write one unique synthetic object, read back both envelope and original
   ciphertext SHA-256, and persist the receipt with target identity and original
   chunk receipt. The locator needs no duplicate full ciphertext. The durable
   attempt checkpoint described below retains the complete locator.
3. Fail over only on a known pre-write failure or quota rejection; reconcile
   the same provider and object on unknown write outcomes. An independently
   selected mirror is an intentional write, not blind ambiguous failover.
4. Restore verification is separate: an independently isolated target and
   verified manifest, schema, data contents and foreign keys are required.
   This helper returns ciphertext only and has no restore destination or writes.

Local tests: node scripts/test-storage-backup-handoff.mjs backup;
node scripts/test-storage-backup-handoff.mjs readback;
node scripts/test-storage-provider-native.mjs.

## Durable attempt checkpoint (local candidate)

The additive attempt schema is only for the assigned isolated storage outbox,
never the ERP database. Run it after the existing dynamic storage outbox schema.
If it is absent, the dispatch claim transaction rolls back before provider
writes. The normal dispatch now persists an exact provider/profile revision
and immutable wire locator in the same local transaction as its one-write
claim and quota reservation. A successful result retains its locator even
when the redundant local encrypted envelope is cleared. Nothing backfills
historical rows.

The server-only reconciliation helper must be called explicitly for one held
record. It is not scheduled or exposed by a route. It only reads the pinned
enabled provider, with no mutation of provider resources. Missing, damaged,
unavailable, or reconfigured destinations stay held; only byte-exact
authenticated positive readback can settle a prior attempt. Never rotate
profile credentials to try to recover an uncertain delivery automatically.
Reconciliation is not deployment or live provider evidence.

The dynamic failover ledger stores one attempt. The separate native chunk
mirror coordinator pins a plan before writing; each independently approved
destination gets its own one-write claim, fresh quota reservation and exact
readback. An unknown or altered write holds only that destination and never
triggers another write to it. No archive ciphertext or credential is stored
in either receipt table. This coordinator is not scheduled or exposed to
users yet. Whole-archive completeness and isolated restore are separate.

Verified locator metadata is not an isolated restore, and
neither the original source snapshot nor custody of the remote bucket is
certified by this ledger. Existing per-provider quota reservations and
the 400 MB D1 storage guard are preserved.

## Bounded whole-archive verification

The server-only whole-archive inspector consumes trusted, previously
checkpointed metadata for one tenant, installation and run, and one approved
provider resource and revision. The catalog must include the manifest locator
and every canonical chunk locator. It fetches the manifest from that mirror
and authenticates it against the scoped archive key. It fails unless the
catalog and authenticated manifest enumerate exactly the same objects and each
chunk passes envelope authentication plus original ciphertext SHA-256.
Different incomplete mirrors cannot be combined into one verified result.
Storage readers and helpers are not shared with an external API or scheduler.

The verify and restore-preview paths are separate. Restore preview additionally
checks D1 page continuity, row types, counts and document chunk integrity using
the existing verifier. A cryptographically authentic but incomplete D1 page
graph can pass ciphertext checks but must fail preview. Nothing is written or
published, and no SQL is executed. The result is fresh readback evidence for
that specific bounded mirror, not an assertion that the source archive
includes every production record, is currently in another mirror, or can be
restored to a particular deployed system.

The existing envelope limit of 90,000 ciphertext bytes per object applies,
with one manifest plus at most six chunks. Checked ciphertext is cached only
within an invocation. This does not assemble large fragments, provision the
catalog, certify external provider accounts, or change the canonical guard.
Local test entrypoints: node scripts/test-storage-backup-native-archive.mjs
verify; node scripts/test-storage-backup-native-archive.mjs restore-preview.

The separate server-only publication entrypoint accepts one already approved
target and a set of exact, previously staged encrypted records. It checks the
entire archive with the restore-preview verifier before claiming or uploading
anything. The isolated journal pins a run-wide digest (scope, destination,
revision, manifest and every locator) before the first write. Retries must use
the original staged bytes and destination. Publication requires verified
immutable body writes and fresh authenticated readback before manifest upload,
then a new whole-archive preview from the same target. Missing or uncertain
evidence holds publication; no automatic failover or destination restore.
Only the winning claim may consume a quota reservation. A reservation callback
may return false only for definite denial without any consumed reservation;
an error or unknown reservation outcome leaves the claim held.
Publication verification is a point-in-time readback, not a cross-object
transaction or authorization to restore. Its returned catalog is not a durable
whole-archive completion attestation. No scheduler or UI invokes this helper.
The `publish` test uses a local SQLite journal and simulated provider HTTP.
