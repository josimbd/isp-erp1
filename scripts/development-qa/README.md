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
ERP Start/Cancel/Retry UI, source admission by an owner-reviewed registry, trace and
artifact handling for canonical/ARM64/CHR in a disposable credential-free
sandbox, long-term evidence archiving, and integrated QA. Do not show smoke
results as canonical / Oracle results, infer that signed packages exist, or use
this as a production approval gate. Do not install or run it against live
systems during development.


### Local change-impact preview

From a trusted local checkout with both exact commits available, run
`python3 -I -B scripts/development-qa/runner.py plan <base-sha> <candidate-sha>`.
Smart is the default. Quick and Module never turn an unmapped path into a pass.
The initial catalog maps only this development queue's known source and test
paths; an unmapped path or unverifiable history requests Extended/Full QA.
Canonical mode always directs the operator to the unchanged Oracle gate.
This command does not enqueue, run tests, reuse evidence, or produce a
qualification marker. It is not wired into the ERP or Oracle service yet.

### Checkpoint evidence on an explicit retry

After approval and the exact archive are revalidated, a retry can reuse a
bounded successful case from the preceding non-cancelled attempt. The runner
compares the candidate, staged archive, fixed test list, runner bytes, Python
executable and runtime, local host identity, OS/kernel and SQLite, and validates the record and log
checksums. It reports `reused_evidence` and the original attempt number, not
a new execution. Changed, unreadable, old-format, truncated or malformed
evidence is not reused. These integrity checks rely on the trusted private
service state; they are not a release signature or protection against a
privileged writer. ERP control is not enabled here.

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
