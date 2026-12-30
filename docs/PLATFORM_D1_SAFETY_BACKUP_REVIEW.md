# Mandatory per-installation D1 safety backup — review boundary

This is an isolated review of the current primary ERP, not a production backup,
restore, migration, deployment, provider enrollment or secret configuration.

## Evidence-backed gap audit

| Existing subsystem | Finding | Review change |
| --- | --- | --- |
| Native backup preflight, schedule and history | Native screen already has daily/weekly/monthly policy, optional notifications and history. Preflight explicitly leaves the backup runner uncertified. An enabled schedule or old history is not backup evidence. | Reuse existing backup section and links; add separate mandatory safety review, not editable by ordinary ISP schedule toggles. |
| `workers/lib/backup-crypto.ts`, manifest and D1 export | Existing HKDF/AES-GCM, bounded pages, encrypted manifests and read-back validation are useful, but legacy paths use only run IDs. Paged export alone does not establish a consistent snapshot. | Optional tenant/date-scoped paths using the same engine and conditional write-once objects with R2 SHA-256 checksums. No old path changes. |
| `tools/disaster-recovery` and recovery agent | Existing authenticated local archive/isolated recovery, immutable output and slot rollback. This is distinct from an R2 same-account D1 safety copy. | No agent/Oracle changes, no actual restore. Review points to existing verified recovery workflow; execution awaits a separately approved qualified adapter. |
| Storage governance / Multi-Storage | Existing storage usage can be unknown; ordinary provider routing/credentials/schedules are tenant-controlled optional copies and not proof of dedicated backup ownership. | Separate installation safety R2 binding and signed evidence; neither optional copies nor tenant schedule OFF/deletion can satisfy or disable the platform safety requirement. |
| Dedicated ISP fleet | Dedicated individual D1 installation and explicit provider identity required. Global platform access may not read customer ISP database contents. | Per-installation redacted signed evidence contract; future fleet consumes verified metadata only, not encryption keys or customer D1/R2 payloads. No cross-installation integration in this branch. |

Cloudflare documents [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/):
Workers Free currently provides 7 days, Workers Paid 30 days. Bookmarks outside
the applicable retention window cannot restore. [R2 pricing](https://developers.cloudflare.com/r2/pricing/)
uses GB-month storage and operation allowances; [R2 platform limits](https://developers.cloudflare.com/r2/platform/limits/)
do not impose an automatic hard 10 GB free-storage deletion cap. An operator's
configured byte budget and 85% watermark are not a free-tier guarantee.

## Qualification contract (all bindings server-only; unset in this review)

A dedicated installation's approved deployment/provisioning process must
independently verify the exact Worker binding, Cloudflare account, D1 ownership
and R2 bucket identity/privacy with control-plane metadata. A separate qualified
backup-agent signing authority must keep its signing/encryption keys off ERP
browser and ordinary tenant settings. R2 bindings cannot report their own
Cloudflare account identity; a signed provider attestation and exact deployment
configuration are therefore required, not a guessed account based on a path.

- `D1_SAFETY_BACKUP_MODE=review-v1`: metadata review is explicitly qualified.
  This is not a runner/restore enable switch.
- `D1_SAFETY_TENANT_ID`, `D1_SAFETY_ACCOUNT_ID`, `D1_SAFETY_DATABASE_ID`,
  `D1_SAFETY_BUCKET`, `D1_SAFETY_INSTALLATION_REVISION`: exact trusted
  installation identity and reviewed provisioning revision. The tenant value
  must match the authenticated installation authority; no URL/query-provided ID.
- `D1_SAFETY_BACKUPS`: dedicated private R2 binding in the same verified
  account, not legacy BACKUPS, Multi-Storage or an arbitrary external S3 endpoint.
- `D1_SAFETY_PUBLIC_KEY`: unpadded base64url raw 32-byte Ed25519 public key.
  Do not generate, request or store a real private key in this review.
- `D1_SAFETY_CAPACITY_BYTES`: positive configured dedicated bucket byte budget,
  never inferred from free pricing. `D1_SAFETY_RETENTION_DAYS` defaults to 30
  (min 7, max 365); `D1_SAFETY_WATERMARK_PERCENT` defaults to 85 (50–90).
  These values are platform-owned, not tenant-editable toggles.

New scoped backup chunks use `backups/tenant-{isp_id}/YYYY-MM-DD/{run-id}/...`
(UTC date). Existing encryption and authenticated manifests bind ciphertext to
the full object key and run identity. Scoped writes require create-only R2
condition, server-checked SHA-256 and read-back. Existing unscoped callers keep
their legacy behavior untouched. The qualified coordinator must use this scope
throughout snapshot export, evidence and isolated verification, enforce private
bucket access and verified retention locks, and hold on failed/partial jobs.
No coordinator or external provider is activated by this branch.

The qualified agent writes signed, bounded metadata at
`backups/tenant-{isp_id}/review-v1.json`. The envelope is exact UTF-8 JSON bytes
encoded as unpadded base64url `payload` with detached Ed25519 `signature`.
The versioned payload schema is documented by the strict `Evidence` and
`Archive` validators in `app/lib/platform-backup-review.server.ts`.
It includes exact account/D1/bucket identities, provisioning revision,
private/dedicated D1 and dedicated safety bucket scope, provider metadata evidence digest, fresh full inventory
and positive configured capacity, verified Time Travel plan/window/bookmark
digest, archive IDs/date/bytes, immutable encrypted manifest hash and R2 ETag,
verified AES-GCM isolated restore evidence digest, same-account distinct
isolated D1 target, retention lock deadlines and protected recovery flags.
Evidence must contain no credentials, raw bookmarks, SQL, personal records or
object plaintext. The pointer may be refreshed, but the per-run evidence and
archive must be retained write-once by the qualified agent; the detached
signature detects modification. Stale/forged or unavailable evidence is HOLD.
The preview reads only that metadata object and bounded encrypted-manifest HEAD
metadata, never archive bodies or business tables. Its trust depends on the
qualified signer and separately verified immutable source; it does not prove
that a real backup or restore occurred in this review.

## Retention / capacity review policy

The deterministic review lists expired, unprotected archives oldest-first
(creation time then ID); preserves the newest two verified archives and
retention-lock deadlines; requires a recent last-known-good archive, finished
job and complete fresh inventory. It will never propose deleting another
installation's objects or archives within the configured retention floor just
to meet capacity. Zero/missing/stale usage, ownership or plan mismatch, missing
manifest checksum, active/unknown jobs or insufficient eligible reduction
produce HOLD. A bounded plan checks at most 16 proposed candidate manifests
plus up to five restore candidates and keeps the last two verified copies
where available; larger plans require separately qualified batching.
An over-budget HOLD is not approval to delete or incur charges. The projected
capacity is a dry run, not actual freed storage or a pricing assurance.

## Restore review

The existing PIN-protected owner System Hub Backup & recovery section includes
redacted readiness, verified plan window and one-click *preview* of a qualifying
archive. No destructive endpoint or POST is added. Before a later actual
queued restore, the owner must explicitly authorize a specific reviewed
installation and isolated target; the qualified runner must re-verify exact
current ownership, complete encrypted manifest, immutable restore evidence,
fresh Time Travel recovery bookmark, job exclusivity, restore slot isolation,
D1 integrity/foreign keys and rollback plan. No automatic restore of primary
or shared production D1; any later reviewed cutover requires separate approval.
Ordinary ISP staff and tenants cannot access the owner Hub or this evidence.
No new table, production storage binding, secrets or live Cloudflare changes are made.
