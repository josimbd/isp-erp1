# AI Operations: local task ownership candidate

This is a private Oracle-side task state library, not a public API or execution
agent. It performs no network calls, shell commands, production D1 actions,
filesystem work on declared paths, deployment, or data deletion. Supported
intent kinds are backup verification, restore preview, provider receipt review,
host health review and release candidate review. These are labels for bounded
future handlers, not active capabilities.

## Trust and SQLite configuration

- A later trusted interface must authenticate host, tenant, installation and
  actor role, authorize each task kind, and construct the Principal itself.
  Never accept a principal, lease or result directly from a web form as proof
  of identity. This is an in-process contract, not standalone API
  authentication. The database is installation-bound and not shared across
  tenants.
- Use a single private, dedicated SQLite file in a service-owned directory
  outside any web root (directory mode 0700, database mode 0600 and appropriate
  umask). Do not pass the Oracle receiver database, ERP data or a live database
  handle to this candidate. Each concurrent executor uses its own connection.
  Automatic host provisioning and key management are not implemented.
- Owner submits a known task kind, explicit worker, stable task ID, dedupe
  token, resource IDs, optional canonical relative file scope, and existing
  dependencies. Dependencies are immutable; only succeeded tasks satisfy
  them. Repeated identical intent is idempotent; conflicting use of a key is
  rejected. At most eight dependencies, eight resources and eight file scopes
  per task; 256 open and 10,000 total tasks. The candidate stops rather than
  deleting records when full.
- Locks overlap on identical module or resource ID, or an equal or ancestor
  relative path. These labels must be normalized by an eventual trusted
  dispatcher and are not permission to traverse symlinks or use actual files.
  BEGIN IMMEDIATE makes competing claims atomic in the installation DB.
  State supports queued, running, paused, review_required and terminal
  variants. No percentages are inferred.

## Checkpoint, fencing and recovery

The owner can pin up to four ordered, distinct fallback workers in the
original intent. Legacy single-fallback intents remain readable. Before an
owner handover or fallback claim, the trusted interface must independently
confirm the incoming worker's readiness, permission for this exact task scope,
and zero incremental cost. Issue an observation for the exact transfer
challenge (tenant, installation, canonical intent, outgoing worker and fence,
checkpoint, incoming worker); it expires after 30 seconds. An observation or
Principal supplied by a worker/user is not evidence. No outgoing credentials
or permissions are passed to the next worker. No billable step is admitted.

A fallback can skip an earlier candidate only when a fresh, authorized
observation positively says that candidate is unavailable. Missing/stale
evidence is Unknown; an explicit permission requirement is
Authorization required. A potentially billable ready target blocks rather than
falling through. Every transfer preserves the same task scope and atomically
records its sanitized reason, checkpoint/observation pointers, prior/incoming
workers, selection ordinal and attempt number. Manual handover stops inherited
automatic chaining; safe fallback may proceed in order only after the current
worker explicitly stops and yields cleanly. No heartbeat timeout or unknown
outcome qualifies; there is no installed timer, scheduler, external readiness
service or third-party account connection in this candidate.

Workers post only receipt IDs or SHA-256 pointers, then either finish with a
positively observed outcome, explicitly hold unknown work for review, or
cleanly stop and yield a checkpoint. A clean handover is authorized by the
owner for the exact checkpoint and fences the prior worker without releasing
scope. Renewals and worker operations must carry current lease generation,
subject and expiry. The future handler must check its fence before every
side effect; no external effect or executor is implemented here.

An expired running task remains locked even before it is marked
review_required. The owner must explicitly disposition held work based on
independently verified evidence. Absence of evidence must not be treated as
failure or used to retry, replace the task, or release its lock. No auto-steal,
automatic retry, pause acknowledgement or terminal cleanup is scheduled. The
latest sanitized evidence pointer is kept in task state; immutable full audit
events and historical evidence custody are separate integration work.

Local test: python3 tools/oracle-receiver/test_operations_tasks.py -v.
Tests use new temporary SQLite files and synthetic task subjects only.
