#!/usr/bin/env python3
"""Hosted release: one publisher, reviewed D1 scope, private restore-tested backup."""
import datetime as dt
import gzip
import hashlib
import http.client
import importlib.util
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
os.chdir(ROOT)
def module(name, path):
    spec = importlib.util.spec_from_file_location(name, ROOT / path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod
planner = module("planner", "scripts/collector-release-plan.py")
preflight = module("preflight", "scripts/oracle-deploy/preflight.py")
migration = module("migration", "scripts/oracle-deploy/migrate.py")
vault = module("vault", "scripts/mikrotik/collector-vault.py")
ACCOUNT = os.environ["CLOUDFLARE_ACCOUNT_ID"]
TOKEN = os.environ["CLOUDFLARE_API_TOKEN"]
SHA = os.environ["GITHUB_SHA"]
ENDPOINT = "https://erp.jupiterbd.net"
CFG = ROOT / "build/server/wrangler.json"
WRANGLER = [str(ROOT / "node_modules/.bin/wrangler")]
PREDECESSOR = "6d10927cd9debb23ad8d3b3e5d237117c017a420"
LEGACY_VERSION = "adb19b2c-a234-42d0-aed6-6b83757cbb5d"
LEGACY_DEPLOY = "7fb68bd1-5929-4c0f-a494-173d1a2764e4"
NEW_KEYS = ("STORAGE_VAULT_ROOT_KEY", "BKASH_V2_CREDENTIAL_VAULT_KEY", "BKASH_V2_TOKEN_ENCRYPTION_KEY")
def require(ok, msg):
    if not ok:
        raise RuntimeError(msg)
def run(*args):
    subprocess.run(args, check=True)
def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()
def current_main():
    require(git("rev-parse", "HEAD") == SHA and git("ls-remote", "--exit-code", "origin", "refs/heads/main").split()[0] == SHA, "Main changed; wait for newer run")
def api(path):
    return preflight.request(path)
def deployment():
    rows=api("/workers/scripts/isp-erp/deployments")["deployments"]
    require(rows and len(rows[0]["versions"])==1 and rows[0]["versions"][0]["percentage"]==100, "Expected one active Cloudflare version")
    return rows[0]["id"], rows[0]["versions"][0]["version_id"]
def header(path):
    # Read only; do not follow redirects to a different site.
    conn=http.client.HTTPSConnection("erp.jupiterbd.net", timeout=30)
    try:
        conn.request("GET", path, headers={"Cache-Control":"no-cache"})
        resp=conn.getresponse()
        return resp.status, resp.getheader("X-Jupiter-Release-SHA","")
    finally: conn.close()
def health(expected):
    for path in ("/api/dashboard", "/payments"):
        status, actual=header(path)
        require(status in (200,302,303,307,308,401,403) and actual==expected, "Worker route/identity not verified: "+path)
def digest(path):
    return vault.hash_file(path)
def r2copy(action,bucket,key,path):
    run(*WRANGLER,"r2","object",action,bucket+"/"+key,"--remote","--file",str(path))
def snapshot(db, bucket, work, pending):
    # Private R2 only. No database export, token or key in GitHub artifacts/logs.
    require(api("/r2/buckets/"+bucket+"/domains/managed")["enabled"] is False, "R2 public domain enabled")
    require(not api("/r2/buckets/"+bucket+"/domains/custom")["domains"], "R2 custom domain exists")
    dump=work/"database.sql"
    bookmark=vault.download_sql(db.cfg,dump)
    require(bool(bookmark),"Missing export bookmark")
    restored=work/"restored.sqlite"
    proof=vault.restore_sql(dump,restored)
    require(planner.plan_statements(sqlite3.connect(restored))==pending,"Live/export migration plan mismatch")
    rehearsal=work/"rehearsal.sqlite"
    shutil.copyfile(restored,rehearsal)
    with sqlite3.connect(rehearsal) as cx:
        cx.execute("PRAGMA foreign_keys=ON")
        for _ in range(2):
            with cx:
                cx.execute("BEGIN")
                for stmt in planner.plan_statements(cx): cx.execute(stmt)
        require(not planner.plan_statements(cx) and cx.execute("PRAGMA integrity_check").fetchall()==[("ok",)] and not cx.execute("PRAGMA foreign_key_check").fetchone(),"Restore rehearsal failed")
        migration.verify_studio_records(restored,cx)
    # R2 encrypts objects at rest. When the existing backup passphrase is made
    # available to Actions, also use independent client-side GPG encryption.
    key=os.environ.get("BACKUP_ENCRYPTION_KEY","")
    compressed=work/"database.sql.gz"
    with dump.open("rb") as src, gzip.open(compressed,"wb") as dest: shutil.copyfileobj(src,dest)
    original_digest=digest(dump)
    archive=compressed
    if key:
        passfile=work/"passphrase"
        passfile.write_text(key)
        archive=work/"database.sql.gz.gpg"
        gpg=["gpg","--batch","--no-tty","--pinentry-mode","loopback","--passphrase-file",str(passfile)]
        run(*gpg,"--cipher-algo","AES256","--output",str(archive),"--symmetric",str(compressed))
    prefix="release-snapshots/"+dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")+"-"+SHA
    obj=prefix+"/"+archive.name
    r2copy("put",bucket,obj,archive)
    downloaded=work/"readback"
    r2copy("get",bucket,obj,downloaded)
    require(digest(downloaded)==digest(archive),"R2 backup readback mismatch")
    if key:
        verified=work/"verified.gz"
        run(*gpg,"--output",str(verified),"--decrypt",str(downloaded))
    else: verified=downloaded
    with gzip.open(verified,"rb") as src:
        h=hashlib.sha256()
        while chunk:=src.read(1024*1024): h.update(chunk)
    require(h.hexdigest()==original_digest,"Backup decompression verification failed")
    receipt={"source_sha":SHA,"database":migration.database,"backup_object":obj,"export_bookmark":bookmark,"sql_sha256":original_digest,"archive_sha256":digest(archive),"restore_verified":True,"client_encrypted":bool(key)}
    return prefix,receipt
def write_receipt(bucket,prefix,work,name,receipt):
    path=work/name
    path.write_text(json.dumps(receipt,sort_keys=True))
    r2copy("put",bucket,prefix+"/"+name,path)
def secret_plan(settings,db,config,work):
    bindings={b["name"]:b for b in settings["bindings"]}
    for name,b in bindings.items():
        if b["type"]=="secret_text":
            require(name not in config.get("vars",{}),"Secret shadowed: "+name)
    for k in ("MASTER_INSTALLATION","LICENSE_SIGNING_SECRET"):
        require(bindings.get(k,{}).get("type")=="secret_text","Missing installation secret: "+k)
    states=[bindings.get(k,{}).get("type") for k in NEW_KEYS]
    require(all(s in (None,"secret_text") for s in states) and states[1]==states[2],"Existing vault secrets must be recovered")
    fresh={}
    for k,s in zip(NEW_KEYS,states):
        if s is not None: continue
        if k==NEW_KEYS[0]:
            require(not db.execute("SELECT 1 FROM settings WHERE key GLOB 'storage.provider.credentials.v1.*' LIMIT 1").fetchone(),"Existing storage credentials")
        else:
            for table in ("bkash_v2_token","bkash_v2_credential_vault"):
                if db.execute("SELECT 1 FROM sqlite_schema WHERE name=?",(table,)).fetchone():
                    require(not db.execute("SELECT 1 FROM "+table+" LIMIT 1").fetchone(),"Existing V2 credentials; recover key")
        fresh[k]=secrets.token_hex(32)
    if not fresh: return []
    p=work/"first-enrollment.json"
    p.write_text(json.dumps(fresh))
    return ["--secrets-file",str(p)]
def main():
    os.umask(0o077)
    require(os.environ.get("GITHUB_REF")=="refs/heads/main" and re.fullmatch("[0-9a-f]{40}",SHA) and re.fullmatch("[0-9a-f]{32}",ACCOUNT) and TOKEN,"Only exact Main with existing credentials")
    current_main()
    require(not api("/builds/workers/isp-erp/triggers"),"Cloudflare auto-build enabled")
    config=json.loads(CFG.read_text())
    require(config["name"]=="isp-erp" and config["main"]=="index.js" and config["no_bundle"],"Invalid compiled Worker")
    require(any(SHA.encode() in p.read_bytes() and b"x-jupiter-release-sha" in p.read_bytes().lower() for p in CFG.parent.rglob("*.js")),"Compiled SHA missing")
    settings=api("/workers/scripts/isp-erp/settings")
    bindings={b["name"]:b for b in settings["bindings"]}
    database=next(b for b in config["d1_databases"] if b["binding"]=="DB")
    require(database["database_id"]==migration.database==bindings["DB"]["id"] and database["database_name"]=="isp-erp-db","Wrong DB")
    bucket=next(b["bucket_name"] for b in config["r2_buckets"] if b["binding"]=="BACKUPS")
    require(bucket==bindings["BACKUPS"]["bucket_name"],"Backup bucket differs")
    initial=deployment()
    status,old=header("/api/dashboard")
    require(status in (200,302,303,307,308,401,403),"Predecessor unhealthy")
    if not old:
        require(initial==(LEGACY_DEPLOY,LEGACY_VERSION),"Unknown missing-SHA predecessor")
        old=PREDECESSOR
    require(re.fullmatch("[0-9a-f]{40}",old),"Invalid predecessor SHA")
    run("git","merge-base","--is-ancestor",old,SHA)
    db=migration.D1({"account":ACCOUNT,"database":migration.database,"d1_token":TOKEN,"max_sql_bytes":shutil.disk_usage(os.environ["RUNNER_TEMP"]).free//5})
    metadata=db.call("GET","")
    require(metadata["uuid"]==migration.database and metadata["name"]=="isp-erp-db","Wrong database metadata")
    # Existing historical reconciliation: verify schema without replaying old SQL.
    preflight.verify_recovery_schema("/d1/database/"+migration.database+"/query",["git"],SHA)
    preflight.checked_recovery_source(["git"],SHA,preflight.RECOVERY_OUTBOX_PATH,preflight.RECOVERY_OUTBOX_SHA256)
    ledger={r[0] for r in db.execute("SELECT name FROM d1_migrations").fetchall()}
    excluded=set(preflight.RECOVERY_SCHEMA_SOURCES)|{preflight.RECOVERY_OUTBOX_PATH}
    for line in git("diff","--no-renames","--name-status",PREDECESSOR,SHA,"--","migrations").splitlines():
        change,path=line.split("\t",1)
        if not path.endswith(".sql"): continue
        require(change=="A","Historical migration modified: "+path)
        require(path in excluded or Path(path).name in ledger or Path(path).name in planner.RELEASE,"Unreviewed pending migration: "+path)
    pending=planner.plan_statements(db)
    if old==SHA:
        require(not pending,"Live SHA has unresolved migrations")
        health(SHA)
        print("Already live:",SHA,initial)
        return
    with tempfile.TemporaryDirectory(dir=os.environ["RUNNER_TEMP"]) as tmp:
        work=Path(tmp)
        secret_args=secret_plan(settings,db,config,work)
        if pending:
            # Only whole, hash-reviewed pending files. Never point Wrangler
            # at the historical migrations directory or rerun an applied file.
            migrations=work/"migrations"; migrations.mkdir()
            expected=[]
            for name in planner.RELEASE:
                if name in ledger: continue
                expected.extend(planner.statements(name))
                expected.append("INSERT INTO d1_migrations(name) SELECT '"+name+"' WHERE NOT EXISTS(SELECT 1 FROM d1_migrations WHERE name='"+name+"');")
                shutil.copyfile(planner.MIGRATIONS/name,migrations/name)
            require(expected==pending,"Partial or unexpected migration; hold for reconciliation")
            prefix,receipt=snapshot(db,bucket,work,pending)
            current_main()
            require(deployment()==initial and planner.plan_statements(db)==pending,"Cloudflare or schema changed during backup")
            receipt["pre_ddl_bookmark"]=db.call("GET","/time_travel/bookmark")["bookmark"]
            require(bool(receipt["pre_ddl_bookmark"]),"Missing pre-DDL bookmark")
            write_receipt(bucket,prefix,work,"migration-intent.json",receipt)
            cfg=work/"wrangler.json"
            cfg.write_text(json.dumps({"name":"isp-erp","compatibility_date":config["compatibility_date"],"d1_databases":[{**database,"migrations_dir":"migrations"}]}))
            run(*WRANGLER,"d1","migrations","apply","isp-erp-db","--remote","--config",str(cfg))
            require(not planner.plan_statements(db),"D1 migration readback failed")
            write_receipt(bucket,prefix,work,"migration-applied.json",receipt)
            print("Private backup + D1 migration verified:",prefix)
        current_main()
        require(deployment()==initial and not planner.plan_statements(db),"Pre-deploy state changed")
        run(*WRANGLER,"deploy","--config",str(CFG),"--keep-vars",*secret_args)
        for attempt in range(12):
            try:
                health(SHA)
                final=deployment()
                require(final!=initial,"Active Cloudflare version did not change")
                new=api("/workers/scripts/isp-erp/settings")
                names={b["name"]:b["type"] for b in new["bindings"]}
                require(all(names.get(k)=="secret_text" for k in NEW_KEYS),"New vault binding missing")
                require(all(names.get(k)=="secret_text" for k,b in bindings.items() if b["type"]=="secret_text"),"Existing secret missing")
                print(json.dumps({"source_sha":SHA,"deployment_id":final[0],"worker_version_id":final[1],"traffic":100,"health":"verified","payments":ENDPOINT+"/payments"}))
                return
            except Exception:
                if attempt==11: raise
                time.sleep(5)
if __name__=="__main__":
    main()
