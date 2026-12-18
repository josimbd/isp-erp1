"""Offline development-only smoke queue. Never emits Oracle release evidence."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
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
"""
MAX_ARCHIVE = 16 * 1024 * 1024
MAX_MEMBER = 2 * 1024 * 1024
MAX_OUTPUT = 32 * 1024
MAX_QUEUE = 16

def opaque_branch(value):
    return isinstance(value,str) and REF.fullmatch(value) and all(
        part and not part.startswith(".") and not part.endswith((".", ".lock")) and ".." not in part for part in value.split("/"))

def approved(branch,sha,approval_file=APPROVALS):
    if not opaque_branch(branch) or not isinstance(sha,str) or not SHA.fullmatch(sha):
        raise ValueError("Invalid branch or commit")
    with os.fdopen(os.open(approval_file,os.O_RDONLY | os.O_NOFOLLOW),"rb") as handle:
        info=os.fstat(handle.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size>65536 or stat.S_IMODE(info.st_mode)&0o022 or (approval_file==APPROVALS and info.st_uid!=0):
            raise ValueError("Installation approval file must be managed and immutable to the queue")
        raw=json.load(handle)
    if not isinstance(raw,dict) or len(raw)>64:
        raise ValueError("Invalid approved source catalog")
    item=raw.get(branch)
    if not isinstance(item,dict) or set(item)!={"sha","archive_sha256"} or item["sha"]!=sha or not isinstance(item["archive_sha256"],str) or not HASH.fullmatch(item["archive_sha256"]):
        raise ValueError("Branch and exact approved commit do not match")
    return item["archive_sha256"]

def connect(state):
    conn=sqlite3.connect(state/"queue.sqlite3",isolation_level=None,timeout=3)
    conn.row_factory=sqlite3.Row
    conn.executescript(SCHEMA)
    return conn

def enqueue(conn,branch,sha,approval_file=APPROVALS):
    digest=approved(branch,sha,approval_file)
    conn.execute("BEGIN IMMEDIATE")
    try:
        existing=conn.execute("SELECT branch,archive_digest FROM jobs WHERE sha=? AND suite=?",(sha,SUITE)).fetchone()
        if existing:
            if existing["branch"]!=branch or existing["archive_digest"]!=digest:
                raise ValueError("Existing receipt binds a different approval")
            result="existing"
        else:
            if conn.execute("SELECT count(*) FROM jobs WHERE status IN('queued','running')").fetchone()[0]>=MAX_QUEUE:
                raise ValueError("Development QA queue is full")
            conn.execute("INSERT INTO jobs(sha,suite,branch,archive_digest,created,status) VALUES (?,?,?,?,?,'queued')",
                         (sha,SUITE,branch,digest,int(time.time())))
            result="queued"
        conn.commit()
        return result
    except Exception:
        conn.rollback()
        raise

def claim(conn):
    now=int(time.time())
    # A killed service must not silently execute a previously claimed job twice.
    # Reconcile it into BLOCKED rather than auto-retrying a possibly completed run.
    conn.execute("BEGIN IMMEDIATE")
    try:
        conn.execute("UPDATE jobs SET status='blocked', finished=?,checks=? WHERE status='running' AND started<?",
            (now,json.dumps([{"result":"blocked","reason":"Lease expired; manual evidence review required"}]),now-600))
        if conn.execute("SELECT 1 FROM jobs WHERE status='running' LIMIT 1").fetchone():
            conn.commit()
            return None
        row=conn.execute("""UPDATE jobs SET status='running',started=?
            WHERE (sha,suite) IN(SELECT sha,suite FROM jobs WHERE status='queued' ORDER BY created,sha LIMIT 1)
            RETURNING *""",(now,)).fetchone()
        conn.commit()
        return row
    except Exception:
        conn.rollback()
        raise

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

def check(test, cwd):
    t=time.monotonic()
    # Concrete reviewed argv only; no user-supplied arguments, sockets or shell.
    env={"PATH":"/usr/bin:/bin","HOME":str(cwd),"LANG":"C.UTF-8","TZ":"UTC"}
    with tempfile.TemporaryFile(mode="w+b",dir=cwd) as log:
        try:
            # The service also applies LimitFSIZE and the per-run resource budget.
            p=subprocess.run([sys.executable,"-I","-B",test],cwd=cwd,env=env,stdout=log,
                   stderr=subprocess.STDOUT,close_fds=True,timeout=30,check=False)
            code=p.returncode
        except subprocess.TimeoutExpired:
            code=124
        log.seek(0)
        excerpt=log.read(MAX_OUTPUT+1)
    return {"test":test,"result":"passed" if code==0 else "failed","exit":code,
            "duration_ms":round((time.monotonic()-t)*1000),"stdout_truncated":len(excerpt)>MAX_OUTPUT,
            "stdout":excerpt[:MAX_OUTPUT].decode("utf-8","replace")}

def run_next(conn,state,archive_dir=SOURCES,approval_file=APPROVALS):
    task=claim(conn)
    if task is None:
        return None
    results=[]
    try:
        digest=approved(task["branch"],task["sha"],approval_file)
        if digest!=task["archive_digest"]:
            raise ValueError("Source approval changed after enqueue")
        with tempfile.TemporaryDirectory(prefix="case-",dir=state) as tmp:
            stage_subset(archive_dir,task["sha"],digest,Path(tmp))
            results=[check(test,Path(tmp)) for test in TESTS]
        status="passed" if all(i["exit"]==0 for i in results) else "failed"
    except (ValueError,OSError,tarfile.TarError,KeyError):
        status="blocked"
        results=[{"result":"blocked","reason":"Approved offline source could not be verified or prepared."}]
    conn.execute("UPDATE jobs SET status=?,finished=?,checks=? WHERE sha=? AND suite=? AND status='running'",
                 (status,int(time.time()),json.dumps(results),task["sha"],SUITE))
    return status

def main():
    os.umask(0o077)
    args=argparse.ArgumentParser(description="Offline development smoke QA (not canonical or production qualification)")
    command=args.add_subparsers(dest="command",required=True)
    submit=command.add_parser("enqueue")
    submit.add_argument("branch")
    submit.add_argument("sha")
    command.add_parser("run-next")
    show=command.add_parser("status")
    show.add_argument("sha")
    raw=args.parse_args()
    try:
        with connect(STATE) as conn:
            if raw.command=="enqueue":
                print(json.dumps({"status":enqueue(conn,raw.branch,raw.sha),"suite":SUITE}))
            elif raw.command=="run-next":
                print(json.dumps({"status":run_next(conn,STATE) or "idle","suite":SUITE}))
            else:
                if not SHA.fullmatch(raw.sha):
                    raise ValueError("Invalid exact commit")
                row=conn.execute("SELECT sha,suite,branch,created,started,finished,status,checks FROM jobs WHERE sha=? AND suite=?",
                                 (raw.sha,SUITE)).fetchone()
                print(json.dumps(dict(row) if row else {"status":"unknown","suite":SUITE}))
    except (ValueError,OSError,sqlite3.Error):
        print(json.dumps({"status":"blocked","suite":SUITE}),file=sys.stderr)
        return 1
    return 0

if __name__=="__main__":
    raise SystemExit(main())
