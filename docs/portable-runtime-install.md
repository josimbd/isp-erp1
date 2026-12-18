# Phase 5 portable ERP launcher handover / হস্তান্তর

**Status: offline installer candidate, not a released ERP build.**
The repository's normal Dockerfile/Compose and portable qualification runtime
are tests, not a serving ERP image. No installation, registry load, service or
scheduled task was run on a real host. Do not install the qualification image
as a tenant ERP.

## Prerequisites / প্রস্তুতি

A separately reviewed **serving** Docker archive, a detached OpenSSL SHA-256
signature over the exact UTF-8 `manifest.json` bytes, and the genuine public key
obtained independently of the bundle. The key and private runtime environment
file are explicit local inputs, not Git data. An archive is identified by
`archiveSha256` as well as the image config's `sha256:` ID. Only one untagged,
non-root image is admitted; no overwrite of an installed tag, automatic image
pull, existing tenant import, Docker data-root relocation or ERP startup
setting is inferred.

```json
{
  "schema": 1,
  "artifact": "portable-erp-runtime",
  "archiveSha256": "<64 lowercase hex>",
  "imageId": "sha256:<64 lowercase hex>",
  "uid": 101,
  "gid": 101
}
```

Bundle layout: `manifest.json`, `manifest.sig`, `image.tar`. The reviewed
serving image must bind its business store to `/var/lib/erp/data` and persistent
application logs to `/var/lib/erp/logs`, run as the manifest UID/GID, operate
with a read-only container filesystem and private writable directories, and
perform independent tenant/license enrollment. The launcher does not fake
those capabilities. No port is published by default. Optional explicitly
provided app/host ports bind only to the discovered IPv4 loopback. A trusted
TLS ingress and any remote exposure are separate release qualification.

## Ubuntu

1. Choose an existing writable ext4/XFS/Btrfs volume owned by root. The
   wizard lists mounts and block devices; selecting a block device requires
   exactly one already-mounted path. Non-root mounts require the exact UUID
   and automatic writable entry already in fstab. The installer refuses an
   unmounted or unpersisted volume; it does not edit fstab or partition/format.
2. Start the wizard: `sudo ./tools/portable-installer/install-ubuntu.sh`.
   It asks for the chosen disk, approved bundle, trust key and private
   root-owned runtime-env file; type `INSTALL` to confirm the local install.
   For unattended reviewed invocation, use `install-ubuntu.sh install --help`.
   The Ubuntu distro Docker engine is installed only if missing and authorized
   with `--install-dependencies`; an existing Docker boot policy is not changed.
3. The systemd instance depends on the selected mount and validates its UUID
   again before start and during supervision. Existing directories are never
   adopted or overwritten. Data and application logs are bound to newly
   created instance directories on the selected disk. Device replacement,
   missing mount or drift stops operation instead of writing to the system
   disk. Startup success still requires an app-level health/readiness test
   against the real signed image on a disposable host.
4. Optional `--collector-health` publishes a minimal logical observation for
   manual collector pairing described below. Without it, nothing is published.

## Windows

Use elevated `install-windows.bat` (PowerShell child) for **Docker Engine in
WSL 2**, not Docker Desktop. Bootstrap WSL 2 first if missing; Windows feature
activation may require a reboot. Provide an approved Ubuntu WSL tar and
independently trusted SHA-256, with systemd configured for PID 1 and the
verification prerequisites. The launcher enumerates existing volumes and
requires a healthy fixed NTFS drive. It imports a **new** isolated Ubuntu
distribution into a VHDX on that drive. Database I/O goes through Linux ext4,
never directly through DrvFS. Existing distributions, Docker Desktop,
partitions, BitLocker state and unrelated drive files are untouched.

The owning Windows account's startup task checks the selected Volume ID
again, keeps WSL running and supplies a fresh physical volume measurement.
The ERP service denies startup if that measurement is absent, stale, or at
the 90% cap. A measured host cap cannot be hidden by the VHDX's virtual free
space. Deleting small disposable files inside the VHDX may not immediately
shrink the backing VHDX, so unreclaimed host pressure keeps the ERP stopped;
there is no silent compaction or forced deletion of protected data.

Actual no-login startup with the exact Windows/WSL version, S4U policy,
BitLocker unlock policy, WSL owner account and a controlled reboot is
**unverified**. Docker Desktop-only/native Windows, Hyper-V-disabled systems,
and Windows ARM/architecture parity are not claimed. See Microsoft Learn:
[WSL basic commands](https://learn.microsoft.com/windows/wsl/basic-commands)
and [systemd on WSL](https://learn.microsoft.com/windows/wsl/systemd).

## 90% storage guard / ফাইল সুরক্ষা

Only the **new installation-owned private launcher diagnostics spool** is
eligible for the oldest-first cleanup. Every invocation checks the mount
UUID. At 90% the guard enumerates managed FIFO names, expected instance
marker, regular file status, original owner, inode/device, and a single
link; it never follows symlinks or walks outside its spool. A pass is bounded
to 128 files. Application/business database files, BTRC/security/audit logs,
uploads, backups, existing logs and configuration are never eligible.
If safe cleanup cannot bring use below the cap the runtime is held stopped,
not switched to a different disk. Do not put other files into the spool.

A real removal emits a separate atomically replaced root-only
`/var/lib/erp-portable/<installation-id>/last-cleanup.json` receipt. Its exact
schema is canonical UTF-8 sorted compact JSON with a single trailing LF:

```json
{
  "schema": 1,
  "installationId": "<32 lowercase hex>",
  "volumeUuid": "<exact selected filesystem UUID>",
  "observedAt": "<RFC3339 UTC>",
  "usedPercentBefore": 90,
  "usedPercentAfter": 89,
  "backingPercent": 0,
  "removedCount": 1
}
```

The two percentage fields represent the guarded native filesystem; the backing
percentage is zero on Ubuntu and measured on Windows. The count is 1–128.
Crossing a threshold without removing any eligible file never produces an
actuation receipt. It is not evidence of pre-existing application log deletion.

The optional root-owned 0644 atomic **projection** is
`/run/erp-portable-health/<installation-id>/collector-health.json`.
Its root-controlled directories are 0755. Select it in the authorized
collector configuration and require matching `installationRef`. Schema:
`{schema:1,observedAt,installationRef,storage:{role:"selected",total_bytes,used_bytes},cleanup?:{receipt,removed_files}}`.
The cleanup identifier is the SHA-256 of canonical private receipt bytes
only when that receipt is fresh (five minutes or less) and its installation
and current volume UUID match. There is no raw disk identity, path,
credential or contact information in the projection. The projection is
local only and enables neither collector connectivity nor a notification
channel.

## Acceptance and recovery / যাচাই

Run `python3 scripts/test-portable-installer.py` and
`bash -n tools/portable-installer/install-ubuntu.sh`. Command tests use
fixtures, staging diagnostics/archives contain no real records. A signed
serving-artifact source, Docker image architecture check/boot, service
restart after real controlled disk loss, Ubuntu and Windows reboot, TLS
and license setup, sandbox module smoke, and encrypted restore compatibility
still require execution on disposable hosts. The generic launcher **does not**
decrypt or restore a D1/ERP archive into the portable runtime: existing
encrypted backup validation does not establish portable feature/data
compatibility. No overwrite, automated migration, production merge or
Cloudflare deployment is authorized by this work.

ব্যবসার ডাটা নয়, শুধু এই ইনস্টলারের নিজস্ব অপ্রয়োজনীয় ডায়াগনস্টিক লগ
FIFO-তে সরানো হবে। নির্বাচিত ড্রাইভ অনুপস্থিত, বদলে গেলে, বা নিরাপদে জায়গা
খালি না হলে সার্ভিস বন্ধ থাকবে। আসল Windows রিবুট, ERP রানটাইম এবং
এনক্রিপ্টেড রিস্টোর যাচাই না হওয়া পর্যন্ত এটিকে প্রোডাকশন-রেডি ধরা যাবে না।

## Signed update preflight (no activation)

Run the local **read-only** verifier from the installer folder:

```sh
python3 tools/portable-installer/check-update.py --bundle "$STAGED_RELEASE" \
  --trusted-key "$PINNED_RELEASE_PUBLIC_KEY" --local-policy "$TRUSTED_LOCAL_POLICY" \
  --encrypted-backup "$ENCRYPTED_BACKUP"
```

The local operator supplies the trusted release key out of band, along with
independently trusted enrollment and backup-policy input. There is no built-in
release signing key. The exact-key signed `update.json` and `update.sig` envelope,
image contract and local-policy input fields are defined by the verifier. They
bind the specific tenant and node, Linux serving-image architecture, channel,
exact installed version, unchanged data contract, bounded rollout window,
canary and image digests. A production-managed host, pause flag, wrong scope,
stale or unqualified backup receipt, modified artifact, or downgrade is refused.
The backup checksum compares bytes; it cannot prove encryption or successful
recovery on its own. The independent trusted receipt must represent an actual
encrypted, restore-qualified snapshot. Do not construct receipts by hand.

An accepted report means `staged-verification-only`. No download, activation,
backup creation/import, restart, health check, rollback, sign-on key issuance,
ERP schedule, Oracle approval, or Cloudflare action occurs. The verifier output
is not an authorization token. A future activator must independently verify
immutable copies and current pause, enrollment, signed rollout and restore
evidence at activation time (and reject changes between check and use), prove
startup parity and successful rollback, and honor the existing owner release
gate. Manually testing one local Docker restart does not prove zero downtime.

Existing Master licensing, scoped sync credentials, entitlements and separate
read-only synthetic demo tests are reused. Demo expiry and revoked URLs do not
touch customer data. The portable binary is not entitled or ready for production
until wiring to authorized provisioning is proved. There is no evidence here
for portable multi-node entitlement, configurable grace, protected recovery
access after expiry, a signed production ERP runtime, UI download/enrollment,
BTRC/IPDR or monitoring activation with a real collector, verified uninstall,
encrypted portable restore, native Windows reboot or Free Tier qualification.

### Optional rollback artifact and receiver prerequisites

Use `--require-rollback` to refuse update qualification without a signed
`rollbackRuntime` object (same runtime-manifest format) in the release and
`rollback-image.tar` beside `image.tar`. The trusted local policy must also
record the exact `installedImageId` from independently verified current
inventory. The old and new image IDs must be distinct; the signed runtime UID
and GID must remain unchanged for persistent directory compatibility. This only
verifies that the prior artifact is available intact for a potential rollback.
It does not load it, restore a backup, switch containers, or prove app health.

`tools/portable-installer/install-ubuntu.sh --check-btrc` calls the existing
dedicated Ubuntu BTRC/IPDR receiver **prerequisite** check without invoking its
apply/install path. No router, listener, firewall, credential, package or log
data is changed. This is for a separate authorized receiver host, not a promise
that a Windows/WSL node can host the receiver or that any real BTRC datagram
has been delivered. Real connection and retention checks are Awaiting Account /
Live Verification.

### Offline activation transaction and recovery contract

`tools/portable-installer/update-transaction.py` is an internal transaction
engine, not an installer command. It was exercised locally with a private
temporary state directory and real synthetic health subprocesses. It uses a
single-writer lock and an fsync-backed pending record before changing the
active image selection. Failed readiness automatically points back to the
previous image and verifies it through the same trusted adapter. If the process
dies mid-switch, `recover()` conservatively restores the exact previously
recorded image; if that image is not healthy or a different image appeared,
recovery remains pending instead of overwriting unknown state or reporting
success. No user or app data is touched.

A future production-capable adapter must exclusively own its protected state
directory and query the exact immutable image/readiness with a monotonic
deadline. It must fence the unhealthy/previous writers and prove data
compatibility and user traffic before adoption. The existing start path does
not yet consume this selection journal, collect its signed admission evidence
on every transition, or call recovery at boot. Do not use this module to change
an existing host; sandbox qualification does not prove production activation,
automatic service reboot recovery, rollback of data migrations or zero
downtime.

An automatically rolled-back **image digest** remains rejected in that
installation journal. Re-signing the same image cannot clear the rejection.
A new immutable image needs fresh signed admission; an invalid/paused manifest
that never reached activation does not create a rejection receipt. Pending
recovery still blocks all further attempts. Rejection receipts are written
before clearing pending so interrupted recovery cannot reopen the failed image.
Do not remove these receipts to retry a failed rollout.

To inspect the retry disposition with the existing signed verification command,
add `--local-update-state "$TRUSTED_PRIVATE_JOURNAL"`. It reads existing local
state without creating a lock or recording a new attempt. Exit 2 with
`pending-recovery` or `rejected-image` means held; `no-retry-hold` is an advisory
snapshot, not permission to activate. A missing or malformed supplied journal
fails the check. Use only the trusted journal of the exact installation
being checked. No production or boot integration is introduced by this flag.
