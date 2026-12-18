"""Bounded, read-only report from an independently configured AI tasks SQLite DB."""
from contextlib import closing, contextmanager
import hashlib
import hmac
import os
from pathlib import Path
import sqlite3
import stat
import time
from urllib.parse import parse_qs, quote

if __package__:
    from .operations_tasks import ID, KINDS, MAX_TOTAL
else:  # receiver.py can run directly from its mounted app directory
    from operations_tasks import ID, KINDS, MAX_TOTAL

STATES = ("queued", "running", "paused", "review_required", "succeeded", "failed", "cancelled")
MAX_LIMIT = 50
MAX_BYTES = 64 * 1024 * 1024


def parse_page(query):
    if len(query) > 96:
        raise ValueError("Invalid page")
    fields = parse_qs(query, strict_parsing=True, keep_blank_values=True, max_num_fields=2)
    if set(fields) - {"limit", "offset"} or any(len(value) != 1 for value in fields.values()):
        raise ValueError("Invalid page")
    values = []
    for key, default in (("limit", "25"), ("offset", "0")):
        raw = fields.get(key, [default])[0]
        if not 1 <= len(raw) <= 5 or not raw.isascii() or not raw.isdecimal():
            raise ValueError("Invalid page")
        values.append(int(raw))
    limit, offset = values
    if not 1 <= limit <= MAX_LIMIT or not 0 <= offset <= MAX_TOTAL:
        raise ValueError("Invalid page")
    return limit, offset


def private_file(directory, filename):
    fd = os.open(filename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=directory)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_nlink != 1 or                 stat.S_IMODE(info.st_mode) != 0o600 or not 0 < info.st_size <= MAX_BYTES:
            raise PermissionError("Task report database is not private")
        return info
    finally:
        os.close(fd)


@contextmanager
def database(path, receiver_db):
    target = Path(path)
    if not target.is_absolute() or ".." in target.parts:
        raise PermissionError("Require an absolute configured task database")
    directory = os.open(target.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        folder = os.fstat(directory)
        if folder.st_uid != os.geteuid() or stat.S_IMODE(folder.st_mode) != 0o700:
            raise PermissionError("Task report directory is not private")
        original = private_file(directory, target.name)
        try:
            receiver = os.stat(receiver_db)
        except FileNotFoundError:
            receiver = None
        if receiver and (receiver.st_dev, receiver.st_ino) == (original.st_dev, original.st_ino):
            raise PermissionError("Receiver database is not the tasks database")
        for suffix in ("-wal", "-shm", "-journal"):
            try:
                os.stat(target.name+suffix, dir_fd=directory, follow_symlinks=False)
            except FileNotFoundError:
                continue
            raise PermissionError("Task report database is not currently safe to read")
        address = f"file:/proc/self/fd/{directory}/{quote(target.name,safe='')}?mode=ro"
        with closing(sqlite3.connect(address, uri=True, isolation_level=None, timeout=0.5)) as db:
            current = private_file(directory, target.name)
            if (current.st_dev, current.st_ino) != (original.st_dev, original.st_ino):
                raise PermissionError("Task report database changed while opening")
            deadline=time.monotonic()+0.75
            db.set_progress_handler(lambda: int(time.monotonic()>deadline),1000)
            db.execute("PRAGMA trusted_schema=OFF")
            db.execute("PRAGMA query_only=ON")
            if db.execute("PRAGMA journal_mode").fetchone() != ("delete",):
                raise PermissionError("Unsupported task report database mode")
            db.execute("BEGIN")
            yield db
    finally:
        os.close(directory)


def opaque(secret, tenant, installation, kind, value):
    payload = f"jupiter-task-report-v1\0{tenant}\0{installation}\0{kind}\0{value}".encode()
    return ("worker-" if kind == "worker" else "task-")+hmac.digest(secret, payload, hashlib.sha256).hex()[:24]


def valid_ms(value):
    return type(value) is int and 0 <= value < 2**53


def read_report(path, receiver_db, tenant, installation, secret, limit, offset):
    now = time.time_ns()//1_000_000
    with database(path, receiver_db) as db:
        actual = db.execute("""SELECT name FROM sqlite_master WHERE type='table' AND name IN
                        ('ai_ops_binding_v1','ai_ops_tasks_v1') ORDER BY name""").fetchall()
        if actual != [("ai_ops_binding_v1",), ("ai_ops_tasks_v1",)] or                 db.execute("SELECT singleton,tenant,installation FROM ai_ops_binding_v1 LIMIT 2").fetchall() != [(1,tenant,installation)]:
            raise PermissionError("Task report database binding is not the configured installation")
        counts = dict.fromkeys(STATES, 0)
        for state, count in db.execute("SELECT state,COUNT(*) FROM ai_ops_tasks_v1 GROUP BY state LIMIT 8"):
            if type(state) is not str or state not in counts or type(count) is not int or count < 0:
                raise ValueError("Invalid task summary")
            counts[state] = count
        total = sum(counts.values())
        if total > MAX_TOTAL:
            raise ValueError("Task report size exceeds bound")
        items = []
        for task, kind, state, worker, updated, expires in db.execute(
            """SELECT id,kind,state,worker,updated_at_ms,lease_until_ms FROM ai_ops_tasks_v1
               ORDER BY updated_at_ms DESC,id LIMIT ? OFFSET ?""", (limit,offset)):
            if not all(type(key) is str and ID.fullmatch(key) for key in (task,worker)) or                     type(kind) is not str or kind not in KINDS or type(state) is not str or state not in counts or                     not valid_ms(updated) or not valid_ms(expires):
                raise ValueError("Invalid task row")
            items.append({"task_ref":opaque(secret,tenant,installation,"task",task),"kind":kind,"state":state,
                          "worker_ref":opaque(secret,tenant,installation,"worker",worker),"updated_at_ms":updated,
                          "lease_expired":state=="running" and expires<=now})
        return {"counts":counts,"total":total,"items":items,"observed_at_ms":now,
                "next_offset":offset+len(items) if offset+len(items)<total else None}
