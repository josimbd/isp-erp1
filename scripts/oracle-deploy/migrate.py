"""Apply only the installed, reviewed migrations for the qualified Oracle release."""
from contextlib import closing
from collections import Counter
from itertools import zip_longest
import datetime
import hashlib
import http.client
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import tempfile
import time


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


scripts = Path(__file__).resolve().parents[1]
planner = load_module("collector_release_plan", scripts / "collector-release-plan.py")
qa = Path("/var/lib/jupiter-oracle-qa")
origin = "https://github.com/jupiteronlinebd-oss/isp-erp.git"
database = "12bd8dda-c561-44aa-ba1b-8786ff61e6ae"


def check_revision(sha, master=False):
    requested = Path("/var/lib/jupiter-oracle-publish/request").read_text().strip()
    if not re.fullmatch(r"[0-9a-f]{40}", sha) or requested != sha or (qa / "qualified").read_text().strip() != sha:
        raise ValueError("Expected the requested Oracle-qualified commit")
    head = subprocess.check_output(["git", "-c", "credential.helper=", "ls-remote", "--exit-code",
                                    origin, "refs/heads/main"], text=True, timeout=60).split()
    if head != [sha, "refs/heads/main"]:
        raise ValueError("GitHub main moved")
    checkout = qa / "source"
    for filename in (*planner.RELEASE, planner.SMS_COMPAT, *(planner.MASTER_ADDITIONS if master else ())):
        contents = subprocess.check_output(["git", "-c", "safe.directory=" + str(checkout), "-C", str(checkout),
                                            "cat-file", "blob", f"{sha}:migrations/{filename}"])
        if contents != (planner.MIGRATIONS / filename).read_bytes():
            raise ValueError("Qualified SQL differs from installed migration " + filename)
    cfg = json.loads((checkout / "build/server/wrangler.json").read_text())
    if cfg.get("name") != "isp-erp" or [b.get("database_id") for b in cfg["d1_databases"] if b["binding"] == "DB"] != [database]:
        raise ValueError("Qualified artifact does not target isp-erp-db")


class ApiRejected(Exception):
    """A definite authorization rejection before a D1 batch can execute."""


class D1:
    def __init__(self, cfg):
        self.cfg = cfg

    def call(self, method, endpoint, body=None):
        path = "/client/v4/accounts/" + self.cfg["account"] + "/d1/database/" + database + endpoint
        with closing(http.client.HTTPSConnection("api.cloudflare.com", timeout=90)) as conn:
            # UTF-8 keeps the bilingual seed batch compact; the same reviewed
            # statements and their ledger writes still form one transaction.
            payload=json.dumps(body,ensure_ascii=False,separators=(",",":")).encode("utf-8") if body is not None else None
            conn.request(method, path, payload,
                         {"Authorization": "Bearer " + self.cfg["d1_token"], "Content-Type": "application/json"})
            response = conn.getresponse()
            if response.status in (401, 403):
                raise ApiRejected(f"D1 {method} {endpoint} denied ({response.status}); check the migration credential")
            if response.status != 200:
                raise RuntimeError(f"D1 {endpoint} returned HTTP {response.status}")
            data = json.load(response)
            if not data.get("success"):
                raise RuntimeError("D1 rejected " + endpoint)
            return data["result"]

    def execute(self, sql, params=()):
        # Read the schema, ledger and immutable installation-template checks.
        reply = self.call("POST", "/raw", {"sql": sql, "params": list(params)})[0]
        if not reply["success"]:
            raise RuntimeError("D1 schema read failed")
        return Rows(reply["results"]["rows"])


class Rows(list):
    def fetchone(self):
        return self[0] if self else None

    def fetchall(self):
        return self


def record(path, data):
    fresh = path.with_suffix(".tmp")
    with fresh.open("w") as out:
        json.dump(data, out, sort_keys=True)
        out.flush()
        os.fsync(out.fileno())
    fresh.replace(path)
    if os.name == "posix":
        fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def verify_studio_records(original, migrated):
    """Stream original tenant and record data through the offline rehearsal gate."""
    keys = {
        "studio_tenant": "tenant_id",
        "studio_item": "tenant_id,kind,id",
        "studio_change": "tenant_id,revision",
        "studio_metadata": "tenant_id,entity,record_id",
        "erp_page_table_columns": "tenant_id,page_key,column_key",
    }
    with closing(sqlite3.connect(original.resolve().as_uri() + "?mode=ro", uri=True)) as prior:
        for table, order in keys.items():
            existed = prior.execute("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?", (table,)).fetchone()
            if not existed:
                created = migrated.execute("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?", (table,)).fetchone()
                if created and migrated.execute(f"SELECT 1 FROM {table} LIMIT 1").fetchone():
                    raise ValueError("Unexpected tenant data created in rehearsal: " + table)
                continue
            query = f"SELECT * FROM {table} ORDER BY {order}"
            if any(before != after for before, after in zip_longest(prior.execute(query), migrated.execute(query))):
                raise ValueError("Studio tenant data changed in rehearsal: " + table)


def verify_original_rows(original, migrated):
    def ident(name):
        return '"' + name.replace('"', '""') + '"'

    with closing(sqlite3.connect(original.resolve().as_uri() + "?mode=ro", uri=True)) as prior:
        for (table,) in prior.execute("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"):
            cols = [r[1] for r in prior.execute(f"PRAGMA table_xinfo({ident(table)})") if r[6] != 1]
            projection = ", ".join(ident(c) for c in cols)
            order = ", ".join(f"typeof({ident(c)}), {ident(c)} COLLATE BINARY" for c in cols)
            query = f"SELECT {projection} FROM {ident(table)} ORDER BY {order}"
            if table in ("d1_migrations", "permissions", "role_permissions"):
                # Only the pinned release ledger and permission seeds may append.
                before, after = Counter(prior.execute(query)), Counter(migrated.execute(query))
                changed = bool(before - after)
            else:
                changed = any(a != b for a,b in zip_longest(prior.execute(query), migrated.execute(query)))
            if changed:
                raise ValueError("Existing records changed in migration rehearsal: " + table)


def backup(db, state, credentials, sha, expected, master=False):
    plan=planner.master_plan_statements if master else planner.plan_statements
    vault = load_module("collector_vault", scripts / "mikrotik/collector-vault.py")
    metadata = db.call("GET", "")
    if (metadata.get("uuid"), metadata.get("name")) != (database, "isp-erp-db"):
        raise ValueError("Unexpected database export target")
    size = metadata.get("file_size")
    if not isinstance(size, int) or size <= 0 or shutil.disk_usage(state).free < size * 6:
        raise RuntimeError("Insufficient space for encrypted export and two isolated copies")
    key = credentials / "backup-key"
    if len(key.read_bytes().strip()) != 64 or not shutil.which("gpg"):
        raise RuntimeError("Backup key or GnuPG unavailable")
    with tempfile.TemporaryDirectory(dir=state) as tmp:
        work = Path(tmp)
        home = work / "gnupg"
        home.mkdir(mode=0o700)
        gpg = ["gpg", "--homedir", str(home), "--batch", "--no-tty", "--pinentry-mode", "loopback",
               "--no-symkey-cache", "--passphrase-file", str(key)]
        archive = work / "archive"
        archive.mkdir(mode=0o700)
        encrypted = archive / "database.sql.gpg"
        dump = work / "database.sql"
        print("Exporting isp-erp-db for isolated restore", flush=True)
        bookmark = vault.download_sql(db.cfg, dump)
        digest = vault.hash_file(dump)
        subprocess.run([*gpg, "--cipher-algo", "AES256", "--output", str(encrypted), "--symmetric", str(dump)], check=True)
        dump.unlink()
        subprocess.run([*gpg, "--output", str(dump), "--decrypt", str(encrypted)], check=True)
        if not bookmark or vault.hash_file(dump) != digest:
            raise ValueError("Encrypted export failed verification")
        original = work / "restored.sqlite"
        proof = vault.restore_sql(dump, original)
        rehearsal = work / "rehearsal.sqlite"
        shutil.copyfile(original, rehearsal)
        with closing(sqlite3.connect(rehearsal)) as cx:
            cx.execute("PRAGMA foreign_keys=ON")
            if plan(cx) != expected:
                raise ValueError("Restored schema differs from the live plan")
            for _ in range(2):
                with cx:
                    cx.execute("BEGIN")
                    for stmt in plan(cx):
                        cx.execute(stmt)
            if plan(cx) or cx.execute("PRAGMA integrity_check").fetchall() != [("ok",)] or cx.execute("PRAGMA foreign_key_check").fetchone():
                raise ValueError("Migration rehearsal failed postflight")
            verify_studio_records(original, cx)
            if master:
                verify_original_rows(original, cx)
        receipt = {"release": sha, "database": database, "export_bookmark": bookmark, "sql_sha256": digest,
                   "ciphertext_sha256": vault.hash_file(encrypted), "restore": proof,
                   "plan_sha256": hashlib.sha256("\n".join(expected).encode()).hexdigest()}
        with encrypted.open("r+b") as f:
            os.fsync(f.fileno())
        record(archive / "receipt.json", receipt)
        dest = state / (sha[:12] + "-" + datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%S%fZ"))
        archive.rename(dest)
        return dest.name


def migrate(db, state, credentials, sha, master=False):
    plan=planner.master_plan_statements if master else planner.plan_statements
    if master:
        check_revision(sha, master=True)
    else:
        check_revision(sha)
    remaining = plan(db)
    pending = state / "submitting.json"
    if pending.exists():
        prior = json.loads(pending.read_text())
        if remaining:
            raise RuntimeError("Previous D1 submission needs reconciliation against " + prior["snapshot"])
        record(state / "applied.json", prior)
        pending.unlink()
    if not remaining:
        print("D1 ledger and all reviewed migration definitions verified")
        return
    denied = state / "access-denied.json"
    credential_id = hashlib.sha256(db.cfg["d1_token"].encode()).hexdigest()
    if denied.exists():
        rejection = json.loads(denied.read_text())
        if rejection["credential"] == credential_id and time.time() < rejection["retry_after"]:
            raise ApiRejected("Previous D1 write was denied; backing off full exports for 24 hours")
    snapshot = backup(db, state, credentials, sha, remaining, master=True) if master else backup(db, state, credentials, sha, remaining)
    if plan(db) != remaining:
        raise ValueError("Live schema changed during backup")
    bookmark = db.call("GET", "/time_travel/bookmark")["bookmark"]
    if not isinstance(bookmark, str) or not bookmark.strip():
        raise ValueError("Missing pre-DDL Time Travel bookmark")
    if master:
        check_revision(sha, master=True)
    else:
        check_revision(sha)
    intent = {"release": sha, "database": database, "snapshot": snapshot, "pre_ddl_bookmark": bookmark,
              "plan_sha256": hashlib.sha256("\n".join(remaining).encode()).hexdigest()}
    record(pending, intent)
    try:
        result = db.call("POST", "/query", {"batch": [{"sql": s} for s in remaining]})
    except ApiRejected:
        record(denied, {"credential": credential_id, "retry_after": time.time() + 86400})
        pending.unlink()
        raise
    if len(result) != len(remaining) or not all(row.get("success") for row in result) or plan(db):
        raise RuntimeError("D1 batch or postflight incomplete; publication held")
    record(state / "applied.json", intent)
    pending.unlink()
    print("D1 migrations verified for " + sha, flush=True)


if __name__ == "__main__":
    os.umask(0o077)
    state = Path(os.environ["STATE_DIRECTORY"])
    creds = Path(os.environ["CREDENTIALS_DIRECTORY"])
    account = (creds / "account").read_text().strip()
    if account != "4cef4754dcb4078128b3ce8bc10269a8":
        raise ValueError("Unexpected production account")
    cfg = {"account": account, "database": database, "d1_token": (creds / "token").read_text().strip(),
           "max_sql_bytes": shutil.disk_usage(state).free // 4}
    migrate(D1(cfg), state, creds, (qa / "qualified").read_text().strip(), master=True)
