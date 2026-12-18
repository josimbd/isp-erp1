# Independent development smoke QA (initial offline lane)

This directory packages a local, unprivileged development-only smoke queue. It is
not Oracle production QA, Canonical Release QA, PR CI, Build, Uploaded or Live.
It never writes a qualification/approval marker, requests migrations, uploads
artifacts or invokes deployment. Existing Oracle HA and production units,
permissions, timers and deployed paths are unchanged. It is not installed here.

The peer service account/group must be a separately provisioned no-login
`jupiter-development-qa`. Package the service and runner through an authorized
maintenance process only. Root owns the installation file and approval catalog
`/etc/jupiter-development-qa/approved.json` and the read-only archive directory
`/srv/jupiter-development-qa/sources`; never grant the service account write
access to those paths or mount credential directories. The service does not
use a Git token, SSH key, npm profile or Cloudflare token; it has a private
state directory, process limits and no outbound network. Do not point it at a
production repository clone or publish gate directory.

Only after reviewing the exact source, stage an uncompressed `git archive` of
the runner's fixed file set, named `<exact-40-char-sha>.tar`, and approve its
SHA-256 alongside the reviewed branch and exact SHA. Format:

```json
{"feat/reviewed":{"sha":"<exact commit SHA>","archive_sha256":"<archive SHA-256>"}}
```

The worker revalidates approval and SHA-256 at execution, verifies the tar's
built-in exact Git commit marker, and unpacks only those fixed regular files.
The only invocations in this lane are existing synthetic Billing-date tests and
static POP security tests, using reviewed Python entrypoints without a shell.
No arbitrary repository URL, path, shell command, job configuration or user
arguments are passed to the runner. An unmarked stale lease is marked BLOCKED and is not
blindly rerun; completed per-case receipts remain visible. A private OS lock
prevents concurrent worker execution, including while the fixed child test
still holds the lock after worker termination. Repeated requests return the
same exact commit/suite receipt rather than racing or duplicating it. Retained reports/outputs belong only to
the private service account. A service start runs at most one task.
The SQLite store admits at most 128 receipts within a 24 MiB database, reserving
space for pending reports. It blocks new admissions instead of deleting old
evidence. `status <sha>` returns metadata and per-test results, not log text;
`--include-local-logs` shows bounded excerpts in a private operator session.
The excerpt digest covers exact captured bytes, not a complete log if truncated.
A worker cannot report PASS unless its own claim was finalized in SQLite.
Local operators can request `cancel <sha>`; a running worker stops its
isolated test process, and an unstarted job is blocked without execution.
`status <sha>` exposes incremental completed-case receipts without raw output.
`retry <sha>` is explicit, rechecks the approved SHA and archive identity,
keeps prior failed/blocked evidence, and cannot repeat a passing attempt.
Use `status <sha> --attempt N` to inspect an earlier receipt.

Still required for full scope: owner/tenant-authorized ERP request and receipt
access through the existing Collector, approved signed receipt transport,
authorized installation and end-to-end acceptance of the optional ERP control bridge below, trace and
artifact handling for canonical/ARM64/CHR in a disposable credential-free
sandbox, long-term evidence archiving, and integrated QA. Do not show smoke
results as canonical / Oracle results, infer that signed packages exist, or use
this as a production approval gate. Do not install or run it against live
systems during development.


### Local change-impact preview

From a trusted local checkout with both exact commits available, run
`python3 -I -B scripts/development-qa/runner.py plan <base-sha> <candidate-sha>`.
Smart is the default. Quick and Module never turn an unmapped path into a pass.
The bounded catalog recognizes only exact reviewed development, billing-date
and POP-security smoke paths. Shared or unmapped paths, mixed modules outside
the selected module, and unverifiable history request Extended/Full QA.
Canonical always points to the unchanged Oracle release gate. These smoke
checks are not full functional qualification for Billing or POP.

To prepare a candidate entry for the **existing** root-managed approval
catalog, run `plan <base-sha> <candidate-sha> --archive-sha256 <sha256>` with the
real reviewed development archive digest. Quick and Module are optional
(`--mode quick`, or `--mode module --module billing-date-modes` or
`pop-security-smoke`). The candidate approval draft is constructed from the
actual Git diff and only permits the fixed Oracle offline smoke cases. Review
the exact diff, archive digest and generated entry before installing it.
The command does not write an approval file, enqueue, run tests or qualify a
release. Full, Canonical and host-only development tests cannot be admitted by
this catalog. Legacy two-field approvals still run both old smoke cases.

The same existing development queue pins a root-approved plan on enqueue. Its
worker derives test names from the allowlist, rechecks the exact plan and
archive before executing, and never accepts shell, commands or caller supplied
test names. A changed approval cannot reroute a queued or interrupted job.
Only an omitted test in an otherwise valid mapped plan is projected as Not
Applicable, never a PASS. The signed development receipt exposes the actual
per-case statuses. Optional ERP controls are separately gated below.

### Checkpoint evidence on an explicit retry

After approval and the exact archive are revalidated, a retry can reuse a
bounded successful case from the preceding non-cancelled attempt. The runner
compares the candidate, staged archive, fixed test list, runner bytes, Python
executable and runtime, local host identity, OS/kernel and SQLite, and validates the record and log
checksums. It reports `reused_evidence` and the original attempt number, not
a new execution. Changed, unreadable, old-format, truncated or malformed
evidence is not reused. These integrity checks rely on the trusted private
service state; they are not a release signature or protection against a
privileged writer. ERP control is disabled by default.

Queue admission checks host disk, available RAM and CPU load before leasing a
new job. Under pressure or if the metrics are unavailable, the job stays queued
with a deferred resource reason. These checks supplement the existing
development unit's CPU, memory and task limits. They are not proof that an
Oracle host or its critical services have been tested under load.


### Interrupted development worker recovery

The existing isolated development unit is eligible for boot enablement by the
authorized host installer and restarts on abnormal termination, not a normal
reported QA failure. At the next worker start, an interrupted attempt with a
durable worker marker can recover only after the same exclusive OS lock is
available. Production units, paths and release gates are not used. The worker
retains the interrupted attempt in persistent state, uses systemd's disposable
runtime directory for test workspaces, protects operator cancellation, reevaluates
resources and source approval, and bounds recovery to the first two prior
attempts. Only fixed read-only offline cases are eligible. Proven intact
completed results may be reused; missing cases run again. Legacy or corrupted
checkpoints do not qualify for automatic continuation. The disposable process
loss test verifies a stored first-case receipt across a real worker kill; it
does not claim a verified systemd installation or host reboot.

### Signed Oracle receipt in existing Master Settings

The existing Development QA worker can project a minimal, unsigned snapshot
of an exact candidate using `runner.py project-receipt <sha> <tenant> <installation>`
under its authorized local service identity. There are no logs, secrets, file
paths, or canonical approvals in this projection. The trust boundary is the
separately authorized owner signer, not the worker: sign the exact UTF-8
payload bytes prefixed with `jupiter-dev-qa-receipt-v1` followed by one newline,
using a dedicated Ed25519 private key outside the QA worker, receiver and ERP.
The detached signature is lower-case hex in a JSON envelope with exactly
`payload` (the signed JSON string) and `signature`.

Stage that envelope as a bounded, root-owned regular file (no writable group,
no symlink) in a deployment-approved directory readable by the **existing**
Oracle receiver. The receiver uses `COLLECTOR_DEVELOPMENT_QA_RECEIPT_FILE`
and a dedicated, non-shared `COLLECTOR_DEVELOPMENT_QA_READ_TOKEN`.
ERP needs that read token, the exact approved Collector origin in
`COLLECTOR_DEVELOPMENT_QA_ORIGIN`, the matching installation alias in
`COLLECTOR_DEVELOPMENT_QA_INSTALLATION`, and the pinned 32-byte raw Ed25519
public key as lower-case hex in `COLLECTOR_DEVELOPMENT_QA_PUBLIC_KEY`.
The tenant comes from the existing verified installation. Missing settings
disable the report. ERP reads it only when a platform owner opens
Master Settings → Development QA Evidence. It never polls the report, writes
the evidence to D1, creates jobs, or uses it for release approval. The receiver
rejects fields outside the minimal schema; ERP separately checks the signature,
scope, age, and evidence lineage.

The owner-operated `stage_receipt.py TENANT INSTALLATION EXACT_SHA KEY_PIN`
takes that JSON on stdin and stages only `receipt.json` inside the preapproved
root-owned `/var/lib/jupiter-development-qa-receiver` directory (setgid 2750,
group limited to the existing receiver identity). It uses a separate, already
provisioned root-only 0600 key at
`/etc/jupiter-development-qa-signer/receipt-ed25519.pem`; it never provisions
keys, directories, launchers or unit files. The key must match KEY_PIN and
the ERP pin. Its lock and atomic write keep readers on a complete old or new
receipt; it rejects stale, mismatched, malformed, symlinked and conflicting
snapshots. Keep its JSON outcome (status and payload SHA-256) in the existing
trusted operator audit trail. Key rotation needs an explicitly reviewed
cutover; the stager does not replace an envelope it cannot verify.

The actual local integration test runs the isolated QA queue and SQLite
projection, signs with an ephemeral key, serves the result over the loopback
receiver and checks the ERP verifier. The receiver owner's UID check is
fixture-scoped here; an authorized real root-owned Oracle installation
remains a separate deployment verification. Nothing was installed, staged on
the owner’s host, or qualified for release by the local tests.

When an existing attempt has a reviewed Smart, Quick or Module plan, the
signed projection also includes the mode, exact base SHA and optional module.
It never includes the changed paths, commands, raw logs, archive locations or
runtime arguments. Master Settings labels this as verified development
evidence only. Old signed receipts without this metadata remain readable.

Approval and controls stay with the authorized Oracle development operator.
The existing runner accepts `enqueue <approved-branch> <exact-sha>`,
`status <exact-sha>`, `cancel <exact-sha>` and `retry <exact-sha>` under
the dedicated development service identity; cancel/retry remain exact-SHA
scoped, and the next existing worker handles the approved cases. The optional
ERP controls below do not expose these commands. Full and Canonical Release QA remain in the
separate approved Oracle release process and are not satisfied by these results.

### Optional local control bridge

Package the control socket, its instance unit, the drain timer and the
root-installed `control_bridge.py` beside `runner.py` only after operator
review. Keep both development QA and Collector accounts unprivileged.
The socket is outside either service's private runtime directory and is
mode 0660 for the Collector's dedicated group. Do not add unrelated users
to that group. Enabling the socket/timer and setting
`"development_qa_controls": true` in the Collector's root-owned policy are
separate opt-ins. Pin the existing enrolled Oracle node UUID in the ERP's
server-side `COLLECTOR_DEVELOPMENT_QA_CONTROL_NODE`; an unset pin disables
all ERP QA writes. Only the unscoped platform owner on the owner installation
can submit an operation, with a fresh action-bound passkey assertion for
every request. The existing immutable Collector request/lease transitions
retain only minimal metadata in D1; test output, local action UUID receipts
and checkpoints stay in Oracle QA storage. Roll back by removing the ERP pin
and opt-in, then disabling only the optional socket and drain timer after any
pending development job is reconciled. Do not touch the production units.
The periodic timer wakes the existing isolated worker
only; its existing resource gate and OS execution lock still decide whether
to run. No extra runner or production unit is invoked.

The bridge accepts a single bounded JSON line with an action UUID, one
fixed development action, and a full commit SHA. The SHA must resolve to
exactly one entry in the root-owned reviewed catalog. The action and its
status-only receipt commit together. The bounded receipt table intentionally
fails closed at capacity instead of dropping UUIDs and admitting a replay.
Resume does not retry cancelled or failed jobs; it accepts a still-queued
attempt or requests reconciliation of an eligible existing checkpoint
by the same worker. An accepted acknowledgement is not a QA PASS.
