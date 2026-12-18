"""Private append-only Collector receipts. No network, shell, or service startup."""
from contextlib import contextmanager
import fcntl
import hashlib
import hmac
import json
import os
import re
import sqlite3
import stat
import time
import uuid
from dataclasses import dataclass

DB_NAME = "collector-activity.sqlite3"
ZERO = bytes(32)
MAX_BYTES = 64 * 1024 * 1024
ACTION_STATES = {
    "host-action": frozenset({"accepted", "completed", "failed", "rejected", "expired"}),
    "read-assignment": frozenset({"accepted", "completed", "failed", "rejected", "expired"}),
    "node-enrollment": frozenset({"accepted", "completed", "failed", "rejected", "expired"}),
    "configuration-apply": frozenset({"accepted", "completed", "failed", "rejected", "expired"}),
    "recovery-drill": frozenset({"started", "completed", "failed", "held"}),
}
FIELDS = frozenset({"event_id", "task_id", "action", "outcome"})
SCHEMA = """
CREATE TABLE ledger_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1), ledger_id TEXT NOT NULL,
    sequence INTEGER NOT NULL, head BLOB NOT NULL, seal BLOB NOT NULL);
CREATE TABLE receipts(sequence INTEGER PRIMARY KEY, event_id TEXT NOT NULL UNIQUE, stamp_ns INTEGER NOT NULL,
    payload TEXT NOT NULL, previous BLOB NOT NULL, digest BLOB NOT NULL);
CREATE TRIGGER receipts_no_update BEFORE UPDATE ON receipts
    BEGIN SELECT RAISE(ABORT,'receipt is immutable'); END;
CREATE TRIGGER receipts_no_delete BEFORE DELETE ON receipts
    BEGIN SELECT RAISE(ABORT,'receipt is immutable'); END;
"""


class IntegrityError(ValueError):
    """Stored evidence is invalid or contradicts a trusted checkpoint."""


@dataclass(frozen=True)
class Checkpoint:
    ledger_id: str
    sequence: int
    head: str


def uuid4_text(value):
    return (type(value) is str and len(value) == 36 and
            re.fullmatch(r"[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}", value) is not None)


def receipt_payload(fields):
    if type(fields) is not dict or fields.keys() != FIELDS:
        raise ValueError("Invalid receipt shape")
    if not uuid4_text(fields["event_id"]) or not uuid4_text(fields["task_id"]):
        raise ValueError("Invalid receipt identifiers")
    action, outcome = fields["action"], fields["outcome"]
    if type(action) is not str or type(outcome) is not str or outcome not in ACTION_STATES.get(action, ()):
        raise ValueError("Invalid receipt action or outcome")
    return json.dumps(fields, sort_keys=True, separators=(",", ":"), ensure_ascii=True)


def required_schema():
    expected = []
    pending = ""
    for line in SCHEMA.splitlines():
        pending += line+"\n"
        if sqlite3.complete_statement(pending):
            expected.append(pending.strip().removesuffix(";"))
            pending = ""
    return sorted(expected)


def check_schema(db):
    actual = db.execute("SELECT sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").fetchall()
    if any(type(row[0]) is not str for row in actual) or sorted(row[0].strip() for row in actual) != required_schema():
        raise IntegrityError("Unexpected ledger schema")


def owner_file(info):
    return (stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and
            stat.S_IMODE(info.st_mode) == 0o600 and info.st_nlink == 1)


def secret(key_fd):
    info = os.fstat(key_fd)
    if not owner_file(info) or info.st_size != 32:
        raise PermissionError("Use a private single-link 32-byte per-installation key file")
    value = os.pread(key_fd, 33, 0)
    if len(value) != 32 or value == ZERO:
        raise ValueError("Invalid ledger key")
    return value


def checked_file(directory, name, *, optional=False, flags=os.O_RDONLY):
    try:
        fd = os.open(name, flags | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, 0o600, dir_fd=directory)
    except FileNotFoundError:
        if optional:
            return None
        raise
    try:
        status = os.fstat(fd)
        if not owner_file(status) or status.st_size > MAX_BYTES:
            raise PermissionError("Unsafe ledger file")
        return status
    finally:
        os.close(fd)


@contextmanager
def connection(directory_fd, *, initialize=False, read=False):
    # Use a distinct open-file description: locking this call never unlocks the caller's FD.
    fd = os.open(".", os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=directory_fd)
    db = None
    try:
        status = os.fstat(fd)
        if status.st_uid != os.geteuid() or stat.S_IMODE(status.st_mode) != 0o700:
            raise PermissionError("Use a private dedicated ledger directory owned by this service")
        fcntl.flock(fd, (fcntl.LOCK_SH if read else fcntl.LOCK_EX) | fcntl.LOCK_NB)
        original = checked_file(fd, DB_NAME, flags=os.O_WRONLY | os.O_CREAT | os.O_EXCL if initialize else os.O_RDONLY)
        for suffix in ("-journal", "-wal", "-shm"):
            sidecar = checked_file(fd, DB_NAME+suffix, optional=True)
            if sidecar is not None and (initialize or suffix != "-journal"):
                raise IntegrityError("Unexpected SQLite ledger sidecar")
        mode = "ro" if read else "rw"
        db = sqlite3.connect(f"file:/proc/self/fd/{fd}/{DB_NAME}?mode={mode}", uri=True, isolation_level=None, timeout=1)
        current = checked_file(fd, DB_NAME)
        if (current.st_dev, current.st_ino) != (original.st_dev, original.st_ino):
            raise IntegrityError("Ledger file changed while opening")
        db.execute("PRAGMA trusted_schema=OFF")
        if db.execute("PRAGMA journal_mode").fetchone() != ("delete",):
            raise IntegrityError("Unexpected SQLite ledger journal mode")
        if not read:
            db.execute("PRAGMA synchronous=EXTRA")
            page_size = db.execute("PRAGMA page_size").fetchone()[0]
            db.execute("PRAGMA max_page_count="+str(MAX_BYTES//page_size))
        if not initialize:
            check_schema(db)
        yield db
        if initialize:
            os.fsync(fd)
    except sqlite3.DatabaseError as exc:
        raise IntegrityError("SQLite ledger rejected the transaction or could not be verified") from exc
    finally:
        if db is not None:
            db.close()
        os.close(fd)


def tag(key, domain, body):
    return hmac.digest(key, b"JupiterBD collector activity v1\0"+domain+b"\0"+body, hashlib.sha256)


def seq_bytes(sequence):
    if type(sequence) is not int or not 0 <= sequence < 2**63:
        raise IntegrityError("Invalid receipt sequence")
    return sequence.to_bytes(8, "big")


def seal(key, ledger_id, sequence, head):
    if not uuid4_text(ledger_id) or type(head) is not bytes or len(head) != 32:
        raise IntegrityError("Invalid ledger head")
    return tag(key, b"head", ledger_id.encode()+seq_bytes(sequence)+head)


def record_tag(key, ledger_id, sequence, stamp_ns, previous, payload):
    if type(previous) is not bytes or len(previous) != 32:
        raise IntegrityError("Invalid previous receipt digest")
    return tag(key, b"receipt", ledger_id.encode()+seq_bytes(sequence)+seq_bytes(stamp_ns)+previous+payload.encode())


def equal(left, right):
    return type(left) is bytes and type(right) is bytes and hmac.compare_digest(left, right)


def read_head(db, key):
    row = db.execute("SELECT ledger_id,sequence,head,seal FROM ledger_meta WHERE singleton=1").fetchone()
    if row is None or not equal(row[3], seal(key, *row[:3])) or (row[1] == 0 and row[2] != ZERO):
        raise IntegrityError("Unverified ledger head")
    return row[:3]


def check_row(key, ledger_id, row, sequence, previous):
    if row is None:
        raise IntegrityError("Receipt missing")
    seq, event_id, stamp_ns, payload, prev, digest = row
    try:
        if type(payload) is not str or len(payload) > 256:
            raise ValueError("Unbounded receipt")
        parsed = json.loads(payload)
        if receipt_payload(parsed) != payload or parsed["event_id"] != event_id:
            raise ValueError("Receipt does not match public index")
    except (ValueError, TypeError) as exc:
        raise IntegrityError("Invalid stored receipt") from exc
    if seq != sequence or not equal(prev, previous) or not equal(digest, record_tag(key, ledger_id, seq, stamp_ns, prev, payload)):
        raise IntegrityError("Receipt chain not verified")
    return digest


def initialize_ledger(directory_fd, key_fd):
    """Explicit installation only. Never reinitialize missing/corrupt evidence on read or append."""
    key = secret(key_fd)
    ledger_id = str(uuid.uuid4())
    with connection(directory_fd, initialize=True) as db:
        db.executescript("BEGIN IMMEDIATE;"+SCHEMA)
        db.execute("INSERT INTO ledger_meta VALUES(1,?,?,?,?)", (ledger_id, 0, ZERO, seal(key, ledger_id, 0, ZERO)))
        db.execute("COMMIT")
    return Checkpoint(ledger_id, 0, ZERO.hex())


def append_receipt(directory_fd, key_fd, event):
    payload, key = receipt_payload(event), secret(key_fd)
    with connection(directory_fd) as db:
        db.execute("BEGIN IMMEDIATE")
        ledger_id, sequence, head = read_head(db, key)
        tail = db.execute("SELECT * FROM receipts ORDER BY sequence DESC LIMIT 1").fetchone()
        if sequence:
            previous = db.execute("SELECT digest FROM receipts WHERE sequence=?", (sequence-1,)).fetchone() if sequence>1 else (ZERO,)
            if not previous or not equal(head, check_row(key, ledger_id, tail, sequence, previous[0])):
                raise IntegrityError("Receipt tail does not match authenticated head")
        elif tail is not None:
            raise IntegrityError("Unexpected receipts before genesis")
        old = db.execute("SELECT * FROM receipts WHERE event_id=?", (event["event_id"],)).fetchone()
        if old:
            if old[3] != payload:
                raise ValueError("Receipt identifier was already used for a different event")
            prior = db.execute("SELECT digest FROM receipts WHERE sequence=?", (old[0]-1,)).fetchone() if old[0]>1 else (ZERO,)
            if not prior:
                raise IntegrityError("Duplicate receipt predecessor missing")
            check_row(key, ledger_id, old, old[0], prior[0])
            db.execute("COMMIT")
            return Checkpoint(ledger_id, sequence, head.hex())
        next_seq, stamp = sequence+1, time.time_ns()
        digest = record_tag(key, ledger_id, next_seq, stamp, head, payload)
        db.execute("INSERT INTO receipts VALUES(?,?,?,?,?,?)", (next_seq, event["event_id"], stamp, payload, head, digest))
        changed = db.execute("UPDATE ledger_meta SET sequence=?,head=?,seal=? WHERE singleton=1 AND sequence=?",
                             (next_seq, digest, seal(key, ledger_id, next_seq, digest), sequence)).rowcount
        if changed != 1:
            raise IntegrityError("Authenticated ledger head update failed")
        db.execute("COMMIT")
        return Checkpoint(ledger_id, next_seq, digest.hex())


def verify_receipts(directory_fd, key_fd, trusted_checkpoint=None):
    """Full bounded scan; keep prior checkpoints separately to detect whole-file replay."""
    key = secret(key_fd)
    with connection(directory_fd, read=True) as db:
        ledger_id, sequence, head = read_head(db, key)
        previous, count = ZERO, 0
        anchor = trusted_checkpoint
        if anchor is not None and (not isinstance(anchor, Checkpoint) or
            anchor.ledger_id != ledger_id or type(anchor.sequence) is not int or
            not 0 <= anchor.sequence <= sequence or type(anchor.head) is not str or
            re.fullmatch(r"[a-f0-9]{64}", anchor.head) is None or (anchor.sequence == 0 and anchor.head != ZERO.hex())):
            raise IntegrityError("Ledger contradicts trusted checkpoint")
        for count, row in enumerate(db.execute("SELECT * FROM receipts ORDER BY sequence"), 1):
            previous = check_row(key, ledger_id, row, count, previous)
            if anchor is not None and count == anchor.sequence and previous.hex() != anchor.head:
                raise IntegrityError("Ledger contradicts trusted checkpoint")
        if count != sequence or not equal(previous, head):
            raise IntegrityError("Receipt count or digest does not match authenticated head")
        return Checkpoint(ledger_id, sequence, head.hex())
