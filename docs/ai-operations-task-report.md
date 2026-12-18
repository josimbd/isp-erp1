# Optional Oracle task summary (offline candidate)

The existing Oracle receiver can serve `GET /ai-operations/tasks` to a
trusted server-side caller. This endpoint does not start the task core,
dispatch tasks, alter leases, open raw logs, or use D1. It is disabled
unless all of the following receiver runtime settings are supplied:

* `COLLECTOR_AI_TASK_REPORT_DB`: absolute path to an existing, dedicated
  operations-task SQLite file (not the receiver/telemetry DB). The service UID
  must own the file (0600, one link) and its private directory (0700).
  Each read is a bounded, read-only SQLite transaction. WAL or a journal
  observed before open is refused rather than recovered by this endpoint.
* `COLLECTOR_AI_TASK_REPORT_TENANT` and
  `COLLECTOR_AI_TASK_REPORT_INSTALLATION`: approved exact local task binding;
  the reader will not initialize a database or accept a binding from a request.
* `COLLECTOR_AI_TASK_REPORT_TOKEN`: distinct, high-entropy,
  URL-safe 32–256 character bearer, reserved for this private read path.
  Do not reuse a Collector token, send it to the browser, or log it. When
  connecting an ERP adapter, require exact platform owner RBAC, an already
  approved HTTPS origin, no redirect following, and a timeout. The receiver
  only knows a trusted server possesses its bearer; it is not an ERP identity
  provider.

Optional page parameters: `limit` 1–50 (default 25), `offset` 0–10,000
(default 0). One response includes per-state counts, total, observed UTC
milliseconds, stable ordering for that transaction, redacted task/worker
references, kind/state, last update, and a separate running-lease expiry
indicator. A later page can change as tasks update; do not treat offsets as a
long-lived snapshot. Expiry is not failure or permission to restart a task.
References are keyed pseudonyms that rotate with the bearer; they are not
raw account/task IDs or authorization handles. No arbitrary text, source
paths, credential references, checkpoint contents or raw receipts are
included. The endpoint's access log omits query strings.

The authenticated `200` response includes
`X-Collector-AI-Task-Scope`, the lowercase SHA-256 digest of UTF-8
`ai-task-report-v1\0<tenant>\0<installation>` (actual NUL delimiters).
An ERP reader must independently compare against its approved expected digest
and reject mismatches. Errors carry neither this binding header nor any task
data. Responses are not cached.

Local acceptance: `python3 -B tools/oracle-receiver/test_operations_tasks_report.py`.
This uses the existing receiver over loopback, real isolated SQLite task
fixtures and a synthetic token. No Oracle service was installed, configured or
contacted. Live transport, secret provisioning, owner role integration, and
external acceptance are separate work.
