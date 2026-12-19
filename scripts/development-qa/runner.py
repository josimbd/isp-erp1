"""Offline development-only smoke queue. Never emits Oracle release evidence."""
from contextlib import contextmanager
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import sqlite3
import stat
import subprocess
import sys
import tarfile
import tempfile
import time

SUITE = "offline-development-smoke-v1"
TESTS = ("scripts/test-client-billing-date-modes.py", "scripts/test-pop-security.py")
FILES = frozenset((*TESTS,
    "app/lib/monthly-billing.server.ts", "app/lib/billing-eligibility.ts",
    "app/routes/api.monthly-billing-settings.tsx", "app/routes/api.billing-runs.tsx",
    "app/routes/billing-run.tsx", "app/lib/db.ts", "app/routes/customers.$customerId.edit.tsx",
    "app/routes/customers.new.tsx", "app/routes/pop.$section.tsx",
    "migrations/0142_client_billing_date_modes.sql", ".github/workflows/github-ubuntu-deploy.yml"))
STATE = Path("/var/lib/jupiter-development-qa")
SCRATCH = Path("/run/jupiter-development-qa")
APPROVALS = Path("/etc/jupiter-development-qa/approved.json")
SOURCES = Path("/srv/jupiter-development-qa/sources")
REF = re.compile(r"[A-Za-z0-9][A-Za-z0-9._/-]{0,119}\Z")
SHA = re.compile(r"[0-9a-f]{40}\Z")
HASH = re.compile(r"[0-9a-f]{64}\Z")
SCHEMA = """
CREATE TABLE IF NOT EXISTS jobs(
    sha TEXT NOT NULL, suite TEXT NOT NULL, branch TEXT NOT NULL,
    archive_digest TEXT NOT NULL, created INTEGER NOT NULL, started INTEGER,
    finished INTEGER, status TEXT NOT NULL CHECK(status IN('queued','running','passed','failed','blocked')),
    checks TEXT, PRIMARY KEY(sha,suite)
);
CREATE TABLE IF NOT EXISTS job_development_plans(
    sha TEXT NOT NULL, suite TEXT NOT NULL, plan_json TEXT NOT NULL,
    PRIMARY KEY(sha,suite)
);
CREATE TABLE IF NOT EXISTS qa_control_receipts(
    action_id TEXT PRIMARY KEY, operation TEXT NOT NULL, sha TEXT NOT NULL, status TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS canceled_jobs(
    sha TEXT NOT NULL, suite TEXT NOT NULL, requested INTEGER NOT NULL,
    PRIMARY KEY(sha,suite)
);
CREATE TABLE IF NOT EXISTS worker_claims(
    sha TEXT NOT NULL, suite TEXT NOT NULL, attempt INTEGER NOT NULL,
    PRIMARY KEY(sha,suite)
);
CREATE TABLE IF NOT EXISTS job_attempt_history(
    sha TEXT NOT NULL, suite TEXT NOT NULL, attempt INTEGER NOT NULL,
    branch TEXT NOT NULL, archive_digest TEXT NOT NULL, created INTEGER NOT NULL,
    started INTEGER, finished INTEGER, status TEXT NOT NULL, checks TEXT,
    cancel_requested INTEGER, PRIMARY KEY(sha,suite,attempt)
);
"""
MAX_ARCHIVE = 16 * 1024 * 1024
MAX_MEMBER = 2 * 1024 * 1024
MAX_OUTPUT = 32 * 1024
MAX_QUEUE = 16
MAX_RECEIPTS = 128
MAX_AUTO_RECOVERY_ATTEMPTS = 2
MAX_DATABASE = 24 * 1024 * 1024
MIN_FREE_STATE = 96 * 1024 * 1024
MIN_AVAILABLE_MEMORY = 384 * 1024 * 1024
MAX_LOAD_PER_CPU = 0.85
# JSON can expand a captured byte to six ASCII characters. Reserve space for
# all queued reports before admitting a new job; never delete existing evidence.
RECEIPT_RESERVE = len(TESTS) * MAX_OUTPUT * 6 + 64 * 1024

# Deliberately limited development catalog. Do not infer absence of impact
# outside these reviewed exact paths. Canonical qualification is not selectable
# here by a local label or a receipt from this catalog.
IMPACT_CASES = {
    "billing-date-modes": (
        frozenset({TESTS[0],"app/lib/billing-eligibility.ts","app/lib/monthly-billing.server.ts",
                   "app/routes/api.monthly-billing-settings.tsx","app/routes/billing-run.tsx"}),
        (TESTS[0],),
    ),
    "pop-security-smoke": (
        frozenset({TESTS[1],"app/routes/pop.$section.tsx"}),
        (TESTS[1],),
    ),
    "development-qa": (
        frozenset({"scripts/development-qa/README.md", "scripts/development-qa/runner.py",
                   "scripts/test-development-qa.py"}),
        ("scripts/test-development-qa.py",),
    ),
}
QA_MODES = ("smart","quick","module","full","canonical")

def impact_plan(changed, mode="smart", module=None):
    if mode not in QA_MODES or (module is not None and (mode!="module" or not isinstance(module,str))):
        raise ValueError("Invalid development QA plan mode")
    if (not isinstance(changed,list) or len(changed)>2048 or
        any(not isinstance(x,str) or not x or len(x)>512 or
            any(ord(c)<32 or ord(c)==127 for c in x) or
            any(p in {"",".",".."} for p in x.split("/")) for x in changed)):
        raise ValueError("Invalid bounded Git diff")
    files=sorted(set(changed))
    known={f:name for name,(paths,_) in IMPACT_CASES.items() for f in paths}
    impacted=sorted({known[f] for f in files if f in known})
    missing=[f for f in files if f not in known]
    result={"mode":mode,"changed_files":files,"impacted_modules":impacted,
            "unmapped_files":missing,"selected_tests":[],"status":"pending",
            "release_qualified":False}
    if mode=="canonical":
        return dict(result,required_lane="canonical-release",reason="Use the unchanged Oracle release entrypoint and its mandatory gate.")
    if mode=="full" or missing or (mode=="module" and (module not in IMPACT_CASES or any(m!=module for m in impacted))):
        return dict(result,required_lane="extended-or-full",reason="Impact exceeds the reviewed development catalog.")
    if mode=="module":
        impacted=[module]
        result["impacted_modules"]=impacted
    if not impacted:
        return dict(result,required_lane="none",status="not_applicable",reason="No changed paths in the reviewed exact diff.")
    return dict(result,required_lane="targeted-development",reason="All changes map to reviewed development suites.",
                selected_tests=[{"path":entry,"reason":name,"status":"pending"}
                                for name in impacted for entry in IMPACT_CASES[name][1]])

def impact_git(base,candidate,mode="smart",module=None):
    if not SHA.fullmatch(base) or not SHA.fullmatch(candidate):
        raise ValueError("Impact planning requires exact commit SHAs")
    def git(*args):
        return subprocess.run(["git","--no-pager",*args],check=True,stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL,timeout=15).stdout
    try:
        for sha in (base,candidate):
            if git("rev-parse","--verify",sha+"^{commit}").decode("ascii").strip()!=sha:
                raise ValueError("Requested SHA is not an exact commit")
        git("merge-base","--is-ancestor",base,candidate)
        diff=git("diff","--no-renames","--no-ext-diff","--no-textconv","--name-only","-z",base,candidate,"--")
        if len(diff)>1024*1024 or (diff and not diff.endswith(b"\0")):
            raise ValueError("Git diff exceeds offline planning bounds")
        result=impact_plan(diff[:-1].decode("utf-8").split("\0") if diff else [],mode,module)
    except (subprocess.SubprocessError,UnicodeError,ValueError):
        # Incomplete history, invalid path encoding and untrustworthy diffs are
        # uncertainty, never a green development or release qualification.
        return {"base_sha":base,"candidate_sha":candidate,"mode":mode,"status":"pending",
                "required_lane":"canonical-release" if mode=="canonical" else "extended-or-full",
                "reason":"Exact Git impact could not be established.","release_qualified":False}
    return dict(result,base_sha=base,candidate_sha=candidate)

def opaque_branch(value):
    return isinstance(value,str) and REF.fullmatch(value) and all(
        part and not part.startswith(".") and not part.endswith((".", ".lock")) and ".." not in part for part in value.split("/"))


def canonical_plan(plan, sha):
    if plan is None:
        return None
    if (not isinstance(plan,dict) or set(plan)!={"base_sha","mode","module","changed_files"} or
        not isinstance(plan["base_sha"],str) or not SHA.fullmatch(plan["base_sha"]) or plan["base_sha"]==sha or
        plan["mode"] not in ("smart","quick","module") or
        not isinstance(plan["changed_files"],list) or not 1<=len(plan["changed_files"])<=32):
        raise ValueError("Bad bounded development plan")
    outcome=impact_plan(plan["changed_files"],plan["mode"],plan["module"])
    selected={test["path"] for test in outcome["selected_tests"]}
    if outcome["required_lane"]!="targeted-development" or not selected or not selected<=set(TESTS):
        raise ValueError("Plan requires a different QA lane")
    # Derive execution from reviewed known cases, never from a submitted program,
    # argument, requested test name or supplied PASS list.
    return {"base_sha":plan["base_sha"],"mode":plan["mode"],"module":plan["module"],
            "changed_files":outcome["changed_files"]}


def stored_plan(conn,sha):
    record=conn.execute("SELECT plan_json FROM job_development_plans WHERE sha=? AND suite=?",(sha,SUITE)).fetchone()
    if record is None:
        return None
    return canonical_plan(json.loads(record["plan_json"]),sha)


def plan_tests(plan):
    if plan is None:
        return TESTS
    outcome=impact_plan(plan["changed_files"],plan["mode"],plan["module"])
    selected={row["path"] for row in outcome["selected_tests"]}
    return tuple(test for test in TESTS if test in selected)


def _unique_fields(pairs):
    exact={}
    for key,value in pairs:
        if key in exact:
            raise ValueError("Duplicate field in approved development catalog")
        exact[key]=value
    return exact


def approved_catalog(approval_file=APPROVALS):
    with os.fdopen(os.open(approval_file,os.O_RDONLY | os.O_NOFOLLOW),"rb") as handle:
        info=os.fstat(handle.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size>65536 or stat.S_IMODE(info.st_mode)&0o022 or (approval_file==APPROVALS and info.st_uid!=0):
            raise ValueError("Installation approval file must be managed and immutable to the queue")
        contents=handle.read(65537)
        if len(contents)>65536:
            raise ValueError("Approved development catalog too large")
        raw=json.loads(contents.decode("utf-8"),object_pairs_hook=_unique_fields)
    if not isinstance(raw,dict) or len(raw)>64:
        raise ValueError("Invalid approved source catalog")
    return raw


def approved_entry(branch,sha,approval_file=APPROVALS):
    if not opaque_branch(branch) or not isinstance(sha,str) or not SHA.fullmatch(sha):
        raise ValueError("Invalid branch or commit")
    raw=approved_catalog(approval_file)
    item=raw.get(branch)
    if not isinstance(item,dict) or set(item) not in ({"sha","archive_sha256"},{"sha","archive_sha256","development_plan"}) or item["sha"]!=sha or not isinstance(item["archive_sha256"],str) or not HASH.fullmatch(item["archive_sha256"]):
        raise ValueError("Branch and exact approved commit do not match")
    raw_plan=item.get("development_plan")
    if "development_plan" in item and raw_plan is None:
        raise ValueError("Null development approval plan")
    return item["archive_sha256"],canonical_plan(raw_plan,sha)

def approved(branch,sha,approval_file=APPROVALS):
    return approved_entry(branch,sha,approval_file)[0]


def approved_job(conn,job,approval_file):
    digest,plan=approved_entry(job["branch"],job["sha"],approval_file)
    if digest!=job["archive_digest"] or plan!=stored_plan(conn,job["sha"]):
        raise ValueError("Pinned development approval or plan changed")
    return digest,plan


def connect(state):
    conn=sqlite3.connect(state/"queue.sqlite3",isolation_level=None,timeout=3)
    conn.row_factory=sqlite3.Row
    page_size=conn.execute("PRAGMA page_size").fetchone()[0]
    conn.execute(f"PRAGMA max_page_count={MAX_DATABASE//page_size}")
    conn.executescript(SCHEMA)
    return conn

def capacity(conn,*,retry=False):
    total,active=conn.execute("SELECT count(*),count(CASE WHEN status IN('queued','running') THEN 1 END) FROM jobs").fetchone()
    total+=conn.execute("SELECT count(*) FROM job_attempt_history").fetchone()[0]
    if active>=MAX_QUEUE:
        raise ValueError("Development QA queue is full")
    page_count=conn.execute("PRAGMA page_count").fetchone()[0]
    page_size=conn.execute("PRAGMA page_size").fetchone()[0]
    extra=RECEIPT_RESERVE*(2 if retry else 1)
    if total>=MAX_RECEIPTS or page_count*page_size+active*RECEIPT_RESERVE+extra>MAX_DATABASE:
        raise ValueError("Development QA evidence storage needs operator review")

@contextmanager
def queue_transaction(conn):
    if conn.in_transaction:
        conn.execute("SAVEPOINT queue_control")
        try:
            yield
        except BaseException:
            conn.execute("ROLLBACK TO queue_control")
            raise
        finally:
            conn.execute("RELEASE queue_control")
    else:
        conn.execute("BEGIN IMMEDIATE")
        try:
            yield
            conn.commit()
        except BaseException:
            conn.rollback()
            raise


def enqueue(conn,branch,sha,approval_file=APPROVALS):
    digest,plan=approved_entry(branch,sha,approval_file)
    with queue_transaction(conn):
        existing=conn.execute("SELECT branch,archive_digest FROM jobs WHERE sha=? AND suite=?",(sha,SUITE)).fetchone()
        if existing:
            if existing["branch"]!=branch or existing["archive_digest"]!=digest or stored_plan(conn,sha)!=plan:
                raise ValueError("Existing receipt binds a different approval")
            result="existing"
        else:
            capacity(conn)
            conn.execute("INSERT INTO jobs(sha,suite,branch,archive_digest,created,status) VALUES (?,?,?,?,?,'queued')",
                         (sha,SUITE,branch,digest,int(time.time())))
            if plan is not None:
                conn.execute("INSERT INTO job_development_plans VALUES (?,?,?)",
                             (sha,SUITE,json.dumps(plan,sort_keys=True,separators=(",",":"))))
            result="queued"
        return result

def claim(conn,*,owned_worker=False):
    now=int(time.time())
    # A killed service must not silently execute a previously claimed job twice.
    # Reconcile it into BLOCKED rather than auto-retrying a possibly completed run.
    conn.execute("BEGIN IMMEDIATE")
    try:
        for stale in conn.execute("SELECT sha,suite,checks FROM jobs WHERE status='running' AND started<?",
                                  (now-600,)).fetchall():
            evidence=json.loads(stale["checks"]) if stale["checks"] is not None else []
            if not isinstance(evidence,list) or len(evidence)>len(TESTS) or not all(isinstance(i,dict) for i in evidence):
                raise ValueError("Invalid development QA checkpoint; operator review required")
            evidence.append({"result":"blocked","reason":"Lease expired; manual evidence review required"})
            conn.execute("UPDATE jobs SET status='blocked',finished=?,checks=? WHERE sha=? AND suite=?",
                         (now,json.dumps(evidence),stale["sha"],stale["suite"]))
        if conn.execute("SELECT 1 FROM jobs WHERE status='running' LIMIT 1").fetchone():
            conn.commit()
            return None
        row=conn.execute("""UPDATE jobs SET status='running',started=?
            WHERE (sha,suite) IN(SELECT sha,suite FROM jobs WHERE status='queued' ORDER BY created,sha LIMIT 1)
            RETURNING *""",(now,)).fetchone()
        task={**dict(row),"previous_attempts":attempts(conn,row["sha"])} if row else None
        if owned_worker and task is not None:
            conn.execute("INSERT OR REPLACE INTO worker_claims VALUES (?,?,?)",
                         (task["sha"],SUITE,task["previous_attempts"]+1))
        conn.commit()
        return task
    except Exception:
        conn.rollback()
        raise

def attempts(conn,sha):
    return conn.execute("SELECT count(*) FROM job_attempt_history WHERE sha=? AND suite=?",(sha,SUITE)).fetchone()[0]


def cancellation(conn,sha):
    row=conn.execute("SELECT requested FROM canceled_jobs WHERE sha=? AND suite=?",(sha,SUITE)).fetchone()
    return row["requested"] if row else None


def cancel(conn,sha):
    if not SHA.fullmatch(sha):
        raise ValueError("Invalid exact commit")
    with queue_transaction(conn):
        job=conn.execute("SELECT status FROM jobs WHERE sha=? AND suite=?",(sha,SUITE)).fetchone()
        if not job or job["status"] not in {"queued","running"}:
            raise ValueError("No active QA attempt to cancel")
        now=int(time.time())
        conn.execute("INSERT OR IGNORE INTO canceled_jobs VALUES (?,?,?)",(sha,SUITE,now))
        if job["status"]=="queued":
            conn.execute("UPDATE jobs SET status='blocked',finished=?,checks=? WHERE sha=? AND suite=? AND status='queued'",
                         (now,json.dumps([{"result":"cancelled","reason":"Operator cancelled before execution"}]),sha,SUITE))
        return "cancelled" if job["status"]=="queued" else "cancel_requested"


def _requeue_locked(conn,job):
    sha=job['sha']
    capacity(conn,retry=True)
    conn.execute("""INSERT INTO job_attempt_history
        (sha,suite,attempt,branch,archive_digest,created,started,finished,status,checks,cancel_requested)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
        (sha,SUITE,attempts(conn,sha)+1,job["branch"],job["archive_digest"],
         job["created"],job["started"],job["finished"],job["status"],job["checks"],cancellation(conn,sha)))
    conn.execute("DELETE FROM canceled_jobs WHERE sha=? AND suite=?",(sha,SUITE))
    conn.execute("""UPDATE jobs SET status='queued',created=?,started=NULL,finished=NULL,checks=NULL
                    WHERE sha=? AND suite=?""",(int(time.time()),sha,SUITE))

def retry(conn,sha,approval_file=APPROVALS):
    if not SHA.fullmatch(sha):
        raise ValueError("Invalid exact commit")
    with queue_transaction(conn):
        job=conn.execute("SELECT * FROM jobs WHERE sha=? AND suite=?",(sha,SUITE)).fetchone()
        if not job or job["status"] not in {"failed","blocked"}:
            raise ValueError("Retry is limited to completed failed or blocked attempts")
        approved_job(conn,job,approval_file)
        _requeue_locked(conn,job)
        return "queued"

def stage_subset(archive_dir, sha, expected_digest, dest):
    # Root stages a small Git-generated tar of this fixed file set, no .git,
    # npm, symlinks, potentially secret files, or downloaded executable content.
    item=archive_dir/(sha+".tar")
    with os.fdopen(os.open(item,os.O_RDONLY | os.O_NOFOLLOW),"rb") as f:
        info=os.fstat(f.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size>MAX_ARCHIVE or (archive_dir==SOURCES and (info.st_uid!=0 or stat.S_IMODE(info.st_mode)&0o022)):
            raise ValueError("Invalid archive type or size")
        raw=f.read(MAX_ARCHIVE+1)
    if len(raw)>MAX_ARCHIVE or hashlib.sha256(raw).hexdigest()!=expected_digest:
        raise ValueError("Approved source checksum mismatch")
    import io
    with tarfile.open(fileobj=io.BytesIO(raw),mode="r:") as tar:
        if tar.pax_headers.get("comment")!=sha:
            raise ValueError("Archive does not identify the approved Git commit")
        selected={}
        for entry in tar:
            key=entry.name
            if entry.isdir():
                if not any(path.startswith(key.rstrip("/")+"/") for path in FILES):
                    raise ValueError("Unexpected directory in archive")
                continue
            if key not in FILES or key in selected or not entry.isreg() or not 0<entry.size<=MAX_MEMBER:
                raise ValueError("Unexpected, duplicate or invalid source archive member")
            payload=tar.extractfile(entry)
            if payload is None:
                raise ValueError("Missing source bytes")
            with payload:
                selected[key]=payload.read(MAX_MEMBER+1)
            if len(selected[key])!=entry.size:
                raise ValueError("Archive member size mismatch")
        if set(selected)!=FILES:
            raise ValueError("Required offline test source is missing")
        for key,data in selected.items():
            output=dest/key
            output.parent.mkdir(parents=True,exist_ok=True)
            output.write_bytes(data)
            output.chmod(0o400)

def check(test, cwd, should_cancel=lambda: False, *, execution_lease=None):
    t=time.monotonic()
    # Concrete reviewed argv only; no user-supplied arguments, sockets or shell.
    env={"PATH":"/usr/bin:/bin","HOME":str(cwd),"LANG":"C.UTF-8","TZ":"UTC"}
    with tempfile.TemporaryFile(mode="w+b",dir=cwd) as log:
        # The service also applies LimitFSIZE and the per-run resource budget.
        with subprocess.Popen([sys.executable,"-I","-B",test],cwd=cwd,env=env,stdout=log,
                              stderr=subprocess.STDOUT,close_fds=True,start_new_session=True,
                              pass_fds=() if execution_lease is None else (execution_lease,)) as proc:
            try:
                while True:
                    code=125 if should_cancel() else 124 if time.monotonic()-t>=30 else None
                    if code is not None:
                        break
                    try:
                        code=proc.wait(timeout=0.5)
                        break
                    except subprocess.TimeoutExpired:
                        pass
            finally:
                if proc.poll() is None:
                    try:
                        os.killpg(proc.pid,signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                    proc.wait()
        log.seek(0)
        excerpt=log.read(MAX_OUTPUT+1)
    return {"test":test,"result":"passed" if code==0 else "cancelled" if code==125 and should_cancel() else "failed","exit":code,
            "duration_ms":round((time.monotonic()-t)*1000),"stdout_truncated":len(excerpt)>MAX_OUTPUT,
            "stdout_excerpt_sha256":hashlib.sha256(excerpt[:MAX_OUTPUT]).hexdigest(),
            "stdout":excerpt[:MAX_OUTPUT].decode("utf-8","replace")}

def _digest_record(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,ensure_ascii=True,
                                     separators=(",",":"),allow_nan=False).encode("ascii")).hexdigest()


def evidence_context(task):
    """Bind local reuse to the reviewed archive and isolated execution contract."""
    with open(sys.executable,"rb") as binary:
        runtime=hashlib.file_digest(binary,"sha256").hexdigest()
    os_info=os.uname()
    try:
        with open("/etc/machine-id","rb") as host:
            machine=host.read(65).strip()
    except OSError:
        return None
    if not re.fullmatch(rb"[a-f0-9]{32}",machine):
        return None
    return _digest_record({
        "candidate":task["sha"], "branch":task["branch"], "archive":task["archive_digest"],
        "suite":SUITE,"fixed_tests":TESTS,"development_plan":task.get("development_plan"),"python":sys.version,"python_executable":runtime,
        "sqlite":sqlite3.sqlite_version,"os":(os_info.sysname,os_info.release,os_info.machine),
        "local_installation":hashlib.sha256(machine).hexdigest(),
        "runner":hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        # check() uses an explicitly initialized environment, not the caller's.
        "contract":"isolated-stdlib-fixtures;PATH=/usr/bin:/bin;LANG=C.UTF-8;TZ=UTC",
    })


def _stamp(result, context):
    if context is None or result.get("result")!="passed" or type(result.get("exit")) is not int or result["exit"]!=0:
        return result
    row={**result,"evidence_context":context}
    return {**row,"evidence_digest":_digest_record(row)}


def previous_passes(conn, task, context):
    """Only the last non-cancelled attempt; never reuse an unsealed or copied row."""
    if context is None or task["previous_attempts"]==0:
        return {}
    row=conn.execute("""SELECT branch,archive_digest,status,checks,cancel_requested FROM job_attempt_history
                        WHERE sha=? AND suite=? AND attempt=?""",
                     (task["sha"],SUITE,task["previous_attempts"])).fetchone()
    if (not row or row["cancel_requested"] is not None or row["status"] not in {"failed","blocked"} or
        row["branch"]!=task["branch"] or row["archive_digest"]!=task["archive_digest"] or not row["checks"]):
        return {}
    try:
        receipts=json.loads(row["checks"])
        if not isinstance(receipts,list) or len(receipts)>len(TESTS)+1:
            return {}
        accepted={}
        for case in receipts:
            if not isinstance(case,dict):
                return {}
            test=case.get("test")
            if test not in TESTS or test in accepted or case.get("result")!="passed":
                continue
            if (case.get("evidence_context")!=context or type(case.get("exit")) is not int or case["exit"]!=0 or
                case.get("stdout_truncated") is not False or not isinstance(case.get("stdout"),str) or
                not isinstance(case.get("stdout_excerpt_sha256"),str) or not isinstance(case.get("evidence_digest"),str)):
                continue
            original={k:v for k,v in case.items() if k!="evidence_digest"}
            excerpt=case["stdout"].encode("utf-8")
            if (len(excerpt)>MAX_OUTPUT or hashlib.sha256(excerpt).hexdigest()!=case["stdout_excerpt_sha256"] or
                _digest_record(original)!=case["evidence_digest"]):
                continue
            accepted[test]={**case,"result":"reused_evidence","evidence_attempt":task["previous_attempts"]}
        return accepted
    except (ValueError,TypeError,UnicodeError):
        # Do not treat malformed or old evidence as success. Re-run only in the
        # verified offline workspace; this never qualifies a release.
        return {}

def receipt(conn,sha,*,include_local_logs=False,attempt=None):
    if not SHA.fullmatch(sha):
        raise ValueError("Invalid exact commit")
    latest=attempts(conn,sha)+1
    columns="sha,suite,branch,archive_digest,created,started,finished,status,checks"
    if attempt is not None and attempt!=latest:
        row=conn.execute(f"SELECT {columns},cancel_requested FROM job_attempt_history WHERE sha=? AND suite=? AND attempt=?",
                         (sha,SUITE,attempt)).fetchone()
    else:
        row=conn.execute(f"SELECT {columns} FROM jobs WHERE sha=? AND suite=?",(sha,SUITE)).fetchone()
    if row is None:
        return {"status":"unknown","suite":SUITE}
    result=dict(row)
    result["attempt"]=latest if attempt is None else attempt
    if "cancel_requested" not in result:
        result["cancel_requested"]=cancellation(conn,sha)
    plan=stored_plan(conn,sha)
    result["development_mode"]=plan["mode"] if plan is not None else "fixed-smoke"
    result["development_plan"]=plan
    result["selected_tests"]=list(plan_tests(plan))
    result["tests_expected"]=len(result["selected_tests"])
    checks=json.loads(result["checks"]) if result["checks"] is not None else []
    fields={"test","result","reason","exit","duration_ms","stdout_truncated","stdout_excerpt_sha256","evidence_attempt"}
    if include_local_logs:
        fields.add("stdout")
    result["checks"]=[{key:value for key,value in item.items() if key in fields} for item in checks]
    return result

def project_development_receipt(conn,sha,tenant,installation):
    """Emit only proof inputs, never logs, credentials, host paths or gate markers."""
    if not all(isinstance(scope,str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}",scope)
               for scope in (tenant,installation)):
        raise ValueError("Invalid development receipt scope")
    source=receipt(conn,sha)
    if source["status"] not in {"queued","running","passed","failed","blocked"}:
        raise ValueError("No development receipt for this exact commit")
    attempt=source["attempt"]
    observed=max(x for x in (source["created"],source["started"],source["finished"],source["cancel_requested"]) if x is not None)
    ids=dict(zip(TESTS,("billing-date-modes","pop-security"),strict=True))
    selected=set(source["selected_tests"])
    projected={case:{"id":name,"status":"Pending" if case in selected else "Not Applicable"} for case,name in ids.items()}
    seen=set()
    for case in source["checks"]:
        test=case.get("test")
        if test not in ids:
            if test is not None or case.get("result") not in {"blocked","cancelled"}:
                raise ValueError("Invalid development checkpoint")
            continue
        if test in seen or test not in selected:
            raise ValueError("Duplicate or unselected development checkpoint")
        seen.add(test)
        status=case.get("result")
        code=case.get("exit")
        if status in {"passed","reused_evidence"}:
            if type(code) is not int or code!=0:
                raise ValueError("Invalid successful development checkpoint")
            if status=="passed":
                projected[test]["status"]="PASS"
            else:
                original=case.get("evidence_attempt")
                if type(original) is not int or not 0<original<attempt:
                    raise ValueError("Missing original development evidence")
                projected[test].update(status="Reused Evidence",evidence_attempt=original)
        elif status=="failed" and type(code) is int and code!=0:
            projected[test]["status"]="FAIL"
        elif status!="cancelled":
            raise ValueError("Invalid observed development test result")
    if source["status"]=="passed" and any(projected[test]["status"] not in {"PASS","Reused Evidence"} for test in selected):
        raise ValueError("Incomplete development checkpoint")
    result={"lane":"development-only","tenant":tenant,"installation":installation,
            "candidate":sha,"attempt":attempt,"observed_at_ms":observed*1000,
            "checks":list(projected.values())}
    plan=source["development_plan"]
    if plan is not None:
        result["development_plan"]={key:plan[key] for key in ("mode","base_sha","module")}
    return result

def resource_headroom(state):
    # These are admission floors, separate from the existing systemd hard limits.
    # Unknown/malformed host metrics defer the job without consuming its lease.
    try:
        for path in (state,SCRATCH) if state==STATE else (state,):
            disk=os.statvfs(path)
            if disk.f_bavail*disk.f_frsize<MIN_FREE_STATE:
                return "disk"
        with open("/proc/meminfo","rt",encoding="ascii") as handle:
            raw=handle.read(32768)
        matches=re.findall(r"^MemAvailable:[ \t]+([0-9]{1,15})[ \t]+kB$",raw,re.MULTILINE)
        if len(matches)!=1:
            return "unknown"
        if int(matches[0])*1024<MIN_AVAILABLE_MEMORY:
            return "memory"
        cpus=len(os.sched_getaffinity(0))
        load=os.getloadavg()[0]
        if cpus<1 or not 0<=load<float("inf"):
            return "unknown"
        if load/cpus>=MAX_LOAD_PER_CPU:
            return "cpu"
    except (OSError,ValueError,AttributeError):
        return "unknown"
    return None

def run_next(conn,state,archive_dir=SOURCES,approval_file=APPROVALS):
    # SQLite binds receipts to an attempt; the OS lock prevents a second worker
    # from reaping a still-executing attempt, even on a forward wall-clock jump.
    # Keep this inode, never truncate or unlink it, and pass the open lock to the
    # fixed test process so worker death cannot immediately permit a second run.
    fd=os.open(state/"worker.lock",os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW|os.O_NONBLOCK,0o600)
    try:
        info=os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink!=1 or info.st_uid!=os.geteuid() or stat.S_IMODE(info.st_mode)!=0o600:
            raise ValueError("Development QA worker lock is not private")
        try:
            fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:
            return None
        # Avoid an unnecessary metric probe while idle. Both the queue claim
        # and the resource check happen under the same OS worker lock.
        if conn.execute("SELECT 1 FROM jobs WHERE status IN ('queued','running') LIMIT 1").fetchone():
            blocked=resource_headroom(state)
            if blocked is not None:
                return f"deferred_resources_{blocked}"
        return _run_locked(conn,state,archive_dir,approval_file,fd)
    finally:
        os.close(fd)


def _recover_owned_worker(conn,approval_file):
    # This is called only with the same Linux execution lock that is inherited
    # by the fixed child test. If we acquired it, neither the old worker nor
    # its child can still be executing. Time or PID heuristics are not needed.
    conn.execute("BEGIN IMMEDIATE")
    try:
        rows=conn.execute("""SELECT j.*,w.attempt AS worker_attempt FROM jobs j
                             JOIN worker_claims w USING (sha,suite)
                             WHERE j.suite=? AND j.status='running' LIMIT 2""",(SUITE,)).fetchall()
        if not rows:
            conn.commit()
            return False
        if len(rows)!=1:
            raise ValueError("Multiple development worker checkpoints require operator review")
        job=dict(rows[0])
        sha=job["sha"]
        prior=attempts(conn,sha)
        if job["worker_attempt"]!=prior+1:
            raise ValueError("Invalid development QA worker attempt marker")
        try:
            checked=json.loads(job["checks"]) if job["checks"] is not None else []
        except (TypeError,ValueError):
            checked=None
        selected=plan_tests(stored_plan(conn,sha))
        known=isinstance(checked,list) and len(checked)<=len(selected) and all(
            isinstance(case,dict) and case.get("test")==selected[i] and
            case.get("result") in {"passed","failed","reused_evidence","cancelled"}
            for i,case in enumerate(checked))
        can_resume=known and cancellation(conn,sha) is None and prior<MAX_AUTO_RECOVERY_ATTEMPTS
        if can_resume:
            try:
                approved_job(conn,job,approval_file)
                capacity(conn,retry=True)
            except (OSError,ValueError):
                can_resume=False
        reason=(
            "Worker interrupted; verified offline cases may be reused on recovery" if can_resume else
            "Worker interrupted; recovery blocked by checkpoint, approval, cancellation or retry limit")
        # Preserve the original case records. Only the trusted state and fixed
        # read-only synthetic tests are eligible; no canonical or deploy work.
        if not known:
            raise ValueError(reason+"; retained checkpoint requires operator review")
        checked.append({"result":"blocked","reason":reason})
        job.update(status="blocked",finished=int(time.time()),checks=json.dumps(checked))
        conn.execute("UPDATE jobs SET status=?,finished=?,checks=? WHERE sha=? AND suite=?",
                     (job["status"],job["finished"],job["checks"],sha,SUITE))
        if can_resume:
            # Budget was assessed while the interrupted job was still active.
            _requeue_locked(conn,job)
        conn.commit()
        return not can_resume
    except Exception:
        conn.rollback()
        raise


def _run_locked(conn,state,archive_dir,approval_file,fd):
    if _recover_owned_worker(conn,approval_file):
        return "blocked"
    task=claim(conn,owned_worker=True)
    if task is None:
        return None
    sha=task["sha"]
    claim_filter="""WHERE sha=? AND suite=? AND status='running' AND started=? AND archive_digest=?
                    AND (SELECT count(*) FROM job_attempt_history h WHERE h.sha=jobs.sha AND h.suite=jobs.suite)=?"""
    params=(sha,SUITE,task["started"],task["archive_digest"],task["previous_attempts"])
    def cancelled():
        return cancellation(conn,sha) is not None
    results=[]
    try:
        digest,development_plan=approved_job(conn,task,approval_file)
        task["development_plan"]=development_plan
        selected=plan_tests(development_plan)
        with tempfile.TemporaryDirectory(prefix="case-",dir=SCRATCH if state==STATE else state) as tmp:
            stage_subset(archive_dir,task["sha"],digest,Path(tmp))
            # Archival and runtime identities are checked before a prior PASS may be used.
            context=evidence_context(task)
            cached=previous_passes(conn,task,context)
            for test in selected:
                if cancelled():
                    break
                found=cached.get(test)
                if found is None:
                    found=_stamp(check(test,Path(tmp),cancelled,execution_lease=fd),context)
                results.append(found)
                progress=conn.execute("UPDATE jobs SET checks=? "+claim_filter,
                                      (json.dumps(results),*params)).rowcount
                if progress!=1:
                    raise ValueError("Development QA lease changed")
        status="passed" if len(results)==len(selected) and all(
            i.get("result") in {"passed","reused_evidence"} and type(i.get("exit")) is int and i["exit"]==0
            for i in results) else "failed"
    except (ValueError,OSError,tarfile.TarError,KeyError):
        status="blocked"
        results=[{"result":"blocked","reason":"Approved offline source could not be verified or prepared."}]
    conn.execute("BEGIN IMMEDIATE")
    try:
        if cancelled():
            status="blocked"
            results.append({"result":"cancelled","reason":"Operator cancelled development QA"})
        saved=conn.execute("UPDATE jobs SET status=?,finished=?,checks=? "+claim_filter+" RETURNING status",
                           (status,int(time.time()),json.dumps(results),*params)).fetchone()
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    if saved is None:
        raise ValueError("Development QA lease changed before receipt was stored")
    return saved["status"]

def main():
    os.umask(0o077)
    args=argparse.ArgumentParser(description="Offline development smoke QA (not canonical or production qualification)")
    command=args.add_subparsers(dest="command",required=True)
    submit=command.add_parser("enqueue")
    submit.add_argument("branch")
    submit.add_argument("sha")
    command.add_parser("run-next")
    plan=command.add_parser("plan",help="read-only impact plan from the operator's existing Git checkout")
    plan.add_argument("base")
    plan.add_argument("candidate")
    plan.add_argument("--mode",choices=QA_MODES,default="smart")
    plan.add_argument("--module")
    plan.add_argument("--archive-sha256",help="emit a catalog entry for explicit owner review, not an approval")
    for name in ("cancel","retry"):
        command.add_parser(name).add_argument("sha")
    snapshot=command.add_parser("project-receipt",help="export minimal unsigned development snapshot for separate owner signing")
    snapshot.add_argument("sha")
    snapshot.add_argument("tenant")
    snapshot.add_argument("installation")
    show=command.add_parser("status")
    show.add_argument("sha")
    show.add_argument("--attempt",type=int,help="read a prior immutable attempt")
    show.add_argument("--include-local-logs",action="store_true",
                      help="include bounded private excerpts on the local service account only")
    raw=args.parse_args()
    try:
        if raw.command=="plan":
            value=impact_git(raw.base,raw.candidate,raw.mode,raw.module)
            if raw.archive_sha256 is not None:
                if not HASH.fullmatch(raw.archive_sha256):
                    raise ValueError("Invalid archive digest")
                candidate_plan={"base_sha":raw.base,"mode":raw.mode,"module":raw.module,"changed_files":value.get("changed_files")}
                value={"sha":raw.candidate,"archive_sha256":raw.archive_sha256,
                       "development_plan":canonical_plan(candidate_plan,raw.candidate)}
            print(json.dumps(value,sort_keys=True))
            return 0
        with connect(STATE) as conn:
            if raw.command=="project-receipt":
                print(json.dumps(project_development_receipt(conn,raw.sha,raw.tenant,raw.installation),
                                 sort_keys=True,separators=(",",":")))
            elif raw.command=="enqueue":
                print(json.dumps({"status":enqueue(conn,raw.branch,raw.sha),"suite":SUITE}))
            elif raw.command=="run-next":
                status=run_next(conn,STATE) or "idle"
                print(json.dumps({"status":status,"suite":SUITE}))
                if status in {"blocked","failed"}:
                    return 1
            elif raw.command in {"cancel","retry"}:
                status=(cancel if raw.command=="cancel" else retry)(conn,raw.sha)
                print(json.dumps({"status":status,"suite":SUITE}))
            else:
                print(json.dumps(receipt(conn,raw.sha,include_local_logs=raw.include_local_logs,attempt=raw.attempt)))
    except (ValueError,OSError,sqlite3.Error):
        print(json.dumps({"status":"blocked","suite":SUITE}),file=sys.stderr)
        return 1
    return 0

if __name__=="__main__":
    raise SystemExit(main())
