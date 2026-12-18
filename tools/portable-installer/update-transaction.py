"""Private portable updater transaction; deliberately not a CLI or app hook.

Trusted callers must stage immutable signed images and supply a process adapter
which cannot modify tenant data. The transaction only changes its private
boot-selection journal. No packages, Docker, service manager or network calls.
"""
import contextlib
import fcntl
import json
import os
import re
import stat
import time
import uuid

IMAGE = re.compile(r"sha256:[0-9a-f]{64}")
ACTIVE = "active-image.json"
PENDING = "update-pending.json"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def image(value):
    require(type(value) is str and IMAGE.fullmatch(value), "Invalid image identity")
    return value


def check_file(fd, mode):
    st = os.fstat(fd)
    require(stat.S_ISREG(st.st_mode) and st.st_uid == os.geteuid() and
            stat.S_IMODE(st.st_mode) == mode and st.st_nlink == 1,
            "Uncontrolled update state file")


class Journal:
    def __init__(self, fd):
        self.fd = fd

    def read(self, key, *, optional=False):
        try:
            fd = os.open(key, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=self.fd)
        except FileNotFoundError:
            if optional:
                return None
            raise
        with os.fdopen(fd, "rb") as f:
            check_file(f.fileno(), 0o600)
            data = f.read(4097)
        require(0 < len(data) <= 4096, "Invalid journal size")
        result = json.loads(data, object_pairs_hook=self.unique)
        require(result is not None, "Invalid journal record")
        return result

    @staticmethod
    def unique(fields):
        item = dict(fields)
        require(len(fields) == len(item), "Duplicate journal field")
        return item

    def write(self, name, value):
        temporary = ".update-" + uuid.uuid4().hex
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                     0o600, dir_fd=self.fd)
        try:
            with os.fdopen(fd, "w") as f:
                json.dump(value, f, sort_keys=True)
                f.flush()
                os.fsync(f.fileno())
            os.replace(temporary, name, src_dir_fd=self.fd, dst_dir_fd=self.fd)
            os.fsync(self.fd)
        finally:
            try:
                os.unlink(temporary, dir_fd=self.fd)
            except FileNotFoundError:
                pass

    def refusal_name(self, candidate):
        return "rejected-" + image(candidate)[7:] + ".json"

    def refused(self, candidate):
        record = self.read(self.refusal_name(candidate), optional=True)
        if record is None:
            return False
        require(type(record) is dict and set(record) == {"candidate", "prior", "outcome"} and
                record["candidate"] == candidate and image(record["prior"]) != candidate and
                record["outcome"] == "rolled-back", "Malformed rejection receipt")
        return True

    def reject(self, pending):
        candidate = pending["to"]
        if not self.refused(candidate):
            self.write(self.refusal_name(candidate), {"candidate":candidate, "prior":pending["from"],
                                                       "outcome":"rolled-back"})

    def forget(self):
        os.unlink(PENDING, dir_fd=self.fd)
        os.fsync(self.fd)

    def active(self):
        item = self.read(ACTIVE)
        require(type(item) is dict and set(item) == {"image"}, "Malformed active image")
        return image(item["image"])

    def pending(self):
        item = self.read(PENDING, optional=True)
        if item is None:
            return None
        require(type(item) is dict and set(item) == {"from", "to"}, "Malformed pending update")
        require(image(item["from"]) != image(item["to"]), "Malformed pending image transition")
        return item


@contextlib.contextmanager
def opened(state_dir):
    fd = os.open(state_dir, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        st = os.fstat(fd)
        require(st.st_uid == os.geteuid() and stat.S_IMODE(st.st_mode) == 0o700,
                "Update directory is not controlled by its service account")
        yield Journal(fd)
    finally:
        os.close(fd)


@contextlib.contextmanager
def locked(state_dir):
    with opened(state_dir) as state:
        lock = os.open("update.lock",os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK,
                       0o600, dir_fd=state.fd)
        try:
            check_file(lock, 0o600)
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            yield state
        finally:
            os.close(lock)


def retry_disposition(state_dir, candidate):
    """Advisory snapshot only; enforcement in apply is under the writer lock."""
    image(candidate)
    with opened(state_dir) as state:
        state.active()
        if state.pending() is not None:
            return "pending-recovery"
        return "rejected-image" if state.refused(candidate) else "no-retry-hold"


def budget(seconds):
    require(type(seconds) is int and 1 <= seconds <= 120, "Invalid health deadline")
    return time.monotonic() + seconds


def rollback(state, pending, runtime, seconds):
    baseline = pending["from"]
    current = state.active()
    require(current in (baseline,pending["to"]), "Unexpected active image; recovery withheld")
    # Mark the prior image before asking the runtime to reconcile. If the
    # latter fails or power is lost, retries still target the same old image.
    if current != baseline:
        state.write(ACTIVE, {"image":baseline})
    deadline = budget(seconds)
    require(runtime.reconcile_and_check(baseline,deadline) is True and time.monotonic() < deadline,
            "Rollback health not confirmed; pending recovery retained")
    # Persist the refusal before removing pending. Any interruption either
    # leaves recovery pending or leaves this same immutable image fenced.
    state.reject(pending)
    state.forget()
    return "rolled-back"


def recover(state_dir, runtime, *, seconds=15):
    """Call on start before any new rollout. Returns None if no pending record."""
    budget(seconds)
    with locked(state_dir) as state:
        pending = state.pending()
        if pending is not None:
            return rollback(state,pending,runtime,seconds)


def apply(state_dir, baseline, candidate, *, admission, runtime, seconds=15):
    """Apply a bounded transition through a trusted runtime adapter.

    admission(base,next,deadline) must freshly verify trusted policy (including
    pause), signed target, exact rollback artifact and qualified encrypted backup.
    runtime.reconcile_and_check(digest,deadline) must start only that immutable
    image, validate readiness and fence previous or unhealthy writers. Both
    trusted adapters must honor monotonic deadlines. No command strings or
    callers' shell arguments are accepted by this module.
    """
    budget(seconds)
    baseline, candidate = image(baseline),image(candidate)
    require(baseline != candidate, "Images must differ")
    with locked(state_dir) as state:
        require(state.pending() is None, "Pending update must be recovered before advancing")
        require(state.active() == baseline, "Active image changed; stale admission")
        require(not state.refused(candidate), "Previously rejected image cannot be retried")
        deadline = budget(seconds)
        require(admission(baseline,candidate,deadline) is True and time.monotonic() < deadline,
                "Update admission withheld before activation")
        pending = {"from":baseline,"to":candidate}
        state.write(PENDING,pending)
        try:
            state.write(ACTIVE,{"image":candidate})
            deadline = budget(seconds)
            if runtime.reconcile_and_check(candidate,deadline) is True and time.monotonic() < deadline:
                state.forget()
                return "activated"
        except Exception:
            # Never pass attacker-controlled runtime exception text to logs.
            # If commit already removed the record but fsync failed, fail
            # closed; do not report a result whose durability is uncertain.
            if state.pending() is None:
                raise
        return rollback(state,pending,runtime,seconds)
