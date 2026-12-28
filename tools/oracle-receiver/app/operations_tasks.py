"""Local, non-executing AI Operations task state. No transport or production binding."""
from contextlib import contextmanager
from dataclasses import dataclass
import hashlib
import json
import re
import sqlite3
import time


class TaskConflict(Exception):
    """The requested operation cannot safely proceed in the current state."""


class FallbackBlocked(TaskConflict):
    """Safe, machine-readable blocker; never include provider responses."""
    def __init__(self, code: str):
        super().__init__("Task transfer blocked: " + code)
        self.code = code


@dataclass(frozen=True)
class FallbackObservation:
    """Only the trusted readiness/authorization interface can issue this snapshot."""
    worker: str
    context_digest: str
    observed_at_ms: int
    readiness: str
    permission: str
    cost: str
    evidence: str


@dataclass(frozen=True)
class Principal:
    """Only construct from the authenticated, trusted installation interface."""
    tenant: str
    installation: str
    role: str
    subject: str


@dataclass(frozen=True)
class Lease:
    task: str
    worker: str
    generation: int
    until_ms: int


KINDS = {
    "backup_verify": "backup",
    "restore_preview": "backup",
    "provider_receipt_review": "storage",
    "host_health_review": "health",
    "release_candidate_review": "release",
}
MAX_OPEN = 256
MAX_TOTAL = 10_000
MAX_FALLBACKS = 4
MAX_TRANSFERS = 8
OBSERVATION_MAX_AGE_MS = 30_000
ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}\Z")
FILE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}\Z")
EVIDENCE = re.compile(r"(?:sha256:[a-f0-9]{64}|receipt:[A-Za-z0-9][A-Za-z0-9_-]{0,63})\Z")
FINAL = {"succeeded", "failed", "cancelled"}

SCHEMA = """
CREATE TABLE IF NOT EXISTS ai_ops_binding_v1 (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1), tenant TEXT NOT NULL, installation TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_ops_tasks_v1 (
 id TEXT PRIMARY KEY, request_key TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL,
 kind TEXT NOT NULL, scope TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN
 ('queued','running','paused','review_required','succeeded','failed','cancelled')),
 requested_by TEXT NOT NULL, worker TEXT NOT NULL, fallback_worker TEXT, fence INTEGER NOT NULL DEFAULT 0,
 lease_until_ms INTEGER NOT NULL DEFAULT 0, evidence TEXT, updated_by TEXT NOT NULL,
 updated_at_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_ops_dependencies_v1 (
 task_id TEXT NOT NULL REFERENCES ai_ops_tasks_v1(id),
 depends_on TEXT NOT NULL REFERENCES ai_ops_tasks_v1(id),
 PRIMARY KEY(task_id,depends_on), CHECK(task_id<>depends_on)
);
CREATE TABLE IF NOT EXISTS ai_ops_fallback_policy_v1 (
 task_id TEXT NOT NULL REFERENCES ai_ops_tasks_v1(id), ordinal INTEGER NOT NULL CHECK(ordinal BETWEEN 1 AND 4),
 worker TEXT NOT NULL, PRIMARY KEY(task_id,ordinal), UNIQUE(task_id,worker)
);
CREATE TABLE IF NOT EXISTS ai_ops_transfer_v1 (
 task_id TEXT NOT NULL REFERENCES ai_ops_tasks_v1(id), attempt INTEGER NOT NULL CHECK(attempt BETWEEN 1 AND 8),
 new_fence INTEGER NOT NULL, old_worker TEXT NOT NULL, new_worker TEXT NOT NULL, requested_by TEXT NOT NULL,
 checkpoint TEXT NOT NULL, observation TEXT NOT NULL, skipped TEXT NOT NULL, observed_at_ms INTEGER NOT NULL,
 recorded_at_ms INTEGER NOT NULL, ordinal INTEGER, reason TEXT NOT NULL CHECK(reason IN ('owner_transfer','clean_yield')),
 PRIMARY KEY(task_id,attempt), UNIQUE(task_id,new_fence)
);
CREATE INDEX IF NOT EXISTS ai_ops_task_state_v1 ON ai_ops_tasks_v1(state,lease_until_ms,id);
"""


def _id(value):
    if not isinstance(value, str) or not ID.fullmatch(value):
        raise ValueError("Invalid task identifier")
    return value


def _evidence(value):
    if not isinstance(value, str) or not EVIDENCE.fullmatch(value):
        raise ValueError("A sanitized receipt identifier or SHA-256 pointer is required")
    return value


def _scope(kind, module, resources, files):
    if not isinstance(kind, str) or kind not in KINDS or KINDS[kind] != module:
        raise ValueError("Unsupported task kind or module")
    if not isinstance(resources, (list, tuple)) or not isinstance(files, (list, tuple)) or not 1 <= len(resources) <= 8 or len(files) > 8:
        raise ValueError("Invalid task scope")
    resources = [_id(item) for item in resources]
    for path in files:
        if not isinstance(path, str) or len(path) > 240 or not all(FILE.fullmatch(part) for part in path.split("/")):
            raise ValueError("Invalid relative file scope")
    if len(set(resources)) != len(resources) or len(set(files)) != len(files):
        raise ValueError("Duplicate task scope")
    return {"module": module, "resources": sorted(resources), "files": sorted(files)}


def _overlap(a, b):
    return (a["module"] == b["module"] or bool(set(a["resources"]) & set(b["resources"])) or
            any(x == y or x.startswith(y + "/") or y.startswith(x + "/")
                for x in a["files"] for y in b["files"]))


class OperationsTasks:
    """Use a dedicated private SQLite file outside web roots; never share a thread connection.

    Provision and permission-check the path in trusted local integration code.
    No command execution, scheduled dispatch, provider access or API auth is implemented here.
    """

    def __init__(self, db: sqlite3.Connection, tenant: str, installation: str,
                 clock=lambda: time.time_ns() // 1_000_000):
        self.tenant, self.installation = _id(tenant), _id(installation)
        if db.in_transaction:
            raise ValueError("Task DB must have its own connection without an open transaction")
        self.db, self.clock = db, clock
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("PRAGMA busy_timeout=5000")
        db.executescript(SCHEMA)
        with self._transaction():
            db.execute("INSERT OR IGNORE INTO ai_ops_binding_v1 VALUES(1,?,?)", (tenant, installation))
            bound = db.execute("SELECT tenant,installation FROM ai_ops_binding_v1 WHERE singleton=1").fetchone()
            if tuple(bound) != (tenant, installation):
                raise PermissionError("Task DB belongs to another installation")

    @contextmanager
    def _transaction(self):
        self.db.execute("BEGIN IMMEDIATE")
        try:
            yield
            self.db.commit()
        except BaseException:
            self.db.rollback()
            raise

    def _actor(self, actor, role=None):
        if (not isinstance(actor, Principal) or actor.tenant != self.tenant or
                actor.installation != self.installation or actor.role not in {"owner", "worker"} or
                role is not None and actor.role != role):
            raise PermissionError("Task operation not authorized")
        return _id(actor.subject)

    def _clock(self):
        now = self.clock()
        if type(now) is not int or now < 0 or now >= 2**63 - 300_001:
            raise ValueError("Invalid trusted task clock")
        return now

    def _row(self, task):
        row = self.db.execute("SELECT * FROM ai_ops_tasks_v1 WHERE id=?", (_id(task),)).fetchone()
        if row is None:
            raise TaskConflict("Task unavailable")
        return row

    def _active(self, actor, lease, now):
        worker = self._actor(actor, "worker")
        if not isinstance(lease, Lease):
            raise TaskConflict("Valid lease required")
        row = self._row(lease.task)
        if (worker != lease.worker or row["worker"] != worker or row["state"] != "running" or
                row["fence"] != lease.generation or row["lease_until_ms"] != lease.until_ms or
                now >= row["lease_until_ms"]):
            raise TaskConflict("Lease unavailable or fenced")
        return row

    @staticmethod
    def _lease_ms(value):
        if type(value) is not int or not 1_000 <= value <= 300_000:
            raise ValueError("Lease is outside the bounded interval")
        return value

    def submit(self, actor, task, request_key, kind, module, resources, files=(), depends_on=(), *, worker, fallback_worker=None, fallback_workers=()):
        owner = self._actor(actor, "owner")
        task, key, worker = _id(task), _id(request_key), _id(worker)
        fallback_worker = None if fallback_worker is None else _id(fallback_worker)
        if not isinstance(fallback_workers, (list, tuple)) or len(fallback_workers) > MAX_FALLBACKS or (
                fallback_worker is not None and fallback_workers):
            raise ValueError("Invalid ordered fallback policy")
        workers = [_id(item) for item in fallback_workers]
        if fallback_worker is not None:
            workers = [fallback_worker]
        if worker in workers or len(set(workers)) != len(workers):
            raise ValueError("Fallback workers must be different and unique")
        scope = _scope(kind, module, resources, files)
        if not isinstance(depends_on, (list, tuple)) or len(depends_on) > 8:
            raise ValueError("Dependency limit exceeded")
        deps = sorted(_id(dep) for dep in depends_on)
        if task in deps or len(set(deps)) != len(deps):
            raise ValueError("Invalid dependency set")
        # A legacy single request keeps its historical fingerprint/idempotency.
        policy = {"ordered": workers} if fallback_workers else fallback_worker
        manifest = json.dumps([kind, scope, deps, worker, policy], sort_keys=True, separators=(",", ":"))
        fingerprint = hashlib.sha256(manifest.encode()).hexdigest()
        with self._transaction():
            now = self._clock()
            prior = self.db.execute("SELECT id,fingerprint FROM ai_ops_tasks_v1 WHERE request_key=?", (key,)).fetchone()
            if prior is not None:
                if prior["id"] != task or prior["fingerprint"] != fingerprint:
                    raise TaskConflict("Request key already pins another task intent")
                return task
            if self.db.execute("SELECT 1 FROM ai_ops_tasks_v1 WHERE id=?", (task,)).fetchone():
                raise TaskConflict("Task identifier already exists")
            if (self.db.execute("SELECT COUNT(*) FROM ai_ops_tasks_v1").fetchone()[0] >= MAX_TOTAL or
                self.db.execute("""SELECT COUNT(*) FROM ai_ops_tasks_v1
                    WHERE state NOT IN ('succeeded','failed','cancelled')""").fetchone()[0] >= MAX_OPEN):
                raise TaskConflict("Task queue capacity exhausted")
            for dep in deps:
                self._row(dep)  # Existing immutable references make task cycles impossible.
            self.db.execute("""INSERT INTO ai_ops_tasks_v1
                (id,request_key,fingerprint,kind,scope,state,requested_by,worker,fallback_worker,updated_by,updated_at_ms)
                VALUES(?,?,?,?,?,'queued',?,?,?,?,?)""", (task,key,fingerprint,kind,json.dumps(scope),owner,worker,fallback_worker,owner,now))
            self.db.executemany("INSERT INTO ai_ops_dependencies_v1 VALUES(?,?)", ((task,dep) for dep in deps))
            self.db.executemany("INSERT INTO ai_ops_fallback_policy_v1 VALUES(?,?,?)",
                ((task,index,candidate) for index,candidate in enumerate(workers,1)))
            return task

    def claim(self, actor, task, lease_ms=60_000):
        worker = self._actor(actor, "worker")
        task, lease_ms = _id(task), self._lease_ms(lease_ms)
        with self._transaction():
            now = self._clock()
            row = self._row(task)
            if row["state"] != "queued" or row["worker"] != worker:
                raise TaskConflict("Task not claimable")
            if self.db.execute("""SELECT 1 FROM ai_ops_dependencies_v1 d JOIN ai_ops_tasks_v1 t ON t.id=d.depends_on
                WHERE d.task_id=? AND t.state<>'succeeded' LIMIT 1""", (task,)).fetchone():
                raise TaskConflict("Task dependencies not verified")
            current = json.loads(row["scope"])
            locks = self.db.execute("SELECT scope FROM ai_ops_tasks_v1 WHERE state IN ('running','paused','review_required')")
            if any(_overlap(current, json.loads(lock["scope"])) for lock in locks):
                raise TaskConflict("Task scope is locked")
            fence, until = row["fence"] + 1, now + lease_ms
            self.db.execute("""UPDATE ai_ops_tasks_v1 SET state='running',fence=?,lease_until_ms=?,updated_by=?,updated_at_ms=?
                WHERE id=?""", (fence,until,worker,now,task))
            return Lease(task,worker,fence,until)

    def renew(self, actor, lease, lease_ms=60_000):
        lease_ms = self._lease_ms(lease_ms)
        with self._transaction():
            now = self._clock()
            row = self._active(actor, lease, now)
            until = max(now + lease_ms, row["lease_until_ms"])
            self.db.execute("UPDATE ai_ops_tasks_v1 SET lease_until_ms=?,updated_by=?,updated_at_ms=? WHERE id=?",
                (until,lease.worker,now,lease.task))
            return Lease(lease.task,lease.worker,lease.generation,until)

    def record_checkpoint(self, actor, lease, evidence):
        evidence = _evidence(evidence)
        with self._transaction():
            now = self._clock()
            self._active(actor, lease, now)
            self.db.execute("UPDATE ai_ops_tasks_v1 SET evidence=?,updated_by=?,updated_at_ms=? WHERE id=?",
                (evidence,lease.worker,now,lease.task))

    def yield_clean(self, actor, lease, evidence):
        """Only called when a worker has stopped and independently knows its attempt state."""
        evidence = _evidence(evidence)
        with self._transaction():
            now = self._clock()
            self._active(actor, lease, now)
            self.db.execute("""UPDATE ai_ops_tasks_v1 SET state='paused',lease_until_ms=0,evidence=?,
                updated_by=?,updated_at_ms=? WHERE id=?""", (evidence,lease.worker,now,lease.task))

    def _transfer_context(self, row, candidate):
        data = json.dumps(["ai-ops-transfer-v1",self.tenant,self.installation,row["id"],
            row["fingerprint"],row["worker"],row["fence"],row["evidence"],candidate],separators=(",",":"))
        return hashlib.sha256(data.encode()).hexdigest()

    def transfer_observation_context(self, actor, task, candidate):
        """An authenticated verifier uses this challenge to bind external observations."""
        self._actor(actor, "owner")
        candidate = _id(candidate)
        row = self._row(task)
        if row["state"] != "paused" or row["worker"] == candidate:
            raise FallbackBlocked("clean_checkpoint_required")
        return self._transfer_context(row,candidate)

    def _observation(self, row, candidate, observation, now):
        if (not isinstance(observation,FallbackObservation) or observation.worker != candidate or
                observation.context_digest != self._transfer_context(row,candidate) or
                type(observation.observed_at_ms) is not int or observation.observed_at_ms > now or
                now - observation.observed_at_ms > OBSERVATION_MAX_AGE_MS):
            raise FallbackBlocked("unknown")
        try:
            _evidence(observation.evidence)
        except ValueError as exc:
            raise FallbackBlocked("unknown") from exc
        if observation.permission == "authorization_required":
            raise FallbackBlocked("authorization_required")
        if observation.permission != "authorized" or observation.readiness not in ("ready","unavailable"):
            raise FallbackBlocked("unknown")
        if observation.readiness == "unavailable":
            return "unavailable"
        if observation.cost == "nonzero":
            raise FallbackBlocked("nonzero_cost")
        if observation.cost != "zero_incremental_cost":
            raise FallbackBlocked("unknown")
        return "ready"

    def _transfer(self,row,candidate,actor,checkpoint,lease_ms,now,observation,reason,ordinal=None,skipped=()):
        # Fence starts at one for the initial claim; each atomic transfer adds one.
        attempt = row["fence"]
        if not 1 <= attempt <= MAX_TRANSFERS:
            raise FallbackBlocked("transfer_limit")
        fence,until = attempt + 1,now + lease_ms
        self.db.execute("""INSERT INTO ai_ops_transfer_v1(task_id,attempt,new_fence,old_worker,new_worker,
            requested_by,checkpoint,observation,skipped,observed_at_ms,recorded_at_ms,ordinal,reason)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (row["id"],attempt,fence,row["worker"],candidate,actor,checkpoint,observation.evidence,
             json.dumps(skipped,separators=(",",":")),observation.observed_at_ms,now,ordinal,reason))
        self.db.execute("""UPDATE ai_ops_tasks_v1 SET state='running',worker=?,fence=?,lease_until_ms=?,
            updated_by=?,updated_at_ms=? WHERE id=?""", (candidate,fence,until,actor,now,row["id"]))
        return Lease(row["id"],candidate,fence,until)

    def handover(self, actor, task, worker, checkpoint, lease_ms=60_000, *, observation=None):
        """Owner can transfer only to a target with fresh independent authority and readiness."""
        owner = self._actor(actor, "owner")
        task,worker,checkpoint,lease_ms = _id(task),_id(worker),_evidence(checkpoint),self._lease_ms(lease_ms)
        with self._transaction():
            now,row = self._clock(),self._row(task)
            if row["state"] != "paused" or row["evidence"] != checkpoint or row["worker"] == worker:
                raise FallbackBlocked("clean_checkpoint_required")
            if self._observation(row,worker,observation,now) != "ready":
                raise FallbackBlocked("unavailable")
            return self._transfer(row,worker,owner,checkpoint,lease_ms,now,observation,"owner_transfer")

    def claim_clean_failover(self, actor, task, checkpoint, lease_ms=60_000, *, observations=()):
        """Claim the first conclusively eligible owner-pinned fallback after a clean checkpoint."""
        worker = self._actor(actor, "worker")
        task,checkpoint,lease_ms = _id(task),_evidence(checkpoint),self._lease_ms(lease_ms)
        if not isinstance(observations,(tuple,list)) or len(observations)>MAX_FALLBACKS:
            raise FallbackBlocked("unknown")
        snapshots = {}
        for observation in observations:
            if not isinstance(observation,FallbackObservation) or not isinstance(observation.worker,str) or observation.worker in snapshots:
                raise FallbackBlocked("unknown")
            snapshots[observation.worker] = observation
        with self._transaction():
            now,row = self._clock(),self._row(task)
            if row["state"] != "paused" or row["evidence"] != checkpoint:
                raise FallbackBlocked("clean_checkpoint_required")
            after = 0
            if row["fence"] != 1:
                previous = self.db.execute("""SELECT ordinal,new_worker FROM ai_ops_transfer_v1
                    WHERE task_id=? AND new_fence=? AND reason='clean_yield'""",(task,row["fence"])).fetchone()
                if previous is None or previous["new_worker"] != row["worker"]:
                    raise FallbackBlocked("authorization_required")
                after = previous["ordinal"]
            candidates = self.db.execute("""SELECT ordinal,worker FROM ai_ops_fallback_policy_v1
                WHERE task_id=? ORDER BY ordinal""",(task,)).fetchall()
            if not candidates and row["fallback_worker"] is not None:
                # Pre-existing single fallback rows were not stored in the additive table.
                candidates = [{"ordinal":1,"worker":row["fallback_worker"]}]
            skipped = []
            for candidate in candidates:
                ordinal,target = candidate["ordinal"],candidate["worker"]
                if ordinal <= after:
                    continue
                observation = snapshots.get(target)
                if self._observation(row,target,observation,now) == "unavailable":
                    skipped.append((ordinal,target,observation.evidence))
                    continue
                if target != worker:
                    raise FallbackBlocked("higher_priority_ready")
                return self._transfer(row,target,worker,checkpoint,lease_ms,now,observation,"clean_yield",ordinal,skipped)
            raise FallbackBlocked("no_eligible_fallback")

    def transfer_history(self,actor,task):
        """Owner-only sanitized transfer history; no connections, account tokens or permissions copied."""
        self._actor(actor,"owner")
        self._row(task)
        return [dict(row) for row in self.db.execute("""SELECT attempt,old_worker,new_worker,requested_by,checkpoint,
            observation,skipped,observed_at_ms,recorded_at_ms,ordinal,reason FROM ai_ops_transfer_v1
            WHERE task_id=? ORDER BY attempt""",(task,))]

    def finish(self, actor, lease, outcome, evidence):
        """Only finalize a positively observed outcome; use hold_for_review on uncertainty."""
        if outcome not in {"succeeded", "failed"}:
            raise ValueError("Invalid task outcome")
        evidence = _evidence(evidence)
        with self._transaction():
            now = self._clock()
            self._active(actor,lease,now)
            self.db.execute("""UPDATE ai_ops_tasks_v1 SET state=?,lease_until_ms=0,evidence=?,
                updated_by=?,updated_at_ms=? WHERE id=?""", (outcome,evidence,lease.worker,now,lease.task))

    def hold_for_review(self, actor, lease, evidence):
        """A stopped worker can report uncertainty before lease expiry without releasing scope."""
        evidence = _evidence(evidence)
        with self._transaction():
            now = self._clock()
            self._active(actor, lease, now)
            self.db.execute("""UPDATE ai_ops_tasks_v1 SET state='review_required',lease_until_ms=0,evidence=?,
                updated_by=?,updated_at_ms=? WHERE id=?""", (evidence,lease.worker,now,lease.task))

    def recover_expired(self, actor, task):
        """Expiry is not failure or proof of no side effects. Preserve every lock."""
        owner = self._actor(actor, "owner")
        with self._transaction():
            now = self._clock()
            row = self._row(task)
            if row["state"] != "running" or now < row["lease_until_ms"]:
                raise TaskConflict("Task is not an expired run")
            self.db.execute("""UPDATE ai_ops_tasks_v1 SET state='review_required',lease_until_ms=0,
                updated_by=?,updated_at_ms=? WHERE id=?""", (owner,now,task))

    def resolve(self, actor, task, outcome, evidence):
        """Explicit owner disposition, never automatic resend or retry."""
        owner = self._actor(actor, "owner")
        if outcome not in FINAL:
            raise ValueError("Invalid review resolution")
        evidence = _evidence(evidence)
        with self._transaction():
            now = self._clock()
            row = self._row(task)
            if row["state"] != "review_required" and not (row["state"] in {"queued","paused"} and outcome=="cancelled"):
                raise TaskConflict("Task cannot be resolved from current state")
            self.db.execute("""UPDATE ai_ops_tasks_v1 SET state=?,lease_until_ms=0,evidence=?,
                updated_by=?,updated_at_ms=? WHERE id=?""", (outcome,evidence,owner,now,task))

    def status(self, actor, task):
        user = self._actor(actor)
        row = self._row(task)
        if actor.role != "owner" and row["worker"] != user:
            raise PermissionError("Task operation not authorized")
        return {key:row[key] for key in ("id","kind","state","worker","lease_until_ms","evidence","updated_by","updated_at_ms")}
