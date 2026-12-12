"""Exercise release orchestration and the reviewed SQL gates without live services."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

SCRIPTS=Path(__file__).resolve().parent
SHA="1"*40

class DeployTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        self.bash=shutil.which("bash") or r"C:\Program Files\Git\bin\bash.exe"
        for d in ("repo","bin","pub","qa/source/build/server","lib/wrangler","credentials"):
            (self.root/d).mkdir(parents=True)
        shutil.copyfile(SCRIPTS/"oracle-deploy/repository.sh", self.root/"lib/repository.sh")
        for name in ("cloudflare-token","cloudflare-account"):
            (self.root/"credentials"/name).write_text("fixture")
        self.design_entry="100644 blob "+("2"*40)+"\tapp/styles/ledger.css"
        (self.root/"approved.sha256").write_bytes((hashlib.sha256((self.design_entry+"\0").encode()).hexdigest()+"\n").encode())
        (self.root/"release.lock").touch()
        script=(SCRIPTS/"oracle-auto-deploy.sh").read_text()
        for original,target in (("/usr/local/lib/jupiter-oracle-deploy","lib"),
            ("/usr/local/share/jupiter-owner-design/approved.sha256","approved.sha256"),("/var/lib/jupiter-oracle-qa","qa"),("/var/lib/jupiter-oracle-publish","pub"),
            ("/opt/jupiterbd/isp-erp","repo"),("/run/lock/jupiter-oracle-release.lock","release.lock")):
            script=script.replace(original,'"$FIXTURE/'+target+'"')
        gate=(SCRIPTS/"oracle-deploy/design-gate.sh").read_text().replace("/usr/local/lib/jupiter-oracle-deploy",'"$FIXTURE/lib"').replace("/usr/local/share/jupiter-owner-design/approved.sha256",'"$FIXTURE/approved.sha256"').replace("/var/lib/jupiter-oracle-qa/source",'"$FIXTURE/qa/source"')
        (self.root/"lib/design-gate.sh").write_bytes(gate.encode())
        (self.root/"run.sh").write_bytes(script.encode())
        mocks={
            "git": 'case "$*" in *get-url*) printf "%s\\n" "${CHECKOUT_URL:-https://github.com/jupiteronlinebd-oss/isp-erp.git}";; *ls-remote*) printf "%s\\trefs/heads/main\\n" "$REV";; *"cat-file -e"*) exit 0;; *"ls-tree -r"*) printf "%s\\0" "$DESIGN_ENTRY";; *) exit 20;; esac',
            "systemctl": '''case "$*" in
                *jupiter-oracle-qa.service) echo qa >> "$FIXTURE/calls"; test -z "$FAIL_QA" || exit 1; echo "$REV" > "$FIXTURE/qa/qualified";;
                *jupiter-oracle-schema.service) echo migrations >> "$FIXTURE/calls"; test -z "$FAIL_MIGRATION";;
                *) exit 1;;
            esac''',
            "npx": 'echo publish >> "$FIXTURE/calls"; test -z "$AMBIGUOUS" || exit 1; echo "$REV" > "$FIXTURE/live"',
            "curl": 'echo "HTTP/2 200"; old=0000000000000000000000000000000000000000; if test -f "$FIXTURE/live"; then old=$(cat "$FIXTURE/live"); fi; echo "X-Jupiter-Release-SHA: $old"',
            "python3": 'echo "$*" >> "$FIXTURE/events"; if [[ "$2" == *preflight.py ]]; then [[ -z "$NO_SCHEMA" ]] && bash "$FIXTURE/lib/design-gate.sh" publish "$5"; fi',
            "sleep":"true", "sync":"true",
        }
        if os.name=="nt":
            mocks["flock"]="true"  # Linux contention is verified separately.
        for name,body in mocks.items():
            p=self.root/"bin"/name
            p.write_bytes(("#!/usr/bin/env bash\n"+body+"\n").encode())
            p.chmod(0o755)
    def invoke(self,mode="timer",**extra):
        env={**os.environ,"REV":SHA,"DESIGN_ENTRY":self.design_entry,**extra}
        command='export FIXTURE="$PWD" STATE_DIRECTORY="$PWD/pub" CREDENTIALS_DIRECTORY="$PWD/credentials"; export PATH="$PWD/bin:$PATH"; exec bash run.sh "$1"'
        return subprocess.run([self.bash,"-c",command,"fixture",mode],env=env,cwd=self.root,capture_output=True,timeout=30)
    def calls(self):
        return (self.root/"calls").read_text().splitlines()
    def test_installer_accepts_public_account_without_a_terminal(self):
        cfg=self.root/"credentials"
        (cfg/"cloudflare-account").unlink()
        helper=(SCRIPTS/"oracle-deploy/account.sh").resolve().as_posix()
        account="0123456789abcdef"*2
        def configure(value):
            return subprocess.run([self.bash,"-c",'. "$1"; configure_cloudflare_account "$2" "$3"',
                                   "_",helper,cfg.as_posix(),value],
                                  stdin=subprocess.DEVNULL,capture_output=True,timeout=5)
        self.assertNotEqual(configure("broken").returncode,0)
        self.assertFalse((cfg/"cloudflare-account").exists())
        for value in (" "+account.upper()+"\r",account,""):
            result=configure(value)
            self.assertEqual(result.returncode,0,result.stderr)
            self.assertIn(account.encode(),result.stdout)
        self.assertNotEqual(configure("a"*32).returncode,0)
        self.assertEqual((cfg/"cloudflare-account").read_text(),account)
    def test_owner_ssh_checkout(self):
        for url in ("git@github.com:jupiteronlinebd-oss/isp-erp.git",
                    "github.com:jupiteronlinebd-oss/isp-erp",
                    "ssh://git@github.com:22/jupiteronlinebd-oss/isp-erp"):
            result=self.invoke(CHECKOUT_URL=url)
            self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(self.calls().count("publish"),1)
    def test_wrong_repo_is_rejected_before_fetch(self):
        for url in ("git@github.com:other/isp-erp.git","https://example.net/jupiteronlinebd-oss/isp-erp.git","https://github.com/jupiteronlinebd-oss/isp-erp.git\nhttps://elsewhere.invalid/repo"):
            result=self.invoke(CHECKOUT_URL=url)
            self.assertNotEqual(result.returncode,0)
            self.assertIn(b"Expected one GitHub",result.stderr)
            self.assertFalse((self.root/"calls").exists())
    def test_tests_and_schema_must_pass_before_publish(self):
        self.assertNotEqual(self.invoke(FAIL_QA="1").returncode,0)
        self.assertEqual(self.invoke().returncode,0)
        self.assertEqual(self.calls(),["qa"])
        self.assertNotEqual(self.invoke("manual",NO_SCHEMA="1").returncode,0)
        self.assertNotIn("publish",self.calls())
        result=self.invoke("manual")
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(self.invoke("manual").returncode,0)
        self.assertEqual(self.calls().count("publish"),1)
    def test_changed_design_never_reaches_schema_or_publish(self):
        result=self.invoke("manual",DESIGN_ENTRY=self.design_entry+"-changed")
        self.assertNotEqual(result.returncode,0)
        self.assertIn(b"new explicit owner approval",result.stderr)
        self.assertEqual(self.calls(),["qa"])
        (self.root/"approved.sha256").unlink()
        self.assertNotEqual(self.invoke("manual").returncode,0)
        self.assertNotIn("publish",self.calls())
    def test_lost_ack_never_resubmits(self):
        self.assertNotEqual(self.invoke(AMBIGUOUS="1").returncode,0)
        self.assertNotEqual(self.invoke("manual").returncode,0)
        (self.root/"live").write_text(SHA)
        result=self.invoke()
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(self.calls().count("publish"),1)
    def test_schema_failure_blocks_upload_and_retry_reuses_qualification(self):
        self.assertNotEqual(self.invoke(FAIL_MIGRATION="1").returncode,0)
        self.assertEqual(self.calls(),["qa","migrations"])
        (self.root/"pub/recheck").write_text("0")
        result=self.invoke()
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(self.calls(),["qa","migrations","migrations","publish"])
    @unittest.skipIf(os.name=="nt","Linux flock required")
    def test_competing_trigger(self):
        import fcntl
        with (self.root/"release.lock").open() as lock:
            fcntl.flock(lock,fcntl.LOCK_EX)
            self.assertEqual(self.invoke().returncode,0)
            self.assertFalse((self.root/"calls").exists())

class ReviewedMigrationTests(unittest.TestCase):
    ORIGINAL=("2026-11-29-staff-session-d1-authority.sql","2026-11-29-staff-passkey-recovery.sql",
              "2026-12-09-collector-host-control.sql")
    ADDITIONS=("2026-12-02-collector-automation.sql","2026-12-02-mikrotik-agent-operations.sql",
               "2026-12-03-vpn-node-registry.sql","2026-12-03-vpn-node-authorities.sql","2026-12-10-router-verification-clock.sql","2026-12-06-unified-configuration.sql",
               "2026-12-12-commercial-licenses.sql",
               "0102_zero_code_master_studio.sql","2026-12-13-zero-code-page-inspector.sql")
    TOOLS=("scripts/collector-release-plan.py","scripts/mikrotik/collector-vault.py",
           "scripts/oracle-deploy/migrate.py")
    DATABASE="11111111-1111-1111-1111-111111111111"

    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        self.repo=self.root/"source"
        (self.repo/"migrations").mkdir(parents=True)
        self.git("init","--quiet")
        for name in self.ORIGINAL:
            shutil.copyfile(SCRIPTS.parent/"migrations"/name,self.repo/"migrations"/name)
        for name in self.TOOLS:
            target=self.repo/name
            target.parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(SCRIPTS.parent/name,target)
        self.live=self.commit()
        for name in self.ADDITIONS:
            shutil.copyfile(SCRIPTS.parent/"migrations"/name,self.repo/"migrations"/name)
        self.candidate=self.commit()
        self.config=self.repo/"build/server/wrangler.json"
        self.config.parent.mkdir(parents=True)
        self.config.write_text(json.dumps({"name":"isp-erp","main":"index.js","no_bundle":True,
            "d1_databases":[{"binding":"DB","database_id":self.DATABASE}],
            "vars":{"STAFF_SESSION_D1_MODE":"authoritative","STAFF_WEBAUTHN_ORIGIN":"https://erp.jupiterbd.net"}}))
        spec=importlib.util.spec_from_file_location("oracle_preflight_fixture",SCRIPTS/"oracle-deploy/preflight.py")
        self.preflight=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.preflight)
        self.db=sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory=sqlite3.Row
        self.db.executescript("""
            PRAGMA foreign_keys=ON;
            CREATE TABLE d1_migrations(name TEXT PRIMARY KEY);
            CREATE TABLE staff(id INTEGER PRIMARY KEY);
            CREATE TABLE pops(id INTEGER PRIMARY KEY);
            CREATE TABLE customers(id INTEGER PRIMARY KEY,district TEXT,upazila TEXT);
            CREATE TABLE packages(id INTEGER PRIMARY KEY);
            CREATE TABLE config_options(id INTEGER PRIMARY KEY,category TEXT,name TEXT,code TEXT,description TEXT,status TEXT);
            CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,updated_at TEXT);
            CREATE TABLE mikrotik_agent_commands(id INTEGER PRIMARY KEY);
            CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY);
            CREATE TABLE nms_alert_events(id INTEGER PRIMARY KEY,rule_id INTEGER,entity_kind TEXT,entity_key TEXT,resolved_at TEXT);
        """)
        for table in ("network_router_ping_samples","network_traffic_samples","network_router_link_events","network_accounting_events"):
            self.db.execute("CREATE TABLE "+table+"(router_id INTEGER,received_at TEXT)")
        self.apply(self.ORIGINAL)
        self.reads=[]
        self.secrets={"MASTER_INSTALLATION":"secret_text","LICENSE_SIGNING_SECRET":"secret_text"}

    def git(self,*args):
        return subprocess.check_output(["git","-c","core.hooksPath="+str(self.root/"no-hooks"),
            "-c","commit.gpgsign=false","-c","user.name=Release fixture","-c","user.email=fixture@example.invalid",
            "-C",str(self.repo),*args],text=True,stderr=subprocess.PIPE).strip()

    def commit(self):
        self.git("add","migrations","scripts")
        self.git("commit","--quiet","--no-gpg-sign","-m","fixture revision")
        return self.git("rev-parse","HEAD")

    def apply(self,names):
        for name in names:
            self.db.executescript((SCRIPTS.parent/"migrations"/name).read_text(encoding="utf-8"))
            self.db.execute("INSERT INTO d1_migrations(name) VALUES(?)",(name,))

    def request(self,path,sql=None):
        if sql is None:
            self.assertEqual(path,"/workers/scripts/isp-erp/settings")
            return {"bindings":[{"name":"DB","id":self.DATABASE}]+[
                {"name":key,"type":kind} for key,kind in self.secrets.items()]}
        self.assertEqual(path,"/d1/database/"+self.DATABASE+"/query")
        self.assertTrue(sql.startswith("SELECT "),"Preflight must remain read-only")
        self.reads.append(sql)
        return [{"results":[dict(row) for row in self.db.execute(sql)]}]

    def invoke(self,before=False,live=None,candidate=None):
        argv=["preflight.py",str(self.config),live or self.live,candidate or self.candidate]
        if before:
            argv.append("--before-migrations")
        with patch.object(sys,"argv",argv),patch.object(self.preflight,"request",self.request):
            self.preflight.main()

    def test_exact_additions_allowed_only_before_schema_service(self):
        self.assertEqual(self.preflight.REVIEWED,self.ORIGINAL+self.ADDITIONS)
        self.invoke(before=True)
        with self.assertRaisesRegex(ValueError,"Unapplied migrations"):
            self.invoke()
        self.apply(self.ADDITIONS)
        self.invoke()
        self.assertTrue(any("mikrotik_agent_command_metadata" in sql for sql in self.reads))
        self.assertTrue(any("vpn_node_host_reports" in sql for sql in self.reads))
        self.assertTrue(any("commercial_licenses LIMIT 0" in sql for sql in self.reads))
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(),[])

    def test_master_secrets_required_before_migration_and_publish(self):
        self.apply(self.ADDITIONS)
        original=self.config.read_text()
        for key in list(self.secrets):
            for before in (True,False):
                with self.subTest(secret=key,before=before):
                    del self.secrets[key]
                    with self.assertRaisesRegex(ValueError,"production Worker secret: "+key):
                        self.invoke(before=before)
                    self.secrets[key]="plain_text"
                    with self.assertRaisesRegex(ValueError,"production Worker secret: "+key):
                        self.invoke(before=before)
                    self.secrets[key]="secret_text"
                    cfg=json.loads(original)
                    cfg["vars"][key]="forbidden"
                    self.config.write_text(json.dumps(cfg))
                    with self.assertRaisesRegex(ValueError,"production Worker secret: "+key):
                        self.invoke(before=before)
                    self.config.write_text(original)
        self.assertFalse(self.reads)

    def test_studio_postflight_requires_physical_objects_and_catalog(self):
        self.apply(self.ADDITIONS)
        self.invoke()
        self.assertTrue(any("erp_page_table_columns" in sql for sql in self.reads))
        for drift, expected in (
            ("DROP TRIGGER studio_metadata_schema", "Studio revision, metadata or ordering guard missing"),
            ("DELETE FROM studio_default WHERE kind='inspector_page' AND id='/billing'", "Studio default catalog incomplete"),
            ("UPDATE studio_default SET spec='{}' WHERE kind='inspector_tool' AND id='/modules/sms'",
             "Studio page, theme or native tool template differs"),
        ):
            with self.subTest(drift=drift):
                self.db.execute("SAVEPOINT corrupt_fixture")
                self.db.execute(drift)
                try:
                    with self.assertRaisesRegex(ValueError, expected):
                        self.invoke()
                finally:
                    self.db.execute("ROLLBACK TO corrupt_fixture")
                    self.db.execute("RELEASE corrupt_fixture")

    def test_license_ledger_requires_table(self):
        name="2026-12-12-commercial-licenses.sql"
        self.apply([n for n in self.ADDITIONS if n!=name])
        self.db.execute("INSERT INTO d1_migrations(name) VALUES(?)",(name,))
        with self.assertRaisesRegex(sqlite3.OperationalError,"no such table: commercial_licenses"):
            self.invoke()

    def test_unreviewed_pending_sql_is_not_admitted(self):
        (self.repo/"migrations/2099-01-01-unreviewed.sql").write_text("CREATE TABLE outside_review(id INTEGER);\n")
        self.candidate=self.commit()
        with self.assertRaisesRegex(ValueError,"Unapplied migrations:.*2099-01-01-unreviewed.sql"):
            self.invoke(before=True)

    def test_changed_reviewed_bytes_rejected_even_with_ledger(self):
        self.apply(self.ADDITIONS)
        for name in self.ADDITIONS:
            with self.subTest(name=name):
                path=self.repo/"migrations"/name
                original=path.read_bytes()
                path.write_bytes(original+b"\n-- changed after approval\n")
                candidate=self.commit()
                with self.assertRaisesRegex(ValueError,"Reviewed migration digest differs: "+name):
                    self.invoke(before=True,candidate=candidate)
                path.write_bytes(original)
                self.commit()

    def test_historical_sql_change_is_still_rejected(self):
        path=self.repo/"migrations"/self.ORIGINAL[0]
        path.write_text(path.read_text()+"\n-- unexpected historical edit\n")
        self.candidate=self.commit()
        with self.assertRaisesRegex(ValueError,"Changed historical SQL requires migration review"):
            self.invoke(before=True)

    def test_ledger_does_not_replace_schema_probe(self):
        self.db.executemany("INSERT INTO d1_migrations(name) VALUES(?)",((n,) for n in self.ADDITIONS))
        with self.assertRaisesRegex(sqlite3.OperationalError,"no such table: network_config_backup_schedules"):
            self.invoke()

    def test_router_clock_ledger_requires_physical_column(self):
        clock="2026-12-10-router-verification-clock.sql"
        self.apply([n for n in self.ADDITIONS if n!=clock])
        self.db.execute("INSERT INTO d1_migrations(name) VALUES(?)",(clock,))
        with self.assertRaisesRegex(sqlite3.OperationalError,"no such column: connection_config_at"):
            self.invoke()

    def test_binding_login_and_ancestry_gates_remain(self):
        cfg=json.loads(self.config.read_text())
        cfg["d1_databases"][0]["database_id"]="22222222-2222-2222-2222-222222222222"
        self.config.write_text(json.dumps(cfg))
        with self.assertRaisesRegex(ValueError,"D1 binding differs"):
            self.invoke(before=True)
        cfg["d1_databases"][0]["database_id"]=self.DATABASE
        cfg["vars"]["STAFF_SESSION_D1_MODE"]="off"
        self.config.write_text(json.dumps(cfg))
        with self.assertRaisesRegex(ValueError,"Validate production staff login/passkey binding"):
            self.invoke(before=True)
        with self.assertRaises(subprocess.CalledProcessError):
            self.invoke(before=True,live=self.candidate,candidate=self.live)

    def test_installer_checks_pins_then_installs_only_fixed_bundle(self):
        installer=(SCRIPTS/"oracle-deploy/install.sh").read_text()
        begin=installer.index("verify_reviewed_release_sql() {")
        function=installer[begin:installer.index("\n}\n",begin)+3]
        begin=installer.index("for file in scripts/collector-release-plan.py")
        bundle_loop=installer[begin:installer.index("\ndone\n",begin)+6]
        self.assertLess(installer.index("\nverify_reviewed_release_sql\n"),installer.index('install -d -m 0755 "$lib"'))
        (self.repo/"migrations/2099-01-01-unreviewed.sql").write_text("CREATE TABLE not_installed(id INTEGER);\n")
        candidate=self.commit()
        bundle=self.root/"installed-schema"
        script="set -Eeuo pipefail\nrepo=$1\nsha=$2\nbundle=$3\n"+function+"\nverify_reviewed_release_sql\n"+bundle_loop
        def install(revision):
            return subprocess.run([shutil.which("bash") or r"C:\Program Files\Git\bin\bash.exe","-c",script,"fixture",
                                   self.repo.as_posix(),revision,bundle.as_posix()],capture_output=True,timeout=90)
        result=install(candidate)
        self.assertEqual(result.returncode,0,result.stderr)
        expected=set(self.TOOLS)|{"migrations/"+n for n in self.ORIGINAL+self.ADDITIONS}
        self.assertEqual({p.relative_to(bundle).as_posix() for p in bundle.rglob("*") if p.is_file()},expected)
        for name in expected:
            self.assertEqual((bundle/name).read_bytes(),(self.repo/name).read_bytes())
        shutil.rmtree(bundle)
        for name in self.ADDITIONS:
            with self.subTest(name=name):
                path=self.repo/"migrations"/name
                original=path.read_bytes()
                path.write_bytes(original+b"\n-- changed\n")
                result=install(self.commit())
                self.assertNotEqual(result.returncode,0)
                self.assertIn(b"Reviewed migration digest differs",result.stderr)
                self.assertFalse(bundle.exists(),"Rejected SQL must not replace the installed bundle")
                path.write_bytes(original)
                self.commit()

if __name__=="__main__":
    unittest.main()
