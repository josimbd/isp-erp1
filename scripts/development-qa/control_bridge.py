"""Status-only local transport for explicitly enabled development QA control."""
import json
import re
import socket
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

# The service runs Python isolated; this directory is root-installed code.
sys.path.insert(0, str(Path(__file__).resolve().parent))
import runner

OPERATIONS = {"qa-start", "qa-cancel", "qa-retry", "qa-resume"}
UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
MAX_ACTIONS = 1024
MAX_REQUEST = 512


def dispatch(conn, request, approval_file=runner.APPROVALS):
    if not isinstance(request, dict) or set(request) != {"id", "operation", "sha"}:
        return "blocked"
    action, operation, sha = request["id"], request["operation"], request["sha"]
    if (not all(isinstance(v, str) for v in (action, operation, sha))
            or operation not in OPERATIONS or not UUID.fullmatch(action)
            or not runner.SHA.fullmatch(sha)):
        return "blocked"
    # The UUID receipt and queue mutation commit together. A lost ACK cannot
    # create a second attempt, including a retry that already finished.
    with runner.queue_transaction(conn):
        prior = conn.execute("SELECT operation,sha,status FROM qa_control_receipts WHERE action_id=?", (action,)).fetchone()
        if prior:
            return prior["status"] if (prior["operation"], prior["sha"]) == (operation, sha) else "blocked"
        if conn.execute("SELECT count(*) FROM qa_control_receipts").fetchone()[0] >= MAX_ACTIONS:
            return "blocked"
        try:
            catalog = runner.approved_catalog(approval_file)
            branches = [key for key, value in catalog.items() if isinstance(value, dict) and value.get("sha") == sha]
            if len(branches) != 1:
                raise ValueError("Expected uniquely approved SHA")
            branch = branches[0]
            runner.approved_entry(branch, sha, approval_file)
            if operation == "qa-start":
                status = runner.enqueue(conn, branch, sha, approval_file)
            else:
                job = conn.execute("SELECT * FROM jobs WHERE sha=? AND suite=?", (sha, runner.SUITE)).fetchone()
                if not job or job["branch"] != branch:
                    raise ValueError("No matching QA job")
                runner.approved_job(conn, job, approval_file)
                if operation == "qa-cancel":
                    status = runner.cancel(conn, sha)
                elif operation == "qa-retry":
                    status = runner.retry(conn, sha, approval_file)
                else:
                    checkpoint = conn.execute("SELECT attempt FROM worker_claims WHERE sha=? AND suite=?", (sha, runner.SUITE)).fetchone()
                    if runner.cancellation(conn, sha) is not None:
                        raise ValueError("Cancelled attempts cannot resume")
                    if job["status"] == "queued":
                        status = "queued"
                    elif (job["status"] == "running" and checkpoint and
                          checkpoint["attempt"] == runner.attempts(conn, sha) + 1 and
                          runner.attempts(conn, sha) < runner.MAX_AUTO_RECOVERY_ATTEMPTS):
                        status = "worker_reconciliation_pending"
                    else:
                        raise ValueError("No resumable job")
        except (ValueError, OSError):
            status = "blocked"
        conn.execute("INSERT INTO qa_control_receipts VALUES (?,?,?,?)", (action, operation, sha, status))
        return status


def serve(sock, state=runner.STATE, approval_file=runner.APPROVALS):
    sock.settimeout(3)
    try:
        with sock.makefile("rb") as stream:
            raw = stream.readline(MAX_REQUEST + 1)
        if not raw.endswith(b"\n") or len(raw) > MAX_REQUEST:
            raise ValueError("Invalid request")
        request = json.loads(raw, object_pairs_hook=runner._unique_fields)
        with closing(runner.connect(state)) as conn:
            status = dispatch(conn, request, approval_file)
    except (ValueError, OSError, sqlite3.Error, RecursionError):
        status = "blocked"
    sock.sendall(json.dumps({"status": status}).encode() + b"\n")


if __name__ == "__main__":
    with socket.socket(fileno=0) as inherited:
        serve(inherited)
